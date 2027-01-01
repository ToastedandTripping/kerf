/**
 * homeBeforeJob.ts -- homing as the first act of a job.
 *
 * A job that must start from a homed machine homes inside its own session: `M5`,
 * its answer, `$H`, its answer, a fresh report that says homed, and the door's own
 * gate a second time. Only "ready" lets a program line out. Every doubt is one of
 * the other outcomes, and `streamJob` then ends the session with nothing sent.
 *
 * - Homed, and whether this machine homes at all, are read from the report just
 *   received, never from the store: the store's copy can be old.
 * - "Ended" (STOP, PAUSE, Disconnect, an alarm that ended the job, a new
 *   connection) is looked at before every reply. A stop answered with `ALARM:6` is
 *   a stop, not a failed homing. One exception: an alarm that came with native's
 *   refusal to home out of the lock leaves the outcome `locked`.
 * - Both lines carry the job's number, so native refuses them once a STOP has
 *   closed the job.
 * - `M5` is a command, not evidence about the beam.
 * - Nothing here stops the machine, and nothing here cuts a homing short.
 * - Nothing here throws: a fault is "not ready", and the notice always comes down.
 */

import { stopsPosted } from "./activityLedger";
import { useStore } from "../../app/store";
import { gateReason, type JobGate } from "./canStartJob";
import { linkToken, machineConnection, PERMIT_REFUSED_PREFIX } from "./connection";
import type { JobSession } from "./jobSession";
import type { GrblSnapshot } from "./machineStatus";

/**
 * - `ready`: the program may be sent.
 * - `stopped`: the job was ended, the controller restarted, or native refused the
 *   line. `LastHoming.stoppedBy` says which.
 * - `alarm`: the controller answered with an alarm.
 * - `locked`: native will not home out of this lock.
 * - `refused`: the controller answered with an error.
 * - `noAnswer`: the port was lost with a line out, so the head may still be moving.
 * - `notReady`: no report said what had to be true, or something in Kerf failed.
 * - `unread`: Kerf has not read whether this machine homes.
 * - `gate`: the door's own gate refused.
 */
export type HomeOutcome =
  | "ready"
  | "stopped"
  | "alarm"
  | "locked"
  | "refused"
  | "noAnswer"
  | "notReady"
  | "unread"
  | "gate";

const REPORT_EVERY_MS = 200;
const FIRST_REPORT_MS = 2000;
const HOMED_REPORT_MS = 5000;

/** What the job has to do first, from a report just read. A missing field is unread. */
export function homingNeed(report: GrblSnapshot): "none" | "home" | "unread" {
  if (report.homed === true) return "none";
  if (report.homing === "off") return "none";
  if (report.homing === "on") return "home";
  return "unread";
}

/** The head has stopped at home. A field that is missing vouches for nothing. */
function isHomeAndStill(report: GrblSnapshot): boolean {
  return report.state === "idle" && report.homed === true && report.motionPending === false;
}

// ---- The notice: a job is homing now, and how the last one that did not start ended ----

export interface HomingNotice {
  /** The job's label, e.g. "Job" or "Frame". */
  readonly label: string;
}

/**
 * - `person`: STOP, PAUSE or Disconnect.
 * - `restart`: the controller restarted by itself while a line waited.
 * - `other`: a new connection, an alarm event, or native refused the line.
 */
export type StoppedBy = "person" | "restart" | "other";

export interface LastHoming {
  /** The job's label, e.g. "Job" or "Frame". */
  readonly label: string;
  readonly outcome: Exclude<HomeOutcome, "ready">;
  /** Set when the outcome is `stopped`, null otherwise. */
  readonly stoppedBy: StoppedBy | null;
  /** What the door's gate said, when the outcome is `gate`. */
  readonly reason?: string;
  /** That reason is `jobChanged`'s: what happened, not how things are now. */
  readonly changed?: true;
}

let homingNotice: HomingNotice | null = null;
let lastHoming: LastHoming | null = null;
const homingNoticeListeners = new Set<() => void>();

