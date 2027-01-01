/**
 * Flip, Ungroup, Rotate 90 and the arrays treat a design as one piece.
 *
 * Every expected point is plain arithmetic on the outline taken BEFORE the
 * command. The outline uses the composition the screen and the cut share, and
 * nothing from lib/geometry/arrange. The shapes have no symmetry, so a mirror
 * or a turn that went the wrong way cannot pass.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

// One L-shaped glyph per character. Only the font file is replaced: the layout
// under test is the real one.
vi.mock("opentype.js", () => {
  const font = {
    unitsPerEm: 1000,
    getAdvanceWidth: (text: string, size: number) => text.length * 500 * (size / 1000),
    stringToGlyphs: (text: string) =>
      text.split("").map(() => ({
        advanceWidth: 500,
        getPath: () => ({
          commands: [
            { type: "M", x: 0, y: 0 },
            { type: "L", x: 400, y: 0 },
            { type: "L", x: 400, y: -100 },
            { type: "L", x: 120, y: -100 },
            { type: "L", x: 120, y: -700 },
            { type: "L", x: 0, y: -700 },
            { type: "Z" },
          ],
        }),
      })),
  };
  return { default: { load: vi.fn().mockResolvedValue(font) } };
});

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../index";
import { textObjectToPaths } from "../geometryActions";
import { DEFAULT_LAYERS } from "../../types";
import type { DesignObject, Layer, PathPoint } from "../../types";
import { buildGroupObject, composedLeaves, pointsBBox } from "../../../lib/geometry";
import { generateGcode, toCutObjectsForTest } from "../../../lib/machine/gcodeGen";

type Pt = { x: number; y: number };

// ── fixtures ────────────────────────────────────────────────────────────────

const base = {
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
};

function path(id: string, points: PathPoint[], rotation = 0): DesignObject {
  return {
    ...base,
    id,
    name: id,
    type: "path",
    closed: true,
    points,
    transform: { ...pointsBBox(points), rotation, scaleX: 1, scaleY: 1 },
  };
}

function box(
  type: "rectangle" | "image" | "text",
  id: string,
  [x, y, width, height]: [number, number, number, number],
  rotation = 0,
  extra: Partial<DesignObject> = {}
): DesignObject {
  const transform = { x, y, width, height, rotation, scaleX: 1, scaleY: 1 };
  return { ...base, id, name: id, type, transform, ...extra };
}

function group(id: string, children: DesignObject[], rotation = 0): DesignObject {
  const g = buildGroupObject(children, id, id, 0);
  return { ...g, transform: { ...g.transform, rotation } };
}

/** A scalene triangle with one curved side, 30 by 12. */
const triangle = (id: string, x: number, y: number, rotation = 0) =>
  path(
    id,
    [
      { x, y, handleOut: { x: x + 9, y: y - 4 } },
      { x: x + 30, y, handleIn: { x: x + 21, y: y - 2 } },
      { x: x + 8, y: y + 12 },
    ],
    rotation
  );

const ell = (id: string, x: number, y: number, rotation = 0) =>
  path(
    id,
    [
      { x, y },
      { x: x + 20, y },
      { x: x + 20, y: y + 6 },
      { x: x + 5, y: y + 6 },
      { x: x + 5, y: y + 15 },
      { x, y: y + 15 },
    ],
    rotation
  );

/** A bar 40 wide and 4 high. Turned 90 it stands 40 high about the same middle. */
const bar = (id: string, x: number, y: number, rotation = 0) =>
  path(
    id,
    [
      { x, y },
      { x: x + 40, y },
      { x: x + 40, y: y + 4 },
    ],
    rotation
  );

/** A 60 by 40 part with a small off-centre dot past its edge. Together they
 *  fill 0..63 by 0..40, so the middle is (31.5, 20). */
const big = () =>
  path("big", [
    { x: 0, y: 0 },
    { x: 60, y: 0 },
    { x: 10, y: 40 },
  ]);
const dot = () =>
  path("dot", [
    { x: 58, y: 30 },
    { x: 63, y: 31 },
    { x: 59, y: 35 },
  ]);
const CARD = { w: 63, h: 40, c: { x: 31.5, y: 20 } };

// ── plain arithmetic ────────────────────────────────────────────────────────

