/**
 * What colour and line weight the canvas draws a shape in.
 *
 * The layer decides power, speed and passes, so the canvas shows the layer
 * (DECISIONS 2026-10-02). This is display only: nothing here writes to an
 * object, so each shape keeps its file colour in the project, in SVG export
 * and in everything sent to the engine.
 */
import type { DesignObject, Layer } from "../../app/types";
import { composedLeaves, sampleBezierPath } from "../../lib/geometry";

export type CanvasColourSource = "file" | "layer";

/** The one switch. "file" is the rendering before the ruling. */
export const CANVAS_COLOUR_SOURCE: CanvasColourSource = "layer";

/** Every outline is this wide on screen, whatever the zoom. Pixi's one-pixel
 *  line is a device pixel, half this on a 2x screen, and too thin to read. */
export const CANVAS_LINE_PX = 1.5;

/** Outlines are redrawn at the new zoom this long after the zoom last changed. */
export const LINE_SETTLE_MS = 150;

/** What will burn solid is drawn as a tint of this strength, under the outline. */
export const FILL_TINT_ALPHA = 0.3;

/** Up to this many selected shapes each get their own outline. Above it only
 *  the one box round them all is drawn: after an import everything is
 *  selected, and hundreds of white boxes would hide the layer colours. */
export const MAX_SELECTION_BOXES = 20;

/** Canvas-drawn colours. Pixi cannot read CSS variables, so they live here. */
export const CANVAS_COLOURS = {
  /** Off-bed area: the value of --bg-app. */
  offBed: 0x1a1a1a,
  bed: 0x222222,
  bedOutline: 0xffffff,
  bedOutlineAlpha: 0.18,
  selection: 0xffffff,
  selectionAlpha: 0.85,
  selectionHalo: 0x000000,
  selectionHaloAlpha: 0.5,
  /** Drawn when a stored colour cannot be read as hex. */
  unreadable: 0xe8e8e8,
} as const;

/** Layers by their own index, which is not their place in the list once the
 *  list has been reordered. Build once per render pass. */
export function layersByIndex(layers: ReadonlyArray<Layer>): Map<number, Layer> {
  const map = new Map<number, Layer>();
  for (const l of layers) map.set(l.index, l);
  return map;
}

/** The colour a shape's outline (and text) is drawn in. Images have no drawn
 *  colour and always get their own back. */
export function layerDisplayColor(
  obj: DesignObject,
  byIndex: ReadonlyMap<number, Layer>,
  source: CanvasColourSource = CANVAS_COLOUR_SOURCE
): string {
  if (source === "file" || obj.type === "image") return obj.stroke;
  return byIndex.get(obj.layerIndex)?.color ?? obj.stroke;
}

/** The colour text is drawn in: its layer's, or the colour it was given. */
export function layerDisplayTextColor(
  obj: DesignObject,
  byIndex: ReadonlyMap<number, Layer>,
  source: CanvasColourSource = CANVAS_COLOUR_SOURCE
): string {
  const own = obj.fill || obj.stroke || "#e8e8e8";
  if (source === "file") return own;
  return byIndex.get(obj.layerIndex)?.color ?? own;
}

/** "#rgb" or "#rrggbb" as a number, or null. */
function parseHex(colour: string): number | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
  return parseInt(h, 16);
}

/** A stored colour as the number Pixi takes. Pixi throws on NaN and a throw
 *  while drawing is a blank canvas, so anything unreadable draws light grey. */
export function colourNumber(colour: string): number {
  return parseHex(colour) ?? CANVAS_COLOURS.unreadable;
}

/** Outline width in world units that shows as CANVAS_LINE_PX on screen. */
export function canvasLineWidth(zoom: number): number {
  return CANVAS_LINE_PX / (zoom > 0 ? zoom : 1);
}

function luminance(rgb: number): number {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel((rgb >> 16) & 0xff) +
    0.7152 * channel((rgb >> 8) & 0xff) +
    0.0722 * channel(rgb & 0xff)
  );
}

