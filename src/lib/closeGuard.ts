/**
 * Closing Kerf while a job runs asks first; on a yes it stops, then closes (DECISIONS 2026-12-31).
 *
 * Native holds the close (window_close.rs) and decides by itself when nobody answers. This module
 * tells it whether there is a reason to ask, and keeps the question that CloseQuestion.tsx draws.
 * It never tells native that the question is on screen: only the strip can know, so behind a
 * covering layer or on the crash screen no reply goes out and a second press closes the window.
 *
 * It outlives the component tree. Nothing here sends a stop but `stopAndClose`, and that one once.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../app/store";
import type { AppState } from "../app/store/storeTypes";
import { stopsPosted } from "./machine/activityLedger";
import { jobAlarmEndings } from "./machine/machineStatus";
import { operatorStop } from "./machine/operatorStop";

/** How long Stop and Close waits for the stop to be confirmed. */
export const CONFIRM_LIMIT_MS = 5000;

export const JOB_ENDED_TEXT = "The job ended, so Kerf stayed open.";
/** After the job's own message, when it has one. */
const STAYED_OPEN_TEXT = "Kerf stayed open.";

export type CloseReason = "job";

/** Why closing needs a question, or null. After a drain that timed out `jobRunning` stays true, so
 *  a cut that may still be going counts. */
export function closeReason(state: Pick<AppState, "jobRunning">): CloseReason | null {
  return state.jobRunning ? "job" : null;
}

export interface CloseView {
  /** `stopping`: the stop was sent and its answer is awaited. */
  readonly phase: "ask" | "stopping" | "unconfirmed";
  /** Goes up with each close request, so a repeated one is answered and takes focus again. */
  readonly request: number;
}

let view: CloseView | null = null;
/** Which question this is. One that was taken down must not close the window later. */
let question = 0;
/** STOPs dispatched when the question went up. */
let stopsBefore = 0;
/** Jobs ended by an alarm when the question went up. */
let alarmsBefore = 0;
/** The status line as the job ended. */
let messageBefore: string | null = null;
/** What native was last told. */
let armed = false;
/** Whether the store last showed a reason to ask. */
let reasonSeen = false;
let installed = false;
let unsubscribe: (() => void) | null = null;

/** Starts at the clock, so the first word after a page reload is newer than the last one before. */
let seq = Date.now();

const listeners = new Set<() => void>();

export function getCloseView(): CloseView | null {
  return view;
}

