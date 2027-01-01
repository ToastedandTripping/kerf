import { useState, useRef, useLayoutEffect } from "react";
import { useStore, type AppState } from "../../app/store";
import { streamJob } from "../../lib/machine/jobStream";
import { beginJobSession } from "../../lib/machine/jobSession";
import { canStartJob, gcodeExtents, jobChanged, type JobGate } from "../../lib/machine/canStartJob";
import { stopsPosted } from "../../lib/machine/activityLedger";
import { useEscapeClose } from "../../lib/hooks/useEscapeClose";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";
import { clampSpeed, effectiveMaxSpeed } from "../../lib/speedScale";
import { NumberField } from "../ui/NumberField";
import { releaseStartHold, takeStartHold } from "../ui/startHold";
import {
  generateFrameGcode,
  generateMaterialTestGcode,
  materialTestOutline,
  type MaterialTestOptions,
  type PowerMode,
  type TestBorder,
} from "../../lib/machine/materialTestGcode";
import { cutLayerForTest } from "../../lib/fileOps/importLayers";
import type { Layer } from "../../app/types";
import { TEST_HOMES_FIRST_LINE, TEST_HOMES_FIRST_SHORT } from "./jobBarPresentation";

interface Props {
  open: boolean;
  onClose: () => void;
}

/** A preset sets the grid. How it burns comes from the Cut layer. */
type Preset = Omit<MaterialTestOptions, "powerMode" | "passes" | "border"> & {
  cutBorder: boolean;
};

const PRESETS: Record<string, Preset> = {
  "Quick Cut": {
    powerMin: 50,
    powerMax: 100,
    powerSteps: 4,
    speedMin: 300,
    speedMax: 800,
    speedSteps: 4,
    cellWidth: 8,
    cellHeight: 8,
    cellGap: 3,
    mode: "cut",
    labels: true,
    cutBorder: true,
  },
  "Quick Engrave": {
    powerMin: 20,
    powerMax: 60,
    powerSteps: 4,
    speedMin: 3000,
    speedMax: 12000,
    speedSteps: 4,
    cellWidth: 8,
    cellHeight: 8,
    cellGap: 3,
    mode: "fill",
    labels: true,
    cutBorder: true,
  },
  "Full Cut": {
    powerMin: 10,
    powerMax: 100,
    powerSteps: 10,
    speedMin: 100,
    speedMax: 1200,
    speedSteps: 10,
    cellWidth: 10,
    cellHeight: 10,
    cellGap: 3,
    mode: "cut",
    labels: true,
    cutBorder: true,
  },
  "Full Engrave": {
    powerMin: 10,
    powerMax: 80,
    powerSteps: 10,
    speedMin: 1000,
    speedMax: 18000,
    speedSteps: 10,
    cellWidth: 10,
    cellHeight: 10,
    cellGap: 3,
    mode: "fill",
    labels: true,
    cutBorder: true,
  },
};

const MODE_NAMES: Record<PowerMode, string> = { M3: "Constant (M3)", M4: "Variable (M4)" };

const passCount = (passes: number): string => `${passes} ${passes === 1 ? "pass" : "passes"}`;

type CellMode = MaterialTestOptions["mode"];

/** The power mode the person pressed for each kind of cell. Null follows the default. */
type PickedModes = Record<CellMode, PowerMode | null>;
const NONE_PICKED: PickedModes = { cut: null, fill: null };

/** A speed as the engine writes its F word: whole, and a half goes to the even number. */
function engineFeed(speed: number): number {
  const up = Math.round(speed);
  return up - speed === 0.5 && up % 2 === 1 ? up - 1 : up;
}

/** What the test takes from the Cut layer, and nothing else of it: kerf, leads, overcut,
 *  tabs and perforation would change a cell's shape. The mode is read as the engine reads it.
 *  Power and speed go out as a real Cut job sends them, over the machine's limit too: at
 *  variable power the controller scales by the programmed speed, so a lower one burns hotter. */
function burnOfCut(layers: readonly Layer[]): { cut: TestBorder | null; why: string | null } {
  const { layer, why } = cutLayerForTest(layers);
  if (!layer) return { cut: null, why };
  const cut: TestBorder = {
    power: layer.power,
    speed: engineFeed(layer.speed),
    passes: Math.max(1, Math.round(layer.passes)),
    powerMode: layer.powerMode === "variable" ? "M4" : "M3",
  };
  return { cut, why: null };
}

