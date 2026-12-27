/**
 * Canvas lane B1: what only the canvas element can show. Pointer capture,
 * pointer ids, the button state, macOS Ctrl+press, right-click and the wheel.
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

describe("wheel", () => {
  function wheel(count: number, deltaX: number, deltaY: number) {
    const events = Array.from(
      { length: count },
      () => new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX, deltaY })
    );
    // One act: nothing re-renders between the events, as in a quick swipe.
    act(() => {
      for (const e of events) canvas.dispatchEvent(e);
    });
    return events;
  }

  it("a sideways swipe leaves the camera alone and still prevents the default", () => {
    const events = wheel(10, 12, 0);
    expect(camera()).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(events.every((e) => e.defaultPrevented)).toBe(true);
  });

  it("mostly sideways is sideways", () => {
    wheel(1, 12, -4);
    expect(camera().zoom).toBe(1);
  });

  it("20 upward events in one tick are all counted", () => {
    const events = wheel(20, 0, -4);
    expect(camera().zoom).toBeCloseTo(1.1 ** 20, 9);
    expect(events.every((e) => e.defaultPrevented)).toBe(true);
  });

  it("mostly vertical still zooms, by the same steps", () => {
    wheel(1, 3, 12);
    expect(camera().zoom).toBeCloseTo(0.9, 12);
  });

  /** Each step is [deltaX, deltaY, time in ms], delivered in one tick. */
  function stream(...steps: number[][]) {
    act(() => {
      for (const [deltaX, deltaY, at = 1000] of steps) {
        const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX, deltaY });
        Object.defineProperty(e, "timeStamp", { value: at });
        canvas.dispatchEvent(e);
      }
    });
  }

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
    expect(camera().zoom).toBeCloseTo(1.1 ** 2, 9);
  });

  it("a tie does not settle the axis, so the swipe can still turn out vertical", () => {
    stream([8, 8], [0, -10]);
    expect(camera().zoom).toBeCloseTo(1.1, 12);
  });

  it("an event with no vertical part never zooms", () => {
    stream([0, -50], [12, 0], [0, 0]);
    expect(camera().zoom).toBeCloseTo(1.1, 12);
  });

  it("after a pause the next swipe picks its own axis", () => {
    stream([40, 0, 1000], [0, -100, 1100]);
    expect(camera().zoom).toBe(1);
    stream([0, -100, 1400]);
    expect(camera().zoom).toBeCloseTo(1.1, 12);
  });

  it("does nothing during a pan, whose end would overwrite it", () => {
    useTool("pan");
    press([20, 20]);
    stream([0, -100]);
    expect(camera().zoom).toBe(1);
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
