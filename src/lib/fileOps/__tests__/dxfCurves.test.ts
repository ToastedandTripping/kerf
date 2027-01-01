import { beforeEach, describe, expect, it } from "vitest";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject } from "../../../app/types";
import { readDxf } from "../dxfImport";
import { leftOutText } from "../importLayers";
import { dxfFile, pairs } from "./importFixtures";

// Everything goes through readDxf, as the import window does it.

type Pair = [number, number | string];
type XY = readonly [number, number];

beforeEach(() => {
  useStore.setState({ layers: DEFAULT_LAYERS.map((l) => ({ ...l })), activeLayerIndex: 0 });
});

/** The shapes of a file that must leave nothing out. */
const whole = (text: string): DesignObject[] => {
  const read = readDxf(text);
  expect(leftOutText(read.leftOut)).toBeNull();
  return read.build(null);
};

const round = (v: number) => Math.round(v * 1000) / 1000 + 0;
const xy = (obj: DesignObject): XY[] => obj.points!.map((p) => [round(p.x), round(p.y)] as const);

/** The furthest any of `truth` lies from the line that is cut. */
function furthest(obj: DesignObject, truth: XY[]): number {
  const line = obj.points!.map((p): XY => [p.x, p.y]);
  if (obj.closed) line.push(line[0]);
  const toLine = ([x, y]: XY) => {
    let best = Infinity;
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1];
      const [dx, dy] = [line[i][0] - ax, line[i][1] - ay];
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    return best;
  };
  return Math.max(...truth.map(toLine));
}

const steps = (count: number) => Array.from({ length: count + 1 }, (_, i) => i / count);

/** A circle's true outline. */
const ring = (cx: number, cy: number, rx: number, ry = rx): XY[] =>
  steps(720).map((t) => [cx + rx * Math.cos(2 * Math.PI * t), cy + ry * Math.sin(2 * Math.PI * t)]);

interface SplineParts {
  flags?: number;
  degree: number;
  knots: number[];
  control: XY[];
  weights?: number[];
  normal?: [number, number, number];
}

const spline = ({
  flags = 8,
  degree,
  knots,
  control,
  weights = [],
  normal = [0, 0, 1],
}: SplineParts): string =>
  pairs(
    [0, "SPLINE"],
    [8, "0"],
    [210, normal[0]],
    [220, normal[1]],
    [230, normal[2]],
    [70, flags],
    [71, degree],
    [72, knots.length],
    [73, control.length],
    ...knots.map((k): Pair => [40, k]),
    ...weights.map((w): Pair => [41, w]),
    ...control.flatMap(([x, y]): Pair[] => [
      [10, x],
      [20, y],
      [30, 0],
    ])
  );

/** The exact circle a CAD program writes: four quarter turns with weights. */
const circleSpline = (cx: number, cy: number, r: number): string => {
  const half = Math.SQRT1_2;
  const control = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0],
  ].map(([x, y]): XY => [cx + r * x, cy + r * y]);
  return spline({
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
    control,
    weights: [1, half, 1, half, 1, half, 1, half, 1],
  });
};

