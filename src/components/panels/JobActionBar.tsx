/**
 * JobActionBar — pinned-bottom START / FRAME / PAUSE / STOP + progress.
 *
 * Extracted from MachinePanel.tsx as a unit. Handlers are VERBATIM moves —
 * no logic changes. Laser-safety contract is identical to MachinePanel's
 * original implementation. STOP's handler is the shared `operatorStop`.
 *
 * STOP and its outcome line are raised to STOP_LAYER_Z so no overlay covers
 * them. No ancestor of either may create a stacking context (stopLayer.test.ts).
 *
 * No button in the row changes place or size with the machine's state, so none
 * can arrive under a pointer that was on another. The bar itself is one height
 * in every state (JOB_BAR), so nothing in the panel above it moves either.
 *
 * Error-185 audit — every useStore call reads a scalar, whole-object, or
 * stable function reference. NO object/array literals are returned from any
 * selector. The canStartJob gate receives individual scalars (same pattern
 * as MachinePanel's existing IIFE). useStore.getState() is used inside
 * handlers (call-time access, safe).
 */

import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import { useStore, type AppState } from "../../app/store";
import { announce } from "../../lib/a11y/announce";
import { operatorStop } from "../../lib/machine/operatorStop";
import {
  canStartJob,
  frameTargets,
  gateReason,
  jobChanged,
  runUpPastFrame,
  standingReason,
  type JobGate,
} from "../../lib/machine/canStartJob";
import {
  forgetLastHoming,
  getHomingNotice,
  getLastHoming,
  subscribeHomingNotice,
  type HomingNotice,
  type LastHoming,
} from "../../lib/machine/homeBeforeJob";
import { streamJob, pauseJob, resumeJob } from "../../lib/machine/jobStream";
import { takeStartHold } from "../ui/startHold";
import { beginJobSession } from "../../lib/machine/jobSession";
import { formatTime } from "../../lib/constants";
import { excludedLayers } from "../../lib/layerContents";
import {
  DOOR_LINE,
  HOMES_FIRST_LINE,
  HOMING_SLOW_MS,
  JOB_BAR,
  STOP_BEFORE_JOB_LINE,
  STOP_LAYER_Z,
  STOP_TITLE,
  exclusionCaption,
  homingLine,
  homingParts,
  motionButtonLook,
  notStartedWords,
  progressFill,
  progressText,
  refusalLine,
  stopIsFromBeforeJob,
  stopOutcomeParts,
  stopOutcomeText,
  stopOutcomeTone,
  stopPresentation,
  type StopTone,
} from "./jobBarPresentation";
import { usePressGuard } from "./usePressGuard";
import { usePauseResumePress } from "./usePauseResumePress";

const px = (n: number) => `${n}px`;

/** The slot's height. The stop's answer fills it; with no answer it holds job progress or the
 *  skipped-layers note, and whatever comes or goes there moves nothing. */
const STOP_SLOT_HEIGHT = px(JOB_BAR.slot);

/** Each answer has its own lightness and its own mark, so none is told from another by hue
 *  alone. The fill is opaque (a dialog may be behind it). Every tone sets the same style keys,
 *  and the box and its words sit in the same place in all three. */
const STOP_TONE_LOOK: Record<
  StopTone,
  { base: string; tint: string; text: string; borderColor: string; edge: string }
> = {
  pending: {
    base: "var(--bg-panel)",
    tint: "var(--warning-bg)",
    text: "var(--text-primary)",
    borderColor: "var(--warning-border)",
    edge: "none",
  },
  // The one light surface in the sidebar: at that moment the machine's own button matters most.
  uncertain: {
    base: "var(--text-primary)",
    tint: "transparent",
    text: "var(--bg-app)",
    borderColor: "var(--text-primary) var(--text-primary) var(--text-primary) var(--danger-strong)",
    edge: "inset 3px 0 0 var(--danger-strong)",
  },
  confirmed: {
    base: "var(--bg-input)",
    tint: "transparent",
    text: "var(--text-primary)",
    borderColor: "var(--border-control)",
    edge: "none",
  },
};

/** The answer's mark, 18px square in every tone: three dots while pending, a solid warning
 *  triangle when unconfirmed, a hollow ring when confirmed. Never a tick: a tick says safe. */
