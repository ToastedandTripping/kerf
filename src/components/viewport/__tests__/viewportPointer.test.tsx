/**
 * Canvas lane B1: what only the canvas element can show. Pointer capture,
 * pointer ids, the button state, macOS Ctrl+press, right-click, the wheel and
 * the pinch.
 *
 * Pixi never finishes initialising here: none of the pointer paths need it.
 * jsdom reports an all-zero canvas rectangle, so with the camera at the origin
 * a client position is mm * PX_PER_MM * zoom.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

vi.mock("opentype.js", () => ({
  default: { load: vi.fn().mockRejectedValue(new Error("no fonts in jsdom")) },
}));

vi.mock("pixi.js", () => {
  class Application {
    init = () => new Promise<void>(() => {});
    destroy() {}
  }
  class Stub {}
  return {
    Application,
    Container: Stub,
    Graphics: Stub,
    Sprite: Stub,
    Text: Stub,
    TextStyle: Stub,
    Texture: { from: () => ({}) },
  };
});

import { render, act, cleanup } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { DesignObject, ToolType } from "../../../app/types";
import { PX_PER_MM } from "../../../lib/constants";
import { machineConnection } from "../../../lib/machine/connection";
import { handleViewportKeyDown, handleViewportPointerUp } from "../../../lib/tools/toolHandler";
import { Viewport } from "../Viewport";

function rect(id: string, x: number, y: number): DesignObject {
  return {
    id,
    type: "rectangle",
    name: id,
    transform: { x, y, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };
}

const SCROLL_KEY = "kerf-canvas-scroll";

let canvas: HTMLDivElement;
let root: HTMLElement;
let capture: ReturnType<typeof vi.fn>;

interface PointerInit extends MouseEventInit {
  pointerId?: number;
  /** World mm; turned into client px at the current camera (origin, zoom 1). */
  at?: [number, number];
}

function send(type: string, { pointerId = 1, at, ...init }: PointerInit = {}) {
  const position = at ? { clientX: at[0] * PX_PER_MM, clientY: at[1] * PX_PER_MM } : {};
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...position, ...init });
  Object.defineProperty(e, "pointerId", { value: pointerId });
  act(() => {
    canvas.dispatchEvent(e);
  });
  return e;
}

const press = (at: [number, number], init: PointerInit = {}) =>
  send("pointerdown", { button: 0, buttons: 1, at, ...init });
const move = (at: [number, number], init: PointerInit = {}) =>
  send("pointermove", { buttons: 1, at, ...init });
const release = (at: [number, number], init: PointerInit = {}) =>
  send("pointerup", { button: 0, buttons: 0, at, ...init });

const get = (id: string) => useStore.getState().objectsById.get(id)!;
const undoDepth = () => useStore.getState().undoStack.length;
const camera = () => useStore.getState().camera;
const useTool = (tool: ToolType) => act(() => useStore.setState({ activeTool: tool }));
const onPlatform = (name: string) =>
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue(name);

function load(objects: DesignObject[], selected: string[] = []) {
  act(() =>
    useStore.setState({
      objects,
      objectsById: new Map(objects.map((o) => [o.id, o])),
      selectedIds: selected,
      selectedSet: new Set(selected),
    })
  );
}

beforeEach(() => {
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    activeTool: "select",
    activeLayerIndex: 0,
    layers: DEFAULT_LAYERS,
    camera: { x: 0, y: 0, zoom: 1 },
    workspaceWidth: 500,
    workspaceHeight: 300,
    snapToGrid: false,
    guides: [],
    drawingObject: null,
    textEditingId: null,
    machineConnected: false,
  });
  root = render(<Viewport />).container;
  canvas = root.firstElementChild!.firstElementChild as HTMLDivElement;
  capture = vi.fn();
  canvas.setPointerCapture = capture as unknown as HTMLDivElement["setPointerCapture"];
});

