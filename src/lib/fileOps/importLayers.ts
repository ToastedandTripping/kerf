/**
 * Which layer an imported row starts on. Every format asks here, and nothing
 * else answers it.
 *
 * Rulings: a guess starts on Score (.claude/DECISIONS.md, 2026-10-02), and a
 * group or layer named exactly "cut" may start on the Cut layer, outlines only,
 * only while Cut is a line layer, with the choice shown first (2026-12-26).
 */
import { useStore } from "../../app/store";
import {
  LINE_OVERLAY_DEFAULTS,
  type CutMode,
  type DesignObject,
  type Layer,
} from "../../app/types";
import { centred, type Frame, type Size } from "./placement";

/** `paint` is a stated fill that is not white. */
export type FillState = "unstated" | "none" | "white" | "paint";

/** What the rules may look at. A format that cannot state a fill says "unstated". */
export interface RowFacts {
  name: string | null;
  stroked: boolean;
  fill: FillState;
  closed: boolean;
  /** An unfilled or filled rectangle covering the whole page. */
  background: boolean;
  /** Each shape fills by itself, so a ring's hole would fill as well. */
  fillsAlone?: boolean;
  /** Its layer is switched off or frozen in the file. */
  off?: boolean;
}

/** A layer's `index`, "skip" for Don't import, or null while it waits for a choice. */
export type RowChoice = number | "skip" | null;

export interface RowStart {
  choice: RowChoice;
  reason: string | null;
}

/** Power (%) x passes / speed (mm/min). A comparison figure, not an energy. */
export function burnMeasure(layer: Pick<Layer, "power" | "passes" | "speed">): number {
  return layer.speed > 0 ? (layer.power * layer.passes) / layer.speed : Infinity;
}

/** Three times the default Score layer (30% at 3000 mm/min, one pass). */
export const LIGHT_SCORE_MAX_BURN = 0.03;

/** Lighter than every layer in `cutLayers`, and no more than the limit. */
export function isLightScore(
  layer: Pick<Layer, "power" | "passes" | "speed">,
  cutLayers: ReadonlyArray<Pick<Layer, "power" | "passes" | "speed">>
): boolean {
  const burn = burnMeasure(layer);
  return burn <= LIGHT_SCORE_MAX_BURN && cutLayers.every((cut) => burn < burnMeasure(cut));
}

const nameKey = (name: string | null): string => (name ?? "").trim().toLowerCase();

/** False for a layer that burns nothing. */
export const isOn = (layer: Layer): boolean => layer.visible && layer.output !== false;

const named = (layers: readonly Layer[], name: string): Layer[] =>
  layers.filter((l) => nameKey(l.name) === name);

/** The layer named Score: on, a line layer, and light. Otherwise null. */
export function pickLineLayer(layers: readonly Layer[]): Layer | null {
  const cuts = named(layers, "cut");
  return (
    named(layers, "score").find((l) => isOn(l) && l.mode === "line" && isLightScore(l, cuts)) ??
    null
  );
}

/** The layer named Engrave: on and filling. Fill+Line does not count. */
export function pickFillLayer(layers: readonly Layer[]): Layer | null {
  return (
    named(layers, "engrave").find(
      (l) => isOn(l) && (l.mode === "fill" || l.mode === "offsetFill")
    ) ?? null
  );
}

/** The layer named Cut when it is on and a line layer, else the line layer. */
export function pickCutLayer(layers: readonly Layer[]): { layer: Layer | null; isCut: boolean } {
  const cut = named(layers, "cut").find((l) => isOn(l) && l.mode === "line");
  return cut ? { layer: cut, isCut: true } : { layer: pickLineLayer(layers), isCut: false };
}

/**
 * The layer the Material Test cuts like: named Cut, in line mode, with power,
 * speed and passes above 0. Of several, one that is on goes first, then a line
 * layer; with none on, its numbers still count. When there is none to use,
 * `why` is the start of a sentence.
 */
