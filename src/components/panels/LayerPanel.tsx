import { useState, useRef, useMemo, useEffect, useLayoutEffect } from "react";
import { useStore } from "../../app/store";
import type { Layer, CutMode, LineOverlay, MaterialPreset } from "../../app/types";
import { LINE_OVERLAY_DEFAULTS, clampPowerMin } from "../../app/types";
import { PowerCurveEditor, PowerCurveThumbnail } from "./PowerCurveEditor";
import type { CurvePoint } from "./PowerCurveEditor";
import { SpeedInput } from "./SpeedInput";
import { NumberField } from "../ui/NumberField";
import { releaseStartHold } from "../ui/startHold";
import { activePresetOf, editsPresetSettings, presetLabel, presetPatch } from "../../lib/presets";
import { shapesByLayer } from "../../lib/layerContents";
import type { LayerShape } from "../../lib/layerContents";
import { kerfOffsetFrom, kerfSide, kerfWidth } from "../../lib/kerfWidth";
import type { KerfSide } from "../../lib/kerfWidth";
import {
  editLayer,
  editOverlay,
  handleHistoryKey,
  useSliderToken,
} from "../../app/store/layerEdits";

// The limits each box applies when a number is stored.
const percent = (n: number) => Math.max(0, Math.min(100, n));
const atLeastZero = (n: number) => Math.max(0, n);

// The Tabs and Perf rows hold two boxes each. Their lines start past both and
// grow upward, where no row has a box that far right.
const pastRow = (px: number): React.CSSProperties => ({
  left: `calc(100% + ${px}px)`,
  top: "auto",
  bottom: 0,
  transform: "none",
  maxWidth: "84px",
});

// W4 — minimum power can never exceed commanded power.
//
// The enforcement lives in Rust (`clamp_power_min` in
// src-tauri/src/engine/gcode_gen.rs), because generation is the one point every
// caller must pass through. These helpers are the OPERATOR-FACING half: they
// stop the invalid state being entered at all, and make the reason visible,
// rather than letting someone set Min Pwr above Power and then silently having
// it ignored at the machine. Same rule, stated in the same direction, in both
// places.
/** Lowering Power drags Min Pwr down with it, so the pair can never invert.
 *  The Min Pwr number visibly moves — that IS the feedback. */
function withPowerClamp(
  power: number,
  currentPowerMin: number
): { power: number; powerMin?: number } {
  return currentPowerMin > power ? { power, powerMin: power } : { power };
}

function powerMinHint(power: number): string {
  return `Minimum power is capped at Power (${power}%). Min power can never exceed commanded power.`;
}

const inputStyle: React.CSSProperties = {
  background: "var(--bg-input)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  color: "var(--text-primary)",
  padding: "3px 6px",
  fontSize: "11px",
  width: "100%",
};

const selectStyle: React.CSSProperties = {
  ...inputStyle,
  appearance: "none",
  cursor: "pointer",
  paddingRight: "16px",
  backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5' viewBox='0 0 8 5'%3E%3Cpath d='M0 0l4 5 4-5z' fill='%23999'/%3E%3C/svg%3E")`,
  backgroundRepeat: "no-repeat",
  backgroundPosition: "right 4px center",
};

/** A header button big enough to hit. The header takes the extra width back out
 *  of its gaps and ends, so a row needs no more of the 300px panel than before. */
const targetStyle: React.CSSProperties = {
  width: "24px",
  height: "24px",
  flexShrink: 0,
  padding: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  // Inside the button: the scrolling column would clip a ring drawn outside it.
  outlineOffset: "-2px",
};

const NO_SHAPES: LayerShape[] = [];

