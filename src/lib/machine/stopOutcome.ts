/**
 * stopOutcome.ts -- what a STOP is allowed to say about itself.
 *
 * Presses are grouped into episodes. An uncertain answer settles its episode at
 * once; "confirmed" waits for every answer and also needs a clean episode: the
 * ledger reserved nothing else from the first press to the last answer, and at
 * the press nothing was in flight but fenced job and jog lines. Every rule here
 * only ever withholds "Stopped".
 *
 * Each entry point computes the next state without side effects, commits it to
 * this module, then publishes it. A fault in any step draws the failsafe banner
 * and marks the connection faulted. The dialog guard reads this module, never
 * the store copy, which is for the job bar only. No entry point throws.
 */

import { useStore } from "../../app/store";
import { acceptedSnapshotEpoch } from "./machineStatus";
import {
  blockingOpen,
  bridgeFallbackSeen,
  connectStopDisplay,
  noteStopConfirmed,
  reservationCount,
  unfencedInFlight,
} from "./activityLedger";
import { BRIDGE_FALLBACK_TEXT, hideStopFailsafe, showStopFailsafe } from "./stopFailsafe";

/** A UI policy deadline, not a bound on native. */
export const STOP_OVERDUE_MS = 7000;
/** Outstanding attempts remembered; a press beyond this is still dispatched. */
export const MAX_TRACKED_ATTEMPTS = 32;

export type StopPhase = "pending" | "confirmed" | "uncertain";

export interface StopOutcomeView {
  readonly episode: number;
  readonly connId: number;
  readonly phase: StopPhase;
  readonly overdue: boolean;
  readonly fault: boolean;
  /** A native dialog was open when STOP was pressed. */
  readonly underDialog: boolean;
}

/** `serial_stop`'s reply, as far as this module trusts it. */
export interface StopResultWire {
  outcome: string;
  messages: string[];
  epochBefore?: number;
  epochAfter?: number;
  epoch?: number;
  error?: string;
}

interface Episode {
  readonly id: number;
  readonly connId: number;
  readonly phase: StopPhase;
  readonly overdue: boolean;
  readonly underDialog: boolean;
  /** A confirmed reply must be newer than this native epoch. */
  readonly floor: number;
  readonly floorKnown: boolean;
  /** Already disqualified from "Stopped". */
  readonly dirty: boolean;
  readonly reservationsAtStart: number;
  /** Later presses of this episode: each reserved once in the ledger. */
  readonly joined: number;
  /** Tracked attempts not yet answered. */
  readonly outstanding: number;
}

interface State {
  readonly view: Episode | null;
  /** Highest `epochAfter` of any confirmed reply. */
  readonly floor: number;
  /** Outstanding attempt id to episode id. */
  readonly attempts: ReadonlyMap<number, number>;
  readonly nextAttempt: number;
  readonly nextEpisode: number;
}

const INITIAL: State = {
  view: null,
  floor: 0,
  attempts: new Map(),
  nextAttempt: 1,
  nextEpisode: 1,
};

let state = INITIAL;
let faulted = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let timerEpisode = 0;

// ---- Pure reducers ----

interface Press {
  conn: number;
  snapshotEpoch: number;
  reservations: number;
  otherUnfenced: boolean;
  underDialog: boolean;
}

function reducePress(s: State, press: Press): { next: State; attempt: number } {
  const current = s.view;
  const joins =
    current !== null &&
    current.phase === "pending" &&
    !current.overdue &&
    current.connId === press.conn;
  const tracked = s.attempts.size < MAX_TRACKED_ATTEMPTS;
  const attempt = s.nextAttempt;
  const view: Episode = joins
    ? {
        ...current,
        joined: current.joined + 1,
        dirty: current.dirty || !tracked,
        outstanding: current.outstanding + (tracked ? 1 : 0),
        underDialog: current.underDialog || press.underDialog,
      }
    : {
        id: s.nextEpisode,
        connId: press.conn,
        phase: "pending",
        overdue: false,
        underDialog: press.underDialog,
        floor: Math.max(s.floor, press.snapshotEpoch),
        floorKnown: press.snapshotEpoch !== 0,
        dirty: press.conn === 0 || press.otherUnfenced || !tracked,
        reservationsAtStart: press.reservations,
        joined: 0,
        outstanding: tracked ? 1 : 0,
      };
  let attempts = s.attempts;
  if (tracked) attempts = new Map(s.attempts).set(attempt, view.id);
  return {
    next: {
      ...s,
      view,
      attempts,
      nextAttempt: attempt + 1,
      nextEpisode: joins ? s.nextEpisode : s.nextEpisode + 1,
    },
    attempt,
  };
}