afterEach(() => {
  act(() => {
    handleViewportPointerUp(0, 0, {} as React.PointerEvent);
  });
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem(SCROLL_KEY);
});

describe("pointer capture", () => {
  it.each(["select", "rectangle", "pen", "node", "measure", "pan"] as const)(
    "a press with the %s tool captures its pointer",
    (tool) => {
      useTool(tool);
      press([20, 20], { pointerId: 7 });
      expect(capture).toHaveBeenCalledWith(7);
    }
  );

  it("a middle-button pan captures too", () => {
    send("pointerdown", { button: 1, buttons: 4, pointerId: 3, at: [20, 20] });
    expect(capture).toHaveBeenCalledWith(3);
  });

  it("the text tool does not: its press hands over to the text box", () => {
    useTool("text");
    press([20, 20]);
    expect(useStore.getState().objects).toHaveLength(1);
    expect(capture).not.toHaveBeenCalled();
  });
});

describe("a drag ends on any sign the button is up", () => {
  beforeEach(() => load([rect("r", 10, 10)]));

  it("a move with no button held keeps the last position, with one undo entry", () => {
    press([20, 20]);
    move([60, 20]);
    move([100, 80], { buttons: 0 });
    move([120, 90], { buttons: 0 });
    expect(get("r").transform.x).toBeCloseTo(50, 9);
    expect(get("r").transform.y).toBeCloseTo(10, 9);
    expect(undoDepth()).toBe(1);
  });

  it("an engine that never reports buttons keeps dragging", () => {
    press([20, 20], { buttons: 0 });
    move([60, 20], { buttons: 0 });
    move([80, 20], { buttons: 0 });
    release([80, 20]);
    expect(get("r").transform.x).toBeCloseTo(70, 9);
    expect(undoDepth()).toBe(1);
  });

  it("pointercancel keeps the last position and undo restores the start", () => {
    press([20, 20]);
    move([60, 20]);
    send("pointercancel", { buttons: 0, at: [0, 0] });
    move([90, 90], { buttons: 0 });
    expect(get("r").transform.x).toBeCloseTo(50, 9);
    expect(undoDepth()).toBe(1);
    act(() => useStore.getState().undo());
    expect(get("r").transform.x).toBeCloseTo(10, 9);
  });

  it("another pointer's move, release and cancel change nothing", () => {
    press([20, 20]);
    move([60, 20]);
    move([100, 100], { pointerId: 2 });
    move([100, 100], { pointerId: 2, buttons: 0 });
    release([100, 100], { pointerId: 2 });
    send("pointercancel", { pointerId: 2 });
    press([100, 100], { pointerId: 2 });
    expect(get("r").transform.x).toBeCloseTo(50, 9);
    expect(undoDepth()).toBe(0);
    move([70, 20]);
    release([70, 20]);
    expect(get("r").transform.x).toBeCloseTo(60, 9);
    expect(undoDepth()).toBe(1);
  });

  it("a new press finishes a drag whose release never arrived", () => {
    press([20, 20], { buttons: 0 });
    move([60, 20], { buttons: 0 });
    press([60, 20], { buttons: 0 });
    expect(undoDepth()).toBe(1);
    move([60, 60], { buttons: 0 });
    release([60, 60]);
    expect(get("r").transform.y).toBeCloseTo(50, 9);
    expect(undoDepth()).toBe(2);
  });
});

describe("panning ends the same way", () => {
  it("the pan tool: a move with no button held stops it where it was", () => {
    useTool("pan");
    press([20, 20]);
    move([30, 20]);
    move([80, 80], { buttons: 0 });
    move([90, 90], { buttons: 0 });
    expect(camera().x).toBeCloseTo(10 * PX_PER_MM, 6);
    expect(camera().y).toBeCloseTo(0, 6);
  });

  it("a middle-button pan is held by the middle button", () => {
    send("pointerdown", { button: 1, buttons: 4, at: [20, 20] });
    move([30, 20], { buttons: 4 });
    move([40, 20], { buttons: 4 });
    move([90, 90], { buttons: 1 });
    expect(camera().x).toBeCloseTo(20 * PX_PER_MM, 6);
    expect(camera().y).toBeCloseTo(0, 6);
  });

  it("pointercancel keeps the pan", () => {
    useTool("pan");
    press([20, 20]);
    move([30, 25]);
    send("pointercancel", { buttons: 0 });
    expect(camera().x).toBeCloseTo(10 * PX_PER_MM, 6);
    expect(camera().y).toBeCloseTo(5 * PX_PER_MM, 6);
  });
});

