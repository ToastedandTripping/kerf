/**
 * Kerf as a person sets it: which side of the line the beam runs on, and the
 * full width of the cut it leaves.
 *
 * A layer stores one number, `kerfOffset`, in mm for each edge: plus moves the
 * outline outward, minus inward, 0 leaves it alone. Doubling and halving are
 * exact in binary, so a stored number shown and stored again never changes.
 */
import { offsetRingByDistance } from "./geometry";

export type KerfSide = "outside" | "inside" | "off";

export function kerfSide(offset: number): KerfSide {
  if (offset > 0) return "outside";
  if (offset < 0) return "inside";
  return "off";
}

/** The full measured width behind a stored offset. */
export function kerfWidth(offset: number): number {
  return Math.abs(offset) * 2;
}

/** The number to store. Off, or no width yet, is always 0 and never -0. */
export function kerfOffsetFrom(side: KerfSide, width: number): number {
  if (side === "off" || !(width > 0)) return 0;
  const edge = width / 2;
  return side === "inside" ? -edge : edge;
}

interface Point {
  x: number;
  y: number;
}

/** The outer corners of a set of points, in order round the outside. */
function hull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (from: Point[]) => {
    const out: Point[] = [];
    for (const p of from) {
      while (out.length >= 2) {
        const a = out[out.length - 2];
        const b = out[out.length - 1];
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** The narrowest gap a shape fits through, whichever way it is turned, so a
 *  thin slot drawn at an angle measures the same as one drawn straight. */
export function narrowestWidth(points: readonly Point[]): number {
  const corners = hull(points);
  if (corners.length < 3) return 0;
  let narrowest = Infinity;
  // The narrowest way through always lies flat against one outer edge.
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length === 0) continue;
    let across = 0;
    for (const p of corners) {
      const d = Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / length;
      if (d > across) across = d;
    }
    if (across < narrowest) narrowest = across;
  }
  return narrowest;
}

/** Under half of the 0.001 mm that G-code is written in. */
const NOISE_MM = 0.0005;

/** The engine writes no burning move shorter than this on both axes
 *  (MIN_G1_AXIS_MM in gcode_gen.rs). */
const SHORTEST_BURN_MM = 0.0125;

/** Whether the engine burns any of an outline, or finds every move too short. */
function burns(outline: ReadonlyArray<[number, number]>): boolean {
  const written = (n: number) => Number(n.toFixed(3));
  const [x, y] = outline[0].map(written);
  return outline.some(
    (p) =>
      Math.abs(written(p[0]) - x) >= SHORTEST_BURN_MM ||
      Math.abs(written(p[1]) - y) >= SHORTEST_BURN_MM
  );
}

/** Both side lengths of a rectangle, turned or not, or null for anything else. */
function rectangleSides(points: readonly Point[]): [number, number] | null {
  if (points.length !== 4) return null;
  const sides = points.map((p, i) => {
    const next = points[(i + 1) % 4];
    return { x: next.x - p.x, y: next.y - p.y };
  });
  const square = sides.every((a, i) => {
    const b = sides[(i + 1) % 4];
    return Math.abs(a.x * b.x + a.y * b.y) <= 1e-6 * Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y);
  });
  return square ? [Math.hypot(sides[0].x, sides[0].y), Math.hypot(sides[1].x, sides[1].y)] : null;
}

/** How a shape misses its drawn size when its edges move inward:
 *  - "uncut": what is left of the outline is too short for the engine to burn.
 *  - "crossed": a rectangle whose long edges passed each other. They are cut
 *    `apart` mm apart, so a cut as wide as the kerf leaves `opening` mm.
 *  - "wider": narrower than the kerf, so any cut is wider than it, but by an
 *    amount that cannot be given exactly. */
export type KerfMiss =
  | { kind: "uncut" }
  | { kind: "crossed"; drawn: number; apart: number; opening: number }
  | { kind: "wider" };

/** Null when moving inward by the stored offset gives the size drawn, as it
 *  does for a slot exactly as wide as the kerf, and for Outside and Off. */
export function kerfMiss(points: readonly Point[], offset: number): KerfMiss | null {
  if (!(offset < 0)) return null;
  const ring = points.map((p): [number, number] => [p.x, p.y]);
  ring.push([ring[0][0], ring[0][1]]);
  if (!burns(offsetRingByDistance(ring, offset))) return { kind: "uncut" };
  const kerf = kerfWidth(offset);
  const drawn = narrowestWidth(points);
  const apart = kerf - drawn;
  if (apart <= NOISE_MM) return null;
  // A side the engine leaves out would make the numbers below untrue.
  const exact = rectangleSides(points)?.every((s) => Math.abs(kerf - s) >= SHORTEST_BURN_MM);
  return exact ? { kind: "crossed", drawn, apart, opening: kerf + apart } : { kind: "wider" };
}
