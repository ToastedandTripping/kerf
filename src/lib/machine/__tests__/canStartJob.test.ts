/**
 * F15 — pure START gate + moves-extents/Frame helpers.
 *
 * The Frame tests pin the COORDINATE FRAME contract: moves[] is already
 * machine-frame, so frame targets equal the raw extents with NO Y transform
 * (the old design→machine `workspaceHeight - y` flip is deleted, not ported).
 */
import { describe, it, expect } from "vitest";
import {
  canStartJob,
  movesExtents,
  frameTargets,
  burningExtents,
  runUpPastFrame,
  gcodeExtents,
  jobChanged,
  type JobGateState,
} from "../canStartJob";
import type { OriginMemory } from "../../../app/store/storeTypes";

const MOVES = [
  { x: 10, y: 20 },
  { x: 50, y: 80 },
  { x: 30, y: 40 },
];

function okState(): JobGateState {
  return {
    machineConnected: true,
    jobRunning: false,
    gcodeResult: { moves: [...MOVES] },
    gcodeStale: false,
    workspaceWidth: 500,
    workspaceHeight: 300,
    // NOTE-1: workspaceVerified is now required and fail-closed (undefined blocks)
    workspaceVerified: true,
    // $32=1 gate: fail-closed
    grblLaserMode: true,
    workCoordOffset: { x: 0, y: 0 },
    trustUnitsMm: true,
    originQuestion: null,
    // Homing read as off, where the gate judges as it always did.
    homingSetting: "off",
    trustHomed: false,
    motionPending: false,
    resetLock: false,
  };
}

describe("canStartJob", () => {
  it("passes when connected, idle, fresh G-code with in-bounds moves", () => {
    expect(canStartJob(okState())).toEqual({ ok: true });
  });

  it("blocks when disconnected", () => {
    const gate = canStartJob({ ...okState(), machineConnected: false });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe("Machine not connected");
  });

  it("blocks when a job is already running", () => {
    const gate = canStartJob({ ...okState(), jobRunning: true });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe("Job already running");
  });

  // P1-C: START/FRAME gate unification — START now requires idle too
  it("blocks when machineState is hold (gate unification)", () => {
    const gate = canStartJob({ ...okState(), machineState: "hold" });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("hold");
    expect(gate.reason).toContain("wait for Ready");
  });

  it("blocks when machineState is run (gate unification)", () => {
    const gate = canStartJob({ ...okState(), machineState: "run" });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("run");
  });

  it("blocks when machineState is door (gate unification)", () => {
    const gate = canStartJob({ ...okState(), machineState: "door" });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("door");
  });

  it("blocks without generated G-code", () => {
    const gate = canStartJob({ ...okState(), gcodeResult: null });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe("Generate G-code first");
  });

  it("blocks when G-code is stale, with the regenerate hint", () => {
    const gate = canStartJob({ ...okState(), gcodeStale: true });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe("Design changed -- regenerate G-code");
  });

  it("blocks on EMPTY moves (reachable: text-only / output-off designs)", () => {
    // min/max over [] is ±Infinity — without this gate the bounds check passes
    // vacuously and Frame would send G0 XInfinity (GRBL error:33).
    const gate = canStartJob({ ...okState(), gcodeResult: { moves: [] } });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("Nothing to cut");
  });

  it("blocks when moves extend outside the workspace", () => {
    const below = canStartJob({
      ...okState(),
      gcodeResult: {
        moves: [
          { x: -1, y: 10 },
          { x: 50, y: 80 },
        ],
      },
    });
    expect(below.ok).toBe(false);
    expect(below.reason).toContain("outside workspace bounds");

    const beyond = canStartJob({
      ...okState(),
      gcodeResult: {
        moves: [
          { x: 10, y: 10 },
          { x: 501, y: 80 },
        ],
      },
    });
    expect(beyond.ok).toBe(false);

    const tall = canStartJob({
      ...okState(),
      gcodeResult: {
        moves: [
          { x: 10, y: 10 },
          { x: 50, y: 301 },
        ],
      },
    });
    expect(tall.ok).toBe(false);
  });

  it("accepts moves exactly on the workspace boundary", () => {
    const gate = canStartJob({
      ...okState(),
      gcodeResult: {
        moves: [
          { x: 0, y: 0 },
          { x: 500, y: 300 },
        ],
      },
    });
    expect(gate.ok).toBe(true);
  });

  it("blocks when grblLaserMode is false ($32=1 gate)", () => {
    const gate = canStartJob({ ...okState(), grblLaserMode: false });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("Laser mode is off ($32=0)");
  });

  it("blocks when grblLaserMode is undefined (fail-closed)", () => {
    const gate = canStartJob({
      ...okState(),
      grblLaserMode: undefined as unknown as boolean,
    });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("Laser mode is off ($32=0)");
  });
});