export function LayerPanel() {
  const layers = useStore((s) => s.layers);
  const objects = useStore((s) => s.objects);
  const shapes = useMemo(() => shapesByLayer(objects), [objects]);
  const activeLayerIndex = useStore((s) => s.activeLayerIndex);
  const setActiveLayerIndex = useStore((s) => s.setActiveLayerIndex);
  const reorderLayers = useStore((s) => s.reorderLayers);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const dragSourceRef = useRef<number | null>(null);

  return (
    <div
      onKeyDown={handleHistoryKey}
      style={{
        borderBottom: "1px solid var(--border)",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          padding: "8px 12px",
          fontSize: "11px",
          fontWeight: 600,
          color: "var(--text-primary)",
          textTransform: "uppercase",
          letterSpacing: "0.5px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span>Cut Layers</span>
        <span style={{ fontSize: "9px", color: "var(--text-muted)", fontWeight: 400 }}>
          drag to reorder
        </span>
      </div>
      <div style={{ overflow: "auto", flex: 1 }}>
        {layers.map((layer, pos) => (
          <div
            key={layer.index}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverIndex(layer.index);
            }}
            onDragLeave={() => setDragOverIndex(null)}
            onDrop={() => {
              if (dragSourceRef.current !== null && dragSourceRef.current !== layer.index) {
                reorderLayers(dragSourceRef.current, layer.index);
              }
              dragSourceRef.current = null;
              setDragOverIndex(null);
            }}
            onDragEnd={() => {
              dragSourceRef.current = null;
              setDragOverIndex(null);
            }}
            style={{
              borderTop:
                dragOverIndex === layer.index
                  ? "2px solid var(--accent, #4a90e2)"
                  : "2px solid transparent",
            }}
          >
            <LayerRow
              layer={layer}
              shapes={shapes.get(layer.index) ?? NO_SHAPES}
              position={pos + 1}
              active={layer.index === activeLayerIndex}
              onClick={() => setActiveLayerIndex(layer.index)}
              onDragStart={() => {
                dragSourceRef.current = layer.index;
              }}
              onUpdate={(partial, token) => editLayer(layer.index, partial, token)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function LayerRow({
  layer,
  shapes,
  position,
  active,
  onClick,
  onDragStart,
  onUpdate,
}: {
  layer: Layer;
  shapes: LayerShape[];
  position: number;
  active: boolean;
  onClick: () => void;
  onDragStart: () => void;
  onUpdate: (partial: Partial<Layer>, token?: object) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [curveEditorOpen, setCurveEditorOpen] = useState(false);
  const slide = useSliderToken();
  const holdsImage = shapes.some((s) => s.type === "image");
  const projectEpoch = useStore((s) => s.projectEpoch);
  // A reorder renumbers the layers and another project reuses the numbers, so
  // the kerf settings are kept by name and colour.
  const kerfKey = `${projectEpoch} ${layer.name} ${layer.color}`;

  // A hand edit clears activePreset only when it writes a setting presets hold
  const onManualUpdate = (partial: Partial<Layer>, token?: object) => {
    if (!("activePreset" in partial) && editsPresetSettings(partial)) {
      onUpdate({ ...partial, activePreset: undefined }, token);
    } else {
      onUpdate(partial, token);
    }
  };

  // U7: Highlight layer if any selected object belongs to it
  const hasSelectedObject = useStore((s) =>
    s.selectedIds.some((id) => s.objectsById.get(id)?.layerIndex === layer.index)
  );

  const defaultCurve = useMemo<CurvePoint[]>(
    () => [
      { x: 0, y: 100 },
      { x: 255, y: 0 },
    ],
    []
  );

  return (
    <div
      style={{
        borderLeft: `3px solid ${layer.color}`,
        transition: "background 0.1s",
        background: hasSelectedObject && !active ? "rgba(74,144,226,0.06)" : undefined,
      }}
    >
      {/* Header row. Only this part drags: the settings below, and the curve
          window drawn among them, use the same press for their own controls. */}
      <div
        draggable
        onDragStart={onDragStart}
        onClick={onClick}
        style={{
          display: "flex",
          alignItems: "center",
          gap: "6px",
          // The 24px buttons bring their own room at each end.
          padding: "1px 2px 1px 0",
          background: active ? "var(--bg-active)" : "transparent",
          cursor: "pointer",
        }}
        onMouseEnter={(e) => {
          if (!active) e.currentTarget.style.background = "var(--bg-hover)";
        }}
        onMouseLeave={(e) => {
          if (!active) e.currentTarget.style.background = "transparent";
        }}
      >
        {/* Expand toggle */}
        <button
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(!expanded);
          }}
          aria-expanded={expanded}
          aria-label={`${layer.name} settings`}
          style={{
            background: "none",
            border: "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: "10px",
            ...targetStyle,
            marginRight: "-6px",
          }}
        >
          {expanded ? "\u25BC" : "\u25B6"}
        </button>

        {/* Cut order number */}
        <span
          style={{
            fontSize: "9px",
            color: "var(--text-muted)",
            fontFamily: "var(--font-mono)",
            width: "12px",
            textAlign: "center",
          }}
        >
          {position}
        </span>

        {/* Color swatch */}
        <div
          style={{
            width: "10px",
            height: "10px",
            borderRadius: "2px",
            background: layer.color,
            flexShrink: 0,
          }}
        />

        {/* Name */}
        <span
          style={{
            flex: 1,
            fontSize: "11px",
            color: layer.visible ? "var(--text-primary)" : "var(--text-muted)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {layer.name}
        </span>

        {shapes.length > 0 && (
          <span
            style={{
              fontSize: "9px",
              color: "var(--text-muted)",
              fontFamily: "var(--font-mono)",
              minWidth: "14px",
              textAlign: "center",
            }}
          >
            {shapes.length}
          </span>
        )}

        {/* Mode badge */}
        <span
          style={{
            fontSize: "9px",
            padding: "1px 4px",
            borderRadius: "3px",
            background:
              layer.mode === "fill"
                ? "rgba(226,74,74,0.2)"
                : layer.mode === "offsetFill"
                  ? "rgba(74,226,138,0.2)"
                  : layer.mode === "fillLine"
                    ? "rgba(226,165,74,0.2)"
                    : "rgba(74,144,226,0.2)",
            color:
              layer.mode === "fill"
                ? "#e28a8a"
                : layer.mode === "offsetFill"
                  ? "#8ae2b4"
                  : layer.mode === "fillLine"
                    ? "#e2c08a"
                    : "#8ab4e2",
            textTransform: "uppercase",
            fontWeight: 600,
          }}
        >
          {layer.mode === "offsetFill"
            ? "offset"
            : layer.mode === "fillLine"
              ? "fill+line"
              : layer.mode}
        </span>

        {/* Compact power/speed readout — values primary, units muted */}
        <span style={{ fontSize: "9px", fontFamily: "var(--font-mono)", whiteSpace: "nowrap" }}>
          <span style={{ color: "var(--text-primary)" }}>{layer.power}</span>
          <span style={{ color: "var(--text-muted)" }}>%</span>{" "}
          <span style={{ color: "var(--text-primary)" }}>{layer.speed}</span>
          <span style={{ color: "var(--text-muted)" }}>mm/min</span>
        </span>

        <div style={{ display: "flex", flexShrink: 0, marginLeft: "-6px" }}>
          {/* Output toggle */}
          <IconButton
            onClick={() => onUpdate({ output: !layer.output })}
            label={`${layer.name} output`}
            title={layer.output ? "Disable output (won't cut)" : "Enable output"}
            active={layer.output}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 14 14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
            >
              {layer.output ? (
                <path d="M7 2v8M3 6l4 4 4-4" />
              ) : (
                <>
                  <path d="M7 2v8M3 6l4 4 4-4" opacity="0.3" />
                  <line x1="2" y1="2" x2="12" y2="12" />
                </>
              )}
            </svg>
          </IconButton>

          {/* Visibility */}
          <IconButton
            onClick={() => onUpdate({ visible: !layer.visible })}
            label={`${layer.name} visible`}
            title={layer.visible ? "Hide" : "Show"}
            active={layer.visible}
          >
            {layer.visible ? (
              <svg
                width="12"
                height="12"
                viewBox="0 0 14 14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
              >
                <path d="M1 7s2.5-4 6-4 6 4 6 4-2.5 4-6 4-6-4-6-4z" />
                <circle cx="7" cy="7" r="2" />
              </svg>
            ) : (
              <svg
                width="12"
                height="12"
                viewBox="0 0 14 14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
              >
                <path d="M1 7s2.5-4 6-4 6 4 6 4-2.5 4-6 4-6-4-6-4z" />
                <line x1="2" y1="2" x2="12" y2="12" />
              </svg>
            )}
          </IconButton>
        </div>
      </div>

      {/* Expanded settings */}
      {expanded && (
        <div
          style={{
            padding: "6px 8px 12px 24px",
            // The same when active: small words are too faint on --bg-active.
            background: "rgba(0,0,0,0.15)",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
          }}
        >
          {/* Material Preset Quick-Apply */}
          <PresetQuickApply layer={layer} onUpdate={onManualUpdate} />

          <>
            {/* Mode */}
            <SettingRow label="Mode">
              <select
                value={layer.mode}
                onChange={(e) => onManualUpdate({ mode: e.target.value as CutMode })}
                style={selectStyle}
              >
                <option value="line">Line (Vector Cut)</option>
                <option value="fill">Fill (Raster Engrave)</option>
                <option value="fillLine">Fill + Line</option>
                <option value="offsetFill">Offset Fill</option>
              </select>
            </SettingRow>

            {/* Power */}
            <SettingRow label="Power">
              <div style={{ display: "flex", alignItems: "center", gap: "4px", width: "100%" }}>
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={layer.power}
                  {...slide.ends}
                  onChange={(e) =>
                    onManualUpdate(
                      withPowerClamp(Number(e.target.value), layer.powerMin),
                      slide.token()
                    )
                  }
                  style={{ flex: 1, minWidth: 0, accentColor: "var(--accent)" }}
                />
                <NumberField
                  label={`${layer.name} power`}
                  min={0}
                  max={100}
                  value={layer.power}
                  limit={percent}
                  onCommit={(n) => onManualUpdate(withPowerClamp(n, layer.powerMin))}
                  width={42}
                  side="left"
                />
                <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>%</span>
              </div>
            </SettingRow>

            {/* Min Power: only a picture burns with it */}
            {holdsImage && (
              <SettingRow label="Min Pwr">
                <div
                  style={{ display: "flex", alignItems: "center", gap: "4px", width: "100%" }}
                  title={powerMinHint(layer.power)}
                >
                  <input
                    type="range"
                    min="0"
                    max={layer.power}
                    value={Math.min(layer.powerMin, layer.power)}
                    {...slide.ends}
                    onChange={(e) =>
                      onManualUpdate(
                        { powerMin: clampPowerMin(layer.power, Number(e.target.value)) },
                        slide.token()
                      )
                    }
                    style={{ flex: 1, minWidth: 0, accentColor: "var(--accent)" }}
                  />
                  <NumberField
                    label={`${layer.name} minimum power`}
                    min={0}
                    max={layer.power}
                    value={Math.min(layer.powerMin, layer.power)}
                    limit={(n) => clampPowerMin(layer.power, n)}
                    onCommit={(n) => onManualUpdate({ powerMin: n })}
                    width={42}
                    side="left"
                  />
                  <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>%</span>
                </div>
              </SettingRow>
            )}

            {/* Speed */}
            <SettingRow label="Speed">
              <SpeedInput
                label={`${layer.name} speed`}
                value={layer.speed}
                onChange={(v, token) => onManualUpdate({ speed: v }, token)}
                raster={layer.mode === "fill" || layer.mode === "fillLine"}
              />
            </SettingRow>

            {/* Passes */}
            <SettingRow label="Passes">
              <NumberField
                label={`${layer.name} passes`}
                min={1}
                value={layer.passes}
                whole="Passes"
                refuse={(n) => n < 1}
                limit={(n) => Math.max(1, n)}
                onCommit={(n) => onManualUpdate({ passes: n })}
                width={50}
              />
            </SettingRow>

            {/* Power mode */}
            <SettingRow label="Power Mode">
              <select
                value={layer.powerMode}
                onChange={(e) =>
                  onManualUpdate({ powerMode: e.target.value as "constant" | "variable" })
                }
                style={selectStyle}
              >
                <option value="constant">Constant (M3)</option>
                <option value="variable">Variable (M4)</option>
              </select>
            </SettingRow>

            {/* Kerf */}
            {layer.mode === "line" && (
              <KerfSettings
                key={kerfKey}
                memory={kerfKey}
                layer={layer}
                onUpdate={onManualUpdate}
              />
            )}
            {layer.mode === "fillLine" && (
              <div style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>
                Kerf isn&apos;t applied to this layer&apos;s outline.
              </div>
            )}

            {/* Fill-specific settings */}
            {(layer.mode === "fill" ||
              layer.mode === "offsetFill" ||
              layer.mode === "fillLine") && (
              <>
                <SettingRow label="Interval">
                  <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <NumberField
                      label={`${layer.name} interval`}
                      min={0.01}
                      step={0.01}
                      value={layer.interval}
                      refuse={(n) => n <= 0}
                      limit={(n) => Math.max(0.01, n)}
                      onCommit={(n) => onManualUpdate({ interval: n })}
                      width={60}
                    />
                    <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>mm</span>
                  </div>
                </SettingRow>

                {(layer.mode === "fill" || layer.mode === "fillLine") && (
                  <>
                    {/* Dither, its two halftone settings and Curve: only the
                        picture engine (image_gcode_gen.rs) reads them. */}
                    {holdsImage && (
                      <SettingRow label="Dither">
                        <select
                          value={layer.dither}
                          onChange={(e) =>
                            onManualUpdate({ dither: e.target.value as Layer["dither"] })
                          }
                          style={selectStyle}
                        >
                          <option value="threshold">Threshold</option>
                          <option value="ordered">Ordered</option>
                          <option value="floydSteinberg">Floyd-Steinberg</option>
                          <option value="jarvis">Jarvis</option>
                          <option value="stucki">Stucki</option>
                          <option value="grayscale">Grayscale</option>
                          <option value="newsprint">Newsprint (Halftone)</option>
                        </select>
                      </SettingRow>
                    )}

                    {holdsImage && layer.dither === "newsprint" && (
                      <>
                        <SettingRow label="Cell Size">
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "4px",
                              width: "100%",
                            }}
                          >
                            <input
                              type="range"
                              min="2"
                              max="20"
                              value={layer.newsprintCellSize ?? 6}
                              {...slide.ends}
                              onChange={(e) =>
                                onManualUpdate(
                                  { newsprintCellSize: Number(e.target.value) },
                                  slide.token()
                                )
                              }
                              style={{ flex: 1, accentColor: "var(--accent)" }}
                            />
                            <NumberField
                              label={`${layer.name} cell size`}
                              whole="Cell size"
                              min={2}
                              max={20}
                              value={layer.newsprintCellSize ?? 6}
                              limit={(n) => Math.max(2, Math.min(20, n))}
                              onCommit={(n) => onManualUpdate({ newsprintCellSize: n })}
                              width={42}
                              side="left"
                            />
                            <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>px</span>
                          </div>
                        </SettingRow>
                        <SettingRow label="Angle">
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "4px",
                              width: "100%",
                            }}
                          >
                            <input
                              type="range"
                              min="0"
                              max="90"
                              step="5"
                              value={layer.newsprintAngle ?? 45}
                              {...slide.ends}
                              onChange={(e) =>
                                onManualUpdate(
                                  { newsprintAngle: Number(e.target.value) },
                                  slide.token()
                                )
                              }
                              style={{ flex: 1, accentColor: "var(--accent)" }}
                            />
                            <NumberField
                              label={`${layer.name} halftone angle`}
                              min={0}
                              max={90}
                              step={5}
                              value={layer.newsprintAngle ?? 45}
                              limit={(n) => Math.max(0, Math.min(90, n))}
                              onCommit={(n) => onManualUpdate({ newsprintAngle: n })}
                              width={42}
                              side="left"
                            />
                            <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                              {"°"}
                            </span>
                          </div>
                        </SettingRow>
                      </>
                    )}

                    <SettingRow label="Order">
                      <select
                        value={layer.fillOrder ?? "sequential"}
                        onChange={(e) =>
                          onManualUpdate({ fillOrder: e.target.value as "sequential" | "flood" })
                        }
                        style={selectStyle}
                      >
                        <option value="sequential">Sequential</option>
                        <option value="flood">Flood (Nearest)</option>
                      </select>
                    </SettingRow>

                    {/* Power Curve */}
                    {holdsImage && (
                      <SettingRow label="Curve">
                        <div
                          style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}
                        >
                          <PowerCurveThumbnail points={layer.powerCurve ?? defaultCurve} />
                          <button
                            onClick={() => setCurveEditorOpen(true)}
                            style={{
                              padding: "3px 8px",
                              fontSize: 10,
                              background: "var(--bg-input)",
                              border: "1px solid var(--border)",
                              borderRadius: "var(--radius-sm)",
                              color: "var(--text-secondary)",
                              cursor: "pointer",
                              flexShrink: 0,
                            }}
                          >
                            Edit
                          </button>
                        </div>
                      </SettingRow>
                    )}

                    <SettingRow label="Scan Angle">
                      <NumberField
                        label={`${layer.name} scan angle`}
                        value={layer.scanAngle ?? 0}
                        limit={(n) => n % 360}
                        changed="Stored as"
                        onCommit={(n) => onManualUpdate({ scanAngle: n })}
                        width={60}
                        style={{ textAlign: "left" }}
                      />
                      <span
                        style={{ fontSize: "9px", color: "var(--text-muted)", marginLeft: "4px" }}
                      >
                        °
                      </span>
                    </SettingRow>
                    {layer.passes > 1 && (
                      <SettingRow label="Angle/Pass">
                        <NumberField
                          label={`${layer.name} angle per pass`}
                          value={layer.angleIncrement ?? 0}
                          onCommit={(n) => onManualUpdate({ angleIncrement: n })}
                          width={60}
                          style={{ textAlign: "left" }}
                        />
                        <span
                          style={{ fontSize: "9px", color: "var(--text-muted)", marginLeft: "4px" }}
                        >
                          °
                        </span>
                      </SettingRow>
                    )}
                  </>
                )}
              </>
            )}

            {/* Toggles row */}
            <div
              style={{
                display: "flex",
                gap: "8px",
                alignItems: "center",
                marginTop: "2px",
                flexWrap: "wrap",
              }}
            >
              <ToggleChip
                label="Air Assist"
                active={layer.airAssist}
                unused
                onClick={() => onManualUpdate({ airAssist: !layer.airAssist })}
              />
              <ToggleChip
                label="Inner First"
                active={layer.cutInnerFirst}
                onClick={() => onManualUpdate({ cutInnerFirst: !layer.cutInnerFirst })}
              />
              <ToggleChip
                label="Lock"
                active={layer.locked}
                unused
                onClick={() => onManualUpdate({ locked: !layer.locked })}
              />
              {(layer.mode === "fill" || layer.mode === "fillLine") && (
                <>
                  <ToggleChip
                    label="Bidir"
                    active={layer.bidirectional}
                    onClick={() => onManualUpdate({ bidirectional: !layer.bidirectional })}
                  />
                  <ToggleChip
                    label="Cross"
                    active={layer.crossHatch}
                    onClick={() => onManualUpdate({ crossHatch: !layer.crossHatch })}
                  />
                </>
              )}
            </div>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>
              Air Assist and Lock do nothing yet. Kerf won&apos;t turn the air pump on.
            </div>

            {/* Advanced settings */}
            <AdvancedSettings layer={layer} onUpdate={onManualUpdate} />

            {/* fillLine: line overlay settings */}
            {layer.mode === "fillLine" && (
              <LineOverlaySettings
                name={layer.name}
                overlay={layer.lineOverlay}
                layerColor={layer.color}
                onUpdate={(changes, token) => editOverlay(layer.index, changes, token)}
              />
            )}
          </>

          {shapes.length > 0 && <ObjectList shapes={shapes} />}

          {/* Power Curve Editor Modal */}
          <PowerCurveEditor
            open={curveEditorOpen}
            points={layer.powerCurve ?? defaultCurve}
            onApply={(pts) => {
              onManualUpdate({ powerCurve: pts });
              setCurveEditorOpen(false);
            }}
            onClose={() => setCurveEditorOpen(false)}
          />
        </div>
      )}
    </div>
  );
}

/** The shapes on a layer, closed at first and last in the row, so that a long
 *  list never pushes the settings away. A shape inside a group selects the
 *  whole group, as a click on the canvas does. */
function ObjectList({ shapes }: { shapes: LayerShape[] }) {
  const [open, setOpen] = useState(false);
  const selectedSet = useStore((s) => s.selectedSet);
  const setSelectedIds = useStore((s) => s.setSelectedIds);
  const addToSelection = useStore((s) => s.addToSelection);
  return (
    <div>
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        style={{
          background: "none",
          border: "none",
          color: "var(--text-secondary)",
          fontSize: "var(--text-xs)",
          cursor: "pointer",
          minHeight: "24px",
          padding: "2px 0",
        }}
      >
        <span aria-hidden="true">{open ? "\u25BC" : "\u25B6"}</span> Objects ({shapes.length})
      </button>
      {open && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "1px",
            maxHeight: "160px",
            overflowY: "auto",
          }}
        >
          {shapes.map((shape) => {
            const selected = selectedSet.has(shape.ownerId);
            return (
              <button
                key={shape.key}
                onClick={(e) => {
                  if (e.shiftKey) addToSelection(shape.ownerId);
                  else setSelectedIds([shape.ownerId]);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "3px 6px",
                  // Full height each: without it a long list squeezes its rows.
                  flexShrink: 0,
                  fontSize: "10px",
                  background: selected ? "rgba(74,144,226,0.15)" : "transparent",
                  border: "none",
                  color: selected ? "var(--text-primary)" : "var(--text-secondary)",
                  cursor: "pointer",
                  borderRadius: "var(--radius-sm)",
                  textAlign: "left",
                  width: "100%",
                }}
              >
                <span
                  style={{
                    flex: 1,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {shape.name}
                </span>
                <span
                  style={{
                    fontSize: "8px",
                    color: "var(--text-muted)",
                    textTransform: "uppercase",
                  }}
                >
                  {shape.type}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Line overlay settings for fillLine mode. Shows power/speed/passes for the
 *  perimeter cut pass. Interval and Min Pwr are left out: an outline uses neither. */
function LineOverlaySettings({
  name,
  overlay,
  layerColor,
  onUpdate,
}: {
  name: string;
  overlay: LineOverlay | undefined;
  layerColor: string;
  onUpdate: (changes: Partial<LineOverlay>, token?: object) => void;
}) {
  const ov = overlay ?? LINE_OVERLAY_DEFAULTS;
  const slide = useSliderToken();
  return (
    <div
      style={{
        borderLeft: `2px solid ${layerColor}`,
        marginLeft: "4px",
        paddingLeft: "8px",
        paddingTop: "5px",
        paddingBottom: "5px",
        display: "flex",
        flexDirection: "column",
        gap: "5px",
        background: "rgba(255,255,255,0.03)",
        borderRadius: "0 var(--radius-sm) var(--radius-sm) 0",
      }}
    >
      <div
        style={{
          fontSize: "9px",
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.3px",
          fontWeight: 600,
        }}
      >
        Line Pass
      </div>

      {/* Power */}
      <SettingRow label="Power">
        <div style={{ display: "flex", alignItems: "center", gap: "4px", width: "100%" }}>
          <input
            type="range"
            min="0"
            max="100"
            value={ov.power}
            {...slide.ends}
            onChange={(e) =>
              onUpdate(withPowerClamp(Number(e.target.value), ov.powerMin), slide.token())
            }
            style={{ flex: 1, minWidth: 0, accentColor: "var(--accent)" }}
          />
          <NumberField
            label={`${name} line pass power`}
            min={0}
            max={100}
            value={ov.power}
            limit={percent}
            onCommit={(n) => onUpdate(withPowerClamp(n, ov.powerMin))}
            width={42}
            side="left"
          />
          <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>%</span>
        </div>
      </SettingRow>

      {/* Speed */}
      <SettingRow label="Speed">
        <SpeedInput
          label={`${name} line pass speed`}
          value={ov.speed}
          onChange={(v, token) => onUpdate({ speed: v }, token)}
        />
      </SettingRow>

      {/* Passes */}
      <SettingRow label="Passes">
        <NumberField
          label={`${name} line pass passes`}
          min={1}
          value={ov.passes}
          whole="Passes"
          refuse={(n) => n < 1}
          limit={(n) => Math.max(1, n)}
          onCommit={(n) => onUpdate({ passes: n })}
          width={50}
        />
      </SettingRow>
    </div>
  );
}

const KERF_SIDES: ReadonlyArray<[KerfSide, string]> = [
  ["outside", "Outside"],
  ["inside", "Inside"],
  ["off", "Off"],
];

/** The last width each layer had while Kerf has been running. A layer stores 0
 *  for Off, so this is how a side brings its width back. */
const lastKerfWidth = new Map<string, number>();

/** Which side the kerf goes, and the full width as measured. The layer keeps
 *  one number, mm per edge, which says both. A side picked before there is a
 *  width is kept on screen only and changes no cut. */
function KerfSettings({
  layer,
  memory,
  onUpdate,
}: {
  layer: Layer;
  /** The layer's name in `lastKerfWidth`. */
  memory: string;
  onUpdate: (partial: Partial<Layer>, token?: object) => void;
}) {
  const stored = layer.kerfOffset ?? 0;
  // Shown only while the stored number is 0. The ref is for handlers: a press
  // with no pointer can store the box's number and reach a side button before
  // the panel is drawn again.
  const [picked, setPicked] = useState<KerfSide>("off");
  const latest = useRef(picked);
  const side = stored === 0 ? picked : kerfSide(stored);
  // Tied to the number it was said about, like the box's own line.
  const [note, setNote] = useState<{ text: string; at: number } | null>(null);
  const trip = useRef<{ token: object; ends: [number, number] } | null>(null);
  const offButton = useRef<HTMLButtonElement>(null);
  const inBox = useRef(false);

  useEffect(() => {
    if (stored !== 0) lastKerfWidth.set(memory, kerfWidth(stored));
  }, [stored, memory]);

  // Off, by undo as well, turns the box off. A person who was in it goes to the
  // Off button, not to nowhere.
  useLayoutEffect(() => {
    if (side !== "off" || !inBox.current) return;
    inBox.current = false;
    offButton.current?.focus();
  }, [side]);

  const now = () => {
    const offset = useStore.getState().layers.find((l) => l.index === layer.index)?.kerfOffset ?? 0;
    return { offset, side: offset === 0 ? latest.current : kerfSide(offset) };
  };

  const put = (next: KerfSide, from: number, to: number, said?: string, token?: object) => {
    // Once a number is stored it speaks for itself, so an undo back to 0 shows Off.
    latest.current = to === 0 ? next : "off";
    setPicked(latest.current);
    setNote(said ? { text: said, at: to } : null);
    if (to !== from) onUpdate({ kerfOffset: to }, token);
  };

  const pickSide = (next: KerfSide) => {
    const was = now();
    if (next === was.side) return;
    if (was.offset !== 0) lastKerfWidth.set(memory, kerfWidth(was.offset));
    // The box goes away with whatever was in it, so START must not wait on it.
    if (next === "off") releaseStartHold();
    const width = lastKerfWidth.get(memory) ?? 0;
    const to = kerfOffsetFrom(next, width);
    // There and back is one undo step, and any other side is a new one.
    if (!trip.current?.ends.includes(was.offset) || !trip.current.ends.includes(to)) {
      trip.current = { token: {}, ends: [was.offset, to] };
    }
    const back =
      was.offset === 0 && to !== 0
        ? `The width is back at ${width} mm, the last one this layer had.`
        : undefined;
    put(next, was.offset, to, back, trip.current.token);
  };

  const enterWidth = (width: number) => {
    const was = now();
    put(was.side, was.offset, kerfOffsetFrom(was.side, width));
  };

  const edge = Math.abs(stored);
  const effect =
    side === "off"
      ? "Shapes are cut on the line. Choose Outside or Inside to use a kerf."
      : stored === 0
        ? "Type the kerf width. Until then, shapes are cut on the line."
        : side === "outside"
          ? `Each edge moves out ${edge} mm. Holes in these shapes grow too.`
          : `Each edge moves in ${edge} mm. For a layer that holds only holes or slots.`;

  return (
    <>
      <SettingRow label="Kerf">
        <div
          role="group"
          aria-label={`${layer.name} kerf side`}
          style={{ display: "flex", gap: "4px" }}
        >
          {KERF_SIDES.map(([value, word]) => {
            const chosen = value === side;
            return (
              <button
                key={value}
                ref={value === "off" ? offButton : undefined}
                aria-pressed={chosen}
                onClick={() => pickSide(value)}
                style={{
                  minHeight: "24px",
                  padding: "2px 8px",
                  fontSize: "var(--text-xs)",
                  fontWeight: chosen ? 600 : 400,
                  cursor: "pointer",
                  borderRadius: "var(--radius-sm)",
                  border: `1px solid ${chosen ? "var(--accent)" : "var(--border-control)"}`,
                  background: chosen ? "var(--accent-bg)" : "transparent",
                  color: chosen ? "var(--accent-text)" : "var(--text-secondary)",
                }}
              >
                {word}
              </button>
            );
          })}
        </div>
      </SettingRow>
      <SettingRow label="Kerf width (measured)">
        <div
          onChange={() => setNote(null)}
          onFocus={() => {
            inBox.current = true;
          }}
          onBlur={() => {
            inBox.current = false;
          }}
          style={{ display: "flex", alignItems: "center", gap: "4px" }}
        >
          {side === "off" ? (
            <input
              type="text"
              disabled
              value=""
              aria-label={`${layer.name} kerf width (measured)`}
              style={{ ...inputStyle, width: "50px", minHeight: "24px", background: "transparent" }}
            />
          ) : (
            <NumberField
              label={`${layer.name} kerf width (measured)`}
              min={0}
              max={4}
              step={0.01}
              value={kerfWidth(stored)}
              refuse={(n) => {
                if (n < 0) setNote({ text: "Pick Inside instead of a minus number.", at: stored });
                return n < 0;
              }}
              limit={(n) => Math.min(4, n)}
              onCommit={enterWidth}
              width={50}
              side="left"
            />
          )}
          <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>mm</span>
        </div>
      </SettingRow>
      <div
        aria-live="polite"
        style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}
      >
        {note?.at === stored && <div>{note.text}</div>}
        <div>{effect}</div>
      </div>
    </>
  );
}

function AdvancedSettings({
  layer,
  onUpdate,
}: {
  layer: Layer;
  onUpdate: (partial: Partial<Layer>) => void;
}) {
  const [showAdv, setShowAdv] = useState(false);
  // The engine's own rule (gcode_gen.rs): with both perforation lengths set, it
  // perforates and leaves the tabs out.
  const perforated = layer.perforationCut > 0 && layer.perforationSkip > 0;
  const tabsStyle = { opacity: perforated ? 0.4 : 1 };
  const tabsNote = perforated ? "Perforation is on, so tabs are ignored." : undefined;
  return (
    <div>
      <button
        onClick={() => setShowAdv(!showAdv)}
        style={{
          background: "none",
          border: "none",
          color: "var(--text-muted)",
          fontSize: "9px",
          cursor: "pointer",
          padding: "2px 0",
          textTransform: "uppercase",
        }}
      >
        {showAdv ? "\u25BC" : "\u25B6"} Advanced
      </button>
      {showAdv && (
        <div style={{ display: "flex", flexDirection: "column", gap: "4px", marginTop: "4px" }}>
          {layer.mode === "line" && (
            <>
              <SettingRow label="Overcut">
                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  <NumberField
                    label={`${layer.name} overcut`}
                    min={0}
                    step={0.1}
                    value={layer.overcut}
                    limit={atLeastZero}
                    onCommit={(n) => onUpdate({ overcut: n })}
                    width={50}
                  />
                  <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>mm</span>
                </div>
              </SettingRow>
              <SettingRow label="Lead-In">
                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  <NumberField
                    label={`${layer.name} lead-in`}
                    min={0}
                    step={0.5}
                    value={layer.leadIn}
                    limit={atLeastZero}
                    onCommit={(n) => onUpdate({ leadIn: n })}
                    width={50}
                  />
                  <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>mm</span>
                </div>
              </SettingRow>
              <SettingRow label="Lead-Out">
                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  <NumberField
                    label={`${layer.name} lead-out`}
                    min={0}
                    step={0.5}
                    value={layer.leadOut}
                    limit={atLeastZero}
                    onCommit={(n) => onUpdate({ leadOut: n })}
                    width={50}
                  />
                  <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>mm</span>
                </div>
              </SettingRow>
              <SettingRow label="Tabs">
                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  <NumberField
                    label={`${layer.name} tab gap`}
                    min={0}
                    step={5}
                    value={layer.tabSpacing}
                    limit={atLeastZero}
                    onCommit={(n) => onUpdate({ tabSpacing: n })}
                    width={40}
                    style={tabsStyle}
                    title={tabsNote}
                    lineAt={pastRow(76)}
                  />
                  <span style={{ fontSize: "9px", color: "var(--text-muted)" }}>gap</span>
                  <NumberField
                    label={`${layer.name} tab width`}
                    min={0.5}
                    step={0.5}
                    value={layer.tabWidth}
                    limit={(n) => Math.max(0.5, n)}
                    onCommit={(n) => onUpdate({ tabWidth: n })}
                    width={35}
                    style={tabsStyle}
                    title={tabsNote}
                    lineAt={pastRow(16)}
                  />
                  <span style={{ fontSize: "9px", color: "var(--text-muted)" }}>w</span>
                </div>
              </SettingRow>
              <SettingRow label="Perf">
                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  <NumberField
                    label={`${layer.name} perforation cut length`}
                    min={0}
                    step={0.5}
                    value={layer.perforationCut}
                    limit={atLeastZero}
                    onCommit={(n) => onUpdate({ perforationCut: n })}
                    width={40}
                    title="Cut length"
                    lineAt={pastRow(84)}
                  />
                  <span style={{ fontSize: "9px", color: "var(--text-muted)" }}>cut</span>
                  <NumberField
                    label={`${layer.name} perforation skip length`}
                    min={0}
                    step={0.5}
                    value={layer.perforationSkip}
                    limit={atLeastZero}
                    onCommit={(n) => onUpdate({ perforationSkip: n })}
                    width={35}
                    lineAt={pastRow(28)}
                    title="Skip length"
                  />
                  <span style={{ fontSize: "9px", color: "var(--text-muted)" }}>skip</span>
                </div>
              </SettingRow>
            </>
          )}
          {(layer.mode === "fill" || layer.mode === "fillLine") && (
            <>
              {/* B2: cap raised to 30mm; M4 is the primary fix, overscan is M3 fallback */}
              <SettingRow label="Overscan">
                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  <NumberField
                    label={`${layer.name} overscan`}
                    min={0}
                    max={30}
                    step={0.5}
                    value={layer.overscan}
                    limit={(n) => Math.max(0, Math.min(30, n))}
                    onCommit={(n) => onUpdate({ overscan: n })}
                    width={50}
                  />
                  <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>mm</span>
                </div>
              </SettingRow>
              {/* B3: Scan Offset (zipper fix) — enter half the measured reverse-row gap */}
              <SettingRow label="Scan Offset">
                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  <NumberField
                    label={`${layer.name} scan offset`}
                    step={0.01}
                    value={layer.scanningOffset}
                    onCommit={(n) => onUpdate({ scanningOffset: n })}
                    width={50}
                    title="Bidirectional zipper fix: enter half the measured gap between forward and reverse rows"
                  />
                  <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>mm</span>
                </div>
              </SettingRow>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function PresetQuickApply({
  layer,
  onUpdate,
}: {
  layer: Layer;
  onUpdate: (partial: Partial<Layer>) => void;
}) {
  const materials = useStore((s) => s.materials);
  if (materials.length === 0) return null;

  // Group presets by material+thickness
  const grouped = materials.reduce<Record<string, MaterialPreset[]>>((acc, m) => {
    const key = `${m.material} ${m.thickness}`;
    if (!acc[key]) acc[key] = [];
    acc[key].push(m);
    return acc;
  }, {});

  return (
    <SettingRow label="Preset">
      <select
        aria-label={`${layer.name} preset`}
        value={activePresetOf(layer, materials)?.id ?? ""}
        onChange={(e) => {
          const preset = materials.find((m) => m.id === e.target.value);
          onUpdate(preset ? presetPatch(preset) : { activePreset: undefined });
        }}
        style={selectStyle}
      >
        <option value="">Custom</option>
        {Object.entries(grouped).map(([group, presets]) => (
          <optgroup key={group} label={group}>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {presetLabel(p, materials)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </SettingRow>
  );
}

function SettingRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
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
        {label}
      </span>
      {/* minWidth: a slider's own width would push the units off the panel. */}
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}

function ToggleChip({
  label,
  active,
  unused = false,
  onClick,
}: {
  label: string;
  active: boolean;
  /** Stored, but Kerf acts on it nowhere yet, so it never shows the blue that means "on". */
  unused?: boolean;
  onClick: () => void;
}) {
  const lit = active && !unused;
  return (
    <button
      aria-pressed={active}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      style={{
        padding: "2px 6px",
        borderRadius: "3px",
        fontSize: "9px",
        fontWeight: 600,
        textTransform: "uppercase",
        cursor: "pointer",
        border: `1px solid ${lit ? "var(--accent)" : active ? "var(--border-control)" : "var(--border)"}`,
        background: lit ? "var(--accent-bg)" : "transparent",
        color: lit ? "var(--accent-text)" : active ? "var(--text-secondary)" : "var(--text-muted)",
      }}
    >
      {label}
    </button>
  );
}

function IconButton({
  onClick,
  label,
  title,
  active,
  children,
}: {
  onClick: () => void;
  /** Stays the same in both states; aria-pressed says which one it is in. */
  label: string;
  title: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={title}
      aria-label={label}
      aria-pressed={active}
      style={{
        background: "none",
        border: "none",
        color: active ? "var(--text-secondary)" : "var(--text-muted)",
        cursor: "pointer",
        lineHeight: 1,
        ...targetStyle,
      }}
    >
      {children}
    </button>
  );
}