function turn(p: Pt, c: Pt, degrees: number): Pt {
  const a = (degrees * Math.PI) / 180;
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return {
    x: c.x + dx * Math.cos(a) - dy * Math.sin(a),
    y: c.y + dx * Math.sin(a) + dy * Math.cos(a),
  };
}

const middle = (o: DesignObject): Pt => ({
  x: o.transform.x + o.transform.width / 2,
  y: o.transform.y + o.transform.height / 2,
});

/** Anchors and handles of every leaf, in order, where they are drawn and cut. */
function outline(objs: DesignObject[]): Pt[] {
  return objs
    .flatMap((o) => composedLeaves(o))
    .flatMap(({ obj }) =>
      (obj.points ?? [])
        .flatMap((p) => [{ x: p.x, y: p.y }, p.handleIn, p.handleOut])
        .filter((p): p is Pt => !!p)
        .map((p) => turn(p, middle(obj), obj.transform.rotation))
    );
}

function expectPoints(actual: Pt[], expected: Pt[]) {
  expect(expected.length).toBeGreaterThan(0);
  expect(actual).toHaveLength(expected.length);
  const gaps = expected.map((p, i) => Math.hypot(p.x - actual[i].x, p.y - actual[i].y));
  expect(Math.max(...gaps)).toBeLessThan(1e-6);
}

/** True when some straight line passes between the two sets of points. */
function apart(a: Pt[], b: Pt[]): boolean {
  for (let deg = 0; deg < 360; deg++) {
    const ux = Math.cos((deg * Math.PI) / 180);
    const uy = Math.sin((deg * Math.PI) / 180);
    const along = (p: Pt) => p.x * ux + p.y * uy;
    if (Math.max(...a.map(along)) < Math.min(...b.map(along))) return true;
  }
  return false;
}

const S = () => useStore.getState();
const objects = () => S().objects;
const one = (id: string) => objects().find((o) => o.id === id)!;

/** Put the objects on the bed and select them, in `ids` order when given. */
function place(objs: DesignObject[], ids = objs.map((o) => o.id)) {
  for (const o of objs) S().addObject(o);
  S().setSelectedIds(ids);
}

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    layers: DEFAULT_LAYERS,
    grblSValueMax: 1000,
    originTop: false,
  });
});

// ── Flip ────────────────────────────────────────────────────────────────────

describe("Flip mirrors what is drawn", () => {
  const cases: Array<[string, () => DesignObject]> = [
    ["a turned path", () => triangle("o", 10, 20, 30)],
    ["a turned group", () => group("o", [triangle("a", 0, 0), ell("b", 40, 10)], 25)],
    [
      "a group in a group",
      () => group("o", [triangle("a", 0, 0), group("i", [ell("b", 50, 5), dot()], 35)], 10),
    ],
    ["a group holding a turned path", () => group("o", [triangle("a", 0, 0, 30), ell("b", 40, 9)])],
  ];

  it.each(cases)("%s, left to right", (_name, make) => {
    const o = make();
    place([o]);
    const before = outline(objects());
    S().flipObjects("horizontal");
    const at = middle(o).x;
    expectPoints(
      outline(objects()),
      before.map((p) => ({ x: 2 * at - p.x, y: p.y }))
    );
  });

  it.each(cases)("%s, top to bottom", (_name, make) => {
    const o = make();
    place([o]);
    const before = outline(objects());
    S().flipObjects("vertical");
    const at = middle(o).y;
    expectPoints(
      outline(objects()),
      before.map((p) => ({ x: p.x, y: 2 * at - p.y }))
    );
  });

  it("several parts mirror about the middle of what is drawn, a turned part included", () => {
    // The bar stands up at x 18..22, so the drawn selection is 18..90 and the
    // middle is 54. The unturned boxes would say 0..90 and 45.
    place([bar("bar", 0, 0, 90), triangle("t", 60, 0)]);
    const before = outline(objects());
    S().flipObjects("horizontal");
    expectPoints(
      outline(objects()),
      before.map((p) => ({ x: 108 - p.x, y: p.y }))
    );
  });

  it("turned text comes out of the real text layout mirrored", async () => {
    const text = box("text", "txt", [10, 20, 30, 12], 25, { text: "AB", fontSize: 10 });
    place([text]);
    const before = outline(await textObjectToPaths(text));
    S().flipObjects("horizontal");
    expectPoints(
      outline(await textObjectToPaths(one("txt"))),
      before.map((p) => ({ x: 50 - p.x, y: p.y }))
    );
  });

  it("a turned image is asked for with its flag, angle and place all mirrored", async () => {
    vi.mocked(invoke).mockResolvedValue({
      gcode: "G21\nG90\nM5\nM2",
      moves: [],
      totalDistance: 0,
      cutDistance: 0,
      travelDistance: 0,
      estimatedTimeSecs: 0,
      lineCount: 4,
    });
    place([
      box("image", "turned", [10, 20, 40, 20], 30, { imageData: "data:image/png;base64,AAAA" }),
      box("image", "plain", [100, 20, 30, 10], 0, { imageData: "data:image/png;base64,BBBB" }),
    ]);
    S().flipObjects("horizontal");
    await generateGcode();

    const request = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === "generate_image_gcode")
      .map(([, args]) => (args as { request: Record<string, unknown> }).request)
      .find((r) => r.imageData === "data:image/png;base64,AAAA")!;
    // Centre (30, 30), reaching 20 cos 30 + 10 sin 30 to the left. The other
    // image ends at 130.
    const left = 30 - (20 * Math.cos(Math.PI / 6) + 10 * 0.5);
    expect(request.rotation).toBeCloseTo(330, 6);
    expect(request.scaleX).toBe(-1);
    expect(request.scaleY).toBe(1);
    expect(request.x).toBeCloseTo(left + 130 - 30 - 20, 6);
    expect(request.y).toBeCloseTo(20, 6);
  });

  it("a group with an old stored flag flips once and keeps the flag", () => {
    const g = group("g", [triangle("a", 0, 0), ell("b", 40, 10)]);
    place([{ ...g, transform: { ...g.transform, scaleX: -1 } }]);
    const before = outline(objects());
    S().flipObjects("horizontal");
    expectPoints(
      outline(objects()),
      before.map((p) => ({ x: 60 - p.x, y: p.y }))
    );
    expect(one("g").transform.scaleX).toBe(-1);
  });
});

