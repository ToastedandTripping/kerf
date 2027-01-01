/**
 * canStartJob.ts — pure job-gating predicate + moves-extents helpers (F15).
 *
 * Pre-flight bounds (every move) and FRAME (the burning moves) both work from
 * `gcodeResult.moves` — the ACTUAL coordinates the machine will receive
 * (rotation, overscan, lead-in/out, kerf already applied by the generators) —
 * not from rotation-blind object AABBs.
 *
 * Coordinate frame: `moves[]` is ALREADY machine-frame (Y-flip applied at
 * generation). Extents computed here need NO design→machine transform; the old
 * Frame code's `workspaceHeight - y` flip must never be reapplied on top.
 *
 * Empty moves: a non-null gcodeResult with `moves.length === 0` is reachable
 * (text-only design, all layers output-off). min/max over an empty set is
 * ±Infinity and `G0 XInfinity` earns GRBL error:33 — so empty moves are an
 * explicit gate here and an explicit no-op in frameTargets.
 */

import type { OriginMemory, OriginQuestion } from "../../app/store/storeTypes";
import { MACHINE_STATE_LABELS } from "./machineStateDisplay";

// B2b: isStatusEligible is consumed by the poll loop which writes
// statusStale to the store. canStartJob reads it as a JobGateState field,
// keeping canStartJob a pure function.

interface MovesPoint {
  x: number;
  y: number;
}

/** A move the head makes to a point. `power` is the S value it is made at, 0 for the laser off. */
interface PoweredMove extends MovesPoint {
  power?: number;
}