interface Answer {
  attempt: number;
  sentOn: number | null;
  connNow: number;
  outcome: string | undefined;
  epochAfter: number | undefined;
  wellFormed: boolean;
  reservations: number;
  /** A fault or a bridge fallback: nothing may read as confirmed. */
  distrusted: boolean;
}

function reduceAnswer(s: State, a: Answer): State {
  const newer = a.outcome === "confirmed" && Number.isFinite(a.epochAfter);
  const floor = newer ? Math.max(s.floor, a.epochAfter as number) : s.floor;
  const episodeId = s.attempts.get(a.attempt);
  let attempts = s.attempts;
  if (episodeId !== undefined) {
    const rest = new Map(s.attempts);
    rest.delete(a.attempt);
    attempts = rest;
  }
  const next: State = { ...s, floor, attempts };

  const ep = s.view;
  // Untracked, an earlier connection's, an older episode's, or already settled.
  if (episodeId === undefined || a.sentOn !== a.connNow) return next;
  if (ep === null || ep.id !== episodeId || ep.phase !== "pending") return next;

  const fresh =
    !a.distrusted &&
    a.wellFormed &&
    newer &&
    ep.floorKnown &&
    (a.epochAfter as number) > ep.floor &&
    a.sentOn === ep.connId &&
    ep.connId !== 0;
  const outstanding = ep.outstanding - 1;
  if (!fresh) return { ...next, view: { ...ep, outstanding, phase: "uncertain" } };
  if (outstanding > 0) return { ...next, view: { ...ep, outstanding } };
  const clean = !ep.dirty && a.reservations - ep.reservationsAtStart <= ep.joined;
  // A late answer settles an overdue episode, so it is no longer overdue.
  return {
    ...next,
    view: { ...ep, outstanding, overdue: false, phase: clean ? "confirmed" : "uncertain" },
  };
}

// ---- Commit and publish ----

function viewOf(ep: Episode): StopOutcomeView {
  return {
    episode: ep.id,
    connId: ep.connId,
    phase: faulted ? "uncertain" : ep.phase,
    overdue: ep.overdue,
    fault: faulted,
    underDialog: ep.underDialog,
  };
}

/** One watchdog, for the current episode while it is pending. */
function reconcileTimer(): void {
  const ep = state.view;
  const wanted = ep !== null && ep.phase === "pending" && !ep.overdue ? ep.id : 0;
  if (wanted === timerEpisode) return;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  timerEpisode = wanted;
  if (wanted !== 0) timer = setTimeout(() => onOverdue(wanted), STOP_OVERDUE_MS);
}

function publish(): void {
  useStore.getState().setStopOutcome(state.view === null ? null : viewOf(state.view));
}

function commit(next: State): void {
  const changed = next.view !== state.view;
  state = next;
  reconcileTimer();
  if (changed) publish();
}

/** The one fault path. A fault while handling an earlier connection's answer is
 *  logged and nothing else: it must not poison the current connection. */
function stopFault(where: string, error: unknown, earlierConnection = false): void {
  console.error(`[stop] ${where} failed`, error);
  if (earlierConnection) return;
  faulted = true;
  try {
    showStopFailsafe();
  } catch {
    // Already logged above; the store write below is the remaining surface.
  }
  try {
    const ep = state.view;
    useStore.getState().setStopOutcome({
      episode: ep?.id ?? state.nextEpisode,
      connId: ep?.connId ?? 0,
      phase: "uncertain",
      overdue: ep?.overdue ?? false,
      fault: true,
      underDialog: ep?.underDialog ?? false,
    });
  } catch {
    // Already logged above; the banner is the message and the guard reads
    // the fault flag, not the store.
  }
}

function onOverdue(episode: number): void {
  timer = null;
  timerEpisode = 0;
  try {
    const ep = state.view;
    if (ep === null || ep.id !== episode || ep.phase !== "pending") return;
    commit({ ...state, view: { ...ep, overdue: true } });
  } catch (e) {
    stopFault("watchdog", e);
  }
}

// ---- Entry points ----