export function cutLayerForTest(
  layers: readonly Layer[]
): { layer: Layer; why: null } | { layer: null; why: string } {
  const all = named(layers, "cut");
  const on = all.filter(isOn);
  const from = on.length > 0 ? on : all;
  const cut = from.find((l) => l.mode === "line") ?? from[0];
  if (!cut) return { layer: null, why: "No line layer is named Cut" };
  if (cut.mode !== "line") {
    return { layer: null, why: `Your Cut layer is set to ${MODE_WORDS[cut.mode]}` };
  }
  // The engine writes a speed of a half or less as F0.
  const bad = (["power", "speed", "passes"] as const).filter(
    (key) => !(Number.isFinite(cut[key]) && cut[key] > (key === "speed" ? 0.5 : 0))
  );
  if (bad.length === 0) return { layer: cut, why: null };
  const are = bad.length > 1 || bad[0] === "passes" ? "are" : "is";
  const what = bad.every((key) => cut[key] === 0) ? "0" : "not usable";
  return { layer: null, why: `Your Cut layer's ${bad.join(" and ")} ${are} ${what}` };
}

/** What stops Kerf from guessing Score, or null when nothing does. */
function lineCause(layers: readonly Layer[]): string | null {
  if (pickLineLayer(layers)) return null;
  const found = named(layers, "score");
  if (found.length === 0) return "there is no layer called Score";
  const on = found.filter(isOn);
  if (on.length === 0) return `${found[0].name} is switched off`;
  const lines = on.filter((l) => l.mode === "line");
  if (lines.length === 0) return `${on[0].name} isn't set to Line`;
  // Light enough by itself, so a Cut layer set just as light is what stops it.
  const light = lines.find((l) => burnMeasure(l) <= LIGHT_SCORE_MAX_BURN);
  return light
    ? `${light.name} isn't lighter than Cut`
    : `${lines[0].name} is set too strong for a guess`;
}

/** What stops Kerf from guessing Engrave, or null when nothing does. */
function fillCause(layers: readonly Layer[]): string | null {
  if (pickFillLayer(layers)) return null;
  const found = named(layers, "engrave");
  if (found.length === 0) return "there is no layer called Engrave";
  const on = found.filter(isOn);
  return on.length === 0 ? `${found[0].name} is switched off` : `${on[0].name} isn't set to Fill`;
}

const sentenceStart = (text: string): string => text && text[0].toUpperCase() + text.slice(1);

/** Why lines have to wait, as the start of a sentence. Null when Score is there. */
export const noLineGuessWhy = (layers: readonly Layer[]): string | null =>
  sentenceStart(lineCause(layers) ?? "") || null;

/**
 * Why a row has to wait: what stops Kerf from offering its usual layers, as
 * the start of a sentence. Null when both guesses are there.
 */
export const noGuessWhy = (layers: readonly Layer[]): string | null =>
  sentenceStart([lineCause(layers), fillCause(layers)].filter(Boolean).join(" and ")) || null;

const REASON = {
  off: "This layer is switched off in the file.",
  background: "This covers the whole page, so it looks like a background.",
  white: "White fill, which usually means bare material.",
  cut: "Named cut.",
  cutUnavailable: "Named cut, but the Cut layer is off or isn't set to Line.",
  cutMissing: "Named cut, but there is no layer called Cut.",
  cutFilled: "Named cut, but filled. Choose Cut if these go through.",
  cutNear: (start: string) => `Not named exactly cut, so ${start}. Choose Cut if these go through.`,
  engrave: "Named engrave, and filled.",
  engraveOutlines: "Named engrave, but these are outlines. Choose Engrave to fill them in.",
  engraveAlone: "Named engrave. DXF outlines fill separately, so holes would burn solid.",
  filled: "Filled shapes.",
  noColour: "No colour in the file.",
  invisible: "These shapes are invisible in the file.",
} as const;

