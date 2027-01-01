import { useEffect, useRef, useState } from "react";
import { useStore } from "../../app/store";
import type { MaterialPreset } from "../../app/types";
import { editLayer } from "../../app/store/layerEdits";
import { DEFAULT_MATERIALS } from "../../lib/materials";
import { presetPatch } from "../../lib/presets";
import { readPresetFile, writePresetFile } from "../../lib/presetFile";
import type { ImportQuestion } from "../../lib/presetFile";
import { reveal } from "../ui/NumberField";

/** Kerf's own presets, told by id. Their rows say what they do, others their name. */
const KERF_PRESET_IDS = new Set(DEFAULT_MATERIALS.map((m) => m.id));

// Library toolbar: 11px text buttons, a 24px hit area (P48).
const textButtonStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  color: "var(--accent-text)",
  padding: "4px 2px",
  minHeight: "24px",
  fontSize: "var(--text-xs)",
  cursor: "pointer",
};

// Inline preset form field style
const fieldStyle: React.CSSProperties = {
  background: "var(--bg-input)",
  border: "1px solid var(--border-control)",
  borderRadius: "var(--radius-sm)",
  color: "var(--text-primary)",
  padding: "4px 8px",
  fontSize: "11px",
  width: "100%",
  boxSizing: "border-box",
};

interface WaitingImport {
  question: ImportQuestion;
  fresh: MaterialPreset[];
  skipped: number;
}

/** A new object for every import, so the same words twice are shown twice. */
interface ImportResult {
  text: string;
}

const answerStyle: React.CSSProperties = {
  background: "none",
  border: "1px solid var(--border-control)",
  borderRadius: "var(--radius-sm)",
  color: "var(--text-primary)",
  padding: "3px 10px",
  minHeight: "24px",
  fontSize: "var(--text-xs)",
  cursor: "pointer",
};

/** A closed section's contents have no place to scroll to. */
function bringIntoView(el: HTMLElement | null) {
  if (el && !el.closest("[hidden]")) reveal(el);
}

/** What an import came to, or the question it waits on. It sits in the panel,
 *  not over the window, so STOP stays in reach. */
function ImportNotice({
  waiting,
  shown,
  result,
  onAnswer,
}: {
  waiting: WaitingImport | null;
  /** The section it sits in is open. */
  shown: boolean;
  result: ImportResult | null;
  /** The presets to add, or null for none. */
  onAnswer: (presets: MaterialPreset[] | null) => void;
}) {
  const question = waiting?.question;
  const corrected = question?.corrected;
  const box = useRef<HTMLDivElement>(null);
  // Either can be below the foot of the sidebar's column, where nobody would see it.
  // A question is brought into view each time it is shown, not only when it arrives:
  // its answers stick to the foot, so they could be seen without the warning.
  useEffect(() => {
    if (waiting && shown) bringIntoView(box.current);
  }, [waiting, shown]);
  // A result only when it arrives, or an old one would scroll every opening.
  useEffect(() => {
    if (result) bringIntoView(box.current);
  }, [result]);
  return (
    <div
      ref={box}
      style={
        question
          ? {
              // The answers row pads the foot, so that it can stick there.
              padding: "8px 10px 0",
              marginBottom: "6px",
              background: "var(--warning-bg)",
              border: "1px solid var(--warning-border)",
              borderRadius: "var(--radius-sm)",
            }
          : undefined
      }
    >
      {/* Always mounted, so a screen reader hears what is put in it. */}
      <div
        role="status"
        style={{
          fontSize: "var(--text-sm)",
          lineHeight: 1.4,
          color: "var(--text-primary)",
          overflowWrap: "anywhere",
        }}
      >
        {question && (
          <>
            <div style={{ fontWeight: 600 }}>{question.title}</div>
            <div style={{ margin: "4px 0" }}>{question.body}</div>
            <ul style={{ margin: "4px 0", paddingLeft: "16px", listStyle: "disc" }}>
              {question.lines.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </>
        )}
        {!question && result && <div style={{ padding: "2px 4px 6px" }}>{result.text}</div>}
      </div>
      {waiting && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "6px",
            // Held at the foot of the column while a tall question is scrolled.
            position: "sticky",
            bottom: 0,
            margin: "0 -10px",
            padding: "6px 10px 8px",
            background: "linear-gradient(var(--warning-bg), var(--warning-bg)), var(--bg-panel)",
            // The list runs on under this row, so the row has an edge of its own.
            borderTop: "1px solid var(--warning-border)",
            borderRadius: "0 0 3px 3px",
          }}
        >
          {corrected && (
            <button
              type="button"
              onClick={() => onAnswer(corrected)}
              style={{ ...answerStyle, background: "var(--accent-strong)", color: "#fff" }}
            >
              Correct and import
            </button>
          )}
          <button type="button" onClick={() => onAnswer(waiting.fresh)} style={answerStyle}>
            {corrected ? "Import without correcting" : "Import anyway"}
          </button>
          <button type="button" onClick={() => onAnswer(null)} style={answerStyle}>
            Cancel import
          </button>
        </div>
      )}
    </div>
  );
}

