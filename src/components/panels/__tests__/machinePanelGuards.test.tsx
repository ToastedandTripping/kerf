/**
 * The Machine panel's own guards: which buttons are off while a job runs or the head moves, what
 * Fire does when the laser-off line is not answered, and which numbers and words can be trusted.
 * Only `invoke` is mocked: the connection, the ledger and the shared STOP are the real ones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((event: unknown) => void) | null = null;
  }
  return { invoke: vi.fn(), Channel: MockChannel };
});

import { invoke } from "@tauri-apps/api/core";
import { render, fireEvent, cleanup, act, waitFor } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { _testResetLedger } from "../../../lib/machine/activityLedger";
import { machineConnection, _testResetJogAndBedState } from "../../../lib/machine/connection";
import { resetStatusConsumer } from "../../../lib/machine/machineStatus";
import { canStartJob } from "../../../lib/machine/canStartJob";
import type { AppState, OriginMemory } from "../../../app/store/storeTypes";
import { operatorStop } from "../../../lib/machine/operatorStop";
import { MachinePanel } from "../MachinePanel";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

type Reply = { responses: string[]; drained: string[] };
const reply = (...responses: string[]): Reply => ({ responses, drained: [] });

/** What each line sent gets back. A line with no entry gets `ok`. */
let answers: Record<string, () => Promise<Reply>>;

function sent(): string[] {
  return mockInvoke.mock.calls
    .filter(([cmd]) => cmd === "serial_send")
    .map(([, args]) => (args as { command: string }).command);
}
const stops = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "serial_stop").length;

/** Hold the answer to one line until the test gives it. */
function holdLine(command: string): (r: Reply) => void {
  let release!: (r: Reply) => void;
  const held = new Promise<Reply>((resolve) => {
    release = resolve;
  });
  answers[command] = () => held;
  return release;
}

/** Let every settled promise run its course. */
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

const button = (el: HTMLElement) => el as HTMLButtonElement;

const UNREAD_WORDS =
  "Kerf hasn't read if this machine homes. Press Home in the Machine panel, or reconnect.";

/** What the next status read gets back, once. The port is busy when there is none. */
let nextReport: unknown;
let seq = 0;

/** The machine reports: idle, still, at X200 Y100. A null offset is a report without one. */
async function report(
  offset: readonly [number, number] | null,
  { homed = true, homing = "on" }: { homed?: boolean; homing?: "on" | "off" } = {}
) {
  const raw = `<Idle|MPos:200.000,100.000,0.000|FS:0,0${offset ? `|WCO:${offset.join()},0` : ""}>`;
  nextReport = {
    status: raw,
    events: [],
    kind: "report",
    snapshot: {
      epoch: 1,
      seq: ++seq,
      state: "idle",
      positionKind: "MPos",
      position: [200, 100, 0],
      wco: offset ? [...offset, 0] : null,
      feed: 0,
      spindle: 0,
      accessory: "Unknown",
      units: "Unknown",
      raw,
      unknownFields: [],
      homed,
      homing,
      unitsMm: true,
      motionPending: false,
    },
  };
  await act(() => machineConnection.pollStatus());
}

beforeEach(() => {
  cleanup();
  answers = {};
  nextReport = null;
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args?: { command?: string }) => {
    if (cmd === "list_serial_ports") return [];
    if (cmd === "serial_connect") return { banner: "Grbl 1.1h ['$' for help]", connId: 2 };
    if (cmd === "serial_stop") return { outcome: "confirmed", messages: [] };
    if (cmd === "serial_get_status") {
      const next = nextReport;
      nextReport = null;
      return next ?? { status: "", events: [], kind: "busy", snapshot: null };
    }
    if (cmd === "serial_send") return (answers[args!.command!] ?? (async () => reply("ok")))();
    return undefined;
  });
  localStorage.clear();
  _testResetLedger();
  _testResetJogAndBedState();
  resetStatusConsumer();
  useStore.setState({
    consoleLines: [],
    machineConnected: true,
    machineState: "idle",
    machinePosition: { x: 12, y: 34, z: 0 },
    positionKind: "machine",
    jobRunning: false,
    statusStale: false,
    workspaceVerified: true,
    workCoordOffset: { x: 0, y: 0 },
    grblSValueMax: 1000,
    grblLaserMode: true,
    grblHoming: true,
    grblSoftLimits: false,
    softLimitsActive: false,
    stopOutcome: null,
    originMemory: null,
    originQuestion: null,
  });
  useStore.getState().setTrust({
    trustHomed: true,
    homingSetting: "on",
    trustUnitsMm: true,
    motionPending: false,
    trustObserved: true,
    basisSeq: 1,
    basisPosition: { x: 12, y: 34, z: 0 },
  });
});

afterEach(async () => {
  cleanup();
  await machineConnection.disconnect();
});

describe("buttons that would act later are off while the head moves", () => {
  it("Fire pressed while Home is still running sends nothing", async () => {
    const homed = holdLine("$H");
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Home"));
    fireEvent.click(getByText("Fire"));
    homed(reply("ok"));
    await settle();
    expect(sent()).toEqual(["$H"]);
    expect(button(getByText("Fire")).title).toBe("Off until the machine finishes its last move");
  });

  it("Fire is off while the machine's status is stale", async () => {
    useStore.setState({ statusStale: true });
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Fire"));
    await settle();
    expect(sent()).toEqual([]);
    expect(button(getByText("Fire")).title).toBe("Off until the machine reports its status again");
  });

  it.each([
    ["Home in the button row", "idle", "Home"],
    ["Home in the jog pad", "idle", "\u2302"],
    ["Home in the alarm box", "alarm", "Home ($H)"],
    ["Set Origin", "idle", "Set Origin"],
  ] as const)("%s sends nothing until the move ends", async (_name, machineState, label) => {
    useStore.setState({ machineState });
    useStore.getState().setTrust({ motionPending: true });
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Positioning (10mm)"));
    fireEvent.click(getByText(label));
    await settle();
    expect(sent()).toEqual([]);

    act(() => useStore.getState().setTrust({ motionPending: false }));
    fireEvent.click(getByText(label));
    await settle();
    expect(sent()).toHaveLength(1);
  });

  const HOMES = [
    ["the button row", "idle", "Home"],
    ["the jog pad", "idle", "\u2302"],
    ["the alarm box", "alarm", "Home ($H)"],
  ] as const;

  it.each(HOMES)(
    "Q7: Home in %s works while homing was never read, though the old flag says off",
    async (_name, machineState, label) => {
      useStore.setState({ machineState, grblHoming: false });
      useStore.getState().setTrust({ trustHomed: false, homingSetting: "unread" });
      const { getByText, container } = render(<MachinePanel />);
      fireEvent.click(getByText("Positioning (10mm)"));
      expect(button(getByText(label)).disabled).toBe(false);
      expect(container.textContent).not.toContain("homing is off");
      fireEvent.click(getByText(label));
      await settle();
      expect(sent()).toEqual(["$H"]);
    }
  );

  it.each(HOMES)(
    "Q7: Home in %s is off once homing was read as off",
    async (_name, machineState, label) => {
      useStore.setState({ machineState, grblHoming: true });
      useStore.getState().setTrust({ homingSetting: "off" });
      const { getByText } = render(<MachinePanel />);
      fireEvent.click(getByText("Positioning (10mm)"));
      expect(button(getByText(label)).disabled).toBe(true);
      expect(button(getByText(label)).title).toBe("Home disabled — homing is off ($22=0)");
      fireEvent.click(getByText(label));
      await settle();
      expect(sent()).toEqual([]);
    }
  );

  it("Set Origin is off from a connect until the machine has reported once", async () => {
    const { getByText } = render(<MachinePanel />);
    await act(async () => void (await machineConnection.connect("/dev/ttyUSB0", 115200)));
    const set = button(getByText("Set Origin"));
    expect(set.disabled).toBe(true);
    expect(set.title).toBe("Off until the machine reports its position");
    fireEvent.click(set);
    await settle();
    expect(sent()).not.toContain("G92 X0 Y0");

    await report([0, 0]);
    expect(set.disabled).toBe(false);
    expect(set.title).toBe("");
    fireEvent.click(set);
    await settle();
    expect(sent()).toContain("G92 X0 Y0");
  });

  it("Unlock is never off", async () => {
    useStore.setState({ machineState: "alarm", statusStale: true });
    useStore.getState().setTrust({ motionPending: true });
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Unlock ($X)"));
    await settle();
    expect(sent()).toEqual(["$X"]);
  });
});

