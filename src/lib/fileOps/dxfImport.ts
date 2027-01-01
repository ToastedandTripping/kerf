import { useStore, generateId } from "../../app/store";
import type { DesignObject } from "../../app/types";
import { pointsBBox } from "../geometry";
import { MM_PER_INCH } from "../constants";
import {
  countRow,
  importRead,
  type ImportRead,
  type ImportRow,
  type RowChoice,
} from "./importLayers";
import { PREVIEW_INK, showsOnPaper } from "./importPreview";
import {
  CURVE_TOLERANCE,
  compose,
  ellipsePoints,
  placePoint,
  splinePoints,
  stretchOf,
  type Curve,
  type Matrix,
} from "./dxfCurves";

/** Opens the import window on a DXF. Nothing is added until it is accepted. */
export function importDxfDirect(content: string) {
  // App holds the window, and imports this module through it.
  import("../../app/App").then(({ openSvgImport }) => openSvgImport(content)).catch(console.error);
}

/** `null` puts every shape on the active layer. */
export function importDxfRows(content: string, choices: ReadonlyMap<string, RowChoice> | null) {
  importRead(readDxf(content), choices);
}

/** Interpolate arc points between two vertices given a DXF bulge value.
 * Bulge = tan(included_angle / 4). Positive = CCW arc. */
function bulgeToArcPoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bulge: number,
  tolerance: number
): Array<{ x: number; y: number }> {
  if (Math.abs(bulge) < 1e-10) return [{ x: x2, y: y2 }];

  const dx = x2 - x1,
    dy = y2 - y1;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist < 1e-10) return [{ x: x2, y: y2 }];

  // Half-angle from bulge
  const alpha = 4 * Math.atan(bulge); // included angle
  const r = dist / (2 * Math.abs(Math.sin(alpha / 2)));

  // Center of the arc
  const midX = (x1 + x2) / 2,
    midY = (y1 + y2) / 2;
  const d = r * Math.cos(alpha / 2); // distance from midpoint to center
  const perpX = -dy / dist,
    perpY = dx / dist;
  // Sign: positive bulge = CCW = center is to the left of the chord
  const sign = bulge > 0 ? 1 : -1;
  const cX = midX + sign * d * perpX;
  const cY = midY + sign * d * perpY;

  const startAngle = Math.atan2(y1 - cY, x1 - cX);

  let sweep = alpha; // positive bulge = CCW
  if (bulge < 0) sweep = -Math.abs(alpha);

  // Adaptive step count: same chord-deviation formula as svgImport
  const thetaPerSeg = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / r)));
  const steps = Math.max(4, Math.min(360, Math.ceil(Math.abs(sweep) / thetaPerSeg)));

  const result: Array<{ x: number; y: number }> = [];
  for (let s = 1; s <= steps; s++) {
    const t = startAngle + sweep * (s / steps);
    result.push({ x: cX + r * Math.cos(t), y: cY + r * Math.sin(t) });
  }
  return result;
}

type Point = { x: number; y: number };

/** Vertices and their bulges to the points that are cut. LWPOLYLINE and
 *  POLYLINE both come through here. */
function expandPolyline(
  pts: Point[],
  bulges: number[],
  closed: boolean,
  tolerance: number
): Point[] {
  const expanded: Point[] = [pts[0]];
  for (let vi = 0; vi < pts.length - 1; vi++) {
    const [p, q] = [pts[vi], pts[vi + 1]];
    const arcPts = bulgeToArcPoints(p.x, p.y, q.x, q.y, bulges[vi] ?? 0, tolerance);
    expanded.push(...arcPts);
  }
  if (closed && pts.length > 0) {
    const lastBulge = bulges[pts.length - 1] ?? 0;
    const arcPts = bulgeToArcPoints(
      pts[pts.length - 1].x,
      pts[pts.length - 1].y,
      pts[0].x,
      pts[0].y,
      lastBulge,
      tolerance
    );
    // Don't add the closing point (it's the same as pts[0])
    expanded.push(...arcPts.slice(0, -1));
  }
  return expanded;
}

interface Entity {
  type: string;
  pairs: Array<[number, string]>;
}

