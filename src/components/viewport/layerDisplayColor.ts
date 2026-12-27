/**
 * What colour and line weight the canvas draws a shape in.
 *
 * The layer decides power, speed and passes, so the canvas shows the layer
 * (DECISIONS 2026-10-02). This is display only: nothing here writes to an
 * object, so each shape keeps its file colour in the project, in SVG export
 * and in everything sent to the engine.
 */
import type { DesignObject, Layer, PathPoint } from "../../app/types";
import { composedLeaves } from "../../lib/geometry";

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
 * `src-tauri/src/engine/gcode_gen.rs`. Where the burn is not the drawn shape
 * and cannot be drawn truthfully here, the answer is "none": no tint is better
 * than a false one.
 *
 * - "shape": the area inside the outline as drawn (an open path is closed
 *   straight across its ends, as the engine's rasteriser closes it).
 * - "box": a sharp rectangle on a Fill layer is scanned as a plain box, and
 *   when the rectangle is turned that box is not the rectangle. The box is in
 *   mm in the shape's own frame, before its rotation is applied.
 */
export type SolidBurn =
  | { kind: "none"; why?: "shared" }
  | { kind: "shape" }
  | { kind: "box"; x: number; y: number; width: number; height: number };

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

/** A curve may leave its anchor box by this much (mm) and still count as inside. */
const BULGE_TOLERANCE_MM = 0.1;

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

/** The scan angle turns what a scanned fill burns, by reading the engine, so
 *  such a layer is not tinted. Offset fill does not scan and is not affected. */
function scanIsTurned(layer: Layer): boolean {
  if ((layer.scanAngle ?? 0) !== 0) return true;
  return (layer.angleIncrement ?? 0) !== 0 && layer.passes > 1;
}

/** Furthest a cubic gets outside [lo, hi] on one axis, 0 when it stays in. */
function cubicOvershoot(
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  lo: number,
  hi: number
): number {
  // The ends are anchors and lie in the box; only the turning points can leave.
  const d0 = p1 - p0;
  const d1 = p2 - p1;
  const d2 = p3 - p2;
  const a = d0 - 2 * d1 + d2;
  const b = 2 * (d1 - d0);
  const ts: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) ts.push(-d0 / b);
  } else {
    const disc = b * b - 4 * a * d0;
    if (disc >= 0) {
      const root = Math.sqrt(disc);
      ts.push((-b + root) / (2 * a), (-b - root) / (2 * a));
    }
  }
  let over = 0;
  for (const t of ts) {
    if (!(t > 0 && t < 1)) continue;
    const u = 1 - t;
    const v = u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
    over = Math.max(over, lo - v, v - hi);
  }
  return over;
}

/**
 * True when a path's curves go outside the box round its anchor points. The
 * generator sends that box as the size of a scanned fill and the engine's mask
 * is exactly that size, so the part outside is not burned. Exported for tests.
 */