/** The starting table. The first matching line wins. */
export function startRow(row: RowFacts, layers: readonly Layer[]): RowStart {
  const at = (layer: Layer | null, reason: string | null): RowStart => ({
    choice: layer ? layer.index : null,
    reason,
  });
  const line = (reason: string | null): RowStart => at(pickLineLayer(layers), reason);
  const filled = row.fill === "white" || row.fill === "paint";
  const name = nameKey(row.name);

  // What the file hides is never cut or burned by itself.
  if (row.off) return { choice: "skip", reason: REASON.off };
  if (!row.stroked && row.background) return { choice: "skip", reason: REASON.background };
  if (!row.stroked && row.fill === "white") return { choice: "skip", reason: REASON.white };
  if (name === "cut" && row.stroked && !filled) {
    const cut = pickCutLayer(layers);
    const unusable = named(layers, "cut").length ? REASON.cutUnavailable : REASON.cutMissing;
    return at(cut.layer, cut.isCut ? REASON.cut : unusable);
  }
  if (name === "engrave" && row.closed && row.fill === "paint") {
    return at(pickFillLayer(layers), REASON.engrave);
  }
  // A cut or engrave name never reaches the unnamed rules below, so a filled
  // shape named cut cannot fall through to a fill layer.
  if (name === "cut" && filled) return line(REASON.cutFilled);
  if (name === "engrave") {
    return line(row.fillsAlone ? REASON.engraveAlone : REASON.engraveOutlines);
  }
  const unpainted = row.fill === "none" ? REASON.invisible : REASON.noColour;
  // A name that only contains "cut" is a guess, and the row says so: the
  // word is on screen, and the reader would take it for a cut.
  if (row.stroked && name.includes("cut")) {
    const score = pickLineLayer(layers);
    return at(
      score,
      REASON.cutNear(score ? `it starts on ${score.name}` : "it waits for your choice")
    );
  }
  if (row.stroked) return line(null);
  if (filled) return at(pickFillLayer(layers), REASON.filled);
  return line(unpainted);
}

const MODE_WORDS: Record<CutMode, string> = {
  line: "line",
  fill: "fill",
  offsetFill: "offset fill",
  fillLine: "fill+line",
};

const passWords = (passes: number): string => (passes === 1 ? "" : `, ${passes} passes`);

/** The layer with the numbers that decide what it does to the material. */
export function describeLayer(layer: Layer): string {
  let numbers = `${layer.power}%, ${layer.speed} mm/min${passWords(layer.passes)}`;
  if (layer.mode === "fillLine") {
    // The outline has its own settings, by default far heavier than the fill's.
    const over = layer.lineOverlay ?? LINE_OVERLAY_DEFAULTS;
    numbers += `, then line ${over.power}%, ${over.speed} mm/min${passWords(over.passes)}`;
  }
  return `${layer.name} (${MODE_WORDS[layer.mode]}, ${numbers})`;
}

/**
 * Layers run in list order. Says so when a chosen row on Cut would run before
 * another chosen row, which can free a part before it is finished.
 */
export function orderWarning(
  choices: readonly RowChoice[],
  layers: readonly Layer[]
): string | null {
  const chosen = layers
    .map((layer, position) => ({ layer, position }))
    .filter(({ layer }) => isOn(layer) && choices.includes(layer.index));
  const cut = chosen.find(({ layer }) => nameKey(layer.name) === "cut");
  if (!cut) return null;
  const after = chosen.filter((c) => c.position > cut.position && nameKey(c.layer.name) !== "cut");
  const last = after[after.length - 1];
  if (!last) return null;
  const other = last.layer.name;
  return `Cut runs before ${other} in this project, so parts could come loose first. Drag Cut below ${other} in the Layers panel.`;
}

const lineCount = (count: number): string => `${count} ${count === 1 ? "line" : "lines"}`;

/** What the totals line needs to know about a row. */
export interface TotalsRow {
  count: number;
  choice: RowChoice;
  closed: boolean;
  /** How many of an open row's shapes enclose no area. */
  flat: number;
}

/**
 * The whole import in sentences, layers in the order they run: "1 filled solid
 * on Engrave, 3 lines on Score, 3 lines on Cut." The words follow what the
 * engine does with each kind of shape on each kind of layer. A filling layer
 * fills an open shape closed across its ends, burns nothing for one with no
 * area, and Fill+Line outlines only closed shapes. One pass over the rows.
 */