const last = (entity: Entity, code: number): string | undefined => {
  for (let i = entity.pairs.length - 1; i >= 0; i--) {
    if (entity.pairs[i][0] === code) return entity.pairs[i][1];
  }
  return undefined;
};

const numberAt = (entity: Entity, code: number, fallback: number): number => {
  const value = last(entity, code);
  return value === undefined ? fallback : parseFloat(value);
};

const flagsAt = (entity: Entity, code: number): number => parseInt(last(entity, code) ?? "0") || 0;

/** The entities of the section named on line `start`. `ended` is false for a
 *  file cut short, or one without the section. */
function readSection(lines: string[], start: number): { entities: Entity[]; ended: boolean } {
  const entities: Entity[] = [];
  if (start < 0) return { entities, ended: false };
  for (let i = start + 1; i < lines.length - 1; i += 2) {
    const code = parseInt(lines[i]);
    const value = lines[i + 1];
    if (code !== 0) entities[entities.length - 1]?.pairs.push([code, value]);
    else if (value === "ENDSEC" || value === "EOF") return { entities, ended: true };
    else if (value) entities.push({ type: value, pairs: [] });
  }
  return { entities, ended: false };
}

/** Shapes drawn once and placed by INSERT. */
interface Block {
  /** The point of the block that lands on the insertion point, unscaled. */
  base: Point;
  /** Drawn in another file, which Kerf does not open. */
  external: boolean;
  entities: Entity[];
}

/** The BLOCKS section, by name. DXF names ignore case. */
function readBlocks(lines: string[]): Map<string, Block> {
  const blocks = new Map<string, Block>();
  // A layer may be called BLOCKS too, so the line before has to open a section.
  const start = lines.findIndex(
    (line, i) => line === "BLOCKS" && lines[i - 1] === "2" && lines[i - 2] === "SECTION"
  );
  let open: Block | null = null;
  for (const entity of readSection(lines, start).entities) {
    if (entity.type === "BLOCK") {
      open = {
        base: { x: numberAt(entity, 10, 0), y: numberAt(entity, 20, 0) },
        external: (flagsAt(entity, 70) & (4 | 8)) !== 0,
        entities: [],
      };
      blocks.set((last(entity, 2) ?? "").toLowerCase(), open);
    } else if (entity.type === "ENDBLK") open = null;
    else open?.entities.push(entity);
  }
  return blocks;
}

