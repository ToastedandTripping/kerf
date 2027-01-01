import { beforeEach, describe, expect, it } from "vitest";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject } from "../../../app/types";
import { readDxf } from "../dxfImport";
import { leftOutText, rowTitle, startRow } from "../importLayers";
import { dxfFile, pairs, polyline } from "./importFixtures";

type Pair = [number, number | string];
type XY = [number, number];

beforeEach(() => {
  useStore.setState({ layers: DEFAULT_LAYERS.map((l) => ({ ...l })), activeLayerIndex: 0 });
});

const block = (name: string, entities: string[], { base = [0, 0] as XY, flags = 0 } = {}) =>
  [
    pairs([0, "BLOCK"], [8, "0"], [2, name], [70, flags], [10, base[0]], [20, base[1]], [3, name]),
    ...entities,
    pairs([0, "ENDBLK"], [8, "0"]),
  ].join("\n");

const file = (blocks: string[], entities: string[], parts: Parameters<typeof dxfFile>[1] = {}) => {
  const section = [pairs([0, "SECTION"], [2, "BLOCKS"]), ...blocks, pairs([0, "ENDSEC"])];
  const marker = pairs([0, "SECTION"], [2, "ENTITIES"]);
  return dxfFile(entities, parts).replace(marker, [...section, marker].join("\n"));
};

const insert = (name: string, at: XY, ...codes: Pair[]) =>
  pairs([0, "INSERT"], [2, name], [10, at[0]], [20, at[1]], ...codes);
const line = ([x1, y1]: XY, [x2, y2]: XY, ...codes: Pair[]) =>
  pairs([0, "LINE"], [10, x1], [20, y1], [11, x2], [21, y2], ...codes);
const circle = ([x, y]: XY, r: number, ...codes: Pair[]) =>
  pairs([0, "CIRCLE"], [10, x], [20, y], [40, r], ...codes);

/** The shapes of a file that must leave nothing out. */
const whole = (text: string): DesignObject[] => {
  const read = readDxf(text);
  expect(leftOutText(read.leftOut)).toBeNull();
  return read.build(null);
};

const round = (v: number) => Math.round(v * 1000) / 1000 + 0;
const points = (obj: DesignObject) => obj.points!.map((p) => [round(p.x), round(p.y)]);
const centre = ({ transform: t }: DesignObject) => [
  round(t.x + t.width / 2),
  round(t.y + t.height / 2),
];

