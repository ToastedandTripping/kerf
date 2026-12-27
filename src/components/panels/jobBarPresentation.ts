/**
 * jobBarPresentation — PURE presentation helpers for JobActionBar.
 *
 * Nothing here decides whether a control acts: STOP's `disabled` stays
 * `!machineConnected` in the component, START and FRAME keep `startGate`.
 * These functions only derive how that existing state is drawn and worded.
 */
import type { JobGate } from "../../lib/machine/canStartJob";
import type { StopOutcomeView } from "../../lib/machine/stopOutcome";

/** The layer STOP and its outcome line are raised to, above every overlay. */
export { STOP_LAYER_Z } from "../../lib/machine/stopFailsafe";

export type StoredMachineState = "idle" | "run" | "hold" | "alarm" | "door" | "disconnected";

export type StopVariant = "disabled" | "outline" | "solid";

export interface StopPresentation {
  variant: StopVariant;
  style: {
    opacity: number;
    cursor: "pointer" | "not-allowed";
    background: string;
    border: string;
    color: string;
    fontSize: string;
    fontWeight: number;
    flex: string;
    minWidth: string;
    height: string;
  };
}

/** STOP's copy: what Kerf sends (DECISIONS 2026-09-20), advice, then its keys. */
export const STOP_TITLE =
  "Sends a controller reset (0x18). Keep the machine's own emergency stop within reach. Keyboard: Ctrl+. (⌘. on macOS) or Shift+Esc.";

/** Shown while a job runs and the controller reports Door. Names the
 *  reported state word and no cause (DECISIONS 2026-09-05). */
export const DOOR_LINE = "Controller reports Door. STOP ends the job.";

/** One size in every state: STOP takes what the row has left, never under 104px. */
const STOP_SIZE = { flex: "1 1 0%", minWidth: "104px", height: "40px" };

/**
 * The job bar is one height in every state, so the panel above it never shifts and no jog, Home
 * or Fire button can slide under a pointer. Top to bottom: a gap, the slot (the stop's answer,
 * else job progress, else the skipped-layers note, else nothing), a gap, the reason START is
 * refused, the button row. Whatever a part holds wraps or scrolls inside its own height.
 */
export const JOB_BAR = {
  slotGap: 6,
  slot: 78,
  reasonGap: 4,
  reason: 32,
  row: 52,
  /** The skipped-layers note's cap inside the slot. */
  note: 64,
  height: 172,
} as const;

/**
 * STOP is never drawn dimmed while it can act. Dimmed exactly when
 * `!machineConnected` (the component's own `disabled` expression); outline
 * only when connected, no job, idle, status fresh, no motion pending and no
 * stop still pending or unconfirmed; solid otherwise (run covers jog and
 * home, an unknown state stores as alarm). Outline and solid differ in colour
 * only.
 */
export function stopPresentation(s: {
  machineConnected: boolean;
  jobRunning: boolean;
  machineState: StoredMachineState;
  statusStale: boolean;
  motionPending: boolean;
  /** The last stop's outcome is pending or uncertain. */
  stopUncertain: boolean;
}): StopPresentation {
  const type = { fontSize: "var(--text-xl)", fontWeight: 700 };
  const outline = {
    ...type,
    ...STOP_SIZE,
    // Opaque: in a narrow window a dialog's words would show through a clear STOP.
    background: "var(--bg-panel)",
    border: "1px solid var(--danger-text)",
    color: "var(--danger-text)",
  };
  if (!s.machineConnected) {
    return {
      variant: "disabled",
      style: { ...outline, opacity: 0.4, cursor: "not-allowed" },
    };
  }
  const quiet = !s.jobRunning && !s.motionPending && !s.stopUncertain;
  if (quiet && s.machineState === "idle" && !s.statusStale) {
    return { variant: "outline", style: { ...outline, opacity: 1, cursor: "pointer" } };
  }
  return {
    variant: "solid",
    style: {
      ...type,
      opacity: 1,
      cursor: "pointer",
      background: "var(--danger-strong)",
      // The fill alone is under 3:1 against the panel; this edge is not.
      border: "1px solid var(--danger-text)",
      color: "#fff",
      ...STOP_SIZE,
    },
  };
}

export interface MotionButtonLook {
  background: string;
  borderColor: string;
  color: string;
}

const MOTION_LOOK: Record<"start" | "frame" | "neutral", MotionButtonLook> = {
  start: {
    background: "rgba(74,226,138,0.2)",
    borderColor: "rgba(74,226,138,0.5)",
    color: "var(--success)",
  },
  frame: {
    background: "rgba(74,144,226,0.15)",
    borderColor: "var(--accent)",
    color: "var(--accent-text)",
  },
  neutral: {
    background: "transparent",
    borderColor: "var(--border-control)",
    color: "var(--text-secondary)",
  },
};

/** START's and FRAME's colours. While a stop is pending or unconfirmed neither is lit: green
 *  says ready, and nothing beside "Stopping" should. Colour only; what they do is unchanged. */
export function motionButtonLook(
  button: "start" | "frame",
  stopUncertain: boolean
): MotionButtonLook {
  return MOTION_LOOK[stopUncertain ? "neutral" : button];
}