describe("Ctrl+press", () => {
  const ctrl = { ctrlKey: true };

  it("on macOS starts nothing: no capture, no drag, no selection", () => {
    onPlatform("MacIntel");
    load([rect("r", 10, 10)]);
    press([20, 20], ctrl);
    move([60, 60], ctrl);
    release([60, 60], ctrl);
    expect(get("r").transform.x).toBe(10);
    expect(useStore.getState().selectedIds).toEqual([]);
    expect(capture).not.toHaveBeenCalled();
  });

  it("on Linux drags as before", () => {
    onPlatform("Linux x86_64");
    load([rect("r", 10, 10)]);
    press([20, 20], ctrl);
    move([60, 20]);
    release([60, 20]);
    expect(get("r").transform.x).toBeCloseTo(50, 9);
  });

  it.each([
    ["MacIntel", true, 0],
    ["MacIntel", false, 1],
    ["Linux x86_64", true, 1],
  ])("Position tool on %s with Ctrl %s jogs %s times", (platform, ctrlKey, times) => {
    onPlatform(platform);
    const jog = vi.spyOn(machineConnection, "jogTo").mockResolvedValue(undefined as never);
    act(() =>
      useStore.setState({
        activeTool: "positionLaser",
        machineConnected: true,
        machineState: "idle",
      })
    );
    press([20, 20], { ctrlKey });
    // The head moves on the completed click, never on the press.
    expect(jog).not.toHaveBeenCalled();
    release([20, 20], { ctrlKey });
    send("click", { button: 0, at: [20, 20], ctrlKey });
    expect(jog).toHaveBeenCalledTimes(times);
  });
});

describe("right-click", () => {
  const menu = () => root.textContent?.includes("Move to Layer") ?? false;

  beforeEach(() => load([rect("a", 10, 10), rect("b", 50, 10)], ["a"]));

  it("with the Select tool, selects the shape under the pointer first", () => {
    send("contextmenu", { button: 2, at: [60, 20] });
    expect(useStore.getState().selectedIds).toEqual(["b"]);
    expect(menu()).toBe(true);
  });

  it("on a selected shape keeps the whole selection", () => {
    load([rect("a", 10, 10), rect("b", 50, 10)], ["a", "b"]);
    send("contextmenu", { button: 2, at: [20, 20] });
    expect(useStore.getState().selectedIds).toEqual(["a", "b"]);
  });

  it("with another tool, leaves the selection alone", () => {
    useTool("rectangle");
    send("contextmenu", { button: 2, at: [60, 20] });
    expect(useStore.getState().selectedIds).toEqual(["a"]);
  });

  it("is suppressed while a left-button drag is live", () => {
    press([20, 20]);
    move([20, 60]);
    const e = send("contextmenu", { button: 2, at: [60, 20] });
    expect(e.defaultPrevented).toBe(true);
    expect(menu()).toBe(false);
    expect(useStore.getState().selectedIds).toEqual(["a"]);
    release([20, 60]);
    send("contextmenu", { button: 2, at: [60, 20] });
    expect(menu()).toBe(true);
  });
});

