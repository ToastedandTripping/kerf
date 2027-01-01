import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../app/store";
import type { DesignObject, Layer, InternalCutMode } from "../../app/types";
import { LINE_OVERLAY_DEFAULTS } from "../../app/types";
import {
  CURVE_CHORD_TOLERANCE_MM,
  offsetRingByDistance,
  composeGroupChild,
  pointsBBox,
  rotatePathPoint,
  sampleBezierPath,
} from "../geometry";
import { computeOverscan } from "./overscan";
import { textObjectToPaths } from "../../app/store/geometryActions";
import { selectGenerationInputs } from "../../app/store/generationInputs";
import type { GenerationInputs } from "../../app/store/generationInputs";
import { POWER_SCALE_TEXT } from "./canStartJob";
import { kerfMiss, kerfWidth } from "../kerfWidth";
import type { KerfMiss } from "../kerfWidth";

/** Where generateGcode writes its own console lines. The Generate handler
 *  passes a buffer so a discarded generation's lines can be dropped. */
export type GenerationLog = (
  msg: string,
  level: "sent" | "received" | "info" | "error" | "warning"
) => void;

export interface GcodeMove {
  x: number;
  y: number;
  moveType: "rapid" | "cut" | "engrave";
  speed: number;
  power: number;
}

export interface GcodeResult {
  gcode: string;
  moves: GcodeMove[];
  totalDistance: number;
  cutDistance: number;
  travelDistance: number;
  estimatedTimeSecs: number;
  lineCount: number;
}

export interface PreviewDitherResult {
  imageData: string;
  width: number;
  height: number;
  ditherMethod: string;
}

interface CutObject {
  id: string;
  objType: string;
  x: number;
  y: number;
  width: number;
  height: number;
  paths: Array<{ points: Array<{ x: number; y: number }>; closed: boolean }>;
  layer: {
    mode: InternalCutMode; // "maskFill" is internal-only, never persisted to disk
    power: number;
    powerMin: number;
    speed: number;
    passes: number;
    powerMode: string;
    interval: number;
    airAssist: boolean;
    cutInnerFirst: boolean;
    dither: string;
    scanAngle: number;
    angleIncrement: number;
    overcut: number;
    leadIn: number;
    leadOut: number;
    overscan: number;
    bidirectional: boolean;
    crossHatch: boolean;
    scanningOffset: number;
    tabSpacing: number;
    tabWidth: number;
    perforationCut: number;
    perforationSkip: number;
    powerCurve?: Array<[number, number]>;
    fillOrder?: string;
    newsprintCellSize?: number;
    newsprintAngle?: number;
    scanMotion?: { accelerationMmS2: number; rapidMmMin: number };
  };
  cornerRadius: number | null;
  rotation: number;
  priority?: number;
  groupId?: string;
  layerIndex?: number;
}

/** Build layer settings for a CutObject from a Layer */
function buildCutLayer(
  layer: Layer,
  scanMotion?: { accelerationMmS2: number; rapidMmMin: number } | null
): CutObject["layer"] {
  return {
    mode: layer.mode,
    power: layer.power,
    powerMin: layer.powerMin,
    speed: layer.speed,
    passes: layer.passes,
    powerMode: layer.powerMode,
    interval: layer.interval,
    airAssist: layer.airAssist,
    cutInnerFirst: layer.cutInnerFirst,
    dither: layer.dither,
    scanAngle: layer.scanAngle ?? 0,
    angleIncrement: layer.angleIncrement ?? 0,
    overcut: layer.overcut,
    leadIn: layer.leadIn,
    leadOut: layer.leadOut,
    overscan: layer.overscan,
    bidirectional: layer.bidirectional,
    crossHatch: layer.crossHatch,
    scanningOffset: layer.scanningOffset,
    tabSpacing: layer.tabSpacing,
    tabWidth: layer.tabWidth,
    perforationCut: layer.perforationCut,
    perforationSkip: layer.perforationSkip,
    powerCurve: layer.powerCurve?.map((p) => [p.x, p.y] as [number, number]),
    fillOrder: layer.fillOrder || "sequential",
    newsprintCellSize: layer.newsprintCellSize,
    newsprintAngle: layer.newsprintAngle,
    ...(scanMotion && { scanMotion }),
  };
}

/** Build a line-mode CutObject layer for the line overlay of a fillLine layer.
 *  Uses lineOverlay settings (power/speed/etc.) but inherits all geometry-affecting
 *  fields (kerfOffset, leadIn/Out, etc.) from the parent layer. */
function buildLineOverlayCutLayer(layer: Layer): CutObject["layer"] {
  const ov = layer.lineOverlay ?? LINE_OVERLAY_DEFAULTS;
  return {
    mode: "line",
    power: ov.power,
    powerMin: ov.powerMin,
    speed: ov.speed,
    passes: ov.passes,
    powerMode: ov.powerMode,
    interval: layer.interval, // line mode ignores interval, but keep consistent
    airAssist: layer.airAssist,
    cutInnerFirst: layer.cutInnerFirst,
    dither: layer.dither,
    scanAngle: layer.scanAngle ?? 0,
    angleIncrement: layer.angleIncrement ?? 0,
    overcut: layer.overcut,
    leadIn: layer.leadIn,
    leadOut: layer.leadOut,
    overscan: layer.overscan,
    bidirectional: layer.bidirectional,
    crossHatch: layer.crossHatch,
    scanningOffset: layer.scanningOffset,
    tabSpacing: layer.tabSpacing,
    tabWidth: layer.tabWidth,
    perforationCut: layer.perforationCut,
    perforationSkip: layer.perforationSkip,
    powerCurve: layer.powerCurve?.map((p) => [p.x, p.y] as [number, number]),
    fillOrder: layer.fillOrder || "sequential",
    newsprintCellSize: layer.newsprintCellSize,
    newsprintAngle: layer.newsprintAngle,
  };
}

/** Synthesize a fill contour for shapes that have no explicit points[].
 *  Ellipses and rounded rectangles need sampled outlines for the maskFill
 *  rasterizer; without contour points the Rust arm receives empty paths and
 *  returns Err (the object silently vanishes from the cut). */
function synthesizeFillContour(obj: DesignObject): CutObject["paths"][0] | null {
  const { x, y, width, height } = obj.transform;
  if (obj.type === "ellipse") {
    const steps = 64;
    const cx = x + width / 2,
      cy = y + height / 2;
    const rx = width / 2,
      ry = height / 2;
    const pts: Array<{ x: number; y: number }> = [];
    for (let s = 0; s < steps; s++) {
      const angle = (2 * Math.PI * s) / steps;
      pts.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
    }
    return { points: pts, closed: true };
  }
  if (obj.type === "rectangle" && (obj.cornerRadius || 0) > 0) {
    const cr = obj.cornerRadius!;
    const r = Math.min(cr, width / 2, height / 2);
    const steps = 16;
    const pts: Array<{ x: number; y: number }> = [];
    const corners = [
      { cx: x + r, cy: y + r, startAngle: Math.PI, endAngle: Math.PI * 1.5 },
      { cx: x + width - r, cy: y + r, startAngle: Math.PI * 1.5, endAngle: Math.PI * 2 },
      { cx: x + width - r, cy: y + height - r, startAngle: 0, endAngle: Math.PI * 0.5 },
      { cx: x + r, cy: y + height - r, startAngle: Math.PI * 0.5, endAngle: Math.PI },
    ];
    for (const c of corners) {
      for (let s = 0; s <= steps; s++) {
        const angle = c.startAngle + ((c.endAngle - c.startAngle) * s) / steps;
        pts.push({ x: c.cx + Math.cos(angle) * r, y: c.cy + Math.sin(angle) * r });
      }
    }
    return { points: pts, closed: true };
  }
  return null;
}

