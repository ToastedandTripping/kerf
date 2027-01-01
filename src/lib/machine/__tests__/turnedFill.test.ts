/**
 * Turned fills, the request side: a turned ellipse in a group is sent turned.
 *
 * The expected requests are built here from the design with plain arithmetic.
 * Curves are sampled with the app's own sampler, which this change does not
 * touch.
 *
 * Two recordings, both made by this file and by nothing else:
 *   - src-tauri/tests/golden/17_turned_fills.json, the design and its engine
 *     requests, which the Rust golden 17 test reads;
 *   - fixtures/turnedFill.unchanged.json, requests that must not change. Record
 *     it on the commit before the generator change.
 *
 *   RECORD_TURNED_BASELINE=1 npx vitest run src/lib/machine/__tests__/turnedFill.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { toCutObjectsForTest } from "../gcodeGen";
import { sampleBezierPath } from "../../geometry";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { DesignObject, Layer, PathPoint } from "../../../app/types";

const REQUESTS_17 = resolve(__dirname, "../../../../src-tauri/tests/golden/17_turned_fills.json");
const UNCHANGED = resolve(__dirname, "fixtures/turnedFill.unchanged.json");
const RECORD = process.env.RECORD_TURNED_BASELINE === "1";

type Pt = { x: number; y: number };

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

/** The 64 points an ellipse is sent as, from the box it is drawn in. */
function ellipse64(x: number, y: number, w: number, h: number): Pt[] {
  return Array.from({ length: 64 }, (_, i) => {
    const a = (2 * Math.PI * i) / 64;
    return { x: x + w / 2 + (Math.cos(a) * w) / 2, y: y + h / 2 + (Math.sin(a) * h) / 2 };
  });
}