describe("Escape removes the marquee box at once", () => {
  it("with no further pointer movement", () => {
    load([rect("a", 10, 10)]);
    // dragged right to left, so the box is the green one
    const boxes = () =>
      [...root.querySelectorAll("div")].filter((d) =>
        /rgba\(78,\s*226,\s*74/.test(d.getAttribute("style") ?? "")
      );
    press([100, 100]);
    move([5, 5]);
    move([4, 4]);
    expect(boxes()).toHaveLength(1);
    act(() => {
      handleViewportKeyDown(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(boxes()).toHaveLength(0);
  });
});

interface Scroll extends WheelEventInit {
  /** When it happened, in ms. */
  time?: number;
}

/** Wheel events in one act: nothing re-renders between them, as in a quick swipe. */
function wheels(...inits: Scroll[]) {
  const events = inits.map(({ time = 1000, ...init }) => {
    const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
    Object.defineProperty(e, "timeStamp", { value: time });
    return e;
  });
  act(() => {
    for (const e of events) canvas.dispatchEvent(e);
  });
  return events;
}

const times = (count: number, init: Scroll) => Array.from({ length: count }, () => init);

/** One of WebKit's own pinch events. */
function pinch(phase: "start" | "change" | "end", scale: number, target: Element = canvas) {
  const e = new MouseEvent(`gesture${phase}`, {
    bubbles: true,
    cancelable: true,
    clientX: 120,
    clientY: 80,
  });
  Object.defineProperty(e, "scale", { value: scale });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

/** The Ctrl key itself, which a pinch never presses. */
function ctrlKey(type: "keydown" | "keyup") {
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent(type, { key: "Control", bubbles: true }));
  });
}

/** The point of the bed under a client position, in world pixels. */
function bedPoint(x: number, y: number) {
  const c = camera();
  return [(x - c.x) / c.zoom, (y - c.y) / c.zoom];
}

describe("scrolling moves the view", () => {
  it("both ways, by exactly the distance, and never zooms", () => {
    const events = wheels(...times(10, { deltaX: 12, deltaY: 12 }));
    expect(camera()).toEqual({ x: -120, y: -120, zoom: 1 });
    expect(events.every((e) => e.defaultPrevented)).toBe(true);
  });

  it("a plain mouse wheel moves it, and zooms alike with Cmd or Ctrl held", () => {
    wheels({ deltaY: 100 });
    expect(camera()).toEqual({ x: 0, y: -100, zoom: 1 });
    wheels({ deltaY: -40, metaKey: true, time: 2000 });
    expect(camera().zoom).toBeCloseTo(1.1, 9);
    ctrlKey("keydown");
    wheels({ deltaY: -40, ctrlKey: true, time: 3000 });
    expect(camera().zoom).toBeCloseTo(1.1 ** 2, 9);
  });

  it("Cmd pressed while a swipe coasts does not turn it into a zoom", () => {
    wheels({ deltaY: 40 }, { deltaY: 20, metaKey: true, time: 1050 });
    expect(camera()).toEqual({ x: 0, y: -60, zoom: 1 });
  });

  it("nor does Ctrl, but a pinch as a Ctrl wheel straight after a swipe zooms", () => {
    wheels({ deltaY: 40 });
    ctrlKey("keydown");
    wheels({ deltaY: 20, ctrlKey: true, time: 1050 });
    expect(camera()).toEqual({ x: 0, y: -60, zoom: 1 });
    ctrlKey("keyup");
    wheels({ deltaY: -10, ctrlKey: true, time: 1100 });
    expect(camera().zoom).toBeCloseTo(Math.exp(0.1), 9);
  });

  it("a Ctrl key let go in another window is not taken as still held", () => {
    ctrlKey("keydown");
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    wheels({ deltaY: 40 }, { deltaY: -10, ctrlKey: true, time: 1050 });
    expect(camera().zoom).toBeCloseTo(Math.exp(0.1), 9);
  });

  it("Cmd let go while a zoom coasts does not turn it into a move", () => {
    wheels({ deltaY: -25, metaKey: true }, { deltaY: -15, time: 1050 });
    expect(camera().zoom).toBeCloseTo(1.1, 9);
    expect(camera().y).toBeCloseTo(0, 9);
  });

  it("a damaged setting moves it too", () => {
    localStorage.setItem(SCROLL_KEY, "{zoo");
    wheels({ deltaY: 30 });
    expect(camera()).toEqual({ x: 0, y: -30, zoom: 1 });
  });

  it("the setting flips it at once", () => {
    localStorage.setItem(SCROLL_KEY, "zoom");
    wheels({ deltaY: -40 });
    expect(camera().zoom).toBeCloseTo(1.1, 9);
    localStorage.setItem(SCROLL_KEY, "move");
    const { y, zoom } = camera();
    wheels({ deltaY: 30, time: 2000 });
    expect(camera().zoom).toBe(zoom);
    expect(camera().y).toBeCloseTo(y - 30, 9);
  });

  it("only over the canvas, not over what lies on or beside it", () => {
    const beside = document.body.appendChild(document.createElement("div"));
    const over = canvas.parentElement!.appendChild(document.createElement("div"));
    for (const place of [beside, over]) {
      const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 50 });
      act(() => {
        place.dispatchEvent(e);
      });
      expect(e.defaultPrevented).toBe(false);
      pinch("start", 1, place);
      pinch("change", 1.2, place);
      pinch("end", 1.2, place);
      place.remove();
    }
    expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
  });
});

