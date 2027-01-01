/**
 * jobStream.ts — shared streaming loop for all G-code sending paths.
 *
 * Extracted from JobActionBar's START handler (the reviewed, tested main loop).
 * The per-line abort protocol is preserved UNCHANGED:
 *   send line -> wait for ok/error/ALARM/banner -> classify -> continue/abort
 *
 * Safety contract:
 * - Every job line carries the owning session's epoch (`jobEpoch`); the
 *   backend admission fence refuses a line from a job that STOP has closed
 *   (RF-15). A refusal is never "complete", never read as a dead port, and
 *   never causes TS to send anything (no stop, no M5, no line), with one
 *   exception: a line refused because the machine is not homed. That job is
 *   still Kerf's own, so it ends as an error does, with the one shared stop.
 *   When an alarm read just before that line is the cause, it ends as an alarm.
 * - Empty response or reset banner = the line was ABORTED, not acked
 * - ALARM = controller locked; no stop is sent. Kerf cannot see the beam
 * - On error/abort, ONE shared stop (`emergencyStop` → native `serial_stop`:
 *   0x18 immediately, no feed hold, no M5, no ack wait, per 2026-09-20) fires
 *   only when jobRunning is still true -- STOP already ran otherwise
 * - The owning JobSession releases jobRunning/jobProgress on every exit path
 *   ("unknown" deliberately retains jobRunning so STOP stays live)
 */

import { Channel } from "@tauri-apps/api/core";
import { useStore } from "../../app/store";
import { endSound } from "../endSound";
import { invokeMachine, stopsPosted } from "./activityLedger";
import { gateReason, type JobGate } from "./canStartJob";
import { linkToken, machineConnection, PERMIT_REFUSED_PREFIX } from "./connection";
import { homeBeforeJob, type HomeOutcome } from "./homeBeforeJob";
import type { JobSession } from "./jobSession";
import {
  bufferedJobLines,
  endJobEvidence,
  noteSpindleSample,
  setLastSentLine,
  startJobEvidence,
} from "./lastSentLine";

/**
 * pauseJob — becomes STOP per DECISIONS.md rulings.
 *
 * "Pause is hold-only, and becomes stop wherever a dark hold has not been
 * observed on hardware." + "Hardware evidence for this program is status-only;
 * optical shutdown cannot be qualified." = hold cannot be qualified = pause is
 * stop.
 *
 * The old feed-hold + Hold:0 poll is deleted. Its Rust side
 * (serial_get_status's try_lock) returned the empty sentinel for as long as
 * the pump held the command lock — it could never succeed during a job. It
 * always timed out at 3s and would have fired 0x9E (the pause re-arm defect).
 */
export async function pauseJob(): Promise<void> {
  const store = useStore.getState();
  store.addConsoleLine(
    "Paused jobs cannot resume until a dark hold is qualified on hardware; the job has been stopped.",
    "warning"
  );

  // Route through the shared stop — same path as STOP button and error abort.
  store.setJobRunning(false);
  await machineConnection.emergencyStop();
}

/**
 * resumeJob — A1 fix: cycle resume only, no M3 re-enable.
 *
 * The old handlePauseResume sent a line-based M3 before resume (to re-enable
 * the laser for $32=0 machines). This is the same F13 hazard — a line command
 * sent into Hold. The spindle-stop-override (0x9E) is a toggle: GRBL restores
 * spindle state on resume automatically. The only realtime byte needed is `~`.
 */
export async function resumeJob(): Promise<void> {
  await machineConnection.cycleResume();
}

export interface StreamJobOptions {
  /** Display label for console messages (e.g. "Job", "Frame", "Material test").
   *  Used directly in messages -- capitalize accordingly. */
  label: string;

  /** When true, wait up to 30s for machine to reach Idle after the last line
   *  acks (head is still decelerating at last-ack time). Every job that burns
   *  passes it; FRAME does not. */
  waitForIdle?: boolean;

  /** B3: job session that owns this stream. REQUIRED (RF-15): its `jobId` is
   *  the epoch every job line carries, so an unfenced job is not type-legal.
   *  The session gates progress/cleanup and handles draining. Callbacks that
   *  don't match the session's jobId are discarded (cross-job safety). */
  session: JobSession;