describe("canStartJob with a work origin set (F5-1)", () => {
  const box = (minX: number, minY: number, maxX: number, maxY: number) => ({
    moves: [
      { x: minX, y: minY },
      { x: maxX, y: maxY },
    ],
  });
  const wide = { ...okState(), workspaceWidth: 400, gcodeResult: box(0, 0, 300, 100) };

  it("refuses a job the work origin carries off the bed, and names the way out", () => {
    expect(canStartJob(wide)).toEqual({ ok: true });
    const gate = canStartJob({ ...wide, workCoordOffset: { x: 200, y: 0 } });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe(
      "The work origin puts this job off the bed. Press Clear offset in the Machine panel."
    );
  });

  // The slot above START holds two lines, about 95 characters. Past that the way out is cut off.
  it.each<[string, Partial<JobGateState>, string]>([
    ["no power scale", { grblLaserMode: false, powerScaleUnread: true }, "Press Read $30 Again"],
    ["laser mode off", { grblLaserMode: false }, "Press Enable Laser Mode"],
    ["unknown origin", { workCoordOffset: { x: NaN, y: NaN } }, "press Clear offset"],
    [
      "origin in an unknown unit",
      { workCoordOffset: { x: 1, y: 0 }, trustUnitsMm: false },
      "Press Clear offset",
    ],
    ["origin off the bed", { workCoordOffset: { x: 200, y: 0 } }, "Press Clear offset"],
  ])("the reason and its way out fit above START: %s", (_name, patch, wayOut) => {
    const { reason } = canStartJob({ ...wide, ...patch });
    expect(reason).toContain(`${wayOut} in the Machine panel.`);
    expect(reason!.length).toBeLessThanOrEqual(95);
  });

  it("allows a job that still fits from the work origin, up to the very edge", () => {
    expect(canStartJob({ ...wide, workCoordOffset: { x: 100, y: 200 } })).toEqual({ ok: true });
    expect(canStartJob({ ...wide, workCoordOffset: { x: 100, y: 201 } }).ok).toBe(false);
  });

  it("refuses while the offset is unknown on either axis", () => {
    for (const workCoordOffset of [
      { x: NaN, y: NaN },
      { x: NaN, y: 0 },
      { x: 0, y: NaN },
    ]) {
      const gate = canStartJob({ ...wide, workCoordOffset });
      expect(gate.ok).toBe(false);
      expect(gate.reason).toContain("The work origin isn't known yet");
    }
  });

  it("adds a negative Y offset on an origin-top machine", () => {
    const top = { ...okState(), originTop: true, gcodeResult: box(10, -200, 100, -10) };
    expect(canStartJob({ ...top, workCoordOffset: { x: 0, y: -100 } })).toEqual({ ok: true });
    expect(canStartJob({ ...top, workCoordOffset: { x: 0, y: -150 } }).ok).toBe(false);
  });

  it("still refuses a job drawn off the bed that the origin would bring back on", () => {
    const gate = canStartJob({
      ...wide,
      gcodeResult: box(-50, 0, 100, 100),
      workCoordOffset: { x: 60, y: 0 },
    });
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe("Design is outside workspace bounds. Move or resize it to fit.");
  });

  it("refuses an origin that is itself off the bed: the program starts and ends there", () => {
    const gate = canStartJob({
      ...wide,
      gcodeResult: box(60, 10, 100, 100),
      workCoordOffset: { x: -50, y: 0 },
    });
    expect(gate.ok).toBe(false);
  });

  it("refuses an origin past home on an origin-top machine, though the artwork lands on the bed", () => {
    const top = { ...okState(), originTop: true, gcodeResult: box(10, -200, 100, -10) };
    expect(canStartJob({ ...top, workCoordOffset: { x: 0, y: 5 } }).ok).toBe(false);
  });

  it("refuses an offset whose unit is not known to be mm: 200 mm reads 7.874 when $13=1", () => {
    // As mm this would fit, so only the unit can refuse it.
    const inches = { ...wide, workCoordOffset: { x: 7.874, y: 0 } };
    expect(canStartJob(inches)).toEqual({ ok: true });
    for (const workCoordOffset of [
      { x: 7.874, y: 0 },
      { x: 0, y: 7.874 },
    ]) {
      const gate = canStartJob({ ...wide, workCoordOffset, trustUnitsMm: false });
      expect(gate.ok).toBe(false);
      expect(gate.reason).toContain("Kerf can't read the work origin");
    }
    const undef = undefined as unknown as boolean;
    expect(canStartJob({ ...inches, trustUnitsMm: undef }).ok).toBe(false);
  });

  it("a zero offset passes whatever the unit", () => {
    expect(canStartJob({ ...wide, trustUnitsMm: false })).toEqual({ ok: true });
  });

  it("judges a locally generated grid the same way, in the grid's words", () => {
    const ext = { minX: 0, minY: 0, maxX: 300, maxY: 60 };
    expect(canStartJob(wide, ext)).toEqual({ ok: true });
    const gate = canStartJob({ ...wide, workCoordOffset: { x: 200, y: 0 } }, ext);
    expect(gate.ok).toBe(false);
    expect(gate.reason).toContain("puts this grid off the bed");
  });
});