describe("nothing in the panel changes the machine under a job", () => {
  const HELD = [
    ["a job is running", { jobRunning: true, motionPending: false }],
    ["the head is moving", { jobRunning: false, motionPending: true }],
  ] as const;

  it.each(HELD)("Clear offset sends nothing while %s", async (_name, held) => {
    useStore.setState({ workCoordOffset: { x: 5, y: 7 }, ...held });
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Clear offset (G92.1)"));
    await settle();
    expect(sent()).toEqual([]);

    act(() => useStore.setState({ jobRunning: false, motionPending: false }));
    fireEvent.click(getByText("Clear offset (G92.1)"));
    await settle();
    expect(sent()).toEqual(["G92.1"]);
  });

  it.each(HELD)("Disable soft limits sends nothing while %s", async (_name, held) => {
    useStore.setState({ grblSoftLimits: true, ...held });
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Disable soft limits ($20=0)"));
    await settle();
    expect(sent()).toEqual([]);
  });

  it.each(HELD)("the soft limits confirm sends nothing while %s", async (_name, held) => {
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Enable soft limits…"));
    act(() => useStore.setState(held));
    fireEvent.click(getByText("I have limit switches — Enable"));
    await settle();
    expect(sent()).toEqual([]);
  });

  describe("the laser mode button", () => {
    afterEach(() => useStore.setState({ powerScaleUnread: false, stopOutcome: null }));

    const STOP_UNANSWERED = {
      episode: 1,
      connId: 1,
      phase: "pending",
      overdue: false,
      fault: false,
      underDialog: false,
    } as const;

    const BUTTONS = [
      ["Enable Laser Mode ($32=1)", false, ["$32=1", "$$"]],
      ["Read $30 Again", true, ["$$"]],
    ] as const;

    it.each(BUTTONS)("%s works only after the job", async (name, unread, lines) => {
      useStore.setState({ grblLaserMode: false, powerScaleUnread: unread, jobRunning: true });
      const { getByText } = render(<MachinePanel />);
      expect(button(getByText(name)).disabled).toBe(true);
      expect(button(getByText(name)).title).toBe("Off while a job is running");
      fireEvent.click(getByText(name));
      await settle();
      expect(sent()).toEqual([]);

      act(() => useStore.setState({ jobRunning: false }));
      fireEvent.click(getByText(name));
      await settle();
      expect(sent()).toEqual(lines);
    });

    it.each(BUTTONS)("%s works only after a STOP is answered", async (name, unread, lines) => {
      useStore.setState({ grblLaserMode: false, powerScaleUnread: unread });
      useStore.setState({ stopOutcome: STOP_UNANSWERED });
      const { getByText, queryByText } = render(<MachinePanel />);
      expect(button(getByText(name)).disabled).toBe(true);
      expect(getByText("Off until the STOP is answered")).toBeTruthy();
      fireEvent.click(getByText(name));
      await settle();
      expect(sent()).toEqual([]);

      act(() => useStore.setState({ stopOutcome: { ...STOP_UNANSWERED, phase: "uncertain" } }));
      expect(queryByText("Off until the STOP is answered")).toBeNull();
      fireEvent.click(getByText(name));
      await settle();
      expect(sent()).toEqual(lines);
    });

    it.each(BUTTONS)("%s looks for a STOP when it is pressed", async (name, unread) => {
      useStore.setState({ grblLaserMode: false, powerScaleUnread: unread });
      const { getByText } = render(<MachinePanel />);
      act(() => {
        useStore.setState({ stopOutcome: STOP_UNANSWERED });
        expect(button(getByText(name)).disabled).toBe(false); // still as drawn before the STOP
        fireEvent.click(getByText(name));
      });
      await settle();
      expect(sent()).toEqual([]);
    });

    it.each(BUTTONS)("%s looks again when it is pressed", async (name, unread) => {
      useStore.setState({ grblLaserMode: false, powerScaleUnread: unread });
      const { getByText } = render(<MachinePanel />);
      act(() => {
        useStore.setState({ jobRunning: true });
        expect(button(getByText(name)).disabled).toBe(false); // still as drawn before the job
        fireEvent.click(getByText(name));
      });
      await settle();
      expect(sent()).toEqual([]);
    });
  });
});

describe("Fire checks that the laser-off line was taken", () => {
  it("sends one STOP when M5 fails", async () => {
    answers["M5"] = () => Promise.reject("port gone");
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Fire"));
    await settle();
    expect(sent()).toEqual(["M3 S5", "G4 P0.5", "M5"]);
    expect(stops()).toBe(1);
  });

  it("sends one STOP when M5 is answered with an error", async () => {
    answers["M5"] = async () => reply("error:9");
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Fire"));
    await settle();
    expect(stops()).toBe(1);
  });

  it("sends no STOP when all three lines are taken", async () => {
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Fire"));
    await settle();
    expect(sent()).toEqual(["M3 S5", "G4 P0.5", "M5"]);
    expect(stops()).toBe(0);
  });

  it("skips the wait when M3 fails, and still sends M5", async () => {
    answers["M3 S5"] = () => Promise.reject("port gone");
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Fire"));
    await settle();
    expect(sent()).toEqual(["M3 S5", "M5"]);
  });

  it("STOP during the wait: the unanswered M5 adds no second reset", async () => {
    const dwell = holdLine("G4 P0.5");
    answers["M5"] = async () => reply("error:9");
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Fire"));
    await waitFor(() => expect(sent()).toContain("G4 P0.5"));
    await act(() => operatorStop());
    dwell(reply("Grbl 1.1h ['$' for help]"));
    await waitFor(() => expect(sent()).toContain("M5"));
    await settle();
    expect(stops()).toBe(1);
  });

  it("a new connection during the wait is never reset by the old press", async () => {
    const dwell = holdLine("G4 P0.5");
    answers["M5"] = async () => reply("error:9");
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Fire"));
    await waitFor(() => expect(sent()).toContain("G4 P0.5"));
    await act(async () => void (await machineConnection.connect("/dev/ttyUSB0", 115200)));
    dwell(reply("ok"));
    await waitFor(() => expect(sent()).toContain("M5"));
    await settle();
    expect(stops()).toBe(0);
  });
});