export type StopTone = "pending" | "confirmed" | "uncertain";

/** How much a stop's outcome may claim. A faulted or overdue view claims
 *  nothing, whatever its phase says. */
export function stopOutcomeTone(view: StopOutcomeView): StopTone {
  return view.fault || view.overdue ? "uncertain" : view.phase;
}

/** No sentence says or implies the beam is off (DECISIONS, status-only
 *  evidence): the beam is named only as something to check. */
const STOP_LINES: Record<StopTone, string> = {
  pending:
    "Stopping. Kerf is sending a controller reset. If the laser is still running, press the machine's emergency stop button.",
  confirmed:
    "Stopped. The controller was reset. Kerf can't see the laser itself, so check that it's off.",
  uncertain: "Kerf couldn't confirm the stop. Press the machine's emergency stop button now.",
};

const UNDER_DIALOG_LINE =
  "A file dialog is still open over Kerf. Close it, then check the laser and the machine.";

/** The whole answer as one run of sentences, or "" when there is no stop to report. The job
 *  bar shows it as `stopOutcomeParts` and keeps this as the box's title. */
export function stopOutcomeText(view: StopOutcomeView | null): string {
  if (view === null) return "";
  const line = STOP_LINES[stopOutcomeTone(view)];
  return view.underDialog ? `${line} ${UNDER_DIALOG_LINE}` : line;
}

/** The same answers as drawn: the headline is what to do, or the one word while there is
 *  nothing yet to do, and it is the largest text. The caution is never smaller than the claim. */
const STOP_PARTS: Record<StopTone, { headline: string; detail: string }> = {
  pending: {
    headline: "Stopping",
    detail: "If the laser is still running, press the machine's emergency stop button.",
  },
  confirmed: {
    headline: "Stopped. Check the laser.",
    detail: "The controller was reset. Kerf can't see the laser itself.",
  },
  uncertain: {
    headline: "Press the machine's emergency stop now.",
    detail: "Kerf couldn't confirm the stop.",
  },
};

/** The answer split for the job bar, or null when there is no stop to report. */
export function stopOutcomeParts(
  view: StopOutcomeView | null
): { headline: string; detail: string } | null {
  if (view === null) return null;
  const { headline, detail } = STOP_PARTS[stopOutcomeTone(view)];
  return { headline, detail: view.underDialog ? `${detail} ${UNDER_DIALOG_LINE}` : detail };
}

/** Shown on the reason line while a job runs, for a stop from before that job that was never
 *  confirmed. The slot is the job's by then; the whole answer stays as this line's title. */
export const STOP_BEFORE_JOB_LINE = "Kerf couldn't confirm the stop before this job.";

/**
 * A stop that was already answered, or overdue, when the running job began no longer holds the
 * slot: the job's progress and its Door line do. A stop still waiting keeps it, and so does any
 * stop pressed since the job began (a later episode).
 */
export function stopIsFromBeforeJob(
  view: StopOutcomeView | null,
  jobRunning: boolean,
  episodeAtJobStart: number | null
): boolean {
  if (view === null || !jobRunning || view.episode !== episodeAtJobStart) return false;
  return stopOutcomeTone(view) !== "pending";
}

/** The visible refusal line: the gate's own reason, verbatim, only while no
 *  job runs and the gate refuses. Null renders nothing. */
export function refusalLine(startGate: JobGate, jobRunning: boolean): string | null {
  if (jobRunning || startGate.ok) return null;
  return startGate.reason ?? null;
}

/** Format seconds as M:SS for the compact job timer. */
export function formatTimeMSS(totalSecs: number): string {
  const m = Math.floor(totalSecs / 60);
  const s = totalSecs % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Progress copy. `remaining` is the estimate JobActionBar has always
 * computed, shown only when `jobProgress > 0.01` (the same expression);
 * "about ... left" marks it as an estimate of what remains, not a total.
 */
export function progressText(
  elapsedSecs: number,
  jobProgress: number
): { elapsed: string; remaining: string | null; percent: string } {
  const elapsed = formatTimeMSS(elapsedSecs);
  const remaining =
    jobProgress > 0.01
      ? formatTimeMSS(Math.round((elapsedSecs / jobProgress) * (1 - jobProgress)))
      : null;
  return { elapsed, remaining, percent: `${Math.round(jobProgress * 100)}%` };
}

/** Bar fill. Stale first (the state word is not current): grey. Then alarm
 *  red, hold and door amber (needs attention), otherwise blue. */
export function progressFill(machineState: StoredMachineState, statusStale: boolean): string {
  if (statusStale) return "var(--text-secondary)";
  if (machineState === "alarm") return "var(--danger)";
  if (machineState === "hold" || machineState === "door") return "var(--warning)";
  return "var(--accent)";
}

/** "Not in the G-code: Score (output off), Custom 4 (hidden)", or null. */
export function exclusionCaption(
  excluded: ReadonlyArray<{ name: string; reason: string }>
): string | null {
  if (excluded.length === 0) return null;
  return `Not in the G-code: ${excluded.map((e) => `${e.name} (${e.reason})`).join(", ")}`;
}
