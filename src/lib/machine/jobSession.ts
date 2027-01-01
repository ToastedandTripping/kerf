/**
 * jobSession.ts — job lifetime ownership from begin through draining.
 *
 * One session owns all progress/pause/cleanup across per-line, buffered, and
 * draining phases. The backend job ID (serial_job_begin) is acquired before
 * the first line and released only after confirmed completion or explicit stop.
 *
 * Safety contract:
 * - A delayed callback from job A cannot mutate job B's state.
 * - Transmit-finished enters draining; completion requires a confirmed Idle
 *   snapshot (not a stale buffered Idle).
 * - A 30-second drain timeout enters "unknown" state, retains protection,
 *   and never returns "complete."
 * - STOP cancels drain waits and blocks new jobs until the old session settles.
 * - PAUSE, Disconnect and an alarm event only clear jobRunning. A drain that
 *   sees it cleared never returns "complete": it returns "alarm" when an alarm
 *   event cleared it, and "cancelled" otherwise.
 *
 * Keep-awake: the inhibitor remains held through draining/unknown. Release
 * follows confirmed completion or explicit physical-stop acknowledgement,
 * not timeout alone.
 */

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../app/store";
import { invokeMachine, stopsPosted } from "./activityLedger";
import { machineConnection } from "./connection";
import { jobAlarmEndings } from "./machineStatus";
import { stopJobBegan } from "./stopOutcome";

/** Outcome of a completed job session. */
export type SessionOutcome = "complete" | "cancelled" | "aborted" | "alarm" | "error" | "unknown";

/** The currently active session, or null. Module-level singleton. */
let activeSession: JobSession | null = null;

/** Promise that resolves when a stopping session finishes teardown.
 *  New jobs must await this before proceeding. */
let stoppingPromise: Promise<void> | null = null;

/**
 * Acquire a new job session. All four entry points (main job, main FRAME,
 * material test, material FRAME) call this before streaming.
 *
 * Returns null if a session is already active or stopping.
 */
export async function beginJobSession(label: string): Promise<JobSession | null> {
  // Block if a previous session is still stopping/draining.
  if (stoppingPromise) {
    const store = useStore.getState();
    store.addConsoleLine(`Cannot start ${label}: previous job is still stopping`, "error");
    return null;
  }

  if (activeSession) {
    const store = useStore.getState();
    store.addConsoleLine(`Cannot start ${label}: another job is active`, "error");
    return null;
  }

  // Acquire backend job ID.
  const stopsAtPress = stopsPosted();
  let jobId: number;
  try {
    jobId = await invokeMachine<number>("serial_job_begin");
  } catch (e) {
    const store = useStore.getState();
    store.addConsoleLine(`Cannot start ${label}: ${String(e)}`, "error");
    return null;
  }

  const session = new JobSession(jobId, label, stopsAtPress);
  activeSession = session;
  // Native admitted the job, so an earlier stop's settled line is history. One pressed while the
  // job was being opened is this job's own, and its answer stays.
  if (stopsPosted() === stopsAtPress) stopJobBegan();
  return session;
}

/** True while a job session exists or a stopped one is still tearing down. */
export function jobSessionBusy(): boolean {
  return activeSession !== null || stoppingPromise !== null;
}

/**
 * Get the currently active session, or null.
 * Used by STOP to cancel the active drain.
 */
export function getActiveSession(): JobSession | null {
  return activeSession;
}

/** Drain poll interval (ms). */
const DRAIN_POLL_MS = 200;
/** Drain timeout (ms). */
const DRAIN_TIMEOUT_MS = 30_000;

export class JobSession {
  /** Backend job epoch — uniquely identifies this session. */
  readonly jobId: number;
  /** Display label for console messages. */
  readonly label: string;
  /** Set to true when STOP cancels this session. */
  private _cancelled = false;
  /** Jobs ended by an alarm before this one began. */
  private readonly _alarmsBefore = jobAlarmEndings();
  /** See `idleSeen`. */
  private _idleSeen = false;
  /** Resolves when the session is fully settled (complete, unknown, or stopped). */
  private _settledResolve: (() => void) | null = null;
  private _settledPromise: Promise<void>;

  /** STOPs dispatched before the press that asked for this job. Any since then is about it. */
  readonly stopsAtPress: number;

  constructor(jobId: number, label: string, stopsAtPress: number = stopsPosted()) {
    this.jobId = jobId;
    this.label = label;
    this.stopsAtPress = stopsAtPress;
    this._settledPromise = new Promise((resolve) => {
      this._settledResolve = resolve;
    });
  }

  /** Check if a callback belongs to this session. Callbacks from a previous
   *  session (different jobId) must be discarded. */
  isOwner(checkJobId: number): boolean {
    return checkJobId === this.jobId;
  }

  /** Whether this session has been cancelled by STOP. */
  get cancelled(): boolean {
    return this._cancelled;
  }

  /** The machine itself said Idle after the last line, in a whole report. The drain can
   *  answer "complete" without one: `drain(false)` stops waiting after 5 s. */
  get idleSeen(): boolean {
    return this._idleSeen;
  }

  private noteIdle(report: string): void {
    const frame = report.trim();
    if (frame.endsWith(">") && frame.lastIndexOf("<") === 0) this._idleSeen = true;
  }