describe("numbers that are not live or not ours to type", () => {
  const LABEL = "Position before the job";

  it("the position says it is from before the job while a job runs line by line", () => {
    useStore.setState({ jobRunning: true });
    const { container, queryByText } = render(<MachinePanel />);
    expect(container.textContent).toContain(LABEL);
    act(() => useStore.setState({ jobRunning: false }));
    expect(queryByText(LABEL)).toBeNull();
  });

  it("a buffered job keeps the position live, so it carries no such label", () => {
    localStorage.setItem("streamingMode", "buffered");
    useStore.setState({ jobRunning: true });
    const { queryByText } = render(<MachinePanel />);
    expect(queryByText(LABEL)).toBeNull();
  });

  it("the $30 box is read-only while connected and can be typed in when not", () => {
    useStore.setState({ grblSValueMax: 777 });
    const { getByDisplayValue } = render(<MachinePanel />);
    const box = getByDisplayValue("777") as HTMLInputElement;
    expect(box.readOnly).toBe(true);
    act(() => useStore.setState({ machineConnected: false, machineState: "disconnected" }));
    expect(box.readOnly).toBe(false);
  });
});

describe("the panel says in view what it used to say on hover or not at all", () => {
  const style = (el: HTMLElement) => el.getAttribute("style");

  it("why Fire and Home are off, on a line that is always there and never changes size", () => {
    const { getByTestId } = render(<MachinePanel />);
    const line = getByTestId("machine-off-line");
    const before = style(line);
    expect(line.textContent).toBe("");
    expect(line.style.height).toBe("32px"); // two lines of 16px
    expect(line.style.lineHeight).toBe("16px");
    expect(line.style.flexShrink).toBe("0");

    const states = [
      [{ jobRunning: true }, "Fire and Home can't be used during a job."],
      [
        { jobRunning: false, motionPending: true },
        "Fire and Home can't be used until the move ends.",
      ],
      // Home still works then, so only Fire is named.
      [
        { motionPending: false, statusStale: true },
        "Fire can't be used until the machine reports its status.",
      ],
      [{ statusStale: false }, ""],
    ] as const;
    for (const [patch, words] of states) {
      act(() => useStore.setState(patch));
      expect(getByTestId("machine-off-line")).toBe(line);
      expect(line.textContent).toBe(words);
      expect(style(line)).toBe(before);
    }
  });

  // A move or a job left unanswered when the cable goes stays in the store.
  it.each([
    ["a move", { motionPending: true }],
    ["a job", { jobRunning: true }],
    ["a stale status", { statusStale: true }],
  ])("with no machine connected, %s left over is not the reason given", (_name, left) => {
    useStore.setState({ machineConnected: false, machineState: "disconnected", ...left });
    const { getByTestId, getByText } = render(<MachinePanel />);
    expect(getByTestId("machine-off-line").textContent).toBe(
      "Connect the machine to use Fire and Home."
    );
    for (const name of ["Fire", "Set Origin"]) {
      expect(button(getByText(name)).title).toBe("Machine not connected");
    }
  });

  it("Home with homing off, and Fire in alarm, each give their own reason", () => {
    useStore.setState({ homingSetting: "off" });
    const { getByTestId } = render(<MachinePanel />);
    const lines = () => [...getByTestId("machine-off-line").children].map((el) => el.textContent);
    const homing = "Home can't be used while homing is off ($22=0).";
    expect(lines()).toEqual([homing]);
    act(() => useStore.setState({ machineState: "alarm" }));
    // Beside Home's line, the alarm's words are the short ones.
    expect(lines()).toEqual(["Fire and Set Origin can't be used while in alarm.", homing]);
    act(() => useStore.setState({ homingSetting: "on" }));
    expect(lines()).toEqual(["Fire and Set Origin can't be used while the machine is in alarm."]);
  });

  it("in every state, exactly the buttons that are off are named, and never just 'Off'", () => {
    const { getByTestId, getByText } = render(<MachinePanel />);
    const flags = [false, true];
    for (const machineConnected of flags)
      for (const machineState of ["idle", "run", "hold", "door", "alarm"] as const)
        for (const jobRunning of flags)
          for (const motionPending of flags)
            for (const statusStale of flags)
              for (const homingSetting of ["on", "off", "unread"] as const) {
                const state = {
                  machineConnected,
                  machineState,
                  jobRunning,
                  motionPending,
                  statusStale,
                  homingSetting,
                };
                act(() => useStore.setState(state));
                const words = getByTestId("machine-off-line").textContent!;
                const named = ["Fire", "Home"].filter((name) => words.includes(name));
                const off = ["Fire", "Home"].filter((name) => button(getByText(name)).disabled);
                expect(named, JSON.stringify(state)).toEqual(off);
                expect(words).not.toMatch(/^off\b|\b(is|are) off (while|until|during)/i);
              }
  });

  it("the offset box carries what the short reason above START leaves out", () => {
    useStore.setState({ workCoordOffset: { x: 5, y: 7 } });
    const { getByTestId, getByText, queryByTestId } = render(<MachinePanel />);
    const detail = getByTestId("offset-detail");
    expect(detail.parentElement!.contains(getByText("Clear offset (G92.1)"))).toBe(true);
    expect(detail.textContent).toContain("stored in the controller (G54)");
    expect(detail.textContent).not.toContain("$13=0");

    act(() => useStore.getState().setTrust({ trustUnitsMm: false }));
    expect(detail.textContent).toContain("Send $13=0 and then $$ in the console");
    expect(detail.textContent).toContain("stored in the controller (G54)");

    // No numbers yet, so nothing to say about them.
    act(() => useStore.setState({ workCoordOffset: { x: NaN, y: NaN } }));
    expect(queryByTestId("offset-detail")).toBeNull();
  });

  it("the $30 note is short and may wrap", () => {
    useStore.setState({ machineConnected: false, machineState: "disconnected" });
    const { getByText } = render(<MachinePanel />);
    expect(getByText("Used until you connect").style.whiteSpace).toBe("");
  });

  it("laser mode off: M4 is not said to be harmless", () => {
    useStore.setState({ grblLaserMode: false, powerScaleUnread: false });
    const { getByText } = render(<MachinePanel />);
    expect(getByText(/^Laser mode \(\$32\) is off/).textContent).toBe(
      "Laser mode ($32) is off. Variable power (M4) won't follow the head's speed, and the laser can fire during travel."
    );
  });
});

