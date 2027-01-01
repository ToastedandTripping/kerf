import { useState, useRef, useEffect } from "react";
import { useStore } from "../../app/store";
import { useEscapeClose } from "../../lib/hooks/useEscapeClose";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";
import { MIN_GRID_MM } from "../../lib/constants";
import { readCanvasScroll, saveCanvasScroll } from "../../lib/canvasPrefs";
import { playEndTone, readEndSound, saveEndSound, type EndTone } from "../../lib/endSound";

/** What each sound means, and the spoken name of the button that plays it. */
const SOUNDS: ReadonlyArray<{ tone: EndTone; means: string; play: string }> = [
  { tone: "finished", means: "Two rising notes: the job finished.", play: "Play two rising notes" },
  {
    tone: "needsYou",
    means: "Three low notes: go and look at the machine.",
    play: "Play three low notes",
  },
];

interface Props {
  open: boolean;
  onClose: () => void;
}

type Box = "width" | "height" | "grid";

/** The number in a box, or NaN for a sign, letters or anything else that is not
 *  a plain number. `parseFloat` would read "40o" as 40. */
function readPlain(text: string): number {
  return /^(\d+(\.\d*)?|\.\d+)$/.test(text.trim()) ? Number(text) : NaN;
}

const isBedSize = (n: number) => Number.isFinite(n) && n > 0;