  /** Home the machine first when it needs it (`homeBeforeJob`). `regate` is the
   *  door's own gate, read on the store as it is when called and with `jobRunning`
   *  taken as false. Without this, nothing is asked and nothing is added. */
  homeFirst?: { regate: () => JobGate };
}

export interface StreamJobResult {
  endState: "complete" | "cancelled" | "aborted" | "alarm" | "error" | "unknown";
  portDisconnected: boolean;
}

/**
 * Stream G-code lines to the machine one at a time with full abort protocol.
 *
 * The caller MUST:
 * - Set jobRunning=true and jobProgress=0 before calling
 * - Handle any caller-specific post-stream work (e.g. status message)
 *
 * This function WILL:
 * - Release the session on every exit path (jobRunning/jobProgress cleared
 *   except for "unknown", which keeps STOP live)
 * - Route error/abort through the one shared stop (`emergencyStop` →
 *   `serial_stop`, 0x18 only) when jobRunning is still true -- STOP's own
 *   path is not duplicated; of the backend's refusals only a lost home does
 * - Tear down the serial port on disconnect detection
 */
/**
 * Get the current streaming mode from localStorage. Defaults to "perLine"
 * per DECISIONS.md pin: `streamingMode` defaults to `perLine`.
 */
export function getStreamingMode(): "perLine" | "buffered" {
  try {
    const mode = localStorage.getItem("streamingMode");
    if (mode === "buffered") return "buffered";
  } catch {
    // localStorage unavailable — non-critical, use default
  }
  return "perLine";
}

/** Why native refused a job line for the machine's home position, or null when the
 *  refusal is about something else. */
function homeRefusalText(reason: string): string | null {
  if (reason.startsWith(`${PERMIT_REFUSED_PREFIX} job-not-homed:`)) {
    return "The machine lost its home position, so Kerf stopped the job. Check it, then press Home.";
  }
  if (reason.startsWith(`${PERMIT_REFUSED_PREFIX} job-homing-unread:`)) {
    return gateReason({ outcome: "unread" });
  }
  return null;
}

/**
 * RF-15 refusal contract. `refused: not-admitted: …` means the job is no longer
 * the backend's (nothing was written). Maps it to `cancelled` and logs the
 * operator message. A `refused:` string unknown to the contract takes the same
 * `cancelled` path, never `complete` or `disconnected`. On `cancelled` the caller
 * must skip every post-loop stop and console line.
 *
 * A line refused for the machine's home position is `aborted`: the job is still
 * admitted and lines the controller already took may be running, so the caller
 * goes on to the one shared stop.
 */
function handleRefusal(reason: string, label: string): "cancelled" | "aborted" {
  const store = useStore.getState();
  const homeRefusal = homeRefusalText(reason);
  if (homeRefusal !== null) {
    store.addConsoleLine(homeRefusal, "error");
    return "aborted";
  }
  // Razor b23 R2: a malformed line is refused by Kerf before it is written;
  // the controller never saw it, so the text must not blame the controller.
  // Native's text carries console advice ("Retype the command…") that means
  // nothing inside a job, so only the cause and the line number are kept.
  const malformed = reason.match(
    /^refused: malformed: (.+?)\. Nothing was sent\..*?(?: \(job line (\d+)\))?$/
  );
  if (malformed) {
    const which = malformed[2] ? `job line ${malformed[2]}` : "a job line";
    store.addConsoleLine(
      `${label} stopped: Kerf refused ${which} before sending it: ${malformed[1]}. Nothing further was sent.`,
      "warning"
    );
    return "cancelled";
  }
  const detailMatch = reason.match(/^refused: not-admitted: (.*)$/);
  const detail = detailMatch ? detailMatch[1] : reason;
  store.addConsoleLine(
    `${label} stopped: the controller is no longer accepting this job's lines (${detail}). Nothing further was sent.`,
    "warning"
  );
  return "cancelled";
}