interface Extents {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The unit scale, and the page in `$EXTMIN` and `$EXTMAX` in millimetres. */
function readHeader(lines: string[]): {
  unitsScale: number;
  unitless: boolean;
  page: Extents | null;
} {
  let unitsScale = 1.0; // default: mm
  let unitless = true;
  const stated: Record<string, number> = {};
  let inHeader = false;
  let variable = "";
  for (let i = 0; i < lines.length - 1; i += 2) {
    const code = parseInt(lines[i]);
    const value = lines[i + 1];
    if (code === 2 && value === "HEADER") inHeader = true;
    else if (!inHeader) continue;
    else if (code === 0 && value === "ENDSEC") break;
    else if (code === 9) variable = value;
    else if (variable === "$INSUNITS" && code === 70) {
      // DXF $INSUNITS: 1=inches, 2=feet, 4=mm, 5=cm, 6=m. Unknown counts as mm.
      const scales: Record<number, number> = {
        1: MM_PER_INCH,
        2: 304.8,
        4: 1.0,
        5: 10.0,
        6: 1000.0,
      };
      const scale: number | undefined = scales[parseInt(value)];
      unitsScale = scale ?? 1.0;
      unitless = scale === undefined;
    } else if ((variable === "$EXTMIN" || variable === "$EXTMAX") && (code === 10 || code === 20)) {
      stated[`${variable}${code}`] = parseFloat(value);
    }
  }
  const raw = [stated["$EXTMIN10"], stated["$EXTMIN20"], stated["$EXTMAX10"], stated["$EXTMAX20"]];
  // An empty drawing states 1e20 and -1e20.
  if (!raw.every((v) => Number.isFinite(v) && Math.abs(v) < 1e19))
    return { unitsScale, unitless, page: null };
  const [minX, minY, maxX, maxY] = raw.map((v) => v * unitsScale);
  const page = maxX > minX && maxY > minY ? { minX, minY, maxX, maxY } : null;
  return { unitsScale, unitless, page };
}

interface DxfLayer {
  colour: number;
  flags: number;
}

/** The LAYER table's records, which come before the entities. */
function readLayerTable(lines: string[]): Map<string, DxfLayer> {
  const table = new Map<string, DxfLayer>();
  let record: Entity | null = null;
  const keep = () => {
    const name = record && last(record, 2);
    if (record && name !== undefined && name !== null) {
      table.set(name.toLowerCase(), { colour: flagsAt(record, 62), flags: flagsAt(record, 70) });
    }
    record = null;
  };
  for (let i = 0; i < lines.length - 1; i += 2) {
    const code = parseInt(lines[i]);
    const value = lines[i + 1];
    if (code === 2 && value === "ENTITIES") break;
    if (code === 0) {
      keep();
      if (value === "LAYER") record = { type: value, pairs: [] };
    } else (record as Entity | null)?.pairs.push([code, value]);
  }
  keep();
  return table;
}

// AutoCAD colour numbers 1 to 9. Others keep their number and take the layer's colour.
const ACI: ReadonlyArray<readonly [string, string]> = [
  ["red", "#ff0000"],
  ["yellow", "#ffff00"],
  ["green", "#00ff00"],
  ["cyan", "#00ffff"],
  ["blue", "#0000ff"],
  ["magenta", "#ff00ff"],
  ["black or white", "#ffffff"],
  ["gray", "#808080"],
  ["light gray", "#c0c0c0"],
];

const colourWord = (colour: number | null): string =>
  colour === null ? "no colour" : (ACI[colour - 1]?.[0] ?? `AutoCAD colour ${colour}`);

const colourHex = (colour: number | null): string | null =>
  colour === null ? null : (ACI[colour - 1]?.[1] ?? null);

/** Which way a shape faces (codes 210, 220, 230), allowing for rounding noise.
 *  LibreCAD writes 0, 0, 0 on a SPLINE: no direction, the same as none stated. */
function facing(entity: Entity): "up" | "down" | "tilted" {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6;
  if (!near(numberAt(entity, 210, 0), 0) || !near(numberAt(entity, 220, 0), 0)) return "tilted";
  const z = numberAt(entity, 230, 1);
  if (near(z, 1) || near(z, 0)) return "up";
  return near(z, -1) ? "down" : "tilted";
}

/** A shape as the file states it, Y still pointing up. */
interface Outline {
  obj: DesignObject;
  name: string | null;
  colour: number | null;
  /** Its layer is switched off or frozen. */
  off: boolean;
  /** Marked invisible on the entity itself. */
  hidden: boolean;
  closed: boolean;
}

type Geometry = Pick<DesignObject, "type" | "transform" | "points" | "closed">;

const box = (x: number, y: number, width: number, height: number) => ({
  x,
  y,
  width,
  height,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
});

/** A path through `points`, mirrored left to right for a shape facing down. */
function pathThrough(points: Point[], closed: boolean, down: boolean): Geometry {
  const faced = down ? points.map((p) => ({ x: -p.x, y: p.y })) : points;
  const bb = pointsBBox(faced);
  return { type: "path", transform: box(bb.x, bb.y, bb.width, bb.height), points: faced, closed };
}

const allFinite = (values: number[]): boolean => values.every(Number.isFinite);

interface Built {
  label: string;
  geometry: Geometry | null;
  closed: boolean;
}

const buildCurve = (label: string, curve: Curve | null): Built => ({
  label,
  geometry: curve && pathThrough(curve.points, curve.closed, false),
  closed: !!curve?.closed,
});

/** Every shape but POLYLINE. Null geometry is a shape Kerf can't read. */
function buildSimple(
  entity: Entity,
  scale: number,
  down: boolean,
  tolerance: number
): Built | null {
  const at = (code: number, fallback = 0) => numberAt(entity, code, fallback) * scale;
  switch (entity.type) {
    case "LINE": {
      // Stored in world coordinates, so the facing direction does not apply.
      const x1 = at(10),
        y1 = at(20),
        x2 = at(11),
        y2 = at(21);
      const geometry: Geometry = {
        type: "line",
        transform: box(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)),
        points: [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ],
      };
      return {
        label: "Line",
        geometry: allFinite([x1, y1, x2, y2]) ? geometry : null,
        closed: false,
      };
    }
    case "CIRCLE": {
      const cx = at(10),
        cy = at(20),
        r = at(40);
      const x = down ? -cx : cx;
      const geometry: Geometry = { type: "ellipse", transform: box(x - r, cy - r, r * 2, r * 2) };
      const ok = allFinite([cx, cy, r]) && r > 0;
      return { label: "Circle", geometry: ok ? geometry : null, closed: true };
    }
    case "ARC": {
      const cx = at(10),
        cy = at(20),
        r = at(40);
      const startAngle = numberAt(entity, 50, 0);
      const endAngle = numberAt(entity, 51, 360);
      if (!allFinite([cx, cy, r, startAngle, endAngle]) || r <= 0 || startAngle === endAngle) {
        return { label: "Arc", geometry: null, closed: false };
      }
      let sweep = endAngle - startAngle;
      if (sweep <= 0) sweep += 360;
      const steps = Math.min(Math.ceil(Math.abs(sweep)), 360);
      const pts: Point[] = [];
      for (let s = 0; s <= steps; s++) {
        const angle = ((startAngle + (sweep * s) / steps) * Math.PI) / 180;
        pts.push({ x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) });
      }
      return { label: "Arc", geometry: pathThrough(pts, false, down), closed: false };
    }
    case "LWPOLYLINE": {
      const pts: Point[] = [];
      const bulges: number[] = [];
      let currentX = 0;
      let pendingBulge = 0;
      for (const [code, value] of entity.pairs) {
        if (code === 10) currentX = parseFloat(value) * scale;
        if (code === 20) {
          // Each X (code 10) + Y (code 20) pair defines a vertex.
          if (pts.length > 0) bulges.push(pendingBulge);
          pendingBulge = 0;
          pts.push({ x: currentX, y: parseFloat(value) * scale });
        }
        if (code === 42) pendingBulge = parseFloat(value); // bulge at current vertex
      }
      // The last vertex's bulge (to the wrap-around first vertex if closed)
      bulges.push(pendingBulge);
      const closed = (flagsAt(entity, 70) & 1) === 1;
      const ok = pts.length >= 2 && allFinite(bulges) && allFinite(pts.flatMap((p) => [p.x, p.y]));
      const geometry = ok
        ? pathThrough(expandPolyline(pts, bulges, closed, tolerance), closed, down)
        : null;
      return { label: "Polyline", geometry, closed };
    }
    case "ELLIPSE": {
      const centre = { x: at(10), y: at(20) };
      const major = { x: at(11), y: at(21) };
      // Stored in world coordinates, so facing down turns the direction of
      // travel round and moves nothing.
      const across = numberAt(entity, 40, NaN) * (down ? -1 : 1);
      const minor = { x: -major.y * across, y: major.x * across };
      const start = numberAt(entity, 41, 0);
      const end = numberAt(entity, 42, 2 * Math.PI);
      const shape = { centre, major, minor, start, end };
      return buildCurve("Ellipse", ellipsePoints(shape, tolerance));
    }
    case "SPLINE": {
      // World coordinates as well, so facing down changes nothing at all.
      const control: Point[] = [];
      const knots: number[] = [];
      const weights: number[] = [];
      for (const [code, value] of entity.pairs) {
        if (code === 10) control.push({ x: parseFloat(value) * scale, y: NaN });
        else if (code === 20 && control.length > 0) {
          control[control.length - 1].y = parseFloat(value) * scale;
        } else if (code === 40) knots.push(parseFloat(value));
        else if (code === 41) weights.push(parseFloat(value));
      }
      const degree = numberAt(entity, 71, NaN);
      const statedClosed = (flagsAt(entity, 70) & 1) === 1;
      const shape = { degree, knots, control, weights, statedClosed };
      return buildCurve("Spline", splinePoints(shape, tolerance));
    }
    default:
      return null;
  }
}