export function SettingsDialog({ open, onClose }: Props) {
  const workspaceWidth = useStore((s) => s.workspaceWidth);
  const workspaceHeight = useStore((s) => s.workspaceHeight);
  const gridSize = useStore((s) => s.gridSize);
  const setWorkspaceSize = useStore((s) => s.setWorkspaceSize);
  const setGridSize = useStore((s) => s.setGridSize);
  const setWorkspaceVerified = useStore((s) => s.setWorkspaceVerified);

  const [wWidth, setWWidth] = useState(workspaceWidth.toString());
  const [wHeight, setWHeight] = useState(workspaceHeight.toString());
  const [gSize, setGSize] = useState(gridSize.toString());
  const [scroll, setScroll] = useState(readCanvasScroll);
  const [sound, setSound] = useState(readEndSound);
  // Why the last Save stored nothing, and the box it was about.
  const [refused, setRefused] = useState<{ box: Box; text: string } | null>(null);

  // Re-sync local state from store whenever the dialog opens
  useEffect(() => {
    if (open) {
      setWWidth(workspaceWidth.toString());
      setWHeight(workspaceHeight.toString());
      setGSize(gridSize.toString());
      setScroll(readCanvasScroll());
      setSound(readEndSound());
      setRefused(null);
    }
  }, [open, workspaceWidth, workspaceHeight, gridSize]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeClose(open, onClose);
  useFocusTrap(dialogRef, open);

  if (!open) return null;

  function handleSave() {
    const w = readPlain(wWidth);
    const h = readPlain(wHeight);
    const g = readPlain(gSize);
    // All three are read before any is stored, so a refusal changes nothing.
    if (!isBedSize(w)) return refuse("width", "Width must be a number above 0.");
    if (!isBedSize(h)) return refuse("height", "Height must be a number above 0.");
    if (!(Number.isFinite(g) && g >= MIN_GRID_MM)) {
      return refuse("grid", `Grid Size must be ${MIN_GRID_MM} mm or more.`);
    }
    // START, FRAME and jogging trust a confirmed bed. A size typed here is not
    // one, so the Machine panel asks for it again.
    if (w !== workspaceWidth || h !== workspaceHeight) setWorkspaceVerified(false);
    setWorkspaceSize(w, h);
    setGridSize(g);
    saveCanvasScroll(scroll);
    saveEndSound(sound);
    onClose();
  }

  function refuse(box: Box, why: string) {
    setRefused({ box, text: `${why} Nothing was saved.` });
  }

  /** What each box shares: its name, its text, and the mark of a refusal. */
  function boxProps(box: Box, label: string, value: string, store: (text: string) => void) {
    const bad = refused?.box === box;
    return {
      "aria-label": `${label} (mm)`,
      "aria-invalid": bad || undefined,
      "aria-describedby": bad ? "settings-dialog-refused" : undefined,
      value,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        store(e.target.value);
        setRefused(null);
      },
      style: bad ? { ...inputStyle, border: "1px solid var(--warning)" } : inputStyle,
    };
  }

  const inputStyle: React.CSSProperties = {
    width: "80px",
    background: "var(--bg-input)",
    border: "1px solid var(--border)",
    color: "var(--text-primary)",
    padding: "4px 8px",
    borderRadius: "var(--radius-sm)",
    fontSize: "13px",
    fontFamily: "var(--font-mono)",
    textAlign: "right",
  };

  const labelStyle: React.CSSProperties = {
    fontSize: "13px",
    color: "var(--text-primary)",
    minWidth: "140px",
  };

  const rowStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "6px 0",
    gap: "12px",
  };

  return (
    <>
      <div
        onClick={onClose}
        style={{
          position: "fixed",
          inset: 0,
          background: "rgba(0,0,0,0.5)",
          zIndex: 9999,
        }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        style={{
          position: "fixed",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          width: "400px",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-lg)",
          boxShadow: "var(--shadow-modal)",
          zIndex: 10000,
          padding: "20px",
          maxHeight: "calc(100vh - 32px)",
          overflowY: "auto",
        }}
      >
        <div
          id="settings-dialog-title"
          style={{
            fontSize: "14px",
            fontWeight: 600,
            color: "var(--text-primary)",
            marginBottom: "16px",
          }}
        >
          Preferences
        </div>

        {/* Workspace */}
        <div
          style={{
            fontSize: "11px",
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.5px",
            marginBottom: "8px",
          }}
        >
          Workspace
        </div>
        <div style={rowStyle}>
          <span style={labelStyle}>Width</span>
          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
            <input {...boxProps("width", "Width", wWidth, setWWidth)} />
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>mm</span>
          </div>
        </div>
        <div style={rowStyle}>
          <span style={labelStyle}>Height</span>
          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
            <input {...boxProps("height", "Height", wHeight, setWHeight)} />
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>mm</span>
          </div>
        </div>

        <div style={{ height: "1px", background: "var(--border)", margin: "12px 0" }} />

        {/* Grid */}
        <div
          style={{
            fontSize: "11px",
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.5px",
            marginBottom: "8px",
          }}
        >
          Grid
        </div>
        <div style={rowStyle}>
          <span style={labelStyle}>Grid Size</span>
          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
            <input {...boxProps("grid", "Grid Size", gSize, setGSize)} />
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>mm</span>
          </div>
        </div>

        <div style={{ height: "1px", background: "var(--border)", margin: "12px 0" }} />

        {/* Canvas */}
        <div
          style={{
            fontSize: "11px",
            color: "var(--text-muted)",
            textTransform: "uppercase",
            letterSpacing: "0.5px",
            marginBottom: "8px",
          }}
        >
          Canvas
        </div>
        <div style={rowStyle}>
          <span style={labelStyle}>Scrolling on the bed</span>
          <select
            aria-label="Scrolling on the bed"
            value={scroll}
            onChange={(e) => setScroll(e.target.value === "zoom" ? "zoom" : "move")}
            style={{
              background: "var(--bg-input)",
              border: "1px solid var(--border)",
              color: "var(--text-primary)",
              padding: "4px 8px",
              borderRadius: "var(--radius-sm)",
              fontSize: "13px",
            }}
          >
            <option value="move">Moves the view</option>
            <option value="zoom">Zooms</option>
          </select>
        </div>

        <div style={{ height: "1px", background: "var(--border)", margin: "12px 0" }} />

        {/* Sound */}
        <div style={rowStyle}>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              minHeight: "24px",
              fontSize: "13px",
              color: "var(--text-primary)",
            }}
          >
            <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} />
            Sound when a job ends
          </label>
        </div>
        {/* Both play whether the box is ticked or not, and neither changes it. */}
        {SOUNDS.map(({ tone, means, play }) => (
          <div key={tone} style={{ ...rowStyle, padding: "3px 0 3px 24px" }}>
            <span
              id={`settings-dialog-sound-${tone}`}
              style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}
            >
              {means}
            </span>
            <button
              type="button"
              aria-label={play}
              aria-describedby={`settings-dialog-sound-${tone}`}
              onClick={() => playEndTone(tone)}
              style={{
                flexShrink: 0,
                minHeight: "24px",
                background: "none",
                border: "1px solid var(--border)",
                color: "var(--text-secondary)",
                padding: "4px 12px",
                borderRadius: "var(--radius-sm)",
                cursor: "pointer",
                fontSize: "var(--text-md)",
              }}
            >
              Play
            </button>
          </div>
        ))}

        {refused && (
          <div
            id="settings-dialog-refused"
            role="alert"
            style={{
              marginTop: "12px",
              padding: "6px 8px",
              border: "1px solid var(--warning)",
              borderRadius: "var(--radius-sm)",
              color: "var(--text-primary)",
              fontSize: "var(--text-xs)",
            }}
          >
            {refused.text}
          </div>
        )}

        {/* Buttons */}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "20px" }}>
          <button
            onClick={onClose}
            style={{
              background: "none",
              border: "1px solid var(--border)",
              color: "var(--text-secondary)",
              padding: "6px 16px",
              borderRadius: "var(--radius-sm)",
              cursor: "pointer",
              fontSize: "13px",
            }}
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            style={{
              background: "var(--accent-strong)",
              border: "none",
              color: "#fff",
              padding: "6px 16px",
              borderRadius: "var(--radius-sm)",
              cursor: "pointer",
              fontSize: "13px",
            }}
          >
            Save
          </button>
        </div>
      </div>
    </>
  );
}