describe("the question about a work origin in doubt", () => {
  const SET = "Set It Again";
  const CORNER = "Use the Bed Corner";
  const GONE = "Your work origin may be gone.";
  const EARLY = "Your work origin was set before homing.";
  const STORED = "An origin stored in the machine was set before homing.";
  const MOVE = "Move the laser to your start point, then set it again.";
  const HOME_FIRST = "Press Home, move the laser to your start point, then set it again.";
  const TAKEN = "Sent. Waiting for the machine to report the origin.";
  const NOT_CLEARED = "The machine didn't clear the origin. Try again, or reconnect.";
  const NOT_SET = "The machine didn't confirm the new origin. Try again, or reconnect.";
  const UNREAD = UNREAD_WORDS;
  const SETTLED = "Origin settled.";
  const BED_CORNER = "Use the Bed Corner burns the job where it's drawn on the bed.";

  /** What START would say about a small job that fits anywhere on this bed. */
  const gate = () =>
    canStartJob(useStore.getState(), { minX: 0, minY: 0, maxX: 10, maxY: 10 }).reason ?? "ok";
  const question = () => useStore.getState().originQuestion;

  /** An origin the machine reported at 200, 100. */
  const remembered = (patch: Partial<OriginMemory> = {}) =>
    ({ x: 200, y: 100, setUnhomed: false, line: "set", waiting: false, ...patch }) as OriginMemory;

  const STOP_UNANSWERED = {
    episode: 1,
    connId: 1,
    phase: "pending",
    overdue: false,
    fault: false,
    underDialog: false,
  } as const;

  beforeEach(() => {
    useStore.setState({ workspaceWidth: 500, workspaceHeight: 300, originTop: false });
  });

  /** Set Origin at 200, 100, a STOP, and a report that says it is gone. */
  async function loseOrigin(view: ReturnType<typeof render>) {
    await report([0, 0]);
    fireEvent.click(view.getByText("Set Origin"));
    await settle();
    await report([200, 100]);
    expect(question()).toBeNull();
    await act(() => operatorStop());
    await report([0, 0], { homed: false });
    expect(question()).toBe("cleared");
    mockInvoke.mockClear();
  }

  it("Q2: Set It Again is answered by the machine's report, not by the press", async () => {
    const view = render(<MachinePanel />);
    await loseOrigin(view);
    await report([0, 0]); // homed again
    expect(view.getByTestId("origin-question").textContent).toContain(GONE + MOVE);

    fireEvent.click(view.getByText(SET));
    await settle();
    expect(sent()).toEqual(["G92 X0 Y0"]);
    expect(question()).toBe("cleared");
    expect(gate()).toContain(GONE);
    expect(view.getByTestId("origin-question").textContent).toContain(TAKEN);
    expect(view.getByTestId("origin-question").textContent).not.toContain(MOVE);

    await report([200, 100]);
    expect(question()).toBeNull();
    expect(gate()).toBe("ok");
    await waitFor(() => expect(view.queryByTestId("origin-question")).toBeNull(), {
      timeout: 3000,
    });
  });

  it("Q2: Use the Bed Corner closes it when the machine already says zero, and sends nothing", async () => {
    const view = render(<MachinePanel />);
    await loseOrigin(view); // and not homed since
    expect(gate()).toContain(GONE);
    fireEvent.click(view.getByText(CORNER));
    await settle();
    expect(sent()).toEqual([]);
    expect(question()).toBeNull();
    expect(gate()).toBe("ok");
    await waitFor(() => expect(view.queryByTestId("origin-box")).toBeNull(), { timeout: 3000 });
  });

  it.each([false, true])(
    "Clear offset: the box stays a moment too, so a second click finds nothing to press (after a reconnect: %s)",
    async (again) => {
      const view = render(<MachinePanel />);
      await report([5, 7]);
      if (again) {
        act(() => useStore.setState({ machineConnected: false, workCoordOffset: { x: 0, y: 0 } }));
        act(() => useStore.setState({ machineConnected: true }));
        await report([5, 7]);
      }
      fireEvent.click(view.getByText("Clear offset (G92.1)"));
      await settle();
      await report([0, 0]);
      const box = view.getByTestId("origin-box");
      expect(box.textContent).toContain("No work origin is set now.");
      expect(box.textContent).not.toContain(SETTLED);
      expect(view.getByText(SET).parentElement!.style.display).toBe("none");
      expect(view.queryByText("Clear offset (G92.1)")).toBeNull();
      await waitFor(() => expect(view.queryByTestId("origin-box")).toBeNull(), { timeout: 3000 });
    }
  );

  describe("once the question closes, the box stays for 700 ms", () => {
    // There is no layout here, so the box is given a height.
    const HEIGHT = "131.5px";
    beforeEach(() => {
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
        const style = real(el, pseudo);
        if ((el as HTMLElement).dataset?.testid !== "origin-box") return style;
        const { display, visibility } = style;
        return { display, visibility, height: HEIGHT } as CSSStyleDeclaration;
      });
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    const open = () =>
      act(() => useStore.setState({ originQuestion: "cleared", originMemory: remembered() }));
    const close = () => act(() => useStore.setState({ originQuestion: null, originMemory: null }));

    it("a double click on Use the Bed Corner finds the same button, off, and nothing has moved", async () => {
      open();
      const view = render(<MachinePanel />);
      const box = view.getByTestId("origin-box");
      const corner = button(view.getByText(CORNER));
      fireEvent.click(corner, { detail: 1 });
      // Straight after the first click, before anything else can run.
      expect(question()).toBeNull();
      expect(view.getByTestId("origin-box")).toBe(box);
      expect(view.getByText(CORNER)).toBe(corner);
      expect(box.style.height).toBe(HEIGHT);
      expect(box.style.overflow).toBe("hidden");
      expect(box.style.flexShrink).toBe("0");
      expect(view.getByRole("status").textContent).toBe(SETTLED);
      for (const label of [SET, CORNER]) {
        expect(button(view.getByText(label)).disabled).toBe(true);
        expect(button(view.getByText(label)).title).toBe(SETTLED);
      }
      fireEvent.click(corner, { detail: 2 });
      await settle();
      expect(sent()).toEqual([]);
    });

    it("an offset the report brings does not change its height until the box goes", () => {
      open();
      const view = render(<MachinePanel />);
      vi.useFakeTimers();
      act(() => useStore.setState({ originQuestion: null, workCoordOffset: { x: 200, y: 100 } }));
      const box = view.getByTestId("origin-box");
      expect(box.style.height).toBe(HEIGHT);
      expect(box.textContent).not.toContain("Work origin offset");
      act(() => void vi.advanceTimersByTime(699));
      expect(box.style.height).toBe(HEIGHT);
      act(() => void vi.advanceTimersByTime(1));
      expect(view.queryByTestId("origin-question")).toBeNull();
      expect(box.style.height).toBe("");
      expect(box.style.overflow).toBe("");
      expect(box.textContent).toContain("Work origin offset: X200.000 Y100.000");
    });

    it("a question that opens again in that time shows as usual, and gets its own 700 ms", () => {
      open();
      const view = render(<MachinePanel />);
      vi.useFakeTimers();
      close();
      act(() => void vi.advanceTimersByTime(400));
      open();
      const box = view.getByTestId("origin-box");
      expect(box.textContent).toContain(GONE + MOVE);
      expect(box.textContent).not.toContain(SETTLED);
      expect(box.style.height).toBe("");
      expect(button(view.getByText(CORNER)).disabled).toBe(false);
      act(() => void vi.advanceTimersByTime(400));
      expect(box.textContent).toContain(GONE + MOVE);
      close();
      act(() => void vi.advanceTimersByTime(699));
      expect(box.textContent).toContain(SETTLED);
      act(() => void vi.advanceTimersByTime(1));
      expect(view.queryByTestId("origin-box")).toBeNull();
    });

    it("its timer goes with the panel", () => {
      open();
      const view = render(<MachinePanel />);
      vi.useFakeTimers();
      const before = vi.getTimerCount();
      close();
      expect(view.getByTestId("origin-box").textContent).toContain(SETTLED);
      expect(vi.getTimerCount()).toBe(before + 1);
      view.unmount();
      expect(vi.getTimerCount()).toBe(before);
    });

    it("a new connection ends it", async () => {
      open();
      const view = render(<MachinePanel />);
      close();
      expect(view.getByTestId("origin-question").textContent).toContain(SETTLED);
      await act(async () => void (await machineConnection.connect("/dev/ttyUSB0", 115200)));
      expect(view.queryByTestId("origin-question")).toBeNull();
      expect(view.getByTestId("origin-box").style.height).toBe("");
    });
  });

  it.each([
    [SET, ["G92 X0 Y0"]],
    [CORNER, ["G92.1"]],
  ] as const)("%s: a held Enter or Space acts once", async (label, line) => {
    // As a browser does it: Enter clicks on each key down, Space once on the key up.
    const down = (el: HTMLElement, key: string, repeat: boolean) => {
      const go = fireEvent.keyDown(el, { key, repeat });
      if (go && key === "Enter") fireEvent.click(el, { detail: 0 });
    };
    // Each answer is refused, so the button is on again under the held key.
    answers[line[0]] = async () => reply("error:9");
    useStore.setState({
      originQuestion: "cleared",
      originMemory: remembered(),
      workCoordOffset: { x: 200, y: 100 },
    });
    const view = render(<MachinePanel />);
    const el = view.getByText(label);
    const ready = () => act(() => useStore.setState({ motionPending: false }));
    for (const key of ["Enter", " "]) {
      mockInvoke.mockClear();
      for (const repeat of [false, true, true]) {
        down(el, key, repeat);
        await settle();
        ready();
      }
      fireEvent.keyUp(el, { key });
      if (key === " ") fireEvent.click(el, { detail: 0 });
      await settle();
      ready();
      expect(sent()).toEqual(line);
    }
    // WebKitGTK can mark a first press as a repeat: it still counts.
    mockInvoke.mockClear();
    down(el, "Enter", true);
    await settle();
    expect(sent()).toEqual(line);
  });

  it("Q2: Use the Bed Corner with the offset unknown waits for the report of zero", async () => {
    const view = render(<MachinePanel />);
    await report([0, 0]);
    fireEvent.click(view.getByText("Set Origin"));
    await settle();
    await report(null);
    await act(() => operatorStop());
    expect(question()).toBe("cleared");
    mockInvoke.mockClear();

    fireEvent.click(view.getByText(CORNER));
    await settle();
    expect(sent()).toEqual(["G92.1"]);
    expect(question()).toBe("cleared");
    expect(gate()).toContain(GONE);
    expect(view.getByTestId("origin-question").textContent).toContain(TAKEN);

    await report([0, 0], { homed: false });
    expect(question()).toBeNull();
    expect(gate()).toBe("ok");
  });

  it("Q3: Set It Again is off until the machine has homed, and says so; the bed corner is not", async () => {
    useStore.setState({ originQuestion: "cleared", originMemory: remembered() });
    useStore.getState().setTrust({ trustHomed: false });
    const view = render(<MachinePanel />);
    expect(view.getByTestId("origin-question").textContent).toContain(GONE + HOME_FIRST);
    expect(button(view.getByText(SET)).disabled).toBe(true);
    expect(button(view.getByText(SET)).title).toBe(HOME_FIRST);
    expect(button(view.getByText(CORNER)).disabled).toBe(false);
    fireEvent.click(view.getByText(SET));
    await settle();
    expect(sent()).toEqual([]);

    act(() => useStore.getState().setTrust({ trustHomed: true }));
    expect(view.getByTestId("origin-question").textContent).toContain(GONE + MOVE);
    expect(button(view.getByText(SET)).disabled).toBe(false);
  });

  it.each([
    ["off", false],
    ["unread", true],
  ] as const)("Q3: not homed, homing %s: Set It Again off is %s", (homingSetting, off) => {
    useStore.setState({ originQuestion: "cleared", originMemory: remembered() });
    useStore.getState().setTrust({ trustHomed: false, homingSetting });
    const view = render(<MachinePanel />);
    expect(button(view.getByText(SET)).disabled).toBe(off);
    expect(button(view.getByText(SET)).title).toBe(off ? UNREAD : "");
    expect(view.getByTestId("origin-question").textContent).toContain(GONE + (off ? UNREAD : MOVE));
    expect(button(view.getByText(CORNER)).disabled).toBe(false);
    // The panel's Home, and the box's beside the question, hidden where homing is off.
    const homes = view.getAllByText("Home");
    expect(homes).toHaveLength(2);
    for (const home of homes) expect(button(home).disabled).toBe(!off);
  });

  it("Set It Again looks again when it is pressed", async () => {
    useStore.setState({ originQuestion: "cleared", originMemory: remembered() });
    const view = render(<MachinePanel />);
    for (const patch of [{ trustHomed: false }, { trustHomed: true, positionKind: null }]) {
      act(() => {
        useStore.setState(patch);
        expect(button(view.getByText(SET)).disabled).toBe(false); // still as drawn before
        fireEvent.click(view.getByText(SET));
      });
      await settle();
      expect(sent()).toEqual([]);
      act(() => useStore.setState({ trustHomed: true, positionKind: "machine" }));
    }
  });

  it("Set It Again waits for the first report of a connection", () => {
    useStore.setState({
      originQuestion: "cleared",
      originMemory: remembered(),
      positionKind: null,
    });
    const view = render(<MachinePanel />);
    expect(button(view.getByText(SET)).disabled).toBe(true);
    expect(button(view.getByText(SET)).title).toBe("Off until the machine reports its position");
  });

  describe.each([
    ["a job runs", { jobRunning: true }, "Off while a job is running"],
    ["a STOP is unanswered", { stopOutcome: STOP_UNANSWERED }, "Off until the STOP is answered"],
    ["the machine is in alarm", { machineState: "alarm" }, "Off while the machine is in alarm"],
    ["the head moves", { motionPending: true }, "Off until the machine finishes its last move"],
  ] as const)("while %s", (_name, held, words) => {
    // Every press here would otherwise send a line.
    const doubt = () =>
      useStore.setState({
        originQuestion: "beforeHome",
        originMemory: remembered({ setUnhomed: true }),
        workCoordOffset: { x: 200, y: 100 },
      });

    it.each([SET, CORNER])("%s is off, says why, and sends nothing", async (label) => {
      doubt();
      const view = render(<MachinePanel />);
      // With nothing else to say, what the bed corner does.
      expect(view.getByTestId("origin-note").textContent).toBe(BED_CORNER);
      act(() => useStore.setState(held));
      expect(button(view.getByText(label)).disabled).toBe(true);
      expect(button(view.getByText(label)).title).toBe(words);
      expect(view.getByTestId("origin-note").textContent).toBe(words);
      fireEvent.click(view.getByText(label));
      await settle();
      expect(sent()).toEqual([]);
    });

    it.each([SET, CORNER])("%s looks again when it is pressed", async (label) => {
      doubt();
      const view = render(<MachinePanel />);
      act(() => {
        useStore.setState(held);
        expect(button(view.getByText(label)).disabled).toBe(false); // still as drawn before
        fireEvent.click(view.getByText(label));
      });
      await settle();
      expect(sent()).toEqual([]);
    });
  });

  const REFUSED: Array<[string, () => Promise<Reply>]> = [
    ["error:9", async () => reply("error:9")],
    ["nothing", async () => reply()],
    ["a native refusal", () => Promise.reject("refused: not-admitted: a job is active")],
    ["a lost port", () => Promise.reject("port gone")],
  ];

  it.each(REFUSED)(
    "Q6: Use the Bed Corner answered by %s: still asked, and it says so",
    async (_name, answer) => {
      const memory = remembered({ setUnhomed: true });
      useStore.setState({
        originQuestion: "beforeHome",
        originMemory: memory,
        workCoordOffset: { x: 200, y: 100 },
      });
      answers["G92.1"] = answer;
      const view = render(<MachinePanel />);
      expect(view.queryByRole("alert")).toBeNull();
      fireEvent.click(view.getByText(CORNER));
      await settle();
      expect(sent()).toEqual(["G92.1"]);
      expect(question()).toBe("beforeHome");
      expect(useStore.getState().originMemory).toBe(memory);
      expect(gate()).toContain(EARLY);
      const alert = view.getByRole("alert");
      expect(alert.textContent).toBe(NOT_CLEARED);
      expect(view.getByTestId("origin-note").contains(alert)).toBe(true);

      // The next one the machine takes. The words go with the press, before any answer.
      const taken = holdLine("G92.1");
      fireEvent.click(view.getByText(CORNER));
      await settle();
      expect(view.queryByRole("alert")).toBeNull();
      taken(reply("ok"));
      await settle();
      expect(view.queryByRole("alert")).toBeNull();
      expect(question()).toBe("beforeHome");
      await report([0, 0]);
      expect(question()).toBeNull();
      expect(gate()).toBe("ok");
    }
  );

  it.each(REFUSED)(
    "Q6: Set It Again answered by %s: still asked, it says so, and START refuses",
    async (_name, answer) => {
      const memory = remembered();
      useStore.setState({ originQuestion: "cleared", originMemory: memory });
      answers["G92 X0 Y0"] = answer;
      const view = render(<MachinePanel />);
      fireEvent.click(view.getByText(SET));
      await settle();
      expect(sent()).toEqual(["G92 X0 Y0"]);
      await report([0, 0]);
      expect(question()).toBe("cleared");
      expect(useStore.getState().originMemory).toBe(memory);
      expect(gate()).toContain(GONE);
      expect(view.getByTestId("origin-question").textContent).toContain(GONE + MOVE);
      const alert = view.getByRole("alert");
      expect(alert.textContent).toBe(NOT_SET);
      expect(view.getByTestId("origin-note").contains(alert)).toBe(true);

      delete answers["G92 X0 Y0"];
      fireEvent.click(view.getByText(SET));
      await settle();
      await report(null); // taken, and not confirmed yet
      expect(view.queryByRole("alert")).toBeNull();
      expect(view.getByTestId("origin-question").textContent).toContain(TAKEN);
    }
  );

  it("Q8: an origin stored in the machine stays after Use the Bed Corner, and is still asked about", async () => {
    const unhomed = { homed: false };
    const view = render(<MachinePanel />);
    await report([0, 0], unhomed);
    await act(async () => void (await machineConnection.send("G10 L20 P1 X0 Y0")));
    await report([200, 100], unhomed);
    expect(view.getByTestId("origin-question").textContent).toContain(EARLY + HOME_FIRST);

    fireEvent.click(view.getByText(CORNER));
    await settle();
    await report([200, 100], unhomed);
    expect(question()).toBe("beforeHome");
    expect(gate()).toBe(`${STORED} Press Home, then Set It Again.`);
    const box = view.getByTestId("origin-box");
    expect(box.textContent).toContain(STORED + HOME_FIRST);
    expect(box.textContent).toContain("Work origin offset: X200.000 Y100.000");
    expect(box.textContent).toContain(
      "Clear offset doesn't remove an origin stored in the controller (G54)."
    );

    await report([200, 100]); // a Home alone does not answer it
    expect(gate()).toContain(STORED);
    fireEvent.click(view.getByText(SET));
    await settle();
    await report([200, 100]);
    expect(question()).toBeNull();
    expect(gate()).toBe("ok");
  });

  it("its space keeps one size while the reasons come and go", () => {
    useStore.setState({ originQuestion: "cleared", originMemory: remembered() });
    const view = render(<MachinePanel />);
    const note = view.getByTestId("origin-note");
    const before = note.getAttribute("style");
    expect(note.style.height).toBe("32px");
    expect(note.style.flexShrink).toBe("0");
    act(() => useStore.setState({ motionPending: true }));
    expect(view.getByTestId("origin-note")).toBe(note);
    expect(note.textContent).not.toBe("");
    expect(note.getAttribute("style")).toBe(before);
  });

  it("the two buttons are full size and are not motion buttons", () => {
    useStore.setState({ originQuestion: "cleared", originMemory: remembered() });
    const view = render(<MachinePanel />);
    for (const label of [SET, CORNER]) {
      expect(view.getByText(label).hasAttribute("data-motion")).toBe(false);
      expect(view.getByText(label).style.minHeight).toBe("24px");
    }
  });

  it("at a zero offset the box asks, and claims no offset", () => {
    useStore.setState({ originQuestion: "cleared", originMemory: remembered() });
    const view = render(<MachinePanel />);
    const box = view.getByTestId("origin-box");
    expect(box.textContent).not.toContain("Work origin offset");
    expect(box.textContent).not.toContain("Clear offset");
    act(() => useStore.setState({ machineConnected: false, machineState: "disconnected" }));
    expect(view.queryByTestId("origin-box")).toBeNull();
  });

  it("with no question the box is as it was: none at zero, and no new buttons beside an offset", () => {
    const view = render(<MachinePanel />);
    expect(view.queryByTestId("origin-box")).toBeNull();
    act(() => useStore.setState({ workCoordOffset: { x: 5, y: 7 }, originMemory: remembered() }));
    const box = view.getByTestId("origin-box");
    expect([...box.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Clear offset (G92.1)",
    ]);
    expect(box.children).toHaveLength(3); // the numbers, the detail, the button
  });
});