describe("canStartJob with a work origin in doubt", () => {
  const EXT = { minX: 10, minY: 10, maxX: 100, maxY: 60 };
  const memory = (patch: Partial<OriginMemory>) =>
    ({ x: 5, y: 5, setUnhomed: true, line: "set", waiting: false, ...patch }) as OriginMemory;

  const GONE =
    "Your work origin may be gone. In the Machine panel, set it again or use the bed corner.";
  const EARLY =
    "Your work origin was set before homing. In the Machine panel, press Home, then set it again.";
  const STORED =
    "An origin stored in the machine was set before homing. Press Home, then Set It Again.";

  const DOUBTS: Array<[string, Partial<JobGateState>, string]> = [
    ["gone", { originQuestion: "cleared", originMemory: memory({}) }, GONE],
    ["gone, nothing remembered", { originQuestion: "cleared" }, GONE],
    ["set before homing", { originQuestion: "beforeHome", originMemory: memory({}) }, EARLY],
    [
      "cleared, and not reported since",
      { originQuestion: "beforeHome", originMemory: memory({ line: "clear", x: null, y: null }) },
      EARLY,
    ],
    [
      "stored, and left after a clear",
      { originQuestion: "beforeHome", originMemory: memory({ line: "clear" }) },
      STORED,
    ],
  ];

  // The offset's own reasons would hide what happened, and a known zero would start the job.
  it.each(DOUBTS)("Q1: refuses with its own reason, whatever the offset: %s", (_n, patch, why) => {
    for (const workCoordOffset of [
      { x: 0, y: 0 },
      { x: NaN, y: NaN },
      { x: 5, y: 5 },
      { x: 9000, y: 0 },
    ]) {
      for (const trustUnitsMm of [true, false]) {
        const state = { ...okState(), ...patch, workCoordOffset, trustUnitsMm };
        expect(canStartJob(state)).toEqual({ ok: false, reason: why });
        expect(canStartJob(state, EXT)).toEqual({ ok: false, reason: why });
      }
    }
  });

  it.each(DOUBTS)("the reason fits above START: %s", (_n, patch) => {
    const { reason } = canStartJob({ ...okState(), ...patch });
    expect(reason!.length).toBeGreaterThan(0);
    expect(reason!.length).toBeLessThanOrEqual(95);
  });

  it("every check before the offset still speaks first", () => {
    const earlier: Array<Partial<JobGateState>> = [
      { machineConnected: false },
      { statusStale: true },
      { grblLaserMode: false },
      { machineState: "alarm" },
      { machineState: "run" },
      { jobRunning: true },
      { gcodeResult: null },
      { gcodeStale: true },
      { workspaceVerified: false },
      { workspaceWidth: 40 },
    ];
    for (const patch of earlier) {
      const state = { ...okState(), ...patch };
      expect(canStartJob({ ...state, originQuestion: "cleared" })).toEqual(canStartJob(state));
    }
  });

  it("a remembered origin with no question changes nothing", () => {
    const state = { ...okState(), originMemory: memory({ line: "clear" }) };
    expect(canStartJob(state)).toEqual({ ok: true });
  });

  it("a missing answer is a question (fail-closed)", () => {
    const originQuestion = undefined as unknown as null;
    expect(canStartJob({ ...okState(), originQuestion }).ok).toBe(false);
  });
});