/** Exported for unit testing — do not use in production code outside this module. */
export { synthesizeFillContour as synthesizeFillContourForTest };

/** Recursively flatten groups into leaf objects with parent transform applied.
 *
 *  Group composition (translation + rotation, for primitives AND path/line
 *  children whose points[] are GROUP-LOCAL) lives in lib/geometry's
 *  composeGroupChild — the ONE function shared with the Viewport renderer, so
 *  the cut can never disagree with the screen. This recursion only owns the
 *  groupId stamping (nearest parent group, for cut-planner affinity) and the
 *  group's Power Scale, multiplied into every child at every depth. A group's
 *  scale only ever lowers power: a value over 1 in a damaged file counts as 1. */
function flattenObjects(objects: DesignObject[], parentGroupId?: string): DesignObject[] {
  const result: DesignObject[] = [];
  for (const obj of objects) {
    if (obj.type === "group" && obj.children) {
      const groupScale = Math.min(1, obj.powerScale ?? 1);
      for (const child of obj.children) {
        // An inner group is capped before the outer scale goes in, not after.
        const ownScale = child.powerScale ?? 1;
        const childScale = child.type === "group" ? Math.min(1, ownScale) : ownScale;
        const expanded: DesignObject = {
          ...composeGroupChild(child, obj),
          groupId: obj.id,
          ...(groupScale !== 1 && { powerScale: childScale * groupScale }),
        };
        result.push(...flattenObjects([expanded], obj.id));
      }
    } else {
      result.push(parentGroupId ? { ...obj, groupId: parentGroupId } : obj);
    }
  }
  return result;
}

/** Exported for unit testing — do not use in production code outside this module. */
export { flattenObjects as flattenObjectsForTest };

interface Outline {
  points: Array<{ x: number; y: number }>;
  closed: boolean;
  box: { x: number; y: number; width: number; height: number };
}

/** The outline of one flattened object as it lies on the bed, or null when it
 *  has none. A picture's outline is its box. Only used to compare places. */
function placedOutline(obj: DesignObject): Outline | null {
  const { x, y, width, height, rotation } = obj.transform;
  let points: Outline["points"];
  let closed = true;
  if (obj.points && obj.points.length >= 2) {
    closed = obj.closed || false;
    points = sampleBezierPath(obj.points, closed);
  } else {
    const synth = synthesizeFillContour(obj);
    if (synth) {
      points = synth.points;
    } else if (obj.type === "rectangle" || obj.type === "image") {
      points = [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ];
    } else {
      return null;
    }
  }
  if (rotation) {
    points = points.map((p) => rotatePathPoint(p, x + width / 2, y + height / 2, rotation));
  }
  return { points, closed, box: pointsBBox(points) };
}

/** True when `inner` lies inside the closed `outer`. Touching the edge is
 *  allowed, so a fold line that runs from edge to edge counts, but lying on
 *  the edge all the way round (the same shape twice) does not. */
function liesInside(inner: Outline, outer: Outline): boolean {
  const EDGE = CURVE_CHORD_TOLERANCE_MM;
  if (!outer.closed || outer.points.length < 3) return false;
  const a = inner.box;
  const b = outer.box;
  if (
    a.x < b.x - EDGE ||
    a.y < b.y - EDGE ||
    a.x + a.width > b.x + b.width + EDGE ||
    a.y + a.height > b.y + b.height + EDGE
  ) {
    return false;
  }

  let anyWithin = false;
  const n = inner.points.length;
  for (let i = 0; i < n; i++) {
    const p = inner.points[i];
    const next = i + 1 < n ? inner.points[i + 1] : inner.closed ? inner.points[0] : p;
    // Each corner, and the middle of the line that leaves it.
    for (const s of [p, { x: (p.x + next.x) / 2, y: (p.y + next.y) / 2 }]) {
      let onEdge = false;
      let within = false;
      for (let j = 0, k = outer.points.length - 1; j < outer.points.length; k = j++) {
        const u = outer.points[k];
        const v = outer.points[j];
        const dx = v.x - u.x;
        const dy = v.y - u.y;
        const len2 = dx * dx + dy * dy;
        const t =
          len2 > 0 ? Math.max(0, Math.min(1, ((s.x - u.x) * dx + (s.y - u.y) * dy) / len2)) : 0;
        if (Math.hypot(s.x - u.x - t * dx, s.y - u.y - t * dy) <= EDGE) {
          onEdge = true;
          break;
        }
        if (u.y > s.y !== v.y > s.y && s.x < u.x + ((s.y - u.y) * dx) / dy) within = !within;
      }
      if (onEdge) continue;
      if (!within) return false;
      anyWithin = true;
    }
  }
  return anyWithin;
}

/** Warnings about a layer order that may free a part before it is finished.
 *  Words only: the order that is sent never changes.
 *
 *  - A line layer before a layer that engraves (fills, or holds a picture, in
 *    a group or not) warns wherever the shapes lie.
 *  - A line layer before another line layer, or a Fill + Line outline before
 *    anything, warns only when a later shape lies inside an outline that is
 *    already cut. Score before Cut is an ordinary job.
 *  - It says to drag the later layer up only when some order clears the risk.
 *    When none does (two layers that would warn either way round, or a longer
 *    loop), it asks for a separate last layer instead. */
function layerOrderWarnings(objects: DesignObject[], layers: Layer[]): string[] {
  const leaves = flattenObjects(objects).filter(
    (o) => o.visible && (o.type !== "image" || o.imageData)
  );
  const steps = layers
    .filter((layer) => layer.visible && layer.output !== false)
    .map((layer) => {
      const own = leaves.filter((o) => o.layerIndex === layer.index);
      let outlines: Array<{ image: boolean; outline: Outline }> | null = null;
      return {
        layer,
        cuts:
          (layer.mode === "line" || layer.mode === "fillLine") &&
          own.some((o) => o.type !== "image"),
        engraves: own.some((o) => o.type === "image" || layer.mode !== "line"),
        // Built on first use: most jobs never compare places.
        outlines: () =>
          (outlines ??= own.flatMap((o) => {
            const outline = placedOutline(o);
            return outline ? [{ image: o.type === "image", outline }] : [];
          })),
      };
    });

  type Step = (typeof steps)[number];
  const cutsBeforeEngraving = (first: Step, later: Step) =>
    first.cuts && first.layer.mode === "line" && later.engraves;
  const cutsAround = (first: Step, later: Step) =>
    first.cuts &&
    later
      .outlines()
      .some((inner) =>
        first.outlines().some((outer) => !outer.image && liesInside(inner.outline, outer.outline))
      );
  const isRisky = (first: Step, later: Step) =>
    cutsBeforeEngraving(first, later) || cutsAround(first, later);

  const risky = steps.flatMap((first, i) =>
    steps
      .slice(i + 1)
      .filter((later) => isRisky(first, later))
      .map((later) => ({ first, later }))
  );
  if (risky.length === 0) return [];

  // For each layer, the layers that must run before it, in whatever order they
  // stand now. A pair on a loop of these cannot be cleared by any order.
  const mustPrecede = new Map(
    steps.map((step) => [step, steps.filter((other) => other !== step && isRisky(step, other))])
  );
  const allBefore = (step: Step): Set<Step> => {
    const found = new Set<Step>();
    const todo = [step];
    for (const next of todo) {
      for (const other of mustPrecede.get(next) ?? []) {
        if (found.has(other)) continue;
        found.add(other);
        todo.push(other);
      }
    }
    return found;
  };

  // The one place that picks the advice for a pair. One of each at most, so a
  // pair no order can clear never hides one that dragging a layer does clear.
  type Pair = (typeof risky)[number];
  let dragEngraving: Pair | null = null;
  let dragInner: Pair | null = null;
  let noOrder: Pair | null = null;
  for (const pair of risky) {
    if (allBefore(pair.later).has(pair.first)) {
      noOrder ??= pair;
    } else if (cutsBeforeEngraving(pair.first, pair.later)) {
      dragEngraving ??= pair;
    } else {
      dragInner ??= pair;
    }
  }

  const drag = ({ first, later }: Pair) =>
    `Drag "${later.layer.name}" above "${first.layer.name}" to prevent this.`;
  const risk = ({ first, later }: Pair) =>
    `Warning: layer "${first.layer.name}" runs before layer "${later.layer.name}", ` +
    (cutsBeforeEngraving(first, later)
      ? "which engraves. If an outline "
      : `and a shape on "${later.layer.name}" lies inside an outline on "${first.layer.name}". ` +
        "If that outline ") +
    `cuts right through, the part may move before "${later.layer.name}" is done. `;

  const warnings: string[] = [];
  if (dragEngraving) {
    warnings.push(
      "Warning: a Cut/Line layer fires before an Engrave/Fill layer. " +
        "The part may be freed before engraving completes. " +
        drag(dragEngraving)
    );
  }
  if (dragInner) warnings.push(risk(dragInner) + drag(dragInner));
  if (noOrder) {
    const { first } = noOrder;
    const loop = steps.filter((s) => allBefore(first).has(s) && allBefore(s).has(first));
    warnings.push(
      risk(noOrder) +
        `No order of these layers clears that: ${loop.map((s) => `"${s.layer.name}"`).join(", ")}. ` +
        "Give the outline that cuts through a separate Line layer that runs after them." +
        (loop.some((s) => s.layer.mode === "fillLine")
          ? " If it is the outline of a Fill + Line layer, set that layer to Fill and put a copy " +
            "of the shape on the new layer."
          : "")
    );
  }
  return warnings;
}

