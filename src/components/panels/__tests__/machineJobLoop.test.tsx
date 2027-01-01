/**
 * F13/F15/F17 — job loop + START/FRAME gating through the PRODUCTION component.
 *
 * Covers the frontend protocol contract the Rust pump enables:
 *  - empty response / reset banner  ⇒ abort (a banner means the line was
 *    ABORTED, not acked — advancing would desync ack attribution)
 *  - ALARM response ⇒ stop WITHOUT the M5+reset volley (GRBL is locked, laser
 *    already de-energized; the volley earns a confusing error:9)
 *  - abort volley GUARDED by jobRunning: STOP already ran emergencyStop — a
 *    second M5+0x18 would push another banner into the buffer
 *  - STOP while PAUSED: the hold-wait un-parks (whether or not the e-stop
 *    re-poll moved the state out of "hold") and flows into the cancel path —
 *    never a stray post-reset send (W1 Razor WARNING 1)
 *  - START disabled by the canStartJob gate (stale G-code surfaced as hint)
 *  - FRAME uses machine-frame moves extents (Y-flip DELETED), requires fresh
 *    G-code, and no-ops on empty moves instead of sending G0 XInfinity
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { render, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import type { AppState } from "../../../app/store";
import type { OriginMemory } from "../../../app/store/storeTypes";
import { DEFAULT_LAYERS } from "../../../app/types";
import { JobActionBar } from "../JobActionBar";
import { MachinePanel } from "../MachinePanel";
import { MaterialTestDialog } from "../MaterialTestDialog";
import { streamJob, pauseJob, resumeJob } from "../../../lib/machine/jobStream";
import { beginJobSession, _testResetJobSession } from "../../../lib/machine/jobSession";
import { machineConnection, _testResetJogAndBedState } from "../../../lib/machine/connection";
import {
  JOG_REASON_BED,
  JOG_REASON_EDGE,
  JOG_REASON_STALE,
  JOG_REASON_OFFSET,
  JOG_REASON_HOME,
  JOG_REASON_NO_HOMING,
  JOG_REASON_UNITS,
  JOG_REASON_MOTION,
} from "../../../lib/machine/jogBounds";
import { act } from "@testing-library/react";
import {
  JOG_HOLD_COMMAND,
  JOG_HOLD_POSITION,
  JOG_HOLD_STALE,
  JOG_HOLD_STATE,
} from "../MachinePanel";
import { StatusBar } from "../../bottom/StatusBar";
import { consumeStatusOutcome, resetStatusConsumer } from "../../../lib/machine/machineStatus";
import { SerialTraceRecorder } from "../../../lib/machine/__tests__/serialTraceHarness";
import { _resetAnnounce } from "../../../lib/a11y/announce";
import { _testResetLedger } from "../../../lib/machine/activityLedger";
import {
  _testResetHoming,
  getHomingNotice,
  getLastHoming,
} from "../../../lib/machine/homeBeforeJob";
import { _testResetStopOutcome } from "../../../lib/machine/stopOutcome";
import { HOMES_FIRST_LINE, TEST_HOMES_FIRST_LINE } from "../jobBarPresentation";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

function gcodeWithMoves(): NonNullable<AppState["gcodeResult"]> {
  return {
    gcode: "G1 X10 Y20\nG1 X50 Y80",
    moves: [
      { x: 10, y: 20, moveType: "cut", speed: 100, power: 50 },
      { x: 50, y: 80, moveType: "cut", speed: 100, power: 50 },
    ],
    totalDistance: 100,
    cutDistance: 100,
    travelDistance: 0,
    estimatedTimeSecs: 10,
    lineCount: 2,
  };
}

function seedReadyToStart() {
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    layers: DEFAULT_LAYERS,
    machineConnected: true,
    machineState: "idle",
    machinePosition: { x: 0, y: 0, z: 0 },
    jobRunning: false,
    jobProgress: 0,
    gcodeResult: gcodeWithMoves(),
    gcodeStale: false,
    workspaceWidth: 500,
    workspaceHeight: 300,
    grblSValueMax: 1000,
    // Hardcoded moves have positive Y (10–80mm) which only fits originTop:false bounds.
    // Set explicitly so the gate doesn't reject after the new originTop:true default.
    originTop: false,
    // workspaceVerified must be true or canStartJob blocks START.
    workspaceVerified: true,
    // $32=1 gate: canStartJob blocks START and FRAME without laser mode.
    grblLaserMode: true,
    // B2b: statusStale must be false for canStartJob to pass.
    statusStale: false,
    workCoordOffset: { x: 0, y: 0 },
    // Fire and Home are off while a move is pending; earlier tests leave it set.
    motionPending: false,
    originMemory: null,
    originQuestion: null,
    // Homing read as off, as the mock machine reports: a job starts as it did before B1b.
    homingSetting: "off",
    trustHomed: false,
    resetLock: false,
  });
}

/** B4: a homed, mm, observed machine (what native snapshots publish after a
 * clean $H and a barrier observation at MPos 0,0,0). */
function seedTrusted() {
  useStore.setState({ grblHoming: true });
  useStore.getState().setTrust({
    trustHomed: true,
    homingSetting: "on",
    trustUnitsMm: true,
    motionPending: false,
    trustObserved: true,
    basisSeq: 1,
    basisPosition: { x: 0, y: 0, z: 0 },
  });
}

function consoleTexts(): string[] {
  return useStore.getState().consoleLines.map((l) => l.text);
}

let recorder: SerialTraceRecorder;
let _mockSeq = 0;

/** All serial_send commands the mock received, in order. */
function sentCommands(): string[] {
  return recorder.sentCommands();
}

function sentBytes(): number[] {
  return recorder.sentBytes();
}

/** Default mock: list_serial_ports + get_status + serial_stop handled; per-command send hook. */
let _mockHoldActive = false;
function mockSerial(onSend: (command: string) => { responses: string[]; drained: string[] }) {
  _mockHoldActive = false;
  recorder = new SerialTraceRecorder(onSend);

  mockInvoke.mockImplementation(async (cmd: string, args?: { command?: string; byte?: number }) => {
    // Handle hold state tracking
    if (cmd === "serial_send_byte") {
      if (args?.byte === 0x21) _mockHoldActive = true;
      if (args?.byte === 0x7e) _mockHoldActive = false;
    }

    // B4: emergencyStop calls serial_stop (the native stop)
    if (cmd === "serial_stop") {
      recorder.handler(cmd, args);
      return {
        outcome: "confirmed",
        epochBefore: 1,
        epochAfter: 2,
        messages: [
          "STOP: 0x18 sent",
          "STOP: reset confirmed. Controller reset confirmed. Beam state unqualified — verify visually.",
        ],
      };
    }

    // For serial_get_status, use hold state — B2b extended StatusOutcome
    if (cmd === "serial_get_status") {
      _mockSeq++;
      if (_mockHoldActive) {
        return {
          status: "<Hold:0|MPos:0.000,0.000,0.000|FS:0,0>",
          events: [],
          kind: "report",
          snapshot: {
            epoch: 1,
            seq: _mockSeq,
            state: { hold: { substate: 0 } },
            positionKind: "MPos",
            position: [0, 0, 0],
            wco: null,
            feed: 0,
            spindle: 0,
            accessory: "Unknown",
            units: "Unknown",
            raw: "<Hold:0|MPos:0.000,0.000,0.000|FS:0,0>",
            unknownFields: [],
            homing: "off",
            motionPending: false,
          },
        };
      }
      return {
        status: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
        events: [],
        kind: "report",
        snapshot: {
          epoch: 1,
          seq: _mockSeq,
          state: "idle",
          positionKind: "MPos",
          position: [0, 0, 0],
          wco: null,
          feed: 0,
          spindle: 0,
          accessory: "Unknown",
          units: "Unknown",
          raw: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
          unknownFields: [],
          homing: "off",
          motionPending: false,
        },
      };
    }

    // Use recorder for everything else
    return recorder.handler(cmd, args);
  });
}

describe("MachinePanel job loop (F13/F17)", () => {
  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    resetStatusConsumer();
    _mockSeq = 0;
    localStorage.clear();
    seedReadyToStart();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (recorder) {
      await recorder.dispose();
    }
  });

  it("completes a job when every line acks", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("START"));
    await waitFor(() => expect(consoleTexts()).toContain("Job complete"));
    expect(sentCommands()).toEqual(["G1 X10 Y20", "G1 X50 Y80"]);
    expect(useStore.getState().jobRunning).toBe(false);
  });

  it("aborts on an EMPTY response (protocol failure, never an ack)", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G1") ? { responses: [], drained: [] } : { responses: ["ok"], drained: [] }
    );
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("START"));
    await waitFor(() =>
      expect(consoleTexts()).toContain("Job aborted -- machine was reset mid-line")
    );
    // Only the first line was sent — the loop never advanced past the failure…
    expect(sentCommands().filter((c) => c.startsWith("G1"))).toEqual(["G1 X10 Y20"]);
    // …and the safety volley fired (job was NOT user-stopped): emergencyStop via serial_stop.
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("serial_stop"));
  });

  it("aborts on a reset banner (the line was aborted, not acked)", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G1")
        ? { responses: ["Grbl 1.1h ['$' for help]"], drained: [] }
        : { responses: ["ok"], drained: [] }
    );
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("START"));
    await waitFor(() =>
      expect(consoleTexts()).toContain("Job aborted -- machine was reset mid-line")
    );
    expect(sentCommands().filter((c) => c.startsWith("G1"))).toEqual(["G1 X10 Y20"]);
  });

  it("stops on ALARM WITHOUT the M5+reset volley", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G1")
        ? { responses: ["ALARM:1"], drained: [] }
        : { responses: ["ok"], drained: [] }
    );
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("START"));
    await waitFor(() =>
      expect(consoleTexts()).toContain(
        "Job stopped: the controller reported an alarm. Check that the laser is off, then Home or Unlock."
      )
    );
    // GRBL is locked: M5 would earn error:9, 0x18 would re-reset. Neither fires.
    expect(sentCommands()).not.toContain("M5");
    expect(sentBytes()).not.toContain(0x18);
  });

  it("stores skip abort volley guard: jobRunning false prevents loop volley (store-only check)", async () => {
    // Simulate handleStop firing mid-line: jobRunning goes false and the pump
    // returns the e-stop's reset banner for the in-flight line.
    // This test verifies the store-side gate only, not dispatch of emergencyStop bytes.
    mockSerial((cmd) => {
      if (cmd.startsWith("G1")) {
        useStore.setState({ jobRunning: false }); // what handleStop does first
        return { responses: ["Grbl 1.1h ['$' for help]"], drained: [] };
      }
      return { responses: ["ok"], drained: [] };
    });
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("START"));
    await waitFor(() => expect(consoleTexts()).toContain("Job aborted"));
    // No second volley: emergencyStop already ran its own sequence.
    expect(sentCommands()).not.toContain("M5");
    expect(sentBytes()).not.toContain(0x18);
  });

  it("stores hold-wait exit guard: jobRunning false un-parks hold even without state change (store-only check)", async () => {
    // PAUSE arrives right after line 1 acks: the mock parks the loop in hold.
    // This test verifies the store-side hold-wait gate only.
    mockSerial((cmd) => {
      if (cmd === "G1 X10 Y20") {
        useStore.setState({ machineState: "hold" });
      }
      return { responses: ["ok"], drained: [] };
    });
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("START"));
    await waitFor(() => expect(sentCommands()).toContain("G1 X10 Y20"));
    // The loop is now parked in the hold-wait. STOP: emergencyStop flips
    // jobRunning false and its re-poll writes a fresh NON-hold state — the
    // exact sequence that used to un-park the wait straight into send().
    useStore.setState({ jobRunning: false, machineState: "idle" });

    await waitFor(() => expect(consoleTexts()).toContain("Job cancelled"));
    // The stray line must NEVER fire after the reset.
    expect(sentCommands().filter((c) => c.startsWith("G1"))).toEqual(["G1 X10 Y20"]);
    // emergencyStop owns the abort volley — jobRunning false skips a second one.
    expect(sentCommands()).not.toContain("M5");
    expect(sentBytes()).not.toContain(0x18);
  });

  it("STOP while PAUSED un-parks the wait even when the state STAYS hold", async () => {
    // Mutation guard: remove the jobRunning clause from the hold-wait and this
    // test hangs forever (the e-stop re-poll returned nothing, so the state
    // never leaves "hold") — waitFor times out and the test fails.
    mockSerial((cmd) => {
      if (cmd === "G1 X10 Y20") {
        useStore.setState({ machineState: "hold" });
      }
      return { responses: ["ok"], drained: [] };
    });
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("START"));
    await waitFor(() => expect(sentCommands()).toContain("G1 X10 Y20"));
    useStore.setState({ jobRunning: false }); // state remains "hold"

    await waitFor(() => expect(consoleTexts()).toContain("Job cancelled"));
    expect(sentCommands().filter((c) => c.startsWith("G1"))).toEqual(["G1 X10 Y20"]);
  });

  it("stops on error:N through the existing abort path (volley fires)", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G1")
        ? { responses: ["error:9"], drained: [] }
        : { responses: ["ok"], drained: [] }
    );
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("START"));
    await waitFor(() => expect(consoleTexts()).toContain("Job stopped due to error"));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("serial_stop"));
  });

  it("STOP click dispatches emergencyStop via serial_stop (0x18 only, no 0x21, no M5)", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    // serial_stop is invoked directly by emergencyStop — mock it
    mockInvoke.mockImplementation(
      async (cmd: string, args?: { command?: string; byte?: number }) => {
        if (cmd === "serial_stop") {
          return {
            outcome: "confirmed",
            epochBefore: 1,
            epochAfter: 2,
            messages: [
              "STOP: 0x18 sent",
              "STOP: reset confirmed. Controller reset confirmed. Beam state unqualified — verify visually.",
            ],
          };
        }
        if (cmd === "serial_send_byte") {
          recorder.handler(cmd, args);
          return undefined;
        }
        if (cmd === "serial_send") {
          return recorder.handler(cmd, args);
        }
        if (cmd === "serial_get_status") {
          _mockSeq++;
          return {
            status: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
            events: [],
            kind: "report",
            snapshot: {
              epoch: 1,
              seq: _mockSeq,
              state: "idle",
              positionKind: "MPos",
              position: [0, 0, 0],
              wco: null,
              feed: 0,
              spindle: 0,
              accessory: "Unknown",
              units: "Unknown",
              raw: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
              unknownFields: [],
            },
          };
        }
        return undefined;
      }
    );

    useStore.setState({ jobRunning: true }); // Simulate a running job
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("STOP"));
    await waitFor(() => expect(useStore.getState().jobRunning).toBe(false));

    // DECISIONS ruling: no 0x21 (feed hold), no M5. serial_stop sends 0x18
    // directly in Rust. The TS side must NOT send any bytes itself.
    const bytes = sentBytes();
    expect(bytes).not.toContain(0x21); // No feed hold
    const commands = sentCommands();
    expect(commands).not.toContain("M5"); // No M5

    // serial_stop was invoked
    expect(mockInvoke).toHaveBeenCalledWith("serial_stop");
  });
});