export function curveLeavesAnchorBox(obj: DesignObject): boolean {
  const pts = obj.points;
  if (obj.type !== "path" || !pts || pts.length < 2) return false;
  const { x, y, width, height } = obj.transform;
  const leaves = (from: PathPoint, to: PathPoint): boolean => {
    if (!from.handleOut || !to.handleIn) return false;
    const overX = cubicOvershoot(from.x, from.handleOut.x, to.handleIn.x, to.x, x, x + width);
    const overY = cubicOvershoot(from.y, from.handleOut.y, to.handleIn.y, to.y, y, y + height);
    return Math.max(overX, overY) > BULGE_TOLERANCE_MM;
  };
  for (let i = 1; i < pts.length; i++) {
    if (leaves(pts[i - 1], pts[i])) return true;
  }
  return !!obj.closed && leaves(pts[pts.length - 1], pts[0]);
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

/** A box that surely holds the outline the generator sends for a grouped leaf:
 *  anchors and handles for a path, turned as the generator turns them; the
 *  unturned box for an ellipse, which is sent unturned. */
function outlineBounds(key: string, obj: DesignObject): Bounds {
  const t = obj.transform;
  if (obj.type !== "path" || !obj.points) {
    return { key, minX: t.x, minY: t.y, maxX: t.x + t.width, maxY: t.y + t.height };
  }
  const rad = ((t.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = t.x + t.width / 2;
  const cy = t.y + t.height / 2;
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

/**
 * What one leaf will burn solid.
 *
 * @param layer the layer the generator uses for it (`burnLayer`)
 * @param grouping how it stands in its group's shared fill (`burnGrouping`)
 */
export function solidBurn(
  obj: DesignObject,
  layer: Layer | undefined,
  grouping: BurnGrouping
): SolidBurn {
  // A line layer follows outlines and fills nothing, whatever the file painted.
  if (!layer || layer.mode === "line") return BURN_NONE;
  // A layer with its output off sends nothing, so nothing on it burns.
  if (layer.output === false) return BURN_NONE;
  // Text is not generated until it is converted, and images are rastered.
  if (obj.type === "text" || obj.type === "image" || obj.type === "group") return BURN_NONE;

  const rotation = obj.transform.rotation || 0;
  const turned = Math.abs(rotation) > 0.001;

  if (obj.type === "rectangle") {
    // Rectangles never join a group's shared fill: each burns as its own area.
    if (layer.mode === "offsetFill") return BURN_SHAPE;
    if (scanIsTurned(layer)) return BURN_NONE;
    const rounded = (obj.cornerRadius || 0) > 0;
    // Rounded ones, and every rectangle on Fill and Line, are rastered from
    // their outline and turned once.
    if (rounded || layer.mode === "fillLine" || !turned) return BURN_SHAPE;
    // A sharp, turned rectangle on Fill: the engine scans the box that bounds
    // the rectangle turned the other way, then turns that box.
    const { x, y, width, height } = obj.transform;
    const rad = (rotation * Math.PI) / 180;
    const c = Math.abs(Math.cos(rad));
    const s = Math.abs(Math.sin(rad));
    const bw = width * c + height * s;
    const bh = width * s + height * c;
    return {
      kind: "box",
      x: x + width / 2 - bw / 2,
      y: y + height / 2 - bh / 2,
      width: bw,
      height: bh,
    };
  }

  // Ellipse, path or line.
  const hasInside = obj.type === "ellipse" || (obj.type === "path" && pathHasInside(obj));
  if (!hasInside) return BURN_NONE;

  // On its own with offset fill: rings follow the outline, no scanning.
  if (grouping === "alone" && layer.mode === "offsetFill") return BURN_SHAPE;

  // Everything else is rastered, alone or with its group.
  if (scanIsTurned(layer)) return BURN_NONE;
  // It burns, by the even-odd rule with the outlines it touches: holes stay
  // clear and overlaps cancel. That cannot be drawn one leaf at a time.
  if (grouping === "shared") return BURN_SHARED;
  // The mask is the size of the anchor box, so a curve outside it is cut off.
  if (curveLeavesAnchorBox(obj)) return BURN_NONE;
  // A turned ellipse inside a group is burned unturned (its outline is made
  // without its rotation). A circle looks the same either way.
  if (
    grouping !== "alone" &&
    obj.type === "ellipse" &&
    turned &&
    obj.transform.width !== obj.transform.height
  ) {
    return BURN_NONE;
  }
  return BURN_SHAPE;
}

/**
 * True when a selected object holds outlines that burn solid together but are
 * not tinted, because they touch within their group. The Properties panel
 * then shows SHARED_BURN_NOTE, so an untinted letter is not read as unburned.
 */
export function burnsAsOneArea(obj: DesignObject, layers: ReadonlyArray<Layer>): boolean {
  if (obj.type !== "group" || !obj.visible) return false;
  const byIndex = layersByIndex(layers);
  const leaves = composedLeaves(obj).filter((leaf) => {
    if (!leaf.obj.visible) return false;
    const layer = burnLayer(leaf.obj, byIndex, layers);
    return !layer || layer.visible;
  });
  const shared = sharedFillLeaves(leaves, byIndex, layers);
  if (shared.size === 0) return false;
  return leaves.some((leaf) => {
    const layer = burnLayer(leaf.obj, byIndex, layers);
    const burn = solidBurn(leaf.obj, layer, burnGrouping(leaf.key, leaf.obj, layer, shared));
    return burn.kind === "none" && burn.why === "shared";
  });
}