/** A POLYLINE from its own flags and the VERTEX entities after it. The 10/20
 *  pair on the POLYLINE itself is a placeholder. */
function buildPolyline(
  entity: Entity,
  vertices: Entity[],
  scale: number,
  down: boolean,
  tolerance: number
): Built {
  const flags = flagsAt(entity, 70);
  const closed = (flags & 1) === 1;
  // Flag 16 marks a spline's frame: a control point, not part of the curve.
  const real = vertices.filter((v) => (flagsAt(v, 70) & 16) === 0);
  const pts = real.map((v) => ({
    x: numberAt(v, 10, 0) * scale,
    y: numberAt(v, 20, 0) * scale,
  }));
  const bulges = real.map((v) => numberAt(v, 42, 0));
  const ok = pts.length >= 2 && allFinite(bulges) && allFinite(pts.flatMap((p) => [p.x, p.y]));
  // A 3D polyline (flag 8) is stored in world coordinates, like a line.
  const mirrored = down && (flags & 8) === 0;
  const geometry = ok
    ? pathThrough(expandPolyline(pts, bulges, closed, tolerance), closed, mirrored)
    : null;
  return { label: "Polyline", geometry, closed };
}

const FACES = new Set(["CIRCLE", "ARC", "LWPOLYLINE", "POLYLINE", "ELLIPSE", "SPLINE"]);