describe("MachinePanel START/FRAME gating (F15)", () => {
  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    localStorage.clear();
    seedReadyToStart();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (recorder) {
      await recorder.dispose();
    }
  });

  it("disables START with the regenerate hint when G-code is stale", () => {
    useStore.setState({ gcodeStale: true });
    const { getByText } = render(<JobActionBar />);
    const start = getByText("START") as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.title).toBe("Design changed -- regenerate G-code");
  });

  it("disables FRAME when G-code is stale or missing (contract change)", () => {
    useStore.setState({ gcodeStale: true });
    const { getByText, rerender } = render(<JobActionBar />);
    const frame = getByText("FRAME") as HTMLButtonElement;
    expect(frame.disabled).toBe(true);
    expect(frame.title).toBe("Design changed -- regenerate G-code");

    useStore.setState({ gcodeStale: false, gcodeResult: null });
    rerender(<JobActionBar />);
    expect((getByText("FRAME") as HTMLButtonElement).disabled).toBe(true);
    expect((getByText("FRAME") as HTMLButtonElement).title).toBe("Generate G-code first");
  });

  it("FRAME traces the moves extents in MACHINE frame — no Y-flip", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("FRAME"));
    // Extents of the seeded moves: X 10..50, Y 20..80. Under the deleted
    // design→machine flip (H=300) the Ys would have been 220/280.
    // F16: Frame now sends M5 before first move (clear stale M3) and M5 after
    // last move (belt-and-suspenders). Update test to match new behavior.
    await waitFor(() =>
      expect(sentCommands()).toEqual([
        "M5",
        "G0 X10.000 Y20.000",
        "G0 X50.000 Y20.000",
        "G0 X50.000 Y80.000",
        "G0 X10.000 Y80.000",
        "G0 X10.000 Y20.000",
        "M5",
      ])
    );
    // T7 (RF-15): every FRAME line from JobActionBar's path carries the
    // session's epoch (the id serial_job_begin returned).
    const records = recorder.allRecords();
    const jobId = records.find((r) => r.command === "serial_job_begin")!.result;
    expect(typeof jobId).toBe("number");
    const sends = records.filter((r) => r.command === "serial_send");
    expect(sends).toHaveLength(7);
    for (const r of sends) expect(r.args.jobEpoch).toBe(jobId);
    // The next test's job is refused while this one is still finishing.
    await waitFor(() => expect(useStore.getState().jobRunning).toBe(false));
  });

  it("FRAME traces the burn of a filled row and says how far the run-up goes (F5-3)", async () => {
    const at = (x: number, y: number, power: number) => ({
      x,
      y,
      moveType: power > 0 ? "engrave" : "rapid",
      speed: 6000,
      power,
    });
    useStore.setState({
      statusMessage: null,
      gcodeResult: {
        ...gcodeWithMoves(),
        moves: [at(88, 20, 0), at(100, 20, 0), at(150, 20, 500), at(162, 20, 0)],
      },
    });
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("FRAME"));
    await waitFor(() =>
      expect(sentCommands()).toEqual([
        "M5",
        "G0 X100.000 Y20.000",
        "G0 X150.000 Y20.000",
        "G0 X150.000 Y20.000",
        "G0 X100.000 Y20.000",
        "G0 X100.000 Y20.000",
        "M5",
      ])
    );
    const words = "The head will also pass 12 mm each side with the laser off.";
    expect(consoleTexts()).toContain(words);
    expect(useStore.getState().statusMessage).toBe(words);
    // The next test's job is refused while this one is still finishing.
    await waitFor(() => expect(useStore.getState().jobRunning).toBe(false));
  });

  it("FRAME says nothing about a run-up when the job has none", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);
    fireEvent.click(getByText("FRAME"));
    await waitFor(() => expect(sentCommands()).toHaveLength(7));
    expect(consoleTexts().join("\n")).not.toContain("The head will also pass");
    // The next test's job is refused while this one is still finishing.
    await waitFor(() => expect(useStore.getState().jobRunning).toBe(false));
  });

  it("FRAME no-ops with a console error on empty moves (never G0 XInfinity)", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);
    // S1: the button now shares START's gate, so it renders disabled with the
    // gate reason as its title on empty moves. Reach the HANDLER guard by
    // emptying moves after render and clicking before React re-renders.
    useStore.setState({ gcodeResult: { ...gcodeWithMoves(), moves: [] } });
    fireEvent.click(getByText("FRAME"));
    await waitFor(() =>
      expect(consoleTexts()).toContain("Nothing to cut -- no moves in the generated G-code")
    );
    expect((getByText("FRAME") as HTMLButtonElement).disabled).toBe(true);
    expect((getByText("FRAME") as HTMLButtonElement).title).toBe(
      "Nothing to cut -- no moves in the generated G-code"
    );
    expect(sentCommands()).toEqual([]);
  });

  it("START surfaces the gate reason via console when clicked while blocked", async () => {
    // Out-of-bounds moves: gate blocks inside handleStartJob too (defense for
    // keyboard/programmatic triggers even if the disabled attribute is bypassed).
    useStore.setState({
      gcodeResult: {
        ...gcodeWithMoves(),
        moves: [
          { x: -5, y: 20, moveType: "cut", speed: 100, power: 50 },
          { x: 50, y: 80, moveType: "cut", speed: 100, power: 50 },
        ],
      },
    });
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);

    const start = getByText("START") as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.title).toContain("outside workspace bounds");
  });
});

