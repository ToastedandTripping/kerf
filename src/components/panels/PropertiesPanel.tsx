import { useEffect, useRef, useState } from "react";
import { useStore } from "../../app/store";
import type { DesignObject, ImageAdjustments, Layer } from "../../app/types";
import { openDitherPreview } from "../../app/App";
import { movePartial, scalePartial } from "../../lib/geometry";
import { MM_PER_INCH } from "../../lib/constants";
import { BUNDLED_FONTS } from "../../app/store/geometryActions";
import { SHARED_BURN_NOTE, burnsAsOneArea } from "../viewport/layerDisplayColor";
const UNITS_KEY = "kerf-display-units";

// N1: @font-face declarations derived from BUNDLED_FONTS (single source of truth).
let fontFacesInjected = false;
function injectFontFaces() {
  if (fontFacesInjected) return;
  fontFacesInjected = true;
  const css = BUNDLED_FONTS.map((f) => {
    // Extract the primary family name from the cssFamily string (e.g. "'Open Sans', sans-serif" → "Open Sans")
    const familyName = f.cssFamily.split(",")[0].trim().replace(/'/g, "");
    return `@font-face { font-family: '${familyName}'; src: url('${f.file}') format('truetype'); font-weight: 400; font-style: normal; font-display: swap; }`;
  }).join("\n");
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
}
injectFontFaces();

/** The burn note is looked at again this long after the shapes last changed. */
const BURN_NOTE_SETTLE_MS = 150;

/**
 * Whether the selection holds outlines that burn together untinted. Checking
 * walks the whole group, so it is done at once only when the selection or the
 * layers change. While the shapes themselves are changing (a drag writes them
 * on every move) it waits until they have been still.
 */
function useSharedBurnNote(
  objects: DesignObject[],
  selectedIds: string[],
  layers: Layer[]
): boolean {
  const [shown, setShown] = useState(false);
  const checkedFor = useRef<{ selectedIds: string[]; layers: Layer[] } | null>(null);
  useEffect(() => {
    const check = () =>
      setShown(objects.some((o) => selectedIds.includes(o.id) && burnsAsOneArea(o, layers)));
    const last = checkedFor.current;
    checkedFor.current = { selectedIds, layers };
    if (!last || last.selectedIds !== selectedIds || last.layers !== layers) {
      check();
      return;
    }
    const timer = setTimeout(check, BURN_NOTE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [objects, selectedIds, layers]);
  return shown;
}

export function PropertiesPanel() {
  const selectedIds = useStore((s) => s.selectedIds);
  const objects = useStore((s) => s.objects);
  const layers = useStore((s) => s.layers);
  const updateObject = useStore((s) => s.updateObject);
  const moveObjectsToLayer = useStore((s) => s.moveObjectsToLayer);
  const beginEdit = useStore((s) => s.beginPropertyEdit);
  const commitEdit = useStore((s) => s.commitPropertyEdit);
  const sharedBurnNote = useSharedBurnNote(objects, selectedIds, layers);

  const [displayUnit, setDisplayUnit] = useState<"mm" | "in">(() => {
    try {
      return (localStorage.getItem(UNITS_KEY) as "mm" | "in") || "mm";
    } catch {
      return "mm";
    }
  });
  const [aspectLocked, setAspectLocked] = useState(false);

  const toggleUnit = () => {
    const next = displayUnit === "mm" ? "in" : "mm";
    setDisplayUnit(next);
    try {
      localStorage.setItem(UNITS_KEY, next);
    } catch {
      // localStorage unavailable (private browsing, disabled storage) — non-critical, ignore
    }
  };

  const toDisplay = (mm: number) => (displayUnit === "in" ? mm / MM_PER_INCH : mm);
  const fromDisplay = (v: number) => (displayUnit === "in" ? v * MM_PER_INCH : v);
  const unitLabel = displayUnit;

  const selected = objects.filter((o) => selectedIds.includes(o.id));

  if (selected.length === 0) {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <div
          style={{
            padding: "8px 12px",
            fontSize: "11px",
            fontWeight: 600,
            color: "var(--text-secondary)",
            textTransform: "uppercase",
            letterSpacing: "0.5px",
          }}
        >
          Properties
        </div>
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-muted)",
            fontSize: "12px",
            padding: "20px",
            textAlign: "center",
          }}
        >
          No selection
        </div>
      </div>
    );
  }

  const obj = selected[0];
  const multi = selected.length > 1;

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "auto" }}>
      <div
        style={{
          padding: "8px 12px",
          fontSize: "11px",
          fontWeight: 600,
          color: "var(--text-secondary)",
          textTransform: "uppercase",
          letterSpacing: "0.5px",
        }}
      >
        Properties {multi ? `(${selected.length})` : ""}
      </div>

      {/* Layer indicator + selector (works for single and multi-select) */}
      {(() => {
        const layerIndices = new Set(selected.map((o) => o.layerIndex));
        const isMixed = layerIndices.size > 1;
        const currentIndex = isMixed ? -1 : [...layerIndices][0];
        const currentLayer = isMixed ? null : layers[currentIndex];
        return (
          <div style={{ padding: "0 12px 8px", display: "flex", alignItems: "center", gap: "8px" }}>
            <div
              style={{
                width: "10px",
                height: "10px",
                borderRadius: "2px",
                flexShrink: 0,
                background: currentLayer?.color || "transparent",
                border: isMixed ? "1px dashed var(--text-muted)" : "none",
              }}
            />
            <select
              value={currentIndex}
              onChange={(e) => moveObjectsToLayer(selectedIds, Number(e.target.value))}
              style={{
                flex: 1,
                background: "var(--bg-input)",
                border: "1px solid var(--border)",
                color: "var(--text-primary)",
                padding: "3px 6px",
                borderRadius: "var(--radius-sm)",
                fontSize: "11px",
                cursor: "pointer",
                appearance: "none",
                WebkitAppearance: "none",
                backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8' viewBox='0 0 8 8'%3E%3Cpath d='M0 2l4 4 4-4' fill='none' stroke='%23888' stroke-width='1.5'/%3E%3C/svg%3E")`,
                backgroundRepeat: "no-repeat",
                backgroundPosition: "right 6px center",
                paddingRight: "20px",
              }}
            >
              {isMixed && (
                <option value={-1} disabled>
                  Mixed
                </option>
              )}
              {layers.map((l) => (
                <option key={l.index} value={l.index}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        );
      })()}

      {/* The canvas cannot tint outlines that burn together as one even-odd
          area (a letter with a hole), so say here that they do burn. */}
      {sharedBurnNote && (
        <div
          data-testid="shared-burn-note"
          style={{
            padding: "0 12px 8px",
            fontSize: "var(--text-xs)",
            color: "var(--text-secondary)",
          }}
        >
          {SHARED_BURN_NOTE}
        </div>
      )}

      {!multi && (
        <div style={{ padding: "0 12px 12px" }}>
          {/* Name */}
          <PropertyRow label="Name">
            <input
              value={obj.name}
              onChange={(e) => updateObject(obj.id, { name: e.target.value })}
              onFocus={beginEdit}
              onBlur={commitEdit}
              style={inputStyle}
            />
          </PropertyRow>

          {/* Position — W1b: movePartial/scalePartial keep path points synced */}
          <PropertyGroup label="Position">
            <NumberField
              label="X"
              value={toDisplay(obj.transform.x)}
              onChange={(v) =>
                updateObject(obj.id, movePartial(obj, fromDisplay(v), obj.transform.y))
              }
              unit={unitLabel}
              step={displayUnit === "in" ? 0.01 : 1}
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
            <NumberField
              label="Y"
              value={toDisplay(obj.transform.y)}
              onChange={(v) =>
                updateObject(obj.id, movePartial(obj, obj.transform.x, fromDisplay(v)))
              }
              unit={unitLabel}
              step={displayUnit === "in" ? 0.01 : 1}
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
          </PropertyGroup>

          {/* Size */}
          <PropertyGroup
            label="Size"
            trailing={
              <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                <button
                  onClick={() => setAspectLocked(!aspectLocked)}
                  title={aspectLocked ? "Unlock aspect ratio" : "Lock aspect ratio"}
                  style={{
                    background: aspectLocked ? "var(--accent, #4a90e2)" : "none",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    cursor: "pointer",
                    padding: "1px 4px",
                    color: aspectLocked ? "#fff" : "var(--text-muted)",
                    fontSize: "9px",
                    lineHeight: 1,
                  }}
                >
                  {aspectLocked ? "1:1" : "W/H"}
                </button>
                <button
                  onClick={toggleUnit}
                  title={`Switch to ${displayUnit === "mm" ? "inches" : "millimeters"}`}
                  style={{
                    background: "none",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    cursor: "pointer",
                    padding: "1px 4px",
                    color: "var(--text-muted)",
                    fontSize: "9px",
                    lineHeight: 1,
                  }}
                >
                  {displayUnit}
                </button>
              </div>
            }
          >
            <NumberField
              label="W"
              value={toDisplay(obj.transform.width)}
              onChange={(v) => {
                const newW = Math.max(0, fromDisplay(v));
                const newH =
                  aspectLocked && obj.transform.width > 0
                    ? obj.transform.height * (newW / obj.transform.width)
                    : obj.transform.height;
                updateObject(
                  obj.id,
                  scalePartial(obj, {
                    x: obj.transform.x,
                    y: obj.transform.y,
                    width: newW,
                    height: newH,
                  })
                );
              }}
              unit={unitLabel}
              step={displayUnit === "in" ? 0.01 : 1}
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
            <NumberField
              label="H"
              value={toDisplay(obj.transform.height)}
              onChange={(v) => {
                const newH = Math.max(0, fromDisplay(v));
                const newW =
                  aspectLocked && obj.transform.height > 0
                    ? obj.transform.width * (newH / obj.transform.height)
                    : obj.transform.width;
                updateObject(
                  obj.id,
                  scalePartial(obj, {
                    x: obj.transform.x,
                    y: obj.transform.y,
                    width: newW,
                    height: newH,
                  })
                );
              }}
              unit={unitLabel}
              step={displayUnit === "in" ? 0.01 : 1}
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
          </PropertyGroup>

          {/* Rotation */}
          <PropertyGroup label="Rotation">
            <NumberField
              label="Deg"
              value={obj.transform.rotation}
              onChange={(v) =>
                updateObject(obj.id, {
                  transform: { ...obj.transform, rotation: v },
                })
              }
              unit="deg"
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
          </PropertyGroup>

          {/* Stroke */}
          <PropertyGroup label="Stroke">
            <PropertyRow label="Color">
              <input
                type="color"
                value={obj.stroke}
                onChange={(e) => updateObject(obj.id, { stroke: e.target.value })}
                onFocus={beginEdit}
                onBlur={commitEdit}
                style={{
                  width: "28px",
                  height: "22px",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  background: "none",
                  cursor: "pointer",
                  padding: 0,
                }}
              />
            </PropertyRow>
            <NumberField
              label="Width"
              value={obj.strokeWidth}
              onChange={(v) => updateObject(obj.id, { strokeWidth: Math.max(0, v) })}
              unit="px"
              step={0.5}
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
          </PropertyGroup>

          {/* Corner radius for rectangles */}
          {obj.type === "rectangle" && (
            <PropertyGroup label="Corners">
              <NumberField
                label="Radius"
                value={toDisplay(obj.cornerRadius || 0)}
                onChange={(v) =>
                  updateObject(obj.id, { cornerRadius: Math.max(0, fromDisplay(v)) })
                }
                unit={unitLabel}
                step={displayUnit === "in" ? 0.01 : 1}
                onFocus={beginEdit}
                onBlur={commitEdit}
              />
            </PropertyGroup>
          )}

          {/* Opacity & Power Scale */}
          <PropertyGroup label="Appearance">
            <NumberField
              label="Opacity"
              value={Math.round(obj.opacity * 100)}
              onChange={(v) =>
                updateObject(obj.id, { opacity: Math.max(0, Math.min(100, v)) / 100 })
              }
              unit="%"
              step={1}
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
            <NumberField
              label="Power Scale"
              value={Math.round((obj.powerScale ?? 1) * 100)}
              onChange={(v) =>
                updateObject(obj.id, { powerScale: Math.max(1, Math.min(100, v)) / 100 })
              }
              unit="%"
              step={5}
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
          </PropertyGroup>

          {/* Cut Order */}
          <PropertyGroup label="Cut Order">
            <NumberField
              label="Priority"
              value={obj.priority ?? 0}
              onChange={(v) =>
                updateObject(obj.id, { priority: Math.max(0, Math.min(99, Math.round(v))) })
              }
              unit=""
              step={1}
              onFocus={beginEdit}
              onBlur={commitEdit}
            />
            <div
              style={{
                fontSize: "10px",
                color: "var(--text-muted)",
                marginTop: "4px",
                lineHeight: 1.4,
              }}
            >
              Higher cuts first. 0 = default order.
            </div>
          </PropertyGroup>

          {/* Text properties */}
          {obj.type === "text" && (
            <PropertyGroup label="Text">
              <PropertyRow label="Content">
                <textarea
                  value={obj.text ?? ""}
                  onChange={(e) => updateObject(obj.id, { text: e.target.value })}
                  onFocus={beginEdit}
                  onBlur={commitEdit}
                  rows={Math.min(5, (obj.text ?? "").split("\n").length || 1)}
                  style={{
                    ...inputStyle,
                    resize: "vertical",
                    lineHeight: "1.3",
                    minHeight: "24px",
                    fontFamily: "inherit",
                  }}
                />
              </PropertyRow>
              <NumberField
                label="Size"
                value={obj.fontSize ?? 16}
                onChange={(v) => updateObject(obj.id, { fontSize: Math.max(1, v) })}
                unit="px"
                step={1}
                onFocus={beginEdit}
                onBlur={commitEdit}
              />
              <PropertyRow label="Align">
                <div style={{ display: "flex", gap: "2px" }}>
                  {(["left", "center", "right"] as const).map((a) => (
                    <button
                      key={a}
                      onClick={() => {
                        beginEdit();
                        updateObject(obj.id, { textAlign: a });
                        commitEdit();
                      }}
                      style={{
                        ...inputStyle,
                        flex: 1,
                        cursor: "pointer",
                        fontWeight: (obj.textAlign ?? "left") === a ? 700 : 400,
                        background:
                          (obj.textAlign ?? "left") === a
                            ? "rgba(74, 144, 226, 0.2)"
                            : inputStyle.background,
                        border:
                          (obj.textAlign ?? "left") === a
                            ? "1px solid rgba(74, 144, 226, 0.5)"
                            : "1px solid transparent",
                        textAlign: "center",
                        padding: "2px 4px",
                        fontSize: "11px",
                        textTransform: "uppercase",
                        letterSpacing: "0.5px",
                      }}
                    >
                      {a === "left" ? "L" : a === "center" ? "C" : "R"}
                    </button>
                  ))}
                </div>
              </PropertyRow>
              <PropertyRow label="Font">
                <select
                  value={obj.fontFamily ?? "sans-serif"}
                  onChange={(e) => updateObject(obj.id, { fontFamily: e.target.value })}
                  onFocus={beginEdit}
                  onBlur={commitEdit}
                  style={{
                    ...inputStyle,
                    appearance: "none",
                    WebkitAppearance: "none",
                    backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8' viewBox='0 0 8 8'%3E%3Cpath d='M0 2l4 4 4-4' fill='none' stroke='%23888' stroke-width='1.5'/%3E%3C/svg%3E")`,
                    backgroundRepeat: "no-repeat",
                    backgroundPosition: "right 6px center",
                    paddingRight: "20px",
                    cursor: "pointer",
                  }}
                >
                  {BUNDLED_FONTS.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </PropertyRow>
            </PropertyGroup>
          )}

          {/* Image adjustments */}
          {obj.type === "image" && (
            <PropertyGroup label="Image">
              <NumberField
                label="Brightness"
                value={obj.imageAdjustments?.brightness ?? 0}
                onChange={(v) =>
                  updateObject(obj.id, {
                    imageAdjustments: {
                      ...obj.imageAdjustments,
                      brightness: v,
                      contrast: obj.imageAdjustments?.contrast ?? 0,
                      gamma: obj.imageAdjustments?.gamma ?? 1,
                      invert: obj.imageAdjustments?.invert ?? false,
                    } satisfies ImageAdjustments,
                  })
                }
                unit=""
                step={1}
                onFocus={beginEdit}
                onBlur={commitEdit}
              />
              <NumberField
                label="Contrast"
                value={obj.imageAdjustments?.contrast ?? 0}
                onChange={(v) =>
                  updateObject(obj.id, {
                    imageAdjustments: {
                      ...obj.imageAdjustments,
                      brightness: obj.imageAdjustments?.brightness ?? 0,
                      contrast: v,
                      gamma: obj.imageAdjustments?.gamma ?? 1,
                      invert: obj.imageAdjustments?.invert ?? false,
                    } satisfies ImageAdjustments,
                  })
                }
                unit=""
                step={1}
                onFocus={beginEdit}
                onBlur={commitEdit}
              />
              <NumberField
                label="Gamma"
                value={obj.imageAdjustments?.gamma ?? 1}
                onChange={(v) =>
                  updateObject(obj.id, {
                    imageAdjustments: {
                      ...obj.imageAdjustments,
                      brightness: obj.imageAdjustments?.brightness ?? 0,
                      contrast: obj.imageAdjustments?.contrast ?? 0,
                      gamma: v,
                      invert: obj.imageAdjustments?.invert ?? false,
                    } satisfies ImageAdjustments,
                  })
                }
                unit=""
                step={0.1}
                onFocus={beginEdit}
                onBlur={commitEdit}
              />
              <PropertyRow label="Invert">
                <input
                  type="checkbox"
                  checked={obj.imageAdjustments?.invert ?? false}
                  onChange={(e) =>
                    updateObject(obj.id, {
                      imageAdjustments: {
                        brightness: obj.imageAdjustments?.brightness ?? 0,
                        contrast: obj.imageAdjustments?.contrast ?? 0,
                        gamma: obj.imageAdjustments?.gamma ?? 1,
                        invert: e.target.checked,
                        removeBackground: obj.imageAdjustments?.removeBackground ?? false,
                        bgTolerance: obj.imageAdjustments?.bgTolerance ?? 20,
                      } satisfies ImageAdjustments,
                    })
                  }
                  onFocus={beginEdit}
                  onBlur={commitEdit}
                />
              </PropertyRow>
              <PropertyRow label="Remove Bg">
                <input
                  type="checkbox"
                  checked={obj.imageAdjustments?.removeBackground ?? false}
                  onChange={(e) =>
                    updateObject(obj.id, {
                      imageAdjustments: {
                        brightness: obj.imageAdjustments?.brightness ?? 0,
                        contrast: obj.imageAdjustments?.contrast ?? 0,
                        gamma: obj.imageAdjustments?.gamma ?? 1,
                        invert: obj.imageAdjustments?.invert ?? false,
                        removeBackground: e.target.checked,
                        bgTolerance: obj.imageAdjustments?.bgTolerance ?? 20,
                      } satisfies ImageAdjustments,
                    })
                  }
                  onFocus={beginEdit}
                  onBlur={commitEdit}
                />
              </PropertyRow>
              {(obj.imageAdjustments?.removeBackground ?? false) && (
                <NumberField
                  label="Tolerance"
                  value={obj.imageAdjustments?.bgTolerance ?? 20}
                  onChange={(v) =>
                    updateObject(obj.id, {
                      imageAdjustments: {
                        brightness: obj.imageAdjustments?.brightness ?? 0,
                        contrast: obj.imageAdjustments?.contrast ?? 0,
                        gamma: obj.imageAdjustments?.gamma ?? 1,
                        invert: obj.imageAdjustments?.invert ?? false,
                        removeBackground: obj.imageAdjustments?.removeBackground ?? false,
                        bgTolerance: Math.max(0, Math.min(50, v)),
                      } satisfies ImageAdjustments,
                    })
                  }
                  unit=""
                  step={1}
                  onFocus={beginEdit}
                  onBlur={commitEdit}
                />
              )}
              <button
                onClick={() => openDitherPreview(obj.id)}
                style={{
                  marginTop: 4,
                  width: "100%",
                  padding: "5px 8px",
                  fontSize: 11,
                  background: "var(--bg-input)",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                }}
              >
                Preview Dither
              </button>
            </PropertyGroup>
          )}
        </div>
      )}
    </div>
  );
}

function PropertyGroup({
  label,
  children,
  trailing,
}: {
  label: string;
  children: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  return (
    <div style={{ marginBottom: "8px" }}>
      <div
        style={{
          fontSize: "10px",
          color: "var(--text-muted)",
          marginBottom: "4px",
          textTransform: "uppercase",
          letterSpacing: "0.3px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        {label}
        {trailing}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>{children}</div>
    </div>
  );
}

function PropertyRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "8px",
        marginBottom: "4px",
      }}
    >
      <span
        style={{
          fontSize: "11px",
          color: "var(--text-secondary)",
          minWidth: "40px",
        }}
      >
        {label}
      </span>
      {children}
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  unit,
  step = 1,
  onFocus,
  onBlur,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  unit: string;
  step?: number;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "4px",
      }}
    >
      <span
        style={{
          fontSize: "11px",
          color: "var(--text-muted)",
          minWidth: "16px",
        }}
      >
        {label}
      </span>
      <input
        type="number"
        value={Math.round(value * 100) / 100}
        step={step}
        onChange={(e) => {
          const v = parseFloat(e.target.value);
          if (!isNaN(v)) onChange(v);
        }}
        onFocus={onFocus}
        onBlur={onBlur}
        style={inputStyle}
      />
      <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>{unit}</span>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  color: "var(--text-primary)",
  padding: "4px 6px",
  fontSize: "12px",
  width: "100%",
};
