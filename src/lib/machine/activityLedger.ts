/**
 * activityLedger.ts -- what Kerf has in flight to the machine, and whether its
 * own last word to the laser was "off".
 *
 * One set holds every request that can write to the controller or admit a job,
 * from reservation until its IPC promise settles. On top of it sit:
 *
 *  - the commanded-output record, "maybe on" until a clean M5: an M5 reserved
 *    with the set empty, with nothing reserved before it settled, answered ok;
 *  - idle evidence: a status report taken after the last request settled;
 *  - the blocking surface (a native dialog), which begins only with the set
 *    empty and refuses every admission while it is open;
 *  - the bridge watch: once the IPC bridge has fallen back, a settled promise
 *    no longer proves the command finished.
 *
 * Nothing here delays or reorders a STOP. The module writes nothing to the
 * store; `stopOutcome.ts` connects itself for the two things that are shown.
 */

import { invoke } from "@tauri-apps/api/core";
import {
  classifyProgram,
  isCheckModeToggle,
  isClearingLine,
  isEnergizingLine,
  normalizeGrblLine,
} from "./grblLine";

/** The commands that go through `invokeMachine`. `serial_stop` joins the set
 *  through `stopReserve` / `stopRelease` instead, so nothing precedes it. */
export type LedgerCommand =
  | "serial_send"
  | "serial_send_byte"
  | "serial_job_begin"
  | "serial_stream_job"
  | "serial_connect"
  | "serial_disconnect"
  | "serial_abort_job";

const BLOCKED_REFUSAL =
  "refused: blocking-dialog: A file dialog is open. Close it before starting a job, moving the machine or connecting.";
const STOPPED_REFUSAL =
  "refused: stopped: STOP was pressed while Kerf was sending this, so it was not sent.";

/** Jog cancel, feed hold and the status query: inert or de-energizing. */
const INERT_BYTES: ReadonlySet<unknown> = new Set([0x85, 0x21, 0x3f]);

/** What a clean settle of a candidate must show. */
type ClearKind = "line" | "stream";

interface LedgerRecord {
  readonly cmd: LedgerCommand | "serial_stop";
  /** Native's fence orders this request's write before a STOP's reset, or
   *  refuses it. */
  readonly fenced: boolean;
  /** The connection at reservation; 0 = none known. */
  readonly conn: number;
  /** Which connect/disconnect reservation this record belongs after. */
  readonly linkSeq: number;
}

interface Rules {
  readonly admission: boolean;
  readonly fenced: boolean;
  readonly on: boolean;
  readonly clear: ClearKind | null;
  /** Sends `$C`. */
  readonly check: boolean;
  /** Resets the controller or opens a new connection, which ends check mode. */
  readonly lifts: boolean;
}

const inFlight = new Set<LedgerRecord>();
let reservations = 0;
let generation = 0;
let stopCount = 0;
let outputOn = true; // unknown counts as on
let candidate: { record: LedgerRecord; kind: ClearKind } | null = null;
/** Set by `$C`: no answer to an M5 is evidence until a reset has happened. */
let checkBlock = false;
/** The reset or connect that will lift it once it is shown to have happened. */
let liftingReset: LedgerRecord | null = null;
let blocking = false;
let statusReport: { gen: number; idle: boolean } | null = null;
let ledgerConn = 0;
let linkSeq = 0;
let bridgeFallback = false;
let betweenReserveAndPost: (() => void) | null = null;

// ---- The display connection ----

export interface StopDisplay {
  /** A request was posted: a settled "Stopped" line is history. */
  activityPosted: () => void;
  /** The bridge fell back (once per page). */
  bridgeFallback: () => void;
}

let display: StopDisplay | null = null;

export function connectStopDisplay(next: StopDisplay): void {
  display = next;
  if (bridgeFallback) display.bridgeFallback();
}

// ---- The bridge watch ----

const BRIDGE_PREFIXES = ["ipc://localhost/", "http://ipc.localhost/", "https://ipc.localhost/"];

function noteBridgeFallback(): void {
  if (bridgeFallback) return;
  bridgeFallback = true;
  outputOn = true;
  candidate = null;
  display?.bridgeFallback();
}

/** The bridge also falls back when reading a response body rejects. */
function watchBody(response: Response): void {
  try {
    for (const name of ["json", "text", "arrayBuffer"] as const) {
      const read = response[name] as (() => Promise<unknown>) | undefined;
      if (typeof read !== "function") continue;
      Object.defineProperty(response, name, {
        configurable: true,
        writable: true,
        value: async () => {
          try {
            return await read.call(response);
          } catch (e) {
            noteBridgeFallback();
            throw e;
          }
        },
      });
    }
  } catch (e) {
    // A body that cannot be watched is treated as a fallback: fail closed.
    console.error("[stop] could not watch the bridge response", e);
    noteBridgeFallback();
  }
}

/** Observe every fallback trigger in the installed bridge. The original fetch
 *  is called unchanged and its own promise is returned. Without a `fetch` to
 *  watch, fail closed. */