interface DxfShapes {
  outlines: Outline[];
  leftOut: Map<string, number>;
  /** The drawing uses POLYLINE, in a block or out of one. */
  hasPolyline: boolean;
}

/** What the shapes of a block take from the INSERT that places it. */
interface Placing {
  matrix: Matrix;
  /** For shapes on layer 0, which means the INSERT's own layer. */
  layerName: string;
  /** For shapes coloured "by block". */
  colour: number;
  /** A frozen layer hides the whole block. A layer that is only switched off
   *  hides just the shapes that take it. */
  frozen: boolean;
  hidden: boolean;
  /** The blocks this one sits in, itself included. */
  chain: Block[];
}

const MAX_BLOCK_DEPTH = 16;
const MAX_BLOCK_SHAPES = 20000;

/** Blocks that can't all be drawn. Part of a drawing is worse than none, so
 *  nothing is imported. The window says "Left out: 1 drawing, because" and then
 *  the message. */
class BlocksRefused extends Error {}

/** Where an INSERT puts its block, once for each row and column. */
function* insertPlaces(
  insert: Entity,
  block: Block,
  scale: number,
  down: boolean
): Generator<Matrix> {
  const sx = numberAt(insert, 41, 1);
  const sy = numberAt(insert, 42, 1);
  const turn = (numberAt(insert, 50, 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const at = { x: numberAt(insert, 10, 0) * scale, y: numberAt(insert, 20, 0) * scale };
  const base = { x: block.base.x * scale, y: block.base.y * scale };
  const stepX = numberAt(insert, 44, 0) * scale;
  const stepY = numberAt(insert, 45, 0) * scale;
  const own = { a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy, e: 0, f: 0 };
  const from = placePoint(own, base);
  // Facing down mirrors left to right, the insertion point included.
  const side = down ? -1 : 1;
  const columns = Math.max(1, flagsAt(insert, 70));
  const rows = Math.max(1, flagsAt(insert, 71));
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      // The rows and columns turn with the block but do not grow with it.
      const dx = column * stepX;
      const dy = row * stepY;
      const e = at.x + cos * dx - sin * dy - from.x;
      const f = at.y + sin * dx + cos * dy - from.y;
      yield { ...own, a: side * own.a, c: side * own.c, e: side * e, f };
    }
  }
}

/** A shape where its block puts it. Null when nothing is left of it. */
function placeGeometry(geometry: Geometry, matrix: Matrix): Geometry | null {
  const { type, transform: t, points, closed } = geometry;
  if (points) {
    const placed = points.map((p) => placePoint(matrix, p));
    const bb = pointsBBox(placed);
    return {
      type,
      transform: box(bb.x, bb.y, bb.width, bb.height),
      points: placed,
      ...(closed === undefined ? {} : { closed }),
    };
  }
  // A CIRCLE, which stays one unless it is stretched more one way.
  const radius = t.width / 2;
  const centre = placePoint(matrix, { x: t.x + radius, y: t.y + radius });
  const { most, round } = stretchOf(matrix);
  if (round) {
    const r = radius * most;
    return { type, transform: box(centre.x - r, centre.y - r, r * 2, r * 2) };
  }
  const shape = {
    centre,
    major: { x: matrix.a * radius, y: matrix.b * radius },
    minor: { x: matrix.c * radius, y: matrix.d * radius },
    start: 0,
    end: 2 * Math.PI,
  };
  const curve = ellipsePoints(shape, CURVE_TOLERANCE);
  return curve && pathThrough(curve.points, true, false);
}

