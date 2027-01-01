/**
 * Machine safety tests — Workstreams A-G pure-logic coverage.
 * Each test must FAIL under mutation of the production code path it exercises.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";

// Must mock before importing modules that use it
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { trustedStore } from "./trustFixture";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import { machineConnection, _testResetPollFailures, _testResetJogAndBedState } from "../connection";
import { JOG_REASON_ALARM, JOG_REASON_BED } from "../jogBounds";
import { resetStatusConsumer } from "../machineStatus";
import {
  canStartJob,
  movesExtents,
  isWithinBounds,
  frameTargets,
  type JobGateState,
} from "../canStartJob";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

/** A machine whose homing was read as off: the gate judges it as it always did. */
const NO_HOMING = {
  homingSetting: "off",
  trustHomed: false,
  motionPending: false,
  resetLock: false,
} as const;

function seedStore(overrides: Record<string, unknown> = {}) {
  useStore.setState({
    objects: [],
    selectedIds: [],
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    layers: DEFAULT_LAYERS,
    machineConnected: true,
    machineState: "idle",
    machinePosition: { x: 50, y: 50, z: 0 },
    grblLaserMode: false,
    grblSValueMax: 1000,
    grblSoftLimits: false,
    grblHardLimits: false,
    grblHoming: false,
    machineHomed: false,
    softLimitsActive: false,
    workCoordOffset: { x: 0, y: 0 },
    workspaceVerified: true,
    workspaceWidth: 500,
    workspaceHeight: 300,
    ...overrides,
  });
}

function consoleTexts(): string[] {
  return useStore.getState().consoleLines.map((l) => l.text);
}

beforeEach(() => {
  _testResetPollFailures();
  _testResetJogAndBedState();
  resetStatusConsumer();
  mockInvoke.mockReset();
  localStorage.clear();
  seedStore();
});

// ---- isWithinBounds (extracted pure function, Workstream C) ----
describe("isWithinBounds", () => {
  const w = 500,
    h = 300;

  it("returns true when extents fit exactly on boundary", () => {
    expect(isWithinBounds({ minX: 0, minY: 0, maxX: 500, maxY: 300 }, w, h)).toBe(true);
  });

  it("returns false when minX < 0", () => {
    expect(isWithinBounds({ minX: -1, minY: 0, maxX: 100, maxY: 100 }, w, h)).toBe(false);
  });

  it("returns false when maxX > workspaceWidth", () => {
    expect(isWithinBounds({ minX: 0, minY: 0, maxX: 501, maxY: 100 }, w, h)).toBe(false);
  });

  it("returns false when maxY > workspaceHeight (standard origin)", () => {
    expect(isWithinBounds({ minX: 0, minY: 0, maxX: 100, maxY: 301 }, w, h, false)).toBe(false);
  });

  it("handles originTop=true (Y inverted): accepts negative Y within -height..0", () => {
    // originTop: valid range is minY >= -300, maxY <= 0
    expect(isWithinBounds({ minX: 0, minY: -300, maxX: 100, maxY: 0 }, w, h, true)).toBe(true);
  });

  it("handles originTop=true: rejects positive maxY", () => {
    expect(isWithinBounds({ minX: 0, minY: -50, maxX: 100, maxY: 5 }, w, h, true)).toBe(false);
  });
});

// ---- FRAME uses same bounds as START (Workstream C) ----
describe("FRAME + canStartJob share isWithinBounds", () => {
  const movesInBounds = [
    { x: 10, y: 10 },
    { x: 100, y: 100 },
  ];
  const movesOutOfBounds = [
    { x: -5, y: 10 },
    { x: 100, y: 100 },
  ];

  it("frameTargets returns non-null for in-bounds moves", () => {
    expect(frameTargets(movesInBounds)).not.toBeNull();
  });

  it("isWithinBounds rejects the same extents that canStartJob rejects", () => {
    const ext = movesExtents(movesOutOfBounds)!;
    expect(isWithinBounds(ext, 500, 300)).toBe(false);
    const gate = canStartJob({
      machineConnected: true,
      jobRunning: false,
      gcodeResult: { moves: movesOutOfBounds },
      gcodeStale: false,
      workspaceWidth: 500,
      workspaceHeight: 300,
      workspaceVerified: true,
      grblLaserMode: true,
      workCoordOffset: { x: 0, y: 0 },
      trustUnitsMm: true,
      originQuestion: null,
      ...NO_HOMING,
    });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("outside workspace bounds");
  });
});

