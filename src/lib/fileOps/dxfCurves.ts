/**
 * The curves a DXF states by formula, as the points that are cut, and the
 * placing of a block's shapes. Numbers only: dxfImport.ts reads the file.
 */
type Point = { x: number; y: number };

/** How far a cut line may stray from the true curve, in millimetres. */
export const CURVE_TOLERANCE = 0.05;

/** Ends nearer than this part of the tolerance, 0.01 mm once placed, are one
 *  point. A block's tolerance allows for its scale, so this does as well. */
const MEET = 0.2;

/** Points along a curve. A closed one does not repeat its first point. */
export interface Curve {
  points: Point[];
  closed: boolean;
}

const TURN = 2 * Math.PI;

/** x' = a x + c y + e, y' = b x + d y + f. */
export interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** `inner` first, then `outer`. */
export const compose = (outer: Matrix, inner: Matrix): Matrix => ({
  a: outer.a * inner.a + outer.c * inner.b,
  b: outer.b * inner.a + outer.d * inner.b,
  c: outer.a * inner.c + outer.c * inner.d,
  d: outer.b * inner.c + outer.d * inner.d,
  e: outer.a * inner.e + outer.c * inner.f + outer.e,
  f: outer.b * inner.e + outer.d * inner.f + outer.f,
});

export const placePoint = (m: Matrix, p: Point): Point => ({
  x: m.a * p.x + m.c * p.y + m.e,
  y: m.b * p.x + m.d * p.y + m.f,
});

/** The most any length grows, and whether a circle is still a circle. */
export function stretchOf(m: Matrix): { most: number; round: boolean } {
  const sum = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
  const uneven = Math.hypot(
    m.a * m.a + m.b * m.b - m.c * m.c - m.d * m.d,
    2 * (m.a * m.c + m.b * m.d)
  );
  return { most: Math.sqrt((sum + uneven) / 2), round: uneven <= sum * 1e-6 };
}

export interface EllipseShape {
  centre: Point;
  /** From the centre to the outline, at 0 and at a quarter turn. */
  major: Point;
  minor: Point;
  /** Radians, counted from `major` towards `minor`. */
  start: number;
  end: number;
}

/** Null for an ellipse that draws nothing. */
export function ellipsePoints(shape: EllipseShape, tolerance: number): Curve | null {
  const { centre, major, minor, start, end } = shape;
  // The true long half, also when a skewed block leaves the two off square.
  const reach = stretchOf({ a: major.x, b: major.y, c: minor.x, d: minor.y, e: 0, f: 0 }).most;
  if (![centre.x, centre.y, reach, start, end].every(Number.isFinite)) return null;
  if (Math.abs(major.x * minor.y - major.y * minor.x) === 0 || start === end) return null;
  let sweep = end - start;
  if (sweep <= 0) sweep += TURN * (Math.floor(-sweep / TURN) + 1);
  // A whole turn is often written with its last digits cut off.
  const closed = sweep >= TURN - 5e-4;
  if (closed) sweep = TURN;
  // No chord strays further than it would on a circle as wide as the long axis.
  const perStep = 2 * Math.acos(Math.max(-1, 1 - tolerance / reach));
  const least = Math.ceil((8 * sweep) / TURN);
  const steps = Math.min(4096, Math.max(least, Math.ceil(sweep / perStep)));
  const points: Point[] = [];
  for (let s = 0; s <= (closed ? steps - 1 : steps); s++) {
    const t = start + (sweep * s) / steps;
    const along = Math.cos(t);
    const across = Math.sin(t);
    points.push({
      x: centre.x + along * major.x + across * minor.x,
      y: centre.y + along * major.y + across * minor.y,
    });
  }
  return { points, closed };
}

export interface SplineShape {
  degree: number;
  knots: number[];
  control: Point[];
  /** One for each control point, or none at all. */
  weights: number[];
  /** The file calls the curve closed. */
  statedClosed: boolean;
}

