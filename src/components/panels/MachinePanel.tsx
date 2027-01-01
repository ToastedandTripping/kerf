import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useSyncExternalStore,
} from "react";
import { useStore } from "../../app/store";
import {
  machineConnection,
  getBedSource,
  subscribeBedSource,
  getLinkNotice,
  subscribeLinkNotice,
  linkToken,
  type ConnectionError,
} from "../../lib/machine/connection";
import { stopsPosted } from "../../lib/machine/activityLedger";
import { getStreamingMode } from "../../lib/machine/jobStream";
import { operatorStop } from "../../lib/machine/operatorStop";
import { JOG_REASON_MOTION, jogBlockReason } from "../../lib/machine/jogBounds";

const JOG_FLASH_MS = 2000;
/** Jen B4 §2: MOTION standing this long swaps the slot to its recovery note. */
const JOG_HOLD_NOTE_MS = 5000;
export const JOG_HOLD_COMMAND =
  "Still waiting on the machine. If nothing is moving, press STOP, then reconnect and Home again.";
export const JOG_HOLD_POSITION =
  "The machine isn't reporting the head's position from home, and jogging needs it. Set $10 in the machine settings to machine position (MPos).";
export const JOG_HOLD_STALE =
  "Kerf hasn't had a status report from the machine for a few seconds, so the status reads Stale. If it doesn't recover on its own, reconnect.";
export const JOG_HOLD_STATE = "The machine isn't reporting Idle. Kerf jogs only from Idle.";
/** Why a machine button is off. */
const OFF_JOB = "Off while a job is running";
const OFF_STOP = "Off until the STOP is answered";
const OFF_MOVING = "Off until the machine finishes its last move";
const OFF_STALE = "Off until the machine reports its status again";
const OFF_LINK = "Machine not connected";
const OFF_ALARM = "Off while the machine is in alarm";
const OFF_POSITION = "Off until the machine reports its position";
const OFF_HOMING = "Home disabled — homing is off ($22=0)";
const BED_CORNER_BURNS = "Use the Bed Corner burns the job where it's drawn on the bed.";
/** What to do while the work origin is in doubt. */
const ORIGIN_SET_AGAIN = "Move the laser to your start point, then set it again.";
const ORIGIN_HOME_FIRST = "Press Home, move the laser to your start point, then set it again.";
/** The same on the Set Origin button, which may have no earlier origin to set "again". */
const SET_ORIGIN_HOME_FIRST =
  "Press Home, move the laser to your start point, then press Set Origin.";
/** Homing unread, where Fire's line leaves room for one line only. */
const SET_ORIGIN_UNREAD = "Set Origin: homing isn't read yet. Reconnect.";
const ORIGIN_TAKEN = "Sent. Waiting for the machine to report the origin.";
const ORIGIN_SETTLED = "Origin settled.";
const OFFSET_GONE = "No work origin is set now.";
const ORIGIN_NOT_CLEARED = "The machine didn't clear the origin. Try again, or reconnect.";
const ORIGIN_NOT_SET = "The machine didn't confirm the new origin. Try again, or reconnect.";
/** How long the box stays after its question closes. Without it the machine's buttons would
 *  move up under the second click of a double click. */
const ORIGIN_SETTLED_MS = 700;

/** Why neither answer about the work origin can be sent now, or null. */
function originHeld(
  jobRunning: boolean,
  stopPending: boolean,
  alarm: boolean,
  moving: boolean
): string | null {
  if (jobRunning) return OFF_JOB;
  if (stopPending) return OFF_STOP;
  // The controller refuses both lines until it is unlocked.
  if (alarm) return OFF_ALARM;
  return moving ? OFF_MOVING : null;
}

/** Set before homing, an origin is measured from a zero that Home then moves. */
function originCanBeSet(trustHomed: boolean, homingSetting: "on" | "off" | "unread"): boolean {
  return trustHomed || homingSetting === "off";
}

/** Why a new work origin can't be set now, or null. Set It Again and Set Origin both ask this,
 *  as drawn and again at the press. */
function originSetHeld(s: {
  jobRunning: boolean;
  stopPending: boolean;
  machineState: string;
  motionPending: boolean;
  positionKind: string | null;
  trustHomed: boolean;
  homingSetting: "on" | "off" | "unread";
}): string | null {
  const alarm = s.machineState === "alarm";
  const held = originHeld(s.jobRunning, s.stopPending, alarm, s.motionPending);
  if (held !== null) return held;
  // Connecting clears `positionKind`; the first report accepted on this connection fills it. An
  // origin set before that has nothing to be judged by, so it would always be in doubt.
  if (s.positionKind === null) return OFF_POSITION;
  if (originCanBeSet(s.trustHomed, s.homingSetting)) return null;
  // Unread, this machine may have no homing to do, so the way out has to work for it too.
  return s.homingSetting === "unread" ? HOMING_UNREAD_TEXT : ORIGIN_HOME_FIRST;
}

/** `originSetHeld` on the store as it is now, not as last drawn. */
function originSetHeldNow(): string | null {
  const now = useStore.getState();
  return originSetHeld({ ...now, stopPending: now.stopOutcome?.phase === "pending" });
}

import { alarmWords } from "../../lib/machine/alarmWords";
import { canStartJob, HOMING_UNREAD_TEXT, originDoubt } from "../../lib/machine/canStartJob";
import type { OriginMemory } from "../../app/store/storeTypes";
import { generateGcode } from "../../lib/machine/gcodeGen";
import type { GenerationLog } from "../../lib/machine/gcodeGen";
import {
  MACHINE_STATE_COLORS,
  MACHINE_STATE_LABELS,
  KERF_STATES,
  displayMachineState,
} from "../../lib/machine/machineStateDisplay";
import { getActiveSession } from "../../lib/machine/jobSession";
import { getHomingNotice, subscribeHomingNotice } from "../../lib/machine/homeBeforeJob";
import { CollapsibleSection } from "./CollapsibleSection";
import type { StartCorner } from "../../app/types";
import { formatTime } from "../../lib/constants";

/** Returns the fraction of non-transparent / non-white pixels in an image data URL.
 *  Samples a scaled-down copy (max 64x64) to keep this fast. */
async function getImageContentRatio(dataUrl: string): Promise<number> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const SIZE = 64;
      const canvas = document.createElement("canvas");
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(0);
        return;
      }
      ctx.drawImage(img, 0, 0, SIZE, SIZE);
      const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
      let content = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i],
          g = data[i + 1],
          b = data[i + 2],
          a = data[i + 3];
        // Transparent = empty, near-white (>230 all channels) = empty
        if (a < 10) continue;
        if (r > 230 && g > 230 && b > 230) continue;
        content++;
      }
      resolve(content / (SIZE * SIZE));
    };
    img.onerror = () => resolve(0);
    img.src = dataUrl;
  });
}