/** An alarm ended the job. Kerf cannot see the beam, so it asks for a look. */
function alarmText(label: string): string {
  return `${label} stopped: the controller reported an alarm. Check that the laser is off, then Home or Unlock.`;
}

/** An alarm that a stop does not cause. A reset while the head moves is answered with
 *  `ALARM:3`, and one while it homes with `ALARM:6`. */
const OTHER_ALARM = /^ALARM(?!:[36]$)/;

/** A refusal that a stop does not cause: only `not-admitted` follows from one. */
function otherRefusal(reason: string): boolean {
  return (
    reason.startsWith(PERMIT_REFUSED_PREFIX) &&
    !reason.startsWith(`${PERMIT_REFUSED_PREFIX} not-admitted:`)
  );
}

/**
 * Who ended a job, for its sound only. STOP, PAUSE, Disconnect and closing Kerf each
 * dispatch a stop, so one dispatched since the press is a person's, as long as it is
 * read before the job's own.
 */
class EndCause {
  private readonly session: JobSession;
  /** The newest console line as the job began. Every alarm line is written there. */
  private readonly mark = useStore.getState().consoleLines.slice(-1)[0];
  private person = false;
  private other = false;

  constructor(session: JobSession) {
    this.session = session;
  }

  /** Call when the job has ended and before its own stop. */
  read(): void {
    this.person = stopsPosted() !== this.session.stopsAtPress;
    if (this.session.endedAs === "alarm") this.other = true;
  }

  /** Something other than a person's stop went wrong as well. */
  noteOther(): void {
    this.other = true;
  }

  /** A person ended it, and nothing else is known to have gone wrong. */
  byPerson(): boolean {
    if (!this.person || this.other) return false;
    const lines = useStore.getState().consoleLines;
    return !lines
      .slice(lines.lastIndexOf(this.mark) + 1)
      .some((l) => l.type === "error" && OTHER_ALARM.test(l.text.trim()));
  }
}

/** Mirror of Rust `JobEvent` (serde-tagged). */
interface JobEvent {
  type: "progress" | "console" | "status" | "finished";
  lineIndex?: number;
  total?: number;
  text?: string;
  report?: string;
  outcome?: string;
}

/**
 * Stream a G-code job using the buffered (character-counting) pump.
 *
 * Rust refuses unless `laserModeVerified` (the readback-set `grblLaserMode`)
 * is true, and handles RX budget accounting and the full send/read loop. This function creates a Tauri Channel to receive progress
 * events and updates the store accordingly.
 */