type Burn = Pick<MaterialTestOptions, "powerMode" | "passes" | "border">;

/** How this test burns: all that its program takes from Cut or from the mode buttons.
 *  Cut's mode is for cut cells only. Anything else is variable until a button is pressed. */
function burnFrom(
  cut: TestBorder | null,
  mode: CellMode,
  picked: PickedModes,
  cutBorder: boolean
): Burn {
  const cells = mode === "cut" ? cut : null;
  return {
    powerMode: picked[mode] ?? cells?.powerMode ?? "M4",
    passes: cells?.passes ?? 1,
    border: cutBorder ? cut : null,
  };
}

/** What will burn, in words, before Send. `note` is what the person may not expect. */
function burnWords(
  mode: CellMode,
  { powerMode, passes, border }: Burn,
  cut: TestBorder | null,
  why: string | null,
  /** The slower axis's top speed. Null until the machine has said. */
  machineLimit: number | null
): { cells: string; note: string | null; border: string | null } {
  const matches = mode === "cut" && cut !== null && powerMode === cut.powerMode;
  const numbers = `${MODE_NAMES[powerMode]}, ${passCount(passes)}`;
  let note: string | null = null;
  if (!cut) note = `${why}, so the border is left out.`;
  else if (mode === "cut" && !matches) {
    note = `Your Cut layer uses ${MODE_NAMES[cut.powerMode]}, so this test won't match it.`;
  }
  // Where the cells already say Cut's mode and passes, the border doesn't repeat them.
  const rest =
    border && !matches ? `, ${passCount(border.passes)}, ${MODE_NAMES[border.powerMode]}` : "";
  const limit =
    border && machineLimit !== null && border.speed > machineLimit
      ? ` (machine limit ${machineLimit})`
      : "";
  return {
    cells: matches ? `Cells use Cut's mode and passes: ${numbers}.` : `Cells use ${numbers}.`,
    note,
    border: border
      ? `The border uses all of Cut: ${border.power}%, ${border.speed} mm/min${limit}${rest}.`
      : null,
  };
}

const BOX_WIDTH = 70;

/** One height in every state, as the job bar has, so the button row at the foot
 *  never moves. The boxes above it scroll when the app window is short. */
const WINDOW_HEIGHT = { height: "90vh", maxHeight: "680px" } as const;

/** Room for a message of two lines; a longer one scrolls inside it. */
const MESSAGE_SLOT_HEIGHT = "52px";

/** Room for four lines of the words that say what will burn. */
const BURNS_HEIGHT = "5.6em";

const GRID_TOO_BIG = "The grid is too big for the bed. Use fewer steps or smaller cells.";

const messageStyle: React.CSSProperties = {
  borderRadius: "var(--radius-sm)",
  padding: "8px 10px",
  fontSize: "var(--text-xs)",
  lineHeight: 1.4,
  overflowWrap: "anywhere",
};

/** Every box's line lands in the empty room right of the Steps and Gap boxes:
 *  for the first two boxes of a group that is one row down. */
const lineAt: Record<"left" | "right" | "below", React.CSSProperties> = {
  left: { left: BOX_WIDTH + 8, top: "calc(100% + 4px)", transform: "none", maxWidth: "184px" },
  right: { left: -(BOX_WIDTH + 8), top: "calc(100% + 4px)", transform: "none", maxWidth: "184px" },
  below: { maxWidth: "184px" },
};

const percent = (n: number) => Math.max(1, Math.min(100, n));
const stepCount = (n: number) => Math.max(1, Math.min(20, n));

const labelStyle: React.CSSProperties = {
  fontSize: "11px",
  color: "var(--text-secondary)",
  minWidth: "70px",
};

/**
 * A door's second look, on the store as it is then. The program's text is fixed at the press, so
 * what is compared first is what it was built for: the machine's power scale ($30) and origin,
 * and what a test that burns took from the Cut layer (`burnKept`). Then the gate judges that
 * text's own extents.
 */
function regateFor(
  gcode: string,
  builtFor: { sValueMax: number; originTop: boolean; burnKept?: (now: AppState) => boolean },
  button: string
): () => JobGate {
  const ext = gcodeExtents(gcode);
  return () => {
    const now = useStore.getState();
    if (now.grblSValueMax !== builtFor.sValueMax || now.originTop !== builtFor.originTop) {
      return jobChanged(button);
    }
    if (builtFor.burnKept && !builtFor.burnKept(now)) return jobChanged(button);
    // This job set the flag itself.
    return canStartJob({ ...now, jobRunning: false }, ext);
  };
}