export function MachinePanel() {
  const machineConnected = useStore((s) => s.machineConnected);
  const machineState = useStore((s) => s.machineState);
  const machinePosition = useStore((s) => s.machinePosition);
  const addConsoleLine = useStore((s) => s.addConsoleLine);
  const beginGeneration = useStore((s) => s.beginGeneration);
  const publishGeneration = useStore((s) => s.publishGeneration);
  const isTicketCurrent = useStore((s) => s.isTicketCurrent);
  const setPreviewVisible = useStore((s) => s.setPreviewVisible);
  const gcodeResult = useStore((s) => s.gcodeResult);
  const jobRunning = useStore((s) => s.jobRunning);
  const activeTool = useStore((s) => s.activeTool);
  const setActiveTool = useStore((s) => s.setActiveTool);
  const startCorner = useStore((s) => s.startCorner);
  const setStartCorner = useStore((s) => s.setStartCorner);
  const originTop = useStore((s) => s.originTop);
  const setOriginTop = useStore((s) => s.setOriginTop);
  const gcodeStale = useStore((s) => s.gcodeStale);
  const consoleLines = useStore((s) => s.consoleLines);
  const grblSValueMax = useStore((s) => s.grblSValueMax);
  const setGrblSValueMax = useStore((s) => s.setGrblSValueMax);
  const grblSoftLimits = useStore((s) => s.grblSoftLimits);
  const grblHoming = useStore((s) => s.grblHoming);
  const machineHomed = useStore((s) => s.machineHomed);
  // B4: motion trust, one scalar selector each (React error 185 rule).
  const trustHomed = useStore((s) => s.trustHomed);
  const trustUnitsMm = useStore((s) => s.trustUnitsMm);
  const motionPending = useStore((s) => s.motionPending);
  const trustObserved = useStore((s) => s.trustObserved);
  const softLimitsActive = useStore((s) => s.softLimitsActive);
  const grblLaserMode = useStore((s) => s.grblLaserMode);
  const powerScaleUnread = useStore((s) => s.powerScaleUnread);
  const stopPending = useStore((s) => s.stopOutcome?.phase === "pending");
  const laserModeOff = jobRunning ? OFF_JOB : stopPending ? OFF_STOP : null;
  const workCoordOffset = useStore((s) => s.workCoordOffset);
  const homingSetting = useStore((s) => s.homingSetting);
  const originQuestion = useStore((s) => s.originQuestion);
  const originMemory = useStore((s) => s.originMemory); // whole-object ref (replaced on change)
  const resetLock = useStore((s) => s.resetLock);
  const connectMark = useStore((s) => s.connectMark); // a stored line, replaced on connect
  // The alarm box offers START only where START's own gate, on this same store, would home
  // first. A boolean, and asked only in an alarm.
  const startHomesFirst = useStore(
    (s) => s.machineState === "alarm" && canStartJob(s).homesFirst === true
  );
  const workspaceVerified = useStore((s) => s.workspaceVerified);
  const statusStale = useStore((s) => s.statusStale);
  const statusAwaited = useStore((s) => s.statusAwaited);
  const positionKind = useStore((s) => s.positionKind);
  const bedSource = useSyncExternalStore(subscribeBedSource, getBedSource);
  const workspaceWidth = useStore((s) => s.workspaceWidth);
  const workspaceHeight = useStore((s) => s.workspaceHeight);
  const setStatusMessage = useStore((s) => s.setStatusMessage);

  const [selectedPort, setSelectedPort] = useState("");
  const [ports, setPorts] = useState<
    Array<{ name: string; portType: string; vid: number | null; pid: number | null }>
  >([]);
  const [jogStep, setJogStep] = useState(10);
  const [positioningOpen, setPositioningOpen] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [connectionError, setConnectionError] = useState<{
    message: string;
    suggestions: string[];
  } | null>(null);
  // A slow or stuck connect or disconnect speaks in the same place.
  const linkNotice = useSyncExternalStore(subscribeLinkNotice, getLinkNotice);
  const shownError = linkNotice ?? connectionError;
  const [sparseImageWarning, setSparseImageWarning] = useState(false);
  const [confirmBedOpen, setConfirmBedOpen] = useState(false);
  const [bedWInput, setBedWInput] = useState("");
  const [bedHInput, setBedHInput] = useState("");
  const [softLimitsConfirmOpen, setSoftLimitsConfirmOpen] = useState(false);
  const [softLimitsEnabling, setSoftLimitsEnabling] = useState(false);
  const [enablingLaserMode, setEnablingLaserMode] = useState(false);
  // The last answer about the origin that the machine did not confirm: over which origin, on
  // which connection. Its words go when either changes.
  const [originRefused, setOriginRefused] = useState<{
    memory: OriginMemory | null;
    link: number;
    words: string;
  } | null>(null);

  const homingNotice = useSyncExternalStore(subscribeHomingNotice, getHomingNotice);
  // The connection the origin's question has just closed on, noted while rendering, so there is
  // no frame without the box. Null once the box may go.
  const [questionSeen, setQuestionSeen] = useState(originQuestion);
  const [settledOn, setSettledOn] = useState<number | null>(null);
  const [settledOffset, setSettledOffset] = useState(false);
  if (questionSeen !== originQuestion) {
    setQuestionSeen(originQuestion);
    setSettledOn(originQuestion === null ? linkToken() : null);
    setSettledOffset(false);
  }
  // An offset going to zero takes the box away as well, from under Clear offset.
  const offsetSet = machineConnected && (workCoordOffset.x !== 0 || workCoordOffset.y !== 0);
  const [offsetSeen, setOffsetSeen] = useState(offsetSet);
  if (offsetSeen !== offsetSet) {
    setOffsetSeen(offsetSet);
    if (offsetSeen && originQuestion === null && questionSeen === null && machineConnected) {
      setSettledOn(linkToken());
      setSettledOffset(true);
    }
  }
  const originSettling = machineConnected && settledOn !== null && settledOn === linkToken();
  useEffect(() => {
    if (!originSettling) return;
    const t = setTimeout(() => setSettledOn(null), ORIGIN_SETTLED_MS);
    return () => clearTimeout(t);
  }, [originSettling]);
  // Its height as last drawn, and kept until it goes.
  const originBox = useRef<HTMLDivElement>(null);
  const originBoxHeight = useRef("");
  useLayoutEffect(() => {
    const box = originBox.current;
    if (box === null) return;
    if (!originSettling) originBoxHeight.current = getComputedStyle(box).height;
    else {
      box.style.height = originBoxHeight.current;
      return () => {
        box.style.height = "";
      };
    }
  });

  // S3 (Jen C3): a stale status never shows its last state as if it were live.
  const shownState = displayMachineState(
    machineState,
    machineConnected,
    statusStale,
    jobRunning,
    statusAwaited,
    getActiveSession()?.label,
    homingNotice !== null
  );
  // S3: the jog buttons' disabled state and visible reason come from the same
  // gate connection.jog() runs (display only; the handler re-gates).
  const jogBlocked = jogBlockReason(
    {
      machineConnected,
      machineState,
      jobRunning,
      statusStale,
      workspaceVerified,
      positionKind,
      workCoordOffset,
      grblHoming,
      trustHomed,
      trustUnitsMm,
      motionPending,
      trustObserved,
    },
    "by"
  );
  // Jen S3: POSITION is disabled for the same standing reasons jogTo refuses.
  const positionBlocked = jogBlockReason(
    {
      machineConnected,
      machineState,
      jobRunning,
      statusStale,
      workspaceVerified,
      positionKind,
      workCoordOffset,
      grblHoming,
      trustHomed,
      trustUnitsMm,
      motionPending,
      trustObserved,
    },
    "to"
  );
  // Jen S3: a refused jog click answers in the note slot for 2 s (console line kept).
  const [jogFlash, setJogFlash] = useState<string | null>(null);
  const jogFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [bedRefused, setBedRefused] = useState(false);
  useEffect(
    () => () => {
      if (jogFlashTimer.current) clearTimeout(jogFlashTimer.current);
    },
    []
  );
  useEffect(() => {
    // A refused Position Laser click must never be silently eaten: drop the tool.
    if (positionBlocked !== null && activeTool === "positionLaser") setActiveTool("select");
  }, [positionBlocked, activeTool, setActiveTool]);

  // Jen B4 §2: the hold note. The only state is "5 s of MOTION elapsed"; the
  // cause is derived on every render from the store scalars, so a snapshot
  // flips it in place.
  const motionShown = jogBlocked === JOG_REASON_MOTION;
  const [holdElapsed, setHoldElapsed] = useState(false);
  useEffect(() => {
    if (!motionShown) return;
    const t = setTimeout(() => setHoldElapsed(true), JOG_HOLD_NOTE_MS);
    return () => {
      clearTimeout(t);
      setHoldElapsed(false);
    };
  }, [motionShown]);
  let holdNote: string | null = null;
  if (motionShown && holdElapsed) {
    if (motionPending) holdNote = JOG_HOLD_COMMAND;
    else if (statusStale) holdNote = JOG_HOLD_STALE;
    else if (!trustObserved && machineState === "idle") holdNote = JOG_HOLD_POSITION;
    else if (!trustObserved) holdNote = JOG_HOLD_STATE;
  }
  const jogNote = jogFlash ?? holdNote ?? jogBlocked;
  // Only when the machine said so. Unread, Home works: a completed Home proves that it homes.
  const homingOff = homingSetting === "off";
  // The Home keys (pad, action row and origin box) share one action, one guard and one reason
  // (P70, Stage 2.8 C2).
  const homeOff = !machineConnected || jobRunning || motionPending || homingOff;
  const goHome = () => machineConnection.home();
  const homeTitle = !machineConnected
    ? "Home disabled — machine not connected"
    : jobRunning
      ? "Home disabled — a job is running"
      : homingOff
        ? OFF_HOMING
        : motionPending
          ? OFF_MOVING
          : "Home ($H)";
  // A line sent now would wait behind the job or the move and act later.
  const lineHeld = jobRunning || motionPending;
  // The connection comes first: motionPending outlives it.
  const heldTitle = !machineConnected
    ? OFF_LINK
    : jobRunning
      ? OFF_JOB
      : motionPending
        ? OFF_MOVING
        : undefined;
  const originSettable = originCanBeSet(trustHomed, homingSetting);
  const originSetOff = originSetHeld({
    jobRunning,
    stopPending,
    machineState,
    motionPending,
    positionKind,
    trustHomed,
    homingSetting,
  });
  // The lines under the button row. Fire's and Home's cover every way their `disabled` can hold.
  // Each names its button, so that none can be read as a statement about the beam.
  const heldWhy = jobRunning ? "during a job" : motionPending ? "until the move ends" : null;
  const alarmed = machineState === "alarm" && !jobRunning;
  const fireWhy = alarmed
    ? "while the machine is in alarm"
    : (heldWhy ??
      (statusStale
        ? "until the machine reports its status"
        : machineState !== "idle"
          ? "until the machine is Ready"
          : null));
  const homeWhy = homingOff ? "while homing is off ($22=0)" : heldWhy;
  const offLines: string[] = [];
  if (!machineConnected) offLines.push("Connect the machine to use Fire and Home.");
  else if (fireWhy !== null && fireWhy === homeWhy)
    offLines.push(`Fire and Home can't be used ${fireWhy}.`);
  else {
    if (alarmed) {
      // The long words take both lines, so beside Home's they are shortened.
      const why = homeWhy === null ? fireWhy : "while in alarm";
      offLines.push(`Fire and Set Origin can't be used ${why}.`);
    } else if (fireWhy !== null) offLines.push(`Fire can't be used ${fireWhy}.`);
    if (homeWhy !== null) offLines.push(`Home can't be used ${homeWhy}.`);
  }
  // Set Origin, where something holds it that doesn't hold Fire and Home with it. Two lines are
  // all there is room for, and the button's title still says why.
  if (machineConnected && heldWhy === null && !alarmed && offLines.length < 2) {
    if (stopPending) offLines.push("Set Origin can't be used until the STOP is answered.");
    else if (positionKind !== null && !originSettable) {
      // Never "until homed" while unread: this machine may have no homing to do.
      if (homingSetting === "on")
        offLines.push("Set Origin can't be used until the machine is homed.");
      else offLines.push(offLines.length === 0 ? HOMING_UNREAD_TEXT : SET_ORIGIN_UNREAD);
    }
  }

  // The work origin box. It shows an offset, a question about the origin, or both.
  const offsetShown = !originSettling && (workCoordOffset.x !== 0 || workCoordOffset.y !== 0);
  const originOff = originSettling
    ? ORIGIN_SETTLED
    : originHeld(jobRunning, stopPending, machineState === "alarm", motionPending);
  const originNext = originSettable
    ? ORIGIN_SET_AGAIN
    : homingSetting === "unread"
      ? HOMING_UNREAD_TEXT
      : ORIGIN_HOME_FIRST;
  const setAgainOff = originSettling ? ORIGIN_SETTLED : originSetOff;
  // An answer the machine took, which its next report can confirm. Only that report closes the
  // question (workOrigin.ts).
  const originTaken =
    originMemory?.waiting === true &&
    (originMemory.line === "clear" ||
      (originMemory.line === "set" && (homingOff || !originMemory.setUnhomed)));
  const originFailed =
    originRefused !== null &&
    originRefused.memory === originMemory &&
    originRefused.link === linkToken()
      ? originRefused.words
      : null;
  const originNote = originSettling ? null : (originOff ?? originFailed);

  /** One of the two answers about the origin. Neither moves the head or starts anything. */
  async function answerOrigin(answer: "setAgain" | "bedCorner") {
    const now = useStore.getState(); // not as last drawn
    const stopOpen = now.stopOutcome?.phase === "pending";
    const alarm = now.machineState === "alarm";
    if (originHeld(now.jobRunning, stopOpen, alarm, now.motionPending) !== null) return;
    setOriginRefused(null);
    const link = linkToken();
    if (answer === "setAgain") {
      if (originSetHeldNow() !== null) return;
      await machineConnection.setOrigin();
      // A line the machine took leaves a new memory (workOrigin.ts).
      const memory = useStore.getState().originMemory;
      if (memory === now.originMemory) setOriginRefused({ memory, link, words: ORIGIN_NOT_SET });
      return;
    }
    if (await machineConnection.useBedCorner()) return;
    const memory = useStore.getState().originMemory;
    setOriginRefused({ memory, link, words: ORIGIN_NOT_CLEARED });
  }
  // Line by line, nothing writes the position during a job. A buffered job does.
  const positionFrozen = jobRunning && getStreamingMode() === "perLine";

  /** One short pulse. If the machine never says it took the laser-off line, STOP.
   *  One stop sends one reset (DECISIONS 2026-09-24), so a STOP or a new
   *  connection since the press means this one sends none. */
  async function fireTest() {
    const stops = stopsPosted();
    const link = linkToken();
    const sVal = Math.round((5 / 1000) * useStore.getState().grblSValueMax);
    // F17 Fix 2.3: three awaited sends. A single 3-line send's pump
    // stops at the FIRST ok, leaving two unread acks to misattribute
    // to later commands.
    const on = await machineConnection.send(`M3 S${sVal}`);
    if (on.includes("ok")) await machineConnection.send("G4 P0.5");
    const off = await machineConnection.send("M5");
    if (off.includes("ok")) return;
    if (stopsPosted() === stops && linkToken() === link) await operatorStop();
  }

  // Jen B4 §5.6: every refusal a click produces is answered in the slot.
  async function jogAndReport(axis: "X" | "Y", distance: number) {
    // Stage 2.8 C1: only this click's own outcome flashes (a handler refusal,
    // a native refusal, a failed send, or a controller error reply). Lines
    // other producers log meanwhile (STOP, a lost port) never do, and the
    // console's cap cannot hide the answer (Razor b4 W1).
    const refused = await machineConnection.jog(axis, distance);
    if (!refused) return;
    if (jogFlashTimer.current) clearTimeout(jogFlashTimer.current);
    setJogFlash(refused);
    jogFlashTimer.current = setTimeout(() => setJogFlash(null), JOG_FLASH_MS);
  }

  function openBedInputs() {
    setBedWInput(String(workspaceWidth));
    setBedHInput(String(workspaceHeight));
    setBedRefused(false);
    setConfirmBedOpen(true);
  }

  const bedInputs = (
    <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
      <span style={{ color: "var(--text-secondary)" }}>
        The width and height the laser head can reach, in mm.
      </span>
      <div style={{ display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap" }}>
        <span style={{ color: "var(--text-secondary)" }}>W:</span>
        <input
          type="number"
          value={bedWInput}
          onChange={(e) => setBedWInput(e.target.value)}
          style={{
            width: "56px",
            fontSize: "10px",
            padding: "2px 4px",
            background: "var(--bg-input)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            color: "var(--text-primary)",
            textAlign: "right",
          }}
        />
        <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>mm</span>
        <span style={{ color: "var(--text-secondary)" }}>H:</span>
        <input
          type="number"
          value={bedHInput}
          onChange={(e) => setBedHInput(e.target.value)}
          style={{
            width: "56px",
            fontSize: "10px",
            padding: "2px 4px",
            background: "var(--bg-input)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            color: "var(--text-primary)",
            textAlign: "right",
          }}
        />
        <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>mm</span>
        <button
          onClick={() => {
            // N7: the raw entry goes to confirmBedSize, which refuses a
            // non-positive or non-numeric size in plain words; inputs stay open.
            const w = bedWInput.trim() === "" ? NaN : Number(bedWInput);
            const h = bedHInput.trim() === "" ? NaN : Number(bedHInput);
            const ok = machineConnection.confirmBedSize(w, h);
            setBedRefused(!ok);
            if (ok) setConfirmBedOpen(false);
          }}
          style={{
            fontSize: "9px",
            padding: "2px 8px",
            cursor: "pointer",
            background: "var(--accent-strong)",
            border: "none",
            color: "#fff",
            borderRadius: "var(--radius-sm)",
          }}
        >
          Confirm
        </button>
        <button
          onClick={() => {
            setBedRefused(false);
            setConfirmBedOpen(false);
          }}
          style={{
            fontSize: "9px",
            padding: "2px 6px",
            cursor: "pointer",
            background: "none",
            border: "1px solid var(--border)",
            color: "var(--text-muted)",
            borderRadius: "var(--radius-sm)",
          }}
        >
          Cancel
        </button>
      </div>
      {bedRefused && (
        <span
          role="alert"
          style={{
            fontSize: "10px",
            fontWeight: 600,
            color: "var(--danger-text)",
            marginTop: "4px",
          }}
        >
          Enter a width and height in mm, both above 0.
        </span>
      )}
    </div>
  );

  const refreshPorts = useCallback(async () => {
    const found = await machineConnection.listPorts();
    setPorts(found);
    if (!selectedPort && found.length > 0) {
      const last = machineConnection.getLastPort();
      const match = found.find((p) => p.name === last?.name);
      setSelectedPort(match ? match.name : found[0].name);
    }
  }, [selectedPort]);

  useEffect(() => {
    refreshPorts();
    if (!machineConnected) {
      machineConnection
        .autoConnect()
        .then((ok) => {
          if (ok) refreshPorts();
        })
        .catch(console.error);
    }
  }, []);

  async function handleConnect() {
    if (machineConnected) {
      await machineConnection.disconnect();
      setConnectionError(null);
    } else {
      if (!selectedPort) {
        addConsoleLine("No port selected", "error");
        return;
      }
      try {
        setConnectionError(null);
        // F14: connect() owns the settings query + $32/unverified warnings so
        // manual and auto connect produce identical output. Only UI-state
        // concerns live here.
        await machineConnection.connect(selectedPort);
      } catch (e) {
        // Display structured error with suggestions
        const err = e as ConnectionError;
        if (err && err.message && err.suggestions) {
          setConnectionError(err);
        } else {
          setConnectionError({
            message: `Connection failed: ${String(e)}`,
            suggestions: ["Check COM port selection", "Verify USB cable is connected"],
          });
        }
      }
    }
  }

  /** Returns true on success so callers (the preview button) can gate on it.
   *  The single loud-failure site for generateGcode: console line is the
   *  durable record; the status line is the 3s transient pointer to it.
   *  gcodeResult is left untouched on failure — the null/stale gates keep
   *  START and FRAME blocked on every failure path.
   *
   *  TB3 publication guard: the generation runs on the inputs its ticket
   *  captured, and publishGeneration decides in one synchronous step whether
   *  the result is published current, published stale, or discarded (another
   *  project, or superseded by a newer generation). The generator's own console
   *  lines are buffered so a discarded run's lines are dropped with it. */
  async function handleGenerateGcode(): Promise<boolean> {
    setSparseImageWarning(false);
    setGenerating(true);
    const buffered: Array<[string, Parameters<GenerationLog>[1]]> = [];
    const log: GenerationLog = (msg, level) => {
      buffered.push([msg, level]);
    };
    const flush = () => {
      for (const [msg, level] of buffered) addConsoleLine(msg, level);
    };
    const ticket = beginGeneration();
    try {
      let result;
      try {
        result = await generateGcode(ticket.inputs, log);
      } catch (e) {
        if (isTicketCurrent(ticket)) {
          flush();
          addConsoleLine(`G-code generation failed: ${e}`, "error");
          setStatusMessage("G-code generation failed — see console");
        } else {
          flush();
          // A dead generation never puts a failure banner over the current one.
          addConsoleLine(
            `G-code generation failed (an earlier generation, superseded or from a different project): ${e}`,
            "error"
          );
        }
        return false;
      }
      const outcome = publishGeneration(ticket, result);
      try {
        return await afterPublish(outcome, result);
      } catch (e) {
        // A post-publication duty threw. The published result stands (the
        // guard owns it); the error is surfaced, with no banner for a dead ticket.
        addConsoleLine(`G-code post-generation step failed: ${e}`, "error");
        if (isTicketCurrent(ticket))
          setStatusMessage("G-code post-generation step failed — see console");
        return false;
      }
    } finally {
      setGenerating(false);
    }

    async function afterPublish(
      outcome: ReturnType<typeof publishGeneration>,
      result: Awaited<ReturnType<typeof generateGcode>>
    ): Promise<boolean> {
      if (outcome === "discarded-project") {
        addConsoleLine(
          `Discarded a G-code generation started in a different project (${buffered.length} generator messages dropped with it)`,
          "info"
        );
        return false;
      }
      if (outcome === "discarded-superseded") {
        addConsoleLine(
          `Discarded an earlier G-code generation: a newer one was started (${buffered.length} generator messages dropped with it)`,
          "info"
        );
        return false;
      }
      if (outcome === "published-stale") {
        flush();
        addConsoleLine(
          "G-code generated, but the design or machine settings changed while it ran. Regenerate before START.",
          "warning"
        );
        return true;
      }
      flush();
      addConsoleLine(
        `G-code generated: ${result.lineCount} lines, ${result.cutDistance.toFixed(1)}mm cut, ~${Math.ceil(result.estimatedTimeSecs)}s`,
        "info"
      );
      // Fix 6: warn if job is long and image objects appear sparse.
      // Reads the ticket's inputs, not live state.
      if (result.estimatedTimeSecs > 30 * 60) {
        const imageObjs = ticket.inputs.objects.filter(
          (o) => o.type === "image" && o.visible && o.imageData
        );
        if (imageObjs.length > 0) {
          const ratios = await Promise.all(
            imageObjs.map((o) => getImageContentRatio(o.imageData!))
          );
          if (!isTicketCurrent(ticket)) {
            addConsoleLine(
              "Skipped the sparse-image check: the project changed or a newer generation started",
              "info"
            );
            return false;
          }
          const avgContent = ratios.reduce((s, r) => s + r, 0) / ratios.length;
          if (avgContent < 0.2) {
            setSparseImageWarning(true);
          }
        }
      }
      return true;
    }
  }

  return (
    <div
      data-motion-panel
      role="group"
      aria-label="Machine controls"
      style={{ borderBottom: "1px solid var(--border)" }}
    >
      <div
        onClick={() => setExpanded(!expanded)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded(!expanded);
          }
        }}
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-label="Machine panel"
        style={{
          padding: "8px 12px",
          fontSize: "11px",
          fontWeight: 600,
          color: "var(--text-primary)",
          textTransform: "uppercase",
          letterSpacing: "0.5px",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          gap: "6px",
        }}
      >
        <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>
          {expanded ? "\u25BC" : "\u25B6"}
        </span>
        Machine
        <span
          style={{
            width: "6px",
            height: "6px",
            borderRadius: "50%",
            background: MACHINE_STATE_COLORS[shownState],
            opacity: shownState === "stale" ? 0.4 : 1,
            marginLeft: "auto",
          }}
        />
        <span
          style={{
            fontSize: "9px",
            color: MACHINE_STATE_COLORS[shownState],
            fontWeight: 400,
            textTransform: "capitalize",
          }}
        >
          {KERF_STATES.has(shownState) ? (
            <span style={{ textTransform: "none" }}>{MACHINE_STATE_LABELS[shownState]}</span>
          ) : (
            shownState
          )}
        </span>
      </div>

      {expanded && (
        <div style={{ padding: "0 8px 8px", display: "flex", flexDirection: "column", gap: "8px" }}>
          {/* Alarm recovery */}
          {machineState === "alarm" &&
            (() => {
              const words = alarmWords({
                consoleLines,
                connectMark,
                resetLock,
                homingSetting,
                startHomesFirst,
              });
              return (
                <div
                  data-testid="alarm-box"
                  style={{
                    background: "rgba(220,50,50,0.1)",
                    border: "1px solid rgba(220,50,50,0.3)",
                    borderRadius: "var(--radius-sm)",
                    padding: "8px",
                    fontSize: "11px",
                  }}
                >
                  <div
                    style={{
                      fontWeight: 600,
                      color: "var(--danger-text)",
                      marginBottom: "4px",
                    }}
                  >
                    {words.title}
                  </div>
                  {/* Two lines kept: sending $H or $X shortens the sentence, and the buttons
                      under it must not move up under the pointer. */}
                  <div
                    style={{
                      color: "var(--text-secondary)",
                      marginBottom: "6px",
                      lineHeight: "16px",
                      minHeight: "32px",
                    }}
                  >
                    {words.cause === null ? words.next : `${words.cause} ${words.next}`}
                  </div>
                  <div style={{ display: "flex", gap: "4px" }}>
                    <button
                      onClick={() => machineConnection.send("$X")}
                      style={{
                        padding: "3px 8px",
                        fontSize: "var(--text-xs)",
                        minHeight: "24px",
                        background: "var(--bg-input)",
                        border: "1px solid var(--border)",
                        borderRadius: "3px",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                      }}
                    >
                      Unlock ($X)
                    </button>
                    <button
                      data-motion
                      onClick={() => machineConnection.send("$H")}
                      disabled={motionPending || homingOff}
                      title={homingOff ? OFF_HOMING : motionPending ? OFF_MOVING : undefined}
                      style={{
                        padding: "3px 8px",
                        fontSize: "var(--text-xs)",
                        minHeight: "24px",
                        background: "var(--bg-input)",
                        border: "1px solid var(--border)",
                        borderRadius: "3px",
                        color: "var(--text-primary)",
                        cursor: motionPending || homingOff ? "not-allowed" : "pointer",
                        opacity: motionPending || homingOff ? 0.4 : 1,
                      }}
                    >
                      Home ($H)
                    </button>
                  </div>
                </div>
              );
            })()}

          {/* Connection */}
          <div style={{ display: "flex", gap: "4px" }}>
            <select
              value={selectedPort}
              onChange={(e) => setSelectedPort(e.target.value)}
              disabled={machineConnected}
              style={{
                flex: 1,
                minWidth: 0,
                background: "var(--bg-input)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
                color: "var(--text-primary)",
                padding: "4px 6px",
                fontSize: "11px",
              }}
            >
              <option value="">Select port...</option>
              {ports.map((p) => (
                <option key={p.name} value={p.name} title={p.portType}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              onClick={refreshPorts}
              disabled={machineConnected}
              title="Refresh ports"
              style={{
                padding: "4px 6px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--border)",
                background: "transparent",
                color: "var(--text-muted)",
                cursor: machineConnected ? "not-allowed" : "pointer",
                fontSize: "11px",
                flexShrink: 0,
              }}
            >
              &#x21BB;
            </button>
            <button
              onClick={handleConnect}
              style={{
                padding: "4px 10px",
                borderRadius: "var(--radius-sm)",
                border: "none",
                fontSize: "11px",
                fontWeight: 600,
                cursor: "pointer",
                background: machineConnected ? "rgba(226,74,74,0.2)" : "rgba(74,226,138,0.2)",
                color: machineConnected ? "var(--danger-text)" : "var(--success)",
                minWidth: "60px",
                flexShrink: 0,
              }}
            >
              {machineConnected ? "Disconnect" : "Connect"}
            </button>
          </div>

          {/* Connection error with suggestions */}
          {shownError && (
            <div
              style={{
                background: "rgba(220,50,50,0.08)",
                border: "1px solid rgba(220,50,50,0.25)",
                borderRadius: "var(--radius-sm)",
                padding: "8px",
                fontSize: "11px",
              }}
            >
              <div style={{ fontWeight: 600, color: "var(--danger-text)", marginBottom: "4px" }}>
                {shownError.message}
              </div>
              <ul style={{ margin: "0", paddingLeft: "16px", color: "var(--text-secondary)" }}>
                {shownError.suggestions.map((s, i) => (
                  <li key={i} style={{ marginBottom: "2px" }}>
                    {s}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Position readout */}
          <div
            style={{
              background: "var(--bg-input)",
              borderRadius: "var(--radius-sm)",
              padding: "6px 8px",
              fontFamily: "var(--font-mono)",
              fontSize: "12px",
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              color: positionFrozen ? "var(--text-muted)" : undefined,
            }}
          >
            {positionFrozen && (
              <span style={{ flexBasis: "100%", fontFamily: "var(--font-sans)", fontSize: "11px" }}>
                Position before the job
              </span>
            )}
            <span>
              X: <strong>{machinePosition.x.toFixed(2)}</strong>
            </span>
            <span>
              Y: <strong>{machinePosition.y.toFixed(2)}</strong>
            </span>
            <span>
              Z: <strong>{machinePosition.z.toFixed(2)}</strong>
            </span>
          </div>

          {/* Workstream A: soft limits banner — three states + enable/disable control */}
          {machineConnected && (
            <div
              style={{
                fontSize: "10px",
                padding: "5px 8px",
                borderRadius: "var(--radius-sm)",
                border: `1px solid ${softLimitsActive ? "rgba(74,226,138,0.2)" : "rgba(226,160,74,0.35)"}`,
                borderLeft: softLimitsActive
                  ? undefined
                  : !grblSoftLimits
                    ? "3px solid var(--accent-warm)"
                    : undefined,
                background: softLimitsActive ? "rgba(74,226,138,0.06)" : "rgba(226,160,74,0.08)",
                color: softLimitsActive ? "var(--success)" : "var(--accent-warm)",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <span>
                {softLimitsActive
                  ? "Soft limits active — firmware will stop before frame edges"
                  : grblSoftLimits && !machineHomed
                    ? "Soft limits INACTIVE — home the machine first ($H)"
                    : "Soft limits OFF — Kerf bounds checks are your only protection"}
              </span>
              {/* SPEC_GAP: Enable/Disable soft limits action */}
              {!softLimitsEnabling &&
                (grblSoftLimits ? (
                  <button
                    onClick={async () => {
                      await machineConnection.send("$20=0");
                      addConsoleLine("$20=0 — soft limits disabled", "info");
                      await machineConnection.queryGrblSettings();
                    }}
                    disabled={lineHeld}
                    title={heldTitle}
                    style={{
                      alignSelf: "flex-start",
                      fontSize: "9px",
                      padding: "2px 6px",
                      background: "var(--bg-input)",
                      border: "1px solid var(--border)",
                      borderRadius: "var(--radius-sm)",
                      color: "var(--text-muted)",
                      cursor: lineHeld ? "not-allowed" : "pointer",
                      opacity: lineHeld ? 0.4 : 1,
                    }}
                  >
                    Disable soft limits ($20=0)
                  </button>
                ) : (
                  <button
                    onClick={() => setSoftLimitsConfirmOpen(true)}
                    style={{
                      alignSelf: "flex-start",
                      fontSize: "9px",
                      padding: "2px 6px",
                      background: "var(--bg-input)",
                      border: "1px solid var(--border)",
                      borderRadius: "var(--radius-sm)",
                      color: "var(--text-muted)",
                      cursor: "pointer",
                    }}
                  >
                    Enable soft limits…
                  </button>
                ))}
              {/* Enable confirmation — inline, same pattern as bed confirm */}
              {softLimitsConfirmOpen && !grblSoftLimits && (
                <div
                  style={{
                    marginTop: "2px",
                    padding: "6px 8px",
                    background: "var(--bg-input)",
                    borderLeft: "2px solid var(--accent-warm)",
                    borderRadius: "var(--radius-sm)",
                    fontSize: "9px",
                    color: "var(--text-secondary)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "5px",
                  }}
                >
                  <span style={{ fontWeight: 600, color: "var(--accent-warm)" }}>
                    Enabling soft limits writes $22=1 (homing required) and $20=1.
                  </span>
                  <span>
                    GRBL will require a homing cycle at every power-on. If your machine has no
                    working limit switches this will lock up on the next start.
                  </span>
                  <span style={{ fontWeight: 600 }}>
                    Only proceed if you have working limit switches installed and tested.
                  </span>
                  <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                    <button
                      onClick={async () => {
                        setSoftLimitsEnabling(true);
                        setSoftLimitsConfirmOpen(false);
                        try {
                          await machineConnection.send("$22=1");
                          addConsoleLine("$22=1 — homing cycle enabled", "info");
                          await machineConnection.send("$20=1");
                          addConsoleLine("$20=1 — soft limits enabled", "info");
                          await machineConnection.queryGrblSettings();
                          addConsoleLine("Soft limits enabled. Run Home ($H) to activate.", "info");
                        } finally {
                          setSoftLimitsEnabling(false);
                        }
                      }}
                      disabled={lineHeld}
                      title={heldTitle}
                      style={{
                        fontSize: "9px",
                        padding: "2px 8px",
                        cursor: lineHeld ? "not-allowed" : "pointer",
                        opacity: lineHeld ? 0.4 : 1,
                        background: "var(--accent-strong)",
                        border: "none",
                        color: "#fff",
                        borderRadius: "var(--radius-sm)",
                      }}
                    >
                      I have limit switches — Enable
                    </button>
                    <button
                      onClick={() => setSoftLimitsConfirmOpen(false)}
                      style={{
                        fontSize: "9px",
                        padding: "2px 6px",
                        cursor: "pointer",
                        background: "none",
                        border: "1px solid var(--border)",
                        color: "var(--text-muted)",
                        borderRadius: "var(--radius-sm)",
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Lever 1: laser mode ($32) banner — two states: warning+action or confirmed */}
          {machineConnected && !grblLaserMode && (
            <div
              style={{
                fontSize: "10px",
                padding: "5px 8px",
                borderRadius: "var(--radius-sm)",
                border: "3px solid var(--danger)",
                borderLeft: "3px solid var(--danger)",
                background: "rgba(226,74,74,0.08)",
                color: "var(--danger-text)",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <span style={{ fontWeight: 600 }}>
                {powerScaleUnread
                  ? "The machine sent no usable power scale ($30). Read it again, or set it in Machine Settings."
                  : "Laser mode ($32) is off. Variable power (M4) won't follow the head's speed, and the laser can fire during travel."}
              </span>
              {!enablingLaserMode ? (
                <button
                  disabled={laserModeOff !== null}
                  title={laserModeOff ?? undefined}
                  onClick={async () => {
                    const now = useStore.getState(); // not as last drawn
                    if (now.jobRunning || now.stopOutcome?.phase === "pending") return;
                    setEnablingLaserMode(true);
                    // Laser mode is already on when only $30 is missing: read, write nothing.
                    if (powerScaleUnread) {
                      await machineConnection.readbackGrblSettings({ laserModeOnly: true });
                    } else {
                      await machineConnection.enableLaserMode();
                    }
                    setEnablingLaserMode(false);
                  }}
                  style={{
                    alignSelf: "flex-start",
                    fontSize: "var(--text-xs)",
                    minHeight: "24px",
                    padding: "2px 8px",
                    background: "var(--danger-strong)",
                    border: "none",
                    borderRadius: "var(--radius-sm)",
                    color: "#fff",
                    cursor: laserModeOff !== null ? "not-allowed" : "pointer",
                    fontWeight: 600,
                  }}
                >
                  {powerScaleUnread ? "Read $30 Again" : "Enable Laser Mode ($32=1)"}
                </button>
              ) : (
                <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>
                  {powerScaleUnread ? "Reading $30…" : "Sending $32=1…"}
                </span>
              )}
              {laserModeOff !== null && <span>{laserModeOff}</span>}
            </div>
          )}
          {machineConnected && grblLaserMode && (
            <div
              style={{
                fontSize: "10px",
                padding: "4px 8px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid rgba(74,226,138,0.2)",
                background: "rgba(74,226,138,0.06)",
                color: "var(--success)",
              }}
            >
              Laser mode ($32=1) — M4 dynamic power active
            </div>
          )}

          {/* Workstream B: work coordinate offset warning, and the question about a lost origin */}
          {machineConnected && (offsetShown || originQuestion !== null || originSettling) && (
            <div
              ref={originBox}
              data-testid="origin-box"
              style={{
                flexShrink: originSettling ? 0 : undefined,
                overflow: originSettling ? "hidden" : undefined,
                fontSize: "var(--text-xs)",
                padding: "5px 8px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid rgba(226,160,74,0.3)",
                background: "rgba(226,160,74,0.06)",
                color: "var(--warning)",
                display: "flex",
                flexDirection: "column",
                gap: "3px",
              }}
            >
              {(originQuestion !== null || originSettling) && (
                <div
                  data-testid="origin-question"
                  style={{ display: "flex", flexDirection: "column", gap: "3px" }}
                >
                  {originSettling ? (
                    <span role={settledOffset ? undefined : "status"}>
                      {settledOffset ? OFFSET_GONE : ORIGIN_SETTLED}
                    </span>
                  ) : originTaken ? (
                    <span>{ORIGIN_TAKEN}</span>
                  ) : (
                    <>
                      <span style={{ fontWeight: 600 }}>
                        {originDoubt(originQuestion, originMemory).what}
                      </span>
                      {/* Two lines kept: what to do changes as `$22` is read. */}
                      <span
                        style={{
                          color: "var(--text-secondary)",
                          lineHeight: "16px",
                          minHeight: "32px",
                        }}
                      >
                        {originNext}
                      </span>
                    </>
                  )}
                  <div
                    style={{
                      display: settledOffset ? "none" : "flex",
                      gap: "4px",
                      flexWrap: "wrap",
                    }}
                  >
                    {/* Always here. Homed, or on a machine that doesn't home, it is hidden and
                        keeps its place, so that no button beside it ever slides. */}
                    <OriginButton
                      label="Home"
                      motion
                      hidden={originSettable}
                      off={originSettling ? ORIGIN_SETTLED : homeOff ? homeTitle : null}
                      title={homeTitle}
                      onClick={goHome}
                    />
                    <OriginButton
                      label="Set It Again"
                      off={setAgainOff}
                      onClick={() => answerOrigin("setAgain")}
                    />
                    <OriginButton
                      label="Use the Bed Corner"
                      off={originOff}
                      onClick={() => answerOrigin("bedCorner")}
                    />
                  </div>
                  {/* Always two lines tall: a jog turns both buttons off for a moment, and the
                      jog pad below must not move under the pointer. */}
                  <div
                    data-testid="origin-note"
                    style={{
                      flexShrink: 0,
                      height: "32px",
                      lineHeight: "16px",
                      color: "var(--text-secondary)",
                      overflow: "hidden",
                    }}
                  >
                    {originNote !== null ? (
                      <span role={originOff === null ? "alert" : undefined}>{originNote}</span>
                    ) : originSettling ? null : (
                      <span>{BED_CORNER_BURNS}</span>
                    )}
                  </div>
                </div>
              )}
              {offsetShown && (
                <span>
                  {Number.isFinite(workCoordOffset.x) && Number.isFinite(workCoordOffset.y) ? (
                    <>
                      Work origin offset: X{workCoordOffset.x.toFixed(3)} Y
                      {workCoordOffset.y.toFixed(3)} from machine zero
                    </>
                  ) : (
                    "The machine hasn't reported where its work origin is yet."
                  )}
                </span>
              )}
              {/* What the short reason above START leaves out. */}
              {offsetShown &&
                Number.isFinite(workCoordOffset.x) &&
                Number.isFinite(workCoordOffset.y) && (
                  <span
                    data-testid="offset-detail"
                    style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}
                  >
                    {trustUnitsMm
                      ? "If a job lands off the bed, press Clear offset, set the origin somewhere else, or move or resize the design."
                      : "These numbers may be in inches, because Kerf hasn't read $13=0 (positions in mm) from the machine. Send $13=0 and then $$ in the console, or press Clear offset."}{" "}
                    Clear offset doesn't remove an origin stored in the controller (G54).
                  </span>
                )}
              {offsetShown && (
                <button
                  onClick={() => machineConnection.send("G92.1")}
                  disabled={lineHeld}
                  title={heldTitle}
                  style={{
                    alignSelf: "flex-start",
                    fontSize: "var(--text-xs)",
                    minHeight: "24px",
                    padding: "2px 6px",
                    background: "var(--bg-input)",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    color: "var(--text-muted)",
                    cursor: lineHeld ? "not-allowed" : "pointer",
                    opacity: lineHeld ? 0.4 : 1,
                  }}
                >
                  Clear offset (G92.1)
                </button>
              )}
            </div>
          )}

          {/* Workstream E: unverified bed size prompt (S3: plain words, kerf-f1 a) */}
          {machineConnected && !workspaceVerified && (
            <div
              style={{
                fontSize: "10px",
                padding: "6px 8px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid rgba(226,74,74,0.35)",
                background: "rgba(226,74,74,0.06)",
                color: "var(--danger-text)",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <span style={{ fontWeight: 600 }}>Bed size unconfirmed</span>
              <span style={{ color: "var(--text-secondary)" }}>
                Check the bed size, and Origin below, before jogging or cutting. The size offered
                may come from the project you opened.
              </span>
              {!confirmBedOpen ? (
                <button
                  onClick={openBedInputs}
                  style={{
                    alignSelf: "flex-start",
                    fontSize: "9px",
                    padding: "2px 8px",
                    background: "var(--bg-input)",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    color: "var(--text-primary)",
                    cursor: "pointer",
                  }}
                >
                  Set bed size
                </button>
              ) : (
                bedInputs
              )}
            </div>
          )}

          {/* S3 kerf-f1 (b): a bed the operator set is visible and changeable */}
          {machineConnected &&
            workspaceVerified &&
            bedSource !== null &&
            bedSource !== "machine" && (
              <div
                style={{
                  fontSize: "10px",
                  color: "var(--text-secondary)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <span>
                    Bed {workspaceWidth} × {workspaceHeight} mm —{" "}
                    {bedSource === "remembered"
                      ? "you confirmed this size earlier."
                      : bedSource === "confirmed"
                        ? "confirmed."
                        : "confirmed for this session."}
                  </span>
                  {!confirmBedOpen && (
                    <button
                      onClick={openBedInputs}
                      style={{
                        fontSize: "9px",
                        padding: "1px 6px",
                        background: "none",
                        border: "1px solid var(--border)",
                        borderRadius: "var(--radius-sm)",
                        color: "var(--text-secondary)",
                        cursor: "pointer",
                      }}
                    >
                      Change
                    </button>
                  )}
                </div>
                {confirmBedOpen && bedInputs}
              </div>
            )}

          {/* Laser power max (S-value / $30) */}
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span
              style={{
                fontSize: "10px",
                color: "var(--text-muted)",
                minWidth: "50px",
                textTransform: "uppercase",
                letterSpacing: "0.3px",
              }}
            >
              Power max ($30)
            </span>
            <input
              type="number"
              min="1"
              max="65535"
              value={grblSValueMax}
              onChange={(e) => setGrblSValueMax(Math.max(1, Number(e.target.value)))}
              aria-label="Power max ($30)"
              // Connected, the machine's own $30 is the only right number.
              readOnly={machineConnected}
              title={machineConnected ? "While connected, set this in Machine Settings" : undefined}
              style={{
                width: "60px",
                background: "var(--bg-input)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
                color: machineConnected ? "var(--text-secondary)" : "var(--text-primary)",
                padding: "3px 6px",
                fontSize: "11px",
                textAlign: "right",
              }}
            />
            {!machineConnected && (
              <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                Used until you connect
              </span>
            )}
          </div>

          {/* Jog controls — collapsed by default */}
          <CollapsibleSection
            title={`Positioning (${jogStep}mm)`}
            open={positioningOpen}
            onToggle={() => setPositioningOpen((v) => !v)}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "2px",
                padding: "8px",
              }}
            >
              {/* Jen Stage 3 C1: a fixed 3-line box so the pad never moves. */}
              <div
                data-testid="jog-note-slot"
                style={{
                  alignSelf: "stretch",
                  height: "45px",
                  marginBottom: "4px",
                  overflow: "hidden",
                }}
              >
                {jogNote !== null && (
                  <div
                    data-testid="jog-blocked-note"
                    title={jogNote}
                    style={{
                      fontSize: "10px",
                      lineHeight: "15px",
                      color: jogFlash !== null ? "var(--accent-warm)" : "var(--text-secondary)",
                      textAlign: "center",
                      display: "-webkit-box",
                      WebkitLineClamp: 3,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {jogNote}
                  </div>
                )}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 32px)", gap: "2px" }}>
                <div />
                <JogButton
                  label="&#x25B2;"
                  onClick={() => jogAndReport("Y", jogStep)}
                  title={jogBlocked ?? "Y+"}
                  disabled={jogBlocked !== null}
                />
                <div />
                <JogButton
                  label="&#x25C0;"
                  onClick={() => jogAndReport("X", -jogStep)}
                  title={jogBlocked ?? "X-"}
                  disabled={jogBlocked !== null}
                />
                <JogButton
                  label="&#x2302;"
                  onClick={goHome}
                  title={homeTitle}
                  accent={!homeOff}
                  disabled={homeOff}
                />
                <JogButton
                  label="&#x25B6;"
                  onClick={() => jogAndReport("X", jogStep)}
                  title={jogBlocked ?? "X+"}
                  disabled={jogBlocked !== null}
                />
                <div />
                <JogButton
                  label="&#x25BC;"
                  onClick={() => jogAndReport("Y", -jogStep)}
                  title={jogBlocked ?? "Y-"}
                  disabled={jogBlocked !== null}
                />
                <div />
              </div>
              {/* Step size */}
              <div style={{ display: "flex", gap: "2px", marginTop: "4px" }}>
                {[0.1, 1, 10, 50].map((s) => (
                  <button
                    key={s}
                    onClick={() => setJogStep(s)}
                    style={{
                      padding: "2px 6px",
                      borderRadius: "3px",
                      fontSize: "9px",
                      border: `1px solid ${jogStep === s ? "var(--accent)" : "var(--border)"}`,
                      background: jogStep === s ? "rgba(74,144,226,0.15)" : "transparent",
                      color: jogStep === s ? "var(--accent-text)" : "var(--text-muted)",
                      cursor: "pointer",
                      fontWeight: 600,
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          </CollapsibleSection>

          {/* Action buttons */}
          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
            <ActionButton
              motion
              label="Fire"
              color="var(--accent-warm)"
              disabled={!machineConnected || machineState !== "idle" || lineHeld || statusStale}
              title={heldTitle ?? (machineConnected && statusStale ? OFF_STALE : undefined)}
              onClick={fireTest}
            />
            <ActionButton
              motion
              label="Home"
              color="var(--accent-text)"
              disabled={homeOff}
              title={homeTitle}
              onClick={goHome}
            />
            <ActionButton
              label="Set Origin"
              color="var(--text-secondary)"
              disabled={!machineConnected || originSetOff !== null}
              title={
                !machineConnected
                  ? OFF_LINK
                  : originSetOff === ORIGIN_HOME_FIRST
                    ? SET_ORIGIN_HOME_FIRST
                    : (originSetOff ?? undefined)
              }
              onClick={() => {
                if (originSetHeldNow() === null) machineConnection.setOrigin();
              }}
            />
            <button
              onClick={() =>
                setActiveTool(activeTool === "positionLaser" ? "select" : "positionLaser")
              }
              disabled={positionBlocked !== null}
              title={positionBlocked ?? undefined}
              style={{
                padding: "4px 8px",
                borderRadius: "var(--radius-sm)",
                border: `1px solid ${activeTool === "positionLaser" ? "var(--accent)" : "color-mix(in srgb, var(--accent) 20%, transparent)"}`,
                background:
                  activeTool === "positionLaser"
                    ? "rgba(74,144,226,0.25)"
                    : "rgba(74,144,226,0.08)",
                color: positionBlocked !== null ? "var(--text-muted)" : "var(--accent-text)",
                fontSize: "10px",
                fontWeight: 600,
                cursor: positionBlocked !== null ? "not-allowed" : "pointer",
                textTransform: "uppercase",
                opacity: positionBlocked !== null ? 0.4 : 1,
              }}
            >
              Position
            </button>
          </div>

          {/* Why Fire, Home and Set Origin can't be used, a line each where the reasons differ.
              Always two lines tall, so nothing below it moves. A line alone may wrap into both. */}
          <div
            data-testid="machine-off-line"
            style={{
              flexShrink: 0,
              height: "32px",
              lineHeight: "16px",
              fontSize: "var(--text-xs)",
              color: "var(--text-secondary)",
              overflow: "hidden",
            }}
          >
            {offLines.map((line) => (
              <div
                key={line}
                title={line}
                style={{
                  whiteSpace: offLines.length === 1 ? "normal" : "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {line}
              </div>
            ))}
          </div>

          {/* Start Corner selector */}
          <div>
            <div
              style={{
                fontSize: "10px",
                color: "var(--text-muted)",
                textTransform: "uppercase",
                letterSpacing: "0.3px",
                marginBottom: "4px",
              }}
            >
              Start Corner
            </div>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                marginBottom: "6px",
                fontSize: "10px",
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={originTop}
                onChange={(e) => setOriginTop(e.target.checked)}
              />
              Origin top-left (Y=0 at top)
            </label>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 32px)",
                gridTemplateRows: "repeat(3, 32px)",
                gap: "2px",
                width: "fit-content",
                margin: "0 auto",
              }}
            >
              <StartCornerButton corner="topLeft" active={startCorner} onClick={setStartCorner} />
              <div />
              <StartCornerButton corner="topRight" active={startCorner} onClick={setStartCorner} />
              <div />
              <StartCornerButton corner="center" active={startCorner} onClick={setStartCorner} />
              <div />
              <StartCornerButton
                corner="bottomLeft"
                active={startCorner}
                onClick={setStartCorner}
              />
              <div />
              <StartCornerButton
                corner="bottomRight"
                active={startCorner}
                onClick={setStartCorner}
              />
            </div>
          </div>

          {/* Generate + Preview buttons */}
          <div style={{ display: "flex", gap: "4px" }}>
            <button
              onClick={handleGenerateGcode}
              disabled={generating}
              title={gcodeStale ? "Design changed -- regenerate" : undefined}
              style={{
                flex: 1,
                padding: "5px",
                borderRadius: "var(--radius-sm)",
                border: gcodeStale
                  ? "1px solid var(--accent-warm)"
                  : "1px solid color-mix(in srgb, var(--accent) 20%, transparent)",
                fontSize: "10px",
                fontWeight: 600,
                cursor: "pointer",
                background: gcodeStale ? "rgba(196,165,123,0.15)" : "rgba(74,144,226,0.1)",
                color: gcodeStale ? "var(--accent-warm)" : "var(--accent-text)",
                textTransform: "uppercase",
                opacity: generating ? 0.5 : 1,
              }}
            >
              {generating ? "Generating..." : gcodeStale ? "Regenerate G-code" : "Generate G-code"}
            </button>
            <button
              onClick={() => {
                // Gate the preview open on generation success — a failed
                // first generation must not open an empty preview.
                if (!gcodeResult)
                  handleGenerateGcode().then((ok) => {
                    if (ok) setPreviewVisible(true);
                  });
                else setPreviewVisible(true);
              }}
              disabled={generating}
              style={{
                padding: "5px 10px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--accent-warm)33",
                fontSize: "10px",
                fontWeight: 600,
                cursor: generating ? "not-allowed" : "pointer",
                background: "rgba(196,165,123,0.1)",
                color: "var(--accent-warm)",
                textTransform: "uppercase",
                opacity: generating ? 0.5 : 1,
              }}
            >
              Preview
            </button>
          </div>

          {/* Job stats (if gcode generated) */}
          {gcodeResult && (
            <div
              style={{
                background: "var(--bg-input)",
                borderRadius: "var(--radius-sm)",
                padding: "6px 8px",
                fontSize: "10px",
                color: "var(--text-secondary)",
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "2px 8px",
              }}
            >
              <span>Lines: {gcodeResult.lineCount}</span>
              <span>Cut: {gcodeResult.cutDistance.toFixed(1)}mm</span>
              <span>Travel: {gcodeResult.travelDistance.toFixed(1)}mm</span>
              <span>Time: ~{formatTime(gcodeResult.estimatedTimeSecs)}</span>
            </div>
          )}

          {/* Fix 6: sparse image guidance — shown when engraving a mostly-empty image */}
          {sparseImageWarning && (
            <div
              style={{
                padding: "8px 10px",
                background: "rgba(226,160,74,0.1)",
                border: "1px solid rgba(226,160,74,0.3)",
                borderRadius: "var(--radius-sm)",
                fontSize: "11px",
                color: "var(--accent-warm)",
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: "4px" }}>
                This image is mostly empty space.
              </div>
              <div style={{ color: "var(--text-secondary)", marginBottom: "8px" }}>
                Tracing to vectors would be much faster. Select the image and press Alt+T to trace.
              </div>
              <div style={{ display: "flex", gap: "6px" }}>
                <button
                  onClick={() => {
                    const s = useStore.getState();
                    const img = s.objects.find((o) => o.type === "image" && o.visible);
                    if (img) s.setSelectedIds([img.id]);
                    setSparseImageWarning(false);
                  }}
                  style={{
                    fontSize: "11px",
                    padding: "3px 10px",
                    cursor: "pointer",
                    background: "var(--accent-warm)",
                    border: "none",
                    color: "#fff",
                    borderRadius: "var(--radius-sm)",
                  }}
                >
                  Select Image
                </button>
                <button
                  onClick={() => setSparseImageWarning(false)}
                  style={{
                    fontSize: "11px",
                    padding: "3px 10px",
                    cursor: "pointer",
                    background: "none",
                    border: "1px solid var(--border)",
                    color: "var(--text-secondary)",
                    borderRadius: "var(--radius-sm)",
                  }}
                >
                  Continue
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A button of the origin box: Home, or an answer to the question about the work origin. `off` is
 *  why it can't be used now. A `hidden` one keeps its place and can't be pressed. */
function OriginButton({
  label,
  off,
  onClick,
  title,
  motion,
  hidden,
}: {
  label: string;
  off: string | null;
  onClick: () => void;
  /** Shown on hover while it can be used. */
  title?: string;
  /** Moves the head or fires. */
  motion?: boolean;
  hidden?: boolean;
}) {
  const enterHeld = useRef(false);
  return (
    <button
      data-motion={motion || undefined}
      onClick={onClick}
      // A held Enter clicks again and again. Space clicks once, on its release. The note is
      // needed because WebKitGTK can mark a first press as a repeat (lib/stopKey).
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        if (e.repeat && enterHeld.current) e.preventDefault();
        enterHeld.current = true;
      }}
      onKeyUp={(e) => {
        if (e.key === "Enter") enterHeld.current = false;
      }}
      disabled={hidden || off !== null}
      title={off ?? title}
      style={{
        visibility: hidden ? "hidden" : undefined,
        fontSize: "var(--text-xs)",
        minHeight: "24px",
        padding: "2px 8px",
        background: "var(--bg-input)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        color: "var(--text-primary)",
        cursor: off !== null ? "not-allowed" : "pointer",
        opacity: off !== null ? 0.4 : 1,
      }}
    >
      {label}
    </button>
  );
}

function JogButton({
  label,
  onClick,
  title,
  accent,
  disabled,
}: {
  label: string;
  onClick: () => void;
  title: string;
  accent?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      data-motion
      onClick={disabled ? undefined : onClick}
      title={title}
      disabled={disabled}
      style={{
        width: "32px",
        height: "32px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: accent ? "rgba(74,144,226,0.15)" : "var(--bg-input)",
        border: `1px solid ${accent ? "var(--accent)" : "var(--border)"}`,
        borderRadius: "var(--radius-sm)",
        color: accent ? "var(--accent-text)" : "var(--text-primary)",
        cursor: disabled ? "not-allowed" : "pointer",
        fontSize: "14px",
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {label}
    </button>
  );
}

const CORNER_DOT_POSITIONS: Record<StartCorner, { cx: number; cy: number }> = {
  topLeft: { cx: 2, cy: 2 },
  topRight: { cx: 18, cy: 2 },
  bottomLeft: { cx: 2, cy: 18 },
  bottomRight: { cx: 18, cy: 18 },
  center: { cx: 10, cy: 10 },
};

const CORNER_LABELS: Record<StartCorner, string> = {
  topLeft: "Top Left",
  topRight: "Top Right",
  bottomLeft: "Bottom Left",
  bottomRight: "Bottom Right",
  center: "Center",
};

function StartCornerButton({
  corner,
  active,
  onClick,
}: {
  corner: StartCorner;
  active: StartCorner;
  onClick: (c: StartCorner) => void;
}) {
  const isActive = active === corner;
  const dot = CORNER_DOT_POSITIONS[corner];

  return (
    <button
      onClick={() => onClick(corner)}
      aria-label={CORNER_LABELS[corner]}
      style={{
        width: "32px",
        height: "32px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "var(--radius-sm)",
        cursor: "pointer",
        border: isActive ? "1px solid var(--accent)" : "1px solid var(--border)",
        background: isActive ? "rgba(74,144,226,0.15)" : "var(--bg-input)",
        fontSize: 0,
        transition: "background 100ms ease, border-color 100ms ease",
        color: isActive ? "var(--accent-text)" : "var(--text-muted)",
      }}
      onMouseEnter={(e) => {
        if (!isActive) {
          e.currentTarget.style.background = "var(--bg-hover)";
          e.currentTarget.style.borderColor = "rgba(255,255,255,0.15)";
        }
      }}
      onMouseLeave={(e) => {
        if (!isActive) {
          e.currentTarget.style.background = "var(--bg-input)";
          e.currentTarget.style.borderColor = "var(--border)";
        }
      }}
    >
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
        <rect
          x="2"
          y="2"
          width="16"
          height="16"
          rx="1"
          stroke="currentColor"
          strokeWidth="1"
          fill="none"
        />
        <circle cx={dot.cx} cy={dot.cy} r="2" fill="currentColor" />
      </svg>
    </button>
  );
}

function ActionButton({
  label,
  color,
  onClick,
  disabled,
  title,
  motion,
}: {
  label: string;
  color: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  /** Moves the head or fires. */
  motion?: boolean;
}) {
  return (
    <button
      data-motion={motion || undefined}
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        padding: "4px 8px",
        borderRadius: "var(--radius-sm)",
        border: `1px solid color-mix(in srgb, ${color} 20%, transparent)`,
        background: `color-mix(in srgb, ${color} 8%, transparent)`,
        color,
        fontSize: "10px",
        fontWeight: 600,
        cursor: disabled ? "not-allowed" : "pointer",
        textTransform: "uppercase",
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {label}
    </button>
  );
}