async function streamJobBuffered(
  gcode: string,
  opts: StreamJobOptions,
  cause: EndCause
): Promise<StreamJobResult> {
  const store = useStore.getState();
  const session = opts.session;
  const link = linkToken(); // the connection this job runs on
  const sentLines = bufferedJobLines(gcode);

  const channel = new Channel<JobEvent>();

  channel.onmessage = (event: JobEvent) => {
    // B3: discard callbacks that don't belong to this session.
    if (session.cancelled) return;
    const s = useStore.getState();
    switch (event.type) {
      case "progress":
        setLastSentLine(event.lineIndex!, sentLines[event.lineIndex!] ?? "", true);
        if (event.total && event.total > 0) {
          // B3: progress yields a finite sent-lines percentage.
          // 100% does NOT release ownership — draining does that.
          s.setJobProgress((event.lineIndex! + 1) / event.total);
        }
        break;
      case "console":
        if (event.text) {
          const type =
            event.text.startsWith("error:") || event.text.startsWith("ALARM")
              ? ("error" as const)
              : ("info" as const);
          s.addConsoleLine(event.text, type);
        }
        break;
      case "status":
        if (event.report) {
          noteSpindleSample(event.report);
          // Update DRO position from status report (same as connection.ts)
          const m = event.report.match(/[MW]Pos:([-\d.]+),([-\d.]+),([-\d.]+)/);
          if (m) {
            s.setMachinePosition({
              x: parseFloat(m[1]),
              y: parseFloat(m[2]),
              z: parseFloat(m[3]),
            });
          }
        }
        break;
      case "finished":
        // Handled via the invoke return value below
        break;
    }
  };

  // RF-8: default "unknown", never "complete" -- an outcome string no branch
  // recognises must not report a stopped job as finished.
  let endState: StreamJobResult["endState"] = "unknown";
  let portDisconnected = false;
  let refused = false;

  try {
    const outcome = await invokeMachine<string>("serial_stream_job", {
      gcode,
      jobEpoch: session.jobId,
      laserModeVerified: useStore.getState().grblLaserMode,
      channel,
    });

    if (outcome.startsWith(PERMIT_REFUSED_PREFIX)) {
      if (otherRefusal(outcome)) cause.noteOther();
      endState = handleRefusal(outcome, opts.label);
      refused = endState === "cancelled";
    } else if (outcome.startsWith("complete")) {
      endState = "complete";
      // B3: drain through the session (idle-wait and timeout-to-unknown).
      const drainResult = await session.drain(!!opts.waitForIdle);
      if (drainResult === "unknown") {
        // 30s drain timeout: "unknown" state. Session retains protection
        // (jobRunning stays true, keep-awake held). Razor W1: must NOT
        // map to "complete" — that releases protection prematurely.
        endState = "unknown";
      } else if (drainResult === "alarm") {
        endState = "alarm";
        store.addConsoleLine(alarmText(opts.label), "error");
      } else if (drainResult === "cancelled") {
        endState = "cancelled";
        store.addConsoleLine(`${opts.label} cancelled`, "info");
      } else {
        store.addConsoleLine(`${opts.label} complete`, "info");
      }
    } else if (outcome.startsWith("cancelled")) {
      endState = "cancelled";
      store.addConsoleLine(`${opts.label} cancelled`, "info");
    } else if (outcome.startsWith("aborted")) {
      endState = "aborted";
      store.addConsoleLine(`${opts.label} aborted -- machine was reset`, "error");
    } else if (outcome.startsWith("alarm")) {
      endState = "alarm";
      // Its console event is dropped once the job is stopped, so it is read here.
      if (OTHER_ALARM.test(outcome.replace(/^alarm:\s*/, "").trim())) cause.noteOther();
      store.addConsoleLine(alarmText(opts.label), "error");
    } else if (outcome.startsWith("error")) {
      endState = "error";
      store.addConsoleLine(`${opts.label} stopped: ${outcome}`, "error");
    } else if (outcome.startsWith("disconnected")) {
      endState = "error";
      portDisconnected = true;
      store.addConsoleLine(`${opts.label} stopped: ${outcome}`, "error");
      useStore.getState().setMachineConnected(false);
      useStore.getState().setMachineState("disconnected");
    } else {
      // RF-8: explicit final branch; endState stays "unknown".
      store.addConsoleLine(
        `${opts.label} ended with an unrecognised result (${outcome}); controller state unknown`,
        "warning"
      );
    }
  } catch (e) {
    const msg = String(e);
    if (msg.startsWith(PERMIT_REFUSED_PREFIX)) {
      // Checked BEFORE the disconnected test: the refusal text can contain
      // "phase=disconnected", which is not a dead port.
      if (otherRefusal(msg)) cause.noteOther();
      endState = handleRefusal(msg, opts.label);
      refused = endState === "cancelled";
    } else {
      endState = "error";
      store.addConsoleLine(`${opts.label} failed: ${msg}`, "error");
      if (msg.includes("disconnected") || msg.includes("Not connected")) {
        portDisconnected = true;
        useStore.getState().setMachineConnected(false);
        useStore.getState().setMachineState("disconnected");
      }
    }
  }

  cause.read();

  // Safety: on non-complete, non-alarm outcomes, route through one shared
  // emergencyStop (B1's native stop). ALARM excluded: GRBL is already locked.
  // SKIPPED when jobRunning is already false (STOP already ran), and ALWAYS
  // skipped on a refusal that ended as cancelled: the backend has already reset
  // the controller or handed it to another admission, and a stop sent on an
  // epoch mismatch could reset a job that is not this producer's.
  if (
    !refused &&
    endState !== "complete" &&
    endState !== "alarm" &&
    useStore.getState().jobRunning
  ) {
    try {
      await machineConnection.emergencyStop();
    } catch {
      /* port may be gone */
    }
  }

  endJobEvidence(opts.label); // E3: buffered job end
  // B3: the session handles cleanup.
  await session.end(endState);
  endSound(opts.label, endState, cause.byPerson(), session.idleSeen);

  if (portDisconnected) {
    try {
      await machineConnection.disconnect(link);
    } catch {
      /* port already gone */
    }
  }

  return { endState, portDisconnected };
}