describe("canStartJob and homing (B1b)", () => {
  const EXT = { minX: 10, minY: 10, maxX: 100, maxY: 60 };
  const LOCKED = "The machine is locked. Check it, then press Home in the Machine panel.";
  const UNREAD =
    "Kerf hasn't read if this machine homes. Press Home in the Machine panel, or reconnect.";
  const MOVING = "The machine is still moving. Wait for it to stop.";
  const unhomed = (patch: Partial<JobGateState> = {}): JobGateState => ({
    ...okState(),
    machineState: "idle",
    homingSetting: "on",
    ...patch,
  });
  /** Both kinds of door: the design's own G-code, and a program made on the spot. */
  const both = (state: JobGateState) => [canStartJob(state), canStartJob(state, EXT)];

  it("not homed, on a machine that homes: goes on, and says it homes first", () => {
    for (const gate of both(unhomed())) expect(gate).toEqual({ ok: true, homesFirst: true });
  });

  it.each(["on", "off", "unread"] as const)("homed, homing %s: as today", (homingSetting) => {
    const homed = unhomed({ homingSetting, trustHomed: true, motionPending: true });
    for (const gate of both(homed)) expect(gate).toEqual({ ok: true });
  });

  it("D7: homing read as off: as today, a motion pending or not", () => {
    for (const motionPending of [true, false]) {
      const off = unhomed({ homingSetting: "off", motionPending });
      for (const gate of both(off)) expect(gate).toEqual({ ok: true });
    }
  });

  it("D14: not homed, and homing unread or missing: refuses", () => {
    for (const homingSetting of ["unread", undefined as unknown as "unread"] as const) {
      for (const gate of both(unhomed({ homingSetting }))) {
        expect(gate).toEqual({ ok: false, reason: UNREAD });
      }
    }
  });

  it.each(["on", "unread"] as const)(
    "D12: Home still going, homing %s: still moving",
    (homingSetting) => {
      for (const gate of both(unhomed({ homingSetting, motionPending: true }))) {
        expect(gate).toEqual({ ok: false, reason: MOVING });
      }
    }
  );

  it("D4: out of the lock only with resetLock, not homed, and homing on", () => {
    for (const homingSetting of ["on", "off", "unread"] as const) {
      for (const trustHomed of [true, false]) {
        for (const resetLock of [true, false, undefined as unknown as boolean]) {
          const state = unhomed({
            machineState: "alarm",
            homingSetting,
            trustHomed,
            resetLock,
          });
          const admitted = homingSetting === "on" && !trustHomed && resetLock === true;
          const reason =
            homingSetting === "off"
              ? "The machine is locked. Check it, then press Unlock in the Machine panel."
              : LOCKED;
          for (const gate of both(state)) {
            expect(gate).toEqual(admitted ? { ok: true, homesFirst: true } : { ok: false, reason });
          }
        }
      }
    }
  });

  it("resetLock opens nothing but the lock", () => {
    for (const machineState of ["run", "hold", "door"]) {
      expect(canStartJob(unhomed({ machineState, resetLock: true })).ok).toBe(false);
    }
  });

  it("D6: a doubt about the origin is asked before anything homes, in the lock too", () => {
    for (const machineState of ["idle", "alarm"]) {
      const state = unhomed({ machineState, resetLock: true, originQuestion: "beforeHome" });
      for (const gate of both(state)) {
        expect(gate.homesFirst).toBeUndefined();
        expect(gate.reason).toContain("Your work origin was set before homing.");
      }
    }
  });

  it("the origin's reason follows the state: once homed it no longer says press Home", () => {
    const set = { x: 5, y: 5, setUnhomed: true, line: "set", waiting: false } as OriginMemory;
    const doubt = (trustHomed: boolean, originMemory: OriginMemory) =>
      canStartJob(unhomed({ trustHomed, originQuestion: "beforeHome", originMemory })).reason;
    expect(doubt(false, set)).toContain("press Home, then set it again.");
    expect(doubt(true, set)).toBe(
      "Your work origin was set before homing. In the Machine panel, set it again."
    );
    const stored: OriginMemory = { ...set, line: "clear" };
    expect(doubt(false, stored)).toContain("Press Home, then Set It Again.");
    expect(doubt(true, stored)).toBe(
      "An origin stored in the machine was set before homing. Press Set It Again."
    );
  });

  it("every earlier refusal still speaks first", () => {
    const earlier: Array<Partial<JobGateState>> = [
      { machineConnected: false },
      { statusStale: true },
      { grblLaserMode: false },
      { jobRunning: true },
      { gcodeResult: null },
      { gcodeStale: true },
      { workspaceVerified: false },
      { workCoordOffset: { x: NaN, y: NaN } },
    ];
    for (const patch of earlier) {
      const as = (more: Partial<JobGateState>) => canStartJob(unhomed({ ...patch, ...more }));
      const today = as({ homingSetting: "off" });
      expect(today.ok).toBe(false);
      expect(as({})).toEqual(today);
      expect(as({ homingSetting: "unread" })).toEqual(today);
      expect(as({ motionPending: true })).toEqual(today);
    }
  });

  it("every reason is under 100 characters, and none speaks of the beam", () => {
    const reasons = [
      LOCKED,
      UNREAD,
      MOVING,
      ...["START", "FRAME", "Send", "Frame"].map((b) => jobChanged(b).reason!),
    ];
    for (const reason of reasons) {
      expect(reason.length).toBeLessThan(100);
      expect(reason).not.toMatch(/beam|laser/i);
    }
    expect(jobChanged("Send")).toEqual({
      ok: false,
      reason: "The job changed before it could start, so nothing was sent. Press Send again.",
      changed: true,
    });
  });
});

