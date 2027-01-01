/**
 * SpeedInput — shared log-scale slider + number field for speed (mm/min).
 *
 * Reads grblMaxFeedRateX and grblMaxFeedRateY as TWO SEPARATE scalar selectors
 * (never a single object selector — React Error 185 guard) and computes the
 * effective cap internally. Parents pass no cap: only a label, value and onChange.
 *
 * The box is the shared ui/NumberField, which stores a typed speed once. A
 * speed under 1 is refused there rather than raised to 1, where the head all
 * but stands still with the beam on. The slider writes as it moves, and hands a
 * token with each write so that one drag is one undo step.
 */

import { useStore } from "../../app/store";
import {
  sliderPosToSpeed,
  speedToSliderPos,
  clampSpeed,
  effectiveMaxSpeed,
  rasterMaxSpeed,
} from "../../lib/speedScale";
import { NumberField } from "../ui/NumberField";
import { useSliderToken } from "../../app/store/layerEdits";

interface SpeedInputProps {
  label: string;
  value: number;
  onChange: (v: number, token?: object) => void;
  raster?: boolean;
}

export function SpeedInput({ label, value, onChange, raster = false }: SpeedInputProps) {
  // TWO SEPARATE scalar selectors — never a single object selector (Error 185).
  const mx = useStore((s) => s.grblMaxFeedRateX);
  const my = useStore((s) => s.grblMaxFeedRateY);
  const effectiveMax = raster ? rasterMaxSpeed(mx, my) : effectiveMaxSpeed(mx, my);

  const sliderPos = speedToSliderPos(value, effectiveMax);
  const slide = useSliderToken();

  function handleSlider(e: React.ChangeEvent<HTMLInputElement>) {
    const pos = Number(e.target.value);
    onChange(sliderPosToSpeed(pos, effectiveMax), slide.token());
  }

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "4px", width: "100%" }}>
      <input
        type="range"
        min="0"
        max="1000"
        step="1"
        value={sliderPos}
        {...slide.ends}
        onChange={handleSlider}
        // Without minWidth the slider keeps its own width and pushes the unit off the edge.
        style={{ flex: 1, minWidth: 0, accentColor: "var(--accent)" }}
      />
      <NumberField
        label={label}
        min={1}
        max={effectiveMax}
        value={value}
        whole="Speed"
        refuse={(n) => n < 1}
        limit={(n) => clampSpeed(n, effectiveMax)}
        onCommit={onChange}
        width={50}
        side="left"
      />
      <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>mm/min</span>
    </div>
  );
}