describe("a pinch zooms, whatever scrolling does", () => {
  const TWENTY_UNITS = Math.exp(0.2); // 1.22

  it.each(["move", "zoom"])("as a Ctrl wheel, with scrolling set to %s", (setting) => {
    localStorage.setItem(SCROLL_KEY, setting);
    wheels(...times(10, { deltaY: -2, ctrlKey: true }));
    expect(camera().zoom).toBeCloseTo(TWENTY_UNITS, 9);
  });

  it.each(["move", "zoom"])("as WebKit's own events, with scrolling set to %s", (setting) => {
    localStorage.setItem(SCROLL_KEY, setting);
    pinch("start", 1);
    pinch("change", 1.1);
    pinch("change", TWENTY_UNITS);
    pinch("end", TWENTY_UNITS);
    expect(camera().zoom).toBeCloseTo(TWENTY_UNITS, 9);
  });

  it("counts once when both arrive", () => {
    pinch("start", 1);
    const [e] = wheels({ deltaY: -10, ctrlKey: true });
    pinch("change", 1.1);
    wheels({ deltaY: -10, ctrlKey: true });
    pinch("change", TWENTY_UNITS);
    pinch("end", TWENTY_UNITS);
    expect(e.defaultPrevented).toBe(true);
    expect(camera().zoom).toBeCloseTo(TWENTY_UNITS, 9);
  });

  it("a second pinch starts from its own scale, and a Ctrl wheel works again after", () => {
    pinch("start", 1);
    pinch("change", 1.2);
    pinch("end", 1.2, document.body);
    pinch("start", 1);
    pinch("change", 1.1);
    pinch("end", 1.1);
    expect(camera().zoom).toBeCloseTo(1.2 * 1.1, 9);
    wheels({ deltaY: -10, ctrlKey: true });
    expect(camera().zoom).toBeCloseTo(1.2 * 1.1 * Math.exp(0.1), 9);
  });

  it("never zooms the page, on the canvas or off it", () => {
    expect(pinch("start", 1).defaultPrevented).toBe(true);
    expect(pinch("change", 1.1).defaultPrevented).toBe(true);
    pinch("end", 1.1);
    expect(pinch("start", 1, document.body).defaultPrevented).toBe(true);
  });

  it("a scale that is no number changes nothing", () => {
    pinch("start", 1);
    for (const bad of [NaN, 0, -1, Infinity]) pinch("change", bad);
    expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
    pinch("change", 1.1);
    expect(camera().zoom).toBeCloseTo(1.1, 9);
  });
});