interface MovesExtents {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Bounding extents of the machine-frame move list; null when there are no moves. */
export function movesExtents(moves: ReadonlyArray<MovesPoint>): MovesExtents | null {
  if (moves.length === 0) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const m of moves) {
    if (m.x < minX) minX = m.x;
    if (m.y < minY) minY = m.y;
    if (m.x > maxX) maxX = m.x;
    if (m.y > maxY) maxY = m.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Bounding extents of the moves that carry power, taking both ends of each: a move starts
 * where the one before it ended. Null when no move carries power.
 */
export function burningExtents(moves: ReadonlyArray<PoweredMove>): MovesExtents | null {
  const ends: MovesPoint[] = [];
  moves.forEach((m, i) => {
    if (!((m.power ?? 0) > 0)) return;
    if (i > 0) ends.push(moves[i - 1]);
    ends.push(m);
  });
  return movesExtents(ends);
}

/** What FRAME traces: the burn, or every move when none carries power. */
function framedExtents(moves: ReadonlyArray<PoweredMove>): MovesExtents | null {
  return burningExtents(moves) ?? movesExtents(moves);
}

/**
 * How far, in mm, the job's laser-off moves reach past the rectangle FRAME traces, on the side
 * where they reach furthest. To 0.1 mm; 0 when they stay inside it.
 */
export function runUpPastFrame(moves: ReadonlyArray<PoweredMove>): number {
  const all = movesExtents(moves);
  const framed = framedExtents(moves);
  if (!all || !framed) return 0;
  const past = Math.max(
    framed.minX - all.minX,
    framed.minY - all.minY,
    all.maxX - framed.maxX,
    all.maxY - framed.maxY
  );
  return Math.round(past * 10) / 10;
}

/**
 * The five G0 targets tracing the rectangle the job burns, in machine frame
 * (NO Y transform). The laser-off run-up of a filled row is left out, so the
 * rectangle shows where the burn lands. The gate still judges every move.
 * Returns null when there is nothing to cut.
 */
export function frameTargets(moves: ReadonlyArray<PoweredMove>): MovesPoint[] | null {
  const e = framedExtents(moves);
  if (!e) return null;
  return [
    { x: e.minX, y: e.minY },
    { x: e.maxX, y: e.minY },
    { x: e.maxX, y: e.maxY },
    { x: e.minX, y: e.maxY },
    { x: e.minX, y: e.minY },
  ];
}

/**
 * Pure bounds predicate — shared by canStartJob and the FRAME gate.
 * Returns true when the extents rectangle fits within the declared bed.
 * Extracted so FRAME gets the same check that START uses (one source of truth).
 */
export function isWithinBounds(
  ext: MovesExtents,
  workspaceWidth: number,
  workspaceHeight: number,
  originTop?: boolean
): boolean {
  if (originTop) {
    return (
      ext.minX >= 0 && ext.maxX <= workspaceWidth && ext.maxY <= 0 && ext.minY >= -workspaceHeight
    );
  }
  return (
    ext.minX >= 0 && ext.minY >= 0 && ext.maxX <= workspaceWidth && ext.maxY <= workspaceHeight
  );
}

/**
 * Parse G-code text and extract the bounding extents of all G0/G1 move
 * coordinates. Used by MaterialTestDialog to bounds-check generated G-code
 * before sending. Returns null when no coordinates are found.
 */
export function gcodeExtents(gcode: string): MovesExtents | null {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  let found = false;
  for (const line of gcode.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(";")) continue;
    // Only parse G0/G1 lines (the ones that actually move the head)
    if (!/^(?:G[01]\b|[XYZMFS])/i.test(trimmed)) continue;
    const xMatch = trimmed.match(/X([-\d.]+)/i);
    const yMatch = trimmed.match(/Y([-\d.]+)/i);
    if (xMatch) {
      const x = parseFloat(xMatch[1]);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      found = true;
    }
    if (yMatch) {
      const y = parseFloat(yMatch[1]);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      found = true;
    }
  }
  return found ? { minX, minY, maxX, maxY } : null;
}

/** Said wherever laser mode is on but `$30` is missing or 0. Both ways out read
 *  `$30` again: Machine Settings when it opens, and the Machine panel's button. */
export const POWER_SCALE_TEXT =
  "The machine sent no usable power scale ($30). Press Read $30 Again in the Machine panel.";

/** The machine is in its alarm lock, and START may not home out of it. */
export const LOCKED_TEXT = "The machine is locked. Check it, then press Home in the Machine panel.";
/** The same where homing was read as off, so Home is off too. */
const LOCKED_NO_HOMING_TEXT =
  "The machine is locked. Check it, then press Unlock in the Machine panel.";
/** Not homed, and whether this machine homes has not been read. The Machine panel says it too. */
export const HOMING_UNREAD_TEXT =
  "Kerf hasn't read if this machine homes. Press Home in the Machine panel, or reconnect.";
const STILL_MOVING_TEXT = "The machine is still moving. Wait for it to stop.";

/** A door's gate threw or gave no reason. */
const GATE_FAULT_TEXT = "Kerf couldn't check the job, so nothing was started.";

/** How a job ended before its first line, as far as its gate had a part in it. */
interface GateEnding {
  outcome: string;
  reason?: string;
  changed?: boolean;
}

/** The gate's own reason for a job that ended before its first line (`homeBeforeJob`), or null
 *  when the homing itself was what failed. */
export function gateReason(last: GateEnding): string | null {
  if (last.outcome === "locked") return LOCKED_TEXT;
  if (last.outcome === "unread") return HOMING_UNREAD_TEXT;
  return last.outcome === "gate" ? (last.reason ?? GATE_FAULT_TEXT) : null;
}

/** The same, only where it speaks of the machine or the design as they are, and so is true only
 *  while the gate still gives it. Null where it tells what happened to that job. */
export function standingReason(last: GateEnding): string | null {
  const happened = last.outcome === "gate" && (last.changed === true || last.reason === undefined);
  return happened ? null : gateReason(last);
}

/** A door's second look found another program than the one judged at the press, or other numbers
 *  than it was built with. `button` is the one that was pressed. */
export function jobChanged(button: string): JobGate {
  return {
    ok: false,
    reason: `The job changed before it could start, so nothing was sent. Press ${button} again.`,
    changed: true,
  };
}

/**
 * What is in doubt about the work origin, and what to do about it. Together they are the reason
 * above START; the Machine panel's box opens with `what`. `homed`: the Home part is done.
 */
export function originDoubt(
  question: OriginQuestion,
  memory: OriginMemory | null,
  homed = false
): { what: string; next: string } {
  if (question !== "beforeHome") {
    // A reset, a Home, an alarm or a settings write can be behind it, so no cause is named.
    return {
      what: "Your work origin may be gone.",
      next: "In the Machine panel, set it again or use the bed corner.",
    };
  }
  // Numbers the machine still reports after a clear are an origin stored in the controller.
  if (memory?.line === "clear" && memory.x !== null) {
    return {
      what: "An origin stored in the machine was set before homing.",
      next: homed ? "Press Set It Again." : "Press Home, then Set It Again.",
    };
  }
  return {
    what: "Your work origin was set before homing.",
    next: homed
      ? "In the Machine panel, set it again."
      : "In the Machine panel, press Home, then set it again.",
  };
}

/**
 * Where a program really puts the head, in machine coordinates, with a work origin set: every
 * point moved by the offset. The work origin itself counts too, because every program starts
 * and ends with G0 X0 Y0.
 */
function withWorkOffset(ext: MovesExtents, offset: MovesPoint): MovesExtents {
  return {
    minX: Math.min(ext.minX, 0) + offset.x,
    minY: Math.min(ext.minY, 0) + offset.y,
    maxX: Math.max(ext.maxX, 0) + offset.x,
    maxY: Math.max(ext.maxY, 0) + offset.y,
  };
}

export interface JobGateState {
  machineConnected: boolean;
  machineState?: string;
  jobRunning: boolean;
  gcodeResult: { moves: MovesPoint[] } | null;
  gcodeStale: boolean;
  workspaceWidth: number;
  workspaceHeight: number;
  originTop?: boolean;
  /** NOTE-1: fail-closed — undefined/missing is treated as unverified (not as verified). */
  workspaceVerified: boolean;
  /** $32 laser mode — fail-closed: undefined/false blocks START and FRAME.
   *  Without $32=1 the firmware does NOT auto-stop the spindle at hold-complete,
   *  so a pause leaves a 40W beam stationary on the workpiece. */
  grblLaserMode: boolean;
  /** Laser mode is held back by `$30`, not `$32`. Picks the words only: the
   *  refusal itself is `grblLaserMode`. */
  powerScaleUnread?: boolean;
  /** B2b: true when last valid status is older than 3s (set by poll loop). */
  statusStale?: boolean;
  /** The work origin from machine zero, as the controller last reported it. NaN means not known
   *  yet, and that refuses. Required, so the type check finds a caller that leaves it out. */
  workCoordOffset: { x: number; y: number };
  /** True once the controller's $13=0 (reports in mm) has been read. Until then an offset other
   *  than zero is a number in an unknown unit, and that refuses. Required, as above. */
  trustUnitsMm: boolean;
  /** Open while a set work origin may be gone or was measured before homing, and that refuses.
   *  Only null passes. Required, as above. */
  originQuestion: OriginQuestion;
  /** What Kerf remembers of that origin. Picks the words only. */
  originMemory?: OriginMemory | null;
  /** Whether this machine homes, as native read it on this connection. Only "off" lets an
   *  unhomed machine start as it is. Required, as above. */
  homingSetting: "on" | "off" | "unread";
  /** Native: homed since the last reset. Required, as above. */
  trustHomed: boolean;
  /** Native: a motion send is in flight. Required, as above. */
  motionPending: boolean;
  /** The lock the machine is in came from Kerf's own reset, with no other alarm since the last
   *  home. Required, as above. */
  resetLock: boolean;
}

export interface JobGate {
  ok: boolean;
  reason?: string;
  /** Set when the job would home the machine before its first line. Never set on a refusal. */
  homesFirst?: boolean;
  /** Set by `jobChanged` alone: the reason tells what happened, not how things are now. */
  changed?: boolean;
}

/** Pure START gate. Every blocking condition carries a user-facing reason.
 *
 *  Gate unification (P1-C): both START and FRAME require idle. The old START
 *  gate only checked for alarm, silently permitting hold/run/door — which let
 *  a user queue a new job while a pause was in progress.
 *
 *  S1: one admission for all four powered doors. START and main FRAME omit
 *  `ext` (they trace the design's gcodeResult). The material-test grid and
 *  material FRAME pass `ext` from their locally generated program: the
 *  gcodeResult/gcodeStale checks are skipped and bounds use `ext`.
 *
 *  A machine that homes and has not been homed is admitted with `homesFirst`: the job homes it
 *  (`homeBeforeJob`). Only then is an alarm lock admitted, and only Kerf's own reset's. */
export function canStartJob(state: JobGateState, ext?: MovesExtents | null): JobGate {
  if (!state.machineConnected) return { ok: false, reason: "Machine not connected" };
  // B2b: 3s eligibility rule — status freshness check. statusStale is written
  // by the poll loop using isStatusEligible(). Fail-closed: undefined = stale.
  if (state.statusStale) {
    return {
      ok: false,
      reason: "Machine status stale — waiting for a fresh status report",
    };
  }
  // $32=1 gate (DECISIONS.md: "$32=1 is hard-gated at job_start"). Without laser
  // mode the firmware does NOT auto-stop the spindle at hold-complete — a pause
  // would leave a 40W beam stationary on the workpiece. Fail-closed: any falsy
  // value (false, undefined) blocks.
  if (!state.grblLaserMode) {
    return {
      ok: false,
      reason: state.powerScaleUnread
        ? POWER_SCALE_TEXT
        : "Laser mode is off ($32=0). Press Enable Laser Mode in the Machine panel.",
    };
  }
  const homesFirst = state.trustHomed !== true && state.homingSetting === "on";
  const locked = state.machineState === "alarm";
  // A hard limit, a failed home, an unknown state, a restart Kerf did not cause and a failed stop
  // all read "alarm" without `resetLock`.
  if (locked && !(homesFirst && state.resetLock === true)) {
    return {
      ok: false,
      reason: state.homingSetting === "off" ? LOCKED_NO_HOMING_TEXT : LOCKED_TEXT,
    };
  }
  // Gate unification: require idle — hold/run/door all block.
  if (state.machineState && state.machineState !== "idle" && !locked) {
    return {
      ok: false,
      reason: `Machine is ${
        state.machineState === "hold"
          ? "on hold"
          : (MACHINE_STATE_LABELS[state.machineState] ?? state.machineState).toLowerCase()
      } — wait for Ready`,
    };
  }
  if (state.jobRunning) return { ok: false, reason: "Job already running" };
  const localProgram = ext !== undefined;
  if (!localProgram) {
    if (!state.gcodeResult) return { ok: false, reason: "Generate G-code first" };
    if (state.gcodeStale) return { ok: false, reason: "Design changed -- regenerate G-code" };
  }
  // NOTE-1: fail-closed — any falsy value (false, undefined) blocks; only explicit true passes
  if (!state.workspaceVerified) {
    return { ok: false, reason: "Confirm bed size first — Machine panel, Set bed size" };
  }
  let bounds: MovesExtents;
  if (localProgram) {
    if (!ext) return { ok: false, reason: "Nothing to send -- the generated program has no moves" };
    bounds = ext;
  } else {
    const designExt = movesExtents(state.gcodeResult!.moves);
    if (!designExt)
      return { ok: false, reason: "Nothing to cut -- no moves in the generated G-code" };
    bounds = designExt;
  }
  if (!isWithinBounds(bounds, state.workspaceWidth, state.workspaceHeight, state.originTop)) {
    return {
      ok: false,
      reason: localProgram
        ? "Grid extends outside the bed. Reduce steps or cell size."
        : "Design is outside workspace bounds. Move or resize it to fit.",
    };
  }
  // Before the offset checks: a reset leaves the offset unknown, and then zero, which passes.
  if (state.originQuestion !== null) {
    const { what, next } = originDoubt(
      state.originQuestion,
      state.originMemory ?? null,
      state.trustHomed === true
    );
    return { ok: false, reason: `${what} ${next}` };
  }
  // The bed check above stays as it was, so a job drawn off the bed is refused even when the
  // work origin would bring it back on. This one can only refuse more.
  const offset = state.workCoordOffset;
  if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y)) {
    return {
      ok: false,
      reason: "The work origin isn't known yet. Wait, or press Clear offset in the Machine panel.",
    };
  }
  // The controller reports the offset in inches when $13=1. Zero is zero in either unit.
  if ((offset.x !== 0 || offset.y !== 0) && state.trustUnitsMm !== true) {
    return {
      ok: false,
      reason: "Kerf can't read the work origin. Press Clear offset in the Machine panel.",
    };
  }
  if (
    !isWithinBounds(
      withWorkOffset(bounds, offset),
      state.workspaceWidth,
      state.workspaceHeight,
      state.originTop
    )
  ) {
    const what = localProgram ? "grid" : "job";
    return {
      ok: false,
      reason: `The work origin puts this ${what} off the bed. Press Clear offset in the Machine panel.`,
    };
  }
  // Last, so that a doubt about the origin is always asked before anything moves.
  if (state.trustHomed !== true && state.homingSetting !== "off") {
    // Home was just pressed.
    if (state.motionPending !== false) return { ok: false, reason: STILL_MOVING_TEXT };
    if (!homesFirst) return { ok: false, reason: HOMING_UNREAD_TEXT };
    return { ok: true, homesFirst: true };
  }
  return { ok: true };
}