/** x and y multiplied by the weight, then the weight. */
type Weighted = readonly [number, number, number];

const between = (p: Weighted, q: Weighted, t: number): Weighted => [
  p[0] + (q[0] - p[0]) * t,
  p[1] + (q[1] - p[1]) * t,
  p[2] + (q[2] - p[2]) * t,
];

const flat = (p: Weighted): Point => ({ x: p[0] / p[2], y: p[1] / p[2] });

function distanceToChord(p: Point, from: Point, to: Point): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = dx * dx + dy * dy;
  const t = length ? ((p.x - from.x) * dx + (p.y - from.y) * dy) / length : 0;
  const near = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - from.x - near * dx, p.y - from.y - near * dy);
}

/**
 * Adds the points after the first of one Bezier piece. A piece never leaves
 * the hull of its control points, so it is flat enough once they all lie
 * within `tolerance` of its chord.
 */
function flatten(piece: Weighted[], tolerance: number, depth: number, out: Point[]): void {
  const points = piece.map(flat);
  const from = points[0];
  const to = points[points.length - 1];
  if (depth === 0 || points.every((p) => distanceToChord(p, from, to) <= tolerance)) {
    out.push(to);
    return;
  }
  const left: Weighted[] = [];
  const right: Weighted[] = [];
  let row = piece;
  while (row.length > 0) {
    left.push(row[0]);
    right.unshift(row[row.length - 1]);
    row = row.slice(1).map((p, i) => between(row[i], p, 0.5));
  }
  flatten(left, tolerance, depth - 1, out);
  flatten(right, tolerance, depth - 1, out);
}

const MAX_DEGREE = 11;

/**
 * Null for a spline whose numbers do not describe one unbroken curve, so a
 * misread file leaves it out instead of cutting a wrong line.
 */
export function splinePoints(shape: SplineShape, tolerance: number): Curve | null {
  const { degree: p, knots, control, weights, statedClosed } = shape;
  const n = control.length;
  if (!Number.isInteger(p) || p < 1 || p > MAX_DEGREE || n < p + 1) return null;
  if (knots.length !== n + p + 1) return null;
  if (weights.length !== 0 && weights.length !== n) return null;
  if (!knots.every(Number.isFinite) || !weights.every((w) => Number.isFinite(w) && w > 0)) {
    return null;
  }
  if (!control.every((c) => Number.isFinite(c.x) && Number.isFinite(c.y))) return null;
  if (knots.some((knot, i) => i > 0 && knot < knots[i - 1])) return null;
  // The curve jumps where a knot inside it repeats more often than the degree.
  for (let i = 1; i < n; i++) {
    if (knots[i] > knots[p] && knots[i] < knots[n] && knots[i + p] === knots[i]) return null;
  }

  const net = control.map(({ x, y }, i): Weighted => {
    const w = weights[i] ?? 1;
    return [x * w, y * w, w];
  });
  /** De Boor's steps for the piece after knot `k`, one knot value a step. */
  const steps = (k: number, at: (step: number) => number): Weighted => {
    const d = net.slice(k - p, k + 1);
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const i = k - p + j;
        const low = knots[i];
        d[j] = between(d[j - 1], d[j], (at(r) - low) / (knots[i + p - r + 1] - low));
      }
    }
    return d[p];
  };

  const points: Point[] = [];
  for (let k = p; k < n; k++) {
    const from = knots[k];
    const to = knots[k + 1];
    if (to <= from) continue;
    const piece = net
      .slice(0, p + 1)
      .map((_, j) => steps(k, (step) => (step <= p - j ? from : to)));
    if (points.length === 0) points.push(flat(piece[0]));
    flatten(piece, tolerance, 16, points);
  }
  if (points.length < 2) return null;

  const first = points[0];
  const end = points[points.length - 1];
  const closed = Math.hypot(end.x - first.x, end.y - first.y) <= tolerance * MEET;
  if (closed) points.pop();
  else if (statedClosed) return null;
  return points.length < 2 ? null : { points, closed };
}