export function MaterialTestDialog({ open, onClose }: Props) {
  const [powerMin, setPowerMin] = useState(10);
  const [powerMax, setPowerMax] = useState(100);
  const [powerSteps, setPowerSteps] = useState(5);
  const [speedMin, setSpeedMin] = useState(300);
  const [speedMax, setSpeedMax] = useState(3000);
  const [speedSteps, setSpeedSteps] = useState(5);
  const [cellWidth, setCellWidth] = useState(10);
  const [cellHeight, setCellHeight] = useState(10);
  const [cellGap, setCellGap] = useState(2);
  const [mode, setMode] = useState<"cut" | "fill">("cut");
  const [picked, setPicked] = useState(NONE_PICKED);
  const [labels, setLabels] = useState(true);
  const [cutBorder, setCutBorder] = useState(true);

  // Scalar selectors only — never return a new object/array (React Error 185)
  const jobRunning = useStore((s) => s.jobRunning);
  const grblSValueMax = useStore((s) => s.grblSValueMax);
  const grblMaxFeedRateX = useStore((s) => s.grblMaxFeedRateX);
  const grblMaxFeedRateY = useStore((s) => s.grblMaxFeedRateY);
  const grblLaserMode = useStore((s) => s.grblLaserMode);
  const powerScaleUnread = useStore((s) => s.powerScaleUnread);
  // A5: subscribe to workspace dimensions reactively (not render-time getState)
  const workspaceW = useStore((s) => s.workspaceWidth);
  const workspaceH = useStore((s) => s.workspaceHeight);
  const machineConnected = useStore((s) => s.machineConnected);
  const machineState = useStore((s) => s.machineState);
  // C2: the rest of the admission's inputs, as scalars (never an object selector).
  const workspaceVerified = useStore((s) => s.workspaceVerified);
  const originTop = useStore((s) => s.originTop);
  const statusStale = useStore((s) => s.statusStale);
  const workCoordOffset = useStore((s) => s.workCoordOffset); // stored object, replaced on change
  const trustUnitsMm = useStore((s) => s.trustUnitsMm);
  const originQuestion = useStore((s) => s.originQuestion);
  const originMemory = useStore((s) => s.originMemory); // stored object, replaced on change
  const homingSetting = useStore((s) => s.homingSetting);
  const trustHomed = useStore((s) => s.trustHomed);
  const motionPending = useStore((s) => s.motionPending);
  const resetLock = useStore((s) => s.resetLock);
  const layers = useStore((s) => s.layers); // stored array, replaced on change
  const effectiveSpeedMax = effectiveMaxSpeed(grblMaxFeedRateX, grblMaxFeedRateY);

  const { cut, why } = burnOfCut(layers);
  const burn = burnFrom(cut, mode, picked, cutBorder);
  const { powerMode, border } = burn;
  // No mode button stays pressed from the last time the window was open.
  const [wasOpen, setWasOpen] = useState(false);
  if (wasOpen !== open) {
    setWasOpen(open);
    setPicked(NONE_PICKED);
  }

  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeClose(open, onClose);
  useFocusTrap(dialogRef, open);

  // C1: the last refusal, shown in the dialog so it is visible with the console
  // closed. Cleared when the dialog closes, when any grid input changes, when a
  // new Send or Copy starts, and when an attempt is admitted.
  const [refusal, setRefusal] = useState<string | null>(null);
  // Whether the last of the three held buttons pressed was Copy. Picks the message only.
  const [copyPressed, setCopyPressed] = useState(false);
  // The standing reason (below) there was when the refusal first showed. Undefined until then.
  const [refusedOver, setRefusedOver] = useState<string | null | undefined>(undefined);
  // What the program being built is for. Building it can wait on a font.
  const [preparing, setPreparing] = useState<"sent" | "copied" | null>(null);
  // Goes up when something is typed meanwhile, before the box has stored it.
  const [typedMeanwhile, setTypedMeanwhile] = useState(0);
  const refusalKey = [
    open,
    powerMin,
    powerMax,
    powerSteps,
    speedMin,
    speedMax,
    speedSteps,
    cellWidth,
    cellHeight,
    cellGap,
    mode,
    powerMode,
    labels,
    cutBorder,
    cut ? [cut.power, cut.speed, cut.passes, cut.powerMode].join() : "no Cut layer",
    typedMeanwhile,
  ].join("|");
  const [prevRefusalKey, setPrevRefusalKey] = useState(refusalKey);
  if (prevRefusalKey !== refusalKey) {
    setPrevRefusalKey(refusalKey);
    setRefusedOver(undefined);
    setRefusal(
      open && preparing
        ? `The test was changed while it was being prepared, so it was not ${preparing}.`
        : null
    );
    setPreparing(null);
  }

  // The attempt's number goes up on every press of Send or Copy, when any grid
  // input changes and when the dialog closes, so that a program that was called
  // off, or no longer matches the window, is never used.
  const attempt = useRef(0);
  useLayoutEffect(() => {
    if (!open) return;
    return () => {
      attempt.current += 1;
    };
  }, [open, refusalKey]);

  // A hold made by a box in here goes with the window, or it would stop START.
  useLayoutEffect(() => {
    if (open) return releaseStartHold;
  }, [open]);

  if (!open) return null;

  const outline = materialTestOutline({
    powerSteps,
    speedSteps,
    cellWidth,
    cellHeight,
    cellGap,
    labels,
    border,
  });
  const { width: totalWidth, height: totalHeight } = outline;
  // A5: exceedsWorkspace from reactive selectors (no render-time getState)
  const exceedsWorkspace = totalWidth + 10 > workspaceW || totalHeight + 10 > workspaceH;

  function applyPreset(name: string) {
    const p = PRESETS[name];
    if (!p) return;
    setPowerMin(p.powerMin);
    setPowerMax(p.powerMax);
    setPowerSteps(p.powerSteps);
    setSpeedMin(clampSpeed(p.speedMin, effectiveSpeedMax));
    setSpeedMax(clampSpeed(p.speedMax, effectiveSpeedMax));
    setSpeedSteps(p.speedSteps);
    setCellWidth(p.cellWidth);
    setCellHeight(p.cellHeight);
    setCellGap(p.cellGap);
    setMode(p.mode);
    setPicked(NONE_PICKED);
    setLabels(p.labels);
    setCutBorder(p.cutBorder);
  }

  /** A box that threw away or limited an entry on this press holds it back once.
   *  Every button that uses the boxes' numbers asks this first. */
  function heldBack(e: React.MouseEvent, button: string): boolean {
    const held = takeStartHold(e.detail, button);
    setCopyPressed(button === "Copy G-code");
    setRefusedOver(undefined);
    if (held) {
      setRefusal(held);
      return true;
    }
    return false;
  }

  async function prepare(outcome: "sent" | "copied") {
    attempt.current += 1;
    const mine = attempt.current;
    setRefusal(null);
    setPreparing(outcome);
    try {
      await handleGenerate(outcome, mine);
    } finally {
      if (attempt.current === mine) setPreparing(null);
    }
  }

  async function handleGenerate(outcome: "sent" | "copied", mine: number) {
    const stopsAtPress = stopsPosted();
    const genOriginTop = useStore.getState().originTop;
    const gcode = await generateMaterialTestGcode(
      {
        powerMin,
        powerMax,
        powerSteps,
        speedMin,
        speedMax,
        speedSteps,
        cellWidth,
        cellHeight,
        cellGap,
        mode,
        labels,
        ...burn,
      },
      grblSValueMax,
      genOriginTop
    );

    // Closed, or a number changed, while the program was being built.
    if (attempt.current !== mine) return;
    const state = useStore.getState();
    if (state.grblSValueMax !== grblSValueMax) {
      const reason = `The machine's power scale ($30) changed while the test was being prepared, so it was not ${outcome}.`;
      setRefusal(reason);
      state.addConsoleLine(reason, "warning");
      return; // dialog stays open
    }

    if (outcome === "copied") {
      navigator.clipboard
        .writeText(gcode)
        .then(() => {
          state.addConsoleLine(
            `Material test G-code copied (${gcode.split("\n").length} lines)`,
            "info"
          );
        })
        .catch(() => {
          /* clipboard may be denied */
        });
      onClose();
    } else {
      if (stopsPosted() !== stopsAtPress) {
        const reason = "STOP was pressed while the test was being prepared, so it was not sent.";
        setRefusal(reason);
        state.addConsoleLine(reason, "warning");
        return; // dialog stays open
      }
      // S1: the one admission all four powered doors share (grid send).
      const gate = canStartJob(state, gcodeExtents(gcode));
      if (!gate.ok) {
        setRefusal(gate.reason!);
        state.addConsoleLine(gate.reason!, "error");
        return; // dialog stays open
      }
      setRefusal(null);
      const lines = gcode.split("\n").filter((l) => l.trim() && !l.startsWith(";"));
      // B3: acquire a job session for material test.
      const session = await beginJobSession("Material test");
      if (!session) return;
      // Called off while the job was being opened: nothing has been sent yet.
      if (attempt.current !== mine) {
        await session.end("cancelled");
        return;
      }
      state.addConsoleLine(`Sending material test (${lines.length} commands)...`, "info");
      state.setJobRunning(true);
      state.setJobProgress(0);
      // The layers can still be edited while the machine homes. Only what is in the program counts.
      const burnKept = (now: AppState) => {
        const then = burnFrom(burnOfCut(now.layers).cut, mode, picked, cutBorder);
        return JSON.stringify(then) === JSON.stringify(burn);
      };
      const builtFor = { sValueMax: grblSValueMax, originTop: genOriginTop, burnKept };
      // fire-and-forget: dialog closes
      streamJob(gcode, {
        label: "Material test",
        waitForIdle: true,
        session,
        homeFirst: { regate: regateFor(gcode, builtFor, "Send") },
      });
      onClose();
    }
  }

  async function handleFrame(e: React.MouseEvent) {
    if (heldBack(e, "Frame")) return;
    const state = useStore.getState();
    const gcode = generateFrameGcode(outline, state.originTop);
    // S1: the one admission all four powered doors share (material FRAME).
    const gate = canStartJob(state, gcodeExtents(gcode));
    if (!gate.ok) {
      setRefusal(gate.reason!);
      state.addConsoleLine(gate.reason!, "error");
      return; // dialog stays open
    }
    setRefusal(null);
    const lines = gcode.split("\n").filter((l) => l.trim() && !l.startsWith(";"));
    // B3: acquire a job session for material test frame.
    const session = await beginJobSession("Frame");
    if (!session) return;
    state.addConsoleLine(`Sending frame (${lines.length} commands)...`, "info");
    state.setJobRunning(true);
    state.setJobProgress(0);
    const builtFor = { sValueMax: state.grblSValueMax, originTop: state.originTop };
    // fire-and-forget: dialog closes
    streamJob(gcode, {
      label: "Frame",
      session,
      homeFirst: { regate: regateFor(gcode, builtFor, "Frame") },
    });
    onClose();
  }

  // C2: the buttons' disabled state comes from the same admission the click
  // runs, using the grid outline's extents (the click re-gates on the real
  // program). Display only; the handlers' gate is the safety mechanism.
  const displayGate = canStartJob(
    {
      machineConnected,
      machineState,
      jobRunning,
      gcodeResult: null,
      gcodeStale: false,
      workspaceWidth: workspaceW,
      workspaceHeight: workspaceH,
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
    },
    gcodeExtents(generateFrameGcode(outline, originTop))
  );

  // Why Send and Frame are off, for as long as they are. It goes before the answer to an
  // earlier press, which may say to press Send again. Copy works while they are off, so its
  // answer goes first until the standing reason changes. So does an answer in the same words.
  // An answer that was the gate's own standing reason goes when that reason does.
  const standing = displayGate.reason ?? (exceedsWorkspace ? GRID_TOO_BIG : null);
  if (refusal !== null && refusedOver === undefined) setRefusedOver(standing);
  const copyAnswer = copyPressed && refusedOver === standing;
  const stillTrue = standing === null && refusal !== refusedOver;
  const answer = refusal && (stillTrue || copyAnswer || refusal === standing) ? refusal : null;
  // Both buttons are on, and the next press of either homes. Beside an answer it is said in short,
  // because it has to be on screen before that press too.
  const homesFirst = standing === null && displayGate.homesFirst === true;
  const limitsRead = grblMaxFeedRateX > 0 && grblMaxFeedRateY > 0;
  const burns = burnWords(mode, burn, cut, why, limitsRead ? effectiveSpeedMax : null);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0,0,0,0.5)",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="material-test-dialog-title"
        onChangeCapture={() => {
          if (preparing) setTypedMeanwhile((n) => n + 1);
        }}
        style={{
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-md)",
          boxShadow: "var(--shadow-panel)",
          width: "420px",
          ...WINDOW_HEIGHT,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Everything but the messages and the buttons. What grows or goes in here
            is taken up by the scrolling, never by the window's own height. */}
        <div
          style={{
            flexGrow: 1,
            minHeight: 0,
            overflow: "auto",
            padding: "20px 20px 0",
            // Shows where the boxes are cut off when they scroll.
            borderBottom: "1px solid var(--border)",
          }}
        >
          <div
            id="material-test-dialog-title"
            style={{
              fontSize: "14px",
              fontWeight: 600,
              color: "var(--text-primary)",
              marginBottom: "12px",
            }}
          >
            Material Test Grid
          </div>

          {/* Presets */}
          <div style={{ marginBottom: "14px" }}>
            <div
              style={{
                fontSize: "10px",
                color: "var(--text-muted)",
                textTransform: "uppercase",
                marginBottom: "6px",
                fontWeight: 600,
              }}
            >
              Presets
            </div>
            <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
              {Object.keys(PRESETS).map((name) => (
                <button
                  key={name}
                  onClick={() => applyPreset(name)}
                  style={{
                    padding: "3px 8px",
                    borderRadius: "var(--radius-sm)",
                    fontSize: "11px",
                    fontWeight: 500,
                    cursor: "pointer",
                    border: "1px solid var(--border)",
                    background: "transparent",
                    color: "var(--text-secondary)",
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>

          {/* Power range */}
          <div style={{ marginBottom: "12px" }}>
            <div
              style={{
                fontSize: "10px",
                color: "var(--text-muted)",
                textTransform: "uppercase",
                marginBottom: "6px",
                fontWeight: 600,
              }}
            >
              Power (%)
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <span style={labelStyle}>Min</span>
              <NumberField
                label="Power min"
                min={1}
                max={100}
                value={powerMin}
                whole="Power"
                limit={percent}
                onCommit={setPowerMin}
                width={BOX_WIDTH}
                lineAt={lineAt.left}
                sends
              />
              <span style={labelStyle}>Max</span>
              <NumberField
                label="Power max"
                min={1}
                max={100}
                value={powerMax}
                whole="Power"
                limit={percent}
                onCommit={setPowerMax}
                width={BOX_WIDTH}
                lineAt={lineAt.right}
                sends
              />
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center", marginTop: "4px" }}>
              <span style={labelStyle}>Steps</span>
              <NumberField
                label="Power steps"
                min={1}
                max={20}
                value={powerSteps}
                whole="The step count"
                limit={stepCount}
                onCommit={setPowerSteps}
                width={BOX_WIDTH}
                lineAt={lineAt.below}
                sends
              />
            </div>
          </div>

          {/* Speed range */}
          <div style={{ marginBottom: "12px" }}>
            <div
              style={{
                fontSize: "10px",
                color: "var(--text-muted)",
                textTransform: "uppercase",
                marginBottom: "6px",
                fontWeight: 600,
              }}
            >
              Speed (mm/min)
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <span style={labelStyle}>Min</span>
              <NumberField
                label="Speed min"
                min={1}
                max={effectiveSpeedMax}
                value={speedMin}
                whole="Speed"
                refuse={(n) => n < 1}
                limit={(n) => clampSpeed(n, effectiveSpeedMax)}
                onCommit={setSpeedMin}
                width={BOX_WIDTH}
                lineAt={lineAt.left}
                sends
              />
              <span style={labelStyle}>Max</span>
              <NumberField
                label="Speed max"
                min={1}
                max={effectiveSpeedMax}
                value={speedMax}
                whole="Speed"
                refuse={(n) => n < 1}
                limit={(n) => clampSpeed(n, effectiveSpeedMax)}
                onCommit={setSpeedMax}
                width={BOX_WIDTH}
                lineAt={lineAt.right}
                sends
              />
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center", marginTop: "4px" }}>
              <span style={labelStyle}>Steps</span>
              <NumberField
                label="Speed steps"
                min={1}
                max={20}
                value={speedSteps}
                whole="The step count"
                limit={stepCount}
                onCommit={setSpeedSteps}
                width={BOX_WIDTH}
                lineAt={lineAt.below}
                sends
              />
            </div>
          </div>

          {/* Cell size */}
          <div style={{ marginBottom: "12px" }}>
            <div
              style={{
                fontSize: "10px",
                color: "var(--text-muted)",
                textTransform: "uppercase",
                marginBottom: "6px",
                fontWeight: 600,
              }}
            >
              Cell Size (mm)
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <span style={labelStyle}>Width</span>
              <NumberField
                label="Cell width"
                min={2}
                value={cellWidth}
                limit={(n) => Math.max(2, n)}
                onCommit={setCellWidth}
                width={BOX_WIDTH}
                lineAt={lineAt.left}
                sends
              />
              <span style={labelStyle}>Height</span>
              <NumberField
                label="Cell height"
                min={2}
                value={cellHeight}
                limit={(n) => Math.max(2, n)}
                onCommit={setCellHeight}
                width={BOX_WIDTH}
                lineAt={lineAt.right}
                sends
              />
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center", marginTop: "4px" }}>
              <span style={labelStyle}>Gap</span>
              <NumberField
                label="Cell gap"
                min={0}
                step={0.5}
                value={cellGap}
                limit={(n) => Math.max(0, n)}
                onCommit={setCellGap}
                width={BOX_WIDTH}
                lineAt={lineAt.below}
                sends
              />
            </div>
          </div>

          {/* Mode + Power mode */}
          <div style={{ marginBottom: "16px" }}>
            <div
              style={{
                fontSize: "10px",
                color: "var(--text-muted)",
                textTransform: "uppercase",
                marginBottom: "6px",
                fontWeight: 600,
              }}
            >
              Mode
            </div>
            <div style={{ display: "flex", gap: "4px" }}>
              {(["cut", "fill"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  style={{
                    flex: 1,
                    padding: "4px 8px",
                    borderRadius: "var(--radius-sm)",
                    fontSize: "11px",
                    fontWeight: 600,
                    cursor: "pointer",
                    border: `1px solid ${mode === m ? "var(--accent)" : "var(--border)"}`,
                    background: mode === m ? "var(--accent-bg)" : "transparent",
                    color: mode === m ? "var(--accent-text)" : "var(--text-muted)",
                    textTransform: "uppercase",
                  }}
                >
                  {m}
                </button>
              ))}
              <div style={{ width: "1px", background: "var(--border)", margin: "0 4px" }} />
              {(["M3", "M4"] as const).map((pm) => (
                <button
                  key={pm}
                  onClick={() => setPicked((p) => ({ ...p, [mode]: pm }))}
                  title={pm === "M3" ? "Constant power" : "Variable power (laser mode)"}
                  style={{
                    flex: 1,
                    padding: "4px 8px",
                    borderRadius: "var(--radius-sm)",
                    fontSize: "11px",
                    fontWeight: 600,
                    cursor: "pointer",
                    border: `1px solid ${powerMode === pm ? "var(--accent)" : "var(--border)"}`,
                    background: powerMode === pm ? "var(--accent-bg)" : "transparent",
                    color: powerMode === pm ? "var(--accent-text)" : "var(--text-muted)",
                    whiteSpace: "nowrap",
                  }}
                >
                  {MODE_NAMES[pm]}
                </button>
              ))}
            </div>
          </div>

          {/* Options */}
          <div style={{ display: "flex", gap: "12px", marginBottom: "12px" }}>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "4px",
                fontSize: "11px",
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={labels}
                onChange={(e) => setLabels(e.target.checked)}
              />
              Labels
            </label>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "4px",
                fontSize: "11px",
                color: "var(--text-secondary)",
                cursor: cut ? "pointer" : "not-allowed",
              }}
            >
              <input
                type="checkbox"
                checked={border !== null}
                disabled={cut === null}
                onChange={(e) => setCutBorder(e.target.checked)}
              />
              Cut border
            </label>
          </div>

          {/* Grid size info */}
          <div
            style={{
              fontSize: "10px",
              color: exceedsWorkspace ? "var(--danger-text)" : "var(--text-muted)",
              marginBottom: "12px",
            }}
          >
            Grid: {powerSteps} x {speedSteps} = {powerSteps * speedSteps} cells,{" "}
            {totalWidth.toFixed(0)} x {totalHeight.toFixed(0)} mm
            {exceedsWorkspace && " -- exceeds workspace!"}
          </div>
        </div>

        {/* C1: one message, above the action row where the eye already is. Inside the
            dialog's own box (above the z-index 2000 scrim), wrapped so it never
            clips at the dialog edge the way the console line did. Its room is
            always there and always the same: a press on a button can store a
            number and so take the words away before the button is released. */}
        <div
          style={{
            flexShrink: 0,
            boxSizing: "border-box",
            height: MESSAGE_SLOT_HEIGHT,
            margin: "10px 20px",
            overflowY: "auto",
          }}
        >
          {answer !== null ? (
            <div
              key="answer"
              role="alert"
              style={{
                ...messageStyle,
                background: "var(--danger-bg)",
                border: "1px solid var(--danger-border)",
                color: "var(--danger-text)",
              }}
            >
              {homesFirst ? `${answer} ${TEST_HOMES_FIRST_SHORT}` : answer}
            </div>
          ) : standing !== null ? (
            <div
              key="standing"
              role="status"
              data-testid="material-test-standing"
              style={{
                ...messageStyle,
                background: "var(--warning-bg)",
                border: "1px solid var(--warning-border)",
                color: "var(--warning)",
              }}
            >
              {standing}
            </div>
          ) : (
            homesFirst && (
              <div
                key="homes-first"
                role="status"
                data-testid="material-test-homes-first"
                style={{
                  ...messageStyle,
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-control)",
                  color: "var(--text-primary)",
                }}
              >
                {TEST_HOMES_FIRST_LINE}
              </div>
            )
          )}
        </div>

        {/* What will burn, never scrolled away. One height whatever it says, for the
            same reason as the message area. */}
        <div
          role="status"
          data-testid="material-test-burns"
          style={{
            flexShrink: 0,
            height: BURNS_HEIGHT,
            margin: "0 20px 10px",
            overflowY: "auto",
            fontSize: "var(--text-xs)",
            lineHeight: 1.4,
            color: "var(--text-primary)",
          }}
        >
          {burns.cells}
          {burns.note && <strong> {burns.note}</strong>}
          {burns.border && ` ${burns.border}`}
        </div>

        {/* Actions — A5: Send/Frame disabled when exceeds bounds or not idle */}
        <div
          style={{
            flexShrink: 0,
            display: "flex",
            gap: "8px",
            flexWrap: "wrap",
            padding: "0 20px 20px",
          }}
        >
          {(() => {
            const sendDisabled = preparing !== null || !displayGate.ok || exceedsWorkspace;
            const sendTitle = !displayGate.ok
              ? displayGate.reason
              : exceedsWorkspace
                ? GRID_TOO_BIG
                : homesFirst
                  ? TEST_HOMES_FIRST_LINE
                  : undefined;
            return (
              <button
                data-start-job
                onClick={(e) => {
                  if (!heldBack(e, "Send")) void prepare("sent");
                }}
                disabled={sendDisabled}
                title={sendTitle}
                style={{
                  // Not sized by its words, or "Preparing..." could wrap the row differently.
                  flexGrow: 1,
                  flexBasis: "130px",
                  whiteSpace: "nowrap",
                  padding: "6px 12px",
                  borderRadius: "var(--radius-sm)",
                  border: "none",
                  fontSize: "11px",
                  fontWeight: 600,
                  cursor: sendDisabled ? "not-allowed" : "pointer",
                  background: "rgba(74,226,138,0.2)",
                  color: "var(--success)",
                  opacity: sendDisabled ? 0.4 : 1,
                }}
              >
                {preparing === "sent" ? "Preparing..." : "Send to Machine"}
              </button>
            );
          })()}
          {(() => {
            const frameDisabled = !displayGate.ok || exceedsWorkspace;
            const frameTitle = !displayGate.ok
              ? displayGate.reason
              : exceedsWorkspace
                ? GRID_TOO_BIG
                : homesFirst
                  ? TEST_HOMES_FIRST_LINE
                  : "Trace the grid outline without firing the laser";
            return (
              <button
                data-start-job
                onClick={handleFrame}
                disabled={frameDisabled}
                title={frameTitle}
                style={{
                  flex: "1 1 auto",
                  padding: "6px 12px",
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--border)",
                  fontSize: "11px",
                  fontWeight: 600,
                  cursor: frameDisabled ? "not-allowed" : "pointer",
                  background: "transparent",
                  color: "var(--text-secondary)",
                  opacity: frameDisabled ? 0.4 : 1,
                }}
              >
                Frame
              </button>
            );
          })()}
          <button
            data-start-job
            onClick={(e) => {
              if (!heldBack(e, "Copy G-code")) void prepare("copied");
            }}
            disabled={preparing !== null}
            style={{
              flex: "1 1 auto",
              padding: "6px 12px",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--border)",
              fontSize: "11px",
              fontWeight: 600,
              cursor: preparing ? "not-allowed" : "pointer",
              background: "transparent",
              color: "var(--text-secondary)",
              opacity: preparing ? 0.4 : 1,
            }}
          >
            Copy G-code
          </button>
          <button
            onClick={onClose}
            style={{
              padding: "6px 12px",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--border)",
              fontSize: "11px",
              cursor: "pointer",
              background: "transparent",
              color: "var(--text-muted)",
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
