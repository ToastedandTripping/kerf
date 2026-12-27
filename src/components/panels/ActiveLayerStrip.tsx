/**
 * ActiveLayerStrip — pinned-top ~40px strip showing the active layer's
 * color, name, Power slider+value, and Speed bare number field.
 *
 * Error-185 audit:
 *   - layers: stable array ref (Zustand returns the same reference until
 *     the layers array changes, not a new array literal each render)
 *   - activeLayerIndex: scalar
 *   - edits go through editLayer, so each one can be undone
 *   Derivation of `active` happens OUTSIDE the selectors, after all three
 *   reads, mirroring the LayerPanel.tsx:30-33 pattern exactly.
 *   Speed uses a bare number field (no log-scale slider) — the full
 *   SpeedInput is too wide for the compact strip; it remains in LayerPanel.
 */

import { useStore } from "../../app/store";
import { clampSpeed, effectiveMaxSpeed, rasterMaxSpeed } from "../../lib/speedScale";
import { NumberField } from "../ui/NumberField";
import { editLayer, handleHistoryKey, useSliderToken } from "../../app/store/layerEdits";

export function ActiveLayerStrip() {
  // SEPARATE scalar/stable-ref selectors — no object literal returned (Error-185 safe)
  const layers = useStore((s) => s.layers);
  const activeLayerIndex = useStore((s) => s.activeLayerIndex);
  const grblMaxX = useStore((s) => s.grblMaxFeedRateX);
  const grblMaxY = useStore((s) => s.grblMaxFeedRateY);
  const slide = useSliderToken();

  // Derive active layer OUTSIDE the selector
  const active = layers.find((l) => l.index === activeLayerIndex);
  if (!active) return null;
  // Same cap LayerPanel's SpeedInput uses (LayerPanel.tsx:546): raster layers sweep X.
  const max =
    active.mode === "fill" || active.mode === "fillLine"
      ? rasterMaxSpeed(grblMaxX, grblMaxY)
      : effectiveMaxSpeed(grblMaxX, grblMaxY);

  const percent = (n: number) => Math.max(0, Math.min(100, n));

  function setPower(val: number, token?: object) {
    // Clear activePreset when user manually changes cut settings (mirrors LayerPanel.tsx:123-129)
    editLayer(active!.index, { power: val, activePreset: undefined }, token);
  }

  function handleSpeedChange(v: number) {
    editLayer(active!.index, { speed: v, activePreset: undefined });
  }

  return (
    <div
      onKeyDown={handleHistoryKey}
      style={{
        flexShrink: 0,
        borderBottom: "1px solid var(--border)",
        padding: "6px 8px",
        display: "flex",
        flexDirection: "column",
        gap: "4px",
      }}
    >
      {/* Row 1: color swatch + truncated name */}
      <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
        <div
          style={{
            width: "10px",
            height: "10px",
            borderRadius: "2px",
            background: active.color,
            flexShrink: 0,
            boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.15)",
          }}
        />
        <span
          style={{
            flex: 1,
            fontSize: "11px",
            fontWeight: 600,
            color: "var(--text-primary)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            minWidth: 0,
          }}
        >
          {active.name}
        </span>
      </div>

      {/* Row 2: Power label + slider + value */}
      <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
        <span
          style={{ fontSize: "10px", color: "var(--text-muted)", flexShrink: 0, width: "38px" }}
        >
          Power
        </span>
        <input
          type="range"
          min="0"
          max="100"
          step="1"
          value={active.power}
          {...slide.ends}
          onChange={(e) => setPower(percent(Number(e.target.value)), slide.token())}
          style={{ flex: 1, accentColor: "var(--accent)" }}
        />
        {/* Keyed by layer, so a half-typed number cannot land on another one */}
        <NumberField
          key={active.index}
          label="Active layer power"
          min={0}
          max={100}
          value={active.power}
          limit={percent}
          onCommit={setPower}
          width={40}
          side="left"
        />
        <span style={{ fontSize: "10px", color: "var(--text-muted)", flexShrink: 0 }}>%</span>
      </div>

      {/* Row 3: Speed label + bare number field + unit (full SpeedInput too wide for strip) */}
      <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
        <span
          style={{ fontSize: "10px", color: "var(--text-muted)", flexShrink: 0, width: "38px" }}
        >
          Speed
        </span>
        <NumberField
          key={active.index}
          label="Active layer speed"
          min={1}
          max={max}
          value={active.speed}
          whole="Speed"
          refuse={(n) => n < 1}
          limit={(n) => clampSpeed(n, max)}
          onCommit={handleSpeedChange}
          // The box takes the row, so its line sits in the box's own empty left.
          lineAt={{ left: 2, maxWidth: "calc(100% - 56px)" }}
        />
        <span style={{ fontSize: "10px", color: "var(--text-muted)", flexShrink: 0 }}>mm/min</span>
      </div>
    </div>
  );
}