function bounds(points: Pt[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** A four-anchor circle of curves, anchors at top, left, bottom and right. */
function circle(cx: number, cy: number, r: number): PathPoint[] {
  const k = 0.5522847498 * r;
  return [
    {
      x: cx,
      y: cy - r,
      handleIn: { x: cx + k, y: cy - r },
      handleOut: { x: cx - k, y: cy - r },
    },
    {
      x: cx - r,
      y: cy,
      handleIn: { x: cx - r, y: cy - k },
      handleOut: { x: cx - r, y: cy + k },
    },
    {
      x: cx,
      y: cy + r,
      handleIn: { x: cx - k, y: cy + r },
      handleOut: { x: cx + k, y: cy + r },
    },
    {
      x: cx + r,
      y: cy,
      handleIn: { x: cx + r, y: cy + k },
      handleOut: { x: cx + r, y: cy - k },
    },
  ];
}

// ── objects ─────────────────────────────────────────────────────────────────

function object(
  id: string,
  type: DesignObject["type"],
  box: [number, number, number, number],
  extra: Partial<DesignObject> = {},
  rotation = 0
): DesignObject {
  const [x, y, width, height] = box;
  return {
    id,
    type,
    name: id,
    transform: { x, y, width, height, rotation, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#000000",
    strokeWidth: 1,
    opacity: 1,
    ...extra,
  };
}

function group(
  id: string,
  box: [number, number, number, number],
  rotation: number,
  children: DesignObject[]
): DesignObject {
  return object(id, "group", box, { children }, rotation);
}

function fillLayer(index: number, scanAngle: number, mode: Layer["mode"] = "fill"): Layer {
  return { ...DEFAULT_LAYERS[0], index, name: `Fill ${index}`, mode, interval: 1, scanAngle };
}

// ── golden 17: the design ───────────────────────────────────────────────────

const LAYERS: Layer[] = [fillLayer(0, 0), fillLayer(3, 45), fillLayer(4, 30)];

const PEN: PathPoint[] = [
  { x: 20, y: 110, handleIn: { x: 20, y: 140 }, handleOut: { x: 20, y: 90 } },
  { x: 60, y: 120, handleIn: { x: 60, y: 90 }, handleOut: { x: 60, y: 140 } },
];

const LOPSIDED: PathPoint[] = [
  { x: 200, y: 90 },
  { x: 250, y: 100 },
  { x: 210, y: 140 },
];

const DESIGN: DesignObject[] = [
  object("t_rect", "rectangle", [10, 20, 30, 40], {}, 30),
  group("g_oval", [60, 20, 40, 20], 45, [object("oval", "ellipse", [0, 0, 40, 20])]),
  group("g_circle", [110, 20, 20, 20], 45, [
    object("ring", "path", [0, 0, 20, 20], { points: circle(10, 10, 10), closed: true }),
  ]),
  object("pen", "path", [20, 110, 40, 10], { points: PEN, closed: true }),
  object("lvl_rect", "rectangle", [120, 90, 30, 40], { layerIndex: 3 }),
  object("lopsided", "path", [200, 90, 50, 50], {
    points: LOPSIDED,
    closed: true,
    layerIndex: 4,
  }),
];

/** A group's children sit on the layer they carry, so ask by top-level layer. */
function onLayer(index: number): DesignObject[] {
  return DESIGN.filter((o) => o.layerIndex === index);
}

// ── golden 17: the requests, worked out here ────────────────────────────────

function cutLayer(mode: string, scanAngle: number) {
  return {
    mode,
    power: 50,
    powerMin: 0,
    speed: 6000,
    passes: 1,
    powerMode: "variable",
    interval: 1,
    airAssist: false,
    cutInnerFirst: true,
    dither: "floydSteinberg",
    scanAngle,
    angleIncrement: 0,
    overcut: 0,
    leadIn: 0,
    leadOut: 0,
    overscan: 0.5,
    bidirectional: true,
    crossHatch: false,
    scanningOffset: 0,
    tabSpacing: 0,
    tabWidth: 2,
    perforationCut: 0,
    perforationSkip: 0,
    fillOrder: "sequential",
  };
}

function cutObject(
  id: string,
  objType: string,
  box: { x: number; y: number; width: number; height: number },
  paths: Array<{ points: Pt[]; closed: boolean }>,
  rotation: number,
  layerIndex: number,
  layer: ReturnType<typeof cutLayer>,
  groupId?: string
) {
  return {
    id,
    objType,
    ...box,
    paths,
    cornerRadius: null,
    rotation,
    priority: 0,
    ...(groupId ? { groupId } : {}),
    layerIndex,
    layer,
  };
}

function expectedRequests() {
  const oval = ellipse64(60, 20, 40, 20).map((p) => turn(p, { x: 80, y: 30 }, 45));
  const centre = { x: 120, y: 30 };
  const turnAbout = (p: Pt) => turn(p, centre, 45);
  const ring = circle(120, 30, 10).map((p) => ({
    ...turnAbout(p),
    handleIn: turnAbout(p.handleIn!),
    handleOut: turnAbout(p.handleOut!),
  }));
  const pen = { points: sampleBezierPath(PEN, true), closed: true };
  const lopsided = { points: LOPSIDED.map((p) => ({ x: p.x, y: p.y })), closed: true };
  // Ungrouped objects are sent first, in design order, then the groups.
  return [
    [
      cutObject(
        "t_rect",
        "rectangle",
        { x: 10, y: 20, width: 30, height: 40 },
        [],
        30,
        0,
        cutLayer("fill", 0)
      ),
      cutObject(
        "pen",
        "path",
        { x: 20, y: 110, width: 40, height: 10 },
        [pen],
        0,
        0,
        cutLayer("maskFill", 0)
      ),
      cutObject(
        "g_oval",
        "path",
        bounds(oval),
        [{ points: oval, closed: true }],
        0,
        0,
        cutLayer("maskFill", 0),
        "g_oval"
      ),
      // The box is the anchors' box; the curve bulges past it.
      cutObject(
        "g_circle",
        "path",
        bounds(ring),
        [{ points: sampleBezierPath(ring, true), closed: true }],
        0,
        0,
        cutLayer("maskFill", 0),
        "g_circle"
      ),
    ],
    [
      cutObject(
        "lvl_rect",
        "rectangle",
        { x: 120, y: 90, width: 30, height: 40 },
        [],
        0,
        3,
        cutLayer("fill", 45)
      ),
    ],
    [
      cutObject(
        "lopsided",
        "path",
        { x: 200, y: 90, width: 50, height: 50 },
        [lopsided],
        0,
        4,
        cutLayer("maskFill", 30)
      ),
    ],
  ];
}

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Deep equality with numbers to 1e-9. */
function expectClose(actual: unknown, wanted: unknown, at: string): void {
  if (typeof wanted === "number") {
    expect(typeof actual, at).toBe("number");
    expect(Math.abs((actual as number) - wanted), `${at}: ${String(actual)}`).toBeLessThan(1e-9);
    return;
  }
  if (wanted !== null && typeof wanted === "object") {
    const a = actual as Record<string, unknown>;
    const w = wanted as Record<string, unknown>;
    expect(Object.keys(a).sort(), at).toEqual(Object.keys(w).sort());
    for (const key of Object.keys(w)) expectClose(a[key], w[key], `${at}.${key}`);
    return;
  }
  expect(actual, at).toBe(wanted);
}

// ── requests that must not change (TF-22) ───────────────────────────────────

function unchangedRequests() {
  const layers = [fillLayer(0, 0)];
  const square: PathPoint[] = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 20 },
    { x: 0, y: 20 },
  ];
  const designs: Record<string, DesignObject[]> = {
    levelGroupedOvalAndCircle: [
      group("g", [10, 10, 70, 20], 0, [
        object("e", "ellipse", [0, 0, 40, 20]),
        object("c", "ellipse", [50, 0, 20, 20]),
      ]),
    ],
    groupedPath: [
      group("g", [10, 10, 20, 20], 30, [
        object("p", "path", [0, 0, 20, 20], { points: square, closed: true }, 20),
      ]),
    ],
    ungroupedTurnedOval: [object("e", "ellipse", [10, 10, 40, 20], {}, 30)],
    ungroupedTurnedRect: [object("r", "rectangle", [10, 10, 30, 40], {}, 30)],
  };
  return Object.fromEntries(
    Object.entries(designs).map(([name, objects]) => [
      name,
      plain(toCutObjectsForTest(objects, layers, null).objects),
    ])
  );
}

// ── tests ───────────────────────────────────────────────────────────────────

beforeAll(() => {
  if (!RECORD) return;
  // Neither file is ever overwritten: delete it to record it again.
  if (!existsSync(REQUESTS_17)) {
    const file = {
      design: { layers: LAYERS, objects: DESIGN },
      workspaceHeight: 200,
      sValueMax: 1000,
      requests: expectedRequests(),
    };
    writeFileSync(REQUESTS_17, `${JSON.stringify(file, null, 1)}\n`);
  }
  if (!existsSync(UNCHANGED)) {
    writeFileSync(UNCHANGED, `${JSON.stringify(unchangedRequests(), null, 1)}\n`);
  }
});

describe("turned fills: what the engine is asked to burn", () => {
  it("TF-14: the generator makes the golden requests from the golden design", () => {
    const actual = LAYERS.map((l) =>
      plain(toCutObjectsForTest(onLayer(l.index), LAYERS, null).objects)
    );
    expectClose(actual, plain(expectedRequests()), "requests");

    expect(existsSync(REQUESTS_17), "record 17_turned_fills.json first").toBe(true);
    const file = JSON.parse(readFileSync(REQUESTS_17, "utf8")) as {
      design: unknown;
      requests: unknown;
    };
    expectClose(file.design, plain({ layers: LAYERS, objects: DESIGN }), "design");
    expectClose(file.requests, plain(expectedRequests()), "file requests");
  });

  it.each(["fill", "fillLine", "offsetFill"] as const)(
    "TF-20: a grouped oval turned 45 is sent turned on %s",
    (mode) => {
      const design = [group("g", [50, 50, 40, 20], 45, [object("e", "ellipse", [0, 0, 40, 20])])];
      const out = toCutObjectsForTest(design, [fillLayer(0, 0, mode)], null).objects;
      const wanted = ellipse64(50, 50, 40, 20).map((p) => turn(p, { x: 70, y: 60 }, 45));

      const fill = out.find((o) => o.layer.mode === "maskFill")!;
      expectClose(plain(fill.paths), [{ points: wanted, closed: true }], "paths");
      expectClose(
        { x: fill.x, y: fill.y, width: fill.width, height: fill.height },
        bounds(wanted),
        "box"
      );
      expect(fill.x).toBeCloseTo(54.19, 2);
      expect(fill.x + fill.width).toBeCloseTo(85.81, 2);
      expect(fill.y).toBeCloseTo(44.19, 2);
      expect(fill.y + fill.height).toBeCloseTo(75.81, 2);
      expect(fill.rotation).toBe(0);

      if (mode === "fillLine") {
        const overlay = out.find((o) => o.layer.mode === "line")!;
        expect(overlay.paths).toEqual(fill.paths);
        expect(overlay.rotation).toBe(0);
      }
    }
  );

  it("TF-20: a grouped circle turned 30 stays a circle and starts elsewhere", () => {
    const design = [group("g", [60, 50, 20, 20], 30, [object("c", "ellipse", [0, 0, 20, 20])])];
    const [fill] = toCutObjectsForTest(design, [fillLayer(0, 0)], null).objects;
    const points = fill.paths[0].points;
    for (const p of points) expect(Math.hypot(p.x - 70, p.y - 60)).toBeCloseTo(10, 9);
    expect(points[0].x).toBeCloseTo(78.66, 2);
    expect(points[0].y).toBeCloseTo(65, 9);
  });

  it("TF-21: an oval's own turn and its group's turn are both applied", () => {
    const design = [
      group("g", [50, 50, 40, 20], 25, [object("e", "ellipse", [0, 0, 40, 20], {}, 20)]),
    ];
    const [fill] = toCutObjectsForTest(design, [fillLayer(0, 0)], null).objects;
    const wanted = ellipse64(50, 50, 40, 20).map((p) => turn(p, { x: 70, y: 60 }, 45));
    expectClose(plain(fill.paths), [{ points: wanted, closed: true }], "paths");
  });

  it("TF-21: an oval two groups deep is turned by both", () => {
    const inner = group("inner", [10, 10, 40, 20], 15, [object("e", "ellipse", [0, 0, 40, 20])]);
    const design = [group("outer", [0, 0, 100, 100], 30, [inner])];
    const [fill] = toCutObjectsForTest(design, [fillLayer(0, 0)], null).objects;
    const c = turn({ x: 30, y: 20 }, { x: 50, y: 50 }, 30);
    const wanted = ellipse64(c.x - 20, c.y - 10, 40, 20).map((p) => turn(p, c, 45));
    expectClose(plain(fill.paths), [{ points: wanted, closed: true }], "paths");
  });

  it("TF-21: a turned oval listed after a level path is turned too", () => {
    const square: PathPoint[] = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 20 },
      { x: 0, y: 20 },
    ];
    const design = [
      group("g", [0, 0, 100, 40], 0, [
        object("p", "path", [0, 0, 20, 20], { points: square, closed: true }),
        object("e", "ellipse", [50, 0, 40, 20], {}, 30),
      ]),
    ];
    const [fill] = toCutObjectsForTest(design, [fillLayer(0, 0)], null).objects;
    const wanted = ellipse64(50, 0, 40, 20).map((p) => turn(p, { x: 70, y: 10 }, 30));
    expectClose(plain(fill.paths[1]), { points: wanted, closed: true }, "second path");
    expectClose(
      { x: fill.x, y: fill.y, width: fill.width, height: fill.height },
      bounds([...square, ...wanted]),
      "box"
    );
  });

  it("TF-22: requests that must not change are the recorded ones", () => {
    expect(existsSync(UNCHANGED), "record turnedFill.unchanged.json first").toBe(true);
    const recorded = JSON.parse(readFileSync(UNCHANGED, "utf8")) as unknown;
    expect(unchangedRequests()).toEqual(recorded);
  });
});
