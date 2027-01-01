import { describe, it, expect } from "vitest";
import { kerfMiss, kerfOffsetFrom, kerfSide, kerfWidth, narrowestWidth } from "../kerfWidth";

describe("side and width behind a stored offset", () => {
  it.each([
    [0.075, "outside", 0.15],
    [-0.075, "inside", 0.15],
    [0.08, "outside", 0.16],
    [2, "outside", 4],
    [-2, "inside", 4],
    [0, "off", 0],
  ] as const)("%s reads as %s, %s", (offset, side, width) => {
    expect(kerfSide(offset)).toBe(side);
    expect(kerfWidth(offset)).toBe(width);
  });

  it("gives every stored number back unchanged, to the last bit", () => {
    for (let n = -2000; n <= 2000; n++) {
      for (const offset of [n / 1000, n / 700, n * 0.001 + 1e-9]) {
        expect(kerfOffsetFrom(kerfSide(offset), kerfWidth(offset))).toBe(offset === 0 ? 0 : offset);
      }
    }
  });

  it.each([
    ["outside", 0.15, 0.075],
    ["inside", 0.15, -0.075],
    ["off", 0.15, 0],
    ["outside", 0, 0],
    ["inside", 0, 0],
  ] as const)("%s at %s stores %s", (side, width, offset) => {
    // toBe tells 0 from -0, which a project file would not keep.
    expect(kerfOffsetFrom(side, width)).toBe(offset);
  });
});

describe("the narrowest way through a shape", () => {
  const box = (w: number, h: number, turn = 0) =>
    [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ].map(([x, y]) => ({
      x: 10 + x * Math.cos(turn) - y * Math.sin(turn),
      y: 10 + x * Math.sin(turn) + y * Math.cos(turn),
    }));

  it.each([0, 0.3, Math.PI / 4, 2])("is the short side of a slot turned by %s", (turn) => {
    expect(narrowestWidth(box(8, 0.4, turn))).toBeCloseTo(0.4, 9);
    expect(narrowestWidth(box(8, 0.4, turn).reverse())).toBeCloseTo(0.4, 9);
  });

  it("is the height of a triangle on its longest side", () => {
    const points = [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 0, y: 4 },
    ];
    expect(narrowestWidth(points)).toBeCloseTo(2.4, 9);
  });

  it("is 0 for points in one line", () => {
    const points = [0, 1, 2, 3].map((n) => ({ x: n, y: n }));
    expect(narrowestWidth(points)).toBe(0);
  });
});

describe("what an inward kerf of 0.15 mm does to a shape", () => {
  const box = (w: number, h: number) => [
    { x: 10, y: 10 },
    { x: 10 + w, y: 10 },
    { x: 10 + w, y: 10 + h },
    { x: 10, y: 10 + h },
  ];

  it("crosses the edges of a 0.1 mm slot, which leaves 0.2 mm", () => {
    const miss = kerfMiss(box(5, 0.1), -0.075);
    if (miss?.kind !== "crossed") throw new Error(`got ${miss?.kind}`);
    expect(miss.drawn).toBeCloseTo(0.1, 9);
    expect(miss.apart).toBeCloseTo(0.05, 9);
    expect(miss.opening).toBeCloseTo(0.2, 9);
  });

  it.each([0.15, 0.2])("brings a %s mm slot out as drawn", (width) => {
    expect(kerfMiss(box(5, width), -0.075)).toBeNull();
  });

  // The engine writes no burning move under 0.0125 mm on both axes.
  it.each([0.14, 0.15, 0.16])("leaves nothing to cut of a %s mm square hole", (size) => {
    expect(kerfMiss(box(size, size), -0.075)).toEqual({ kind: "uncut" });
  });

  it("gives no numbers where they would not be exact", () => {
    const thin = [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 0, y: 0.1 },
    ];
    expect(kerfMiss(thin, -0.075)).toEqual({ kind: "wider" });
    // The engine leaves out a side this short.
    expect(kerfMiss(box(5, 0.145), -0.075)).toEqual({ kind: "wider" });
  });

  it.each([0.075, 0])("has nothing to say at %s", (offset) => {
    for (const size of [0.1, 0.15, 0.2]) expect(kerfMiss(box(5, size), offset)).toBeNull();
  });
});