export function MaterialLibrary({ shown = true }: { shown?: boolean }) {
  const materials = useStore((s) => s.materials);
  const layers = useStore((s) => s.layers);
  const activeLayerIndex = useStore((s) => s.activeLayerIndex);
  const [filter, setFilter] = useState("");

  // P3-B: Inline form state replaces window.prompt (no-op in Tauri webviews).
  const [showSaveForm, setShowSaveForm] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetMaterial, setPresetMaterial] = useState("");
  const [presetThickness, setPresetThickness] = useState("");

  // An import that waits for an answer, and what the last one came to.
  const [waiting, setWaiting] = useState<WaitingImport | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const importButton = useRef<HTMLButtonElement>(null);

  const grouped = materials.reduce<Record<string, MaterialPreset[]>>((acc, m) => {
    const key = `${m.material} ${m.thickness}`;
    if (!acc[key]) acc[key] = [];
    acc[key].push(m);
    return acc;
  }, {});

  const filteredGroups = Object.entries(grouped).filter(
    ([key]) => !filter || key.toLowerCase().includes(filter.toLowerCase())
  );

  function applyPreset(preset: MaterialPreset) {
    editLayer(activeLayerIndex, presetPatch(preset));
  }

  // P3-B: Replaced window.prompt flow with inline form submission.
  function handleSavePreset() {
    const layer = layers[activeLayerIndex];
    if (!layer || !presetName.trim()) return;

    const preset: MaterialPreset = {
      id: `custom_${Date.now()}`,
      name: presetName.trim(),
      material: presetMaterial.trim() || "Custom",
      thickness: presetThickness.trim() || "",
      mode: layer.mode,
      power: layer.power,
      powerMin: layer.powerMin,
      speed: layer.speed,
      passes: layer.passes,
      airAssist: layer.airAssist,
      interval: layer.interval,
    };
    useStore.getState().addMaterial(preset);
    setShowSaveForm(false);
    setPresetName("");
    setPresetMaterial("");
    setPresetThickness("");
  }

  function cancelSavePreset() {
    setShowSaveForm(false);
    setPresetName("");
    setPresetMaterial("");
    setPresetThickness("");
  }

  async function exportMaterials() {
    try {
      const dialog = await import("@tauri-apps/plugin-dialog");
      const fs = await import("@tauri-apps/plugin-fs");
      const path = await dialog.save({
        filters: [{ name: "JSON", extensions: ["json"] }],
        defaultPath: "kerf-materials.json",
      });
      if (!path) return;
      const json = writePresetFile(materials);
      await fs.writeTextFile(typeof path === "string" ? path : String(path), json);
    } catch (e) {
      useStore.getState().addConsoleLine(`Export materials failed: ${e}`, "error");
    }
  }

  function reportImport(text: string, type: "info" | "warning" | "error") {
    setWaiting(null);
    setImportResult({ text });
    useStore.getState().addConsoleLine(text, type);
  }

  function addPresets(presets: MaterialPreset[], skipped: number, present: number) {
    // Asked again: the library can change while a question waits.
    const existing = new Set(useStore.getState().materials.map((m) => m.id));
    const added = presets.filter((p) => !existing.has(p.id));
    for (const preset of added) useStore.getState().addMaterial(preset);

    const already = present + presets.length - added.length;
    const words: string[] = [];
    if (added.length > 0) {
      words.push(`Imported ${added.length} preset${added.length !== 1 ? "s" : ""}.`);
    } else if (already > 0) {
      words.push("Every preset in this file is already in your library. Nothing was added.");
    } else {
      words.push("There are no presets in this file. Nothing was added.");
    }
    if (skipped > 0) {
      words.push(`Skipped ${skipped} invalid entr${skipped !== 1 ? "ies" : "y"}.`);
    }
    reportImport(
      words.join(" "),
      skipped === 0 ? "info" : added.length === 0 ? "error" : "warning"
    );
  }

  function answerImport(presets: MaterialPreset[] | null) {
    if (!waiting) return;
    if (presets) addPresets(presets, waiting.skipped, 0);
    else reportImport("Import cancelled. Nothing was added.", "info");
    // The button that was pressed is gone. Focus goes back to where this began.
    importButton.current?.focus();
  }

  async function importMaterials() {
    try {
      const dialog = await import("@tauri-apps/plugin-dialog");
      const fs = await import("@tauri-apps/plugin-fs");
      const path = await dialog.open({
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!path) return;
      const content = await fs.readTextFile(typeof path === "string" ? path : String(path));
      const read = readPresetFile(content, useStore.getState().materials);
      if (!read.ok) {
        reportImport(read.error, "error");
      } else if (read.question) {
        setImportResult(null);
        setWaiting({ question: read.question, fresh: read.fresh, skipped: read.skipped });
      } else {
        addPresets(read.fresh, read.skipped, read.present);
      }
    } catch (e) {
      reportImport(`Import failed. Nothing was added. ${e}`, "error");
    }
  }

  return (
    <div style={{ borderBottom: "1px solid var(--border)" }}>
      {/* Embedded in App's "Materials" section: that header is the only disclosure (P48). */}
      <div style={{ padding: "8px 12px" }}>
        {/* Search: a full-width row, then the library's text buttons */}
        <input
          placeholder="Search materials..."
          aria-label="Search materials"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          style={{ ...fieldStyle, marginBottom: "4px" }}
        />
        <div style={{ display: "flex", gap: "12px", marginBottom: "6px" }}>
          <button
            onClick={() => setShowSaveForm(true)}
            title="Save current layer settings as preset"
            style={textButtonStyle}
          >
            Save
          </button>
          <button
            onClick={exportMaterials}
            title="Export materials to JSON"
            style={textButtonStyle}
          >
            Export
          </button>
          <button
            ref={importButton}
            onClick={importMaterials}
            title="Import materials from JSON"
            style={textButtonStyle}
          >
            Import
          </button>
        </div>

        <ImportNotice
          waiting={waiting}
          shown={shown}
          result={importResult}
          onAnswer={answerImport}
        />

        {/* P3-B: Inline save preset form (replaces window.prompt) */}
        {showSaveForm && (
          <div
            style={{
              padding: "8px",
              marginBottom: "6px",
              background: "var(--bg-elevated)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              display: "flex",
              flexDirection: "column",
              gap: "4px",
            }}
          >
            <input
              placeholder="Preset name (e.g. Birch Plywood 3mm Cut)"
              aria-label="Preset name"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSavePreset();
                if (e.key === "Escape") cancelSavePreset();
              }}
              autoFocus
              style={fieldStyle}
            />
            <input
              placeholder="Material (e.g. Plywood)"
              aria-label="Material"
              value={presetMaterial}
              onChange={(e) => setPresetMaterial(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSavePreset();
                if (e.key === "Escape") cancelSavePreset();
              }}
              style={fieldStyle}
            />
            <input
              placeholder="Thickness (e.g. 3mm)"
              aria-label="Thickness"
              value={presetThickness}
              onChange={(e) => setPresetThickness(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSavePreset();
                if (e.key === "Escape") cancelSavePreset();
              }}
              style={fieldStyle}
            />
            <div style={{ display: "flex", gap: "4px", justifyContent: "flex-end" }}>
              <button
                onClick={cancelSavePreset}
                style={{
                  background: "none",
                  border: "1px solid var(--border-control)",
                  borderRadius: "var(--radius-sm)",
                  color: "var(--text-secondary)",
                  padding: "3px 10px",
                  minHeight: "24px",
                  fontSize: "var(--text-xs)",
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
              <button
                onClick={handleSavePreset}
                disabled={!presetName.trim()}
                style={{
                  background: presetName.trim() ? "var(--accent-strong)" : "var(--bg-input)",
                  // Disabled, it must not look like Cancel beside it.
                  border: presetName.trim()
                    ? "1px solid var(--border-control)"
                    : "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  color: presetName.trim() ? "#fff" : "var(--text-disabled)",
                  padding: "3px 10px",
                  minHeight: "24px",
                  fontSize: "var(--text-xs)",
                  cursor: presetName.trim() ? "pointer" : "default",
                }}
              >
                Save
              </button>
            </div>
          </div>
        )}

        {/* Material groups */}
        <div style={{ maxHeight: "200px", overflow: "auto" }}>
          {filteredGroups.map(([group, presets]) => (
            <div key={group} style={{ marginBottom: "4px" }}>
              {/* Shown as typed: a thickness unit is never uppercased. */}
              <div
                style={{
                  fontSize: "var(--text-xs)",
                  color: "var(--text-muted)",
                  padding: "3px 4px",
                  fontWeight: 600,
                }}
              >
                {group}
              </div>
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  onClick={() => applyPreset(preset)}
                  style={{
                    display: "flex",
                    width: "100%",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "8px",
                    background: "none",
                    border: "none",
                    color: "var(--text-primary)",
                    padding: "3px 8px",
                    minHeight: "24px",
                    fontSize: "11px",
                    cursor: "pointer",
                    borderRadius: "var(--radius-sm)",
                    textAlign: "left",
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-hover)")}
                  onMouseLeave={(e) => (e.currentTarget.style.background = "none")}
                >
                  {KERF_PRESET_IDS.has(preset.id) ? (
                    <span>{preset.mode === "fill" ? "Engrave" : "Cut"}</span>
                  ) : (
                    <span
                      title={`${preset.name} (${preset.mode === "fill" ? "Engrave" : "Cut"})`}
                      style={{
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {preset.name}
                    </span>
                  )}
                  <span
                    style={{
                      flexShrink: 0,
                      fontSize: "var(--text-xs)",
                      color: "var(--text-muted)",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {preset.power}% {preset.speed}mm/min x{preset.passes}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