describe("a work origin that carries the job off the bed (F5-1)", () => {
  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    localStorage.clear();
    seedReadyToStart();
    useStore.setState({ trustUnitsMm: true });
  });

  afterEach(async () => {
    vi.useRealTimers();
    useStore.setState({ workCoordOffset: { x: 0, y: 0 }, trustUnitsMm: false });
    if (recorder) await recorder.dispose();
  });

  // The seeded job is X 10 to 50 on a 500 mm bed, so an origin at 470 puts it at 520.
  it.each([
    ["off the bed", { x: 470, y: 0 }, "The work origin puts this job off the bed."],
    ["unknown", { x: NaN, y: NaN }, "The work origin isn't known yet."],
  ])("START and FRAME are not lit and say why: origin %s", (_label, workCoordOffset, words) => {
    useStore.setState({ workCoordOffset });
    const { getByText, getByTestId } = render(<JobActionBar />);
    for (const label of ["START", "FRAME"]) {
      const button = getByText(label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toContain(words);
    }
    expect(getByTestId("job-refusal").textContent).toContain(words);
  });

  it.each(["START", "FRAME"])("%s sends nothing when the origin moves first", (label) => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);
    const button = getByText(label);
    // Not in act: the click lands before the button has been drawn disabled.
    useStore.setState({ workCoordOffset: { x: 470, y: 0 } });
    fireEvent.click(button);
    expect(consoleTexts().join("\n")).toContain("puts this job off the bed");
    expect(recorder.findRecords("serial_job_begin")).toEqual([]);
    expect(sentCommands()).toEqual([]);
  });

  it("Material Test's Send and Frame are not lit and say why", () => {
    useStore.setState({ workCoordOffset: { x: 470, y: 0 } });
    const { getByText } = render(<MaterialTestDialog open onClose={vi.fn()} />);
    for (const label of ["Send to Machine", "Frame"]) {
      const button = getByText(label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toContain("puts this grid off the bed");
    }
  });

  // 0.4 would fit as mm, so only the unknown unit can refuse it.
  it("an origin in an unknown unit lights none of the four buttons", () => {
    useStore.setState({ workCoordOffset: { x: 0.4, y: 0 }, trustUnitsMm: false });
    const words = "Kerf can't read the work origin";
    const bar = render(<JobActionBar />);
    for (const label of ["START", "FRAME"]) {
      const button = bar.getByText(label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toContain(words);
    }
    bar.unmount();
    const dialog = render(<MaterialTestDialog open onClose={vi.fn()} />);
    for (const label of ["Send to Machine", "Frame"]) {
      const button = dialog.getByText(label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toContain(words);
    }
  });

  it("the same origin lights START and FRAME once the unit is known to be mm", () => {
    useStore.setState({ workCoordOffset: { x: 0.4, y: 0 } });
    const { getByText } = render(<JobActionBar />);
    expect((getByText("START") as HTMLButtonElement).disabled).toBe(false);
    expect((getByText("FRAME") as HTMLButtonElement).disabled).toBe(false);
  });

  it("the Machine panel does not claim an offset is set when none has been reported", () => {
    useStore.setState({ workCoordOffset: { x: NaN, y: NaN } });
    const { getByText, queryByText } = render(<MachinePanel />);
    getByText("The machine hasn't reported where its work origin is yet.");
    expect(queryByText(/Work origin offset/)).toBeNull();
  });
});

describe("a work origin in doubt holds all four doors", () => {
  const remembered = (patch: Partial<OriginMemory>) =>
    ({ x: 5, y: 5, setUnhomed: true, line: "set", waiting: false, ...patch }) as OriginMemory;
  const DOUBTS = [
    [
      "gone",
      { originQuestion: "cleared", originMemory: remembered({ setUnhomed: false }) },
      "Your work origin may be gone. In the Machine panel, set it again or use the bed corner.",
    ],
    [
      "set before homing",
      { originQuestion: "beforeHome", originMemory: remembered({}) },
      "Your work origin was set before homing. In the Machine panel, press Home, then set it again.",
    ],
    [
      "stored, and left after a clear",
      { originQuestion: "beforeHome", originMemory: remembered({ line: "clear" }) },
      "An origin stored in the machine was set before homing. Press Home, then Set It Again.",
    ],
  ] as const;
  const OFFSETS = [
    ["zero", { x: 0, y: 0 }],
    ["unknown", { x: NaN, y: NaN }],
  ] as const;
  const CASES = DOUBTS.flatMap(([doubt, patch, reason]) =>
    OFFSETS.map(
      ([offset, workCoordOffset]) => [doubt, offset, { ...patch, workCoordOffset }, reason] as const
    )
  );

  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    resetStatusConsumer();
    localStorage.clear();
    seedReadyToStart();
    useStore.setState({ trustUnitsMm: true });
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
  });

  afterEach(async () => {
    useStore.setState({
      workCoordOffset: { x: 0, y: 0 },
      trustUnitsMm: false,
      originMemory: null,
      originQuestion: null,
    });
    await recorder.dispose();
  });

  it.each(CASES)("Q1, Q8: START and FRAME, origin %s, offset %s", (_d, _o, patch, reason) => {
    useStore.setState(patch);
    const { getByText, getByTestId } = render(<JobActionBar />);
    for (const label of ["START", "FRAME"]) {
      const button = getByText(label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe(reason);
    }
    expect(getByTestId("job-refusal").textContent).toBe(reason);
  });

  it.each(CASES)("Q1, Q8: Material Test, origin %s, offset %s", (_d, _o, patch, reason) => {
    useStore.setState(patch);
    const { getByText, getByTestId } = render(<MaterialTestDialog open onClose={vi.fn()} />);
    for (const label of ["Send to Machine", "Frame"]) {
      const button = getByText(label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe(reason);
    }
    expect(getByTestId("material-test-standing").textContent).toBe(reason);
  });

  it.each(["START", "FRAME"])(
    "Q1, Q4: %s sends nothing when the question opens first, nor on a second press",
    async (label) => {
      const { getByText } = render(<JobActionBar />);
      const button = getByText(label);
      // Not in act: the click lands before the button has been drawn disabled.
      useStore.setState({ originQuestion: "cleared" });
      fireEvent.click(button);
      expect(consoleTexts().join("\n")).toContain("Your work origin may be gone.");
      expect(useStore.getState().originQuestion).toBe("cleared");
      fireEvent.click(button);
      await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(useStore.getState().originQuestion).toBe("cleared");
      expect(recorder.findRecords("serial_job_begin")).toEqual([]);
      expect(sentCommands()).toEqual([]);
    }
  );

  it("control: with no question the same presses are lit", () => {
    const { getByText } = render(<JobActionBar />);
    for (const label of ["START", "FRAME"]) {
      expect((getByText(label) as HTMLButtonElement).disabled).toBe(false);
    }
  });

  it("Q5: the question and its buttons leave the job bar as it is", () => {
    const { getByTestId, getByText } = render(
      <>
        <MachinePanel />
        <JobActionBar />
      </>
    );
    const bar = getByTestId("job-bar");
    const parts = [bar, getByTestId("job-slot"), getByTestId("stop-outcome")];
    const styles = () => parts.map((el) => el.getAttribute("style"));
    const before = styles();
    const buttons = () => [...bar.querySelectorAll("button")].map((b) => b.textContent);
    const row = buttons();
    act(() => useStore.setState({ originQuestion: "cleared" }));
    expect(getByTestId("job-refusal").textContent).toContain("Your work origin may be gone.");
    expect(getByTestId("job-bar")).toBe(bar);
    expect(styles()).toEqual(before);
    expect(bar.style.height).toMatch(/^\d+px$/);
    expect(buttons()).toEqual(row);
    for (const label of ["Set It Again", "Use the Bed Corner"]) {
      expect(bar.contains(getByText(label))).toBe(false);
    }
  });
});

describe("MachinePanel Fire button (F17 Fix 2.3)", () => {
  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    localStorage.clear();
    seedReadyToStart();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (recorder) {
      await recorder.dispose();
    }
  });

  it("sends three sequential commands instead of one 3-line blob", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<MachinePanel />);

    fireEvent.click(getByText("Fire"));
    await waitFor(() => expect(sentCommands()).toEqual(["M3 S5", "G4 P0.5", "M5"]));
    // No multi-line blob whose pump would stop at the FIRST ok.
    expect(sentCommands().some((c) => c.includes("\n"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// P1-A safety contract: streamJob abort protocol for FRAME and material-test
// paths. These exercise the REAL streamJob function (no mocks of it) with the
// serial layer mocked. Each test is mutation-verified: removing the abort
// check makes the test fail.
// ---------------------------------------------------------------------------

/** RF-15: streamJob requires a session (its jobId is every line's epoch). */
async function freshSession(label: string) {
  _testResetJobSession();
  return beginJobSession(label);
}

describe("streamJob FRAME abort protocol (P1-A)", () => {
  const frameGcode = "G0 X10 Y20\nG0 X50 Y80";

  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    localStorage.clear();
    seedReadyToStart();
    // Pre-set jobRunning as the caller (handleFrame) would
    useStore.setState({ jobRunning: true, jobProgress: 0 });
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (recorder) {
      await recorder.dispose();
    }
  });

  it("aborts FRAME on empty response (protocol failure)", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G0") ? { responses: [], drained: [] } : { responses: ["ok"], drained: [] }
    );

    const result = await streamJob(frameGcode, {
      label: "Frame",
      session: (await freshSession("Frame"))!,
    });
    expect(result.endState).toBe("aborted");
    expect(consoleTexts()).toContain("Frame aborted -- machine was reset mid-line");
    expect(useStore.getState().jobRunning).toBe(false);
    // Safety volley fired via emergencyStop -> serial_stop
    expect(mockInvoke).toHaveBeenCalledWith("serial_stop");
  });

  it("aborts FRAME on reset banner (line was aborted, not acked)", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G0")
        ? { responses: ["Grbl 1.1h ['$' for help]"], drained: [] }
        : { responses: ["ok"], drained: [] }
    );

    const result = await streamJob(frameGcode, {
      label: "Frame",
      session: (await freshSession("Frame"))!,
    });
    expect(result.endState).toBe("aborted");
    expect(consoleTexts()).toContain("Frame aborted -- machine was reset mid-line");
    expect(useStore.getState().jobRunning).toBe(false);
    // Safety volley fired via serial_stop
    expect(mockInvoke).toHaveBeenCalledWith("serial_stop");
  });

  it("aborts FRAME on ALARM without emergencyStop", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G0")
        ? { responses: ["ALARM:1"], drained: [] }
        : { responses: ["ok"], drained: [] }
    );

    const result = await streamJob(frameGcode, {
      label: "Frame",
      session: (await freshSession("Frame"))!,
    });
    expect(result.endState).toBe("alarm");
    expect(consoleTexts()).toContain(
      "Frame stopped: the controller reported an alarm. Check that the laser is off, then Home or Unlock."
    );
    expect(useStore.getState().jobRunning).toBe(false);
    // GRBL is locked: no stop fires (alarm excluded from safety path)
    expect(mockInvoke).not.toHaveBeenCalledWith("serial_stop");
  });
});

describe("streamJob material-test abort protocol (P1-A)", () => {
  const testGcode = "G1 X10 Y10 F1000 S500\nG1 X20 Y10 F1000 S500";

  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    localStorage.clear();
    seedReadyToStart();
    // Pre-set jobRunning as the caller (handleGenerate) would
    useStore.setState({ jobRunning: true, jobProgress: 0 });
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (recorder) {
      await recorder.dispose();
    }
  });

  it("aborts material test on empty response (protocol failure)", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G1") ? { responses: [], drained: [] } : { responses: ["ok"], drained: [] }
    );

    const result = await streamJob(testGcode, {
      label: "Material test",
      session: (await freshSession("Material test"))!,
    });
    expect(result.endState).toBe("aborted");
    expect(consoleTexts()).toContain("Material test aborted -- machine was reset mid-line");
    expect(useStore.getState().jobRunning).toBe(false);
    // Safety volley fired via serial_stop
    expect(mockInvoke).toHaveBeenCalledWith("serial_stop");
  });

  it("aborts material test on reset banner (line was aborted, not acked)", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G1")
        ? { responses: ["Grbl 1.1h ['$' for help]"], drained: [] }
        : { responses: ["ok"], drained: [] }
    );

    const result = await streamJob(testGcode, {
      label: "Material test",
      session: (await freshSession("Material test"))!,
    });
    expect(result.endState).toBe("aborted");
    expect(consoleTexts()).toContain("Material test aborted -- machine was reset mid-line");
    expect(useStore.getState().jobRunning).toBe(false);
    // Safety volley fired via serial_stop
    expect(mockInvoke).toHaveBeenCalledWith("serial_stop");
  });

  it("aborts material test on ALARM without emergencyStop", async () => {
    mockSerial((cmd) =>
      cmd.startsWith("G1")
        ? { responses: ["ALARM:1"], drained: [] }
        : { responses: ["ok"], drained: [] }
    );

    const result = await streamJob(testGcode, {
      label: "Material test",
      session: (await freshSession("Material test"))!,
    });
    expect(result.endState).toBe("alarm");
    expect(consoleTexts()).toContain(
      "Material test stopped: the controller reported an alarm. Check that the laser is off, then Home or Unlock."
    );
    expect(useStore.getState().jobRunning).toBe(false);
    // GRBL is locked: no stop fires
    expect(mockInvoke).not.toHaveBeenCalledWith("serial_stop");
  });
});

// ---------------------------------------------------------------------------
// P1-B A1: Pause/Resume volley contract — the exact byte sequences the
// frontend must emit. These pin the F13 deadlock fix: only realtime bytes,
// never line-based M5/M3 in Hold state.
// ---------------------------------------------------------------------------

describe("pauseJob becomes stop / resumeJob contract (B4)", () => {
  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    localStorage.clear();
    seedReadyToStart();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (recorder) {
      await recorder.dispose();
    }
  });

  it("pauseJob routes through emergencyStop (serial_stop), not feed hold", async () => {
    const calls: string[] = [];
    mockInvoke.mockImplementation(async (cmd: string) => {
      calls.push(cmd);
      if (cmd === "serial_stop") {
        return {
          outcome: "confirmed",
          epochBefore: 1,
          epochAfter: 2,
          messages: ["STOP: 0x18 sent"],
        };
      }
      return undefined;
    });

    useStore.setState({ jobRunning: true });
    await pauseJob();

    // pauseJob must call serial_stop (via emergencyStop), NOT send 0x21
    expect(calls).toContain("serial_stop");
    expect(calls).not.toContain("serial_send_byte");
    // jobRunning must be false (pause is stop)
    expect(useStore.getState().jobRunning).toBe(false);
    // Must surface the explicit message
    expect(consoleTexts()).toContain(
      "Paused jobs cannot resume until a dark hold is qualified on hardware; the job has been stopped."
    );
  });

  it("pauseJob does NOT emit 0x9E (the toggle that re-arms the beam)", async () => {
    const calls: string[] = [];
    mockInvoke.mockImplementation(async (cmd: string, args?: { byte?: number }) => {
      if (cmd === "serial_send_byte") calls.push(`byte(${args?.byte?.toString(16)})`);
      else calls.push(cmd);
      if (cmd === "serial_stop") {
        return { outcome: "confirmed", epochBefore: 1, epochAfter: 2, messages: [] };
      }
      return undefined;
    });

    useStore.setState({ jobRunning: true });
    await pauseJob();

    expect(calls).not.toContain("byte(9e)");
  });

  it("pauseJob cannot resume a job (sends no cycle resume)", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "serial_stop") {
        return { outcome: "confirmed", epochBefore: 1, epochAfter: 2, messages: [] };
      }
      return undefined;
    });

    useStore.setState({ jobRunning: true });
    await pauseJob();

    // After pauseJob, jobRunning is false — resume is impossible
    expect(useStore.getState().jobRunning).toBe(false);
  });

  it("resumeJob emits [~ (0x7E)] only — no line M3 re-enable", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));

    await resumeJob();

    // Exact volley: cycle resume byte only
    expect(sentBytes()).toEqual([0x7e]);
    expect(sentCommands()).not.toContain("M3");
    expect(sentCommands()).toHaveLength(0);
  });

  it("PAUSE button routes through pauseJob (stop, not hold)", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "serial_stop") {
        return {
          outcome: "confirmed",
          epochBefore: 1,
          epochAfter: 2,
          messages: ["STOP: 0x18 sent"],
        };
      }
      return undefined;
    });

    useStore.setState({ jobRunning: true, machineState: "run" });
    const { getByText } = render(<JobActionBar />);

    fireEvent.click(getByText("PAUSE"));

    await waitFor(() => expect(useStore.getState().jobRunning).toBe(false));
    expect(consoleTexts()).toContain(
      "Paused jobs cannot resume until a dark hold is qualified on hardware; the job has been stopped."
    );
  });
});

// ---------------------------------------------------------------------------
// B4: emergencyStop routes through native serial_stop — no TS-side bytes.
// The old A6 edge cases (feed-hold retry, narrowed M5 gate) are deleted:
// serial_stop handles retry and sends 0x18 only (no hold, no M5).
// ---------------------------------------------------------------------------

describe("emergencyStop — native stop contract (B4)", () => {
  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    localStorage.clear();
    seedReadyToStart();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (recorder) {
      await recorder.dispose();
    }
  });

  it("sets alarm on submissionFailed (Rust could not send 0x18)", async () => {
    mockInvoke.mockResolvedValueOnce({
      outcome: "submissionFailed",
      epoch: 1,
      error: "not connected",
      messages: [
        "STOP failed: could not send reset. Use the machine's physical emergency stop. Beam state unqualified.",
      ],
    });

    await machineConnection.emergencyStop();

    expect(useStore.getState().machineState).toBe("alarm");
    expect(consoleTexts()).toContain(
      "STOP failed: could not send reset. Use the machine's physical emergency stop. Beam state unqualified."
    );
  });

  it("handles IPC rejection gracefully", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("channel closed"));

    await machineConnection.emergencyStop();

    expect(useStore.getState().machineState).toBe("alarm");
    expect(consoleTexts().some((t) => t.includes("Beam state unqualified"))).toBe(true);
  });
});