// ── Ungroup ─────────────────────────────────────────────────────────────────

describe("Ungroup", () => {
  it("moves nothing when the group is turned", () => {
    const inner = group("inner", [ell("b", 50, 5, 40), dot()], 15);
    place([group("g", [triangle("a", 0, 0, 30), inner], 25)]);
    const before = outline(objects());
    S().ungroupSelected();
    expect(objects().map((o) => o.id)).toEqual(["a", "inner"]);
    expectPoints(outline(objects()), before);
  });

  it("hands the group's power scale to each part, and the job is cut with it", () => {
    const layers: Layer[] = [
      { ...DEFAULT_LAYERS[0], mode: "line", power: 80, powerMin: 10 },
      ...DEFAULT_LAYERS.slice(1),
    ];
    const g = group("g", [triangle("a", 0, 0), { ...ell("b", 40, 10), powerScale: 0.8 }]);
    place([{ ...g, powerScale: 0.5 }]);
    S().ungroupSelected();
    const sent = toCutObjectsForTest(objects(), layers).objects;
    expect(sent.map((o) => o.id)).toEqual(["a", "b"]);
    expect(sent[0].layer.power).toBeCloseTo(40, 9);
    expect(sent[0].layer.powerMin).toBeCloseTo(5, 9);
    expect(sent[1].layer.power).toBeCloseTo(32, 9);
    expect(sent[1].layer.powerMin).toBeCloseTo(4, 9);
  });

  it("keeps the scale through a group in a group", () => {
    const inner = { ...group("inner", [ell("b", 50, 5)]), powerScale: 0.8 };
    place([{ ...group("g", [triangle("a", 0, 0), inner]), powerScale: 0.5 }]);
    S().ungroupSelected();
    S().setSelectedIds(["inner"]);
    S().ungroupSelected();
    expect(one("b").powerScale).toBeCloseTo(0.4, 9);
  });

  it.each([3, null])("a damaged group scale of %s leaves the power as it was", (scale) => {
    const layers: Layer[] = [
      { ...DEFAULT_LAYERS[0], mode: "line", power: 40, powerMin: 10 },
      ...DEFAULT_LAYERS.slice(1),
    ];
    const powers = () =>
      toCutObjectsForTest(objects(), layers).objects.map((o) => [o.layer.power, o.layer.powerMin]);
    const g = group("g", [triangle("a", 0, 0), { ...ell("b", 40, 10), powerScale: 0.5 }]);
    place([{ ...g, powerScale: scale as number }]);
    const expected = [
      [40, 10],
      [20, 5],
    ];
    expect(powers()).toEqual(expected);
    S().ungroupSelected();
    expect(powers()).toEqual(expected);
  });

  it("control: a group with no scale adds none", () => {
    place([group("g", [triangle("a", 0, 0), { ...ell("b", 40, 10), powerScale: 0.8 }])]);
    S().ungroupSelected();
    expect(one("a").powerScale).toBeUndefined();
    expect(one("b").powerScale).toBe(0.8);
  });
});

