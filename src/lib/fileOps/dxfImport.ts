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
  bulge: number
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
  const tolerance = 0.05;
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
function expandPolyline(pts: Point[], bulges: number[], closed: boolean): Point[] {
  const expanded: Point[] = [pts[0]];
  for (let vi = 0; vi < pts.length - 1; vi++) {
    const b = bulges[vi] ?? 0;
    const arcPts = bulgeToArcPoints(pts[vi].x, pts[vi].y, pts[vi + 1].x, pts[vi + 1].y, b);
    expanded.push(...arcPts);
  }
  if (closed && pts.length > 0) {
    const lastBulge = bulges[pts.length - 1] ?? 0;
    const arcPts = bulgeToArcPoints(
      pts[pts.length - 1].x,
      pts[pts.length - 1].y,
      pts[0].x,
      pts[0].y,
      lastBulge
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

/** The entities of the ENTITIES section. `ended` is false for a file cut short. */
function readEntities(lines: string[]): { entities: Entity[]; ended: boolean } {
  const entities: Entity[] = [];
  const start = lines.findIndex((line, i) => line === "ENTITIES" && lines[i - 1] === "2");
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

/** Which way a shape faces (codes 210, 220, 230), allowing for rounding noise. */
function facing(entity: Entity): "up" | "down" | "tilted" {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6;
  if (!near(numberAt(entity, 210, 0), 0) || !near(numberAt(entity, 220, 0), 0)) return "tilted";
  const z = numberAt(entity, 230, 1);
  if (near(z, 1)) return "up";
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

/** LINE, CIRCLE, ARC and LWPOLYLINE. Null geometry is a shape Kerf can't read. */
function buildSimple(entity: Entity, scale: number, down: boolean): Built | null {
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
      const geometry = ok ? pathThrough(expandPolyline(pts, bulges, closed), closed, down) : null;
      return { label: "Polyline", geometry, closed };
    }
    default:
      return null;
  }
}

/** A POLYLINE from its own flags and the VERTEX entities after it. The 10/20
 *  pair on the POLYLINE itself is a placeholder. */
function buildPolyline(entity: Entity, vertices: Entity[], scale: number, down: boolean): Built {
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
  const geometry = ok ? pathThrough(expandPolyline(pts, bulges, closed), closed, mirrored) : null;
  return { label: "Polyline", geometry, closed };
}

const FACES = new Set(["CIRCLE", "ARC", "LWPOLYLINE", "POLYLINE"]);

interface DxfShapes {
  outlines: Outline[];
  leftOut: Map<string, number>;
}

function readOutlines(entities: Entity[], table: Map<string, DxfLayer>, scale: number): DxfShapes {
  const outlines: Outline[] = [];
  const leftOut = new Map<string, number>();
  const leave = (kind: string) => leftOut.set(kind, (leftOut.get(kind) ?? 0) + 1);

  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i];
    const vertices: Entity[] = [];
    if (entity.type === "POLYLINE") {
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

    const face = FACES.has(entity.type) ? facing(entity) : "up";
    const built =
      entity.type === "POLYLINE"
        ? buildPolyline(entity, vertices, scale, face === "down")
        : buildSimple(entity, scale, face === "down");
    if (!built) {
      leave(entity.type);
      continue;
    }
    if (face === "tilted") {
      leave("tilted");
      continue;
    }
    if (!built.geometry) {
      leave("unreadable");
      continue;
    }

    const layerName = last(entity, 8) ?? "0";
    // DXF names ignore case.
    const layer = table.get(layerName.toLowerCase());
    const own = flagsAt(entity, 62);
    // 256 means "by layer", and so does 0 or nothing. A layer's colour is
    // negative when the layer is switched off.
    const stated = own && own !== 256 ? own : (layer?.colour ?? 0);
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
        ...built.geometry,
      },
      name: layerName === "0" ? null : layerName,
      colour: Math.abs(stated) || null,
      off: !!layer && (layer.colour < 0 || (layer.flags & 1) === 1),
      hidden: flagsAt(entity, 60) === 1,
      closed: built.closed,
    });
  }
  return { outlines, leftOut };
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
 * over every shape, before any row can be left out.
 */
function flipUp(outlines: Outline[], page: Extents | null, hasPolyline: boolean): void {
  if (outlines.length === 0) return;
  const objects = outlines.map((o) => o.obj);
  let { minY, maxY } = around(objects);
  if (hasPolyline && page && objects.every((o) => encloses(page, o))) {
    ({ minY, maxY } = page);
  }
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
  fonts: [],
  preview: null,
  build: () => [],
});

/** Parses once. The rows count exactly what `build` will make. */
export function readDxf(content: string): ImportRead {
  try {
    return readDxfText(content);
  } catch (error) {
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
  const { entities, ended } = readEntities(lines);
  if (!ended) return damagedDxf();

  const { unitsScale, unitless, page } = readHeader(lines);
  const { outlines, leftOut } = readOutlines(entities, readLayerTable(lines), unitsScale);
  flipUp(
    outlines,
    page,
    entities.some((e) => e.type === "POLYLINE")
  );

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
    page: page ? { width: page.maxX - page.minX, height: page.maxY - page.minY } : null,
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