/** What Kerf does with `n` shapes that miss their drawn size, and what comes
 *  out. No cure is offered: turning kerf off is worse for some of them, and for
 *  every other shape on the layer. */
function kerfMissWords(miss: KerfMiss, n: number, layer: Layer): string {
  const mm = (value: number) => `${Number(value.toFixed(3))} mm`;
  const one = n === 1;
  const kerf = mm(kerfWidth(layer.kerfOffset));
  const wide = miss.kind === "crossed" ? `${mm(miss.drawn)} wide, ` : "";
  const start =
    `${n} ${one ? "shape" : "shapes"} on ${layer.name} ${one ? "is" : "are"} ` +
    `${wide}too small for the ${kerf} kerf set there. `;
  if (miss.kind === "uncut") {
    const little =
      `${start}Almost nothing is left of ${one ? "its outline" : "their outlines"} once the ` +
      `kerf is taken off, so Kerf won't cut `;
    // The engine draws the lead lines from whatever is left of the outline. It
    // leaves them out only when nothing at all is, hence "may".
    const leads = [layer.leadIn > 0 && "lead-in", layer.leadOut > 0 && "lead-out"].filter(Boolean);
    return leads.length === 0
      ? `${little}${one ? "it" : "them"}.`
      : `${little}${one ? "that outline" : "those outlines"}. ` +
          `The ${leads.join(" and ")} set there may still burn beside ${one ? "it" : "them"}.`;
  }
  const crossed = `${start}${one ? "Its" : "Their"} edges crossed over, so `;
  if (miss.kind === "wider") {
    return `${crossed}${one ? "it comes" : "they come"} out wider than drawn.`;
  }
  return (
    `${crossed}they will be cut ${mm(miss.apart)} apart. With a cut ${kerf} wide, ` +
    `${one ? "it" : "each one"} comes out ${mm(miss.opening)} wide.`
  );
}

/** Warnings about shapes an inward kerf cannot bring out at the size drawn, one
 *  for each layer and each size. Words only: what is sent never changes,
 *  because existing projects keep their cuts. */
function kerfWarnings(objects: DesignObject[], layers: Layer[]): string[] {
  const found = new Map<string, { miss: KerfMiss; layer: Layer; n: number }>();
  for (const obj of flattenObjects(objects)) {
    if (!obj.visible || obj.type === "image" || obj.type === "text") continue;
    // An unknown layer falls back to the first one, as it does when cutting.
    const layer = layers.find((l) => l.index === obj.layerIndex) || layers[0];
    if (!layer.visible || layer.output === false) continue;
    if (layer.mode !== "line" || !(layer.kerfOffset < 0)) continue;
    const outline = placedOutline(obj);
    if (!outline?.closed || outline.points.length < 3) continue;
    const miss = kerfMiss(outline.points, layer.kerfOffset);
    if (!miss) continue;
    const key = `${layer.index} ${kerfMissWords(miss, 1, layer)}`;
    const same = found.get(key);
    if (same) same.n++;
    else found.set(key, { miss, layer, n: 1 });
  }
  return [...found.values()].map(({ miss, layer, n }) => kerfMissWords(miss, n, layer));
}