describe("movesExtents", () => {
  it("computes min/max over all moves", () => {
    expect(movesExtents(MOVES)).toEqual({ minX: 10, minY: 20, maxX: 50, maxY: 80 });
  });

  it("returns null for empty moves (never ±Infinity)", () => {
    expect(movesExtents([])).toBeNull();
  });
});

describe("frameTargets (machine-frame, no Y transform)", () => {
  it("traces the extents rectangle with RAW machine coordinates", () => {
    // With the old design→machine flip and a 300mm workspace these Ys would be
    // 280/220 — the contract is the raw 20/80.
    expect(frameTargets(MOVES)).toEqual([
      { x: 10, y: 20 },
      { x: 50, y: 20 },
      { x: 50, y: 80 },
      { x: 10, y: 80 },
      { x: 10, y: 20 },
    ]);
  });

  it("returns null for empty moves (Frame must no-op, not G0 XInfinity)", () => {
    expect(frameTargets([])).toBeNull();
  });
});

describe("FRAME traces the burn, not the run-up (F5-3)", () => {
  // Two filled rows from X100 to X150, each with 12 mm of laser-off run-up at both ends.
  const FILL = [
    { x: 88, y: 20, power: 0 },
    { x: 100, y: 20, power: 0 },
    { x: 150, y: 20, power: 500 },
    { x: 162, y: 20, power: 0 },
    { x: 162, y: 30, power: 0 },
    { x: 150, y: 30, power: 0 },
    { x: 100, y: 30, power: 500 },
    { x: 88, y: 30, power: 0 },
  ];

  it("leaves the run-up out of the rectangle", () => {
    expect(frameTargets(FILL)).toEqual([
      { x: 100, y: 20 },
      { x: 150, y: 20 },
      { x: 150, y: 30 },
      { x: 100, y: 30 },
      { x: 100, y: 20 },
    ]);
  });

  it("takes both ends of a burning move: the start is where the move before it ended", () => {
    // One row, so X100 appears only as the end of the laser-off approach.
    expect(burningExtents(FILL.slice(0, 4))).toEqual({ minX: 100, minY: 20, maxX: 150, maxY: 20 });
  });

  it("says how far past the rectangle the head goes, on the side where it goes furthest", () => {
    expect(runUpPastFrame(FILL)).toBe(12);
    expect(runUpPastFrame([...FILL, { x: 88, y: 44.24, power: 0 }])).toBe(14.2);
  });

  it("a cut-only job is traced as before, with no run-up", () => {
    const cut = [
      { x: 10, y: 20, power: 0 },
      { x: 50, y: 20, power: 800 },
      { x: 50, y: 80, power: 800 },
      { x: 10, y: 20, power: 800 },
    ];
    expect(frameTargets(cut)).toEqual(frameTargets(cut.map(({ x, y }) => ({ x, y }))));
    expect(runUpPastFrame(cut)).toBe(0);
  });

  it("falls back to every move when none carries power", () => {
    const off = FILL.map((m) => ({ ...m, power: 0 }));
    expect(frameTargets(off)![0]).toEqual({ x: 88, y: 20 });
    expect(frameTargets(off)![2]).toEqual({ x: 162, y: 30 });
    expect(runUpPastFrame(off)).toBe(0);
  });

  it("the gate still judges the run-up", () => {
    const state = { ...okState(), gcodeResult: { moves: FILL } };
    expect(canStartJob({ ...state, workspaceWidth: 162 }).ok).toBe(true);
    expect(canStartJob({ ...state, workspaceWidth: 160 }).ok).toBe(false);
  });
});

