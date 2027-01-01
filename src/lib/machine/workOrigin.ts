/**
 * workOrigin.ts -- Kerf remembers that a work origin was set.
 *
 * A reset clears a `G92` origin without a word, and homing moves the zero that an
 * origin was measured from. This module keeps what the machine confirmed and
 * raises a question when that can no longer be trusted. It sends nothing, refuses
 * nothing and shows nothing; the store holds both values.
 *
 * - The memory changes only on an origin line the controller answered `ok`, and it
 *   takes its numbers from the next report that carries an offset. Zero is "none".
 * - An open question closes only on such an `ok` followed by such a report, or on
 *   a report of zero when the person asks for the bed corner.
 * - A report asked for before a change says nothing about the origin after it.
 * - A number is kept with its unit. A controller that changes from inches to mm has
 *   not moved its origin.
 * - The memory survives a reconnect, on any port. It is never saved to disk.
 */

import { useStore } from "../../app/store";
import type { OriginMemory, OriginQuestion } from "../../app/store/storeTypes";
import { stopsPosted } from "./activityLedger";
import { normalizeGrblLine } from "./grblLine";

/** How far a report may differ from the memory and still be the same origin. */
const SAME_ORIGIN_MM = 0.01;
const MM_PER_INCH = 25.4;

/** `$13=`: whether the controller reports in inches. */
const REPORT_UNIT = /^\$13=/;

/**
 * What an origin line does to the X and Y origin:
 * - `set`: both axes are measured from the current machine zero.
 * - `part`: some of the origin is, and an older part may still be underneath.
 * - `clear`: it takes an origin away. One stored with `G10` can stay.
 * - `other`: it selects another origin, or changes only Z.
 */
export type OriginLine = OriginMemory["line"];

/** Classify a line, or null when it does not touch the origin. */
export function originLine(command: string): OriginLine | null {
  const line = normalizeGrblLine(command);
  if (line.startsWith("$")) return line.startsWith("$RST=") ? "clear" : null;
  const codes = new Set<number>();
  const values = new Map<string, number>();
  for (const [, letter, number] of line.matchAll(/([A-Z])([+-]?(?:\d+\.?\d*|\.\d+))/g)) {
    if (letter === "G") codes.add(Number(number));
    else values.set(letter, Number(number));
  }
  const axes = Number(values.has("X")) + Number(values.has("Y"));
  if (codes.has(92) || codes.has(10)) {
    if (axes === 0) return "other";
    // `G10 L2` leaves a `G92` on top of it, and P2 to P6 may not be the system in use.
    const replacesAll = codes.has(92) || (values.get("L") === 20 && (values.get("P") ?? 0) <= 1);
    return axes === 2 && replacesAll ? "set" : "part";
  }
  if (codes.has(92.1)) return "clear";
  for (let system = 54; system <= 59; system++) if (codes.has(system)) return "other";
  return null;
}

const isBanner = (line: string) => /^Grbl/i.test(line);

/** The controller took the line: `ok`, with no restart in the same answer. */
export function answeredOk(responses: string[]): boolean {
  return responses.includes("ok") && !responses.some(isBanner);
}

// ---- What happened since ----

/** Resets other than STOP, whose dispatch the activity ledger counts. */
let resetsNoted = 0;
/** Origin lines answered `ok`. */
let linesTaken = 0;
/** Native's trust epoch in the last accepted report; null before the first. */
let trustEpochSeen: number | null = null;

export interface OriginMoment {
  resets: number;
  epoch: number | null;
}

/** Sample it before posting a line, and hand it to `noteOriginLine`. */
export function originMoment(): OriginMoment {
  return { resets: originResets(), epoch: trustEpochSeen };
}

/** Every accepted report says how far native's trust epoch has come. */
export function noteTrustEpoch(epoch: number | null): void {
  trustEpochSeen = epoch;
}

/** Changes when a reset has gone out or was seen. Sample it before a wait. */
export function originResets(): number {
  return resetsNoted + stopsPosted();
}

/** Changes when the origin may have. Sample it before posting a status read and
 *  hand it to `consumeStatusOutcome` with the answer. */
export function originClock(): number {
  return originResets() + linesTaken;
}

// ---- The memory ----

function write(memory: OriginMemory | null, question: OriginQuestion): void {
  const store = useStore.getState();
  if (store.originMemory === memory && store.originQuestion === question) return;
  store.setOriginState(memory, question);
}

function questionFor(memory: OriginMemory): OriginQuestion {
  const { homingSetting } = useStore.getState();
  return memory.setUnhomed && homingSetting !== "off" ? "beforeHome" : null;
}

/** A reset came before a set origin's value was known, so no later report can say
 *  whether it is still there. An origin being cleared has nothing to lose. */
function loseUnknownValue(): void {
  const { originMemory } = useStore.getState();
  if (!originMemory?.waiting || originMemory.line === "clear") return;
  write({ ...originMemory, waiting: false }, "cleared");
}

/** The controller was reset, and Kerf saw it. The offset Kerf last read says
 *  nothing about the machine now; the next report that carries one does. */