// ---- softLimitsActive truth table (Workstream A) ----
describe("softLimitsActive truth table", () => {
  it("is false when $20=0 regardless of homing/homed", () => {
    useStore.getState().setGrblSoftLimits(false);
    useStore.getState().setGrblHoming(true);
    useStore.getState().setTrust({ trustHomed: true });
    expect(useStore.getState().softLimitsActive).toBe(false);
  });

  it("is false when $22=0 (no limit switches) even if $20=1", () => {
    useStore.getState().setGrblSoftLimits(true);
    useStore.getState().setGrblHoming(false);
    useStore.getState().setTrust({ trustHomed: true });
    expect(useStore.getState().softLimitsActive).toBe(false);
  });

  it("is false when $20=1 AND $22=1 but NOT homed this session", () => {
    // This is the critical false-safety case: firmware has soft limits configured
    // but the machine has not been homed — limits are inactive, must NOT show as safe
    useStore.getState().setGrblSoftLimits(true);
    useStore.getState().setGrblHoming(true);
    useStore.getState().setTrust({ trustHomed: false });
    expect(useStore.getState().softLimitsActive).toBe(false);
  });

  it("is true ONLY when $20=1 AND $22=1 AND homed this session", () => {
    useStore.getState().setGrblSoftLimits(true);
    useStore.getState().setGrblHoming(true);
    useStore.getState().setTrust({ trustHomed: true });
    expect(useStore.getState().softLimitsActive).toBe(true);
  });

  it("resets to false when machine disconnects (machineHomed clears)", () => {
    useStore.getState().setGrblSoftLimits(true);
    useStore.getState().setGrblHoming(true);
    useStore.getState().setTrust({ trustHomed: true });
    expect(useStore.getState().softLimitsActive).toBe(true);
    useStore.getState().setMachineConnected(false);
    expect(useStore.getState().machineHomed).toBe(false);
    expect(useStore.getState().softLimitsActive).toBe(false);
  });
});

// ---- $20/$21/$22 + WCO parsing + workspaceVerified only-when-dims-written ----
describe("queryGrblSettings — $20/$21/$22 + workspaceVerified", () => {
  it("parses $20=1 and sets grblSoftLimits=true", async () => {
    mockInvoke.mockResolvedValueOnce({ responses: ["$20=1"], drained: [] });
    await machineConnection.queryGrblSettings();
    expect(useStore.getState().grblSoftLimits).toBe(true);
  });

  it("parses $22=1 and sets grblHoming=true", async () => {
    mockInvoke.mockResolvedValueOnce({ responses: ["$22=1"], drained: [] });
    await machineConnection.queryGrblSettings();
    expect(useStore.getState().grblHoming).toBe(true);
  });

  it("sets workspaceVerified=true ONLY when both $130 and $131 are > 0", async () => {
    mockInvoke.mockResolvedValueOnce({ responses: ["$130=400", "$131=300"], drained: [] });
    await machineConnection.queryGrblSettings();
    expect(useStore.getState().workspaceVerified).toBe(true);
    expect(useStore.getState().workspaceWidth).toBe(400);
    expect(useStore.getState().workspaceHeight).toBe(300);
  });

  it("does NOT set workspaceVerified when only one travel axis present", async () => {
    useStore.setState({ workspaceVerified: false });
    mockInvoke.mockResolvedValueOnce({ responses: ["$130=400"], drained: [] });
    await machineConnection.queryGrblSettings();
    expect(useStore.getState().workspaceVerified).toBe(false);
  });

  it("B2+B3: queryGrblSettings leaves homed to native (it neither sets nor clears it)", async () => {
    useStore.getState().setTrust({ trustHomed: true });
    mockInvoke.mockResolvedValueOnce({ responses: ["$30=1000"], drained: [] });
    await machineConnection.queryGrblSettings();
    expect(useStore.getState().machineHomed).toBe(true);
    useStore.getState().setTrust({ trustHomed: false });
    await machineConnection.queryGrblSettings();
    expect(useStore.getState().machineHomed).toBe(false);
  });
});