// P1-C: gcodeExtents — A5 material-test bounds helper
describe("gcodeExtents (G-code text to bounding box)", () => {
  it("extracts min/max from G0/G1 lines", () => {
    const gcode = [
      "; comment",
      "G21",
      "G90",
      "G0 X10 Y10",
      "G1 X50 Y20 F500 S100",
      "G1 X30 Y80 F500 S100",
      "M5",
    ].join("\n");
    expect(gcodeExtents(gcode)).toEqual({ minX: 10, minY: 10, maxX: 50, maxY: 80 });
  });

  it("handles X0 Y0 as valid coordinates (not skipped)", () => {
    const gcode = "G0 X0 Y0\nG1 X100 Y50 F500";
    expect(gcodeExtents(gcode)).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 50 });
  });

  it("returns null for G-code with no coordinates (comment-only)", () => {
    expect(gcodeExtents("; comment only\n; another comment")).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(gcodeExtents("")).toBeNull();
  });

  it("ignores comment lines starting with semicolon", () => {
    // The comment starts with ';' which the early-bail catches.
    // The regex would also reject it (doesn't start with G/X/Y/etc.).
    // This is defense-in-depth; the test documents the intent.
    const gcode = "; G0 X999 Y999\nG0 X10 Y10";
    const ext = gcodeExtents(gcode)!;
    expect(ext.maxX).toBe(10);
    expect(ext.maxY).toBe(10);
  });

  it("ignores non-motion G-code commands", () => {
    // M-codes, G21, G90 etc. should not contribute to extents
    const gcode = "G21\nG90\nM5\nG0 X10 Y10\nM2";
    const ext = gcodeExtents(gcode)!;
    expect(ext.minX).toBe(10);
    expect(ext.minY).toBe(10);
    expect(ext.maxX).toBe(10);
    expect(ext.maxY).toBe(10);
  });

  it("handles negative coordinates", () => {
    const gcode = "G0 X-5 Y-10\nG1 X20 Y30 F500";
    expect(gcodeExtents(gcode)).toEqual({ minX: -5, minY: -10, maxX: 20, maxY: 30 });
  });
});

describe("canStartJob with a locally generated program (S1: material-test doors)", () => {
  const EXT = { minX: 10, minY: 10, maxX: 100, maxY: 60 };

  it("skips the design G-code checks when ext is supplied", () => {
    const s = { ...okState(), gcodeResult: null, gcodeStale: true };
    expect(canStartJob(s, EXT)).toEqual({ ok: true });
    // Without ext, the same state refuses on the design G-code.
    expect(canStartJob(s).ok).toBe(false);
  });

  it("refuses ext === null with the nothing-to-send reason", () => {
    expect(canStartJob(okState(), null)).toEqual({
      ok: false,
      reason: "Nothing to send -- the generated program has no moves",
    });
  });

  it("bounds use ext with originTop", () => {
    expect(canStartJob({ ...okState(), originTop: true }, EXT).ok).toBe(false);
    expect(
      canStartJob({ ...okState(), originTop: true }, { minX: 10, minY: -60, maxX: 100, maxY: -10 })
        .ok
    ).toBe(true);
  });

  it("every shared check still applies with ext", () => {
    const refusals: Array<Partial<JobGateState>> = [
      { machineConnected: false },
      { statusStale: true },
      { grblLaserMode: false },
      { machineState: "alarm" },
      { machineState: "run" },
      { jobRunning: true },
      { workspaceVerified: false },
    ];
    for (const r of refusals) expect(canStartJob({ ...okState(), ...r }, EXT).ok).toBe(false);
  });
});
