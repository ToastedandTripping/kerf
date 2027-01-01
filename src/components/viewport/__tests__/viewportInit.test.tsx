/**
 * R2 F1 — the canvas draws on first paint, and a StrictMode double-mount never
 * lets the discarded Pixi app touch the live app's state.
 *
 * pixi.js is replaced by a fake built like the rulers' 2D-context fake: every
 * display object is a Proxy whose unknown property reads return a cached spy
 * (which returns the proxy, so calls chain) and whose writes are stored. The
 * fake therefore does not break the next time Viewport gains a Pixi call.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

vi.mock("opentype.js", () => ({
  default: { load: vi.fn().mockRejectedValue(new Error("no fonts in jsdom")) },
}));

interface FakeNodeT {
  children: FakeNodeT[];
  parent: FakeNodeT | null;
  kind: string;
  calls: Map<string, ReturnType<typeof vi.fn>>;
  [k: string]: unknown;
}

const fake = vi.hoisted(() => {
  const nodes: FakeNodeT[] = [];
  const apps: FakeAppT[] = [];

  interface FakeAppT {
    init: ReturnType<typeof vi.fn>;
    resolveInit: () => void;
    screen: { width: number; height: number };
    canvas: HTMLCanvasElement;
    stage: FakeNodeT;
    destroy: ReturnType<typeof vi.fn>;
  }

  return { nodes, apps } as { nodes: FakeNodeT[]; apps: FakeAppT[] };
});

vi.mock("pixi.js", () => {
  function makePoint() {
    const p = { x: 0, y: 0, set: vi.fn() };
    p.set.mockImplementation((x: number, y?: number) => {
      p.x = x;
      p.y = y ?? x;
    });
    return p;
  }

  class FakeNode {
    constructor(kind: string) {
      const target = this as unknown as FakeNodeT;
      target.kind = kind;
      target.children = [];
      target.parent = null;
      target.calls = new Map();
      target.x = 0;
      target.y = 0;
      target.rotation = 0;
      target.alpha = 1;
      target.width = 0;
      target.height = 0;
      target.position = makePoint();
      target.pivot = makePoint();
      target.scale = makePoint();
      (target.scale as { x: number; y: number }).x = 1;
      (target.scale as { x: number; y: number }).y = 1;
      const own: Record<string, (...a: unknown[]) => unknown> = {
        addChild: (...cs: unknown[]) => {
          for (const c of cs as FakeNodeT[]) {
            c.parent = proxy;
            target.children.push(c);
          }
          return cs[0];
        },
        addChildAt: (c: unknown, i: unknown) => {
          (c as FakeNodeT).parent = proxy;
          target.children.splice(i as number, 0, c as FakeNodeT);
          return c;
        },
        removeChild: (c: unknown) => {
          const i = target.children.indexOf(c as FakeNodeT);
          if (i >= 0) target.children.splice(i, 1);
          (c as FakeNodeT).parent = null;
          return c;
        },
        removeChildren: () => {
          const out = target.children.splice(0);
          for (const c of out) c.parent = null;
          return out;
        },
      };
      for (const [k, fn] of Object.entries(own)) target.calls.set(k, vi.fn(fn));
      const proxy: FakeNodeT = new Proxy(target, {
        get(t, prop, recv) {
          if (typeof prop === "symbol" || prop === "then") return Reflect.get(t, prop, recv);
          if (prop in t) return Reflect.get(t, prop, recv);
          let spy = t.calls.get(prop);
          if (!spy) {
            spy = vi.fn(() => proxy);
            t.calls.set(prop, spy);
          }
          return spy;
        },
        set(t, prop, value) {
          return Reflect.set(t, prop, value);
        },
      }) as unknown as FakeNodeT;
      fake.nodes.push(proxy);
      return proxy;
    }
  }

  class Container extends FakeNode {
    constructor() {
      super("Container");
    }
  }
  class Graphics extends Container {
    constructor() {
      super();
      (this as unknown as FakeNodeT).kind = "Graphics";
    }
  }
  class Sprite extends Container {
    constructor() {
      super();
      (this as unknown as FakeNodeT).kind = "Sprite";
    }
  }
  class Text extends Container {
    constructor(opts?: unknown) {
      super();
      (this as unknown as FakeNodeT).kind = "Text";
      // Kept so a test can read the style the text was built with.
      (this as unknown as FakeNodeT).opts = opts;
    }
  }
  class TextStyle {
    constructor(opts: unknown) {
      Object.assign(this, opts);
    }
  }
  const Texture = { from: vi.fn(() => ({ destroy: vi.fn() })) };

  class Application {
    init: ReturnType<typeof vi.fn>;
    resolveInit!: () => void;
    screen = { width: 800, height: 600 };
    canvas = document.createElement("canvas");
    stage = new Container() as unknown as FakeNodeT;
    destroy = vi.fn();
    constructor() {
      const p = new Promise<void>((res) => {
        this.resolveInit = res;
      });
      this.init = vi.fn(() => p);
      fake.apps.push(this as never);
    }
  }

  return { Application, Container, Graphics, Sprite, Text, TextStyle, Texture };
});

import { render, act, cleanup } from "@testing-library/react";
import { useStore, getDirtyObjectIds } from "../../../app/store";
import type { DesignObject, Layer } from "../../../app/types";
import { DEFAULT_LAYERS } from "../../../app/types";
import { PX_PER_MM } from "../../../lib/constants";
import { Texture } from "pixi.js";
import { buildGroupObject, pathPointsToWorld } from "../../../lib/geometry";
import { clearTextures } from "../textureCache";
import { Viewport } from "../Viewport";
import { CANVAS_COLOURS } from "../layerDisplayColor";

function makeRect(id: string): DesignObject {
  return {
    id,
    type: "rectangle",
    name: `Rect ${id}`,
    transform: { x: 10, y: 10, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };
}

/** Root of a node's parent chain. */
function rootOf(n: FakeNodeT): FakeNodeT {
  let cur = n;
  while (cur.parent) cur = cur.parent;
  return cur;
}