function installBridgeWatch(): void {
  if (typeof window === "undefined" || typeof window.fetch !== "function") {
    noteBridgeFallback();
    return;
  }
  const original = window.fetch;
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const reply = original.call(window, input, init);
    // Optional reads: an odd argument must reject as fetch does, never throw here.
    const odd = input as Partial<Request & URL> | undefined;
    const url = typeof input === "string" ? input : String(odd?.url ?? odd?.href);
    // A string prefix, never URL.origin: it is "null" for the ipc: scheme.
    if (BRIDGE_PREFIXES.some((prefix) => url.startsWith(prefix))) {
      // Registered before the bridge's own handlers, so it runs first.
      void reply.then(watchBody, noteBridgeFallback);
    }
    return reply;
  };
}

installBridgeWatch();

// ---- Reserve and settle ----

function rulesFor(cmd: LedgerCommand, args: Record<string, unknown> | undefined): Rules {
  const rules: Rules = {
    admission: true,
    fenced: false,
    on: false,
    clear: null,
    check: false,
    lifts: false,
  };
  switch (cmd) {
    case "serial_send": {
      const command = String(args?.command ?? "");
      return {
        ...rules,
        // A job line, or a `$J=` line, which native classifies as a jog.
        fenced: args?.jobEpoch != null || normalizeGrblLine(command).startsWith("$J="),
        on: isEnergizingLine(command),
        clear: isClearingLine(command) ? "line" : null,
        check: isCheckModeToggle(command),
      };
    }
    case "serial_send_byte": {
      const inert = INERT_BYTES.has(args?.byte);
      return { ...rules, admission: !inert, on: !inert, lifts: args?.byte === 0x18 };
    }
    case "serial_stream_job": {
      // "Maybe on" without reading it: a STOP click waits behind anything done
      // here, and a program can be hundreds of thousands of lines.
      const program = classifyProgram(String(args?.gcode ?? ""));
      return {
        ...rules,
        on: true,
        clear: program.clears ? "stream" : null,
        check: program.check,
      };
    }
    case "serial_job_begin":
      return { ...rules, fenced: true };
    case "serial_connect":
      return { ...rules, on: true, lifts: true };
    case "serial_disconnect":
      return { ...rules, admission: false };
    case "serial_abort_job":
      // Native answers it with a stop, so it resets the controller.
      return { ...rules, on: true };
  }
}

/** Plain assignments only: it cannot throw. */
function reserve(
  cmd: LedgerCommand | "serial_stop",
  rules: Omit<Rules, "admission">
): LedgerRecord {
  const wasEmpty = inFlight.size === 0;
  candidate = null;
  if (cmd === "serial_connect" || cmd === "serial_disconnect") {
    ledgerConn = 0;
    linkSeq++;
  }
  const record: LedgerRecord = { cmd, fenced: rules.fenced, conn: ledgerConn, linkSeq };
  inFlight.add(record);
  reservations++;
  generation++;
  if (rules.on) outputOn = true;
  if (rules.clear && wasEmpty) candidate = { record, kind: rules.clear };
  if (rules.check) checkBlock = true;
  // A `$C` voids a pending lift. So does a second STOP, which as a joiner may
  // answer with an older reset than the one the block is waiting for.
  if (rules.check || (cmd === "serial_stop" && liftingReset?.cmd === "serial_stop")) {
    liftingReset = null;
  }
  // With anything else in flight, a reset may land before an unsent `$C`. A new
  // connection needs no empty set: native refuses the old one's writes.
  if (rules.lifts && (wasEmpty || cmd === "serial_connect")) liftingReset = record;
  return record;
}

/** The evidence a candidate needs to set output off: an answer on the current
 *  connection that says the controller took it. */
function showsClean(
  kind: ClearKind,
  record: LedgerRecord,
  args: Record<string, unknown> | undefined,
  value: unknown
): boolean {
  if (record.conn === 0 || record.conn !== ledgerConn) return false;
  if (kind === "stream") return value === "complete";
  const outcome = value as { responses: string[]; drained?: string[]; connId?: number };
  if (args?.conn !== record.conn) return false;
  if (outcome.connId !== undefined && outcome.connId !== record.conn) return false;
  const lines = [...outcome.responses, ...(outcome.drained ?? [])];
  return (
    outcome.responses.includes("ok") &&
    !lines.some((line) => line.startsWith("error:") || line.startsWith("ALARM"))
  );
}