/**
 * End a job whose homing did not come out "ready": no program line was sent. Only a
 * lost port gets the one shared stop, because the head may still be moving, and then
 * the same teardown as a port lost in the middle of a job. A store listener that
 * throws costs neither the stop nor the end of the session.
 */
async function endUnstartedJob(
  home: Exclude<HomeOutcome, "ready">,
  session: JobSession,
  link: number,
  cause: EndCause
): Promise<StreamJobResult> {
  cause.read();
  let endState: StreamJobResult["endState"] = "error";
  if (home === "stopped") endState = session.endedAs ?? "cancelled";
  if (home === "alarm" || home === "locked") endState = "alarm";

  const portDisconnected = home === "noAnswer";
  if (portDisconnected) {
    // Each write lands before its listeners are told.
    for (const write of [
      () => useStore.getState().setMachineConnected(false),
      () => useStore.getState().setMachineState("disconnected"),
    ]) {
      try {
        write();
      } catch (e) {
        console.error("A store listener failed:", e);
      }
    }
    if (useStore.getState().jobRunning) {
      try {
        await machineConnection.emergencyStop();
      } catch {
        /* port may be gone */
      }
    }
  }

  await session.end(endState);
  endSound(session.label, endState, cause.byPerson(), session.idleSeen);

  if (portDisconnected) {
    try {
      await machineConnection.disconnect(link);
    } catch {
      /* port already gone */
    }
  }

  return { endState, portDisconnected };
}

