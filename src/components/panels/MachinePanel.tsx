import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import { useStore } from "../../app/store";
import {
  machineConnection,
  getBedSource,
  subscribeBedSource,
  getLinkNotice,
  subscribeLinkNotice,
  type ConnectionError,
} from "../../lib/machine/connection";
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
import { generateGcode } from "../../lib/machine/gcodeGen";
import type { GenerationLog } from "../../lib/machine/gcodeGen";
import {
  MACHINE_STATE_COLORS,
  GRBL_ALARM_DESCRIPTIONS,
  displayMachineState,
} from "../../lib/machine/machineStateDisplay";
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
  const workCoordOffset = useStore((s) => s.workCoordOffset);
  const workspaceVerified = useStore((s) => s.workspaceVerified);
  const statusStale = useStore((s) => s.statusStale);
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

  // S3 (Jen C3): a stale status never shows its last state as if it were live.
  const shownState = displayMachineState(machineState, machineConnected, statusStale);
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
  // Both Home keys (pad and action row) share one guard and one reason (P70, Stage 2.8 C2).
  const homeTitle = !machineConnected
    ? "Home disabled — machine not connected"
    : jobRunning
      ? "Home disabled — a job is running"
      : grblHoming
        ? "Home ($H)"
        : "Home disabled — machine has no limit switches ($22=0)";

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
            background: "var(--accent)",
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
            color: "var(--danger)",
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
    <div style={{ borderBottom: "1px solid var(--border)" }}>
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
          {shownState}
        </span>
      </div>

      {expanded && (
        <div style={{ padding: "0 8px 8px", display: "flex", flexDirection: "column", gap: "8px" }}>
          {/* Alarm recovery */}
          {machineState === "alarm" &&
            (() => {
              // U15: Parse last ALARM line from console to show alarm code
              const alarmLine = [...consoleLines].reverse().find((l) => l.text.includes("ALARM:"));
              const alarmCode = alarmLine?.text.match(/ALARM:(\d+)/)?.[1];
              const alarmDesc = alarmCode ? GRBL_ALARM_DESCRIPTIONS[alarmCode] : null;
              return (
                <div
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
                      color: "var(--danger, #dc3232)",
                      marginBottom: "4px",
                    }}
                  >
                    Machine in ALARM state{alarmCode ? ` (ALARM:${alarmCode})` : ""}
                  </div>
                  <div style={{ color: "var(--text-secondary)", marginBottom: "6px" }}>
                    {alarmDesc || "A limit switch was triggered or motion was lost."} Unlock and
                    re-home to resume.
                  </div>
                  <div style={{ display: "flex", gap: "4px" }}>
                    <button
                      onClick={() => machineConnection.send("$X")}
                      style={{
                        padding: "3px 8px",
                        fontSize: "10px",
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
                      onClick={() => machineConnection.send("$H")}
                      style={{
                        padding: "3px 8px",
                        fontSize: "10px",
                        background: "var(--bg-input)",
                        border: "1px solid var(--border)",
                        borderRadius: "3px",
                        color: "var(--text-primary)",
                        cursor: "pointer",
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
                color: machineConnected ? "var(--danger)" : "var(--success)",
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
              <div
                style={{ fontWeight: 600, color: "var(--danger, #dc3232)", marginBottom: "4px" }}
              >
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
              justifyContent: "space-between",
            }}
          >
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
                      style={{
                        fontSize: "9px",
                        padding: "2px 8px",
                        cursor: "pointer",
                        background: "var(--accent)",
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
                color: "var(--danger)",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <span style={{ fontWeight: 600 }}>
                Laser mode ($32) is off — M4 dynamic power won't work and the laser can fire during
                travel
              </span>
              {!enablingLaserMode ? (
                <button
                  onClick={async () => {
                    setEnablingLaserMode(true);
                    await machineConnection.enableLaserMode();
                    setEnablingLaserMode(false);
                  }}
                  style={{
                    alignSelf: "flex-start",
                    fontSize: "9px",
                    padding: "2px 8px",
                    background: "var(--danger)",
                    border: "none",
                    borderRadius: "var(--radius-sm)",
                    color: "#fff",
                    cursor: "pointer",
                    fontWeight: 600,
                  }}
                >
                  Enable Laser Mode ($32=1)
                </button>
              ) : (
                <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>Sending $32=1…</span>
              )}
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

          {/* Workstream B: work coordinate offset warning */}
          {machineConnected && (workCoordOffset.x !== 0 || workCoordOffset.y !== 0) && (
            <div
              style={{
                fontSize: "10px",
                padding: "5px 8px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid rgba(226,160,74,0.3)",
                background: "rgba(226,160,74,0.06)",
                color: "var(--accent-warm)",
                display: "flex",
                flexDirection: "column",
                gap: "3px",
              }}
            >
              <span>
                {Number.isFinite(workCoordOffset.x) && Number.isFinite(workCoordOffset.y) ? (
                  <>
                    Work origin offset: X{workCoordOffset.x.toFixed(3)} Y
                    {workCoordOffset.y.toFixed(3)} from machine zero
                  </>
                ) : (
                  "Work origin offset set — the machine hasn't reported how much yet."
                )}
              </span>
              <button
                onClick={() => machineConnection.send("G92.1")}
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
                Clear offset (G92.1)
              </button>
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
                color: "var(--danger)",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <span style={{ fontWeight: 600 }}>Bed size unconfirmed</span>
              <span style={{ color: "var(--text-secondary)" }}>
                Kerf couldn't read the bed size from the machine. Confirm it before jogging or
                cutting.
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
              style={{
                width: "60px",
                background: "var(--bg-input)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
                color: "var(--text-primary)",
                padding: "3px 6px",
                fontSize: "11px",
                textAlign: "right",
              }}
            />
            {!machineConnected && (
              <span style={{ fontSize: "10px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                offline default — connect to read from machine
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
                  onClick={() => machineConnection.home()}
                  title={homeTitle}
                  accent={grblHoming && machineConnected && !jobRunning}
                  disabled={!machineConnected || jobRunning || !grblHoming}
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
                      color: jogStep === s ? "var(--accent)" : "var(--text-muted)",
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
              label="Fire"
              color="var(--accent-warm)"
              disabled={!machineConnected || machineState !== "idle" || jobRunning}
              onClick={async () => {
                const sVal = Math.round((5 / 1000) * useStore.getState().grblSValueMax);
                // F17 Fix 2.3: three awaited sends. A single 3-line send's pump
                // stops at the FIRST ok, leaving two unread acks to misattribute
                // to later commands.
                await machineConnection.send(`M3 S${sVal}`);
                await machineConnection.send("G4 P0.5");
                await machineConnection.send("M5");
              }}
            />
            <ActionButton
              label="Home"
              color="var(--accent)"
              disabled={!machineConnected || jobRunning || !grblHoming}
              title={homeTitle}
              onClick={() => machineConnection.home()}
            />
            <ActionButton
              label="Set Origin"
              color="var(--text-secondary)"
              disabled={!machineConnected || jobRunning}
              onClick={() => machineConnection.setOrigin()}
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
                color: positionBlocked !== null ? "var(--text-muted)" : "var(--accent)",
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
                color: gcodeStale ? "var(--accent-warm)" : "var(--accent)",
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
        color: accent ? "var(--accent)" : "var(--text-primary)",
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
        color: isActive ? "var(--accent)" : "var(--text-muted)",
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
}: {
  label: string;
  color: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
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