describe("S1 — one admission for four doors", () => {
  const LASER_REASON = "Laser mode is off ($32=0). Press Enable Laser Mode in the Machine panel.";

  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    resetStatusConsumer();
    _mockSeq = 0;
    localStorage.clear();
    seedReadyToStart();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (recorder) {
      await recorder.dispose();
    }
  });

  /** Every powered/motion write the recorder saw (line sends and streamed jobs). */
  function powerWrites() {
    return recorder
      .allRecords()
      .filter((r) => r.command === "serial_send" || r.command === "serial_stream_job");
  }

  it("S1-M3: main FRAME handler with laser mode off and fresh G-code makes zero sends", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);
    useStore.setState({ grblLaserMode: false });
    fireEvent.click(getByText("FRAME")); // synchronous: button not yet re-rendered disabled
    await waitFor(() => expect(consoleTexts()).toContain(LASER_REASON));
    expect(powerWrites()).toEqual([]);
    expect(recorder.findRecords("serial_job_begin")).toEqual([]);
  });

  it("S1-M10: main FRAME handler with stale G-code makes zero sends", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);
    useStore.setState({ gcodeStale: true });
    fireEvent.click(getByText("FRAME"));
    await waitFor(() => expect(consoleTexts()).toContain("Design changed -- regenerate G-code"));
    // Give any (wrongly) admitted frame a chance to reach the wire.
    await new Promise((r) => setTimeout(r, 50));
    expect(powerWrites()).toEqual([]);
    expect(recorder.findRecords("serial_job_begin")).toEqual([]);
  });

  it("S1-M4: main FRAME button is disabled when status is stale", () => {
    useStore.setState({ statusStale: true });
    const { getByText } = render(<JobActionBar />);
    const frame = getByText("FRAME") as HTMLButtonElement;
    expect(frame.disabled).toBe(true);
    expect(frame.title).toBe("Machine status stale — waiting for a fresh status report");
    // Positive sibling: fresh status enables it.
    cleanup();
    useStore.setState({ statusStale: false });
    const again = render(<JobActionBar />);
    expect((again.getByText("FRAME") as HTMLButtonElement).disabled).toBe(false);
  });

  it("S1-M5: a console $32=0 clears laser mode and START then refuses", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const { getByText } = render(<JobActionBar />);
    await machineConnection.send("$32=0"); // what Console.tsx sends
    fireEvent.click(getByText("START"));
    await waitFor(() => expect((getByText("START") as HTMLButtonElement).title).toBe(LASER_REASON));
    expect((getByText("START") as HTMLButtonElement).disabled).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(sentCommands()).toEqual(["$32=0"]);
    expect(useStore.getState().grblLaserMode).toBe(false);
  });

  describe("material test dialog", () => {
    it("S1-M1: grid send with laser mode off makes zero sends; dialog stays open; reason names $32", async () => {
      mockSerial(() => ({ responses: ["ok"], drained: [] }));
      const onClose = vi.fn();
      const { getByText, getByLabelText } = render(<MaterialTestDialog open onClose={onClose} />);
      // Labels engrave real text, whose font does not load under jsdom.
      fireEvent.click(getByLabelText("Labels"));
      useStore.setState({ grblLaserMode: false });
      fireEvent.click(getByText("Send to Machine"));
      await waitFor(() => expect(consoleTexts()).toContain(LASER_REASON));
      await new Promise((r) => setTimeout(r, 50));
      expect(powerWrites()).toEqual([]);
      expect(recorder.findRecords("serial_job_begin")).toEqual([]);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("S1-M2: material FRAME with laser mode off makes zero sends; dialog stays open", async () => {
      mockSerial(() => ({ responses: ["ok"], drained: [] }));
      const onClose = vi.fn();
      const { getByText, getByLabelText } = render(<MaterialTestDialog open onClose={onClose} />);
      // Labels engrave real text, whose font does not load under jsdom.
      fireEvent.click(getByLabelText("Labels"));
      useStore.setState({ grblLaserMode: false });
      fireEvent.click(getByText("Frame"));
      await waitFor(() => expect(consoleTexts()).toContain(LASER_REASON));
      await new Promise((r) => setTimeout(r, 50));
      expect(powerWrites()).toEqual([]);
      expect(recorder.findRecords("serial_job_begin")).toEqual([]);
      expect(onClose).not.toHaveBeenCalled();
    });

    // S3 rewrite of S1-M7: the grid is now generated in the machine's frame, so
    // on an origin-top machine it is ADMITTED and every Y it sends is <= 0. The
    // S1 bounds gate still sees originTop (re-pinned by S3-M15).
    it("S1-M7 (S3): an origin-top grid is admitted and lands in negative Y", async () => {
      mockSerial(() => ({ responses: ["ok"], drained: [] }));
      const onClose = vi.fn();
      const { getByText, getByLabelText } = render(<MaterialTestDialog open onClose={onClose} />);
      // Labels engrave real text, whose font does not load under jsdom.
      fireEvent.click(getByLabelText("Labels"));
      useStore.setState({ originTop: true }); // after render: exercise the click-time read
      fireEvent.click(getByText("Send to Machine"));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      await waitFor(() => expect(useStore.getState().jobRunning).toBe(false), { timeout: 5000 });
      expect(recorder.findRecords("serial_job_begin").length).toBe(1);
      const ys = sentCommands().flatMap((c) =>
        [...c.split(";")[0].matchAll(/Y(-?\d*\.?\d+)/g)].map((m) => Number(m[1]))
      );
      expect(ys.some((y) => y < 0)).toBe(true);
      for (const y of ys) expect(y).toBeLessThanOrEqual(0);
    });

    it("S1-D1: a refusal renders in the dialog as an alert with the console closed", async () => {
      useStore.setState({ showConsole: false });
      mockSerial(() => ({ responses: ["ok"], drained: [] }));
      const onClose = vi.fn();
      const { getByText, getByLabelText, queryByRole, rerender } = render(
        <MaterialTestDialog open onClose={onClose} />
      );
      fireEvent.click(getByLabelText("Labels"));
      expect(queryByRole("alert")).toBeNull();
      useStore.setState({ grblLaserMode: false });
      fireEvent.click(getByText("Send to Machine"));
      await waitFor(() => expect(queryByRole("alert")?.textContent).toBe(LASER_REASON));
      expect(useStore.getState().showConsole).toBe(false);
      expect(powerWrites()).toEqual([]);
      // Closing the dialog clears it.
      rerender(<MaterialTestDialog open={false} onClose={onClose} />);
      rerender(<MaterialTestDialog open onClose={onClose} />);
      expect(queryByRole("alert")).toBeNull();
    });

    it.each([
      ["grblLaserMode false", { grblLaserMode: false }, LASER_REASON],
      [
        "workspaceVerified false",
        { workspaceVerified: false },
        "Confirm bed size first — Machine panel, Set bed size",
      ],
      [
        "statusStale true",
        { statusStale: true },
        "Machine status stale — waiting for a fresh status report",
      ],
    ] as const)("S1-D2: Send and Frame are disabled when %s", (_label, patch, reason) => {
      useStore.setState(patch);
      const { getByText } = render(<MaterialTestDialog open onClose={vi.fn()} />);
      const send = getByText("Send to Machine") as HTMLButtonElement;
      const frame = getByText("Frame") as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      expect(frame.disabled).toBe(true);
      expect(send.title).toBe(reason);
      expect(frame.title).toBe(reason);
    });

    it("S1-D3: Send and Frame are enabled in the ready state (positive sibling)", () => {
      const { getByText } = render(<MaterialTestDialog open onClose={vi.fn()} />);
      expect((getByText("Send to Machine") as HTMLButtonElement).disabled).toBe(false);
      expect((getByText("Frame") as HTMLButtonElement).disabled).toBe(false);
    });

    it("S1-C3: grid is admitted with bed verified, laser on, idle and NO design G-code", async () => {
      useStore.setState({ gcodeResult: null, gcodeStale: true });
      mockSerial(() => ({ responses: ["ok"], drained: [] }));
      const onClose = vi.fn();
      const { getByText, getByLabelText } = render(<MaterialTestDialog open onClose={onClose} />);
      // Labels engrave real text, whose font does not load under jsdom.
      fireEvent.click(getByLabelText("Labels"));
      fireEvent.click(getByText("Send to Machine"));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      await waitFor(() => expect(useStore.getState().jobRunning).toBe(false), { timeout: 5000 });
      expect(recorder.findRecords("serial_job_begin").length).toBe(1);
      expect(powerWrites().length).toBeGreaterThan(0);
    });
  });
});