export async function streamJob(gcode: string, opts: StreamJobOptions): Promise<StreamJobResult> {
  const cause = new EndCause(opts.session);
  if (opts.homeFirst) {
    const link = linkToken(); // the connection this job homes on
    const home = await homeBeforeJob(opts.session, opts.homeFirst.regate);
    if (home !== "ready") return endUnstartedJob(home, opts.session, link, cause);
  }

  // Mode dispatch: "buffered" routes to the Rust character-counting pump;
  // "perLine" (default) uses the existing TS per-line loop.
  startJobEvidence();
  const mode = getStreamingMode();
  if (mode === "buffered") {
    return streamJobBuffered(gcode, opts, cause);
  }

  // -- Per-line path --

  // Capture action creators (stable refs) at the start; read volatile state
  // fresh via useStore.getState() inside the loop.
  const store = useStore.getState();

  const lines = gcode.split("\n").filter((l) => l.trim() && !l.startsWith(";"));

  const session = opts.session;
  const link = linkToken(); // the connection this job runs on
  let endState: StreamJobResult["endState"] = "complete";
  let portDisconnected = false;
  let refused = false;
  let told = false; // the refusal's own words already say how the job ended

  // -- Per-line protocol (F13/F17 -- unchanged from JobActionBar) --

  for (let i = 0; i < lines.length; i++) {
    // Wait while paused. The wait ALSO exits when jobRunning goes false
    // (STOP-while-PAUSED): emergencyStop's re-poll may write a fresh
    // non-hold state, or the state may stay "hold" if the re-poll got
    // nothing -- either way the loop must un-park.
    while (useStore.getState().machineState === "hold" && useStore.getState().jobRunning) {
      await new Promise((r) => setTimeout(r, 100));
    }

    // Cancel check -- sits AFTER the hold-wait so every exit flows through
    // the wait before any send; a stray post-reset line can never fire.
    if (!useStore.getState().jobRunning) {
      // An ALARM that came as debris with an earlier line's reply ends the job
      // here too; the post-loop branch says so.
      if (session.endedAs === "alarm") {
        endState = "alarm";
        break;
      }
      store.addConsoleLine(`${opts.label} cancelled`, "error");
      endState = "cancelled";
      break;
    }

    setLastSentLine(i, lines[i]);
    const responses = await machineConnection.send(lines[i], { jobEpoch: session.jobId });

    // RF-15: a backend refusal is checked FIRST, before any other
    // classification. Nothing further is sent for this job.
    const refusal = responses.find((r) => r.startsWith(PERMIT_REFUSED_PREFIX));
    if (refusal !== undefined) {
      told = true;
      if (otherRefusal(refusal)) cause.noteOther();
      // An alarm that came with the refusal ended the job, and is why the line
      // was refused. As with any alarm the controller is locked: no stop.
      if (session.endedAs === "alarm") {
        endState = "alarm";
        break;
      }
      endState = handleRefusal(refusal, opts.label);
      refused = endState === "cancelled";
      break;
    }

    store.setJobProgress((i + 1) / lines.length);

    // F13/F17: empty response or reset banner = the line was ABORTED, not
    // acked; advancing would desync ack attribution.
    if (responses.length === 0 || responses.some((r) => r.startsWith("Grbl "))) {
      store.addConsoleLine(`${opts.label} aborted -- machine was reset mid-line`, "error");
      endState = "aborted";
      break;
    }

    // ALARM = controller locked. Kerf cannot see the beam.
    // NO M5+reset volley: GRBL is locked; the volley earns error:9.
    if (responses.some((r) => r.startsWith("ALARM"))) {
      endState = "alarm";
      break;
    }

    // error:N -- stop with safety volley (handled in post-loop).
    if (responses.some((r) => r.startsWith("error:"))) {
      store.addConsoleLine(`${opts.label} stopped due to error`, "error");
      endState = "error";
      // Detect disconnect
      if (responses.some((r) => r === "error:disconnected")) {
        useStore.getState().setMachineConnected(false);
        useStore.getState().setMachineState("disconnected");
        portDisconnected = true;
      }
      break;
    }
  }

  // -- Post-loop handling --
  cause.read();
  if (refused) {
    // RF-15: handleRefusal already logged the only message; no stop, no
    // "aborted"/"cancelled"/"complete" line.
  } else if (endState === "complete") {
    // B3: drain through the session.
    const drainResult = await session.drain(!!opts.waitForIdle);
    cause.read();
    if (drainResult === "unknown") {
      // Drain timeout: session retains protection; don't announce complete.
      // Razor W1: must map to "unknown", not leave as "complete".
      endState = "unknown";
    } else if (drainResult === "alarm") {
      endState = "alarm";
      store.addConsoleLine(alarmText(opts.label), "error");
    } else if (drainResult === "cancelled") {
      endState = "cancelled";
      store.addConsoleLine(`${opts.label} cancelled`, "info");
    } else {
      store.addConsoleLine(`${opts.label} complete`, "info");
    }
  } else if (endState === "alarm") {
    store.addConsoleLine(alarmText(opts.label), "error");
  } else {
    // Safety: route through one shared emergencyStop (B1's native stop).
    // SKIPPED when jobRunning is already false — STOP already ran.
    if (useStore.getState().jobRunning) {
      try {
        await machineConnection.emergencyStop();
      } catch {
        /* port may be gone */
      }
    }
    // A cancelled job already said "cancelled" in the loop.
    if (endState !== "cancelled" && !told) store.addConsoleLine(`${opts.label} aborted`, "error");
  }

  endJobEvidence(opts.label); // E3: per-line job end
  // B3: the session handles cleanup.
  await session.end(endState);
  endSound(opts.label, endState, cause.byPerson(), session.idleSeen);

  // Tear down the serial port on disconnect so a subsequent reconnect
  // (which now sends 0x18) doesn't fail with "port busy". Runs AFTER the
  // shared stop above so the reset has already been attempted before teardown.
  if (portDisconnected) {
    try {
      await machineConnection.disconnect(link);
    } catch {
      /* port already gone */
    }
  }

  return { endState, portDisconnected };
}