function readOutlines(
  drawing: Entity[],
  blocks: Map<string, Block>,
  table: Map<string, DxfLayer>,
  scale: number
): DxfShapes {
  const outlines: Outline[] = [];
  const leftOut = new Map<string, number>();
  const leave = (kind: string) => leftOut.set(kind, (leftOut.get(kind) ?? 0) + 1);
  let hasPolyline = false;
  let fromBlocks = 0;

  const walk = (entities: Entity[], within: Placing | null) => {
    // A curve is read finer where its block is drawn larger.
    const tolerance = CURVE_TOLERANCE / (within ? stretchOf(within.matrix).most : 1);
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i];
      if (within && ++fromBlocks > MAX_BLOCK_SHAPES) {
        throw new BlocksRefused("its blocks draw too many shapes");
      }
      const vertices: Entity[] = [];
      if (entity.type === "POLYLINE") {
        hasPolyline = true;
        // Without SEQEND this stops at the first entity that is not a VERTEX.
        while (entities[i + 1]?.type === "VERTEX") vertices.push(entities[++i]);
        if (entities[i + 1]?.type === "SEQEND") i++;
        if (flagsAt(entity, 70) & (16 | 64)) {
          leave("mesh");
          continue;
        }
      }
      // A terminator draws nothing.
      if (entity.type === "SEQEND") continue;

      const ownLayer = last(entity, 8) ?? "0";
      const layerName = within && ownLayer === "0" ? within.layerName : ownLayer;
      // DXF names ignore case.
      const layer = table.get(layerName.toLowerCase());
      const own = flagsAt(entity, 62);
      const byBlock = within !== null && own === 0 && last(entity, 62) !== undefined;
      // 256 means "by layer", and so does nothing. 0 means "by block", or by
      // layer outside one. A layer's colour is negative when it is switched off.
      const stated = own && own !== 256 ? own : (layer?.colour ?? 0);
      const colour = byBlock ? within.colour : Math.abs(stated);
      const frozen = !!within?.frozen || (!!layer && (layer.flags & 1) === 1);
      const hidden = !!within?.hidden || flagsAt(entity, 60) === 1;

      if (entity.type === "INSERT") {
        const block = blocks.get((last(entity, 2) ?? "").toLowerCase());
        const face = facing(entity);
        // A title block belongs to the printed sheet, which has coordinates of
        // its own. Placed in the drawing it would land on the part.
        if (!within && flagsAt(entity, 67) === 1) leave("INSERT on the printed sheet");
        // A block in another file, or in none.
        else if (!block || block.external) leave("INSERT");
        else if (face === "tilted") leave("tilted");
        else {
          const chain = [...(within?.chain ?? []), block];
          if (within?.chain.includes(block)) {
            throw new BlocksRefused("a block in it contains itself");
          }
          if (chain.length > MAX_BLOCK_DEPTH) {
            throw new BlocksRefused("its blocks sit too deep inside each other");
          }
          if (block.entities.length === 0) continue;
          for (const place of insertPlaces(entity, block, scale, face === "down")) {
            const matrix = within ? compose(within.matrix, place) : place;
            // Squashed flat, or with numbers that make no place.
            const area = matrix.a * matrix.d - matrix.b * matrix.c;
            if (area === 0 || !allFinite(Object.values(matrix))) {
              leave("unreadable");
              break;
            }
            walk(block.entities, { matrix, layerName, colour, frozen, hidden, chain });
          }
        }
        continue;
      }

      const face = FACES.has(entity.type) ? facing(entity) : "up";
      const built =
        entity.type === "POLYLINE"
          ? buildPolyline(entity, vertices, scale, face === "down", tolerance)
          : buildSimple(entity, scale, face === "down", tolerance);
      if (!built) {
        leave(entity.type);
        continue;
      }
      if (face === "tilted") {
        leave("tilted");
        continue;
      }
      const geometry =
        within && built.geometry ? placeGeometry(built.geometry, within.matrix) : built.geometry;
      if (!geometry) {
        leave("unreadable");
        continue;
      }

      outlines.push({
        obj: {
          id: generateId(),
          name: `DXF ${built.label} ${outlines.length + 1}`,
          layerIndex: 0,
          visible: true,
          locked: false,
          fill: null,
          stroke: "",
          strokeWidth: 1,
          opacity: 1,
          ...geometry,
        },
        name: layerName === "0" ? null : layerName,
        colour: colour || null,
        off: frozen || (!!layer && layer.colour < 0),
        hidden,
        closed: built.closed,
      });
    }
  };
  walk(drawing, null);
  return { outlines, leftOut, hasPolyline };
}