/** useSyncExternalStore subscribe for the homing notice and the last homing. */
export function subscribeHomingNotice(cb: () => void): () => void {
  homingNoticeListeners.add(cb);
  return () => {
    homingNoticeListeners.delete(cb);
  };
}

/** useSyncExternalStore snapshot: set while a job homes, null otherwise. */
export function getHomingNotice(): HomingNotice | null {
  return homingNotice;
}

/** useSyncExternalStore snapshot: why the last job that asked to home first was not
 *  started. Null from the next such job on, and when that one starts. */
export function getLastHoming(): LastHoming | null {
  return lastHoming;
}

/** One listener's fault is not the others', nor the job's. */
function tellListeners(): void {
  for (const cb of homingNoticeListeners) {
    try {
      cb();
    } catch (e) {
      console.error("A homing notice listener failed:", e);
    }
  }
}

function setHomingNotice(next: HomingNotice | null): void {
  if (next === homingNotice) return;
  homingNotice = next;
  tellListeners();
}

function setLastHoming(next: LastHoming | null): void {
  if (next === lastHoming) return;
  lastHoming = next;
  tellListeners();
}

/** The machine was homed or connected since, or the gate no longer says what it said then, so why
 *  the last job was not started is history. */
export function forgetLastHoming(): void {
  setLastHoming(null);
}

/** Test-only: back to the state at load. */
export function _testResetHoming(): void {
  homingNotice = null;
  lastHoming = null;
  homingNoticeListeners.clear();
}

// ---- The steps ----

/** A gate that cannot answer refuses. */
function judge(regate: () => JobGate): JobGate {
  try {
    const gate = regate() as JobGate | undefined;
    return gate?.ok === true ? gate : { ok: false, reason: gate?.reason, changed: gate?.changed };
  } catch (e) {
    console.error("The job's gate failed:", e);
    return { ok: false };
  }
}

/** Ask for a report until one is wanted, or `limitMs` has passed (null). */
async function waitForReport(
  limitMs: number,
  wanted: (report: GrblSnapshot) => boolean,
  ended: () => boolean
): Promise<GrblSnapshot | "ended" | null> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const report = await machineConnection.readStatusNow();
    if (ended()) return "ended";
    if (report && wanted(report)) return report;
    if (Date.now() + REPORT_EVERY_MS > deadline) return null;
    await new Promise((r) => setTimeout(r, REPORT_EVERY_MS));
    if (ended()) return "ended";
  }
}

/** How one step came out. `restarted` leaves this module as `stopped`. */
type Step = Exclude<HomeOutcome, "ready"> | "restarted" | "ok";

/** What a reply means. `lockedIsFine`: `error:9` is all a locked controller says
 *  to any line but `$H` and `$X`. */
function readReply(reply: string[], lockedIsFine: boolean): Step {
  const refusal = reply.find((r) => r.startsWith(PERMIT_REFUSED_PREFIX));
  if (refusal !== undefined) {
    return refusal.startsWith(`${PERMIT_REFUSED_PREFIX} job-locked`) ? "locked" : "stopped";
  }
  if (reply.length === 0 || reply.some((r) => r.startsWith("Grbl "))) return "restarted";
  if (reply.some((r) => r.startsWith("ALARM"))) return "alarm";
  if (reply.includes("error:disconnected")) return "noAnswer";
  const error = reply.find((r) => r.startsWith("error:"));
  if (error !== undefined) return lockedIsFine && error === "error:9" ? "ok" : "refused";
  return reply.includes("ok") ? "ok" : "notReady";
}

/** `send` answers for a lost port, but a store listener that throws there makes it reject
 *  instead. The head may still be moving then, so the port itself is asked. */
async function portLost(): Promise<boolean> {
  try {
    await machineConnection.getStatusReport();
    return false;
  } catch {
    return true;
  }
}