it("a pinch that does not say where it is zooms about the middle of the canvas", () => {
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(30, 10, 800, 600));
  const [x, y] = bedPoint(400, 300);
  for (const [type, scale] of [
    ["gesturestart", 1],
    ["gesturechange", 1.2],
  ] as const) {
    const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale });
    act(() => {
      canvas.dispatchEvent(e);
    });
  }
  expect(camera().zoom).toBeCloseTo(1.2, 9);
  expect(bedPoint(400, 300)[0]).toBeCloseTo(x, 9);
  expect(bedPoint(400, 300)[1]).toBeCloseTo(y, 9);
});

describe("a zoom holds the bed point under the pointer", () => {
  beforeEach(() => {
    act(() => useStore.setState({ camera: { x: 40, y: -25, zoom: 2 } }));
  });

  it.each<[string, () => void]>([
    ["a wheel", () => wheels({ deltaY: -100, metaKey: true, clientX: 120, clientY: 80 })],
    ["a Ctrl wheel", () => wheels({ deltaY: 15, ctrlKey: true, clientX: 120, clientY: 80 })],
    [
      "WebKit's own pinch",
      () => {
        pinch("start", 1);
        pinch("change", 1.2);
      },
    ],
  ])("by %s", (_name, zoom) => {
    const [x, y] = bedPoint(120, 80);
    zoom();
    expect(camera().zoom).not.toBe(2);
    expect(bedPoint(120, 80)[0]).toBeCloseTo(x, 9);
    expect(bedPoint(120, 80)[1]).toBeCloseTo(y, 9);
  });
});