/** Graphics nodes that live in `app`'s stage subtree, in creation order. */
function graphicsOf(app: (typeof fake.apps)[number]): FakeNodeT[] {
  return fake.nodes.filter((n) => n.kind === "Graphics" && rootOf(n) === app.stage);
}

function rectCalls(n: FakeNodeT): unknown[][] {
  return (n.calls.get("rect")?.mock.calls ?? []) as unknown[][];
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
  fake.nodes.length = 0;
  fake.apps.length = 0;
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    workspaceWidth: 500,
    workspaceHeight: 300,
    gridVisible: true,
  });
});

afterEach(() => {
  cleanup();
});

describe("Viewport init (R2 F1)", () => {
  it("draws the bed and grid on first paint with no interaction", async () => {
    render(<Viewport />);
    expect(fake.apps).toHaveLength(1);
    await act(async () => {
      fake.apps[0].resolveInit();
      await flush();
    });
    const gs = graphicsOf(fake.apps[0]);
    const workspace = gs[0];
    const grid = gs[1];
    expect(rectCalls(workspace)).toContainEqual([0, 0, 500 * PX_PER_MM, 300 * PX_PER_MM]);
    expect(grid.calls.get("moveTo")?.mock.calls.length ?? 0).toBeGreaterThan(0);
  });

  it("StrictMode: the discarded app never appends a canvas; the live app draws", async () => {
    const { container } = render(
      <React.StrictMode>
        <Viewport />
      </React.StrictMode>
    );
    expect(fake.apps).toHaveLength(2);
    await act(async () => {
      fake.apps[0].resolveInit();
      await flush();
      fake.apps[1].resolveInit();
      await flush();
    });
    expect(fake.apps[0].canvas.parentNode).toBeNull();
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(fake.apps[1].canvas.parentNode).not.toBeNull();
    const workspace = graphicsOf(fake.apps[1])[0];
    expect(rectCalls(workspace)).toContainEqual([0, 0, 500 * PX_PER_MM, 300 * PX_PER_MM]);
  });

  it("StrictMode, out-of-order init: the discarded app's cleanup never clears the live app's state", async () => {
    render(
      <React.StrictMode>
        <Viewport />
      </React.StrictMode>
    );
    expect(fake.apps).toHaveLength(2);
    const [app1, app2] = fake.apps;

    // init#2 resolves first: app#2 goes live.
    await act(async () => {
      app2.resolveInit();
      await flush();
    });
    await act(async () => {
      useStore.getState().addObject(makeRect("r1"));
      await flush();
    });
    const world = app2.stage.children[0];
    const objectsContainer = world.children[2];
    expect(objectsContainer.children).toHaveLength(1);
    const liveGraphics = graphicsOf(app2);

    // Now init#1 resolves, and its chained cleanup runs.
    await act(async () => {
      app1.resolveInit();
      await flush();
    });
    await act(async () => {
      useStore.getState().updateObject("r1", {
        transform: { x: 12, y: 10, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      });
      await flush();
    });

    expect(app2.destroy).not.toHaveBeenCalled();
    expect(app1.destroy).toHaveBeenCalledTimes(1);
    expect(objectsContainer.children).toHaveLength(1);
    for (const g of liveGraphics) {
      expect(g.calls.get("destroy")?.mock.calls.length ?? 0).toBe(0);
    }
  });
});

/** Live app#0's world children: [workspace, grid, objects, drawing, overlay]. */
function worldOf(app: (typeof fake.apps)[number]): FakeNodeT {
  return app.stage.children[0];
}

async function mountLive(strict = false) {
  render(
    strict ? (
      <React.StrictMode>
        <Viewport />
      </React.StrictMode>
    ) : (
      <Viewport />
    )
  );
  await act(async () => {
    for (const app of fake.apps) {
      app.resolveInit();
      await flush();
    }
  });
  return fake.apps[fake.apps.length - 1];
}

describe("the grid never holds the window", () => {
  const before = useStore.getState().gridSize;
  afterEach(() => useStore.setState({ gridSize: before }));

  /** Counts grid lines from now on, and stops a loop that would not end. */
  function countLines(app: (typeof fake.apps)[number]) {
    const grid = worldOf(app).children[1];
    let lines = 0;
    grid.calls.set(
      "moveTo",
      vi.fn(() => {
        if (++lines > 50_000) throw new Error("the grid loop does not end");
        return grid;
      })
    );
    return () => lines;
  }

  // Set past the setter, so that the loop's own guard is what is tested.
  it.each([
    ["a minus spacing", { gridSize: -5 }],
    ["a spacing of zero", { gridSize: 0 }],
    ["a tiny spacing", { gridSize: 0.0001 }],
    ["a bed typed with too many digits", { workspaceWidth: 5_000_000 }],
  ])("%s draws no grid and returns", async (_name, change) => {
    const lines = countLines(await mountLive());
    await act(async () => {
      useStore.setState(change);
      await flush();
    });
    expect(lines()).toBe(0);
  });

  it("the smallest spacing allowed is still drawn on a 3 m bed", async () => {
    const lines = countLines(await mountLive());
    await act(async () => {
      useStore.setState({ gridSize: 0.5, workspaceWidth: 3000 });
      await flush();
    });
    expect(lines()).toBeGreaterThan(6000);
  });
});

describe("Viewport draw wiring (R2 Stage 2.5)", () => {
  const originalDecode = HTMLImageElement.prototype.decode;
  let decodeResolvers: Array<() => void> = [];

  beforeEach(() => {
    clearTextures();
    decodeResolvers = [];
    HTMLImageElement.prototype.decode = function () {
      return new Promise<void>((r) => {
        decodeResolvers.push(r);
      });
    };
    vi.mocked(Texture.from).mockClear();
    useStore.setState({
      activeTool: "select",
      camera: { x: 0, y: 0, zoom: 1 },
      drawingObject: null,
      nodeEditState: { pathId: null, selectedNodeIndex: null },
    });
  });

  afterEach(() => {
    HTMLImageElement.prototype.decode = originalDecode;
    clearTextures();
  });

  it("objects already in the store draw on first paint under StrictMode", async () => {
    useStore.getState().addObject(makeRect("pre"));
    const live = await mountLive(true);
    expect(worldOf(live).children[2].children).toHaveLength(1);
    expect(fake.apps[0].stage.children).toHaveLength(0);
  });

  it("a pending image draws nothing, then appears as a Sprite once decoded", async () => {
    const live = await mountLive();
    await act(async () => {
      useStore
        .getState()
        .addObject({ ...makeRect("img"), type: "image", imageData: "data:image/png;base64,AAAA" });
      await flush();
    });
    const oc = worldOf(live).children[2];
    expect(oc.children).toHaveLength(0);
    await act(async () => {
      decodeResolvers[0]();
      await flush();
    });
    expect(oc.children).toHaveLength(1);
    expect(oc.children[0].kind).toBe("Sprite");
  });

  it("removing an image object destroys its texture", async () => {
    await mountLive();
    await act(async () => {
      useStore
        .getState()
        .addObject({ ...makeRect("img2"), type: "image", imageData: "data:image/png;base64,AAAA" });
      await flush();
    });
    await act(async () => {
      decodeResolvers[0]();
      await flush();
    });
    const tex = vi.mocked(Texture.from).mock.results[0].value as {
      destroy: ReturnType<typeof vi.fn>;
    };
    expect(tex.destroy).not.toHaveBeenCalled();
    await act(async () => {
      useStore.getState().removeObjects(["img2"]);
      await flush();
    });
    expect(tex.destroy).toHaveBeenCalled();
  });

  it("moving a template text rebuilds it (its frame cannot move in place)", async () => {
    const live = await mountLive();
    const tpl: DesignObject = {
      ...makeRect("tpl"),
      type: "text",
      text: "Part {serial}",
      fontSize: 10,
      fontFamily: "sans-serif",
    };
    await act(async () => {
      useStore.getState().addObject(tpl);
      await flush();
    });
    const oc = worldOf(live).children[2];
    const before = oc.children[0];
    expect(before.kind).toBe("Container");
    await act(async () => {
      useStore.getState().updateObject("tpl", { transform: { ...tpl.transform, x: 30 } });
      await flush();
    });
    expect(oc.children).toHaveLength(1);
    expect(oc.children[0]).not.toBe(before);
  });

  it("a selection made before init draws its overlay on first paint", async () => {
    useStore.getState().addObject(makeRect("sel"));
    useStore.getState().setSelectedIds(["sel"]);
    const live = await mountLive();
    expect(rectCalls(worldOf(live).children[4]).length).toBeGreaterThan(0);
  });

  it("a drawing object present before init draws on first paint", async () => {
    useStore.setState({ drawingObject: makeRect("draw") });
    const live = await mountLive();
    expect(rectCalls(worldOf(live).children[3])).toContainEqual([
      10 * PX_PER_MM,
      10 * PX_PER_MM,
      20 * PX_PER_MM,
      20 * PX_PER_MM,
    ]);
  });

  it("the single-select rotate circle is drawn 20 screen px above the top edge", async () => {
    useStore.getState().addObject(makeRect("rot"));
    useStore.getState().setSelectedIds(["rot"]);
    const live = await mountLive();
    const circles = (worldOf(live).children[4].calls.get("circle")?.mock.calls ?? []) as number[][];
    expect(circles.length).toBeGreaterThan(0);
    // rect top-centre (20 mm, 10 mm) at zoom 1: circle at y = 10*PX_PER_MM - 20 px
    for (const [x, y] of circles) {
      expect(x).toBeCloseTo(20 * PX_PER_MM, 6);
      expect(y).toBeCloseTo(10 * PX_PER_MM - 20, 6);
    }
  });

  it("node anchors on a rotated path are drawn at their rotated (world) positions", async () => {
    const path: DesignObject = {
      ...makeRect("np"),
      type: "path",
      transform: { x: 10, y: 10, width: 30, height: 30, rotation: 30, scaleX: 1, scaleY: 1 },
      points: [
        { x: 10, y: 10 },
        { x: 40, y: 10 },
        { x: 40, y: 40 },
      ],
      closed: true,
    };
    useStore.getState().addObject(path);
    useStore.setState({
      activeTool: "node",
      nodeEditState: { pathId: "np", selectedNodeIndex: null },
    });
    const live = await mountLive();
    const rects = rectCalls(worldOf(live).children[4]) as number[][];
    const world = pathPointsToWorld(useStore.getState().objectsById.get("np")!);
    for (const p of world) {
      const hit = rects.some(
        ([x, y]) =>
          Math.abs(x - (p.x * PX_PER_MM - 3)) < 1e-6 && Math.abs(y - (p.y * PX_PER_MM - 3)) < 1e-6
      );
      expect(hit).toBe(true);
    }
  });
});

describe("camera at go-live (R2 Stage 2.5, Razor RW1)", () => {
  for (const strict of [false, true]) {
    it("world is positioned by the centred camera at go-live, strict=" + strict, async () => {
      useStore.setState({ camera: { x: 0, y: 0, zoom: 1 } });
      const live = await mountLive(strict);
      const w = worldOf(live);
      const cam = useStore.getState().camera;
      expect(cam.x).toBeCloseTo(400 - (500 * PX_PER_MM) / 2, 6);
      expect(w.x).toBeCloseTo(cam.x, 6);
      expect(w.y).toBeCloseTo(cam.y, 6);
    });
  }
});

/**
 * Canvas B10: shapes in their layer's colour, a steady 1.5 px line, a white
 * selection outline and a prompt on the empty bed.
 *
 * Work is counted, not timed: a spy call is one draw call, on any machine.
 */
describe("layer colours and steady line weight (canvas B10)", () => {
  const ENGRAVE = 0xe24a4a;
  const SCORE = 0x4ae28a;
  const CUT = 0x4a90e2;
  const originalDecode = HTMLImageElement.prototype.decode;

  interface StrokeStyle {
    width: number;
    color: number;
    alpha: number;
  }

  function count(n: FakeNodeT, name: string): number {
    return n.calls.get(name)?.mock.calls.length ?? 0;
  }
  function strokeStyles(n: FakeNodeT): StrokeStyle[] {
    return (n.calls.get("setStrokeStyle")?.mock.calls ?? []).map((c) => c[0] as StrokeStyle);
  }
  function lastStyle(n: FakeNodeT): StrokeStyle {
    const all = strokeStyles(n);
    return all[all.length - 1];
  }
  /** The container the shapes are drawn into. */
  function shapesOf(app: (typeof fake.apps)[number]): FakeNodeT {
    return worldOf(app).children[2];
  }
  /** The very same display objects, in order. Identity, because a deep
   *  comparison of two fakes passes whatever they hold. */
  function sameNodes(now: FakeNodeT[], then: FakeNodeT[]): boolean {
    return now.length === then.length && now.every((n, i) => n === then[i]);
  }
  function total(nodes: FakeNodeT[], name: string): number {
    return nodes.reduce((sum, n) => sum + count(n, name), 0);
  }
  function textFill(n: FakeNodeT): unknown {
    return (n.opts as { style: { fill: unknown } }).style.fill;
  }
  function contour(id: string, i: number): DesignObject {
    const x = (i % 50) * 8;
    const y = Math.floor(i / 50) * 6;
    return {
      ...makeRect(id),
      type: "path",
      layerIndex: i % 6,
      stroke: "#000000",
      transform: { x, y, width: 5, height: 5, rotation: 0, scaleX: 1, scaleY: 1 },
      points: [
        { x, y },
        { x: x + 5, y },
        { x: x + 5, y: y + 5 },
        { x, y: y + 5 },
      ],
      closed: true,
    };
  }
  function setObjects(objects: DesignObject[]) {
    useStore.setState({ objects, objectsById: new Map(objects.map((o) => [o.id, o])) });
  }
  function recolour(index: number, color: string) {
    useStore.setState({
      layers: useStore.getState().layers.map((l) => (l.index === index ? { ...l, color } : l)),
    });
  }
  async function zoomTo(zoom: number) {
    await act(async () => {
      useStore.getState().setCamera({ zoom });
      await flush();
    });
  }
  async function wait(ms: number) {
    await act(async () => {
      vi.advanceTimersByTime(ms);
      await flush();
    });
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    clearTextures();
    HTMLImageElement.prototype.decode = function () {
      return Promise.resolve();
    };
    vi.mocked(Texture.from).mockClear();
    useStore.setState({
      layers: DEFAULT_LAYERS.map((l): Layer => ({ ...l })),
      activeTool: "select",
      camera: { x: 0, y: 0, zoom: 1 },
      drawingObject: null,
      nodeEditState: { pathId: null, selectedNodeIndex: null },
      jobRunning: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    HTMLImageElement.prototype.decode = originalDecode;
    clearTextures();
    useStore.setState({ layers: DEFAULT_LAYERS, jobRunning: false });
  });

  it("a black filled shape on Engrave draws red, tinted, and stays black in the store", async () => {
    const black = { ...makeRect("blk"), stroke: "#000000", fill: "#000000", strokeWidth: 0.1 };
    useStore.getState().addObject(black);
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(strokeStyles(g)).toEqual([{ width: 1.5, color: ENGRAVE, alpha: 1 }]);
    expect(g.calls.get("fill")?.mock.calls).toEqual([[{ color: ENGRAVE, alpha: 0.3 }]]);
    expect(count(g, "stroke")).toBe(1);
    expect(useStore.getState().objectsById.get("blk")).toEqual(black);
  });

  it("a shape the file left unfilled is tinted on Engrave: it will burn solid", async () => {
    useStore.getState().addObject({ ...makeRect("open"), layerIndex: 0, fill: null });
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(g.calls.get("fill")?.mock.calls).toEqual([[{ color: ENGRAVE, alpha: 0.3 }]]);
    expect(count(g, "stroke")).toBe(1);
  });

  it("a shape the file filled is not tinted on Cut: only its outline is cut", async () => {
    useStore.getState().addObject({ ...makeRect("painted"), layerIndex: 2, fill: "#000000" });
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(count(g, "fill")).toBe(0);
    expect(count(g, "stroke")).toBe(1);
    expect(lastStyle(g).color).toBe(CUT);
  });

  it("changing a layer's mode redraws its shapes once, with or without the tint", async () => {
    useStore.getState().addObject({ ...makeRect("m1"), layerIndex: 2 });
    useStore.getState().addObject({ ...makeRect("m2"), layerIndex: 2 });
    const live = await mountLive();
    const shapes = [...shapesOf(live).children];
    expect(total(shapes, "fill")).toBe(0);
    const setMode = async (mode: Layer["mode"]) => {
      await act(async () => {
        useStore.setState({
          layers: useStore.getState().layers.map((l) => (l.index === 2 ? { ...l, mode } : l)),
        });
        await flush();
      });
    };
    await setMode("fill");
    expect(total(shapes, "clear")).toBe(2);
    expect(total(shapes, "stroke")).toBe(4);
    expect(shapes[0].calls.get("fill")?.mock.calls).toEqual([[{ color: CUT, alpha: 0.3 }]]);
    expect(shapes[1].calls.get("fill")?.mock.calls).toEqual([[{ color: CUT, alpha: 0.3 }]]);
    // Back to a line layer: one more redraw each, and no new tint.
    await setMode("line");
    expect(total(shapes, "clear")).toBe(4);
    expect(total(shapes, "fill")).toBe(2);
    expect(sameNodes(shapesOf(live).children, shapes)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("TF-33: a sharp rectangle turned on Engrave is one filled outline, with no second box", async () => {
    useStore.getState().addObject({
      ...makeRect("turned"),
      layerIndex: 0,
      transform: { x: 10, y: 20, width: 30, height: 40, rotation: 90, scaleX: 1, scaleY: 1 },
    });
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    // One rectangle, the outline itself, filled and then stroked.
    expect(rectCalls(g)).toEqual([
      [10 * PX_PER_MM, 20 * PX_PER_MM, 30 * PX_PER_MM, 40 * PX_PER_MM],
    ]);
    expect(g.calls.get("fill")?.mock.calls).toEqual([[{ color: ENGRAVE, alpha: 0.3 }]]);
    expect(count(g, "stroke")).toBe(1);
  });

  it("a scan angle on the layer leaves the tint as it is", async () => {
    useStore.setState({
      layers: useStore.getState().layers.map((l) => (l.index === 0 ? { ...l, scanAngle: 45 } : l)),
    });
    useStore.getState().addObject({ ...makeRect("slant"), layerIndex: 0 });
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(g.calls.get("fill")?.mock.calls).toEqual([[{ color: ENGRAVE, alpha: 0.3 }]]);
  });

  it("outlines apart in a group are tinted; where two touch, neither is", async () => {
    const child = (id: string, x: number): DesignObject => ({
      ...contour(id, 0),
      layerIndex: 0,
      transform: { x, y: 10, width: 5, height: 5, rotation: 0, scaleX: 1, scaleY: 1 },
      points: [
        { x, y: 10 },
        { x: x + 5, y: 10 },
        { x: x + 5, y: 15 },
        { x, y: 15 },
      ],
    });
    const grouped = (bx: number) =>
      buildGroupObject([child("a", 10), child("b", bx)], "grp", "Group", 0);
    useStore.getState().addObject(grouped(30));
    const live = await mountLive();
    const [a, b] = shapesOf(live).children;
    // Apart in one group: each burns as it would alone, so each is tinted.
    expect(count(a, "fill")).toBe(1);
    expect(count(b, "fill")).toBe(1);
    await act(async () => {
      // "b" is moved onto "a". Only "b" is named as changed, as in a drag.
      setObjects([grouped(12)]);
      getDirtyObjectIds().add("b");
      await flush();
    });
    expect(sameNodes(shapesOf(live).children, [a, b])).toBe(true);
    // Both were redrawn without a tint, "a" although nothing named it.
    expect(count(a, "clear")).toBe(1);
    expect(count(a, "stroke")).toBe(2);
    expect(count(a, "fill")).toBe(1);
    expect(count(b, "clear")).toBe(1);
    expect(count(b, "fill")).toBe(1);
    await act(async () => {
      setObjects([grouped(30)]);
      getDirtyObjectIds().add("b");
      await flush();
    });
    // Apart again: both tints come back.
    expect(count(a, "fill")).toBe(2);
    expect(count(b, "fill")).toBe(2);
  });

  it("turning a layer's output off takes the tint away, and on brings it back", async () => {
    useStore.getState().addObject({ ...makeRect("out"), layerIndex: 0 });
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(count(g, "fill")).toBe(1);
    const setOutput = async (output: boolean) => {
      await act(async () => {
        useStore.setState({
          layers: useStore.getState().layers.map((l) => (l.index === 0 ? { ...l, output } : l)),
        });
        await flush();
      });
    };
    await setOutput(false);
    expect(count(g, "clear")).toBe(1);
    expect(count(g, "fill")).toBe(1);
    // The outline stays, in the layer's colour, as something to line up against.
    expect(count(g, "stroke")).toBe(2);
    expect(lastStyle(g).color).toBe(ENGRAVE);
    await setOutput(true);
    expect(count(g, "fill")).toBe(2);
  });

  it("the colour follows the layer's index after the list is reordered", async () => {
    useStore.setState({ layers: [...useStore.getState().layers].reverse() });
    useStore.getState().addObject({ ...makeRect("onCut"), layerIndex: 2, stroke: "#000000" });
    useStore.getState().addObject({ ...makeRect("onScore"), layerIndex: 1, stroke: "#000000" });
    const live = await mountLive();
    const [onCut, onScore] = shapesOf(live).children;
    expect(lastStyle(onCut).color).toBe(CUT);
    expect(lastStyle(onScore).color).toBe(SCORE);
  });

  it("moving a shape to another layer redraws it in that layer's colour", async () => {
    useStore.getState().addObject({ ...makeRect("mv"), layerIndex: 2 });
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(lastStyle(g).color).toBe(CUT);
    await act(async () => {
      useStore.getState().updateObject("mv", { layerIndex: 0 });
      await flush();
    });
    expect(shapesOf(live).children[0]).toBe(g);
    expect(lastStyle(g).color).toBe(ENGRAVE);
  });

  it("a layer's new colour reaches every shape, even with another one mid-edit", async () => {
    useStore.getState().addObject({ ...makeRect("a"), layerIndex: 0 });
    useStore.getState().addObject({ ...makeRect("b"), layerIndex: 0 });
    const live = await mountLive();
    const [a, b] = shapesOf(live).children;
    await act(async () => {
      // Shape "a" is marked as the only one that changed, as in a drag, and
      // the layer is recoloured in the same pass.
      getDirtyObjectIds().add("a");
      recolour(0, "#00ff00");
      await flush();
    });
    expect(lastStyle(a).color).toBe(0x00ff00);
    expect(lastStyle(b).color).toBe(0x00ff00);
  });

  it("a layer colour that is not hex draws light grey and does not throw", async () => {
    recolour(0, "red");
    useStore.getState().addObject({ ...makeRect("odd"), layerIndex: 0, fill: "#000000" });
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(lastStyle(g).color).toBe(CANVAS_COLOURS.unreadable);
    expect(Number.isNaN(lastStyle(g).color)).toBe(false);
  });

  it("text follows its layer and is rebuilt when the layer's colour changes", async () => {
    const text: DesignObject = {
      ...makeRect("txt"),
      type: "text",
      text: "Hello",
      fontSize: 10,
      fontFamily: "sans-serif",
      layerIndex: 1,
      fill: "#000000",
      stroke: "#000000",
    };
    useStore.getState().addObject(text);
    const live = await mountLive();
    const before = shapesOf(live).children[0];
    expect(before.kind).toBe("Text");
    expect(textFill(before)).toBe(SCORE);
    await act(async () => {
      recolour(1, "#00ff00");
      await flush();
    });
    const after = shapesOf(live).children[0];
    expect(after).not.toBe(before);
    expect(textFill(after)).toBe(0x00ff00);
    expect(useStore.getState().objectsById.get("txt")).toEqual(text);
  });

  it("an image is untouched by a layer's colour and by a zoom", async () => {
    const live = await mountLive();
    await act(async () => {
      useStore.getState().addObject({
        ...makeRect("img"),
        type: "image",
        imageData: "data:image/png;base64,AAAA",
        layerIndex: 0,
      });
      await flush();
    });
    await act(async () => {
      await flush();
    });
    expect(shapesOf(live).children).toHaveLength(1);
    const sprite = shapesOf(live).children[0];
    expect(sprite.kind).toBe("Sprite");
    const made = fake.nodes.length;
    await act(async () => {
      recolour(0, "#00ff00");
      await flush();
    });
    await zoomTo(4);
    await wait(150);
    expect(sameNodes(shapesOf(live).children, [sprite])).toBe(true);
    expect(fake.nodes.length).toBe(made);
    expect(Texture.from).toHaveBeenCalledTimes(1);
    expect(count(sprite, "setStrokeStyle")).toBe(0);
  });

  it("the shape being drawn takes its layer's colour and the steady width", async () => {
    useStore.setState({
      drawingObject: { ...makeRect("draw"), layerIndex: 1, stroke: "#000000" },
    });
    const live = await mountLive();
    expect(lastStyle(worldOf(live).children[3])).toEqual({ width: 1.5, color: SCORE, alpha: 1 });
  });

  it("lines are 1.5 px at 25, 100 and 400 per cent once the zoom has settled", async () => {
    useStore.getState().addObject(makeRect("w"));
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(lastStyle(g).width * 1).toBeCloseTo(1.5, 10);
    await zoomTo(4);
    await wait(150);
    expect(lastStyle(g).width).toBeCloseTo(0.375, 10);
    expect(lastStyle(g).width * 4).toBeCloseTo(1.5, 10);
    await zoomTo(0.25);
    await wait(150);
    expect(lastStyle(g).width).toBeCloseTo(6, 10);
    expect(lastStyle(g).width * 0.25).toBeCloseTo(1.5, 10);
    expect(shapesOf(live).children[0]).toBe(g);
  });

  it("a run of zoom steps redraws once, 150 ms after the last one, and not before", async () => {
    useStore.getState().addObject(makeRect("z"));
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    expect(count(g, "stroke")).toBe(1);
    await zoomTo(1.1);
    await wait(100);
    await zoomTo(1.21);
    await wait(100);
    await zoomTo(1.331);
    // 200 ms into the gesture, and nothing has been redrawn.
    expect(count(g, "stroke")).toBe(1);
    expect(count(g, "clear")).toBe(0);
    await wait(149);
    expect(count(g, "stroke")).toBe(1);
    await wait(1);
    expect(count(g, "stroke")).toBe(2);
    expect(count(g, "clear")).toBe(1);
    expect(lastStyle(g).width).toBeCloseTo(1.5 / 1.331, 10);
    // Nothing is left waiting, and time alone draws nothing more.
    expect(vi.getTimerCount()).toBe(0);
    await wait(1000);
    expect(count(g, "stroke")).toBe(2);
  });

  it("a zoom that comes back to where it started redraws nothing", async () => {
    useStore.getState().addObject(makeRect("back"));
    const live = await mountLive();
    const g = shapesOf(live).children[0];
    await zoomTo(2);
    await wait(50);
    await zoomTo(1);
    expect(vi.getTimerCount()).toBe(0);
    await wait(1000);
    expect(count(g, "stroke")).toBe(1);
    expect(count(g, "clear")).toBe(0);
  });

  it("a settled zoom leaves text as it is, template text included", async () => {
    useStore.getState().addObject({
      ...makeRect("tpl"),
      type: "text",
      text: "Part {serial}",
      fontSize: 10,
      fontFamily: "sans-serif",
    });
    useStore.getState().addObject({
      ...makeRect("plain"),
      type: "text",
      text: "Plain",
      fontSize: 10,
      fontFamily: "sans-serif",
    });
    const live = await mountLive();
    const before = [...shapesOf(live).children];
    expect(before.map((n) => n.kind)).toEqual(["Container", "Text"]);
    const made = fake.nodes.length;
    await zoomTo(3);
    await wait(150);
    expect(sameNodes(shapesOf(live).children, before)).toBe(true);
    expect(fake.nodes.length).toBe(made);
  });

  it("2,000 contours: one stroke each to draw, one each per settled zoom, none for a job", async () => {
    const N = 2000;
    setObjects(Array.from({ length: N }, (_, i) => contour(`c${i}`, i)));
    const live = await mountLive();
    const shapes = [...shapesOf(live).children];
    expect(shapes).toHaveLength(N);

    // First paint: one style and one stroke per contour, and one tint for each
    // of the 334 that sit on Engrave, the one layer that fills.
    const onEngrave = 334;
    expect(total(shapes, "setStrokeStyle")).toBe(N);
    expect(total(shapes, "stroke")).toBe(N);
    expect(total(shapes, "fill")).toBe(onEngrave);
    expect(total(shapes, "clear")).toBe(0);
    const made = fake.nodes.length;

    // Twenty zoom steps, 10 ms apart: nothing is redrawn while they arrive.
    let zoom = 1;
    for (let i = 0; i < 20; i++) {
      zoom *= 1.1;
      await zoomTo(zoom);
      await wait(10);
    }
    expect(total(shapes, "stroke")).toBe(N);
    expect(total(shapes, "clear")).toBe(0);

    // 150 ms after the last step: exactly one redraw of each.
    await wait(150);
    expect(total(shapes, "clear")).toBe(N);
    expect(total(shapes, "setStrokeStyle")).toBe(2 * N);
    expect(total(shapes, "stroke")).toBe(2 * N);
    expect(total(shapes, "fill")).toBe(2 * onEngrave);
    expect(lastStyle(shapes[0]).width * zoom).toBeCloseTo(1.5, 10);
    expect(lastStyle(shapes[N - 1]).width * zoom).toBeCloseTo(1.5, 10);

    // A job starting, running and stopping draws nothing and arms no timer.
    await act(async () => {
      const store = useStore.getState();
      store.setJobRunning(true);
      store.setMachineState("run");
      for (let i = 1; i <= 10; i++) {
        store.setJobProgress(i / 10);
        store.setMachinePosition({ x: i, y: i, z: 0 });
      }
      store.setMachineState("idle");
      store.setJobRunning(false);
      await flush();
    });
    expect(vi.getTimerCount()).toBe(0);
    await wait(1000);
    expect(total(shapes, "clear")).toBe(N);
    expect(total(shapes, "stroke")).toBe(2 * N);
    // Nothing was rebuilt at any point: the same 2,000 display objects.
    expect(sameNodes(shapesOf(live).children, shapes)).toBe(true);
    expect(fake.nodes.length).toBe(made);
  });

  it("the selection outline is white on a dark halo, never the layer's colour", async () => {
    useStore.getState().addObject({ ...makeRect("sel"), layerIndex: 2 });
    useStore.getState().setSelectedIds(["sel"]);
    const live = await mountLive();
    const styles = strokeStyles(worldOf(live).children[4]);
    expect(styles[0]).toEqual({ width: 3, color: 0x000000, alpha: 0.5 });
    expect(styles[1]).toEqual({ width: 1, color: 0xffffff, alpha: 0.85 });
    // Both are drawn round the shape itself.
    const box = [10 * PX_PER_MM, 10 * PX_PER_MM, 20 * PX_PER_MM, 20 * PX_PER_MM];
    expect(
      rectCalls(worldOf(live).children[4]).filter((c) => c.join() === box.join())
    ).toHaveLength(2);
  });

  it("the outline round several selected shapes is white on a halo too", async () => {
    useStore.getState().addObject({ ...makeRect("s1"), layerIndex: 0 });
    useStore.getState().addObject({
      ...makeRect("s2"),
      layerIndex: 1,
      transform: { x: 60, y: 60, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    useStore.getState().setSelectedIds(["s1", "s2"]);
    const live = await mountLive();
    const styles = strokeStyles(worldOf(live).children[4]);
    const white = styles.filter((s) => s.color === 0xffffff && s.alpha === 0.85 && s.width === 1);
    const halo = styles.filter((s) => s.color === 0x000000 && s.alpha === 0.5 && s.width === 3);
    // One pair per shape and one for the box round them all.
    expect(white).toHaveLength(3);
    expect(halo).toHaveLength(3);
    expect(styles.some((s) => s.color === ENGRAVE || s.color === SCORE)).toBe(false);
  });

  describe("a large selection draws one outer box and no box per shape", () => {
    async function selectAll(n: number) {
      const objects = Array.from({ length: n }, (_, i) => contour(`s${i}`, i));
      setObjects(objects);
      useStore.getState().setSelectedIds(objects.map((o) => o.id));
      const live = await mountLive();
      const overlay = worldOf(live).children[4];
      const styles = strokeStyles(overlay);
      return {
        white: styles.filter((s) => s.color === 0xffffff && s.alpha === 0.85).length,
        halo: styles.filter((s) => s.color === 0x000000 && s.alpha === 0.5).length,
        styles: styles.length,
        rects: rectCalls(overlay).length,
        strokes: count(overlay, "stroke"),
      };
    }

    it("20 shapes: a box each and the one round them all", async () => {
      const drawn = await selectAll(20);
      expect(drawn.white).toBe(21);
      expect(drawn.halo).toBe(21);
    });

    it("21 shapes: only the one round them all", async () => {
      const drawn = await selectAll(21);
      expect(drawn.white).toBe(1);
      expect(drawn.halo).toBe(1);
    });

    it("1,000 shapes: still one, and not one draw call more than for 21", async () => {
      const few = await selectAll(21);
      cleanup();
      fake.nodes.length = 0;
      fake.apps.length = 0;
      const many = await selectAll(1000);
      expect(many.white).toBe(1);
      expect(many.halo).toBe(1);
      expect(many.styles).toBe(few.styles);
      expect(many.rects).toBe(few.rects);
      expect(many.strokes).toBe(few.strokes);
    });
  });

  it("the bed outline is drawn at 0.18 and the bed in its own colour", async () => {
    const live = await mountLive();
    const bed = worldOf(live).children[0];
    expect(lastStyle(bed)).toEqual({ width: 1, color: 0xffffff, alpha: 0.18 });
    expect(bed.calls.get("fill")?.mock.calls[0][0]).toEqual({ color: 0x222222, alpha: 1 });
  });

  it("an empty bed says what to do, takes no clicks, and goes when a shape arrives", async () => {
    await mountLive();
    const prompt = () => document.querySelector<HTMLElement>('[data-testid="empty-bed-prompt"]');
    expect(prompt()).not.toBeNull();
    expect(prompt()!.children[0].textContent).toBe("Drop an SVG, DXF, PDF or image here");
    expect(prompt()!.children[1].textContent).toBe("or use File > Open");
    expect(prompt()!.textContent).not.toContain("\u2014");
    expect(prompt()!.style.pointerEvents).toBe("none");
    await act(async () => {
      useStore.getState().addObject(makeRect("first"));
      await flush();
    });
    expect(prompt()).toBeNull();
    await act(async () => {
      useStore.getState().removeObjects(["first"]);
      await flush();
    });
    expect(prompt()).not.toBeNull();
  });

  it("the prompt steps aside while the first shape is being drawn", async () => {
    await mountLive();
    await act(async () => {
      useStore.setState({ drawingObject: makeRect("draw") });
      await flush();
    });
    expect(document.querySelector('[data-testid="empty-bed-prompt"]')).toBeNull();
  });
});