describe("DXF SPLINE", () => {
  it.each([
    ["millimetres", 4, 1],
    ["inches", 1, 25.4],
  ])("keeps a circle within 0.05 mm of its CIRCLE twin, in %s", (_what, units, mm) => {
    const twin = pairs([0, "CIRCLE"], [10, 5], [20, 4], [40, 3]);
    const [circle, curve] = whole(dxfFile([twin, circleSpline(5, 4, 3)], { units }));
    const { x, y, width } = circle.transform;
    const r = width / 2;
    expect(r).toBeCloseTo(3 * mm, 6);
    expect(curve.closed).toBe(true);
    expect(furthest(curve, ring(x + r, y + r, r))).toBeLessThanOrEqual(0.0501);
    // And nothing is cut that is not on the circle.
    for (const p of curve.points!) {
      expect(Math.hypot(p.x - x - r, p.y - y - r)).toBeCloseTo(r, 6);
    }
  });

  it("follows a curve that crosses its own chord", () => {
    const control: XY[] = [
      [0, 0],
      [10, 20],
      [20, -20],
      [30, 0],
    ];
    const [curve] = whole(
      dxfFile([spline({ degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], control })])
    );
    const weigh = (t: number, i: 0 | 1) =>
      (1 - t) ** 3 * control[0][i] +
      3 * t * (1 - t) ** 2 * control[1][i] +
      3 * t * t * (1 - t) * control[2][i] +
      t ** 3 * control[3][i];
    // The S is the same shape turned over, so the mirror only changes its sign.
    const truth = steps(500).map((t): XY => [weigh(t, 0), -weigh(t, 1)]);
    expect(curve.closed).toBe(false);
    expect(furthest(curve, truth)).toBeLessThanOrEqual(0.0501);
  });

  it("closes a curve whose control points wrap round", () => {
    const corners: XY[] = [
      [0, 0],
      [30, 0],
      [30, 30],
      [0, 30],
    ];
    const control = [...corners, ...corners.slice(0, 3)];
    const knots = Array.from({ length: 11 }, (_, i) => i);
    const [curve] = whole(dxfFile([spline({ flags: 11, degree: 3, knots, control })]));
    expect(curve.closed).toBe(true);
    // Each piece of an even cubic starts at a sixth, four sixths and a sixth of
    // three corners in a row.
    for (const joint of [
      [5, 5],
      [25, 5],
      [25, 25],
      [5, 25],
    ]) {
      expect(xy(curve)).toContainEqual(joint);
    }
  });

  it("reads a spline whose normal is all zeros, and leaves out a tilted one", () => {
    const control: XY[] = [
      [0, 0],
      [10, 20],
      [20, 0],
    ];
    const shape = { degree: 2, knots: [0, 0, 0, 1, 1, 1], control };
    const [stated] = whole(dxfFile([spline(shape)]));
    const [curve] = whole(dxfFile([spline({ ...shape, normal: [0, 0, 0] })]));
    expect(xy(curve)).toEqual(xy(stated));
    const tilted = readDxf(dxfFile([spline({ ...shape, normal: [0, 1, 0] })]));
    expect(leftOutText(tilted.leftOut)).toBe("Left out: 1 tilted shape.");
  });

  it("leaves out a spline whose numbers make no single curve", () => {
    const control: XY[] = [
      [0, 0],
      [10, 0],
      [20, 10],
      [30, 0],
    ];
    const read = readDxf(
      dxfFile([
        // One knot short.
        spline({ degree: 2, knots: [0, 0, 0, 1, 2, 2], control }),
        // A jump in the middle.
        spline({ degree: 1, knots: [0, 0, 1, 1, 2, 2], control }),
        // Called closed, with its ends 30 mm apart.
        spline({ flags: 9, degree: 2, knots: [0, 0, 0, 1, 2, 2, 2], control }),
        // Fit points only.
        pairs([0, "SPLINE"], [70, 8], [71, 3], [11, 0], [21, 0], [11, 5], [21, 5]),
      ])
    );
    expect(read.rows).toEqual([]);
    expect(leftOutText(read.leftOut)).toBe("Left out: 4 shapes Kerf couldn't read.");
  });
});

describe("DXF ELLIPSE", () => {
  const ellipse = (...codes: Pair[]) => pairs([0, "ELLIPSE"], [8, "0"], ...codes);

  it("keeps a whole ellipse within 0.05 mm", () => {
    const [oval] = whole(
      dxfFile([ellipse([10, 100], [20, 60], [11, 80], [21, 0], [40, 0.5], [41, 0], [42, 6.28318])])
    );
    expect(oval.closed).toBe(true);
    expect(furthest(oval, ring(100, 60, 80, 40))).toBeLessThanOrEqual(0.0501);
  });

  it("turns with its long axis", () => {
    const [oval] = whole(dxfFile([ellipse([10, 50], [20, 50], [11, 0], [21, 30], [40, 0.5])]));
    expect(oval.transform.width).toBeCloseTo(30, 1);
    expect(oval.transform.height).toBeCloseTo(60, 1);
  });

  it.each([
    ["up", 1, [20, 10]],
    ["down", -1, [20, -10]],
  ])("draws part of an ellipse facing %s", (_way, z, first) => {
    const quarter = ellipse(
      [10, 0],
      [20, 0],
      [11, 20],
      [21, 0],
      [230, z],
      [40, 0.5],
      [41, 0],
      [42, Math.PI / 2]
    );
    const [arc] = whole(dxfFile([quarter]));
    const pts = xy(arc);
    expect(arc.closed).toBe(false);
    expect(pts[0]).toEqual(first);
    expect(pts[pts.length - 1]).toEqual([0, 0]);
  });
});