/** The rectangle around every object. A loop, so a very large file cannot
 *  overflow an argument list. */
function around(objects: DesignObject[]): Extents {
  const all = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { transform: t } of objects) {
    all.minX = Math.min(all.minX, t.x);
    all.minY = Math.min(all.minY, t.y);
    all.maxX = Math.max(all.maxX, t.x + t.width);
    all.maxY = Math.max(all.maxY, t.y + t.height);
  }
  return all;
}

const sizeOf = (box: Extents) => ({ width: box.maxX - box.minX, height: box.maxY - box.minY });

/** The page holds every shape, to 0.01 mm. */
const encloses = (page: Extents, { transform: t }: DesignObject): boolean =>
  t.x >= page.minX - 0.01 &&
  t.y >= page.minY - 0.01 &&
  t.x + t.width <= page.maxX + 0.01 &&
  t.y + t.height <= page.maxY + 0.01;

/**
 * DXF is Y-up and the screen is Y-down, so everything is mirrored. A file that
 * uses POLYLINE is mirrored about its stated page, when the page holds every
 * shape. Other files are mirrored about the shapes themselves. It is worked out
 * over every shape, before any row can be left out. Returns the page when the
 * mirror used it: only then do the shapes sit on it as the file drew them.
 */
function flipUp(outlines: Outline[], page: Extents | null, hasPolyline: boolean): Extents | null {
  if (outlines.length === 0) return null;
  const objects = outlines.map((o) => o.obj);
  let { minY, maxY } = around(objects);
  const used = hasPolyline && page && objects.every((o) => encloses(page, o)) ? page : null;
  if (used) ({ minY, maxY } = used);
  const flipY = (y: number) => maxY - (y - minY);

  for (const obj of objects) {
    if (obj.points) {
      const flipped = obj.points.map((p) => ({ ...p, y: flipY(p.y) }));
      obj.points = flipped;
      // Recompute transform bbox from points
      const bb = pointsBBox(flipped);
      obj.transform = { ...obj.transform, x: bb.x, y: bb.y, width: bb.width, height: bb.height };
    } else {
      // Ellipse: flip the Y extent
      const t = obj.transform;
      obj.transform = { ...t, y: flipY(t.y + t.height) };
    }
  }
  return used;
}

/**
 * A picture of the parsed shapes, built from numbers only. Each is drawn in
 * its row's colour, or in ink where that colour would not show on the paper.
 */
function previewSvg(outlines: ReadonlyArray<Pick<Outline, "obj" | "colour">>): string | null {
  if (outlines.length === 0) return null;
  const objects = outlines.map((outline) => outline.obj);
  const { minX, minY, maxX, maxY } = around(objects);
  const width = maxX - minX;
  const height = maxY - minY;
  const pad = Math.max(width, height) * 0.02 || 1;
  const n = (v: number) => Math.round(v * 1000) / 1000;
  const shapes = outlines.map(({ obj: o, colour }) => {
    const hex = colourHex(colour);
    const own = hex && showsOnPaper(hex) ? ` stroke="${hex}"` : "";
    const line = `vector-effect="non-scaling-stroke"${own}`;
    const t = o.transform;
    if (!o.points) {
      return `<ellipse cx="${n(t.x + t.width / 2)}" cy="${n(t.y + t.height / 2)}" rx="${n(t.width / 2)}" ry="${n(t.height / 2)}" ${line}/>`;
    }
    const d = o.points.map((p) => `${n(p.x)} ${n(p.y)}`).join("L");
    return `<path d="M${d}${o.closed ? "Z" : ""}" ${line}/>`;
  });
  const view = [minX - pad, minY - pad, width + 2 * pad, height + 2 * pad].map(n).join(" ");
  // Ink for any shape with no colour of its own.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}"><g fill="none" stroke="${PREVIEW_INK}">${shapes.join("")}</g></svg>`;
}