describe("blue and small things can be read", () => {
  afterEach(() => useStore.setState({ powerScaleUnread: false }));

  it("blue words use the blue made for words", () => {
    const { getByText } = render(<MachinePanel />);
    expect(getByText("Generate G-code").style.color).toBe("var(--accent-text)");
    expect(getByText("Home").style.color).toBe("var(--accent-text)");
  });

  it("white words sit on the dark blue", () => {
    const { getByText } = render(<MachinePanel />);
    fireEvent.click(getByText("Enable soft limits…"));
    expect(getByText("I have limit switches — Enable").style.background).toBe(
      "var(--accent-strong)"
    );
  });

  it("Clear offset and Read $30 Again are full-size buttons", () => {
    useStore.setState({
      workCoordOffset: { x: 5, y: 7 },
      grblLaserMode: false,
      powerScaleUnread: true,
    });
    const { getByText } = render(<MachinePanel />);
    for (const name of ["Clear offset (G92.1)", "Read $30 Again"]) {
      const { fontSize, minHeight } = getByText(name).style;
      expect([name, fontSize, minHeight]).toEqual([name, "var(--text-xs)", "24px"]);
    }
  });
});

describe("red words use the red that can be read", () => {
  it("the alarm heading", () => {
    useStore.setState({ machineState: "alarm" });
    const { getByText } = render(<MachinePanel />);
    expect(getByText("The machine is locked.").style.color).toBe("var(--danger-text)");
  });

  it("the laser mode warning and its button", () => {
    useStore.setState({ grblLaserMode: false });
    const { getByText } = render(<MachinePanel />);
    expect(getByText(/^Laser mode \(\$32\) is off/).parentElement!.style.color).toBe(
      "var(--danger-text)"
    );
    expect(getByText("Enable Laser Mode ($32=1)").style.background).toBe("var(--danger-strong)");
  });

  it("the unconfirmed bed", () => {
    useStore.setState({ workspaceVerified: false });
    const { getByText } = render(<MachinePanel />);
    expect(getByText("Bed size unconfirmed").parentElement!.style.color).toBe("var(--danger-text)");
  });
});