// ── Rotate 90 ───────────────────────────────────────────────────────────────

describe("Rotate 90", () => {
  it("turns two parts together about the middle of both", () => {
    place([big(), dot()]);
    const before = outline(objects());
    S().rotate90("cw");
    const after = outline(objects());
    expectPoints(
      after,
      before.map((p) => turn(p, CARD.c, 90))
    );
    const bb = pointsBBox(after);
    expect(bb.width).toBeCloseTo(CARD.h, 6);
    expect(bb.height).toBeCloseTo(CARD.w, 6);
  });

  it("control: four turns return to the start", () => {
    place([big(), group("g", [triangle("a", 80, 0, 30), ell("b", 120, 9)], 25)]);
    const before = outline(objects());
    for (let i = 0; i < 4; i++) S().rotate90("ccw");
    expectPoints(outline(objects()), before);
  });

  it("control: one object only gets its angle changed", () => {
    const o = triangle("o", 10, 20, 30);
    place([o]);
    S().rotate90("cw");
    expect(objects()).toEqual([{ ...o, transform: { ...o.transform, rotation: 120 } }]);
  });
});

// ── Grid array ──────────────────────────────────────────────────────────────

describe("Grid Array", () => {
  it("repeats a two-part design whole, by one common step", () => {
    place([big(), dot()]);
    const start = [big(), dot()].map((o) => outline([o]));
    S().gridArray(3, 3, 5, 5);
    // Part by part: the originals, eight copies of the first, eight of the second.
    expect(objects()).toHaveLength(18);
    const cells = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ r: Math.floor(n / 3), c: n % 3 }));
    start.forEach((points, part) => {
      cells.forEach(({ r, c }, i) => {
        expectPoints(
          outline([objects()[2 + part * 8 + i]]),
          points.map((p) => ({ x: p.x + c * (CARD.w + 5), y: p.y + r * (CARD.h + 5) }))
        );
      });
    });
  });

  it("leaves room for a turned part that reaches past its group's box", () => {
    place([group("g", [bar("a", 0, 0, 90)])]);
    S().gridArray(2, 1, 5, 5);
    const [first, second] = objects().map((o) => pointsBBox(outline([o])));
    expect(second.y - (first.y + first.height)).toBeCloseTo(5, 6);
  });
});

// ── Circular array ──────────────────────────────────────────────────────────

describe("Circular Array", () => {
  /** Where the arithmetic puts a point of the design at one place on the ring. */
  const onRing = (p: Pt, c: Pt, radius: number, deg: number): Pt => {
    const q = turn(p, c, deg);
    const a = (deg * Math.PI) / 180;
    return { x: q.x + radius * Math.cos(a), y: q.y + radius * Math.sin(a) };
  };

  it("carries and turns a two-part design as one, the original in first place", () => {
    place([big(), dot()]);
    const start = [big(), dot()].map((o) => outline([o]));
    S().circularArray(6, 0, 0);
    expect(objects()).toHaveLength(12);
    start.forEach((points, part) => {
      const places = [objects()[part], ...objects().slice(2 + part * 5, 7 + part * 5)];
      places.forEach((o, i) => {
        expectPoints(
          outline([o]),
          points.map((p) => onRing(p, CARD.c, 1.5 * CARD.w, 60 * i))
        );
      });
    });
  });

  it.each([
    ["the dot", ["dot", "big"]],
    ["the large part", ["big", "dot"]],
  ])("six copies never overlap when %s was selected first", (_name, ids) => {
    place([big(), dot()], ids);
    // The radius the menu passes: 1.5 times the larger side of the first one.
    const t = one(ids[0]).transform;
    S().circularArray(6, Math.max(t.width, t.height) * 1.5, 0);
    const copies = [0, 1, 2, 3, 4, 5].map((i) =>
      outline(i === 0 ? objects().slice(0, 2) : [objects()[1 + i], objects()[6 + i]])
    );
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) expect(apart(copies[i], copies[j])).toBe(true);
    }
  });

  it("a turned path inside a group stays in its place at 60 degree steps", () => {
    const g = group("g", [triangle("a", 0, 0, 30), ell("b", 40, 9)]);
    place([g]);
    const before = outline(objects());
    S().circularArray(6, 100, 0);
    expect(objects()).toHaveLength(6);
    objects().forEach((o, i) => {
      expectPoints(
        outline([o]),
        before.map((p) => onRing(p, middle(g), 100, 60 * i))
      );
    });
  });

  it("control: a count of one changes nothing", () => {
    place([big(), dot()]);
    const before = objects();
    S().circularArray(1, 50, 0);
    expect(objects()).toBe(before);
    expect(S().undoStack).toHaveLength(0);
  });
});