/** Laser off, home, and a report that says so. */
async function home(session: JobSession, first: GrblSnapshot, ended: () => boolean): Promise<Step> {
  async function act(line: string, lockedIsFine: boolean): Promise<Step> {
    if (ended()) return "stopped";
    let reply: string[];
    try {
      reply = await machineConnection.send(line, { jobEpoch: session.jobId });
    } catch (e) {
      if (ended() || !(await portLost())) throw e;
      console.error("The port was lost while homing:", e);
      return ended() ? "stopped" : "noAnswer";
    }
    // The alarm behind the lock can come with the refusal, and it ends the job. The
    // answer is still the lock, unless the person stopped the job as well.
    const alarmAlone = session.endedAs === "alarm" && stopsPosted() === session.stopsAtPress;
    if (alarmAlone && readReply(reply, lockedIsFine) === "locked") return "locked";
    if (ended()) return "stopped";
    return readReply(reply, lockedIsFine);
  }

  const off = await act("M5", first.state === "alarm");
  if (off !== "ok") return off;
  const homed = await act("$H", false);
  if (homed !== "ok") return homed;

  const report = await waitForReport(HOMED_REPORT_MS, isHomeAndStill, ended);
  if (report === "ended") return "stopped";
  return report === null ? "notReady" : "ok";
}

/**
 * Bring the machine to where the job may start. `regate` is the door's own gate on
 * the store as it is when called, with `jobRunning` taken as false, because this job
 * set it.
 *
 * The caller must send the first program line without awaiting anything after
 * "ready".
 */
export async function homeBeforeJob(
  session: JobSession,
  regate: () => JobGate
): Promise<HomeOutcome> {
  const link = linkToken();
  // From the press: a STOP while the job was being opened found no session to cancel.
  const stops = session.stopsAtPress;
  const ended = () => session.endedAs !== null || linkToken() !== link || stopsPosted() !== stops;

  const stoppedBy = (restarted: boolean): StoppedBy => {
    if (session.endedAs === "alarm") return "other";
    if (session.endedAs === "cancelled" || stopsPosted() !== stops) return "person";
    return restarted ? "restart" : "other";
  };
  /** Not started: leave the reason where the doors can read it. */
  const fail = (step: Exclude<Step, "ok">, refused?: JobGate): HomeOutcome => {
    const outcome = step === "restarted" ? "stopped" : step;
    const last: LastHoming = {
      label: session.label,
      outcome,
      stoppedBy: outcome === "stopped" ? stoppedBy(step === "restarted") : null,
      ...(refused?.reason === undefined ? {} : { reason: refused.reason }),
      ...(refused?.changed ? { changed: true as const } : {}),
    };
    setLastHoming(last);
    const why = gateReason(last);
    if (why !== null) {
      try {
        useStore.getState().addConsoleLine(`The job was not started: ${why}`, "error");
      } catch (e) {
        console.error("A store listener failed:", e);
      }
    }
    return outcome;
  };

  try {
    setLastHoming(null);
    if (ended()) return fail("stopped");
    const first = await waitForReport(FIRST_REPORT_MS, () => true, ended);
    if (first === "ended") return fail("stopped");
    // No answer is neither "homed" nor "no homing here".
    if (first === null) return fail("notReady");

    // Before anything moves.
    const before = judge(regate);
    if (!before.ok) return fail("gate", before);
    const need = homingNeed(first);
    if (need === "unread") return fail("unread");

    if (need === "home") {
      setHomingNotice({ label: session.label });
      const homed = await home(session, first, ended);
      if (homed !== "ok") return fail(homed);
      // Down before the last look, so no listener runs after it.
      setHomingNotice(null);
    }

    const gate = judge(regate);
    if (!gate.ok) return fail("gate", gate);
    if (gate.homesFirst) return fail("notReady");
    // Last: nothing is awaited between this and the first program line.
    if (ended()) return fail("stopped");
    return "ready";
  } catch (e) {
    console.error("Homing before the job failed:", e);
    return fail(ended() ? "stopped" : "notReady");
  } finally {
    setHomingNotice(null);
  }
}