const BED_CORNER_LINE = "Use the Bed Corner burns the job where it's drawn on the bed.";

/** An origin in doubt, as the box asks about it. */
const ask = (patch: Partial<OriginMemory> = {}) =>
  useStore.setState({
    originQuestion: "cleared",
    originMemory: {
      x: 200,
      y: 100,
      setUnhomed: false,
      line: "set",
      waiting: false,
      ...patch,
    } as OriginMemory,
  });

const UNANSWERED_STOP = {
  episode: 1,
  connId: 1,
  phase: "pending",
  overdue: false,
  fault: false,
  underDialog: false,
} as const;

const offLines = (view: ReturnType<typeof render>) =>
  [...view.getByTestId("machine-off-line").children].map((el) => el.textContent);

describe("the alarm box says only what Kerf knows", () => {
  const box = (view: ReturnType<typeof render>) => view.getByTestId("alarm-box");
  const words = (view: ReturnType<typeof render>) =>
    [...box(view).children].slice(0, 2).map((el) => el.textContent);

  // A job START would take, but for the lock.
  beforeEach(() => {
    useStore.setState({
      machineState: "alarm",
      resetLock: false,
      gcodeResult: {
        lineCount: 1,
        cutDistance: 0,
        travelDistance: 0,
        estimatedTimeSecs: 0,
        moves: [{ x: 10, y: 10 }],
      } as unknown as AppState["gcodeResult"],
      gcodeStale: false,
      workspaceWidth: 500,
      workspaceHeight: 300,
      originTop: false,
    });
    useStore.getState().setTrust({ trustHomed: false });
  });
  afterEach(() => useStore.setState({ gcodeResult: null, gcodeStale: false }));

  const OFFERS = "Kerf reset it. Press Home, or START will home it first.";
  const HOME_ALONE = "Kerf reset it. Check it, then press Home.";

  it.each([
    ["the work origin is in doubt", { originQuestion: "cleared" }],
    ["there is no G-code", { gcodeResult: null }],
    ["the G-code is old", { gcodeStale: true }],
    ["the status is stale", { statusStale: true }],
    ["laser mode is off", { grblLaserMode: false }],
    ["the bed size is not confirmed", { workspaceVerified: false }],
    ["the job is off the bed", { workspaceWidth: 5 }],
    ["the work origin is not known", { workCoordOffset: { x: NaN, y: NaN } }],
    ["the head is moving", { motionPending: true }],
    ["a job is running", { jobRunning: true }],
  ] as const)("names Home alone while %s, as START would refuse", (_name, blocked) => {
    useStore.setState({ resetLock: true });
    const view = render(<MachinePanel />);
    expect(words(view)[1]).toBe(OFFERS);
    act(() => useStore.setState(blocked));
    expect(canStartJob(useStore.getState()).ok).toBe(false);
    expect(words(view)[1]).toBe(HOME_ALONE);
  });

  it.each([
    "Connected to /dev/ttyUSB0 at 115200 baud",
    "GrblHAL 1.1f ['$' or '$HELP' for help]",
    "ets Jun  8 2016 ALARM:1 Grbl 1.1h ['$' for help]",
  ])("a new connection ends the old number, when the controller says %s", async (banner) => {
    const base = mockInvoke.getMockImplementation() as (c: string, a?: unknown) => Promise<unknown>;
    mockInvoke.mockImplementation(async (cmd: string, args?: unknown) =>
      cmd === "serial_connect" ? { banner, connId: 2 } : base(cmd, args)
    );
    useStore.getState().addConsoleLine("ALARM:1", "error");
    const view = render(<MachinePanel />);
    expect(words(view)[0]).toBe("The machine is locked (alarm 1).");

    await act(async () => void (await machineConnection.connect("/dev/ttyUSB0", 115200)));
    act(() => useStore.setState({ machineState: "alarm" }));
    expect(words(view)[0]).toBe("The machine is locked.");

    // One raised on this connection is its own.
    act(() => useStore.getState().addConsoleLine("ALARM:9", "error"));
    expect(words(view)[0]).toBe("The machine is locked (alarm 9).");
  });

  it("follows the store: our reset, an alarm number, then an unlock", () => {
    useStore.setState({ resetLock: true });
    const view = render(<MachinePanel />);
    expect(words(view)).toEqual([
      "The machine is locked.",
      "Kerf reset it. Press Home, or START will home it first.",
    ]);

    act(() => {
      useStore.setState({ resetLock: false });
      useStore.getState().addConsoleLine("ALARM:1", "error");
    });
    expect(words(view)).toEqual([
      "The machine is locked (alarm 1).",
      "A limit switch was hit. Check it, then press Home.",
    ]);

    act(() => useStore.getState().addConsoleLine("$X", "sent"));
    expect(words(view)).toEqual(["The machine is locked.", "Check it, then press Home."]);

    act(() => useStore.getState().setTrust({ homingSetting: "off" }));
    expect(words(view)).toEqual(["The machine is locked.", "Check it, then press Unlock."]);
  });

  it("offers no START once the machine reads as homed", () => {
    useStore.setState({ resetLock: true });
    useStore.getState().setTrust({ trustHomed: true });
    const view = render(<MachinePanel />);
    expect(words(view)[1]).toBe("Kerf reset it. Check it, then press Home.");
  });

  it("keeps two lines for its sentence, so that its buttons stay put", () => {
    useStore.getState().addConsoleLine("ALARM:2", "error");
    const view = render(<MachinePanel />);
    const sentence = box(view).children[1] as HTMLElement;
    expect([sentence.style.minHeight, sentence.style.lineHeight]).toEqual(["32px", "16px"]);
  });

  it.each(["Unlock ($X)", "Home ($H)"])("%s is 11 px text on a 24 px target", (label) => {
    const view = render(<MachinePanel />);
    const { fontSize, minHeight } = view.getByText(label).style;
    expect([fontSize, minHeight]).toEqual(["var(--text-xs)", "24px"]);
  });
});