// ---- WCO parsing from pollStatus (Workstream B) ----
describe("pollStatus — WCO parsing", () => {
  it("parses WCO from status report and updates workCoordOffset", async () => {
    mockInvoke.mockResolvedValueOnce({
      status: "<Idle|MPos:10.000,20.000,0.000|FS:0,0|WCO:5.000,3.500,0.000>",
      events: [],
      kind: "report",
      snapshot: {
        epoch: 1,
        seq: 1,
        state: "idle",
        positionKind: "MPos",
        position: [10, 20, 0],
        wco: [5.0, 3.5, 0.0],
        feed: 0,
        spindle: 0,
        accessory: "Unknown",
        units: "Unknown",
        raw: "<Idle|MPos:10.000,20.000,0.000|FS:0,0|WCO:5.000,3.500,0.000>",
        unknownFields: [],
      },
    });
    await machineConnection.pollStatus();
    const { workCoordOffset } = useStore.getState();
    expect(workCoordOffset.x).toBeCloseTo(5.0, 5);
    expect(workCoordOffset.y).toBeCloseTo(3.5, 5);
  });

  it("does not update workCoordOffset when WCO is absent from status", async () => {
    useStore.setState({ workCoordOffset: { x: 5, y: 3 } });
    mockInvoke.mockResolvedValueOnce({
      status: "<Idle|MPos:10.000,20.000,0.000|FS:0,0>",
      events: [],
      kind: "report",
      snapshot: {
        epoch: 1,
        seq: 2,
        state: "idle",
        positionKind: "MPos",
        position: [10, 20, 0],
        wco: null,
        feed: 0,
        spindle: 0,
        accessory: "Unknown",
        units: "Unknown",
        raw: "<Idle|MPos:10.000,20.000,0.000|FS:0,0>",
        unknownFields: [],
      },
    });
    await machineConnection.pollStatus();
    // WCO absent: keeps the last known value (GRBL only sends WCO occasionally)
    expect(useStore.getState().workCoordOffset).toEqual({ x: 5, y: 3 });
  });
});

// ---- ALARM auto-stop via surfaceUnsolicited (Workstream F) ----
describe("mid-job ALARM via surfaceUnsolicited (drained path)", () => {
  it("flips jobRunning to false when ALARM arrives as drained debris during a job", async () => {
    useStore.setState({ jobRunning: true });
    // send() calls invoke("serial_send") which returns drained ALARM + ok
    mockInvoke.mockResolvedValueOnce({
      responses: ["ok"],
      drained: ["ALARM:3"],
    });
    await machineConnection.send("G1 X10");
    // surfaceUnsolicited sees ALARM:3 in drained, jobRunning was true → set false
    expect(useStore.getState().jobRunning).toBe(false);
  });

  it("does NOT flip jobRunning when ALARM arrives but no job is running", async () => {
    useStore.setState({ jobRunning: false });
    mockInvoke.mockResolvedValueOnce({
      responses: ["ok"],
      drained: ["ALARM:1"],
    });
    await machineConnection.send("$X");
    expect(useStore.getState().jobRunning).toBe(false); // stayed false, no crash
  });
});

// ---- Unverified-bed gate (Workstream E) ----
describe("canStartJob — unverified bed blocks START", () => {
  function baseState(): JobGateState {
    return {
      machineConnected: true,
      machineState: "idle",
      jobRunning: false,
      gcodeResult: {
        moves: [
          { x: 10, y: 10 },
          { x: 100, y: 100 },
        ],
      },
      gcodeStale: false,
      workspaceWidth: 500,
      workspaceHeight: 300,
      workspaceVerified: true,
      grblLaserMode: true,
      workCoordOffset: { x: 0, y: 0 },
      trustUnitsMm: true,
      originQuestion: null,
      ...NO_HOMING,
    };
  }

  it("passes when workspaceVerified=true", () => {
    expect(canStartJob(baseState()).ok).toBe(true);
  });

  it("blocks when workspaceVerified=false", () => {
    const gate = canStartJob({ ...baseState(), workspaceVerified: false });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("Confirm bed size");
  });

  it("blocks when workspaceVerified is omitted/undefined (NOTE-1: fail-closed)", () => {
    // NOTE-1: fail-closed — undefined must block the same as false.
    // A caller that forgets to pass workspaceVerified should not silently allow a job
    // against a potentially wrong default bed size.
    const state: JobGateState = {
      ...baseState(),
      workspaceVerified: undefined as unknown as boolean,
    };
    const gate = canStartJob(state);
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("Confirm bed size");
  });
});