const damagedDxf = (): ImportRead => ({
  format: "DXF",
  damaged: true,
  rows: [],
  leftOut: new Map(),
  clipped: 0,
  page: null,
  frame: null,
  fonts: [],
  preview: null,
  build: () => [],
});

/** Parses once. The rows count exactly what `build` will make. */
export function readDxf(content: string): ImportRead {
  try {
    return readDxfText(content);
  } catch (error) {
    if (error instanceof BlocksRefused) {
      const leftOut = new Map([[`drawing, because ${error.message}`, 1]]);
      return { ...damagedDxf(), damaged: false, leftOut };
    }
    // A file this cannot walk must not take the window down with it.
    console.error(error);
    return damagedDxf();
  }
}

function readDxfText(content: string): ImportRead {
  const all = content.split("\n").map((l) => l.trim());
  // Blank lines before the first group code go, once, so the units, the layer
  // table and the shapes are all read from the same pairs.
  const start = all.findIndex((l) => l !== "");
  const lines = all.slice(Math.max(0, start));
  const section = lines.findIndex((line, i) => line === "ENTITIES" && lines[i - 1] === "2");
  const { entities, ended } = readSection(lines, section);
  if (!ended) return damagedDxf();

  const { unitsScale, unitless, page } = readHeader(lines);
  const { outlines, leftOut, hasPolyline } = readOutlines(
    entities,
    readBlocks(lines),
    readLayerTable(lines),
    unitsScale
  );
  const mirror = flipUp(outlines, page, hasPolyline);

  const rows = new Map<string, ImportRow>();
  const kept: Array<{ outline: Outline; key: string }> = [];
  for (const outline of outlines) {
    if (outline.hidden) {
      leftOut.set("hidden", (leftOut.get("hidden") ?? 0) + 1);
      continue;
    }
    const { name, colour, closed, off } = outline;
    const key = JSON.stringify([name, colour, closed, off]);
    const noun = closed ? "outline" : "open line";
    countRow(
      rows,
      {
        key,
        name,
        // A DXF shape is an outline: the format states no fill.
        stroked: true,
        fill: "unstated",
        closed,
        background: false,
        fillsAlone: true,
        off,
        label: `${colourWord(colour)} ${noun}${off ? ", off in the file" : ""}`,
        swatch: colourHex(colour),
      },
      outline.obj
    );
    kept.push({ outline, key });
  }

  return {
    format: "DXF",
    damaged: false,
    rows: Array.from(rows.values()),
    leftOut,
    clipped: 0,
    page: page && sizeOf(page),
    frame: mirror && { x: mirror.minX, y: mirror.minY, ...sizeOf(mirror) },
    fonts: [],
    unitless,
    preview: previewSvg(kept.map((k) => k.outline)),
    build(choices) {
      const { activeLayerIndex, layers } = useStore.getState();
      // A row still waiting for a layer never falls back to the active one.
      if (choices && Array.from(rows.keys()).some((key) => (choices.get(key) ?? null) === null)) {
        return [];
      }
      const objects: DesignObject[] = [];
      for (const { outline, key } of kept) {
        const choice = choices ? choices.get(key) : activeLayerIndex;
        if (typeof choice !== "number") continue;
        const { obj } = outline;
        objects.push({
          ...obj,
          id: generateId(),
          layerIndex: choice,
          stroke: colourHex(outline.colour) ?? layers[choice]?.color ?? "#4a90e2",
          transform: { ...obj.transform },
          points: obj.points?.map((p) => ({ ...p })),
        });
      }
      return objects;
    },
  };
}
