/**
 * Material presets as the layer menu uses them.
 *
 * A preset is told from another by its id. Names are not unique: two veneers
 * can each have a preset called "Cut".
 */
import { clampPowerMin } from "../app/types";
import type { CutMode, Layer, MaterialPreset } from "../app/types";

/** What applying a preset writes to a layer. */
export function presetPatch(preset: MaterialPreset): Partial<Layer> {
  return {
    mode: preset.mode,
    power: preset.power,
    powerMin: preset.powerMin,
    speed: preset.speed,
    passes: preset.passes,
    airAssist: preset.airAssist,
    interval: preset.interval,
    activePreset: preset.name,
    activePresetId: preset.id,
  };
}

type PresetSettings = "mode" | "power" | "powerMin" | "speed" | "passes" | "airAssist" | "interval";

/** Whether a layer holds all seven settings a preset writes, with Min Pwr as
 *  the store would have written it. */
function holds(layer: Pick<Layer, PresetSettings>, preset: MaterialPreset): boolean {
  return (
    layer.mode === preset.mode &&
    layer.power === preset.power &&
    layer.powerMin === clampPowerMin(preset.power, preset.powerMin) &&
    layer.speed === preset.speed &&
    layer.passes === preset.passes &&
    layer.airAssist === preset.airAssist &&
    layer.interval === preset.interval
  );
}

/** The preset the menu shows for a layer, or undefined for "Custom".
 *
 *  A preset is named only while the layer holds its settings. The name says one
 *  was applied: v0.8.32 clears it on a hand edit but keeps keys it does not
 *  know, so a stored id alone proves nothing. The id says which one, while the
 *  preset it points at still has that name. Without such an id, a name counts
 *  only when exactly one preset has it. */
export function activePresetOf(
  layer: Pick<Layer, PresetSettings | "activePreset" | "activePresetId">,
  materials: readonly MaterialPreset[]
): MaterialPreset | undefined {
  if (!layer.activePreset) return undefined;
  const named = materials.filter((m) => m.name === layer.activePreset);
  const picked = named.find((m) => m.id === layer.activePresetId);
  const preset = picked ?? (named.length === 1 ? named[0] : undefined);
  return preset && holds(layer, preset) ? preset : undefined;
}

const MODE_WORDS: Record<CutMode, string> = {
  line: "line",
  fill: "fill",
  offsetFill: "offset fill",
  fillLine: "fill and line",
};

/** What tells presets of one name apart, tried in this order. */
const TELLS: ReadonlyArray<(p: MaterialPreset) => string> = [
  (p) => `${p.material} ${p.thickness}`.trim(),
  (p) =>
    `${p.power}% power at ${p.speed} mm/min, ${p.passes} ${p.passes === 1 ? "pass" : "passes"}`,
  (p) =>
    `${MODE_WORDS[p.mode]}, min ${p.powerMin}%, interval ${p.interval} mm, ` +
    `air assist ${p.airAssist ? "on" : "off"}`,
];

/** The menu's words for a preset: its name and, where another has the same
 *  name, as much of the rest as it takes to tell them apart. */
export function presetLabel(preset: MaterialPreset, materials: readonly MaterialPreset[]): string {
  const twins = materials.filter((m) => m.name === preset.name);
  let alike = twins.filter((m) => m !== preset);
  if (alike.length === 0) return preset.name;
  const words: string[] = [];
  for (const tell of TELLS) {
    const mine = tell(preset);
    if (mine) words.push(mine);
    alike = alike.filter((m) => tell(m) === mine);
    if (alike.length === 0 && words.length > 0) return `${preset.name} (${words.join(", ")})`;
  }
  // Alike in every setting, so either one writes the same numbers.
  words.push(`copy ${twins.indexOf(preset) + 1}`);
  return `${preset.name} (${words.join(", ")})`;
}