// ---------------------------------------------------------------------------
// S3 — MachinePanel and StatusBar: the bed confirmation is remembered per
// machine (kerf-f1 b), the jog gate is visible (kerf-f1 a), and a stale status
// never shows a green "Ready" (Jen C3).
// ---------------------------------------------------------------------------
describe("S3 — MachinePanel and StatusBar", () => {
  const KEYED = ["$3=0", "$23=0", "$32=1", "$100=80", "$101=80", "ok"];

  function mockPanelMachine(settings: string[]) {
    let seq = 0;
    mockInvoke.mockImplementation(async (cmd: string, args?: { command?: string }) => {
      if (cmd === "serial_connect") return { banner: "Grbl 1.1h ['$' for help]", connId: 1 };
      if (cmd === "list_serial_ports") return [];
      if (cmd === "serial_send" && args?.command === "$$")
        return { responses: settings, drained: [] };
      if (cmd === "serial_send") return { responses: ["ok"], drained: [] };
      if (cmd === "serial_get_status") {
        seq++;
        return {
          status: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
          events: [],
          kind: "report",
          snapshot: {
            epoch: 1,
            seq,
            state: "idle",
            positionKind: "MPos",
            position: [0, 0, 0],
            wco: null,
            feed: 0,
            spindle: 0,
            accessory: "Unknown",
            units: "Unknown",
            raw: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
            unknownFields: [],
          },
        };
      }
      return undefined;
    });
  }

  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    resetStatusConsumer();
    _testResetJogAndBedState();
    localStorage.clear();
    seedReadyToStart();
    useStore.setState({ positionKind: "machine", workCoordOffset: { x: 0, y: 0 } });
    seedTrusted();
  });

  afterEach(async () => {
    cleanup();
    if (useStore.getState().machineConnected) await machineConnection.disconnect();
  });

  async function reconnect(port = "/dev/ttyUSB0") {
    await machineConnection.disconnect();
    useStore.setState({ workspaceWidth: 500, workspaceHeight: 300 });
    await machineConnection.connect(port, 115200);
  }

  it("kerf-f1 (b): Confirm in the panel is remembered for this machine across a reconnect", async () => {
    mockPanelMachine(KEYED);
    useStore.setState({ machineConnected: false, workspaceVerified: false });
    await machineConnection.connect("/dev/ttyUSB0", 115200);
    expect(useStore.getState().workspaceVerified).toBe(false);
    const { getByText, getByDisplayValue } = render(<MachinePanel />);
    expect(
      getByText(
        "Check the bed size, and Origin below, before jogging or cutting. The size offered may come from the project you opened."
      )
    ).toBeTruthy();
    fireEvent.click(getByText("Set bed size"));
    getByText("The width and height the laser head can reach, in mm.");
    const wInput = getByDisplayValue("500");
    const hInput = getByDisplayValue("300");
    fireEvent.change(wInput, { target: { value: "300" } });
    fireEvent.change(hInput, { target: { value: "200" } });
    fireEvent.click(getByText("Confirm"));
    expect(useStore.getState().workspaceVerified).toBe(true);
    await reconnect();
    const st = useStore.getState();
    expect(st.workspaceVerified).toBe(true);
    expect([st.workspaceWidth, st.workspaceHeight]).toEqual([300, 200]);
  });

  it("N7: an empty width is refused in plain words, the inputs stay open, nothing remembered", async () => {
    mockPanelMachine(KEYED);
    useStore.setState({ machineConnected: false, workspaceVerified: false });
    await machineConnection.connect("/dev/ttyUSB0", 115200);
    const { getByText, getByDisplayValue } = render(<MachinePanel />);
    fireEvent.click(getByText("Set bed size"));
    fireEvent.change(getByDisplayValue("500"), { target: { value: "" } });
    fireEvent.click(getByText("Confirm"));
    expect(useStore.getState().workspaceVerified).toBe(false);
    expect(localStorage.getItem("kerf-bed-confirmations")).toBeNull();
    expect(consoleTexts()).toContain(
      "Bed size not set — enter a width and height in mm, both above 0."
    );
    getByText("The width and height the laser head can reach, in mm.");
    // Jen S3: the refusal is visible on screen, not only in the console.
    const alert = getByText("Enter a width and height in mm, both above 0.");
    expect(alert.getAttribute("role")).toBe("alert");
  });

  it("Jen S3: a valid Confirm shows no bed alert (positive sibling)", async () => {
    mockPanelMachine(KEYED);
    useStore.setState({ machineConnected: false, workspaceVerified: false });
    await machineConnection.connect("/dev/ttyUSB0", 115200);
    const { getByText, queryByRole } = render(<MachinePanel />);
    fireEvent.click(getByText("Set bed size"));
    fireEvent.click(getByText("Confirm"));
    expect(useStore.getState().workspaceVerified).toBe(true);
    expect(queryByRole("alert")).toBeNull();
  });

  it("Jen S3: a jog refused at the edge shows its reason in the note slot", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    useStore.setState({ statusStale: false, machinePosition: { x: 0, y: 0, z: 0 } });
    const { getByText, getByTitle, getByTestId, queryByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    expect(queryByTestId("jog-blocked-note")).toBeNull();
    fireEvent.click(getByTitle("X-"));
    await waitFor(() => expect(getByTestId("jog-blocked-note").textContent).toBe(JOG_REASON_EDGE));
    expect(consoleTexts()).toContain(JOG_REASON_EDGE);
    expect(sentCommands()).toEqual([]);
  });

  it.each([
    ["bed unconfirmed", { workspaceVerified: false }, JOG_REASON_BED],
    ["status stale", { statusStale: true }, JOG_REASON_STALE],
    ["offset unknown", { workCoordOffset: { x: NaN, y: NaN } }, JOG_REASON_OFFSET],
  ] as const)("Jen S3: POSITION is disabled with its reason when %s", (_l, patch, reason) => {
    useStore.setState({ statusStale: false, ...patch });
    const { getByText } = render(<MachinePanel />);
    const pos = getByText("Position") as HTMLButtonElement;
    expect(pos.disabled).toBe(true);
    expect(pos.title).toBe(reason);
    expect(pos.style.opacity).toBe("0.4");
  });

  it("Jen S3: POSITION is enabled when jogTo would accept (positive sibling)", () => {
    useStore.setState({ statusStale: false });
    const { getByText } = render(<MachinePanel />);
    expect((getByText("Position") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a remembered bed shows who set it, with a Change button that opens the inputs", async () => {
    mockPanelMachine(KEYED);
    useStore.setState({ machineConnected: false, workspaceVerified: false });
    await machineConnection.connect("/dev/ttyUSB0", 115200);
    machineConnection.confirmBedSize(300, 200);
    await reconnect();
    const { getByText, queryByText } = render(<MachinePanel />);
    await waitFor(() =>
      expect(getByText("Bed 300 × 200 mm — you confirmed this size earlier.")).toBeTruthy()
    );
    expect(queryByText("The width and height the laser head can reach, in mm.")).toBeNull();
    fireEvent.click(getByText("Change"));
    getByText("The width and height the laser head can reach, in mm.");
  });

  it("an unconfirmed bed disables all four jog buttons and says why, visibly", () => {
    useStore.setState({ workspaceVerified: false, statusStale: false });
    const { getByText, getAllByTitle, getByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    // Four arrows plus POSITION (Jen S3) share the reason.
    const buttons = (getAllByTitle(JOG_REASON_BED) as HTMLButtonElement[]).filter(
      (b) => b.tagName === "BUTTON" && b.textContent !== "Position"
    );
    expect(buttons).toHaveLength(4);
    for (const b of buttons) expect(b.disabled).toBe(true);
    expect(getByTestId("jog-blocked-note").textContent).toBe(JOG_REASON_BED);
  });

  it("jog buttons are enabled and titled by axis when the gate is clear (positive sibling)", () => {
    const { getByText, getByTitle, queryByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    for (const t of ["Y+", "X-", "X+", "Y-"]) {
      expect((getByTitle(t) as HTMLButtonElement).disabled).toBe(false);
    }
    expect(queryByTestId("jog-blocked-note")).toBeNull();
  });

  // ── B4 T-P1: the panel reads the motion-trust scalars ─────────────────────
  const homeKey = (container: HTMLElement) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === "\u2302") ?? null;
  const arrowsAndPosition = (getAllByTitle: (t: string) => HTMLElement[], reason: string) =>
    (getAllByTitle(reason) as HTMLButtonElement[]).filter((e) => e.tagName === "BUTTON");

  it.each([
    ["HOME", { trustHomed: false }, JOG_REASON_HOME],
    ["UNITS", { trustUnitsMm: false }, JOG_REASON_UNITS],
    ["MOTION (pending)", { motionPending: true }, JOG_REASON_MOTION],
    ["MOTION (not observed)", { trustObserved: false }, JOG_REASON_MOTION],
  ] as const)(
    "T-P1: %s reaches every arrow, POSITION and the slot verbatim",
    (_l, patch, reason) => {
      useStore.getState().setTrust(patch);
      const { getByText, getAllByTitle, getByTestId } = render(<MachinePanel />);
      fireEvent.click(getByText("Positioning (10mm)"));
      const all = arrowsAndPosition(getAllByTitle, reason);
      expect(all.map((b) => b.textContent).filter((t) => t === "Position")).toHaveLength(1);
      expect(all).toHaveLength(5);
      for (const b of all) {
        expect(b.disabled).toBe(true);
        expect(b.style.opacity).toBe("0.4");
      }
      expect(getByTestId("jog-blocked-note").textContent).toBe(reason);
    }
  );

  it("Jen B4 copy: UNITS says what sending $$ achieves", () => {
    expect(JOG_REASON_UNITS).toBe(
      "Jogging is off until Kerf reads $13=0 (positions in mm) from the machine. Reconnect, or send $$ to re-read its settings"
    );
  });

  it("T-P1: NO_HOMING ($22=0) reaches the arrows and POSITION; the Home key keeps its own title", () => {
    useStore.setState({ grblHoming: false, homingSetting: "off" });
    const { getByText, getAllByTitle, getByTestId, container } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    const all = arrowsAndPosition(getAllByTitle, JOG_REASON_NO_HOMING);
    expect(all).toHaveLength(5);
    for (const b of all) expect(b.disabled).toBe(true);
    expect(getByTestId("jog-blocked-note").textContent).toBe(JOG_REASON_NO_HOMING);
    const home = homeKey(container)!;
    expect(home.title).toBe("Home disabled — homing is off ($22=0)");
    expect(home.disabled).toBe(true);
  });

  it("T-P1 order: not homed and a command pending reads HOME, not MOTION", () => {
    useStore.getState().setTrust({ trustHomed: false, motionPending: true, trustObserved: false });
    const { getByText, getByTestId, container } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    expect(getByTestId("jog-blocked-note").textContent).toBe(JOG_REASON_HOME);
    expect(getByText("Position").title).toBe(JOG_REASON_HOME);
    // Home waits for the pending command, then is the live recovery while
    // jogging is blocked for HOME.
    const home = homeKey(container)!;
    expect(home.disabled).toBe(true);
    act(() => useStore.getState().setTrust({ motionPending: false }));
    expect(getByTestId("jog-blocked-note").textContent).toBe(JOG_REASON_HOME);
    expect(home.title).toBe("Home ($H)");
    expect(home.disabled).toBe(false);
  });

  it("T-P1 positive sibling: every trust scalar true clears the gate (titles by axis, no slot)", () => {
    const { getByText, getByTitle, queryByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    for (const t of ["Y+", "X-", "X+", "Y-"]) {
      const b = getByTitle(t) as HTMLButtonElement;
      expect(b.disabled).toBe(false);
      expect(b.style.opacity).toBe("1");
    }
    const pos = getByText("Position") as HTMLButtonElement;
    expect(pos.disabled).toBe(false);
    expect(pos.title).toBe("");
    expect(queryByTestId("jog-blocked-note")).toBeNull();
  });

  it("Jen C1: the note slot is a fixed 45 px box: empty, one line and three lines alike", () => {
    const { getByText, getByTestId, queryByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    const slot = getByTestId("jog-note-slot");
    const box = () => [
      slot.style.height,
      slot.style.marginBottom,
      slot.style.alignSelf,
      slot.style.overflow,
    ];
    expect(queryByTestId("jog-blocked-note")).toBeNull();
    expect(box()).toEqual(["45px", "4px", "stretch", "hidden"]);
    for (const patch of [{ trustHomed: false }, { trustHomed: true, trustUnitsMm: false }]) {
      act(() => useStore.getState().setTrust(patch));
      expect(getByTestId("jog-note-slot")).toBe(slot);
      expect(box()).toEqual(["45px", "4px", "stretch", "hidden"]);
      const note = getByTestId("jog-blocked-note");
      expect(note.style.lineHeight).toBe("15px");
      expect(note.style.marginBottom).toBe("");
      expect(note.style.webkitLineClamp).toBe("3");
      expect(note.title).toBe(note.textContent);
    }
  });

  it("Jen C2/C4 copy: the position and stale hold texts", () => {
    expect(JOG_HOLD_POSITION).toBe(
      "The machine isn't reporting the head's position from home, and jogging needs it. Set $10 in the machine settings to machine position (MPos)."
    );
    expect(JOG_HOLD_STALE).toBe(
      "Kerf hasn't had a status report from the machine for a few seconds, so the status reads Stale. If it doesn't recover on its own, reconnect."
    );
  });

  describe("T-P1 hold note (fake timers)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("5 s of MOTION swaps the slot to the cause, which follows the store in place", () => {
      useStore.getState().setTrust({ motionPending: true, trustObserved: false });
      const { getByText, getByTestId, getAllByTitle } = render(<MachinePanel />);
      fireEvent.click(getByText("Positioning (10mm)"));
      const slot = () => getByTestId("jog-blocked-note");
      act(() => void vi.advanceTimersByTime(4999));
      expect(slot().textContent).toBe(JOG_REASON_MOTION);
      act(() => void vi.advanceTimersByTime(1));
      expect(slot().textContent).toBe(JOG_HOLD_COMMAND);
      expect(slot().style.color).toBe("var(--text-secondary)");
      // The tooltip keeps the reason; only the slot states the recovery.
      expect(arrowsAndPosition(getAllByTitle, JOG_REASON_MOTION)).toHaveLength(5);
      act(() => useStore.setState({ motionPending: false, machineState: "idle" }));
      expect(slot().textContent).toBe(JOG_HOLD_POSITION);
      act(() => useStore.setState({ machineState: "run" }));
      expect(slot().textContent).toBe(JOG_HOLD_STATE);
      act(() => useStore.setState({ motionPending: true }));
      expect(slot().textContent).toBe(JOG_HOLD_COMMAND);
      // One line: the reason is replaced, never stacked under the note.
      expect(getByText("Positioning (10mm)").parentElement?.textContent).not.toContain(
        JOG_REASON_MOTION
      );
    });

    it("Jen C4: cause order is command, stale, position, state", () => {
      useStore.getState().setTrust({ motionPending: true, trustObserved: false });
      const { getByText, getByTestId } = render(<MachinePanel />);
      fireEvent.click(getByText("Positioning (10mm)"));
      const slot = () => getByTestId("jog-blocked-note");
      act(() => void vi.advanceTimersByTime(5000));
      act(() => useStore.setState({ statusStale: true }));
      expect(slot().textContent).toBe(JOG_HOLD_COMMAND);
      // Razor N3: idle, not observed, stale reads STALE, not POSITION.
      act(() => useStore.setState({ motionPending: false, machineState: "idle" }));
      expect(slot().textContent).toBe(JOG_HOLD_STALE);
      expect(slot().title).toBe(JOG_HOLD_STALE);
      act(() => useStore.setState({ machineState: "run" }));
      expect(slot().textContent).toBe(JOG_HOLD_STALE);
      act(() => useStore.setState({ statusStale: false }));
      expect(slot().textContent).toBe(JOG_HOLD_STATE);
      act(() => useStore.setState({ machineState: "idle" }));
      expect(slot().textContent).toBe(JOG_HOLD_POSITION);
    });

    it("a reason change clears the timer; MOTION again starts a fresh 5 s", () => {
      useStore.getState().setTrust({ motionPending: true });
      const { getByText, getByTestId } = render(<MachinePanel />);
      fireEvent.click(getByText("Positioning (10mm)"));
      const slot = () => getByTestId("jog-blocked-note");
      act(() => void vi.advanceTimersByTime(4000));
      act(() => useStore.getState().setTrust({ trustHomed: false }));
      expect(slot().textContent).toBe(JOG_REASON_HOME);
      act(() => void vi.advanceTimersByTime(4000));
      expect(slot().textContent).toBe(JOG_REASON_HOME);
      act(() => useStore.getState().setTrust({ trustHomed: true }));
      act(() => void vi.advanceTimersByTime(4999));
      expect(slot().textContent).toBe(JOG_REASON_MOTION);
      act(() => void vi.advanceTimersByTime(1));
      expect(slot().textContent).toBe(JOG_HOLD_COMMAND);
      act(() => useStore.getState().setTrust({ motionPending: false, trustObserved: true }));
      expect(() => getByTestId("jog-blocked-note")).toThrow();
      // A hold note once shown does not carry over: MOTION again restarts the 5 s.
      act(() => useStore.getState().setTrust({ motionPending: true }));
      expect(slot().textContent).toBe(JOG_REASON_MOTION);
      act(() => void vi.advanceTimersByTime(4999));
      expect(slot().textContent).toBe(JOG_REASON_MOTION);
    });
  });

  it("T-P1 flash: a handler-side MOTION refusal reaches the slot in warm", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    // Gate clear, but no basis seq: jog() prints MOTION from the handler.
    useStore.getState().setTrust({ basisSeq: null });
    const { getByText, getByTitle, getByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    fireEvent.click(getByTitle("X+"));
    await waitFor(() =>
      expect(getByTestId("jog-blocked-note").textContent).toBe(JOG_REASON_MOTION)
    );
    expect(getByTestId("jog-blocked-note").style.color).toBe("var(--accent-warm)");
    expect(sentCommands()).toEqual([]);
  });

  it("Razor b4 W1: the flash still shows the refusal with the console at its cap", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const add = useStore.getState().addConsoleLine;
    for (let i = 0; i < 600; i++) add(`prefill ${i}`, "info");
    expect(useStore.getState().consoleLines).toHaveLength(501);
    useStore.getState().setTrust({ basisSeq: null });
    const { getByText, getByTitle, getByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    fireEvent.click(getByTitle("X+"));
    await waitFor(() =>
      expect(getByTestId("jog-blocked-note").textContent).toBe(JOG_REASON_MOTION)
    );
    expect(getByTestId("jog-blocked-note").style.color).toBe("var(--accent-warm)");
  });

  it("Razor b4 W1 sibling: a warning from before the click is never flashed", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const add = useStore.getState().addConsoleLine;
    for (let i = 0; i < 600; i++) add(`prefill ${i}`, "info");
    add("an older warning", "warning");
    const { getByText, getByTitle, queryByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    fireEvent.click(getByTitle("X+"));
    await waitFor(() => expect(sentCommands()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    // The sent jog shows the standing MOTION reason (provisional), not a flash.
    const note = queryByTestId("jog-blocked-note");
    expect(note?.textContent).toBe(JOG_REASON_MOTION);
    expect(note?.style.color).toBe("var(--text-secondary)");
  });

  it("Stage 2.8 C1: a STOP during a held jog that then returns ok flashes nothing", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const base = mockInvoke.getMockImplementation() as (c: string, a?: unknown) => Promise<unknown>;
    let release: (v: unknown) => void = () => {};
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === "serial_send" ? new Promise((r) => (release = r)) : base(cmd, args)
    );
    const { getByText, getByTitle, getByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(getByTitle("X+"));
      act(() => void vi.advanceTimersByTime(5000));
      await waitFor(() =>
        expect(getByTestId("jog-blocked-note").textContent).toBe(JOG_HOLD_COMMAND)
      );
      await act(async () => machineConnection.emergencyStop());
      expect(consoleTexts()).toContain("Emergency stop initiated");
      await act(async () => release({ responses: ["ok"], drained: [], connId: 0 }));
      await act(async () => void vi.advanceTimersByTime(50));
      const note = getByTestId("jog-blocked-note");
      expect(note.textContent).toBe(JOG_REASON_HOME);
      expect(note.style.color).toBe("var(--text-secondary)");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["an ALARM reply", async () => ({ responses: ["ALARM:2"], drained: [] }), "ALARM:2"],
    [
      "a not-admitted refusal",
      async () => Promise.reject("refused: not-admitted: session not active (phase=stopping)"),
      "Not sent: refused: not-admitted: session not active (phase=stopping)",
    ],
    [
      "a failed send (port gone)",
      async () => Promise.reject("port closed"),
      "Send failed: port closed",
    ],
  ] as const)("Razor RN3: the click flashes its own outcome for %s", async (_l, onSend, shown) => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const base = mockInvoke.getMockImplementation() as (c: string, a?: unknown) => Promise<unknown>;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === "serial_send" ? onSend() : base(cmd, args)
    );
    const { getByText, getByTitle, getByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    fireEvent.click(getByTitle("X+"));
    await waitFor(() => expect(getByTestId("jog-blocked-note").textContent).toBe(shown));
    expect(getByTestId("jog-blocked-note").style.color).toBe("var(--accent-warm)");
  });

  it("Stage 2.8 C1 positive: a controller error:N reply to the click still flashes", async () => {
    mockSerial(() => ({ responses: ["error:15"], drained: [] }));
    const { getByText, getByTitle, getByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    fireEvent.click(getByTitle("X+"));
    await waitFor(() => expect(getByTestId("jog-blocked-note").textContent).toBe("error:15"));
    expect(getByTestId("jog-blocked-note").style.color).toBe("var(--accent-warm)");
  });

  it.each([
    [
      "disconnected",
      { machineConnected: false, machineState: "disconnected" },
      "Home disabled — machine not connected",
    ],
    ["a job running", { jobRunning: true }, "Home disabled — a job is running"],
    ["$22=0", { homingSetting: "off" }, "Home disabled — homing is off ($22=0)"],
    ["$22 unread", { grblHoming: false, homingSetting: "unread" }, "Home ($H)"],
    ["clear", {}, "Home ($H)"],
  ] as const)("Stage 2.8 C2: the action-row HOME titles its state (%s)", (_l, patch, title) => {
    useStore.setState(patch);
    const { getAllByText } = render(<MachinePanel />);
    const btn = getAllByText(/^Home$/i).find((e) => e.tagName === "BUTTON") as HTMLButtonElement;
    expect(btn.title).toBe(title);
  });

  it("T-P1 flash: a native refused: line reaches the slot in warm for 2 s", async () => {
    mockSerial(() => ({ responses: ["ok"], drained: [] }));
    const base = mockInvoke.getMockImplementation() as (c: string, a?: unknown) => Promise<unknown>;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === "serial_send"
        ? Promise.reject("refused: jog-basis: the head moved since Kerf last saw it")
        : base(cmd, args)
    );
    const { getByText, getByTitle, getByTestId, queryByTestId } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(getByTitle("X+"));
      const flashed = "Not sent: The head moved since Kerf last saw it";
      await waitFor(() => expect(getByTestId("jog-blocked-note").textContent).toBe(flashed));
      expect(getByTestId("jog-blocked-note").style.color).toBe("var(--accent-warm)");
      // The refusal revoked trust provisionally, so after the flash the slot
      // falls back to the standing reason, not to nothing.
      act(() => void vi.advanceTimersByTime(2000));
      expect(queryByTestId("jog-blocked-note")?.textContent).toBe(JOG_REASON_HOME);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["during a job", { jobRunning: true }, "Home disabled — a job is running"],
    [
      "when disconnected",
      { machineConnected: false, machineState: "disconnected" },
      "Home disabled — machine not connected",
    ],
  ] as const)("P70: the jog-pad Home key is off %s, with the reason", (_l, patch, title) => {
    useStore.setState(patch);
    const { getByText, container } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    const home = homeKey(container)!;
    expect(home.title).toBe(title);
    expect(home.disabled).toBe(true);
    // Jen C5: a dead key never carries the action accent.
    expect(home.style.background).toBe("var(--bg-input)");
  });

  it("P70 positive sibling: connected, idle, no job, $22=1: the Home key is live", () => {
    const { getByText, container } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    const home = homeKey(container)!;
    expect(home.title).toBe("Home ($H)");
    expect(home.disabled).toBe(false);
    expect(home.style.background).not.toBe("var(--bg-input)");
  });

  it("C3: a stale status reads Stale in the StatusBar, never Ready", () => {
    useStore.setState({ machineConnected: true, machineState: "idle", statusStale: true });
    const { getByText, queryByText } = render(<StatusBar />);
    expect(getByText("Stale")).toBeTruthy();
    expect(queryByText("Ready")).toBeNull();
    cleanup();
    useStore.setState({ statusStale: false });
    const fresh = render(<StatusBar />);
    expect(fresh.getByText("Ready")).toBeTruthy();
  });

  it("C3: the Machine header reads stale, not idle, while status is stale", () => {
    useStore.setState({ machineConnected: true, machineState: "idle", statusStale: true });
    const { getByText, queryByText } = render(<MachinePanel />);
    expect(getByText("stale")).toBeTruthy();
    expect(queryByText("idle")).toBeNull();
  });

  it("C3 control: disconnected reads Disconnected, not Stale", () => {
    useStore.setState({
      machineConnected: false,
      machineState: "disconnected",
      statusStale: true,
    });
    const { getByText, queryByText } = render(<StatusBar />);
    expect(getByText("Disconnected")).toBeTruthy();
    expect(queryByText("Stale")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// B1b: START, FRAME and Material Test's Send and Frame home the machine first,
// and say so. The real doors, stream, session, connection and status consumer
// run; only the IPC is a rig. It holds one job at a time, as native does.
// ---------------------------------------------------------------------------
describe("all four doors home the machine first (B1b)", { timeout: 20_000 }, () => {
  const DOORS = ["START", "FRAME", "Send", "Frame"] as const;
  type Door = (typeof DOORS)[number];
  const HOMING = ["M5", "$H"];
  const LOCKED = "The machine is locked. Check it, then press Home in the Machine panel.";
  const UNREAD =
    "Kerf hasn't read if this machine homes. Press Home in the Machine panel, or reconnect.";
  const MOVING = "The machine is still moving. Wait for it to stop.";
  const SHORT = "START and FRAME home first.";
  const changed = (door: Door) =>
    `The job changed before it could start, so nothing was sent. Press ${door} again.`;

  type Reply = string[] | Promise<string[]>;
  let machine: {
    state: "idle" | "run" | "alarm";
    homed: boolean;
    homing: "on" | "off" | "unread";
    resetLock: boolean;
    homeWorks: boolean;
    lost: boolean;
    stopSent: boolean;
  };
  let answers: Map<string, () => Reply>;
  /** Every line that reached the machine, in order. */
  let wire: string[];
  /** Looks at the page as each line arrives. */
  let onLine: ((line: string) => void) | null;
  let admitted: number | null;
  /** The answer to `serial_job_begin` waits for this, when set. */
  let opening: Promise<void> | null;
  let begins: number;
  let ends: number;
  let stops: number;
  let disconnects: number;

  beforeEach(() => {
    cleanup();
    localStorage.clear();
    _testResetJobSession();
    _testResetLedger();
    _testResetStopOutcome();
    _testResetHoming();
    _resetAnnounce();
    resetStatusConsumer();
    _mockSeq = 0;
    machine = {
      state: "idle",
      homed: false,
      homing: "on",
      resetLock: false,
      homeWorks: true,
      lost: false,
      stopSent: true,
    };
    answers = new Map();
    wire = [];
    onLine = null;
    admitted = null;
    opening = null;
    begins = ends = stops = disconnects = 0;
    seedReadyToStart();
    useStore.setState({ homingSetting: "on", trustUnitsMm: true });
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
      switch (cmd) {
        case "list_serial_ports":
          return [];
        case "serial_job_begin":
          if (admitted !== null) throw "cannot begin job: session not idle (phase=active)";
          admitted = ++begins;
          if (opening) await opening;
          return admitted;
        case "serial_job_end":
          admitted = null;
          ends++;
          return undefined;
        case "serial_send": {
          const line = String(args.command);
          wire.push(line);
          onLine?.(line);
          const responses = (await answers.get(line)?.()) ?? ["ok"];
          if (line === "$H" && machine.homeWorks && responses.includes("ok")) {
            machine.homed = true;
            machine.state = "idle";
          }
          return { responses, drained: [] };
        }
        case "serial_stop":
          stops++;
          machine.homed = false;
          return {
            outcome: machine.stopSent ? "confirmed" : "submissionFailed",
            epochBefore: 1,
            epochAfter: 2,
            messages: [],
          };
        case "serial_disconnect":
          disconnects++;
          return undefined;
        case "serial_get_status": {
          if (machine.lost) throw "disconnected: device gone";
          const word = { idle: "Idle", run: "Run", alarm: "Alarm" }[machine.state];
          const raw = `<${word}|MPos:0.000,0.000,0.000|FS:0,0|WCO:0.000,0.000,0.000>`;
          return {
            status: raw,
            events: [],
            kind: "report",
            snapshot: {
              epoch: 1,
              seq: ++_mockSeq,
              state: machine.state,
              positionKind: "MPos",
              position: [0, 0, 0],
              wco: [0, 0, 0],
              feed: 0,
              spindle: 0,
              accessory: "Unknown",
              units: "Mm",
              raw,
              unknownFields: [],
              homed: machine.homed,
              homing: machine.homing,
              resetLock: machine.resetLock,
              unitsMm: true,
              motionPending: false,
            },
          };
        }
        default:
          return undefined;
      }
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    _testResetJobSession();
    _testResetStopOutcome();
    _testResetHoming();
    _resetAnnounce();
    useStore.setState({ trustUnitsMm: false, jobRunning: false });
  });

  const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
  const text = (id: string) => byId(id)?.textContent ?? null;
  const program = () => wire.filter((line) => !HOMING.includes(line));
  const count = (line: string) => wire.filter((sent) => sent === line).length;

  /** The job bar, and the Material Test window when the door is in it. */
  function openDoor(door: Door): HTMLButtonElement {
    const inWindow = door === "Send" || door === "Frame";
    const view = render(
      <>
        <JobActionBar />
        {inWindow && <MaterialTestDialog open onClose={vi.fn()} />}
      </>
    );
    // Labels engrave real text, whose font does not load under jsdom.
    if (inWindow) fireEvent.click(view.getByLabelText("Labels"));
    return view.getByText(door === "Send" ? "Send to Machine" : door) as HTMLButtonElement;
  }

  /** Hold the answer to `line` until the returned function is called. */
  function hold(line: string): (reply: string[]) => void {
    let release!: (reply: string[]) => void;
    const held = new Promise<string[]>((resolve) => {
      release = resolve;
    });
    answers.set(line, () => held);
    return release;
  }

  const over = (jobs = 1) =>
    waitFor(
      () => {
        expect(ends).toBe(jobs);
        expect(useStore.getState().jobRunning).toBe(false);
      },
      { timeout: 15_000 }
    );
  const arrives = (line: string) => waitFor(() => expect(wire).toContain(line));
  /** The next status poll, as the app makes it once the job is over. */
  const poll = () => act(() => machineConnection.pollStatus());
  /** Long enough for anything wrongly let through to reach the wire. */
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));

  /** The door answered and nothing at all went out. */
  async function expectRefused(door: Door, button: HTMLButtonElement, reason: string) {
    // Send builds its program before it asks.
    await waitFor(() => expect(consoleTexts()).toContain(reason));
    await settle();
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(reason);
    expect(begins).toBe(0);
    if (door === "START" || door === "FRAME") expect(text("job-refusal")).toBe(reason);
  }

  // ---- What goes out, and when ----

  it.each(DOORS)("D1: %s, not homed: M5, then $H, then the program", async (door) => {
    fireEvent.click(openDoor(door));
    await over();
    expect(wire.slice(0, 2)).toEqual(HOMING);
    expect(count("$H")).toBe(1);
    expect(wire.slice(2).filter((line) => /^G[01]\b/.test(line)).length).toBeGreaterThan(0);
    expect(stops).toBe(0);
  });

  it.each(DOORS)("D2: %s: the words are there before the press and before $H", async (door) => {
    const atHome: (string | null)[] = [];
    onLine = (line) => {
      if (line === "$H") atHome.push(text("job-homing"));
    };
    const button = openDoor(door);
    const inWindow = door === "Send" || door === "Frame";
    expect(text(inWindow ? "material-test-homes-first" : "job-homing-line")).toBe(
      inWindow ? TEST_HOMES_FIRST_LINE : HOMES_FIRST_LINE
    );
    expect(button.title).toBe(inWindow ? TEST_HOMES_FIRST_LINE : HOMES_FIRST_LINE);
    fireEvent.click(button);
    await over();
    const what = door === "START" || door === "Send" ? "job" : "frame";
    expect(atHome).toEqual([
      `Homing first The ${what} starts when the head is home. STOP works now.`,
    ]);
    expect(byId("job-homing")).toBeNull();
  });

  it.each(
    DOORS.flatMap((door) => [
      [door, "a double click", [1, 2]] as const,
      [door, "two keyboard presses", [0, 0]] as const,
    ])
  )("D3: %s, %s, and more during homing: one $H", async (door, _how, details) => {
    const release = hold("$H");
    const button = openDoor(door);
    for (const detail of details) {
      fireEvent.mouseDown(button);
      fireEvent.click(button, { detail });
    }
    await arrives("$H");
    for (const detail of [0, 1, 2]) {
      fireEvent.mouseDown(button);
      fireEvent.click(button, { detail });
    }
    await settle();
    release(["ok"]);
    await over();
    expect(count("$H")).toBe(1);
    expect(begins).toBe(1);
  });

  it.each(DOORS)("D7: %s, homing off: no words, no $H, the bytes of a homed machine", async (d) => {
    const seen: (string | null)[] = [];
    onLine = () => seen.push(text("job-homing"));
    Object.assign(machine, { homed: true });
    useStore.setState({ trustHomed: true });
    fireEvent.click(openDoor(d));
    await over();
    const homed = wire;
    wire = [];
    cleanup();
    Object.assign(machine, { homed: false, homing: "off" });
    useStore.setState({ trustHomed: false, homingSetting: "off", motionPending: false });
    const button = openDoor(d);
    expect(byId("job-homing-line")).toBeNull();
    expect(byId("material-test-homes-first")).toBeNull();
    expect(button.title).not.toMatch(/home/i);
    fireEvent.click(button);
    await over(2);
    expect(wire.length).toBeGreaterThan(0);
    expect(wire).toEqual(homed);
    expect(wire).not.toContain("$H");
    expect(seen.every((words) => words === null)).toBe(true);
  });

  it("D8: FRAME, then START: one $H in all", async () => {
    const frame = openDoor("FRAME");
    fireEvent.click(frame);
    await over();
    await poll();
    expect(byId("job-homing-line")).toBeNull();
    fireEvent.click(frame.parentElement!.querySelector("[data-start-job]")!);
    await over(2);
    expect(count("$H")).toBe(1);
    expect(wire.slice(-2)).toEqual(["G1 X10 Y20", "G1 X50 Y80"]);
  });

  // ---- What refuses ----

  it.each(DOORS)("D4: %s homes out of Kerf's own reset's lock", async (door) => {
    Object.assign(machine, { state: "alarm", resetLock: true });
    answers.set("M5", () => (machine.state === "alarm" ? ["error:9"] : ["ok"]));
    useStore.setState({ machineState: "alarm", resetLock: true });
    fireEvent.click(openDoor(door));
    await over();
    expect(wire.slice(0, 2)).toEqual(HOMING);
    expect(program().length).toBeGreaterThan(0);
  });

  it.each(DOORS.flatMap((door) => [1, 2, 6, 8, 9, null].map((n) => [door, n] as const)))(
    "D4: %s does not home out of a lock after alarm %s",
    async (door, number) => {
      if (number !== null) useStore.getState().addConsoleLine(`ALARM:${number}`, "error");
      useStore.setState({ machineState: "alarm", resetLock: true });
      machine.state = "alarm";
      const button = openDoor(door);
      // Not in act: the click lands before the button has been drawn disabled.
      useStore.setState({ resetLock: false });
      fireEvent.click(button);
      await expectRefused(door, button, LOCKED);
      expect(wire).toEqual([]);
    }
  );

  it.each(DOORS)("D4: %s: the lock is judged again on the report just read", async (door) => {
    // The store still says Kerf's own reset did it.
    useStore.setState({ machineState: "alarm", resetLock: true });
    machine.state = "alarm";
    fireEvent.click(openDoor(door));
    await over();
    expect(wire).toEqual([]);
    expect(consoleTexts()).toContain(`The job was not started: ${LOCKED}`);
  });

  it("D4: with homing off the reason names Unlock, and Unlock can be pressed", async () => {
    useStore.setState({ machineState: "alarm", resetLock: true, homingSetting: "off" });
    const { getByText } = render(
      <>
        <MachinePanel />
        <JobActionBar />
      </>
    );
    expect(text("job-refusal")).toBe(
      "The machine is locked. Check it, then press Unlock in the Machine panel."
    );
    const unlock = getByText("Unlock ($X)") as HTMLButtonElement;
    expect(unlock.disabled).toBe(false);
    fireEvent.click(unlock);
    await arrives("$X");
  });

  it.each(DOORS)("D5: %s refuses the alarm Kerf shows after a failed stop", async (door) => {
    useStore.setState({ resetLock: true });
    machine.stopSent = false;
    const button = openDoor(door);
    await act(async () => void (await machineConnection.emergencyStop()));
    expect(useStore.getState().machineState).toBe("alarm");
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(LOCKED);
    fireEvent.click(button);
    await settle();
    expect(begins).toBe(0);
    expect(wire).toEqual([]);
  });

  it.each(DOORS)("D6: %s asks about an origin set before homing, and homes nothing", async (d) => {
    const button = openDoor(d);
    useStore.setState({ originQuestion: "beforeHome" });
    fireEvent.click(button);
    await expectRefused(
      d,
      button,
      "Your work origin was set before homing. In the Machine panel, press Home, then set it again."
    );
    expect(wire).toEqual([]);
  });

  it.each(DOORS)("D12: %s while Home is still going: still moving, and no job", async (door) => {
    const release = hold("$H");
    const button = openDoor(door);
    void machineConnection.home();
    fireEvent.click(button);
    await expectRefused(door, button, MOVING);
    expect(wire).toEqual(["$H"]);
    release(["ok"]);
    await settle();
    expect(wire).toEqual(["$H"]);
  });

  it.each(DOORS)("D14: %s, homing unread: refuses, and nothing is sent", async (door) => {
    machine.homing = "unread";
    const button = openDoor(door);
    useStore.setState({ homingSetting: "unread" });
    fireEvent.click(button);
    await expectRefused(door, button, UNREAD);
    expect(wire).toEqual([]);
  });

  it.each(DOORS)("D14: %s, unread in the report though the store says homed", async (door) => {
    machine.homing = "unread";
    useStore.setState({ trustHomed: true });
    fireEvent.click(openDoor(door));
    await over();
    expect(wire).toEqual([]);
    expect(consoleTexts()).toContain(`The job was not started: ${UNREAD}`);
    expect(text("job-homing-line")).toBe(UNREAD);
  });

  // ---- The same program, judged twice ----

  it.each([
    ["START", "a new result", () => ({ gcodeResult: gcodeWithMoves(), gcodeStale: false })],
    ["START", "an edit", () => ({ gcodeStale: true })],
    ["FRAME", "a new result", () => ({ gcodeResult: gcodeWithMoves(), gcodeStale: false })],
    ["FRAME", "an edit", () => ({ gcodeStale: true })],
    ["Send", "$30", () => ({ grblSValueMax: 255 })],
    ["Send", "Origin", () => ({ originTop: true })],
    ["Frame", "$30", () => ({ grblSValueMax: 255 })],
    ["Frame", "Origin", () => ({ originTop: true })],
  ] as const)("D11: %s, %s during homing: no program line", async (door, what, change) => {
    const release = hold("$H");
    fireEvent.click(openDoor(door));
    await arrives("$H");
    act(() => useStore.setState(change()));
    release(["ok"]);
    await over();
    expect(wire).toEqual(HOMING);
    expect(stops).toBe(0);
    expect(consoleTexts()).toContain(`The job was not started: ${changed(door)}`);
    // The gate would pass the new result, so only these words say what happened.
    if (what === "a new result") expect(text("job-homing-line")).toBe(changed(door));
  });

  it.each(DOORS)("D13: %s, the bed unconfirmed during homing: no program line", async (door) => {
    const release = hold("$H");
    fireEvent.click(openDoor(door));
    await arrives("$H");
    act(() => useStore.setState({ workspaceVerified: false }));
    release(["ok"]);
    await over();
    expect(wire).toEqual(HOMING);
    const reason = "Confirm bed size first — Machine panel, Set bed size";
    expect(consoleTexts()).toContain(`The job was not started: ${reason}`);
    expect(text("job-homing-line")).toBe(reason);
  });

  // ---- STOP, and the words after a job that was not started ----

  it("STOP during homing: one reset, and its answer takes the slot at once", async () => {
    const release = hold("$H");
    const start = openDoor("START");
    fireEvent.click(start);
    await waitFor(() => expect(byId("job-homing")).not.toBeNull());
    await arrives("$H");
    fireEvent.click(start.parentElement!.querySelector("[data-stop-variant]")!);
    // `$H` has no answer yet, so the notice itself is still up.
    expect(getHomingNotice()).not.toBeNull();
    expect(byId("job-homing")).toBeNull();
    expect(text("stop-outcome")).toMatch(/^Stopp/);
    release(["Grbl 1.1h ['$' for help]"]);
    await over();
    await settle();
    expect(stops).toBe(1);
    expect(wire).toEqual(HOMING);
    expect(getLastHoming()?.stoppedBy).toBe("person");
    expect(text("job-reason")).not.toContain("nothing was started");
  });

  it.each(DOORS)("%s, STOP while the job is being opened: a stop, and no line", async (door) => {
    let admit!: () => void;
    opening = new Promise((resolve) => {
      admit = resolve;
    });
    fireEvent.click(openDoor(door));
    await waitFor(() => expect(begins).toBe(1));
    fireEvent.click(document.querySelector("[data-stop-variant]")!);
    // The stop has its answer before the job is admitted.
    await settle();
    admit();
    await over();
    await settle();
    expect(stops).toBe(1);
    expect(wire).toEqual([]);
    expect(getLastHoming()?.stoppedBy).toBe("person");
    expect(text("job-reason")).not.toContain("interrupted");
    // The stop's own answer is still on show.
    expect(text("stop-outcome")).not.toBe("");
  });

  it("an alarm that ends the job takes Homing first away before $H is answered", async () => {
    const release = hold("$H");
    fireEvent.click(openDoor("START"));
    await arrives("$H");
    await waitFor(() => expect(byId("job-homing")).not.toBeNull());
    act(
      () =>
        void consumeStatusOutcome({
          status: "",
          events: ["ALARM:1"],
          kind: "busy",
          snapshot: null,
        })
    );
    // No stop was pressed, so no answer hides the box: only the job flag takes it away.
    expect(useStore.getState().jobRunning).toBe(false);
    expect(text("stop-outcome")).toBe("");
    expect(getHomingNotice()).not.toBeNull();
    expect(byId("job-homing")).toBeNull();
    release(["ALARM:1"]);
    await over();
  });

  // ---- A reason of the gate's own goes when the gate changes ----

  it("a jog at the press: the reason goes when the jog ends, and is news the next time", async () => {
    const RUNNING = "Machine is running — wait for Ready";
    // The store still says idle; the report just read says it moves.
    Object.assign(machine, { state: "run", homed: true });
    useStore.setState({ trustHomed: true });
    const start = openDoor("START");
    fireEvent.click(start);
    await over();
    expect(wire).toEqual([]);
    expect(text("job-homing-line")).toBe(RUNNING);
    expect(byId("job-homing-line")!.getAttribute("role")).toBeNull();
    machine.state = "idle";
    await poll();
    expect(start.disabled).toBe(false);
    expect(text("job-reason")).toBe("");
    expect(getLastHoming()).toBeNull();
    machine.state = "run";
    await poll();
    expect(text("job-refusal")).toBe(RUNNING);
    expect(byId("job-refusal")!.getAttribute("role")).toBe("status");
  });

  it("the bed unconfirmed during homing: the reason goes when the bed is confirmed", async () => {
    const release = hold("$H");
    const start = openDoor("START");
    fireEvent.click(start);
    await arrives("$H");
    act(() => useStore.setState({ workspaceVerified: false }));
    release(["ok"]);
    await over();
    expect(text("job-reason")).toContain("Confirm bed size first");
    act(() => useStore.setState({ workspaceVerified: true }));
    expect(start.disabled).toBe(false);
    expect(text("job-reason")).not.toContain("Confirm bed size first");
  });

  it("homing unread at the press: after $$ the line says only that the next press homes", async () => {
    machine.homing = "unread";
    useStore.setState({ trustHomed: true });
    const start = openDoor("START");
    fireEvent.click(start);
    await over();
    expect(text("job-reason")).toBe(UNREAD);
    machine.homing = "on";
    await poll();
    expect(start.disabled).toBe(false);
    expect(text("job-reason")).toBe(HOMES_FIRST_LINE);
  });

  it("native will not home out of the lock: the reason goes with Unlock", async () => {
    answers.set("$H", () => {
      throw "refused: job-locked: the machine is locked";
    });
    const start = openDoor("START");
    fireEvent.click(start);
    await over();
    expect(getLastHoming()?.outcome).toBe("locked");
    machine.state = "alarm";
    await poll();
    expect(text("job-reason")).toBe(LOCKED);
    machine.state = "idle";
    await poll();
    expect(start.disabled).toBe(false);
    expect(text("job-reason")).toBe(HOMES_FIRST_LINE);
  });

  // ---- The status bar and the Machine header ----

  const WORDS = /Homing first|Job running|Framing|Material test running|Checking status/;
  /** What the status bar and the Machine header say about the job. */
  function openReadouts(): () => (string | null)[] {
    render(
      <>
        <div data-testid="readout-bar">
          <StatusBar />
        </div>
        <div data-testid="readout-panel">
          <MachinePanel />
        </div>
      </>
    );
    return () =>
      ["readout-bar", "readout-panel"].map((id) => WORDS.exec(text(id) ?? "")?.[0] ?? null);
  }

  it.each([
    ["START", "Job running"],
    ["FRAME", "Framing"],
    ["Send", "Material test running"],
    ["Frame", "Framing"],
  ] as const)("%s: both say Homing first while it homes, then %s", async (door, running) => {
    const button = openDoor(door);
    const says = openReadouts();
    const during: (string | null)[][] = [];
    onLine = (line) => {
      if (!HOMING.includes(line)) during.push(says());
    };
    const release = hold("$H");
    fireEvent.click(button);
    await arrives("$H");
    await waitFor(() => expect(says()).toEqual(["Homing first", "Homing first"]));
    release(["ok"]);
    await over();
    // From the first line of the program on.
    expect(during.length).toBeGreaterThan(0);
    for (const words of during) expect(words).toEqual([running, running]);
  });

  it("STOP takes Homing first out of both before $H is answered", async () => {
    const start = openDoor("START");
    const says = openReadouts();
    const release = hold("$H");
    fireEvent.click(start);
    await arrives("$H");
    await waitFor(() => expect(says()).toEqual(["Homing first", "Homing first"]));
    fireEvent.click(start.parentElement!.querySelector("[data-stop-variant]")!);
    expect(getHomingNotice()).not.toBeNull();
    expect(says()).not.toContain("Homing first");
    release(["Grbl 1.1h ['$' for help]"]);
    await over();
    await settle();
    expect(says()).not.toContain("Homing first");
  });

  it.each([
    [
      "ALARM:8",
      ["ALARM:8"],
      "alarm",
      "Homing failed, so nothing was started. Check the machine, then press Home.",
    ],
    [
      "error:5",
      ["error:5"],
      "idle",
      `Homing was refused. Press Home in the Machine panel. ${SHORT}`,
    ],
    [
      "a restart nobody asked for",
      ["Grbl 1.1h ['$' for help]"],
      "alarm",
      // Short, so that the way out stays in view. The whole sentence is in the console.
      `The machine restarted. ${LOCKED}`,
    ],
  ] as const)("$H answered by %s: says why, until a good home", async (_n, reply, state, words) => {
    answers.set("$H", () => [...reply]);
    fireEvent.click(openDoor("START"));
    await over();
    machine.state = state;
    await poll();
    expect(text("job-homing-line")).toBe(words);
    // The whole sentence, once.
    expect(consoleTexts().filter((line) => line.includes("nothing was started"))).toHaveLength(1);
    // Announced through the one voice, so the line itself is not a live region.
    expect(byId("job-homing-line")!.getAttribute("role")).toBeNull();
    expect(stops).toBe(0);
    // A press of Home, and the poll after it.
    Object.assign(machine, { homed: true, state: "idle" });
    await poll();
    expect(byId("job-homing-line")).toBeNull();
    expect(getLastHoming()).toBeNull();
  });

  it("the words go at the next press", async () => {
    answers.set("$H", () => ["error:5"]);
    const start = openDoor("START");
    fireEvent.click(start);
    await over();
    await poll();
    expect(text("job-homing-line")).toContain("Homing was refused.");
    const release = hold("$H");
    fireEvent.click(start);
    await waitFor(() => expect(count("$H")).toBe(2));
    expect(getLastHoming()).toBeNull();
    release(["ok"]);
    await over(2);
    expect(byId("job-homing-line")).toBeNull();
  });

  it("they are announced once", async () => {
    const happened = "The machine refused to home, so nothing was started.";
    const words = `${happened} Press Home in the Machine panel.`;
    const REFUSAL = "Design changed -- regenerate G-code";
    const said = (what = words) =>
      [...document.querySelectorAll("[data-announce] > div")].filter(
        (line) => line.textContent === what
      ).length;
    answers.set("$H", () => ["error:5"]);
    fireEvent.click(openDoor("START"));
    await over();
    await waitFor(() => expect(said()).toBe(1), { timeout: 5000 });
    await poll();
    act(() => useStore.setState({ gcodeStale: true }));
    expect(text("job-homing-line")).toBe(`${happened} ${REFUSAL}`);
    // The new part is news, and is said by itself, when its turn comes: one message a second.
    await waitFor(() => expect(said(REFUSAL)).toBe(1), { timeout: 5000 });
    // Long enough for a second one to have come.
    await act(async () => void (await new Promise((r) => setTimeout(r, 1300))));
    expect(said(REFUSAL)).toBe(1);
    expect(said()).toBe(1);
    expect(byId("job-homing-line")!.getAttribute("role")).toBeNull();
    // A good home takes the words. What is left was said already, so no live region says it again.
    machine.homed = true;
    await poll();
    expect(text("job-refusal")).toBe(REFUSAL);
    expect(byId("job-refusal")!.getAttribute("role")).toBeNull();
    expect(said(REFUSAL)).toBe(1);
  });

  it.each([
    ["the send answers for it", false],
    ["a store listener throws on the way", true],
  ])("a port lost during $H: one stop, and the words stay (%s)", async (_n, faulty) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let armed = false;
    const unsubscribe = useStore.subscribe(() => {
      if (!armed) return;
      armed = false;
      throw new Error("listener");
    });
    try {
      answers.set("$H", () => {
        machine.lost = true;
        armed = faulty;
        throw "disconnected: device gone";
      });
      fireEvent.click(openDoor("START"));
      await waitFor(() => expect(disconnects).toBe(1), { timeout: 5000 });
      await over();
      expect(armed).toBe(false);
      expect(getLastHoming()?.outcome).toBe("noAnswer");
      expect(stops).toBe(1);
      expect(wire).toEqual(HOMING);
      expect(text("job-homing-line")).toBe(
        "The machine stopped answering while homing. Check it before you connect again."
      );
      act(() => useStore.getState().setMachineConnected(true));
      expect(getLastHoming()).toBeNull();
    } finally {
      unsubscribe();
      logged.mockRestore();
    }
  });

  it("no report that says homed: says so. After 45 s of homing the words change", async () => {
    vi.useFakeTimers();
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    machine.homeWorks = false;
    const release = hold("$H");
    fireEvent.click(openDoor("START"));
    await pass(100);
    expect(wire).toEqual(HOMING);
    const slot = byId("job-slot")!;
    expect(slot.textContent).toBe(
      "Homing first The job starts when the head is home. STOP works now."
    );
    await pass(44_000);
    expect(slot.textContent).toContain("The job starts when the head is home.");
    await pass(1500);
    expect(slot.textContent).toBe("Homing first This is taking longer than usual. STOP works now.");
    // No percentage and no clock.
    expect(byId("job-progress")).toBeNull();
    expect(slot.textContent).not.toMatch(/%|\d/);
    release(["ok"]);
    await pass(6000);
    expect(useStore.getState().jobRunning).toBe(false);
    expect(wire).toEqual(HOMING);
    expect(stops).toBe(0);
    expect(text("job-homing-line")).toBe(
      `The machine didn't report ready. Press Home in the Machine panel. ${SHORT}`
    );
  });

  // ---- The bar ----

  it("D9: the bar and its buttons keep their sizes and places in every state", async () => {
    const start = openDoor("START");
    const bar = byId("job-bar") as HTMLElement;
    const row = start.parentElement!;
    const buttons = [...row.querySelectorAll("button")];
    const geometry = () => {
      expect([...row.querySelectorAll("button")]).toEqual(buttons);
      expect(bar.childElementCount).toBe(3);
      return [
        ...[bar, ...bar.children, byId("stop-outcome")!].map((el) => el.getAttribute("style")),
        ...buttons.map(({ style: s }) => [s.flex, s.minWidth, s.height, s.padding].join("|")),
      ];
    };
    const atEveryWidth = () =>
      [1280, 933, 700].map((width) => {
        window.innerWidth = width;
        fireEvent(window, new Event("resize"));
        return geometry();
      });
    const width = window.innerWidth;
    try {
      const before = geometry();
      const same = () => atEveryWidth().forEach((now) => expect(now).toEqual(before));
      expect(bar.style.height).toBe("172px");
      // It will home first.
      expect(byId("job-homing-line")).not.toBeNull();
      expect((byId("job-homing-line") as HTMLElement).style.maxHeight).toBe("32px");
      same();
      // Homing. The box lies over the slot, so it takes no room of its own.
      const release = hold("$H");
      fireEvent.click(start);
      await waitFor(() => expect(byId("job-homing")).not.toBeNull());
      const box = byId("job-homing") as HTMLElement;
      expect(box.style.position).toBe("absolute");
      expect(box.style.height).toBe((byId("job-slot") as HTMLElement).style.height);
      same();
      // Not started, and why.
      await arrives("$H");
      release(["error:5"]);
      await over();
      await poll();
      expect(text("job-homing-line")).toContain("Homing was refused.");
      same();
      // Refused, and homed with nothing to say.
      act(() => useStore.setState({ homingSetting: "unread" }));
      same();
      act(() => useStore.setState({ homingSetting: "on", trustHomed: true }));
      expect(byId("job-homing-line")).toBeNull();
      same();
    } finally {
      window.innerWidth = width;
    }
  });
});