export function noteOriginReset(): void {
  resetsNoted++;
  useStore.getState().setWorkCoordOffset({ x: NaN, y: NaN });
  loseUnknownValue();
}

/** A banner in a line's answer is a restart. Native keeps every other banner to itself
 *  and only advances its trust epoch. */
export function noteOriginBanner(line: string): void {
  if (isBanner(line)) noteOriginReset();
}

/** Connecting resets the controller. The memory stays on any port: a replug can give
 *  the same machine a new name. */
export function noteOriginConnect(): void {
  trustEpochSeen = null;
  noteOriginReset();
}

/** A line was answered. `sentAt` is `originMoment()` from just before it was posted. */
export function noteOriginLine(
  command: string,
  responses: string[],
  sentAt: OriginMoment,
  resetMeanwhile: boolean
): void {
  if (!answeredOk(responses)) return;
  const { originMemory, originQuestion, trustHomed } = useStore.getState();
  if (REPORT_UNIT.test(normalizeGrblLine(command))) {
    // Native advances its trust epoch once for this write. It resets nothing.
    if (originMemory?.waiting && originMemory.epoch !== null) {
      write({ ...originMemory, epoch: originMemory.epoch + 1 }, originQuestion);
    }
    return;
  }
  const line = originLine(command);
  if (line === null) return;
  linesTaken++;
  const before = originMemory?.setUnhomed ?? false;
  let setUnhomed = before;
  if (line === "set") setUnhomed = !trustHomed;
  if (line === "part") setUnhomed = before || !trustHomed;
  const memory: OriginMemory = {
    x: null,
    y: null,
    unit: "unknown",
    setUnhomed,
    line,
    waiting: true,
    epoch: sentAt.epoch,
  };
  // An open question stays until the report.
  write(memory, originQuestion ?? questionFor(memory));
  if (resetMeanwhile) loseUnknownValue();
}

interface Offset {
  x: number;
  y: number;
}

const near = (a: Offset, b: Offset, scale: number) =>
  Math.abs(a.x - b.x * scale) <= SAME_ORIGIN_MM && Math.abs(a.y - b.y * scale) <= SAME_ORIGIN_MM;

/** The same place: a number remembered while its unit was unknown may be in inches. */
function samePlace(held: Offset, heldMm: boolean, seen: Offset): boolean {
  return near(seen, held, 1) || (!heldMm && near(seen, held, MM_PER_INCH));
}

/** While the value is not known, comparing cannot show a reset. Native's trust epoch
 *  can: it advances on every STOP and banner, and on other events that put the
 *  position in doubt. Then Kerf asks, which is the safe side. */
function doubtUnknownValue(offset: Offset | null, facts: ReportFacts): void {
  const { originMemory, originQuestion } = useStore.getState();
  if (!originMemory?.waiting || originMemory.line === "clear") return;
  if (facts.trustEpoch === originMemory.epoch) return;
  // The store's "homed" may have been older than the line.
  if (!facts.homed && originMemory.line !== "other") {
    write({ ...originMemory, setUnhomed: true }, originQuestion);
  }
  // The offset Kerf holds is from before; this report's own is not.
  if (offset === null) useStore.getState().setWorkCoordOffset({ x: NaN, y: NaN });
  loseUnknownValue();
}

export interface ReportFacts {
  homed: boolean;
  unitsMm: boolean;
  trustEpoch: number | null;
}

/** An accepted report asked for since the last change. `offset` is null when it
 *  carried none. Call it once the store has the report's trust fields. */
export function noteOriginReport(offset: Offset | null, facts: ReportFacts): void {
  doubtUnknownValue(offset, facts);
  const { originMemory: memory, originQuestion: question } = useStore.getState();
  if (!memory) return;
  const unit = facts.unitsMm ? "mm" : "unknown";

  if (memory.waiting) {
    if (offset === null) {
      write(memory, question ?? questionFor(memory));
    } else if (offset.x === 0 && offset.y === 0) {
      write(null, null);
    } else {
      write({ ...memory, ...offset, unit, waiting: false }, questionFor(memory));
    }
    return;
  }

  // The question is latched: only an answer closes it.
  if (question === "cleared" || memory.x === null || memory.y === null) return;
  const heldMm = memory.unit === "mm";
  if (offset !== null && !samePlace({ x: memory.x, y: memory.y }, heldMm, offset)) {
    // Another number in an unknown unit waits: START is refused until the unit is read.
    if (facts.unitsMm || (offset.x === 0 && offset.y === 0)) return write(memory, "cleared");
  } else if (offset !== null && facts.unitsMm && !heldMm) {
    return write({ ...memory, ...offset, unit }, questionFor(memory));
  }
  write(memory, questionFor(memory));
}

/** The machine's own report already says there is no origin: forget it. False when
 *  nothing current says so. */
export function forgetReportedZero(): boolean {
  const { machineConnected, statusStale, workCoordOffset, originMemory } = useStore.getState();
  if (!machineConnected || statusStale || originMemory?.waiting) return false;
  if (workCoordOffset.x !== 0 || workCoordOffset.y !== 0) return false;
  write(null, null);
  return true;
}