/** Convert store objects to CutObjects for the Rust engine, sorted by layer order */
function toCutObjects(
  objects: DesignObject[],
  layers: Layer[],
  scanMotion?: { accelerationMmS2: number; rapidMmMin: number } | null
): { objects: CutObject[]; warnings: string[]; mixedGroupPower: boolean } {
  const flat = flattenObjects(objects);
  // Sort by layer array position (cut sequence order).
  // Orphan objects (unknown layerIndex) are clamped to end (layers.length) rather than
  // silently sorting to position 0 (which would emit them first, potentially freeing a part
  // before engraving). One warning per generation is added for orphans.
  const layerOrder = new Map(layers.map((l, pos) => [l.index, pos]));
  const orphanIds: string[] = [];
  flat.sort((a, b) => {
    const posA = layerOrder.has(a.layerIndex) ? layerOrder.get(a.layerIndex)! : layers.length;
    const posB = layerOrder.has(b.layerIndex) ? layerOrder.get(b.layerIndex)! : layers.length;
    return posA - posB;
  });
  // Track orphans for warning
  for (const obj of flat) {
    if (!layerOrder.has(obj.layerIndex)) {
      orphanIds.push(obj.id);
    }
  }
  const result: CutObject[] = [];
  const warnings: string[] = [];

  // Phase 1: group-aware fill coalescing.
  //
  // A fill-mode grouped non-rect object's contours must be rasterized together
  // via even-odd (maskFill) so counters (O/e holes) are left unburned.
  //
  // Key: `${layerIndex}:${groupId}` → accumulates all paths + bbox for the group.
  // Keyed on the LEAF groupId (the immediate parent group after flattenObjects),
  // not any outer word-group id. One coalesced CutObject is emitted per key.
  type GroupEntry = {
    paths: CutObject["paths"];
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    firstObj: DesignObject;
    layer: Layer;
  };
  const groupBuf = new Map<string, GroupEntry>();
  // A filled group burns as one shape at its first child's power. Splitting it
  // by power would part a letter from its hole and burn the hole solid.
  let mixedGroupPower = false;

  // F11: locked objects are included in G-code. Locking protects position from
  // accidental edits — it is not an exclusion from the cut job. Use the layer
  // Output toggle to exclude objects from cutting.
  let lockedCount = 0;

  for (const obj of flat) {
    if (!obj.visible) continue;
    if (obj.locked) lockedCount++;
    const layer = layers.find((l) => l.index === obj.layerIndex) || layers[0];
    if (!layer.visible || layer.output === false) continue;
    if (obj.type === "text") {
      warnings.push(`Text object "${obj.name}" skipped -- use Ctrl+Shift+C to convert to path`);
      continue;
    }
    if (obj.type === "image") continue;

    const isNonRectShape = obj.type === "ellipse" || obj.type === "path" || obj.type === "line";

    // Fill-mode (or fillLine or offsetFill) non-rect shapes with a groupId →
    // coalesce into one maskFill CutObject. offsetFill compounds must also
    // route through maskFill so holes are respected (even-odd rule); only
    // simple single-contour objects use the Rust offsetFill spiral arm.
    // Rectangles keep the AABB fill path (their bbox IS the shape, no coalescing needed).
    if (
      (layer.mode === "fill" || layer.mode === "fillLine" || layer.mode === "offsetFill") &&
      isNonRectShape &&
      obj.groupId
    ) {
      // Use the resolved layer.index for the group key so orphan groups (unknown
      // layerIndex → resolved to layers[0] above) are keyed on the same layer
      // whose settings they actually use — not on the raw (possibly undefined)
      // layerIndex value, which would produce key "0:..." even when layers[0]
      // has a different index.
      const key = `${layer.index}:${obj.groupId}`;

      // Build this contour's outline: sampled points, or the made-up one of an
      // ellipse. Then bake the child's rotation into it, so each child's
      // orientation is preserved — the coalesced CutObject emits rotation: 0.
      const contourPaths: CutObject["paths"] = [];
      const outline =
        obj.points && obj.points.length >= 2
          ? {
              points: sampleBezierPath(obj.points, obj.closed || false),
              closed: obj.closed || false,
            }
          : synthesizeFillContour(obj);
      if (outline) {
        const childRot = obj.transform.rotation || 0;
        if (childRot !== 0) {
          const ccx = obj.transform.x + obj.transform.width / 2;
          const ccy = obj.transform.y + obj.transform.height / 2;
          const rad = (childRot * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          outline.points = outline.points.map((p) => {
            const dx = p.x - ccx;
            const dy = p.y - ccy;
            return { x: ccx + dx * cos - dy * sin, y: ccy + dx * sin + dy * cos };
          });
        }
        contourPaths.push(outline);
      }

      const { x, y, width, height } = obj.transform;
      // After baking rotation, recompute extent from actual points.
      let bx: number, by: number, bx2: number, by2: number;
      if (contourPaths.length > 0 && (obj.transform.rotation || 0) !== 0) {
        const pts = contourPaths[0].points;
        bx = Math.min(...pts.map((p) => p.x));
        by = Math.min(...pts.map((p) => p.y));
        bx2 = Math.max(...pts.map((p) => p.x));
        by2 = Math.max(...pts.map((p) => p.y));
      } else {
        bx = x;
        by = y;
        bx2 = x + width;
        by2 = y + height;
      }
      const x2 = bx2;
      const y2 = by2;

      if (groupBuf.has(key)) {
        const entry = groupBuf.get(key)!;
        if ((obj.powerScale ?? 1) !== (entry.firstObj.powerScale ?? 1)) mixedGroupPower = true;
        entry.paths.push(...contourPaths);
        entry.minX = Math.min(entry.minX, bx);
        entry.minY = Math.min(entry.minY, by);
        entry.maxX = Math.max(entry.maxX, x2);
        entry.maxY = Math.max(entry.maxY, y2);
      } else {
        groupBuf.set(key, {
          paths: [...contourPaths],
          minX: bx,
          minY: by,
          maxX: x2,
          maxY: y2,
          firstObj: obj,
          layer,
        });
      }
      continue; // will be emitted after the loop as a coalesced CutObject
    }

    // All other objects (line mode, fill+rect, ungrouped fill non-rect) emit normally.
    const paths: CutObject["paths"] = [];

    if (obj.points && obj.points.length >= 2) {
      // W1c (F2): adaptive bezier sampling — handles no longer stripped; the
      // laser cuts the rendered curve to CURVE_CHORD_TOLERANCE_MM. Sampling
      // happens BEFORE the kerf block below so the ring offset operates on
      // the dense polyline (a faithful curve-offset approximation).
      paths.push({
        points: sampleBezierPath(obj.points, obj.closed || false),
        closed: obj.closed || false,
      });
    }

    // Synthesize fill contour for shapes without explicit points (ellipses,
    // rounded rectangles) heading to fill/fillLine/maskFill. Without this,
    // the Rust maskFill arm receives zero contours and returns Err (silent no-op).
    if (
      paths.length === 0 &&
      (layer.mode === "fill" || layer.mode === "fillLine" || layer.mode === "offsetFill")
    ) {
      const synth = synthesizeFillContour(obj);
      if (synth) paths.push(synth);
    }

    // E1a: a sharp (cornerRadius 0), point-less rectangle on a fillLine layer
    // gets a closed four-corner contour in world coordinates before rotation
    // (rotation travels on base.rotation; each Rust arm applies it once). Only
    // fillLine: fill/offsetFill sharp rectangles keep their AABB path untouched.
    let sharpRectContour = false;
    if (
      paths.length === 0 &&
      layer.mode === "fillLine" &&
      obj.type === "rectangle" &&
      !((obj.cornerRadius || 0) > 0)
    ) {
      const { x: rx, y: ry, width: rw, height: rh } = obj.transform;
      paths.push({
        points: [
          { x: rx, y: ry },
          { x: rx + rw, y: ry },
          { x: rx + rw, y: ry + rh },
          { x: rx, y: ry + rh },
        ],
        closed: true,
      });
      sharpRectContour = true;
    }

    // Phase 2: ungrouped fill/fillLine non-rect closed shapes route to maskFill.
    // Rectangles keep the AABB fast path (their bbox IS the shape).
    // offsetFill remains an explicit opt-in dropdown mode.
    let effectiveMode: InternalCutMode = layer.mode;
    if ((layer.mode === "fill" || layer.mode === "fillLine") && isNonRectShape) {
      effectiveMode = "maskFill";
    }
    // Rounded rectangles also need maskFill (their cornerRadius means AABB != shape).
    if (
      (layer.mode === "fill" || layer.mode === "fillLine") &&
      obj.type === "rectangle" &&
      (obj.cornerRadius || 0) > 0 &&
      paths.length > 0
    ) {
      effectiveMode = "maskFill";
    }
    // E1a: lower to maskFill only when the sharp-rectangle contour branch fired,
    // matching the rounded-rectangle arm: the fill and the outline cut over it
    // then come from the same four corners. A rectangle carrying its own points
    // stays fillLine and trips the assertNoFillLine invariant.
    if (sharpRectContour) {
      effectiveMode = "maskFill";
    }

    // Apply kerf offset for closed paths in line mode
    if (layer.kerfOffset !== 0 && layer.mode === "line") {
      for (const path of paths) {
        if (!path.closed || path.points.length < 3) continue;
        const ring: Array<[number, number]> = path.points.map((p) => [p.x, p.y]);
        ring.push([ring[0][0], ring[0][1]]); // close
        const offset = offsetRingByDistance(ring, layer.kerfOffset);
        path.points = offset.slice(0, -1).map(([x, y]) => ({ x, y }));
      }
    }

    // F6: kerf offset for rect/ellipse in line mode — generate path points first
    if (layer.kerfOffset !== 0 && layer.mode === "line" && paths.length === 0) {
      let rectPoints: Array<{ x: number; y: number }> | null = null;
      const { x, y, width, height } = obj.transform;
      if (obj.type === "rectangle") {
        const cr = obj.cornerRadius || 0;
        if (cr <= 0) {
          // Simple 4-corner rectangle
          rectPoints = [
            { x, y },
            { x: x + width, y },
            { x: x + width, y: y + height },
            { x, y: y + height },
          ];
        } else {
          // Sample rounded rect as dense polyline (8 arcs, 16pts each)
          const steps = 16;
          const pts: Array<{ x: number; y: number }> = [];
          const r = Math.min(cr, width / 2, height / 2);
          const corners = [
            { cx: x + r, cy: y + r, startAngle: Math.PI, endAngle: Math.PI * 1.5 },
            { cx: x + width - r, cy: y + r, startAngle: Math.PI * 1.5, endAngle: Math.PI * 2 },
            { cx: x + width - r, cy: y + height - r, startAngle: 0, endAngle: Math.PI * 0.5 },
            { cx: x + r, cy: y + height - r, startAngle: Math.PI * 0.5, endAngle: Math.PI },
          ];
          for (const c of corners) {
            for (let s = 0; s <= steps; s++) {
              const angle = c.startAngle + ((c.endAngle - c.startAngle) * s) / steps;
              pts.push({ x: c.cx + Math.cos(angle) * r, y: c.cy + Math.sin(angle) * r });
            }
          }
          rectPoints = pts;
        }
      } else if (obj.type === "ellipse") {
        // Sample ellipse as dense polyline
        const steps = 64;
        const cx = x + width / 2,
          cy = y + height / 2;
        const rx = width / 2,
          ry = height / 2;
        const pts: Array<{ x: number; y: number }> = [];
        for (let s = 0; s < steps; s++) {
          const angle = (2 * Math.PI * s) / steps;
          pts.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
        }
        rectPoints = pts;
      }
      if (rectPoints && rectPoints.length >= 3) {
        const ring: Array<[number, number]> = rectPoints.map((p) => [p.x, p.y]);
        ring.push([ring[0][0], ring[0][1]]); // close
        const offset = offsetRingByDistance(ring, layer.kerfOffset);
        paths.push({
          points: offset.slice(0, -1).map(([px, py]) => ({ x: px, y: py })),
          closed: true,
        });
      }
    }

    const base = {
      id: obj.id,
      objType: obj.type,
      x: obj.transform.x,
      y: obj.transform.y,
      width: obj.transform.width,
      height: obj.transform.height,
      paths,
      cornerRadius: obj.cornerRadius || null,
      rotation: obj.transform.rotation || 0,
      priority: obj.priority ?? 0,
      groupId: obj.groupId,
      layerIndex: obj.layerIndex,
    };

    const scale = obj.powerScale ?? 1.0;

    // Emit fill CutObject (or maskFill/line as determined by effectiveMode)
    const cl = buildCutLayer(layer, scanMotion);
    cl.power *= scale;
    cl.powerMin *= scale;
    if (effectiveMode !== layer.mode) cl.mode = effectiveMode;
    result.push({ ...base, layer: cl });

    // fillLine: also emit a line overlay CutObject for the perimeter cut.
    // Line overlay emits iff there are closed paths (independent of fill success).
    if (layer.mode === "fillLine") {
      const hasClosed = paths.some((p) => p.closed);
      if (hasClosed) {
        const overlayLayer = buildLineOverlayCutLayer(layer);
        overlayLayer.power *= scale;
        overlayLayer.powerMin *= scale;
        result.push({
          ...base,
          id: `${obj.id}_line_overlay`,
          layer: overlayLayer,
        });
      }
    }
  }

  // Drain groupBuf: emit one coalesced maskFill CutObject per fill group.
  // x/y/width/height = union bbox of all contours — the Rust optimizer
  // reads CutObject.x/y/width/height for nearest-neighbor routing (gcode.rs:88),
  // so the union bbox must be correct here, not just in the mask render.
  for (const [, entry] of groupBuf) {
    const { firstObj, layer, paths: coalescedPaths, minX, minY, maxX, maxY } = entry;
    const scale = firstObj.powerScale ?? 1.0;
    const cl = buildCutLayer(layer, scanMotion);
    cl.power *= scale;
    cl.powerMin *= scale;
    // maskFill is internal-only; never persisted to disk (Layer.mode stays "fill"/"fillLine")
    cl.mode = "maskFill";

    const baseCoalesced = {
      id: firstObj.groupId!, // keyed on groupId; uniquely identifies the compound shape
      objType: "path",
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      paths: coalescedPaths,
      cornerRadius: null,
      // rotation: 0 — each child's rotation is already baked into its contour
      // points above. Using firstObj.rotation would double-rotate the first
      // child and mis-rotate every other child.
      rotation: 0,
      priority: firstObj.priority ?? 0,
      groupId: firstObj.groupId,
      layerIndex: firstObj.layerIndex,
    };

    result.push({ ...baseCoalesced, layer: cl });

    // fillLine: after the maskFill, also emit a line overlay CutObject over the
    // coalesced paths. Line emits independent of fill — it is a real perimeter
    // cut the user requested. Skip only when there are no closed paths.
    if (layer.mode === "fillLine") {
      const hasClosed = coalescedPaths.some((p) => p.closed);
      if (hasClosed) {
        const overlayLayer = buildLineOverlayCutLayer(layer);
        overlayLayer.power *= scale;
        overlayLayer.powerMin *= scale;
        result.push({
          ...baseCoalesced,
          id: `${firstObj.groupId!}_line_overlay`,
          layer: overlayLayer,
        });
      }
    }
  }

  // F11: emit info message when locked objects are present in the output
  if (lockedCount > 0) {
    console.info(
      `Note: ${lockedCount} locked object(s) included in G-code — use layer Output toggle to exclude from cut`
    );
  }

  // Orphan warning: objects with unknown layerIndex were clamped to end (emitted last).
  if (orphanIds.length > 0) {
    warnings.push(
      `${orphanIds.length} object(s) have an unknown layer and will be emitted last: ${orphanIds.slice(0, 3).join(", ")}${orphanIds.length > 3 ? "..." : ""}`
    );
  }

  assertNoFillLine(result);
  return { objects: result, warnings, mixedGroupPower };
}

/** Invariant: the Rust engine has no fillLine arm and skips such objects with
 *  only a comment. Every fillLine object must have been lowered to fill/maskFill
 *  plus a line overlay by now; anything left is a loud error, never a silent drop. */
function assertNoFillLine(objects: CutObject[]): void {
  for (const o of objects) {
    if (o.layer.mode === "fillLine") {
      throw new Error(
        `internal: object '${o.id}' (${o.objType}) reached the engine as fillLine; it would be silently skipped`
      );
    }
  }
}

/** Exported for unit testing — do not use in production code outside this module. */
export { toCutObjects as toCutObjectsForTest };
/** Exported for unit testing — do not use in production code outside this module. */
export { assertNoFillLine as assertNoFillLineForTest };

/** Generate image G-code for visible output images, keyed by layer array position.
 *
 *  This replaces the old `generateImageGcode` which emitted ALL images first,
 *  ignoring their layer position. Now each image result is stored under its
 *  layer's position in the layers array so `assembleGcode` can interleave it
 *  correctly with vector fragments.
 *
 *  Preserves Fix 3 (locked images included) and Fix 5 (powerScale) unchanged.
 *
 *  Returns a Map<layerPos, GcodeResult[]> — multiple images can share a layer.
 */
async function generateImageGcodeByLayer(
  layers: Layer[],
  objects: DesignObject[],
  workspaceHeight: number,
  originTop: boolean,
  sValueMax: number,
  scanAccel: number = 0,
  scanMotion: { accelerationMmS2: number; rapidMmMin: number } | null = null
): Promise<{ byLayer: Map<number, GcodeResult[]>; lockedCount: number }> {
  const layerOrder = new Map(layers.map((l, pos) => [l.index, pos]));
  // Flatten groups so images nested inside groups are included with their
  // composed transforms (position, rotation). Without this, only top-level
  // images reached the image pipeline — grouped images silently vanished.
  const flat = flattenObjects(objects);
  const imageObjects = flat.filter((obj) => obj.type === "image" && obj.visible && obj.imageData);

  const byLayer = new Map<number, GcodeResult[]>();
  let lockedCount = 0;

  for (const obj of imageObjects) {
    if (obj.locked) lockedCount++;
    const layer = layers.find((l) => l.index === obj.layerIndex) || layers[0];
    if (!layer.visible || layer.output === false) continue;

    // Orphan images with unknown layerIndex → clamp to end (layers.length)
    const layerPos = layerOrder.has(obj.layerIndex)
      ? layerOrder.get(obj.layerIndex)!
      : layers.length;

    const adj = obj.imageAdjustments || {
      brightness: 0,
      contrast: 0,
      gamma: 1,
      invert: false,
      removeBackground: false,
      bgTolerance: 20,
    };
    // Fix 5: apply per-object powerScale (default 1) to image engraving power
    const powerScale = obj.powerScale ?? 1;

    try {
      const result = await invoke<GcodeResult>("generate_image_gcode", {
        request: {
          imageData: obj.imageData,
          x: obj.transform.x,
          y: obj.transform.y,
          width: obj.transform.width,
          height: obj.transform.height,
          rotation: obj.transform.rotation || 0,
          scaleX: obj.transform.scaleX ?? 1,
          scaleY: obj.transform.scaleY ?? 1,
          power: layer.power * powerScale,
          powerMin: layer.powerMin * powerScale,
          speed: layer.speed,
          passes: layer.passes,
          powerMode: layer.powerMode,
          interval: layer.interval,
          dither: layer.dither,
          overscan: Math.max(
            Number.isFinite(layer.overscan) && layer.overscan >= 0 ? layer.overscan : 0,
            computeOverscan(layer.speed, scanAccel)
          ),
          bidirectional: layer.bidirectional,
          scanningOffset: layer.scanningOffset,
          brightness: adj.brightness,
          contrast: adj.contrast,
          gamma: adj.gamma,
          invert: adj.invert,
          removeBackground: adj.removeBackground ?? false,
          bgTolerance: adj.bgTolerance ?? 20,
          workspaceHeight,
          originTop,
          sValueMax,
          powerCurve: layer.powerCurve?.map((p) => [p.x, p.y] as [number, number]),
          newsprintCellSize: layer.newsprintCellSize,
          newsprintAngle: layer.newsprintAngle,
          ...(scanMotion && { scanMotion }),
        },
      });

      const existing = byLayer.get(layerPos);
      if (existing) {
        existing.push(result);
      } else {
        byLayer.set(layerPos, [result]);
      }
    } catch (e) {
      // Multi-image jobs: which image broke matters — wrap with the object
      // name. cause is set post-construction: the ErrorOptions constructor
      // argument is ES2022, above this project's ES2021 lib target.
      const wrapped = new Error(`Image "${obj.name}": ${e}`);
      (wrapped as Error & { cause?: unknown }).cause = e;
      throw wrapped;
    }
  }

  return { byLayer, lockedCount };
}

/** Sentinel strings emitted by the Rust engines to delimit preamble and footer.
 *
 *  Cross-reference: gcode_gen.rs emits "; KERF:PREAMBLE_END" after the header
 *  block and "; KERF:FOOTER_BEGIN" before the M5/G0/M2 footer.
 *  image_gcode_gen.rs emits "; KERF:PREAMBLE_END" after the preamble block.
 *  Image fragments have no footer sentinel (no M2 emitted from the image engine).
 *
 *  If either engine changes its sentinel strings, update these constants too. */
const SENTINEL_PREAMBLE_END = "; KERF:PREAMBLE_END";
const SENTINEL_FOOTER_BEGIN = "; KERF:FOOTER_BEGIN";

/** Shared line-count helper — avoids duplicating the split("\n").length pattern
 *  across assembleGcode's two return branches. */
function countLines(gcode: string): number {
  return gcode.split("\n").length;
}

/** Strip the engine-emitted preamble and footer from a G-code fragment.
 *
 *  Uses the machine-readable sentinel comments rather than allow-listing prose
 *  strings — so an engine that changes its human-readable labels doesn't
 *  silently break the assembled document.
 *
 *  Strips:
 *    - Everything from the start up to and including the PREAMBLE_END sentinel
 *    - Everything from the FOOTER_BEGIN sentinel to the end (if present)
 *
 *  Image fragments have no FOOTER_BEGIN sentinel, so only preamble is stripped. */
function stripFraming(gcode: string): string {
  const lines = gcode.split("\n");

  // Bounded sentinel search — guards against a body G-code line that
  // coincidentally equals a sentinel string silently eating body content.
  // The Rust engines own these sentinel strings and never emit them in body
  // G-code, but the bounded search makes that contract explicit and cheap.
  //
  // PREAMBLE_END must appear within the first 12 lines of any engine output;
  // FOOTER_BEGIN must appear within the last 8 lines.
  const PREAMBLE_SEARCH_LIMIT = 12;
  const FOOTER_SEARCH_LIMIT = 8;

  // Strip preamble: remove all lines up to and including PREAMBLE_END
  const preambleSearchEnd = Math.min(PREAMBLE_SEARCH_LIMIT, lines.length);
  const preambleEndIdx = lines
    .slice(0, preambleSearchEnd)
    .findIndex((l) => l.trim() === SENTINEL_PREAMBLE_END);
  const bodyStart = preambleEndIdx >= 0 ? preambleEndIdx + 1 : 0;

  // Strip footer: remove FOOTER_BEGIN and everything after.
  // Search only the tail of the file (last FOOTER_SEARCH_LIMIT lines).
  const footerSearchStart = Math.max(0, lines.length - FOOTER_SEARCH_LIMIT);
  const footerRelIdx = lines
    .slice(footerSearchStart)
    .findIndex((l) => l.trim() === SENTINEL_FOOTER_BEGIN);
  const footerBeginIdx = footerRelIdx >= 0 ? footerSearchStart + footerRelIdx : -1;
  const bodyEnd = footerBeginIdx >= 0 ? footerBeginIdx : lines.length;

  return lines.slice(bodyStart, bodyEnd).join("\n");
}

/** Assemble ordered fragments into a single G-code document.
 *
 *  LASER-SAFETY CONTRACT:
 *   - Exactly ONE preamble (G21/G90/M5/G0 X0 Y0) at the document start
 *   - Exactly ONE footer (M5/G0 X0 Y0/M2) at the document end
 *   - Exactly ONE "M5 ; laser off at layer seam" between every pair of fragments
 *   - No mid-stream M2 (fragment footers are stripped before joining)
 *
 *  Each fragment is stripped of its own preamble/footer using sentinel comments
 *  emitted by the Rust engines. This makes the JS↔Rust contract machine-readable
 *  rather than dependent on fragile prose allow-lists. */
function assembleGcode(fragments: GcodeResult[]): GcodeResult {
  if (fragments.length === 0) {
    // Should never happen in normal flow, but be safe
    const gcode =
      "G21 ; mm mode\nG90 ; absolute positioning\nM5 ; laser off\nG0 X0 Y0 ; home\nM5 ; laser off\nG0 X0 Y0 ; return home\nM2 ; program end";
    return {
      gcode,
      moves: [],
      totalDistance: 0,
      cutDistance: 0,
      travelDistance: 0,
      estimatedTimeSecs: 0,
      lineCount: countLines(gcode),
    };
  }

  // Always run the strip-and-assemble path for non-empty fragments.
  // The single-fragment fast path that returned fragments[0] as-is was removed
  // because image-only jobs produce a fragment with no M2 and no return-home —
  // the image engine never emits those. The assemble path ensures every job
  // (including image-only, single-layer) gets exactly one docPreamble + docFooter.

  // Document preamble — emitted exactly once
  const docPreamble = [
    "; Generated by Kerf",
    "G21 ; mm mode",
    "G90 ; absolute positioning",
    "M5 ; laser off",
    "G0 X0 Y0 ; home",
    "",
  ].join("\n");

  // Document footer — emitted exactly once
  const docFooter = ["", "M5 ; laser off", "G0 X0 Y0 ; return home", "M2 ; program end"].join("\n");

  // Strip each fragment's preamble/footer and join with M5 seams
  const bodyParts: string[] = [];
  for (let i = 0; i < fragments.length; i++) {
    const body = stripFraming(fragments[i].gcode);
    if (i === 0) {
      bodyParts.push(body);
    } else {
      // M5 seam between fragments — laser-off between layers
      bodyParts.push("M5 ; laser off at layer seam");
      bodyParts.push(body);
    }
  }

  const gcode = docPreamble + bodyParts.join("\n") + docFooter;

  return {
    gcode,
    moves: fragments.flatMap((f) => f.moves),
    totalDistance: fragments.reduce((s, f) => s + f.totalDistance, 0),
    cutDistance: fragments.reduce((s, f) => s + f.cutDistance, 0),
    travelDistance: fragments.reduce((s, f) => s + f.travelDistance, 0),
    estimatedTimeSecs: fragments.reduce((s, f) => s + f.estimatedTimeSecs, 0),
    lineCount: countLines(gcode),
  };
}

/** Exported for unit testing — do not use in production code outside this module. */
export { stripFraming as stripFramingForTest, assembleGcode as assembleGcodeForTest };

/** Generate G-code from the current design using the Rust backend.
 *
 *  THROWS on engine failure — there is no JS fallback (deleted by decision:
 *  under Tauri the Rust engine is always present, so any failure means the
 *  REAL generator is broken; the old silent fallback lacked lead-in/out, tabs,
 *  perforation, overscan, offsetFill and scan-angle and let users run
 *  materially degraded cuts indefinitely). Callers MUST surface the error
 *  (the single caller, MachinePanel.handleGenerateGcode, logs to console and
 *  sets a status line).
 *
 *  WS2: strict layer-order for ALL operation types.
 *  The old path emitted all images first regardless of layer position.
 *  This path buckets both images and vectors by layer position and emits
 *  them in strict ascending order. Within a tie (image + vector on the same
 *  layer), images emit before the vector fragment. */
export async function generateGcode(
  inputs: GenerationInputs = selectGenerationInputs(useStore.getState()),
  log: GenerationLog = (msg, level) => useStore.getState().addConsoleLine(msg, level)
): Promise<GcodeResult> {
  // Phase 2A: auto-convert text objects to paths before cut-object generation.
  // Walks the full object tree (including group children) so nested text is
  // found and converted — W1 fix: the original loop only walked top-level
  // objects, so grouped text fell through to toCutObjects and was skipped.
  // textObjectToPaths bakes obj.transform into the path points (group-local
  // for grouped text), so converted paths slot into the same position the
  // text occupied and flattenObjects composes group transforms normally.
  const textConvertWarnings: string[] = [];
  async function convertTextInTree(objects: DesignObject[]): Promise<DesignObject[]> {
    const result: DesignObject[] = [];
    for (const obj of objects) {
      if (obj.type === "text" && obj.visible) {
        try {
          const paths = await textObjectToPaths(obj);
          if (paths.length > 0) {
            for (const p of paths) {
              result.push({ ...p, layerIndex: obj.layerIndex });
            }
          } else {
            textConvertWarnings.push(
              `Text object "${obj.name}" produced no paths — empty or whitespace-only text`
            );
          }
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          // Text that should burn is never left out quietly: the job is
          // refused, as it is for a failed picture. Text on a hidden or
          // output-off layer would not burn, so it does not block the job.
          const layer = inputs.layers.find((l) => l.index === obj.layerIndex) || inputs.layers[0];
          if (layer.visible && layer.output !== false) {
            const refusal = new Error(
              `Text "${obj.name}" would be missing from the job because its font failed to load. ` +
                `Choose another font, or turn off output for its layer. (${detail})`
            );
            (refusal as Error & { cause?: unknown }).cause = err;
            throw refusal;
          }
          textConvertWarnings.push(
            `Text object "${obj.name}" could not be converted — font failed to load: ${detail}`
          );
        }
      } else if (obj.type === "group" && obj.children) {
        // Recurse into children, replacing text with paths in-place.
        // The group structure is preserved so flattenObjects still handles
        // groupId stamping and transform composition for non-text children.
        const convertedChildren = await convertTextInTree(obj.children);
        result.push({ ...obj, children: convertedChildren });
      } else {
        result.push(obj);
      }
    }
    return result;
  }
  const preprocessed = await convertTextInTree(inputs.objects);

  // Compute machine acceleration and rapid rate before building CutObjects, so scanMotion
  // can flow through toCutObjects → buildCutLayer → CutLayer.scanMotion on the IPC wire.
  const scanAccel = Math.min(
    Number.isFinite(inputs.grblAccelX) && inputs.grblAccelX > 0 ? inputs.grblAccelX : Infinity,
    Number.isFinite(inputs.grblAccelY) && inputs.grblAccelY > 0 ? inputs.grblAccelY : Infinity
  );
  const scanRapid = Math.min(
    Number.isFinite(inputs.grblMaxFeedRateX) && inputs.grblMaxFeedRateX > 0
      ? inputs.grblMaxFeedRateX
      : Infinity,
    Number.isFinite(inputs.grblMaxFeedRateY) && inputs.grblMaxFeedRateY > 0
      ? inputs.grblMaxFeedRateY
      : Infinity
  );
  const scanMotion =
    Number.isFinite(scanAccel) && scanAccel > 0 && Number.isFinite(scanRapid) && scanRapid > 0
      ? { accelerationMmS2: scanAccel, rapidMmMin: scanRapid }
      : null;

  const {
    objects: cutObjects,
    warnings,
    mixedGroupPower,
  } = toCutObjects(preprocessed, inputs.layers, scanMotion);
  warnings.push(...textConvertWarnings);
  const layerOrder = new Map(inputs.layers.map((l, pos) => [l.index, pos]));

  for (const obj of cutObjects) {
    const m = obj.layer.mode;
    if (m === "fill" || m === "fillLine" || m === "maskFill" || m === "offsetFill") {
      const userOverscan =
        Number.isFinite(obj.layer.overscan) && obj.layer.overscan >= 0 ? obj.layer.overscan : 0;
      obj.layer.overscan = Math.max(userOverscan, computeOverscan(obj.layer.speed, scanAccel));
    }
  }

  // Surface warnings for skipped objects in the console panel
  for (const w of warnings) {
    log(w, "info");
  }
  if (mixedGroupPower) {
    log(
      "Warning: shapes in one filled group have different Power Scale values. " +
        "The whole group burns at the power of its first shape. " +
        "Give them the same Power Scale, or put them in separate groups.",
      "warning"
    );
  }

  // M3 constant-power advisory
  for (const obj of cutObjects) {
    if (obj.layer.powerMode !== "variable") {
      log(
        `Layer uses constant power (M3). Laser will not reduce power during speed changes. Use variable power (M4) unless doing constant-speed through-cuts.`,
        "warning"
      );
      break; // One warning is enough
    }
  }

  // B1: $32=0 warning — connect-time grblLaserMode can go stale (user toggles
  // $32 after connecting, or machine wasn't queried). Fire at job-generation time
  // so it's current. Without $32=1: M4 is a no-op (≡M3), per-row G0 lead-ins
  // may fire the laser during rapids, and dynamic power scaling is completely
  // disabled — all three failures apply to any fill/raster job regardless of
  // power mode. Fires for any job that contains fill/raster layers.
  //
  // W1: the fill/raster gate alone is no longer sufficient. It was defensible
  // while line layers emitted M3, but variable power is now the DEFAULT, so a
  // pure vector-cut job emits M4 — and at $32=0 M4 is a silent no-op. The
  // operator gets exactly the corner over-exposure the M4 default was meant to
  // cure, with nothing in the console. A second, narrower branch covers that.
  //
  // A job of only constant-power line layers still warns about NOTHING here,
  // and that is correct: M3 at $32=0 behaves as the operator asked, and the
  // separate constant-power advisory above already speaks to that case.
  //
  // Laser mode on but no usable $30 is a different fault: none of the above is
  // true then, and every job is affected, because every S value is scaled by it.
  if (!inputs.grblLaserMode && inputs.powerScaleUnread) {
    log(`${POWER_SCALE_TEXT} This job was made for $30=${inputs.grblSValueMax}.`, "warning");
  } else if (!inputs.grblLaserMode) {
    const hasFillLayer = cutObjects.some((obj) => {
      const m = obj.layer.mode;
      return m === "fill" || m === "fillLine" || m === "maskFill" || m === "offsetFill";
    });
    const hasImageLayer = inputs.objects.some(
      (obj) => obj.type === "image" && obj.visible && obj.imageData
    );
    const hasVariableLayer = cutObjects.some((obj) => obj.layer.powerMode === "variable");
    if (hasFillLayer || hasImageLayer) {
      log(
        "GRBL laser mode ($32) is disabled — M4 is a no-op, dynamic power scaling is off, " +
          "and the laser may fire during G0 travel on fill/raster jobs. " +
          "Use the 'Enable Laser Mode' button in the Machine panel, or run $32=1 in the console.",
        "warning"
      );
    } else if (hasVariableLayer) {
      log(
        "GRBL laser mode ($32) is disabled — M4 is a no-op, so dynamic power scaling is off " +
          "and this job's variable-power layers will cut at constant power, over-exposing corners. " +
          "Use the 'Enable Laser Mode' button in the Machine panel, or run $32=1 in the console.",
        "warning"
      );
    }
  }

  for (const w of layerOrderWarnings(preprocessed, inputs.layers)) log(w, "warning");
  for (const w of kerfWarnings(preprocessed, inputs.layers)) log(w, "warning");

  const sValueMax = inputs.grblSValueMax;

  // Step 1: Generate image fragments keyed by layer position
  const { byLayer: imageByLayer, lockedCount: lockedImageCount } = await generateImageGcodeByLayer(
    inputs.layers,
    inputs.objects,
    inputs.workspaceHeight,
    inputs.originTop,
    sValueMax,
    scanAccel,
    scanMotion
  );

  if (lockedImageCount > 0) {
    console.info(
      `Note: ${lockedImageCount} locked image(s) included in G-code — use layer Output toggle to exclude from cut`
    );
  }

  // F6: Warn when images are assigned to non-fill layers (Cut/Score use line-mode
  // speeds that are typically much slower or faster than ideal for engraving).
  // Collect one warning per affected layer; do not auto-route or change settings.
  {
    const flat = flattenObjects(inputs.objects);
    const imageObjects = flat.filter((obj) => obj.type === "image" && obj.visible && obj.imageData);
    const warnedLayers = new Set<number>();
    for (const obj of imageObjects) {
      const layer = inputs.layers.find((l) => l.index === obj.layerIndex) || inputs.layers[0];
      if (!layer.visible || layer.output === false) continue;
      // All fill-family modes (fill, fillLine, maskFill, offsetFill) use engrave-appropriate
      // speeds — only line mode (Cut/Score) warrants a warning.
      if (layer.mode !== "line") continue;
      if (warnedLayers.has(layer.index)) continue;
      warnedLayers.add(layer.index);

      const imageCount = imageObjects.filter((im) => {
        const imLayer = inputs.layers.find((l) => l.index === im.layerIndex) || inputs.layers[0];
        return imLayer.index === layer.index && imLayer.visible && imLayer.output !== false;
      }).length;

      log(
        `${imageCount} image(s) on layer "${layer.name}" (${layer.mode}) will engrave at ` +
          `${layer.speed} mm/min, ${layer.passes} pass(es). ` +
          `Consider using an Engrave/Fill layer or reviewing material settings for image work.`,
        "warning"
      );
    }
  }

  // Step 2: Bucket vector CutObjects by layer position and call generate_gcode
  // once per layer-position group (A4b fill-before-line + NN already run per layer
  // by the Rust engine when it receives the per-layer subset).
  const vectorByLayer = new Map<number, CutObject[]>();
  for (const obj of cutObjects) {
    const idx = obj.layerIndex;
    const pos =
      idx !== undefined && layerOrder.has(idx) ? layerOrder.get(idx)! : inputs.layers.length;
    const existing = vectorByLayer.get(pos);
    if (existing) {
      existing.push(obj);
    } else {
      vectorByLayer.set(pos, [obj]);
    }
  }

  // Step 3: Collect all layer positions that have content
  const allPositions = new Set<number>([...imageByLayer.keys(), ...vectorByLayer.keys()]);
  const sortedPositions = Array.from(allPositions).sort((a, b) => a - b);

  // Step 4: Build ordered fragments list. For each layer position:
  //   - image fragments first (within the position), then vector fragment
  const fragments: GcodeResult[] = [];

  for (const pos of sortedPositions) {
    // Image fragments at this position (in object order — order already preserved)
    const imgFragments = imageByLayer.get(pos);
    if (imgFragments) {
      for (const imgResult of imgFragments) {
        fragments.push(imgResult);
      }
    }

    // Vector fragment at this position
    const vectorObjs = vectorByLayer.get(pos);
    if (vectorObjs && vectorObjs.length > 0) {
      const vectorResult = await invoke<GcodeResult>("generate_gcode", {
        objects: vectorObjs,
        workspaceHeight: inputs.workspaceHeight,
        sValueMax,
        startCorner: inputs.startCorner || "bottomLeft",
        workspaceWidth: inputs.workspaceWidth,
        originTop: inputs.originTop,
      });
      fragments.push(vectorResult);
    }
  }

  // Step 5: Assemble into single document with correct framing and M5 seams
  return assembleGcode(fragments);
}

/** Preview dithered image for a specific image object */
export async function previewImageDither(objectId: string): Promise<PreviewDitherResult> {
  const store = useStore.getState();
  const obj = store.objects.find((o) => o.id === objectId);
  if (!obj || obj.type !== "image" || !obj.imageData) {
    throw new Error("No image object found");
  }
  const layer = store.layers.find((l) => l.index === obj.layerIndex) || store.layers[0];
  const adj = obj.imageAdjustments || {
    brightness: 0,
    contrast: 0,
    gamma: 1,
    invert: false,
    removeBackground: false,
    bgTolerance: 20,
  };

  return invoke<PreviewDitherResult>("preview_image_dither", {
    request: {
      imageData: obj.imageData,
      x: obj.transform.x,
      y: obj.transform.y,
      width: obj.transform.width,
      height: obj.transform.height,
      rotation: obj.transform.rotation || 0,
      scaleX: obj.transform.scaleX ?? 1,
      scaleY: obj.transform.scaleY ?? 1,
      power: layer.power,
      powerMin: layer.powerMin,
      speed: layer.speed,
      passes: layer.passes,
      powerMode: layer.powerMode,
      interval: layer.interval,
      dither: layer.dither,
      overscan: layer.overscan,
      bidirectional: layer.bidirectional,
      scanningOffset: layer.scanningOffset,
      brightness: adj.brightness,
      contrast: adj.contrast,
      gamma: adj.gamma,
      invert: adj.invert,
      removeBackground: adj.removeBackground ?? false,
      bgTolerance: adj.bgTolerance ?? 20,
      workspaceHeight: store.workspaceHeight,
      originTop: store.originTop,
      sValueMax: store.grblSValueMax,
      powerCurve: layer.powerCurve?.map((p) => [p.x, p.y] as [number, number]),
      newsprintCellSize: layer.newsprintCellSize,
      newsprintAngle: layer.newsprintAngle,
    },
  });
}