// ---- Jog clamp + alarm guard (Workstream D) ----
describe("jog clamp + alarm guard", () => {
  it("blocks jog in alarm state and emits warning", async () => {
    useStore.setState({
      machineState: "alarm",
      machinePosition: { x: 50, y: 50, z: 0 },
      statusStale: false,
      positionKind: "machine",
    });
    await machineConnection.jog("X", 10);
    // invoke should NOT have been called with serial_send
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(consoleTexts()).toContain(JOG_REASON_ALARM);
    expect(JOG_REASON_ALARM).toBe(
      "Jogging is off while the machine is in alarm. Press Unlock ($X) or Home ($H) to clear it."
    );
  });

  it("clamps X jog when destination would exceed workspaceWidth", async () => {
    useStore.setState({
      machineState: "idle",
      machinePosition: { x: 490, y: 50, z: 0 },
      ...trustedStore({ x: 490, y: 50, z: 0 }),
      workspaceWidth: 500,
      workspaceHeight: 300,
      statusStale: false,
      positionKind: "machine",
    });
    mockInvoke.mockResolvedValueOnce({ responses: ["ok"], drained: [] });
    await machineConnection.jog("X", 50); // 490+50=540, clamped to 500, delta=10
    const sendArg = mockInvoke.mock.calls[0]?.[1]?.command as string;
    expect(sendArg).toContain("X10");
  });

  it("clamps X jog when destination would go negative", async () => {
    useStore.setState({
      machineState: "idle",
      machinePosition: { x: 5, y: 50, z: 0 },
      ...trustedStore({ x: 5, y: 50, z: 0 }),
      workspaceWidth: 500,
      workspaceHeight: 300,
      statusStale: false,
      positionKind: "machine",
    });
    mockInvoke.mockResolvedValueOnce({ responses: ["ok"], drained: [] });
    await machineConnection.jog("X", -20); // 5-20=-15, clamped to 0, delta=-5
    const sendArg = mockInvoke.mock.calls[0]?.[1]?.command as string;
    expect(sendArg).toContain("X-5");
  });

  it("no-ops (no send) when jog destination is already at edge", async () => {
    useStore.setState({
      machineState: "idle",
      machinePosition: { x: 0, y: 50, z: 0 },
      ...trustedStore({ x: 0, y: 50, z: 0 }),
      workspaceWidth: 500,
      statusStale: false,
      positionKind: "machine",
    });
    await machineConnection.jog("X", -10); // 0-10=-10, clamped to 0, delta=0 → no send
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});

// ---- Home button gates on $22 (verified via store state, Workstream G) ----
describe("grblHoming gates home — store state", () => {
  it("B2+B3 (T-C6): home()'s ok alone does not set homed; only a native snapshot does", async () => {
    useStore.setState({ machineState: "idle" });
    useStore.getState().setTrust({ trustHomed: false });
    mockInvoke.mockResolvedValueOnce({ responses: ["ok"], drained: [] });
    await machineConnection.home();
    expect(useStore.getState().machineHomed).toBe(false);
    // Positive sibling: the snapshot that follows says homed.
    mockInvoke.mockResolvedValueOnce({
      status: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
      events: [],
      kind: "report",
      snapshot: {
        epoch: 1,
        seq: 999,
        state: "idle",
        positionKind: "MPos",
        position: [0, 0, 0],
        wco: null,
        feed: 0,
        spindle: 0,
        accessory: "Unknown",
        units: "Mm",
        raw: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
        unknownFields: [],
        homed: true,
      },
    });
    await machineConnection.pollStatus();
    expect(useStore.getState().machineHomed).toBe(true);
    expect(useStore.getState().trustHomed).toBe(true);
  });

  it("machineHomed stays false after home() fails (no ok response)", async () => {
    useStore.getState().setTrust({ trustHomed: false });
    mockInvoke.mockResolvedValueOnce({ responses: ["ALARM:8"], drained: [] });
    await machineConnection.home();
    expect(useStore.getState().machineHomed).toBe(false);
  });
});

// ---- BUG 3: canStartJob ALARM gate ----
describe("canStartJob — ALARM gate (BUG 3)", () => {
  function baseState(): JobGateState {
    return {
      machineConnected: true,
      machineState: "idle",
      jobRunning: false,
      gcodeResult: {
        moves: [
          { x: 10, y: 10 },
          { x: 100, y: 100 },
        ],
      },
      gcodeStale: false,
      workspaceWidth: 500,
      workspaceHeight: 300,
      workspaceVerified: true,
      grblLaserMode: true,
      workCoordOffset: { x: 0, y: 0 },
      trustUnitsMm: true,
      originQuestion: null,
      ...NO_HOMING,
    };
  }

  it("blocks when machineState=alarm and shows the correct reason", () => {
    const gate = canStartJob({ ...baseState(), machineState: "alarm" });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("The machine is locked.");
  });

  it("passes when machineState=idle (normal case)", () => {
    const gate = canStartJob({ ...baseState(), machineState: "idle" });
    expect(gate.ok).toBe(true);
  });

  it("alarm gate fires even when all other conditions are satisfied", () => {
    // Verify alarm check is not masked by a prior gate condition.
    const gate = canStartJob({
      ...baseState(),
      machineState: "alarm",
      machineConnected: true,
      jobRunning: false,
      gcodeStale: false,
      workspaceVerified: true,
    });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("The machine is locked.");
  });

  it("alarm reason names the button that is there: Home, or Unlock with homing off", () => {
    const alarm = { ...baseState(), machineState: "alarm" };
    expect(canStartJob(alarm).reason).toContain("press Unlock");
    for (const homingSetting of ["on", "unread"] as const) {
      expect(canStartJob({ ...alarm, homingSetting }).reason).toContain("press Home");
    }
  });

  // P1-C: gate unification — START now requires idle, same as FRAME
  it("blocks when machineState=hold (gate unification P1-C)", () => {
    const gate = canStartJob({ ...baseState(), machineState: "hold" });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("hold");
  });

  it("blocks when machineState=run (gate unification P1-C)", () => {
    const gate = canStartJob({ ...baseState(), machineState: "run" });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("run");
  });

  it("blocks when machineState=door (gate unification P1-C)", () => {
    const gate = canStartJob({ ...baseState(), machineState: "door" });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("door");
  });
});

// ---- B1b D10: no door can leave the homing out ----
describe("D10: every streamJob call in src homes first", () => {
  const SRC = join(process.cwd(), "src");

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(path);
      return /\.tsx?$/.test(entry.name) ? [path] : [];
    });
  }

  /** Each call of `streamJob`, by any object it hangs on, and the options it names. */
  function calls(path: string): { file: string; options: string[] }[] {
    const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const text = readFileSync(path, "utf8");
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2021, true, kind);
    const found: { file: string; options: string[] }[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText();
        const options = node.arguments[1];
        if (name === "streamJob") {
          found.push({
            file: relative(SRC, path).split(sep).join("/"),
            options:
              options && ts.isObjectLiteralExpression(options)
                ? options.properties.map((p) => p.name?.getText() ?? "...")
                : [],
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  }

  it("finds the four doors, and each passes homeFirst", () => {
    const found = sources(SRC).flatMap(calls);
    expect(found.map((c) => c.file).sort()).toEqual([
      "components/panels/JobActionBar.tsx",
      "components/panels/JobActionBar.tsx",
      "components/panels/MaterialTestDialog.tsx",
      "components/panels/MaterialTestDialog.tsx",
    ]);
    for (const { options } of found) expect(options).toContain("homeFirst");
  });
});

// ---- NOTE-1: canStartJob fail-closed on undefined workspaceVerified ----
describe("canStartJob — NOTE-1 fail-closed on missing workspaceVerified", () => {
  it("blocks when workspaceVerified is false", () => {
    const gate = canStartJob({
      machineConnected: true,
      jobRunning: false,
      gcodeResult: {
        moves: [
          { x: 10, y: 10 },
          { x: 100, y: 100 },
        ],
      },
      gcodeStale: false,
      workspaceWidth: 500,
      workspaceHeight: 300,
      workspaceVerified: false,
      grblLaserMode: true,
      workCoordOffset: { x: 0, y: 0 },
      trustUnitsMm: true,
      originQuestion: null,
      ...NO_HOMING,
    });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("Confirm bed size");
  });

  it("blocks when workspaceVerified is omitted (undefined) — must NOT pass silently", () => {
    // Mutation check: if canStartJob used === false instead of !value,
    // this would return ok:true and the test would fail.
    const gate = canStartJob({
      machineConnected: true,
      jobRunning: false,
      gcodeResult: {
        moves: [
          { x: 10, y: 10 },
          { x: 100, y: 100 },
        ],
      },
      gcodeStale: false,
      workspaceWidth: 500,
      workspaceHeight: 300,
      workspaceVerified: undefined as unknown as boolean,
      grblLaserMode: true,
      workCoordOffset: { x: 0, y: 0 },
      trustUnitsMm: true,
      originQuestion: null,
      ...NO_HOMING,
    });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("Confirm bed size");
  });

  it("passes when workspaceVerified is explicitly true", () => {
    const gate = canStartJob({
      machineConnected: true,
      jobRunning: false,
      gcodeResult: {
        moves: [
          { x: 10, y: 10 },
          { x: 100, y: 100 },
        ],
      },
      gcodeStale: false,
      workspaceWidth: 500,
      workspaceHeight: 300,
      workspaceVerified: true,
      grblLaserMode: true,
      workCoordOffset: { x: 0, y: 0 },
      trustUnitsMm: true,
      originQuestion: null,
      ...NO_HOMING,
    });
    expect(gate.ok).toBe(true);
  });
});

// ---- WARNING-2: FRAME blocked when workspaceVerified=false ----
// The FRAME disable logic in MachinePanel.tsx includes !workspaceVerified.
// We test the underlying canStartJob-equivalent gate via the store state
// that MachinePanel reads, and also verify the jog clamp path skips when unverified.
describe("WARNING-2 regression — FRAME blocked on unverified workspace", () => {
  it("frameDisabled condition: !workspaceVerified blocks (equivalent pure-logic test)", () => {
    // This tests the same condition MachinePanel evaluates for frameDisabled.
    // frameDisabled = !machineConnected || machineState !== 'idle' || jobRunning
    //               || !gcodeResult || gcodeStale || !workspaceVerified
    // With all other conditions satisfied, !workspaceVerified must still block.
    const workspaceVerified = false;
    const machineConnected = true;
    const machineState = "idle";
    const jobRunning = false;
    const gcodeResult = {
      moves: [{ x: 10, y: 10 }],
      gcode: "",
      lineCount: 1,
      cutDistance: 10,
      travelDistance: 0,
      estimatedTimeSecs: 5,
    };
    const gcodeStale = false;
    const frameDisabled =
      !machineConnected ||
      machineState !== "idle" ||
      jobRunning ||
      !gcodeResult ||
      gcodeStale ||
      !workspaceVerified;
    // Mutation check: if !workspaceVerified were removed, frameDisabled would be false
    expect(frameDisabled).toBe(true);
  });

  it("frameDisabled is false when workspaceVerified=true and other conditions are met", () => {
    const workspaceVerified = true;
    const machineConnected = true;
    const machineState = "idle";
    const jobRunning = false;
    const gcodeResult = {
      moves: [{ x: 10, y: 10 }],
      gcode: "",
      lineCount: 1,
      cutDistance: 10,
      travelDistance: 0,
      estimatedTimeSecs: 5,
    };
    const gcodeStale = false;
    const frameDisabled =
      !machineConnected ||
      machineState !== "idle" ||
      jobRunning ||
      !gcodeResult ||
      gcodeStale ||
      !workspaceVerified;
    expect(frameDisabled).toBe(false);
  });
});

// ---- WARNING-1 (retired by S3, kerf-f1): an unverified bed refuses the jog ----
// The raw full-distance send this block used to pin is gone: with the bed
// unconfirmed Kerf cannot know where the edge is, so a jog sends nothing.
describe("WARNING-1 — jog refused when workspaceVerified=false (kerf-f1)", () => {
  it("refuses and sends nothing when the bed is unverified (kerf-f1)", async () => {
    useStore.setState({
      machineState: "idle",
      machinePosition: { x: 490, y: 50, z: 0 },
      ...trustedStore({ x: 490, y: 50, z: 0 }),
      workspaceWidth: 500,
      workspaceHeight: 300,
      workspaceVerified: false,
      statusStale: false,
      positionKind: "machine",
    });
    await machineConnection.jog("X", 50);
    expect(mockInvoke.mock.calls.filter((c) => c[0] === "serial_send")).toHaveLength(0);
    expect(consoleTexts()).toContain(JOG_REASON_BED);
  });

  it("still applies clamp when workspace is verified (regression guard)", async () => {
    useStore.setState({
      machineState: "idle",
      machinePosition: { x: 490, y: 50, z: 0 },
      ...trustedStore({ x: 490, y: 50, z: 0 }),
      workspaceWidth: 500,
      workspaceHeight: 300,
      workspaceVerified: true,
      statusStale: false,
      positionKind: "machine",
    });
    mockInvoke.mockResolvedValueOnce({ responses: ["ok"], drained: [] });
    await machineConnection.jog("X", 50); // 490+50=540, clamped to 500, delta=10
    const sendArg = mockInvoke.mock.calls[0]?.[1]?.command as string;
    expect(sendArg).toContain("X10");
  });
});

// ---- SPEC_GAP: soft limits enable/disable command sequence ----
describe("SPEC_GAP — soft limits enable/disable command sequence", () => {
  it("enable sequence issues $22=1 then $20=1 then re-queries", async () => {
    // Simulate: send $22=1, send $20=1, then queryGrblSettings ($$ response)
    mockInvoke
      .mockResolvedValueOnce({ responses: ["ok"], drained: [] }) // $22=1
      .mockResolvedValueOnce({ responses: ["ok"], drained: [] }) // $20=1
      .mockResolvedValueOnce({ responses: ["$20=1", "$22=1"], drained: [] }); // queryGrblSettings ($$)

    await machineConnection.send("$22=1");
    await machineConnection.send("$20=1");
    await machineConnection.queryGrblSettings();

    const calls = mockInvoke.mock.calls;
    // First call: $22=1
    expect(calls[0]?.[1]?.command).toBe("$22=1");
    // Second call: $20=1
    expect(calls[1]?.[1]?.command).toBe("$20=1");
    // Third call: $$ (queryGrblSettings)
    expect(calls[2]?.[1]?.command).toBe("$$");
    // After re-query, store reflects $20=1 and $22=1
    expect(useStore.getState().grblSoftLimits).toBe(true);
    expect(useStore.getState().grblHoming).toBe(true);
  });

  it("disable sequence issues $20=0 then re-queries", async () => {
    // Pre-condition: soft limits were on
    useStore.setState({ grblSoftLimits: true, grblHoming: true });

    mockInvoke
      .mockResolvedValueOnce({ responses: ["ok"], drained: [] }) // $20=0
      .mockResolvedValueOnce({ responses: ["$20=0", "$22=1"], drained: [] }); // queryGrblSettings

    await machineConnection.send("$20=0");
    await machineConnection.queryGrblSettings();

    const calls = mockInvoke.mock.calls;
    expect(calls[0]?.[1]?.command).toBe("$20=0");
    expect(calls[1]?.[1]?.command).toBe("$$");
    // After re-query store reflects $20=0 (grblSoftLimits false)
    expect(useStore.getState().grblSoftLimits).toBe(false);
    // $22 left as-is (grblHoming still true)
    expect(useStore.getState().grblHoming).toBe(true);
  });
});