describe("DXF INSERT", () => {
  it("lands a turned and scaled block where its exploded twin does", () => {
    const corners: XY[] = [
      [2, 1],
      [12, 1],
      [12, 6],
    ];
    const part = block(
      "Part",
      [line([2, 1], [9, 4]), circle([7, 3], 1.5), polyline("0", corners)],
      { base: [2, 1] }
    );
    // Twice the size, a sixth of a half turn, and the base point on 40, 20.
    const put = ([x, y]: XY): XY => {
      const [u, v] = [2 * (x - 2), 2 * (y - 1)];
      const [cos, sin] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
      return [40 + cos * u - sin * v, 20 + sin * u + cos * v];
    };
    // A file with POLYLINE is mirrored about its page, in a block or out of one.
    const parts = { page: [0, 0, 200, 150] as [number, number, number, number] };
    const placed = whole(
      file([part], [insert("PART", [40, 20], [41, 2], [42, 2], [50, 30])], parts)
    );
    const twin = whole(
      dxfFile(
        [line(put([2, 1]), put([9, 4])), circle(put([7, 3]), 3), polyline("0", corners.map(put))],
        parts
      )
    );
    expect(placed.map((o) => o.type)).toEqual(["line", "ellipse", "path"]);
    placed.forEach((obj, i) => {
      for (const side of ["x", "y", "width", "height"] as const) {
        expect(obj.transform[side]).toBeCloseTo(twin[i].transform[side], 6);
      }
      obj.points?.forEach((p, j) => {
        expect(p.x).toBeCloseTo(twin[i].points![j].x, 6);
        expect(p.y).toBeCloseTo(twin[i].points![j].y, 6);
      });
      expect(obj.points?.length).toBe(twin[i].points?.length);
      expect(obj.closed).toBe(twin[i].closed);
    });
  });

  it("places a block inside a block, in inches", () => {
    const inner = block("inner", [line([1, 0], [2, 0])]);
    const outer = block("outer", [insert("inner", [3, 0], [50, 90])], { base: [1, 0] });
    const [obj] = whole(
      file([inner, outer], [insert("outer", [10, 0], [41, 2], [42, 2])], { units: 1 })
    );
    // Turned up at 3, then taken from base 1, doubled and moved to 10: x is 14
    // and y runs from 2 to 4. Mirrored about itself, the ends change over.
    expect(points(obj)).toEqual([
      [355.6, 101.6],
      [355.6, 50.8],
    ]);
  });

  it("turns a circle into an oval when the block is stretched one way", () => {
    const part = block("part", [circle([10, 0], 5)]);
    const frame = line([-50, -50], [50, 50]);
    const [, oval] = whole(
      file([part], [frame, insert("part", [0, 0], [41, 3], [42, 1], [50, 90])])
    );
    // Centre 30 up, which the mirror turns over: 15 tall each way and 5 wide.
    expect(oval.closed).toBe(true);
    for (const p of oval.points!) {
      expect(Math.hypot((p.x - 0) / 5, (p.y + 30) / 15)).toBeCloseTo(1, 6);
    }
    expect(oval.transform.width).toBeCloseTo(10, 1);
    expect(Math.abs(oval.transform.height - 30)).toBeLessThan(0.1);
  });

  it("reads a curve finer where its block is drawn larger", () => {
    const part = block("part", [
      pairs([0, "ELLIPSE"], [10, 0], [20, 0], [11, 1], [21, 0], [40, 1]),
    ]);
    const [ring] = whole(file([part], [insert("part", [0, 0], [41, 100], [42, 100])]));
    const pts = ring.points!;
    const [cx, cy] = centre(ring);
    const sag = pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length];
      return 100 - Math.hypot((p.x + q.x) / 2 - cx, (p.y + q.y) / 2 - cy);
    });
    expect(Math.max(...sag)).toBeLessThanOrEqual(0.0501);
  });

  const spline = (flags: number, degree: number, knots: number[], control: XY[]) =>
    pairs(
      [0, "SPLINE"],
      [70, flags],
      [71, degree],
      ...knots.map((k): Pair => [40, k]),
      ...control.flatMap(([x, y]): Pair[] => [
        [10, x],
        [20, y],
      ])
    );

  it("leaves a small open curve open when its block is drawn larger", () => {
    // The ends are 0.008 apart in the block and 8 mm apart once placed.
    const curve = spline(
      8,
      3,
      [0, 0, 0, 0, 1, 1, 1, 1],
      [
        [0, 0],
        [0.002, 0.004],
        [0.006, 0.004],
        [0.008, 0],
      ]
    );
    const [obj] = whole(
      file([block("part", [curve])], [insert("part", [0, 0], [41, 1000], [42, 1000])])
    );
    expect(obj.closed).toBe(false);
    const pts = points(obj);
    expect(pts[0][0]).toBe(0);
    expect(pts[pts.length - 1][0]).toBe(8);
  });

  it("closes a stated outline whose gap is gone once its block is placed", () => {
    // The ends are 1 apart in the block and 0.001 mm apart once placed.
    const loop = spline(
      9,
      1,
      [0, 0, 1, 2, 3, 3],
      [
        [0, 0],
        [60000, 0],
        [60000, 40000],
        [0, 1],
      ]
    );
    const [obj] = whole(
      file([block("part", [loop])], [insert("part", [0, 0], [41, 0.001], [42, 0.001])])
    );
    expect(obj.closed).toBe(true);
    expect(obj.points).toHaveLength(3);
  });

  it("leaves the printed sheet's title block out of the drawing", () => {
    const title = block("title", [line([0, 0], [400, 300])]);
    const drawing = [circle([10, 20], 5), line([0, 0], [30, 10])];
    const alone = whole(file([title], drawing));
    const read = readDxf(file([title], [...drawing, insert("title", [0, 0], [67, 1])]));
    expect(leftOutText(read.leftOut)).toBe("Left out: 1 INSERT on the printed sheet.");
    // The part stays where it was, because the sheet does not widen the mirror.
    expect(read.build(null).map((o) => o.transform)).toEqual(alone.map((o) => o.transform));
    // Marked 0, the same block is part of the drawing.
    expect(whole(file([title], [...drawing, insert("title", [0, 0], [67, 0])]))).toHaveLength(3);
  });

  it("finds the blocks when a layer is called BLOCKS", () => {
    const part = block("part", [line([0, 0], [10, 5])]);
    const text = file([part], [insert("part", [0, 0])], { layers: [["BLOCKS", 1]] });
    expect(whole(text)).toHaveLength(1);
  });

  it("mirrors a block that faces down,its insertion point too", () => {
    const part = block("part", [line([0, 0], [10, 5])]);
    const [obj] = whole(file([part], [insert("part", [30, 0], [210, 0], [220, 0], [230, -1])]));
    expect(points(obj)).toEqual([
      [-30, 5],
      [-40, 0],
    ]);
  });

  it("repeats rows and columns, turned with the block but not scaled", () => {
    const part = block("part", [circle([0, 0], 1)]);
    const grid = insert(
      "part",
      [0, 0],
      [41, 2],
      [42, 2],
      [50, 90],
      [70, 2],
      [71, 2],
      [44, 20],
      [45, 10]
    );
    const built = whole(file([part], [grid]));
    expect(built.map(centre)).toEqual([
      [0, 20],
      [0, 0],
      [-10, 20],
      [-10, 0],
    ]);
    expect(built.map((o) => round(o.transform.width))).toEqual([4, 4, 4, 4]);
  });
});