describe("Set Origin is held by the rule that holds Set It Again", () => {
  const set = (view: ReturnType<typeof render>) => button(view.getByText("Set Origin"));
  const again = (view: ReturnType<typeof render>) => button(view.getByText("Set It Again"));

  it("is off and on with it, in every state", () => {
    ask();
    const view = render(<MachinePanel />);
    const flags = [false, true];
    let lit = 0;
    for (const machineState of ["idle", "alarm"] as const)
      for (const homingSetting of ["on", "off", "unread"] as const)
        for (const trustHomed of flags)
          for (const jobRunning of flags)
            for (const motionPending of flags)
              for (const stopOutcome of [null, UNANSWERED_STOP])
                for (const positionKind of ["machine", null] as const) {
                  const state = {
                    machineState,
                    homingSetting,
                    trustHomed,
                    jobRunning,
                    motionPending,
                    stopOutcome,
                    positionKind,
                  };
                  act(() => useStore.setState(state));
                  expect(set(view).disabled, JSON.stringify(state)).toBe(again(view).disabled);
                  if (!set(view).disabled) lit++;
                }
    // Idle, still and reported, on a machine that has homed or does not home.
    expect(lit).toBe(4);
  });

  it.each([
    ["the machine has not homed", { trustHomed: false }],
    ["homing was never read", { trustHomed: false, homingSetting: "unread" }],
    ["the machine is in alarm", { machineState: "alarm" }],
    ["a STOP is unanswered", { stopOutcome: UNANSWERED_STOP }],
  ] as const)("sends nothing while %s, also if still drawn as on", async (_name, held) => {
    const view = render(<MachinePanel />);
    act(() => {
      useStore.setState(held);
      expect(set(view).disabled).toBe(false); // still as drawn before
      fireEvent.click(set(view));
    });
    await settle();
    expect(set(view).disabled).toBe(true);
    expect(sent()).toEqual([]);
  });

  it("a machine that does not home sets its origin without homing", async () => {
    useStore.getState().setTrust({ trustHomed: false, homingSetting: "off" });
    const view = render(<MachinePanel />);
    expect(set(view).disabled).toBe(false);
    expect(set(view).title).toBe("");
    fireEvent.click(set(view));
    await settle();
    expect(sent()).toEqual(["G92 X0 Y0"]);
  });

  it("while homing is unread, says so and names reconnect, never 'until homed'", () => {
    ask();
    useStore.getState().setTrust({ trustHomed: false, homingSetting: "unread" });
    const view = render(<MachinePanel />);
    expect(offLines(view)).toEqual([UNREAD_WORDS]);
    expect(set(view).title).toBe(UNREAD_WORDS);
    expect(again(view).title).toBe(UNREAD_WORDS);
    expect(view.getByTestId("origin-question").textContent).toContain(UNREAD_WORDS);
    expect(view.getByTestId("machine-off-line").style.height).toBe("32px");

    // Beside Fire's line there is one line for it.
    act(() => useStore.setState({ statusStale: true }));
    expect(offLines(view)).toEqual([
      "Fire can't be used until the machine reports its status.",
      "Set Origin: homing isn't read yet. Reconnect.",
    ]);
    expect(view.container.textContent).not.toContain("until the machine is homed");
  });

  it("says why under the buttons, in the same two lines", () => {
    const view = render(<MachinePanel />);
    const area = view.getByTestId("machine-off-line");
    const before = area.getAttribute("style");
    const wraps = () => [...area.children].map((el) => (el as HTMLElement).style.whiteSpace);

    act(() => useStore.getState().setTrust({ trustHomed: false }));
    expect(offLines(view)).toEqual(["Set Origin can't be used until the machine is homed."]);
    expect(set(view).title).toBe(
      "Press Home, move the laser to your start point, then press Set Origin."
    );

    // Too long for one line, and alone, so it takes both.
    act(() => useStore.setState({ machineState: "alarm" }));
    expect(offLines(view)).toEqual([
      "Fire and Set Origin can't be used while the machine is in alarm.",
    ]);
    expect(wraps()).toEqual(["normal"]);
    expect(set(view).title).toBe("Off while the machine is in alarm");

    act(() => useStore.setState({ motionPending: true }));
    expect(offLines(view)).toEqual([
      "Fire and Set Origin can't be used while in alarm.",
      "Home can't be used until the move ends.",
    ]);
    expect(wraps()).toEqual(["nowrap", "nowrap"]);

    act(() => useStore.setState({ motionPending: false, machineState: "idle", statusStale: true }));
    expect(offLines(view)).toEqual([
      "Fire can't be used until the machine reports its status.",
      "Set Origin can't be used until the machine is homed.",
    ]);

    act(() => useStore.setState({ statusStale: false, stopOutcome: UNANSWERED_STOP }));
    expect(offLines(view)).toEqual(["Set Origin can't be used until the STOP is answered."]);
    expect(area.getAttribute("style")).toBe(before);
  });

  it("never writes a third line, which could not be seen", () => {
    useStore.setState({ statusStale: true, stopOutcome: UNANSWERED_STOP });
    useStore.getState().setTrust({ homingSetting: "off" });
    const view = render(<MachinePanel />);
    expect(offLines(view)).toEqual([
      "Fire can't be used until the machine reports its status.",
      "Home can't be used while homing is off ($22=0).",
    ]);
  });
});