/** Take a record out of the set, exactly once. */
function settle(
  record: LedgerRecord,
  result: { value: unknown } | null,
  args?: Record<string, unknown>
): void {
  if (!inFlight.delete(record)) return;
  generation++;
  if (record.cmd === "serial_connect" && result && record.linkSeq === linkSeq) {
    const connId = (result.value as { connId?: unknown } | null | undefined)?.connId;
    ledgerConn = typeof connId === "number" ? connId : 0;
  }
  // A STOP's reply is judged by `noteStopConfirmed`, not by the promise here.
  if (result && record === liftingReset) {
    checkBlock = false;
    liftingReset = null;
  }
  if (candidate?.record !== record) return;
  const { kind } = candidate;
  candidate = null;
  if (!result || bridgeFallback || checkBlock) return;
  try {
    if (showsClean(kind, record, args, result.value)) outputOn = false;
  } catch (e) {
    // A malformed reply is not evidence of anything: output stays "maybe on".
    console.error("[stop] unreadable reply to a laser-off command", e);
  }
}

/**
 * The one door for the machine-writing commands. From reservation to post runs
 * no code outside this module, and the IPC is posted before this returns.
 */
export function invokeMachine<T>(cmd: LedgerCommand, args?: Record<string, unknown>): Promise<T> {
  const rules = rulesFor(cmd, args);
  if (rules.admission && blocking) return Promise.reject(BLOCKED_REFUSAL);

  const stopsBefore = stopCount;
  const record = reserve(cmd, rules);

  betweenReserveAndPost?.();
  if (stopCount !== stopsBefore) {
    settle(record, null);
    return Promise.reject(STOPPED_REFUSAL);
  }

  let reply: Promise<T>;
  try {
    reply = Promise.resolve(args === undefined ? invoke<T>(cmd) : invoke<T>(cmd, args));
  } catch (e) {
    reply = Promise.reject(e);
  }
  queueMicrotask(() => display?.activityPosted());

  return reply.then(
    (value) => {
      settle(record, { value }, args);
      return value;
    },
    (error: unknown) => {
      settle(record, null);
      throw error;
    }
  );
}

/** Call right after `invoke("serial_stop")`. Never refused. A reset can run
 *  the controller's stored startup blocks, so output is "maybe on". */
export function stopReserve(): void {
  stopCount++;
  reserve("serial_stop", { fenced: false, on: true, clear: null, check: false, lifts: true });
}

/** Call when a STOP's promise settles. Stop records are interchangeable, so
 *  any one of them leaves; the attempt id is 0 after a display fault and must
 *  still release. */
export function stopRelease(_attempt: number): void {
  for (const record of inFlight) {
    if (record.cmd === "serial_stop") {
      settle(record, null);
      return;
    }
  }
}

/** A STOP's reply said the controller reset, which ends check mode. */
export function noteStopConfirmed(): void {
  if (liftingReset?.cmd !== "serial_stop") return;
  checkBlock = false;
  liftingReset = null;
}

// ---- What the guard and the stop outcome read ----

export function outputMayBeOn(): boolean {
  return outputOn;
}

export function inFlightEmpty(): boolean {
  return inFlight.size === 0;
}

/** Requests in flight whose write native does not order against a STOP. */
export function unfencedInFlight(): number {
  let count = 0;
  for (const record of inFlight) if (!record.fenced) count++;
  return count;
}

/** How many STOPs have been dispatched. Sample it before a wait to tell whether one went out since. */
export function stopsPosted(): number {
  return stopCount;
}

export function reservationCount(): number {
  return reservations;
}

export function bridgeFallbackSeen(): boolean {
  return bridgeFallback;
}

/** Sample before dispatching a status poll, and hand back to
 *  `noteStatusReport` with its answer. */
export function activityGeneration(): number {
  return generation;
}

export function noteStatusReport(genAtDispatch: number, idle: boolean): void {
  statusReport = { gen: genAtDispatch, idle };
}

/** An idle report dispatched with nothing in flight and nothing reserved since. */
export function idleProven(): boolean {
  return (
    statusReport !== null &&
    statusReport.idle &&
    statusReport.gen === generation &&
    inFlight.size === 0
  );
}

// ---- Blocking surfaces ----

/** Check-and-set in one synchronous call: nothing in flight, no surface open,
 *  and the caller's predicate holds (a throw refuses). */
export function tryBeginBlocking(isQuiescent: () => boolean): boolean {
  if (blocking || inFlight.size > 0) return false;
  try {
    if (!isQuiescent()) return false;
  } catch (e) {
    console.error("[stop] could not tell whether the machine is quiet", e);
    return false;
  }
  blocking = true;
  return true;
}

export function blockingEnd(): void {
  blocking = false;
}

export function blockingOpen(): boolean {
  return blocking;
}

// ---- Test hooks ----

/** Test-only: run code between a reservation and its post. */
export function _testBetweenReserveAndPost(hook: (() => void) | null): void {
  betweenReserveAndPost = hook;
}

/** Test-only: back to the state at load (the fetch wrapper stays installed). */
export function _testResetLedger(): void {
  inFlight.clear();
  reservations = 0;
  generation = 0;
  stopCount = 0;
  outputOn = true;
  candidate = null;
  checkBlock = false;
  liftingReset = null;
  blocking = false;
  statusReport = null;
  ledgerConn = 0;
  linkSeq = 0;
  bridgeFallback = false;
  betweenReserveAndPost = null;
}