function StopMark({ tone }: { tone: StopTone }) {
  return (
    <span
      aria-hidden="true"
      data-stop-mark={tone}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexShrink: 0,
        width: "18px",
        height: "18px",
      }}
    >
      {tone === "pending" &&
        [0, 1, 2].map((i) => (
          <span
            key={i}
            style={{
              width: "4px",
              height: "4px",
              borderRadius: "50%",
              background: "var(--warning)",
            }}
          />
        ))}
      {tone === "uncertain" && (
        <svg width="18" height="18" viewBox="0 0 18 18">
          <path d="M9 1.5 17.5 16.5H0.5Z" style={{ fill: "var(--danger-strong)" }} />
          <rect x="8" y="6.5" width="2" height="5.5" style={{ fill: "var(--text-primary)" }} />
          <circle cx="9" cy="14" r="1.1" style={{ fill: "var(--text-primary)" }} />
        </svg>
      )}
      {tone === "confirmed" && (
        <span
          style={{
            width: "18px",
            height: "18px",
            borderRadius: "50%",
            border: "2px solid var(--text-secondary)",
          }}
        />
      )}
    </span>
  );
}

/** START, FRAME and PAUSE: fixed widths, so a wider font cannot take room from STOP. */
const SMALL_BUTTON = {
  height: "32px",
  padding: 0,
  whiteSpace: "nowrap",
  borderRadius: "var(--radius-sm)",
  borderWidth: "1px",
  borderStyle: "solid",
  fontSize: "11px",
} as const;

/**
 * A door's second look, on the store as it is then. What burns must be the result that was judged
 * at the press, so that is compared before the gate runs: Generate works while the machine homes,
 * and the gate alone would pass its new result while the old lines go out.
 */
function regateFor(judged: NonNullable<AppState["gcodeResult"]>, button: string): () => JobGate {
  return () => {
    const now = useStore.getState();
    if (now.gcodeResult !== judged || now.gcodeStale) return jobChanged(button);
    // This job set the flag itself.
    return canStartJob({ ...now, jobRunning: false });
  };
}

/** The job that was not started and has been announced, so a bar drawn anew does not repeat it. */
let toldAbout: LastHoming | null = null;

