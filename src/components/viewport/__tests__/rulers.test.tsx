/**
 * R2 F2: the rulers repaint when the grid is toggled off and back on.
 * Canvas lane: the rulers are measured from the canvas's own corner.
 *
 * Toggling the grid unmounts and remounts both ruler canvases. The fake 2D
 * context is a Proxy (any method read is a cached spy, any write is stored),
 * so the test does not break the next time Rulers gains a canvas call.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, act, cleanup } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { Rulers } from "../Rulers";

const painted = new Set<HTMLCanvasElement>();
const observed = new Set<Element>();
// One context per canvas, as a browser gives, so a test can read what was drawn.
const contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
let restoreGetContext: (() => void) | null = null;
let restoreResizeObserver: (() => void) | null = null;

function makeFakeContext(): CanvasRenderingContext2D {
  const spies = new Map<string | symbol, ReturnType<typeof vi.fn>>();
  const store: Record<string | symbol, unknown> = {};
  return new Proxy(store, {
    get(t, prop) {
      if (prop in t) return t[prop];
      let s = spies.get(prop);
      if (!s) {
        s = vi.fn();
        spies.set(prop, s);
      }
      return s;
    },
    set(t, prop, value) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  painted.clear();
  observed.clear();
  contexts.clear();
  const proto = HTMLCanvasElement.prototype as unknown as {
    getContext: (this: HTMLCanvasElement, kind: string) => unknown;
  };
  const original = proto.getContext;
  proto.getContext = function (this: HTMLCanvasElement) {
    painted.add(this);
    let ctx = contexts.get(this);
    if (!ctx) contexts.set(this, (ctx = makeFakeContext()));
    return ctx;
  };
  restoreGetContext = () => {
    proto.getContext = original;
  };

  const g = globalThis as unknown as { ResizeObserver: unknown };
  const originalRO = g.ResizeObserver;
  g.ResizeObserver = class {
    observe(el: Element) {
      observed.add(el);
    }
    disconnect() {}
    unobserve() {}
  };
  restoreResizeObserver = () => {
    g.ResizeObserver = originalRO;
  };

  useStore.setState({ gridVisible: true, camera: { x: 0, y: 0, zoom: 1 } });
});

afterEach(() => {
  cleanup();
  restoreGetContext?.();
  restoreResizeObserver?.();
});

describe("Rulers remount (R2 F2)", () => {
  it("paints both new canvases after the grid is toggled off and on", () => {
    const { container } = render(<Rulers />);
    const first = Array.from(container.querySelectorAll("canvas"));
    expect(first).toHaveLength(2);
    for (const c of first) expect(painted.has(c)).toBe(true);

    act(() => useStore.setState({ gridVisible: false }));
    expect(container.querySelectorAll("canvas")).toHaveLength(0);
    act(() => useStore.setState({ gridVisible: true }));

    const second = Array.from(container.querySelectorAll("canvas"));
    expect(second).toHaveLength(2);
    for (const c of second) {
      expect(first).not.toContain(c);
      expect(painted.has(c)).toBe(true);
    }
  });

  it("observes the remounted canvases' parents for resize", () => {
    const { container } = render(<Rulers />);
    act(() => useStore.setState({ gridVisible: false }));
    observed.clear();
    act(() => useStore.setState({ gridVisible: true }));
    const canvases = Array.from(container.querySelectorAll("canvas"));
    expect(canvases).toHaveLength(2);
    for (const c of canvases) expect(observed.has(c.parentElement!)).toBe(true);
  });
});

describe("the rulers are measured from the canvas's own corner", () => {
  const PX = 3.78;
  type Spy = ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // jsdom lays nothing out; give the rulers a canvas to span.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
  });
  afterEach(() => vi.restoreAllMocks());

  function draw() {
    const view = render(<Rulers />);
    const [h, v] = Array.from(view.container.querySelectorAll("canvas"));
    const read = (canvas: HTMLCanvasElement) =>
      contexts.get(canvas) as unknown as Record<string, Spy> & {
        font: string;
        textAlign: string;
      };
    return { ...view, h, v, hx: read(h), vx: read(v) };
  }

  /** The calls that ended at `pos` along the ruler, to a hundredth of a px. */
  const at = (spy: Spy, axis: number, pos: number) =>
    spy.mock.calls.filter((call) => Math.abs((call[axis] as number) - pos) < 0.01);

  it("both canvases start at 0 px", () => {
    const { h, v } = draw();
    expect(h.parentElement!.style.left).toBe("0px");
    expect(v.parentElement!.style.top).toBe("0px");
  });

  it.each([0.42, 1, 2])(
    "at zoom %s, and after a pan, tick 0 is at the camera's offset with 0 beside it",
    (zoom) => {
      useStore.setState({ camera: { x: 200, y: 150, zoom } });
      const { hx, vx } = draw();
      for (const [x, y] of [
        [200, 150],
        [337, 241],
      ]) {
        for (const spy of [hx.lineTo, hx.fillText, vx.lineTo, vx.translate]) spy.mockClear();
        act(() => useStore.setState({ camera: { x: x + 0.5, y: y + 0.5, zoom } }));
        // a major tick is the long one, ending 10 px short of the far edge
        expect(at(hx.lineTo, 0, x + 0.5).map((c) => c[1])).toEqual([14]);
        expect(at(vx.lineTo, 1, y + 0.5).map((c) => c[0])).toEqual([14]);
        // the label starts past its tick instead of being centred on it
        expect(at(hx.fillText, 1, x + 3.5)).toEqual([["0", x + 3.5, 2]]);
        expect(at(vx.translate, 1, y - 2.5)).toEqual([[10, y - 2.5]]);
      }
    }
  );

  it("numbers and the unit are 10 px, and labels start at their point", () => {
    const { hx, vx, getByText } = draw();
    for (const ctx of [hx, vx]) {
      expect(ctx.font).toMatch(/^10px /);
      expect(ctx.textAlign).toBe("left");
    }
    expect(getByText("mm").style.fontSize).toBe("10px");
  });

  it("a label that would run under the corner square is left out, not cut short", () => {
    // tick 100 at y 35: "100" would reach up to y 14 and read as "10"
    useStore.setState({ camera: { x: 200, y: 35 - 100 * PX, zoom: 1 } });
    const { vx } = draw();
    expect(at(vx.lineTo, 1, 35)).toHaveLength(1);
    expect(at(vx.translate, 1, 32)).toHaveLength(0);

    vx.translate.mockClear();
    act(() => useStore.setState({ camera: { x: 200, y: 60 - 100 * PX, zoom: 1 } }));
    expect(at(vx.translate, 1, 57)).toHaveLength(1);
  });
});