describe("DXF INSERT layers and colours", () => {
  const layers: Array<[string, number, number?]> = [
    ["0", 7],
    ["cut", 1],
    ["score", 5],
    ["gone", -1],
    ["cold", 3, 1],
  ];
  const read = (blocks: string[], entities: string[]) =>
    readDxf(file(blocks, entities, { layers }));

  it("gives a shape on layer 0 the layer of its INSERT, so it starts on Cut", () => {
    const inner = block("inner", [circle([0, 0], 5, [8, "0"])]);
    const outer = block("outer", [
      insert("inner", [0, 0], [8, "0"]),
      circle([20, 0], 5, [8, "score"]),
    ]);
    const { rows } = read([inner, outer], [insert("outer", [0, 0], [8, "cut"])]);
    expect(rows.map(rowTitle)).toEqual([
      "cut · red outline · 1 shape",
      "score · blue outline · 1 shape",
    ]);
    expect(rows.map((r) => startRow(r, DEFAULT_LAYERS).choice)).toEqual([2, 1]);
  });

  it("takes the colour of its INSERT only where the file says by block", () => {
    const part = block("part", [
      circle([0, 0], 5, [8, "score"], [62, 0]),
      circle([20, 0], 5, [8, "score"], [62, 256]),
    ]);
    const { rows } = read([part], [insert("part", [0, 0], [8, "cut"], [62, 3])]);
    expect(rows.map(rowTitle)).toEqual([
      "score · green outline · 1 shape",
      "score · blue outline · 1 shape",
    ]);
  });

  it("does not start a block on a layer when the file hides it", () => {
    const part = block("part", [circle([0, 0], 5, [8, "0"]), circle([20, 0], 5, [8, "cut"])]);
    const starts = (layer: string) =>
      read([part], [insert("part", [0, 0], [8, layer])]).rows.map(
        (r) => startRow(r, DEFAULT_LAYERS).choice
      );
    // Frozen hides everything in the block. Off hides what takes the layer.
    expect(starts("cold")).toEqual(["skip", "skip"]);
    expect(starts("gone")).toEqual(["skip", 2]);
    const hidden = read([part], [insert("part", [0, 0], [60, 1])]);
    expect(hidden.rows).toEqual([]);
    expect(leftOutText(hidden.leftOut)).toBe("Left out: 2 hidden shapes.");
  });
});

describe("DXF blocks Kerf refuses", () => {
  /** b0 holds one line, and each block after it holds the one before. */
  const nest = (count: number, copies = 1) =>
    Array.from({ length: count }, (_, i) =>
      block(
        `b${i}`,
        i === 0
          ? [line([0, 0], [1, 1])]
          : Array.from({ length: copies }, () => insert(`b${i - 1}`, [0, 0]))
      )
    );

  it.each([
    [
      "a block in it contains itself",
      [block("b0", [line([0, 0], [1, 1]), insert("b0", [5, 0])])],
      insert("b0", [0, 0]),
    ],
    [
      "a block in it contains itself",
      [
        block("b0", [line([0, 0], [1, 1]), insert("b1", [5, 0])]),
        block("b1", [insert("B0", [0, 0])]),
      ],
      insert("b0", [0, 0]),
    ],
    ["its blocks sit too deep inside each other", nest(17), insert("b16", [0, 0])],
    // 21,110 in all, just past the limit.
    ["its blocks draw too many shapes", nest(5, 10), insert("b4", [0, 0])],
    [
      "its blocks draw too many shapes",
      nest(1),
      insert("b0", [0, 0], [70, 30000], [71, 30000], [44, 1], [45, 1]),
    ],
  ])("imports nothing when %s", (why, blocks, placed) => {
    const read = readDxf(file(blocks, [line([0, 0], [10, 0]), placed]));
    expect(leftOutText(read.leftOut)).toBe(`Left out: 1 drawing, because ${why}.`);
    expect(read.damaged).toBe(false);
    expect(read.rows).toEqual([]);
    expect(read.build(null)).toEqual([]);
  });

  it("still opens blocks sixteen deep", () => {
    expect(whole(file(nest(16), [insert("b15", [0, 0])]))).toHaveLength(1);
  });

  it("names a block that is not in the file, and one with no size", () => {
    const read = readDxf(
      file(
        [block("elsewhere", [], { flags: 4 }), block("part", [line([0, 0], [1, 1])])],
        [
          line([0, 0], [10, 0]),
          insert("elsewhere", [0, 0]),
          insert("nowhere", [0, 0]),
          insert("part", [0, 0], [41, 0]),
        ]
      )
    );
    expect(leftOutText(read.leftOut)).toBe("Left out: 2 INSERT, 1 shape Kerf couldn't read.");
    expect(read.build(null)).toHaveLength(1);
  });
});