// ── all of them ─────────────────────────────────────────────────────────────

describe("what the engine is asked for, in numbers", () => {
  const a = () => box("rectangle", "a", [0, 0, 20, 10]);
  const b = () => box("rectangle", "b", [40, 0, 10, 10]);
  const sent = () =>
    toCutObjectsForTest(objects(), DEFAULT_LAYERS).objects.map((o) =>
      [o.x, o.y, o.rotation].map((n) => Math.round(n * 1e6) / 1e6 + 0)
    );
  const start = [
    [0, 0, 0],
    [40, 0, 0],
  ];

  it("Rotate 90", () => {
    place([a(), b()]);
    expect(sent()).toEqual(start);
    S().rotate90("cw");
    expect(sent()).toEqual([
      [15, -15, 90],
      [20, 20, 90],
    ]);
  });

  it("Ungroup, from a group turned 90", () => {
    place([group("g", [a(), b()], 90)]);
    const turned = [
      [15, -15, 90],
      [20, 20, 90],
    ];
    expect(sent()).toEqual(turned);
    S().ungroupSelected();
    expect(sent()).toEqual(turned);
  });

  it("Grid Array", () => {
    place([a(), b()]);
    S().gridArray(1, 2, 5, 5);
    expect(sent()).toEqual([...start, [55, 0, 0], [95, 0, 0]]);
  });

  it("Circular Array", () => {
    place([a(), b()]);
    S().circularArray(2, 10, 0);
    expect(sent()).toEqual([
      [75, 0, 0],
      [115, 0, 0],
      [-45, 0, 180],
      [-75, 0, 180],
    ]);
  });

  it("control: Flip of plain rectangles", () => {
    place([a(), b()]);
    S().flipObjects("horizontal");
    expect(sent()).toEqual([
      [30, 0, 0],
      [0, 0, 0],
    ]);
  });
});

describe("controls", () => {
  const design = () => [
    group("g", [triangle("a", 0, 0, 30), group("i", [ell("b", 50, 5)], 35)], 10),
    dot(),
  ];

  const commands: Array<[string, () => void]> = [
    ["Flip", () => S().flipObjects("horizontal")],
    ["Ungroup", () => S().ungroupSelected()],
    ["Rotate 90", () => S().rotate90("cw")],
    ["Grid Array", () => S().gridArray(2, 2, 5, 5)],
    ["Circular Array", () => S().circularArray(6, 10, 0)],
  ];

  it.each(commands)("one undo takes back %s", (_name, run) => {
    place(design());
    const before = outline(objects());
    run();
    expect(S().undoStack).toHaveLength(1);
    S().undo();
    expect(objects().map((o) => o.id)).toEqual(["g", "dot"]);
    expectPoints(outline(objects()), before);
  });

  it.each(commands.slice(3))("%s gives copies ids and points of their own", (_name, run) => {
    place(design());
    run();
    const all = (o: DesignObject): DesignObject[] => [o, ...(o.children ?? []).flatMap(all)];
    const every = objects().flatMap(all);
    expect(new Set(every.map((o) => o.id)).size).toBe(every.length);
    const points = every.flatMap((o) => (o.points ? [o.points] : []));
    expect(new Set(points).size).toBe(points.length);
  });

  it("locking a part does not hold it back from these commands", () => {
    place([{ ...big(), locked: true }, dot()]);
    S().flipObjects("horizontal");
    expect(one("big").points![0].x).toBeCloseTo(63, 6);
    expect(one("big").locked).toBe(true);
  });
});