describe("the origin box says what the bed corner does", () => {
  const note = (view: ReturnType<typeof render>) => view.getByTestId("origin-note");

  it("in the kept space, without an alert, and gives way to any other note", async () => {
    ask();
    answers["G92 X0 Y0"] = async () => reply("error:9");
    const view = render(<MachinePanel />);
    expect(note(view).textContent).toBe(BED_CORNER_LINE);
    expect(note(view).style.height).toBe("32px");
    expect(view.queryByRole("alert")).toBeNull();

    act(() => useStore.setState({ motionPending: true }));
    expect(note(view).textContent).toBe("Off until the machine finishes its last move");
    act(() => useStore.setState({ motionPending: false }));

    fireEvent.click(view.getByText("Set It Again"));
    await settle();
    await report([0, 0]); // still, so the refusal is what there is to say
    expect(note(view).textContent).toBe(
      "The machine didn't confirm the new origin. Try again, or reconnect."
    );
  });

  it("is not said once the question has closed", () => {
    ask();
    const view = render(<MachinePanel />);
    act(() => useStore.setState({ originQuestion: null, originMemory: null }));
    expect(note(view).textContent).toBe("");
  });

  it("the box's heading is the warning colour, not tan", () => {
    ask();
    const view = render(<MachinePanel />);
    expect(view.getByTestId("origin-box").style.color).toBe("var(--warning)");
    expect(view.getByText("Your work origin may be gone.").style.color).toBe("");
  });
});

describe("Home in the origin box", () => {
  const inBox = (view: ReturnType<typeof render>) =>
    [...view.getByTestId("origin-box").querySelectorAll("button")] as HTMLButtonElement[];
  const names = (view: ReturnType<typeof render>) => inBox(view).map((b) => b.textContent);
  /** The last in the document: the button row's, below the box. */
  const panelHome = (view: ReturnType<typeof render>) =>
    button(view.getAllByText("Home").slice(-1)[0]);

  beforeEach(() => {
    useStore.getState().setTrust({ trustHomed: false });
    ask();
  });

  it("stands before Set It Again, is a motion button, and homes", async () => {
    const view = render(<MachinePanel />);
    expect(names(view)).toEqual(["Home", "Set It Again", "Use the Bed Corner"]);
    const home = inBox(view)[0];
    expect(home.hasAttribute("data-motion")).toBe(true);
    expect(home.closest("[data-motion-panel]")).not.toBeNull();
    expect(home.style.visibility).toBe("");
    expect(home.style.minHeight).toBe("24px");
    expect(home.style.fontSize).toBe("var(--text-xs)");
    expect(home.title).toBe("Home ($H)");
    fireEvent.click(home);
    await settle();
    expect(sent()).toEqual(["$H"]);
  });

  it.each([
    ["a job runs", { jobRunning: true }],
    ["the head moves", { motionPending: true }],
  ] as const)("is off with the panel's Home while %s", async (_name, held) => {
    useStore.setState(held);
    const view = render(<MachinePanel />);
    const home = inBox(view)[0];
    expect(panelHome(view)).not.toBe(home);
    expect(home.disabled).toBe(true);
    expect(panelHome(view).disabled).toBe(true);
    expect(home.title).toBe(panelHome(view).title);
    fireEvent.click(home);
    await settle();
    expect(sent()).toEqual([]);
  });

  it("once homed it is hidden and off, and no button beside it moves", () => {
    const view = render(<MachinePanel />);
    const before = inBox(view);
    act(() => useStore.getState().setTrust({ trustHomed: true }));
    expect(inBox(view)).toEqual(before);
    expect(before[0].style.visibility).toBe("hidden");
    expect(before[0].disabled).toBe(true);
  });

  it("is off while the answered box stays up", () => {
    const view = render(<MachinePanel />);
    const home = inBox(view)[0];
    act(() => useStore.setState({ originQuestion: null, originMemory: null }));
    expect(inBox(view)[0]).toBe(home);
    expect(home.disabled).toBe(true);
    expect(home.title).toBe("Origin settled.");
  });

  it.each(["unread", "off"] as const)(
    "keeps its place as $22 is read, from %s, so the other two never move",
    (first) => {
      useStore.getState().setTrust({ homingSetting: first });
      const view = render(<MachinePanel />);
      const row = inBox(view);
      expect(names(view)).toEqual(["Home", "Set It Again", "Use the Bed Corner"]);
      for (const homingSetting of [first, "off", "unread", "on", "off"] as const) {
        act(() => useStore.getState().setTrust({ homingSetting }));
        expect(inBox(view)).toHaveLength(3);
        inBox(view).forEach((b, i) => expect(b).toBe(row[i]));
        const off = homingSetting === "off";
        const { visibility, display } = row[0].style;
        expect([visibility, display]).toEqual([off ? "hidden" : "", ""]);
        expect(row[0].disabled).toBe(off);
      }
    }
  );

  it("keeps two lines for what to do, which changes as $22 is read", () => {
    const view = render(<MachinePanel />);
    const next = view.getByTestId("origin-question").querySelectorAll("span")[1];
    expect([next.style.minHeight, next.style.lineHeight]).toEqual(["32px", "16px"]);
  });
});