/** Call right after `stopReserve()`. Returns the attempt id, 0 after a fault. */
export function beginStopAttempt(conn: number): number {
  try {
    const { next, attempt } = reducePress(state, {
      conn,
      snapshotEpoch: acceptedSnapshotEpoch(),
      reservations: reservationCount(),
      // This press's own stop record is in the set and is unfenced.
      otherUnfenced: unfencedInFlight() - 1 > 0,
      underDialog: blockingOpen(),
    });
    commit(next);
    return attempt;
  } catch (e) {
    stopFault("begin", e);
    return 0;
  }
}

/** Record one press's answer, or its rejection. */
export function settleStopAttempt(
  attempt: number,
  sentOn: number | null,
  connNow: number,
  answer: StopResultWire | { rejected: string }
): void {
  try {
    const reply = answer as Partial<StopResultWire> | null | undefined;
    if (reply?.outcome === "confirmed" && sentOn === connNow) noteStopConfirmed();
    commit(
      reduceAnswer(state, {
        attempt,
        sentOn,
        connNow,
        outcome: reply?.outcome,
        epochAfter: reply?.epochAfter,
        wellFormed: Array.isArray(reply?.messages),
        reservations: reservationCount(),
        distrusted: faulted || bridgeFallbackSeen(),
      })
    );
  } catch (e) {
    stopFault("settle", e, sentOn !== null && sentOn !== connNow);
  }
}

/** A newer command was posted: a settled "Stopped" no longer describes now. */
export function activityPosted(): void {
  try {
    if (!faulted && state.view?.phase === "confirmed") commit({ ...state, view: null });
  } catch (e) {
    stopFault("display notice", e);
  }
}

/** The connection closed: a pending stop on it will not be confirmed. */
export function stopConnectionEnded(conn: number): void {
  try {
    const ep = state.view;
    if (ep !== null && ep.connId === conn && ep.phase === "pending") {
      commit({ ...state, view: { ...ep, phase: "uncertain" } });
    }
  } catch (e) {
    stopFault("connection end", e);
  }
}

/** A new connection: nothing about an earlier one's stop applies to it. */
export function stopConnectionStarted(conn: number): void {
  // Cleared first, so a fault below belongs to the new connection and stays.
  faulted = false;
  try {
    hideStopFailsafe();
    // The fallback outlives the connection, so its banner comes back.
    if (bridgeFallbackSeen()) showStopFailsafe(BRIDGE_FALLBACK_TEXT);
    const view = state.view?.connId === conn ? state.view : null;
    state = { ...state, view, attempts: new Map() };
    reconcileTimer();
    // Always: the store may hold a fault view that no episode backs.
    publish();
  } catch (e) {
    stopFault("connection start", e);
  }
}

/** Native admits a job only from Idle, so a settled stop is history. */
export function stopJobBegan(): void {
  try {
    if (state.view !== null && state.view.phase !== "pending") commit({ ...state, view: null });
  } catch (e) {
    stopFault("job start", e);
  }
}

/** Read by the dialog guard. Module state only; publishes nothing. */
export function stopBlocksDialogs(): boolean {
  return (
    faulted || bridgeFallbackSeen() || (state.view !== null && state.view.phase !== "confirmed")
  );
}

/** True while the current connection has a stop-display fault. */
export function stopFaulted(): boolean {
  return faulted;
}

function onBridgeFallback(): void {
  try {
    if (!faulted) showStopFailsafe(BRIDGE_FALLBACK_TEXT);
    useStore.getState().addConsoleLine(BRIDGE_FALLBACK_TEXT, "error");
    const ep = state.view;
    if (ep?.phase === "confirmed") commit({ ...state, view: { ...ep, phase: "uncertain" } });
  } catch (e) {
    stopFault("bridge fallback", e);
  }
}

// ---- Test hooks ----

/** Test-only: back to the state at load. */
export function _testResetStopOutcome(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  timerEpisode = 0;
  state = INITIAL;
  faulted = false;
  hideStopFailsafe();
  useStore.getState().setStopOutcome(null);
}

/** Test-only: the number of attempt records held. */
export function _testTrackedAttempts(): number {
  return state.attempts.size;
}

/** Test-only: the highest confirmed epoch recorded. */
export function _testStopFloor(): number {
  return state.floor;
}

connectStopDisplay({ activityPosted, bridgeFallback: onBridgeFallback });