export function JobActionBar() {
  // --- Scalar / stable-ref selectors only (Error-185 safe) ---
  const machineConnected = useStore((s) => s.machineConnected);
  const machineState = useStore((s) => s.machineState);
  const jobRunning = useStore((s) => s.jobRunning);
  const setJobRunning = useStore((s) => s.setJobRunning);
  const setJobProgress = useStore((s) => s.setJobProgress);
  const jobProgress = useStore((s) => s.jobProgress);
  const addConsoleLine = useStore((s) => s.addConsoleLine);
  const setStatusMessage = useStore((s) => s.setStatusMessage);
  const gcodeResult = useStore((s) => s.gcodeResult); // whole-object ref (stable unless replaced)
  const gcodeStale = useStore((s) => s.gcodeStale);
  const workspaceWidth = useStore((s) => s.workspaceWidth);
  const workspaceHeight = useStore((s) => s.workspaceHeight);
  const originTop = useStore((s) => s.originTop);
  const workspaceVerified = useStore((s) => s.workspaceVerified);
  const powerScaleUnread = useStore((s) => s.powerScaleUnread);
  const grblLaserMode = useStore((s) => s.grblLaserMode);
  const statusStale = useStore((s) => s.statusStale);
  const workCoordOffset = useStore((s) => s.workCoordOffset); // whole-object ref (replaced on change)
  const trustUnitsMm = useStore((s) => s.trustUnitsMm);
  const originQuestion = useStore((s) => s.originQuestion);
  const originMemory = useStore((s) => s.originMemory); // whole-object ref (replaced on change)
  const layers = useStore((s) => s.layers); // whole-array ref (stable unless replaced)
  const objects = useStore((s) => s.objects); // whole-array ref (stable unless replaced)
  const motionPending = useStore((s) => s.motionPending);
  const homingSetting = useStore((s) => s.homingSetting);
  const trustHomed = useStore((s) => s.trustHomed);
  const resetLock = useStore((s) => s.resetLock);
  const stopOutcome = useStore((s) => s.stopOutcome); // whole-object ref (replaced on change)

  // A job is homing, and why the last one was not started. Both are held objects, replaced on
  // change. The notice outlasts a STOP until `$H` is answered, so it counts only while the job
  // flag is up, which STOP, PAUSE and Disconnect take down at once.
  const homingNotice = useSyncExternalStore(subscribeHomingNotice, getHomingNotice);
  const lastHoming = useSyncExternalStore(subscribeHomingNotice, getLastHoming);
  const homing = jobRunning ? homingNotice : null;
  const [slowHoming, setSlowHoming] = useState<HomingNotice | null>(null);

  useEffect(() => {
    if (homing === null) return;
    const say = (slow: boolean) => {
      const { headline, detail } = homingParts(homing.label, slow);
      announce(`${headline}. ${detail}`);
    };
    say(false);
    const timer = setTimeout(() => {
      setSlowHoming(homing);
      say(true);
    }, HOMING_SLOW_MS);
    return () => clearTimeout(timer);
  }, [homing]);

  // Said once here, so the line itself is not a live region. It goes with a new connection or a
  // good home; the next job takes it down by itself.
  useEffect(() => {
    if (lastHoming === null) return;
    if (toldAbout !== lastHoming) {
      toldAbout = lastHoming;
      const words = notStartedWords(lastHoming);
      const urgent = lastHoming.outcome === "alarm" || lastHoming.outcome === "noAnswer";
      if (words !== null) announce(words, { now: urgent });
      // The line above START may have room for a part of it only. `homeBeforeJob` prints the
      // gate's own reasons itself.
      if (words !== null && gateReason(lastHoming) === null) {
        try {
          useStore.getState().addConsoleLine(words, "error");
        } catch (e) {
          console.error("A store listener failed:", e);
        }
      }
    }
    return useStore.subscribe((now, before) => {
      const homed = now.trustHomed && !before.trustHomed;
      const connected = now.machineConnected && !before.machineConnected;
      if (homed || connected) forgetLastHoming();
    });
  }, [lastHoming]);

  // Elapsed-time timer (moved verbatim from MachinePanel). The time a job homes is not counted:
  // the time left is worked out from it.
  const jobStartTimeRef = useRef<number>(0);
  const [elapsedSecs, setElapsedSecs] = useState(0);
  const timing = jobRunning && homing === null;

  useEffect(() => {
    if (timing) {
      if (jobStartTimeRef.current === 0) jobStartTimeRef.current = Date.now();
      const timer = setInterval(() => {
        setElapsedSecs(Math.floor((Date.now() - jobStartTimeRef.current) / 1000));
      }, 1000);
      return () => clearInterval(timer);
    } else {
      jobStartTimeRef.current = 0;
      setElapsedSecs(0);
    }
  }, [timing]);

  // --- Handlers (verbatim from MachinePanel — logic unchanged) ---

  /** `accepted` is the press guard's answer for this click (usePressGuard). */
  async function handleStartJob(e: React.MouseEvent, accepted: boolean) {
    // A number box that threw away an entry on this press holds START back once. Read before
    // the guard's answer, so that a second click the guard drops still says why.
    const held = takeStartHold(e.detail);
    if (held) {
      setStatusMessage(held);
      return;
    }
    if (!accepted) return;
    // F15: pure pre-flight gate — bounds come from gcodeResult.moves (the true
    // machine-frame extents), not rotation-blind object AABBs.
    const gate = canStartJob(useStore.getState());
    if (!gate.ok) {
      addConsoleLine(gate.reason!, "error");
      return;
    }
    const job = useStore.getState().gcodeResult!;

    // B3: acquire a job session before streaming.
    const session = await beginJobSession("Job");
    if (!session) return; // blocked by active/stopping session

    setJobRunning(true);
    setJobProgress(0);
    addConsoleLine("Sending job...", "info");

    const result = await streamJob(job.gcode, {
      label: "Job",
      waitForIdle: true,
      session,
      homeFirst: { regate: regateFor(job, "START") },
    });

    if (result.endState === "complete") {
      setStatusMessage(`Job complete -- ${formatTime(job.estimatedTimeSecs)}`);
    }
  }

  /** `press` is what this click was found to be (usePauseResumePress). */
  async function handlePauseResume(press: "stop" | "resume") {
    if (press === "resume") {
      // A1 fix: cycle resume only (realtime byte `~`). No M3 re-enable —
      // that's a line command into Hold (F13 hazard). GRBL restores spindle
      // state automatically when the spindle-stop-override toggle is released
      // by the resume.
      await resumeJob();
    } else {
      // A1 fix: feed hold + spindle-stop-override (realtime bytes only).
      // No M5 line — that's the F13 deadlock (line command queued in Hold,
      // never executed, beam stays on).
      await pauseJob();
    }
  }

  async function handleFrame() {
    // Machine-frame moves extents — the old design->machine Y-flip
    // is deliberately DELETED, not ported: moves[] is already
    // machine-frame, flipping again would trace a mirrored rect.
    // S1: the same admission START uses (no ext — main FRAME traces the
    // design's gcodeResult, so gcodeStale applies). Reason printed verbatim.
    const gate = canStartJob(useStore.getState());
    if (!gate.ok) {
      addConsoleLine(gate.reason!, "error");
      return;
    }
    const job = useStore.getState().gcodeResult!;
    const moves = job.moves;
    const targets = frameTargets(moves);
    if (!targets) {
      addConsoleLine("Nothing to cut -- no moves in the generated G-code", "error");
      return;
    }

    // Build M5-bracketed G0 program — F16 safety: M5 clears any stale M3
    // before framing so bare G0 moves can't trace-cut; belt-and-suspenders
    // M5 after the final frame move.
    const frameLines: string[] = ["M5"];
    for (const t of targets) {
      frameLines.push(`G0 X${t.x.toFixed(3)} Y${t.y.toFixed(3)}`);
    }
    frameLines.push("M5");

    // B3: acquire a job session for FRAME.
    const session = await beginJobSession("Frame");
    if (!session) return;

    // FRAME shows the burn, so say how much further the head goes: a clamp may be in the way.
    const runUp = runUpPastFrame(moves);
    if (runUp > 0) {
      const line = `The head will also pass ${runUp} mm each side with the laser off.`;
      setStatusMessage(line);
      addConsoleLine(line, "info");
    }

    setJobRunning(true);
    setJobProgress(0);
    await streamJob(frameLines.join("\n"), {
      label: "Frame",
      session,
      homeFirst: { regate: regateFor(job, "FRAME") },
    });
  }

  // --- Gate computation (scalars passed individually — same as MachinePanel IIFE) ---
  const startGate = canStartJob({
    machineConnected,
    machineState,
    jobRunning,
    gcodeResult,
    gcodeStale,
    workspaceWidth,
    workspaceHeight,
    originTop,
    workspaceVerified,
    powerScaleUnread,
    grblLaserMode,
    statusStale,
    workCoordOffset,
    trustUnitsMm,
    originQuestion,
    originMemory,
    homingSetting,
    trustHomed,
    motionPending,
    resetLock,
  });

  // FRAME contract: framing traces the box of the burning moves; the gate judges every move; fresh G-code +
  // verified workspace are prerequisites.
  const frameDisabled = !startGate.ok;
  // C7: one admission, one first step — FRAME shows the gate's own reason.
  const startHint = startGate.homesFirst ? HOMES_FIRST_LINE : startGate.reason;

  // A mouse press counts only if it began while the button could act (usePressGuard).
  const startPress = usePressGuard(startGate.ok);
  const framePress = usePressGuard(!frameDisabled);
  const pauseResume = usePauseResumePress(
    machineState === "hold" ? "resume" : "pause",
    machineConnected && jobRunning && machineState === "hold"
  );

  // The stop on show when the running job began, noted as the job starts (state set while
  // rendering, so there is no frame in between). Null with no job, or none on show then.
  const [jobSeen, setJobSeen] = useState(jobRunning);
  const [episodeAtJobStart, setEpisodeAtJobStart] = useState<number | null>(null);
  if (jobSeen !== jobRunning) {
    setJobSeen(jobRunning);
    setEpisodeAtJobStart(jobRunning ? (stopOutcome?.episode ?? null) : null);
  }

  // --- Presentation only (A7): derived from the state above, owns nothing ---
  const stopTone = stopOutcome === null ? null : stopOutcomeTone(stopOutcome);
  const stopUncertain = stopTone !== null && stopTone !== "confirmed";
  const stop = stopPresentation({
    machineConnected,
    jobRunning,
    machineState,
    statusStale,
    motionPending,
    stopUncertain,
  });
  const stopParts = stopOutcomeParts(stopOutcome);
  const stopLook = stopTone === null ? null : STOP_TONE_LOOK[stopTone];
  const startLook = motionButtonLook("start", stopUncertain);
  const frameLook = motionButtonLook("frame", stopUncertain);
  const refusal = refusalLine(startGate, jobRunning);
  const aboutHoming = homingLine(startGate, jobRunning, lastHoming);
  const reasonText = aboutHoming ?? refusal;
  // A reason of the gate's own is about now, so it is forgotten when the gate stops giving it.
  // Given again later, it is news.
  const gateStillSaysIt =
    refusal !== null && lastHoming !== null && standingReason(lastHoming) === refusal;
  useEffect(() => {
    if (!gateStillSaysIt) return;
    return () => {
      if (getLastHoming() === lastHoming) forgetLastHoming();
    };
  }, [gateStillSaysIt, lastHoming]);
  // What the gate says after the words about the last job. Those words have been announced, so the
  // line is not a live region, and this part is announced by itself.
  const besideWords =
    refusal !== null && aboutHoming !== refusal && aboutHoming?.endsWith(refusal) ? refusal : null;
  useEffect(() => {
    if (besideWords !== null) announce(besideWords);
  }, [besideWords]);
  // A refusal that was announced stays announced for as long as it holds, also when the words
  // before it go (state set while rendering, as for the job above).
  const [spokenRefusal, setSpokenRefusal] = useState<string | null>(null);
  const refusalSpoken = gateStillSaysIt || besideWords !== null || spokenRefusal === refusal;
  const nowSpoken = refusalSpoken ? refusal : null;
  if (nowSpoken !== spokenRefusal) setSpokenRefusal(nowSpoken);
  const reasonSpoken = aboutHoming === null ? nowSpoken !== null : aboutHoming !== HOMES_FIRST_LINE;
  const homingWords = homing === null ? null : homingParts(homing.label, slowHoming === homing);
  const exclusion = jobRunning ? null : exclusionCaption(excludedLayers(layers, objects));
  const progress = progressText(elapsedSecs, jobProgress);
  // The slot has one tenant at a time: the stop's answer, else homing, else progress, else the
  // note. An answer from before the running job gives the slot back to that job.
  const stopBeforeJob = stopIsFromBeforeJob(stopOutcome, jobRunning, episodeAtJobStart);
  const answerShown = stopTone !== null && !stopBeforeJob;
  const slotShows = answerShown
    ? "answer"
    : homingWords !== null
      ? "homing"
      : jobRunning
        ? "progress"
        : exclusion !== null
          ? "note"
          : "none";
  // Unconfirmed, it stays in reach on the reason line, which is empty while a job runs.
  const stopBeforeJobLine = stopBeforeJob && stopUncertain ? STOP_BEFORE_JOB_LINE : null;

  return (
    <div
      data-motion-panel
      role="group"
      aria-label="Job controls"
      data-testid="job-bar"
      style={{
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        boxSizing: "content-box",
        height: px(JOB_BAR.height),
        borderTop: "1px solid var(--border)",
      }}
    >
      {/* The slot. Positioned for the progress and the note laid over it, with no stacking
          order of its own, so the answer inside stays above every window. */}
      <div
        data-testid="job-slot"
        style={{
          position: "relative",
          flexShrink: 0,
          height: STOP_SLOT_HEIGHT,
          marginTop: px(JOB_BAR.slotGap),
          marginLeft: "8px",
          marginRight: "8px",
        }}
      >
        {/* What Kerf can say about the last STOP. Always mounted at one height, so
            the live region announces what appears in it and nothing moves. The
            empty slot takes no click. Progress is its sibling, never its child:
            inside, every tick would be spoken. */}
        <div
          role="status"
          aria-live="assertive"
          aria-atomic="true"
          data-testid="stop-outcome"
          // A click on the line never moves focus out of an open dialog.
          onMouseDown={(e) => e.preventDefault()}
          style={{
            position: "relative",
            zIndex: STOP_LAYER_Z,
            height: STOP_SLOT_HEIGHT,
            pointerEvents: "none",
          }}
        >
          {answerShown && stopTone !== null && stopLook !== null && stopParts !== null && (
            <div
              data-stop-tone={stopTone}
              title={stopOutcomeText(stopOutcome)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                height: STOP_SLOT_HEIGHT,
                pointerEvents: "auto",
                padding: "6px 10px",
                borderRadius: "var(--radius-sm)",
                borderStyle: "solid",
                borderWidth: "1px",
                borderColor: stopLook.borderColor,
                backgroundColor: stopLook.base,
                backgroundImage: `linear-gradient(${stopLook.tint}, ${stopLook.tint})`,
                boxShadow: stopLook.edge,
                color: stopLook.text,
              }}
            >
              <StopMark tone={stopTone} />
              {/* Longer words than fit scroll here, inside the box. */}
              <div
                data-stop-text
                style={{ flex: "1 1 0%", minWidth: 0, maxHeight: "64px", overflowY: "auto" }}
              >
                <div
                  data-stop-headline
                  style={{ fontSize: "var(--text-xl)", fontWeight: 700, lineHeight: "22px" }}
                >
                  {stopParts.headline}
                </div>{" "}
                <div
                  data-stop-detail
                  style={{ fontSize: "var(--text-sm)", fontWeight: 600, lineHeight: "16px" }}
                >
                  {stopParts.detail}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* A job is homing: no percentage and no clock, because Kerf knows neither. The same
            sizes as the stop's answer, laid over the empty live region and taking no click. */}
        {slotShows === "homing" && homingWords !== null && (
          <div
            data-testid="job-homing"
            title={`${homingWords.headline}. ${homingWords.detail}`}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              boxSizing: "border-box",
              height: STOP_SLOT_HEIGHT,
              display: "flex",
              alignItems: "center",
              padding: "6px 10px",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--border-control)",
              background: "var(--bg-input)",
              color: "var(--text-primary)",
            }}
          >
            <div style={{ flex: "1 1 0%", minWidth: 0, maxHeight: "64px", overflowY: "auto" }}>
              <div style={{ fontSize: "var(--text-xl)", fontWeight: 700, lineHeight: "22px" }}>
                {homingWords.headline}
              </div>{" "}
              <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, lineHeight: "16px" }}>
                {homingWords.detail}
              </div>
            </div>
          </div>
        )}

        {/* Job progress, at the bottom of the slot */}
        {slotShows === "progress" && (
          <div
            data-testid="job-progress"
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              maxHeight: STOP_SLOT_HEIGHT,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: "var(--text-md)",
                fontWeight: 600,
                lineHeight: "18px",
                whiteSpace: "nowrap",
                color: "var(--text-primary)",
                fontVariantNumeric: "tabular-nums",
                marginBottom: "4px",
              }}
            >
              <span data-testid="job-progress-time">
                <span style={{ fontFamily: "var(--font-mono)" }}>{progress.elapsed}</span>
                {progress.remaining !== null && (
                  <>
                    {" · about "}
                    <span style={{ fontFamily: "var(--font-mono)" }}>{progress.remaining}</span>
                    {" left"}
                  </>
                )}
              </span>
              <span data-testid="job-progress-percent">{progress.percent}</span>
            </div>
            <div
              style={{
                background: "var(--bg-input)",
                borderRadius: "var(--radius-sm)",
                height: "6px",
                overflow: "hidden",
              }}
            >
              <div
                data-testid="job-progress-fill"
                style={{
                  height: "100%",
                  width: `${jobProgress * 100}%`,
                  background: progressFill(machineState, statusStale),
                  transition: "width 0.3s",
                }}
              />
            </div>
            {machineState === "door" && (
              <div
                role="status"
                style={{
                  fontSize: "var(--text-xs)",
                  lineHeight: "15px",
                  color: "var(--warning)",
                  marginTop: "4px",
                }}
              >
                {DOOR_LINE}
              </div>
            )}
          </div>
        )}

        {/* Layers left out of the G-code, at the bottom of the slot. A long list scrolls
            inside its cap, so it cannot push STOP out of a short window. */}
        {slotShows === "note" && (
          <div
            data-testid="job-exclusion"
            title={exclusion ?? undefined}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              maxHeight: px(JOB_BAR.note),
              overflowY: "auto",
              fontSize: "var(--text-xs)",
              lineHeight: "16px",
              color: "var(--text-secondary)",
            }}
          >
            {exclusion}
          </div>
        )}
      </div>

      {/* Why START and FRAME cannot act, or that they home the machine first, where the eye
          already is. Always two lines tall, the words sitting on the buttons; a longer reason
          scrolls inside. */}
      <div
        data-testid="job-reason"
        style={{
          display: "flex",
          alignItems: "flex-end",
          flexShrink: 0,
          height: px(JOB_BAR.reason),
          marginTop: px(JOB_BAR.reasonGap),
          marginLeft: "8px",
          marginRight: "8px",
          fontSize: "var(--text-xs)",
          color: "var(--text-secondary)",
        }}
      >
        {reasonText !== null && (
          <div
            key={reasonSpoken ? "spoken" : "live"}
            role={reasonSpoken ? undefined : "status"}
            data-testid={aboutHoming !== null ? "job-homing-line" : "job-refusal"}
            title={reasonText}
            style={{
              display: "flex",
              alignItems: "flex-start",
              flex: "1 1 0%",
              minWidth: 0,
              maxHeight: px(JOB_BAR.reason),
              overflowY: "auto",
              lineHeight: "16px",
              gap: "6px",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: "6px",
                height: "6px",
                borderRadius: "50%",
                background: "var(--warning)",
                flexShrink: 0,
                marginTop: "5px",
              }}
            />
            {reasonText}
          </div>
        )}
        {reasonText === null && stopBeforeJobLine !== null && (
          // Not a live region: this stop was announced when it was answered.
          <div
            data-testid="job-stop-before"
            title={stopOutcomeText(stopOutcome)}
            style={{
              display: "flex",
              alignItems: "flex-start",
              flex: "1 1 0%",
              minWidth: 0,
              maxHeight: px(JOB_BAR.reason),
              overflowY: "auto",
              lineHeight: "16px",
              gap: "6px",
              color: "var(--text-primary)",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: "6px",
                height: "6px",
                borderRadius: "50%",
                background: "var(--danger)",
                flexShrink: 0,
                marginTop: "5px",
              }}
            />
            {stopBeforeJobLine}
          </div>
        )}
      </div>

      {/* START / FRAME / PAUSE / STOP button row */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
          gap: "4px",
          height: px(JOB_BAR.row),
          padding: "6px 8px",
        }}
      >
        <button
          data-motion
          onClick={(e) => void handleStartJob(e, startPress.accepts(e))}
          onMouseDown={startPress.onMouseDown}
          data-start-job
          disabled={!startGate.ok}
          title={startHint}
          style={{
            ...SMALL_BUTTON,
            flex: "0 0 47px",
            fontWeight: 700,
            cursor: startGate.ok ? "pointer" : "not-allowed",
            ...startLook,
            opacity: startGate.ok ? 1 : 0.4,
          }}
        >
          START
        </button>
        <button
          data-motion
          onClick={(e) => {
            if (framePress.accepts(e)) void handleFrame();
          }}
          onMouseDown={framePress.onMouseDown}
          disabled={frameDisabled}
          title={startHint}
          style={{
            ...SMALL_BUTTON,
            flex: "0 0 49px",
            fontWeight: 700,
            cursor: frameDisabled ? "not-allowed" : "pointer",
            ...frameLook,
            opacity: frameDisabled ? 0.4 : 1,
          }}
        >
          FRAME
        </button>
        <button
          // As RESUME it moves the head.
          data-motion
          onClick={(e) => {
            const press = pauseResume.take(e);
            if (press !== null) void handlePauseResume(press);
          }}
          {...pauseResume.handlers}
          disabled={!machineConnected || !jobRunning}
          // PAUSE stops the job, so like STOP it acts on the click that brings Kerf forward
          // (lib/firstClick). RESUME restarts the cut, so it does not.
          data-stop-control={machineState !== "hold" ? true : undefined}
          style={{
            ...SMALL_BUTTON,
            // One width for both words.
            flex: "0 0 56px",
            fontWeight: 600,
            cursor: machineConnected && jobRunning ? "pointer" : "not-allowed",
            // Neutral: tan is kept for the KERF name and Engrave in Preview.
            background: "transparent",
            borderColor: "var(--border-control)",
            color: "var(--text-primary)",
            opacity: !machineConnected || !jobRunning ? 0.4 : 1,
          }}
        >
          {machineState === "hold" ? "RESUME" : "PAUSE"}
        </button>
        <button
          onClick={operatorStop}
          // Acts on the click that brings Kerf forward (lib/firstClick).
          data-stop-control
          // A click here never moves focus out of an open dialog.
          onMouseDown={(e) => e.preventDefault()}
          disabled={!machineConnected}
          title={STOP_TITLE}
          aria-keyshortcuts="Control+. Meta+. Shift+Escape"
          data-stop-variant={stop.variant}
          style={{
            position: "relative",
            zIndex: STOP_LAYER_Z,
            padding: "0 10px",
            borderRadius: "var(--radius-sm)",
            ...stop.style,
          }}
        >
          STOP
        </button>
      </div>
    </div>
  );
}