export function subscribeCloseView(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function show(next: CloseView | null): void {
  view = next;
  if (next === null) question++;
  for (const listener of [...listeners]) listener();
}

async function tellArmed(next: boolean): Promise<void> {
  armed = next;
  try {
    await invoke("close_guard_set", { armed: next, seq: ++seq });
  } catch (e) {
    console.warn("[close] could not say whether a job is running:", e);
  }
}

async function closeWindow(): Promise<void> {
  try {
    await invoke("close_window_now");
  } catch (e) {
    console.error("[close] the window did not close:", e);
    // No answer is awaited any more. The window's own button closes: no job is running.
    if (view?.phase === "stopping") show(null);
  }
}

/** Native held a close. */
function onCloseRequested(): void {
  if (view !== null) {
    show({ ...view, request: view.request + 1 });
  } else if (closeReason(useStore.getState()) === null) {
    // The job ended while the request was on its way.
    void closeWindow();
  } else {
    stopsBefore = stopsPosted();
    alarmsBefore = jobAlarmEndings();
    show({ phase: "ask", request: 1 });
  }
}

function onStoreChange(state: AppState): void {
  const next = closeReason(state) !== null;
  if (next === reasonSeen) return;
  reasonSeen = next;
  if (!next) messageBefore = state.statusMessage;
  // A new job: whatever the strip says is about the last one.
  if (next && view !== null) show(null);
  // Later, because every stop clears `jobRunning` just before it is dispatched, and nothing may
  // be posted ahead of a stop.
  queueMicrotask(afterChange);
}

function afterChange(): void {
  if (!installed) return;
  const state = useStore.getState();
  const next = closeReason(state) !== null;
  if (next !== armed) void tellArmed(next);
  if (next || view?.phase !== "ask") return;
  // The job is over with the question unanswered.
  show(null);
  const ended = question;
  // A later task: START's own "Job complete" is set after this one, still in the same turn.
  setTimeout(() => sayStayedOpen(ended), 0);
}

function sayStayedOpen(ended: number): void {
  const state = useStore.getState();
  // Another job or another question since then.
  if (!installed || ended !== question || view !== null || closeReason(state) !== null) return;
  // After a STOP, a PAUSE or a lost cable the job bar speaks, and "ended" could be untrue.
  if (stopsPosted() !== stopsBefore || !state.machineConnected) return;
  // An alarm has its own words too.
  if (jobAlarmEndings() !== alarmsBefore || state.machineState === "alarm") return;
  // Only what was set since the job ended is the job's own. Anything older is not about it.
  const own = state.statusMessage === messageBefore ? null : state.statusMessage;
  state.setStatusMessage(own ? `${own.replace(/\.$/, "")}. ${STAYED_OPEN_TEXT}` : JOB_ENDED_TEXT);
}

/**
 * Whether this press's stop was confirmed, false after CONFIRM_LIMIT_MS. It goes by the stop
 * outcome and never by `serial_stop`'s own reply: a stop that joined another can be handed an
 * earlier stop's "confirmed", which the outcome refuses.
 */
function stopConfirmed(stop: Promise<void>): Promise<boolean> {
  // `operatorStop` has published it by the time it first waits.
  const episode = useStore.getState().stopOutcome?.episode;
  return new Promise((resolve) => {
    // Only the first call counts.
    const finish = (confirmed: boolean) => {
      clearTimeout(limit);
      unwatch();
      resolve(confirmed);
    };
    const look = (state: AppState) => {
      const outcome = state.stopOutcome;
      if (episode === undefined || outcome?.episode !== episode || outcome.fault) finish(false);
      else if (outcome.phase !== "pending") finish(outcome.phase === "confirmed");
    };
    const limit = setTimeout(() => finish(false), CONFIRM_LIMIT_MS);
    const unwatch = useStore.subscribe(look);
    stop.catch(() => finish(false));
    look(useStore.getState());
  });
}

/** Stop and Close. */
export async function stopAndClose(): Promise<void> {
  const stop = operatorStop();
  const mine = question;
  show({ phase: "stopping", request: view?.request ?? 1 });
  const confirmed = await stopConfirmed(stop);
  if (mine !== question) return;
  if (confirmed) await closeWindow();
  else show({ phase: "unconfirmed", request: view?.request ?? 1 });
}

/** Close Anyway. A stop has already gone out, so none is sent. */
export async function closeAnyway(): Promise<void> {
  await closeWindow();
}

/** Keep Running and Stay. */
export function dismissCloseQuestion(): void {
  show(null);
}

/** Install the guard. Idempotent, and never taken down: a crash of the tree must not end it. */
export function installCloseGuard(): void {
  if (installed) return;
  installed = true;
  unsubscribe = useStore.subscribe(onStoreChange);
  reasonSeen = closeReason(useStore.getState()) !== null;
  // Said even when it is false: before a reload the page may have said true.
  void tellArmed(reasonSeen);
  void hearRequests();
}

async function hearRequests(): Promise<void> {
  try {
    await listen("kerf-close-requested", onCloseRequested);
  } catch (e) {
    // Then no question can show, and a second press closes.
    console.warn("[close] cannot hear close requests:", e);
  }
}

/** Test-only: back to the state at load. */
export function _testResetCloseGuard(): void {
  unsubscribe?.();
  unsubscribe = null;
  installed = false;
  armed = false;
  reasonSeen = false;
  show(null);
}