/** WCAG 2.x contrast ratio between two colours given as numbers. */
export function contrastRatio(a: number, b: number): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * What the generator will burn solid for one drawn leaf, so the canvas can
 * tint exactly that. The file's own fill is never read.
 *
 * This mirrors `toCutObjects` in `src/lib/machine/gcodeGen.ts` and the
 * `fill`, `maskFill` and `offsetFill` arms of
 * `src-tauri/src/engine/gcode_gen.rs`. Since the turned-fill fix the engine
 * burns the area inside the outline as drawn, whatever turned it and whatever
 * the scan angle, so there are only two answers. Where the burn cannot be
 * drawn one leaf at a time the answer is "none": no tint is better than a
 * false one.
 *
 * "shape" is the area inside the outline as drawn (an open path is closed
 * straight across its ends, as the engine's rasteriser closes it).
 */
export type SolidBurn = { kind: "none"; why?: "shared" } | { kind: "shape" };

const BURN_NONE: SolidBurn = { kind: "none" };
/** Burns solid, but as part of a larger even-odd area this leaf cannot show. */
const BURN_SHARED: SolidBurn = { kind: "none", why: "shared" };
const BURN_SHAPE: SolidBurn = { kind: "shape" };

/**
 * How a leaf stands in its group's shared fill.
 * - "alone": it is not a grouped outline; it burns by itself.
 * - "apart": grouped, and its outline touches no other outline of that fill,
 *   so the even-odd rule leaves it exactly as it would burn alone.
 * - "shared": grouped, and it touches or overlaps another (a hole, an island,
 *   a crossing). Only the whole cluster drawn together would be true.
 */
export type BurnGrouping = "alone" | "apart" | "shared";

/** What the Properties panel says about a selection whose solid burn the
 *  canvas cannot tint. */
export const SHARED_BURN_NOTE = "Burns as one filled area. Open Preview to see it.";

/** The layer the generator uses for a shape: its own by index, else the first. */
export function burnLayer(
  obj: DesignObject,
  byIndex: ReadonlyMap<number, Layer>,
  layers: ReadonlyArray<Layer>
): Layer | undefined {
  return byIndex.get(obj.layerIndex) ?? layers[0];
}

/** True when a path's points enclose something: three or more points, or two
 *  joined by a curve. A straight two-point path has no inside. */
function pathHasInside(obj: DesignObject): boolean {
  const pts = obj.points;
  if (!pts || pts.length < 2) return false;
  if (pts.length >= 3) return true;
  const [a, b] = pts;
  return !!(a.handleOut && b.handleIn) || (!!obj.closed && !!(b.handleOut && a.handleIn));
}

/** True for a leaf whose outline goes into its group's shared even-odd fill
 *  with an inside of its own: an ellipse, or a path that encloses something.
 *  Rectangles never join the shared fill, and a straight line adds nothing. */
function sharesGroupFill(obj: DesignObject): boolean {
  if (obj.type === "ellipse") return true;
  return obj.type === "path" && pathHasInside(obj);
}

/**
 * The key of the shared fill a grouped leaf belongs to, or null when it burns
 * on its own. The generator keys on the layer and the nearest parent group.
 * `leafKey` is the canvas's own key for the leaf, "outer/inner/leaf".
 */
export function burnGroupKey(
  leafKey: string,
  obj: DesignObject,
  layer: Layer | undefined
): string | null {
  if (!layer || layer.mode === "line") return null;
  if (obj.type !== "ellipse" && obj.type !== "path" && obj.type !== "line") return null;
  const parts = leafKey.split("/");
  const groupId = parts.length >= 2 ? parts[parts.length - 2] : obj.groupId;
  return groupId ? `${layer.index}:${groupId}` : null;
}

interface Bounds {
  key: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A box that surely holds the outline the generator sends for a grouped leaf,
 *  turned as the generator turns it: anchors and handles for a path, and for
 *  an ellipse the exact box of the turned ellipse. */
function outlineBounds(key: string, obj: DesignObject): Bounds {
  const t = obj.transform;
  const rad = ((t.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = t.x + t.width / 2;
  const cy = t.y + t.height / 2;
  if (obj.type !== "path" || !obj.points) {
    // Half extents of an ellipse with half axes a and b turned by the angle.
    const a = t.width / 2;
    const b = t.height / 2;
    const hw = Math.hypot(a * cos, b * sin);
    const hh = Math.hypot(a * sin, b * cos);
    return { key, minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh };
  }
  const b: Bounds = { key, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const take = (p: { x: number; y: number } | undefined) => {
    if (!p) return;
    const dx = p.x - cx;
    const dy = p.y - cy;
    const wx = cx + dx * cos - dy * sin;
    const wy = cy + dx * sin + dy * cos;
    if (wx < b.minX) b.minX = wx;
    if (wx > b.maxX) b.maxX = wx;
    if (wy < b.minY) b.minY = wy;
    if (wy > b.maxY) b.maxY = wy;
  };
  for (const p of obj.points) {
    take(p);
    take(p.handleIn);
    take(p.handleOut);
  }
  return b;
}

/**
 * The keys of the grouped leaves whose outline touches or overlaps another
 * outline of the same shared fill. Boxes are compared, not the outlines, so
 * two shapes that only come close count as touching: that costs a tint, never
 * a false one. One pass over the drawn leaves, before any of them is drawn.
 */
export function sharedFillLeaves(
  leaves: ReadonlyArray<{ key: string; obj: DesignObject }>,
  byIndex: ReadonlyMap<number, Layer>,
  layers: ReadonlyArray<Layer>
): Set<string> {
  const fills = new Map<string, Bounds[]>();
  for (const leaf of leaves) {
    // Top-level leaves with no stored group are nearly all of a large file.
    if (!leaf.obj.groupId && !leaf.key.includes("/")) continue;
    if (!sharesGroupFill(leaf.obj)) continue;
    const gk = burnGroupKey(leaf.key, leaf.obj, burnLayer(leaf.obj, byIndex, layers));
    if (gk === null) continue;
    const bounds = outlineBounds(leaf.key, leaf.obj);
    const list = fills.get(gk);
    if (list) list.push(bounds);
    else fills.set(gk, [bounds]);
  }
  const shared = new Set<string>();
  for (const list of fills.values()) {
    if (list.length < 2) continue;
    list.sort((p, q) => p.minX - q.minX);
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      for (let j = i + 1; j < list.length && list[j].minX <= p.maxX; j++) {
        const q = list[j];
        if (q.minY <= p.maxY && p.minY <= q.maxY) {
          shared.add(p.key);
          shared.add(q.key);
        }
      }
    }
  }
  return shared;
}

/** How a drawn leaf stands in its group's shared fill. */
export function burnGrouping(
  leafKey: string,
  obj: DesignObject,
  layer: Layer | undefined,
  shared: ReadonlySet<string>
): BurnGrouping {
  if (burnGroupKey(leafKey, obj, layer) === null) return "alone";
  return shared.has(leafKey) ? "shared" : "apart";
}

/** A path with more anchor points than this is not searched for a crossing. */
export const MAX_CROSSING_ANCHORS = 2000;
/** Nor is one whose sampled outline has more points than this. */
export const MAX_CROSSING_POINTS = 6000;
/** Nor is the search carried past this many pairs of sides compared. */
export const MAX_CROSSING_PAIRS = 400000;

/** What the crossing search has done, for tests that count its cost. */
export const crossingWork = { searches: 0, pairs: 0 };

type Crossing = "crosses" | "clear" | "unknown";

function turnOf(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const v = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return Math.abs(v) < 1e-12 ? 0 : v > 0 ? 1 : -1;
}

/** True when two sides meet anywhere, an end resting on the other included. */
function sidesMeet(a: Float64Array, i: number, j: number): boolean {
  const ax = a[i];
  const ay = a[i + 1];
  const bx = a[i + 2];
  const by = a[i + 3];
  const cx = a[j];
  const cy = a[j + 1];
  const dx = a[j + 2];
  const dy = a[j + 3];
  const d1 = turnOf(ax, ay, bx, by, cx, cy);
  const d2 = turnOf(ax, ay, bx, by, dx, dy);
  const d3 = turnOf(cx, cy, dx, dy, ax, ay);
  const d4 = turnOf(cx, cy, dx, dy, bx, by);
  if (d1 !== d2 && d3 !== d4) return true;
  // All four in one line: they meet when their spans overlap. Their boxes
  // were already found to overlap before this was called.
  return d1 === 0 && d2 === 0 && d3 === 0 && d4 === 0;
}

/**
 * Whether the outline the generator sends for a path crosses or touches
 * itself. The outline is the app's own sampling of the curves, closed across
 * its ends as the engine's rasteriser closes it. "unknown" means the path is
 * too large to search within the limits above: the caller then tints nothing.
 */
function searchForCrossing(obj: DesignObject): Crossing {
  const anchors = obj.points;
  if (!anchors || anchors.length < 2) return "clear";
  if (anchors.length > MAX_CROSSING_ANCHORS) return "unknown";
  const pts = sampleBezierPath(anchors, !!obj.closed);
  // A file often repeats the first point as the last. That is one corner, not
  // an outline touching itself.
  while (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.abs(first.x - last.x) > 1e-9 || Math.abs(first.y - last.y) > 1e-9) break;
    pts.pop();
  }
  const n = pts.length;
  if (n > MAX_CROSSING_POINTS) return "unknown";
  if (n < 4) return "clear";
  crossingWork.searches++;

  // Sweep along the longer way of the outline, so a tall narrow shape costs
  // no more than a wide flat one.
  let spanX = 0;
  let spanY = 0;
  for (const p of pts) {
    spanX = Math.max(spanX, Math.abs(p.x - pts[0].x));
    spanY = Math.max(spanY, Math.abs(p.y - pts[0].y));
  }
  const tall = spanY > spanX;

  // Side k runs from point k to point k + 1; the last one closes the outline.
  const sides = new Float64Array(n * 4);
  const minX = new Float64Array(n);
  const order: number[] = [];
  for (let k = 0; k < n; k++) {
    const p = pts[k];
    const q = pts[(k + 1) % n];
    // For a tall outline x and y change places; meeting is the same either way.
    sides[k * 4] = tall ? p.y : p.x;
    sides[k * 4 + 1] = tall ? p.x : p.y;
    sides[k * 4 + 2] = tall ? q.y : q.x;
    sides[k * 4 + 3] = tall ? q.x : q.y;
    minX[k] = Math.min(sides[k * 4], sides[k * 4 + 2]);
    order.push(k);
  }
  order.sort((p, q) => minX[p] - minX[q]);

  let pairs = 0;
  for (let u = 0; u < n; u++) {
    const i = order[u];
    const iMaxX = Math.max(sides[i * 4], sides[i * 4 + 2]);
    const iMinY = Math.min(sides[i * 4 + 1], sides[i * 4 + 3]);
    const iMaxY = Math.max(sides[i * 4 + 1], sides[i * 4 + 3]);
    for (let v = u + 1; v < n && minX[order[v]] <= iMaxX; v++) {
      const j = order[v];
      if (++pairs > MAX_CROSSING_PAIRS) {
        crossingWork.pairs += pairs;
        return "unknown";
      }
      // Neighbouring sides share an end and always touch there.
      const gap = Math.abs(i - j);
      if (gap === 1 || gap === n - 1) continue;
      const jMinY = Math.min(sides[j * 4 + 1], sides[j * 4 + 3]);
      const jMaxY = Math.max(sides[j * 4 + 1], sides[j * 4 + 3]);
      if (jMinY > iMaxY || iMinY > jMaxY) continue;
      if (sidesMeet(sides, i * 4, j * 4)) {
        crossingWork.pairs += pairs;
        return "crosses";
      }
    }
  }
  crossingWork.pairs += pairs;
  return "clear";
}

/** The shape of a path with its position taken out: every point and handle
 *  measured from the first point. Moving the path leaves it unchanged. */
function shapeOf(obj: DesignObject): Float64Array {
  const pts = obj.points ?? [];
  const out = new Float64Array(pts.length * 6 + 1);
  out[0] = obj.closed ? 1 : 0;
  if (pts.length === 0) return out;
  const ox = pts[0].x;
  const oy = pts[0].y;
  let k = 1;
  for (const p of pts) {
    out[k++] = p.x - ox;
    out[k++] = p.y - oy;
    out[k++] = p.handleIn ? p.handleIn.x - ox : NaN;
    out[k++] = p.handleIn ? p.handleIn.y - oy : NaN;
    out[k++] = p.handleOut ? p.handleOut.x - ox : NaN;
    out[k++] = p.handleOut ? p.handleOut.y - oy : NaN;
  }
  return out;
}

function sameShape(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    const y = b[k];
    if (Number.isNaN(x) !== Number.isNaN(y)) return false;
    // A move adds the same amount to every point, so only rounding differs.
    if (Math.abs(x - y) > 1e-7) return false;
  }
  return true;
}

/** The last answer for each drawn leaf, with the shape it was found for. */
const crossingMemo = new Map<string, { shape: Float64Array; answer: Crossing }>();
const CROSSING_MEMO_LIMIT = 20000;

/**
 * Whether a path's outline crosses itself, searched once per change of shape.
 * With a `memoKey` (the leaf's canvas key) the answer is kept until the
 * path's points change relative to each other, so dragging a shape about does
 * not search again. Turning a group does change its leaves' points, and
 * searches again.
 */
export function pathCrossing(obj: DesignObject, memoKey?: string): Crossing {
  if (obj.type !== "path") return "clear";
  if (memoKey === undefined) return searchForCrossing(obj);
  const shape = shapeOf(obj);
  const kept = crossingMemo.get(memoKey);
  if (kept && sameShape(kept.shape, shape)) return kept.answer;
  const answer = searchForCrossing(obj);
  if (crossingMemo.size >= CROSSING_MEMO_LIMIT) crossingMemo.clear();
  crossingMemo.set(memoKey, { shape, answer });
  return answer;
}

/** Forget every kept crossing answer. For tests. */
export function clearCrossingMemo(): void {
  crossingMemo.clear();
  crossingWork.searches = 0;
  crossingWork.pairs = 0;
}

/**
 * What one leaf will burn solid.
 *
 * @param layer the layer the generator uses for it (`burnLayer`)
 * @param grouping how it stands in its group's shared fill (`burnGrouping`)
 * @param memoKey the leaf's canvas key, so a path is searched for a crossing
 *   once per change of shape and not on every redraw
 */
export function solidBurn(
  obj: DesignObject,
  layer: Layer | undefined,
  grouping: BurnGrouping,
  memoKey?: string
): SolidBurn {
  // A line layer follows outlines and fills nothing, whatever the file painted.
  if (!layer || layer.mode === "line") return BURN_NONE;
  // A layer with its output off sends nothing, so nothing on it burns.
  if (layer.output === false) return BURN_NONE;
  // Text is generated, as its letters' outlines, but the canvas draws it as
  // text and has no outline to tint. Images are rastered, not filled.
  if (obj.type === "text" || obj.type === "image" || obj.type === "group") return BURN_NONE;

  // Rectangles never join a group's shared fill: each burns as its own area,
  // sharp or rounded, level or turned.
  if (obj.type === "rectangle") return BURN_SHAPE;

  // Ellipse, path or line.
  const hasInside = obj.type === "ellipse" || (obj.type === "path" && pathHasInside(obj));
  if (!hasInside) return BURN_NONE;

  // It burns, by the even-odd rule with the outlines it touches: holes stay
  // clear and overlaps cancel. That cannot be drawn one leaf at a time.
  if (grouping === "shared") return BURN_SHARED;
  // The same rule inside one path: where its outline crosses itself the
  // overlap burns clear (a star drawn in one stroke has an empty middle), and
  // Pixi would fill it. A path too large to search is not guessed at.
  if (obj.type === "path" && pathCrossing(obj, memoKey) !== "clear") return BURN_SHARED;
  return BURN_SHAPE;
}

/**
 * True when a selected object holds outlines that burn solid together but are
 * not tinted: they touch within their group, or one path crosses itself (or
 * is too large to search). The Properties panel then shows SHARED_BURN_NOTE,
 * so an untinted letter or star is not read as unburned.
 */
export function burnsAsOneArea(obj: DesignObject, layers: ReadonlyArray<Layer>): boolean {
  if (!obj.visible) return false;
  const byIndex = layersByIndex(layers);
  const leaves = composedLeaves(obj).filter((leaf) => {
    if (!leaf.obj.visible) return false;
    const layer = burnLayer(leaf.obj, byIndex, layers);
    return !layer || layer.visible;
  });
  const shared = sharedFillLeaves(leaves, byIndex, layers);
  return leaves.some((leaf) => {
    const layer = burnLayer(leaf.obj, byIndex, layers);
    const burn = solidBurn(
      leaf.obj,
      layer,
      burnGrouping(leaf.key, leaf.obj, layer, shared),
      leaf.key
    );
    return burn.kind === "none" && burn.why === "shared";
  });
}