describe("scroll and pinch during a drag", () => {
  function scrollAndPinch() {
    const [e] = wheels(
      { deltaX: 30, deltaY: 40 },
      { deltaY: -100, metaKey: true, time: 2000 },
      { deltaY: -10, ctrlKey: true, time: 3000 }
    );
    expect(e.defaultPrevented).toBe(true);
    pinch("start", 1);
    pinch("change", 1.2);
  }

  it("leave the bed where it is under a shape being dragged", () => {
    load([rect("r", 10, 10)]);
    press([20, 20]);
    move([60, 20]);
    scrollAndPinch();
    expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
    release([60, 20]);
    expect(get("r").transform.x).toBeCloseTo(50, 9);
    // The part of the pinch the drag swallowed does not come out afterwards.
    pinch("change", 1.32);
    pinch("end", 1.32);
    expect(camera().zoom).toBeCloseTo(1.1, 9);
  });

  it.each([
    "select",
    "rectangle",
    "ellipse",
    "line",
    "pen",
    "text",
    "node",
    "positionLaser",
    "measure",
    "pan",
  ] as const)("do nothing while a button is held with the %s tool", (tool) => {
    useTool(tool);
    press([20, 20]);
    scrollAndPinch();
    expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it("work again once a text press is let go over its new text box", () => {
    useTool("text");
    press([20, 20]);
    const e = new MouseEvent("pointerup", { bubbles: true });
    Object.defineProperty(e, "pointerId", { value: 1 });
    act(() => {
      root.querySelector("textarea")!.dispatchEvent(e);
    });
    wheels({ deltaY: 40 });
    expect(camera()).toEqual({ x: 0, y: -40, zoom: 1 });
  });

  it("do nothing during a pan, whose end would overwrite them", () => {
    useTool("pan");
    press([20, 20]);
    scrollAndPinch();
    expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
  });
});

describe("wheel, with scrolling set to zoom", () => {
  beforeEach(() => localStorage.setItem(SCROLL_KEY, "zoom"));

  /** The zoom after this much vertical scrolling. */
  const zoomOf = (deltaY: number) => 1.1 ** (-deltaY / 40);

  it("a sideways swipe moves the view and never zooms", () => {
    const events = wheels(...times(10, { deltaX: 12 }));
    expect(camera()).toEqual({ x: -120, y: 0, zoom: 1 });
    expect(events.every((e) => e.defaultPrevented)).toBe(true);
  });

  it("mostly sideways is sideways", () => {
    wheels({ deltaX: 12, deltaY: -4 });
    expect(camera()).toEqual({ x: -12, y: 0, zoom: 1 });
  });

  it("20 upward events in one tick are all counted", () => {
    const events = wheels(...times(20, { deltaY: -4 }));
    expect(camera().zoom).toBeCloseTo(zoomOf(-80), 9);
    expect(events.every((e) => e.defaultPrevented)).toBe(true);
  });

  it("mostly vertical still zooms, by its vertical part", () => {
    wheels({ deltaX: 3, deltaY: 12 });
    expect(camera().zoom).toBeCloseTo(zoomOf(12), 12);
  });

  /** Each step is [deltaX, deltaY, time in ms], delivered in one tick. */
  const stream = (...steps: number[][]) =>
    wheels(...steps.map(([deltaX, deltaY, time]) => ({ deltaX, deltaY, time })));

  it.each([
    [
      "that starts on a vertical blip",
      [
        [0, 1],
        [12, 0],
        [12, 1],
      ],
    ],
    [
      "that starts on a tie",
      [
        [3, 3],
        [12, 0],
        [0, 1],
      ],
    ],
    [
      "that ends on stray vertical events",
      [
        [12, 0],
        [12, 1],
        [1, 1],
        [0, 1],
        [0, -3],
        [0, 0],
      ],
    ],
  ])("a sideways swipe %s never zooms", (_name, steps) => {
    stream(...steps);
    expect(camera().zoom).toBe(1);
  });

  it("a swipe keeps the axis it settled on", () => {
    // settled as vertical: a sideways drift later on does not stop the zoom
    stream([0, -10], [30, -1]);
    expect(camera().zoom).toBeCloseTo(zoomOf(-11), 9);
  });

  it("a tie does not settle the axis, so the swipe can still turn out vertical", () => {
    stream([8, 8], [0, -10]);
    expect(camera().zoom).toBeCloseTo(zoomOf(-10), 12);
  });

  it("an event with no vertical part never zooms", () => {
    stream([0, -50], [12, 0], [0, 0]);
    expect(camera().zoom).toBeCloseTo(zoomOf(-50), 12);
  });

  it("after a pause the next swipe picks its own axis", () => {
    stream([40, 0, 1000], [0, -100, 1100]);
    expect(camera().zoom).toBe(1);
    stream([0, -40, 1400]);
    expect(camera().zoom).toBeCloseTo(1.1, 12);
  });
});

describe("a lost pointer capture", () => {
  beforeEach(() => load([rect("r", 10, 10)]));

  it("of the canvas's own ends the drag", () => {
    press([20, 20]);
    move([60, 20]);
    send("lostpointercapture", { at: [60, 20] });
    move([90, 20]);
    expect(get("r").transform.x).toBeCloseTo(50, 9);
    expect(undoDepth()).toBe(1);
  });

  it("by a child, which bubbles here, does not", () => {
    const child = canvas.appendChild(document.createElement("span"));
    press([20, 20]);
    move([60, 20]);
    const e = new MouseEvent("lostpointercapture", { bubbles: true });
    Object.defineProperty(e, "pointerId", { value: 1 });
    act(() => {
      child.dispatchEvent(e);
    });
    move([70, 20]);
    release([70, 20]);
    expect(get("r").transform.x).toBeCloseTo(60, 9);
  });
});

describe("the marquee box follows the pointer", () => {
  it("even while what it holds does not change", () => {
    const width = () => {
      // dragged left to right, so the box is the blue one
      const box = [...root.querySelectorAll("div")].find((d) =>
        /rgba\(74,\s*144,\s*226/.test(d.getAttribute("style") ?? "")
      );
      return parseFloat(box?.style.width ?? "");
    };
    press([10, 10]);
    move([50, 50]);
    move([100, 100]);
    expect(width()).toBeCloseTo(90 * PX_PER_MM, 6);
  });
});