export function totalsText(rows: readonly TotalsRow[], layers: readonly Layer[]): string | null {
  if (rows.length === 0) return null;
  const onLayer = new Map<number, { closed: number; open: number; flat: number }>();
  let skipped = 0;
  let waiting = 0;
  for (const row of rows) {
    if (row.choice === "skip") skipped += row.count;
    else if (row.choice === null) waiting += row.count;
    else {
      const tally = onLayer.get(row.choice) ?? { closed: 0, open: 0, flat: 0 };
      if (row.closed) tally.closed += row.count;
      else {
        tally.flat += row.flat;
        tally.open += row.count - row.flat;
      }
      onLayer.set(row.choice, tally);
    }
  }

  const parts: string[] = [];
  const unburned: string[] = [];
  let onCut = false;
  for (const layer of layers) {
    const tally = onLayer.get(layer.index);
    if (!tally) continue;
    if (nameKey(layer.name) === "cut") onCut = true;
    const on = ` on ${layer.name}`;
    const all = tally.closed + tally.open + tally.flat;
    if (!isOn(layer)) parts.push(`${shapeCount(all)}${on}, which is switched off`);
    else if (layer.mode === "line") parts.push(`${lineCount(all)}${on}`);
    else {
      const outlines = layer.mode === "fillLine";
      if (outlines && tally.closed) parts.push(`${tally.closed} filled solid and outlined${on}`);
      const solid = outlines ? tally.open : tally.closed + tally.open;
      if (solid) parts.push(`${solid} filled solid${outlines ? " but not outlined" : ""}${on}`);
      if (tally.flat) {
        const none = tally.flat === 1 ? "this has" : "these have";
        unburned.push(
          `${lineCount(tally.flat)}${on} will not burn: a filling layer fills areas, and ${none} none.`
        );
      }
    }
  }
  if (skipped) parts.push(`${skipped} not imported`);
  if (waiting) parts.push(`${waiting} waiting for a layer`);
  return [
    parts.length > 0 ? `${parts.join(", ")}.` : null,
    ...unburned,
    onCut ? null : "Nothing is set to Cut.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** One line of the import window: shapes that are alike enough to share a layer. */
export interface ImportRow extends RowFacts {
  key: string;
  /** Colour and kind, in words. */
  label: string;
  swatch: string | null;
  count: number;
  /** How many of an open row's shapes enclose no area, so a fill burns nothing. */
  flat: number;
  /** In millimetres, where the shapes will land. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

/** The kinds with words of their own. A DXF also leaves out entities by name. */
export type LeftOutKind =
  | "tilted"
  | "mesh"
  | "unreadable"
  | "hidden"
  | "clone"
  | "picture"
  | "switch"
  | "embedded"
  | "flowed";

/** One read of one file, whatever its format. */
export interface ImportRead {
  format: "SVG" | "DXF";
  damaged: boolean;
  rows: ImportRow[];
  leftOut: ReadonlyMap<string, number>;
  /** Shapes that are imported whole although the file clips or masks them. */
  clipped: number;
  /** The stated page in millimetres, which is compared with the bed. */
  page: Size | null;
  /** The same page where the shapes arrive, or null when they were not placed by it. */
  frame: Frame | null;
  fonts: string[];
  /** The file states no units, so its numbers are read as millimetres. */
  unitless?: boolean;
  /** SVG markup to draw in the window. */
  preview: string | null;
  /** `null` puts everything on the active layer. A map must answer every row,
   *  or nothing is built. */
  build(choices: ReadonlyMap<string, RowChoice> | null): DesignObject[];
}

export const DAMAGED_TEXT =
  "This file is damaged, so Kerf can't tell whether it is complete. Export it again.";

export const shapeCount = (count: number): string => `${count} ${count === 1 ? "shape" : "shapes"}`;

export const rowTitle = (row: ImportRow): string =>
  [row.name, row.label, shapeCount(row.count)].filter(Boolean).join(" · ");

const LEFT_OUT_WORDS: ReadonlyArray<readonly [LeftOutKind, string, string]> = [
  ["tilted", "tilted shape", "tilted shapes"],
  ["mesh", "mesh", "meshes"],
  ["unreadable", "shape Kerf couldn't read", "shapes Kerf couldn't read"],
  ["hidden", "hidden shape", "hidden shapes"],
  ["clone", "clone", "clones"],
  ["picture", "picture", "pictures"],
  ["switch", "switch block", "switch blocks"],
  ["embedded", "embedded object", "embedded objects"],
  ["flowed", "flowed text box", "flowed text boxes"],
];

export function leftOutText(leftOut: ReadonlyMap<string, number>): string | null {
  const worded = new Set<string>(LEFT_OUT_WORDS.map(([kind]) => kind));
  // Entity names first, as the file spells them.
  const parts = Array.from(leftOut)
    .filter(([kind]) => !worded.has(kind))
    .map(([kind, count]) => `${count} ${kind}`);
  for (const [kind, one, many] of LEFT_OUT_WORDS) {
    const count = leftOut.get(kind);
    if (count) parts.push(`${count} ${count === 1 ? one : many}`);
  }
  return parts.length ? `Left out: ${parts.join(", ")}.` : null;
}

const FLAT_MM = 0.001;

/** A straight line, or points that all lie on one: there is no area to fill. */
export function enclosesNothing(obj: DesignObject): boolean {
  if (obj.type === "group") return (obj.children ?? []).every(enclosesNothing);
  if (obj.type === "line") return true;
  const points = obj.points;
  if (!points) return false;
  if (points.some((p) => p.handleIn || p.handleOut)) return false;
  const first = points[0];
  if (!first) return true;
  let far = first;
  let reach = 0;
  for (const p of points) {
    const distance = Math.hypot(p.x - first.x, p.y - first.y);
    if (distance > reach) {
      reach = distance;
      far = p;
    }
  }
  if (reach === 0) return true;
  const dx = far.x - first.x;
  const dy = far.y - first.y;
  return points.every(
    (p) => Math.abs((p.x - first.x) * dy - (p.y - first.y) * dx) / reach <= FLAT_MM
  );
}

/** Adds one shape to its row, making the row on first sight. */
export function countRow(
  rows: Map<string, ImportRow>,
  row: Omit<ImportRow, "count" | "flat" | "bounds">,
  obj: DesignObject
): void {
  const { x, y, width, height } = obj.transform;
  const flat = !row.closed && enclosesNothing(obj) ? 1 : 0;
  const found = rows.get(row.key);
  if (!found) {
    const bounds = { minX: x, minY: y, maxX: x + width, maxY: y + height };
    rows.set(row.key, { ...row, count: 1, flat, bounds });
    return;
  }
  found.count++;
  found.flat += flat;
  found.bounds = {
    minX: Math.min(found.bounds.minX, x),
    minY: Math.min(found.bounds.minY, y),
    maxX: Math.max(found.bounds.maxX, x + width),
    maxY: Math.max(found.bounds.maxY, y + height),
  };
}

const tenth = (value: number): number => Math.round(value * 10) / 10;

/** How far the rows reach, as "230 × 140 mm". Null when there are none. */
export function sizeText(rows: ReadonlyArray<Pick<ImportRow, "bounds">>): string | null {
  if (rows.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { bounds } of rows) {
    minX = Math.min(minX, bounds.minX);
    minY = Math.min(minY, bounds.minY);
    maxX = Math.max(maxX, bounds.maxX);
    maxY = Math.max(maxY, bounds.maxY);
  }
  return `${tenth(maxX - minX)} × ${tenth(maxY - minY)} mm`;
}

export function clippedText(count: number): string | null {
  if (!count) return null;
  const [sit, come] = count === 1 ? ["sits", "it comes"] : ["sit", "they come"];
  return `${shapeCount(count)} ${sit} under a clip or mask in the file. Kerf ignores the clip, so ${come} in whole.`;
}

/** Puts a read file into the project in one undo step, and says what it left.
 *  `name` is the file's, where it is known. `centreOn` is the bed to centre the
 *  drawing on. Without it the shapes go in untouched, just as `build` made them. */
export function importRead(
  read: ImportRead,
  choices: ReadonlyMap<string, RowChoice> | null,
  name?: string | null,
  centreOn: Size | null = null
) {
  const store = useStore.getState();
  if (read.damaged) {
    store.addConsoleLine(`${read.format} import: ${DAMAGED_TEXT}`, "error");
    return;
  }
  const built = read.build(choices);
  const objects = centreOn ? centred(built, read.frame, centreOn) : built;
  const skipped = read.rows
    .filter((row) => choices?.get(row.key) === "skip")
    .reduce((sum, row) => sum + row.count, 0);
  const notes = [
    skipped ? `${shapeCount(skipped)} set to Don't import.` : null,
    leftOutText(read.leftOut),
    clippedText(read.clipped),
  ]
    .filter(Boolean)
    .map((note) => ` ${note}`)
    .join("");

  if (objects.length === 0) {
    store.addConsoleLine(`${read.format} import: nothing was imported.${notes}`, "error");
    return;
  }
  store.withUndo(`${read.format.toLowerCase()}-import`, () => {
    for (const obj of objects) store.addObject(obj);
    store.setSelectedIds(objects.map((o) => o.id));
  });
  // Only the camera moves, so nothing arrives out of sight.
  store.zoomToFitAll();
  store.addConsoleLine(`${read.format} imported: ${objects.length} objects.${notes}`, "info");
  const count = `${objects.length} object${objects.length !== 1 ? "s" : ""}`;
  store.setStatusMessage(`Imported ${name ?? read.format} -- ${count}`);
}