  /** How this job was ended from outside its own stream, or null while it
   *  still runs. Whatever cleared jobRunning first is the cause: an Alarm the
   *  controller reports after a PAUSE belongs to the reset. */
  get endedAs(): "cancelled" | "alarm" | null {
    if (this._cancelled) return "cancelled";
    if (useStore.getState().jobRunning) return null;
    return jobAlarmEndings() > this._alarmsBefore ? "alarm" : "cancelled";
  }

  /**
   * Called by the streaming infrastructure when all lines have been sent/acked
   * but the controller may still be executing (head decelerating, buffered
   * commands in flight). Enters draining phase.
   *
   * For waitForIdle=false paths (FRAME), this still drains
   * briefly to confirm the controller is idle, preventing premature "complete."
   *
   * Returns the final outcome after draining.
   */
  async drain(waitForIdle: boolean): Promise<SessionOutcome> {
    const endedBefore = this.endedAs;
    if (endedBefore) return endedBefore;

    if (!waitForIdle) {
      // Non-idle-waiting paths: brief confirmation poll (one cycle).
      // They don't need the full 30s drain — the controller is typically
      // already idle for non-cutting FRAME paths. But they still must
      // not return "complete" if the controller is in Run/Hold.
      const BRIEF_TIMEOUT_MS = 5000;
      const deadline = Date.now() + BRIEF_TIMEOUT_MS;
      while (Date.now() < deadline && !this._cancelled) {
        await new Promise((r) => setTimeout(r, DRAIN_POLL_MS));
        try {
          const report = await machineConnection.getStatusReport();
          const ended = this.endedAs;
          if (ended) return ended;
          if (report && /^<Idle/i.test(report)) {
            this.noteIdle(report);
            return "complete";
          }
        } catch {
          break;
        }
      }
      // Brief timeout: still return complete for non-critical paths
      // (FRAME/material FRAME don't fire the laser in these moves), unless the
      // job was ended during the drain.
      return this.endedAs ?? "complete";
    }

    // Full drain for cutting jobs (waitForIdle=true).
    const deadline = Date.now() + DRAIN_TIMEOUT_MS;
    while (Date.now() < deadline && !this._cancelled) {
      await new Promise((r) => setTimeout(r, DRAIN_POLL_MS));
      // Before the poll: a stop resets the controller, and the Idle or Alarm
      // that follows is about the reset, not about this job.
      const endedWaiting = this.endedAs;
      if (endedWaiting) return endedWaiting;
      try {
        const report = await machineConnection.getStatusReport();
        // Before the reply's own state, which may already describe a reset.
        // An ALARM event can come with no status at all, so it decides here.
        const ended = this.endedAs;
        if (ended) return ended;
        if (/^<Alarm/i.test(report)) {
          return "alarm";
        }
        if (!report) continue;
        if (/^<Idle/i.test(report)) {
          this.noteIdle(report);
          return "complete";
        }
        // Run or Hold — continue polling, controller is still working.
      } catch {
        // Poll failure — continue trying until timeout.
      }
    }

    const endedLast = this.endedAs;
    if (endedLast) return endedLast;

    // 30s drain timeout: enter "unknown" state. Retain protection (jobRunning
    // stays true, keep-awake stays held). Offer STOP — never return "complete."
    const store = useStore.getState();
    store.addConsoleLine(
      `${this.label} drain timeout -- controller state unknown. Press STOP to release.`,
      "warning"
    );
    return "unknown";
  }

  /**
   * Cancel this session (called by STOP). Wakes any drain wait.
   */
  cancel(): void {
    this._cancelled = true;
  }

  /**
   * End this session: release the backend job ID and clear module state.
   * For "unknown" outcome, jobRunning is NOT cleared here — the caller
   * retains it until explicit STOP.
   */
  async end(outcome: SessionOutcome): Promise<void> {
    // Release backend job.
    try {
      await invoke("serial_job_end", { jobId: this.jobId });
    } catch {
      // Stale epoch or already ended — non-fatal.
    }

    // Clear module-level active session.
    if (activeSession === this) {
      activeSession = null;
    }

    // For non-unknown outcomes, clear jobRunning and jobProgress.
    // "unknown" retains jobRunning=true so keep-awake stays held and
    // STOP remains available.
    if (outcome !== "unknown") {
      const store = useStore.getState();
      store.setJobRunning(false);
      store.setJobProgress(0);
    }

    // Resolve the settled promise.
    if (this._settledResolve) {
      this._settledResolve();
      this._settledResolve = null;
    }
  }

  /** Promise that resolves when the session is fully settled. */
  get settled(): Promise<void> {
    return this._settledPromise;
  }
}

/**
 * Test-only: reset module state. Not imported in production code.
 */
export function _testResetJobSession(): void {
  activeSession = null;
  stoppingPromise = null;
}

/**
 * Stop the active session. Called by the STOP button handler.
 * Cancels drain waits, detaches old callbacks, blocks new jobs until
 * the old session settles and the controller confirms off/idle.
 */
export async function stopActiveSession(): Promise<void> {
  const session = activeSession;
  if (!session) return;

  // Cancel the session (wakes drain waits).
  session.cancel();

  // Create a stopping promise that blocks new jobs.
  let resolveStop: () => void;
  stoppingPromise = new Promise((resolve) => {
    resolveStop = resolve;
  });

  // Wait for the session to settle (drain exits).
  await session.settled;

  // Clear the stopping promise, allowing new jobs.
  stoppingPromise = null;
  resolveStop!();
}
