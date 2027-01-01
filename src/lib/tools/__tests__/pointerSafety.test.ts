/**
 * Canvas lane B1: artwork moves only when it is really dragged.
 *
 * These drive the tool handlers (world coordinates in mm) and, for keys, the
 * real shortcut listener, so "does nothing" means nothing in the app does it.
 * What only the canvas element can show (capture, pointer ids, buttons, the
 * wheel) is in viewportPointer.test.tsx.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { renderHook, cleanup } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { DesignObject, KerfProject, PathPoint, ToolType } from "../../../app/types";
import { ROTATE_HANDLE_OFFSET_PX, screenPxToMm } from "../../constants";
import { useKeyboardShortcuts } from "../../shortcuts";
import {
  getMarqueeState,
  handleViewportKeyDown,
  handleViewportPointerDown,
  handleViewportPointerMove,
  handleViewportPointerUp,
  isGestureLive,
  onGestureCancel,
  switchTool,
} from "../toolHandler";

function pe(extra: Partial<React.PointerEvent> = {}): React.PointerEvent {
  return {
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    ...extra,
  } as unknown as React.PointerEvent;
}

function base(
  id: string,
  type: DesignObject["type"],
  x: number,
  y: number,
  width: number,
  height: number,
  rotation = 0
): DesignObject {
  return {
    id,
    type,
    name: id,
    transform: { x, y, width, height, rotation, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };
}

const rect = (id: string, x: number, y: number, w = 20, h = 20, rotation = 0) =>
  base(id, "rectangle", x, y, w, h, rotation);

function path(id: string): DesignObject {
  const points: PathPoint[] = [
    { x: 10, y: 10, handleOut: { x: 15, y: 5 } },
    { x: 30, y: 10 },
    { x: 30, y: 30 },
  ];
  return { ...base(id, "path", 10, 10, 20, 20), points, closed: true };
}

function load(objects: DesignObject[], selected: string[] = []) {
  useStore.setState({
    objects,
    objectsById: new Map(objects.map((o) => [o.id, o])),
    selectedIds: selected,
    selectedSet: new Set(selected),
  });
}

const get = (id: string) => useStore.getState().objectsById.get(id)!;
const undoDepth = () => useStore.getState().undoStack.length;
const zoomTo = (zoom: number) => useStore.setState({ camera: { x: 0, y: 0, zoom } });
const useTool = (tool: ToolType) => useStore.setState({ activeTool: tool });

/** Press, move and release, in world mm. */
function drag(from: [number, number], to: [number, number], move = pe()) {
  handleViewportPointerDown(from[0], from[1], pe());
  handleViewportPointerMove(to[0], to[1], move);
  handleViewportPointerUp(to[0], to[1], pe());
}

function key(init: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(e);
  return e;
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
    snapToGrid: false,
    gridSize: 10,
    guides: [],
    drawingObject: null,
    textEditingId: null,
    nodeEditState: { pathId: null, selectedNodeIndex: null },
    _propertyEditSnapshot: null,
    gcodeResult: null,
    gcodeStale: false,
  });
});

afterEach(() => {
  // A test that leaves a press down must not leave the next one mid-drag.
  handleViewportPointerUp(0, 0, pe());
  cleanup();
});

describe("a press has to travel 4 screen px before it moves anything", () => {
  const handleY = (zoom: number) => 10 - screenPxToMm(ROTATE_HANDLE_OFFSET_PX, zoom);

  it.each([0.25, 1, 8])("move at zoom %s: 3 px is a click, 5 px moves all of it", (zoom) => {
    zoomTo(zoom);
    load([rect("r", 10, 10)]);
    const three = screenPxToMm(3, zoom);
    drag([20, 20], [20 + three, 20]);
    expect(get("r").transform.x).toBe(10);
    expect(undoDepth()).toBe(0);

    useStore.getState().clearSelection();
    const five = screenPxToMm(5, zoom);
    drag([20, 20], [20 + five, 20]);
    expect(get("r").transform.x).toBeCloseTo(10 + five, 9);
    expect(undoDepth()).toBe(1);
  });

  it("resize: 3 px changes nothing, 5 px resizes by the full distance", () => {
    load([rect("r", 10, 10)], ["r"]);
    const three = screenPxToMm(3, 1);
    drag([30, 30], [30 + three, 30]);
    expect(get("r").transform.width).toBe(20);
    expect(undoDepth()).toBe(0);

    const five = screenPxToMm(5, 1);
    drag([30, 30], [30 + five, 30]);
    expect(get("r").transform.width).toBeCloseTo(20 + five, 9);
    expect(undoDepth()).toBe(1);
  });

  it("rotate: 3 px changes nothing, 5 px turns through the whole angle", () => {
    load([rect("r", 10, 10)], ["r"]);
    const y = handleY(1);
    drag([20, y], [20 + screenPxToMm(3, 1), y]);
    expect(get("r").transform.rotation).toBe(0);
    expect(undoDepth()).toBe(0);

    const five = screenPxToMm(5, 1);
    drag([20, y], [20 + five, y]);
    expect(get("r").transform.rotation).toBeCloseTo((Math.atan2(five, 20 - y) * 180) / Math.PI, 9);
    expect(undoDepth()).toBe(1);
  });

  it("once past, coming back under 4 px still follows the pointer", () => {
    load([rect("r", 10, 10)]);
    handleViewportPointerDown(20, 20, pe());
    handleViewportPointerMove(20 + screenPxToMm(10, 1), 20, pe());
    handleViewportPointerMove(20 + screenPxToMm(1, 1), 20, pe());
    handleViewportPointerUp(0, 0, pe());
    expect(get("r").transform.x).toBeCloseTo(10 + screenPxToMm(1, 1), 9);
  });
});

describe("guides", () => {
  /** Drag the 7 mm part "a" (starting at x 40) so its left edge is at `left`. */
  function dragLeftEdgeTo(left: number, move = pe()) {
    handleViewportPointerDown(43.5, 203.5, pe());
    handleViewportPointerMove(43.5 + (left - 40), 203.5, move);
  }
  const a = () => rect("a", 40, 200, 7, 7);
  const target = (id: string, x: number, y = 0, rotation = 0) => rect(id, x, y, 30, 10, rotation);

  it.each([
    // zoom, pulls from here, not from here (6 screen px, never past 2 mm)
    [0.25, 1.8, 2.2],
    [1, 1.4, 1.8],
    [8, 0.15, 0.3],
  ])("at zoom %s pull from %s mm and not from %s mm", (zoom, inside, outside) => {
    zoomTo(zoom);
    load([target("b", 100), a()]);
    dragLeftEdgeTo(100 + inside);
    expect(get("a").transform.x).toBeCloseTo(100, 9);
    handleViewportPointerUp(0, 0, pe());

    load([target("b", 100), a()]);
    dragLeftEdgeTo(100 + outside);
    expect(get("a").transform.x).toBeCloseTo(100 + outside, 9);
  });

  it("the nearest edge wins, not the first part in the list", () => {
    load([target("b", 100), target("c", 101.5, 20), a()]);
    dragLeftEdgeTo(101);
    expect(get("a").transform.x).toBeCloseTo(101.5, 9);
    expect(useStore.getState().guides).toEqual([{ type: "v", pos: 101.5 }]);
  });

  it("compares the rotated bounds of the other part", () => {
    // 30 x 10 turned 90 degrees about (115, 5) spans x 110 to 120.
    load([target("b", 100, 0, 90), rect("a", 40, 200, 3, 3)]);
    handleViewportPointerDown(41.5, 201.5, pe());
    handleViewportPointerMove(41.5 + 70.8, 201.5, pe());
    expect(get("a").transform.x).toBeCloseTo(110, 9);
  });

  it("compares the rotated bounds of the dragged part", () => {
    // 10 x 2 turned 90 degrees spans 2 mm in x, starting 4 mm in from its box.
    load([target("b", 100), rect("a", 40, 200, 10, 2, 90)]);
    handleViewportPointerDown(45, 201, pe());
    handleViewportPointerMove(45 + 56.8, 201, pe());
    expect(get("a").transform.x).toBeCloseTo(96, 9);
  });

  it.each([
    ["Cmd", { metaKey: true }],
    ["Ctrl", { ctrlKey: true }],
  ])("%s held during the drag turns guides off", (_name, mods) => {
    load([target("b", 100), a()]);
    dragLeftEdgeTo(101, pe(mods));
    expect(get("a").transform.x).toBeCloseTo(101, 9);
    expect(useStore.getState().guides).toEqual([]);
  });
});

describe("grid snap moves a selection by one offset", () => {
  beforeEach(() => useStore.setState({ snapToGrid: true, gridSize: 10 }));

  it("two parts 7 mm apart stay 7 mm apart", () => {
    load([rect("a", 3, 3, 10, 10), rect("b", 20, 3, 10, 10)], ["a", "b"]);
    drag([8, 8], [29, 8]);
    expect(get("a").transform).toMatchObject({ x: 20, y: 0 });
    expect(get("b").transform).toMatchObject({ x: 37, y: 0 });
  });

  it("several parts snap by the top left of the box drawn around them", () => {
    // "a" is turned 90 degrees, so it spans x 7 to 9 and y -1 to 9.
    load([rect("a", 3, 3, 10, 2, 90), rect("b", 20, 3, 5, 5)], ["a", "b"]);
    drag([22, 5], [43, 5]);
    expect(get("a").transform.x).toBeCloseTo(26, 9);
    expect(get("a").transform.y).toBeCloseTo(4, 9);
    expect(get("b").transform.x).toBeCloseTo(43, 9);
    expect(get("b").transform.y).toBeCloseTo(4, 9);
  });

  it("a single rotated part still snaps by its unrotated corner", () => {
    load([rect("a", 3, 3, 10, 4, 30)]);
    drag([8, 5], [29, 5]);
    expect(get("a").transform).toMatchObject({ x: 20, y: 0 });
  });

  it("no guide pulls and no line shows while the grid is on", () => {
    useStore.setState({ gridSize: 1 });
    // "b" starts 1.3 mm past where "a" is put, well within a guide's reach.
    load([rect("b", 101.5, 0, 30, 10), rect("a", 40, 200, 7, 7)]);
    handleViewportPointerDown(43.5, 203.5, pe());
    handleViewportPointerMove(43.5 + 60.2, 203.5, pe());
    expect(get("a").transform.x).toBe(100);
    expect(useStore.getState().guides).toEqual([]);
  });
});

describe("Escape during a drag puts things back and leaves undo alone", () => {
  const earlier = { type: "earlier", undo: () => {}, redo: () => {} };
  beforeEach(() => {
    useStore.setState({ undoStack: [earlier], gcodeResult: {} as never, gcodeStale: false });
  });

  function escape() {
    const e = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    expect(handleViewportKeyDown(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
  }

  it("move: points and handles return, selection kept, G-code stale", () => {
    const before = path("p");
    load([before]);
    handleViewportPointerDown(20, 20, pe());
    handleViewportPointerMove(60, 45, pe());
    expect(get("p").transform.x).not.toBe(10);
    escape();
    expect(get("p").transform).toEqual(before.transform);
    expect(get("p").points).toEqual(before.points);
    expect(useStore.getState().selectedIds).toEqual(["p"]);
    expect(useStore.getState().gcodeStale).toBe(true);
    expect(isGestureLive()).toBe(false);

    // the button is still down: nothing more happens
    handleViewportPointerMove(90, 90, pe());
    handleViewportPointerUp(90, 90, pe());
    expect(get("p").transform).toEqual(before.transform);
    expect(useStore.getState().undoStack).toEqual([earlier]);
  });

  it("resize: a group and its children return", () => {
    const group: DesignObject = {
      ...base("g", "group", 10, 10, 20, 20),
      children: [rect("c", 0, 0, 20, 20)],
    };
    load([group], ["g"]);
    handleViewportPointerDown(30, 30, pe());
    handleViewportPointerMove(60, 50, pe());
    expect(get("g").children![0].transform.width).not.toBe(20);
    escape();
    expect(get("g").transform).toEqual(group.transform);
    expect(get("g").children).toEqual(group.children);
    handleViewportPointerUp(60, 50, pe());
    expect(useStore.getState().undoStack).toEqual([earlier]);
  });

  it("rotate: two parts return to where and how they were", () => {
    load([rect("a", 10, 10), rect("b", 50, 10)], ["a", "b"]);
    const y = 10 - screenPxToMm(ROTATE_HANDLE_OFFSET_PX, 1);
    handleViewportPointerDown(40, y, pe());
    handleViewportPointerMove(70, 30, pe());
    expect(get("a").transform.rotation).not.toBe(0);
    escape();
    expect(get("a").transform).toMatchObject({ x: 10, y: 10, rotation: 0 });
    expect(get("b").transform).toMatchObject({ x: 50, y: 10, rotation: 0 });
    handleViewportPointerUp(70, 30, pe());
    expect(useStore.getState().undoStack).toEqual([earlier]);
  });

  it("shape drawing: the half-drawn shape is dropped", () => {
    useTool("rectangle");
    handleViewportPointerDown(10, 10, pe());
    handleViewportPointerMove(40, 40, pe());
    expect(useStore.getState().drawingObject).not.toBeNull();
    escape();
    expect(useStore.getState().drawingObject).toBeNull();
    handleViewportPointerUp(40, 40, pe());
    expect(useStore.getState().objects).toEqual([]);
    expect(useStore.getState().undoStack).toEqual([earlier]);
  });

  it("marquee: the box ends and the selection from before the press returns", () => {
    load([rect("a", 10, 10), rect("b", 100, 100)], ["a"]);
    const cancelled = vi.fn();
    const stopListening = onGestureCancel(cancelled);
    handleViewportPointerDown(90, 90, pe());
    handleViewportPointerMove(130, 130, pe());
    expect(useStore.getState().selectedIds).toEqual(["b"]);
    escape();
    expect(useStore.getState().selectedIds).toEqual(["a"]);
    expect(getMarqueeState()).toBeNull();
    expect(cancelled).toHaveBeenCalledTimes(1);
    stopListening();
  });
});

describe("keys during a drag", () => {
  function startDrag() {
    load([rect("a", 10, 10), rect("b", 50, 10)], ["a", "b"]);
    handleViewportPointerDown(20, 20, pe());
    handleViewportPointerMove(20, 60, pe());
  }

  it("Delete, Cmd+Z and Cmd+G do nothing until the button is released", () => {
    renderHook(() => useKeyboardShortcuts());
    const undo = vi.fn();
    useStore.setState({ undoStack: [{ type: "earlier", undo, redo: () => {} }] });
    startDrag();
    for (const init of [
      { key: "Delete" },
      { key: "z", metaKey: true },
      { key: "g", metaKey: true },
    ]) {
      expect(key(init).defaultPrevented).toBe(true);
    }
    expect(useStore.getState().objects.map((o) => o.id)).toEqual(["a", "b"]);
    expect(undo).not.toHaveBeenCalled();
    expect(undoDepth()).toBe(1);

    handleViewportPointerUp(20, 60, pe());
    key({ key: "Delete" });
    expect(useStore.getState().objects).toEqual([]);
  });

  it.each([
    ["Cmd+.", { key: ".", code: "Period", metaKey: true }],
    ["Ctrl+.", { key: ".", code: "Period", ctrlKey: true }],
    ["Shift+Escape", { key: "Escape", shiftKey: true }],
    ["Ctrl+Shift+. typed as >", { key: ">", code: "Period", ctrlKey: true, shiftKey: true }],
  ])("%s is never consumed", (_name, init) => {
    startDrag();
    const e = new KeyboardEvent("keydown", { cancelable: true, ...init });
    expect(handleViewportKeyDown(e)).toBe(false);
    expect(e.defaultPrevented).toBe(false);
    expect(isGestureLive()).toBe(true);
    expect(get("a").transform.y).toBe(50);
  });

  it("Dvorak Ctrl+V sits on the Period key and is consumed like any paste", () => {
    startDrag();
    const e = new KeyboardEvent("keydown", {
      key: "v",
      code: "Period",
      ctrlKey: true,
      cancelable: true,
    });
    expect(handleViewportKeyDown(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(isGestureLive()).toBe(true);
  });

  it("Shift+Escape clears the selection, and the move is still recorded", () => {
    renderHook(() => useKeyboardShortcuts());
    startDrag();
    key({ key: "Escape", shiftKey: true });
    expect(useStore.getState().selectedIds).toEqual([]);
    handleViewportPointerUp(20, 60, pe());
    expect(undoDepth()).toBe(1);
    useStore.getState().undo();
    expect(get("a").transform.y).toBe(10);
    expect(get("b").transform.y).toBe(10);
  });

  it("Shift+Escape switches tool, and a shape being drawn is still finished", () => {
    renderHook(() => useKeyboardShortcuts());
    useTool("rectangle");
    handleViewportPointerDown(10, 10, pe());
    handleViewportPointerMove(30, 30, pe());
    key({ key: "Escape", shiftKey: true });
    expect(useStore.getState().activeTool).toBe("select");
    handleViewportPointerMove(40, 40, pe());
    handleViewportPointerUp(40, 40, pe());
    expect(useStore.getState().drawingObject).toBeNull();
    expect(useStore.getState().objects).toHaveLength(1);
    expect(useStore.getState().objects[0].transform).toMatchObject({ width: 30, height: 30 });
  });

  it("a text press is not a drag: with no release, Cmd+Z still works", () => {
    renderHook(() => useKeyboardShortcuts());
    useTool("text");
    handleViewportPointerDown(10, 10, pe());
    expect(useStore.getState().objects).toHaveLength(1);
    expect(isGestureLive()).toBe(false);
    key({ key: "z", metaKey: true });
    expect(useStore.getState().objects).toEqual([]);
  });
});

describe("the design changes under a live drag", () => {
  it("the dragged part is removed: release records nothing", () => {
    load([rect("a", 10, 10)]);
    handleViewportPointerDown(20, 20, pe());
    handleViewportPointerMove(60, 20, pe());
    useStore.getState().removeObjects(["a"]);
    handleViewportPointerMove(70, 20, pe());
    handleViewportPointerUp(70, 20, pe());
    expect(useStore.getState().objects).toEqual([]);
    expect(undoDepth()).toBe(0);
  });

  it("one of two is removed: the other is recorded and undoes", () => {
    load([rect("a", 10, 10), rect("b", 50, 10)], ["a", "b"]);
    handleViewportPointerDown(20, 20, pe());
    handleViewportPointerMove(20, 60, pe());
    useStore.getState().removeObjects(["b"]);
    handleViewportPointerUp(20, 60, pe());
    expect(undoDepth()).toBe(1);
    useStore.getState().undo();
    expect(get("a").transform.y).toBe(10);
  });

  const reopened = (): KerfProject => ({
    version: "0.6.0",
    formatVersion: 4,
    name: "reopened",
    objects: [rect("a", 10, 10)],
    layers: DEFAULT_LAYERS,
    camera: { x: 0, y: 0, zoom: 1 },
    workspaceWidth: 500,
    workspaceHeight: 300,
  });

  it("a project opened mid-drag is not touched, even with the same ids", () => {
    load([rect("a", 10, 10)]);
    handleViewportPointerDown(20, 20, pe());
    handleViewportPointerMove(60, 20, pe());
    useStore.getState().loadProject(reopened());
    expect(isGestureLive()).toBe(false);
    handleViewportPointerMove(90, 90, pe());
    handleViewportPointerUp(90, 90, pe());
    expect(get("a").transform).toMatchObject({ x: 10, y: 10 });
    expect(undoDepth()).toBe(0);
  });

  it("a project opened mid-drawing does not receive the shape", () => {
    useTool("rectangle");
    handleViewportPointerDown(100, 100, pe());
    handleViewportPointerMove(140, 140, pe());
    useStore.getState().loadProject(reopened());
    handleViewportPointerUp(140, 140, pe());
    expect(useStore.getState().objects.map((o) => o.id)).toEqual(["a"]);
    expect(useStore.getState().drawingObject).toBeNull();
    expect(undoDepth()).toBe(0);
  });
});

describe("a node drag is a drag like the others", () => {
  beforeEach(() => {
    load([path("p")]);
    useTool("node");
    useStore.setState({ nodeEditState: { pathId: "p", selectedNodeIndex: null } });
  });

  /** Take hold of the anchor at (30, 30) and pull it down to y 40. */
  function dragNode() {
    handleViewportPointerDown(30, 30, pe());
    handleViewportPointerMove(30, 40, pe());
  }
  const nodeY = () => get("p").points![2].y;

  /** Another file, holding a path under the same id. */
  const otherFile = (objects: DesignObject[]): KerfProject => ({
    version: "0.6.0",
    formatVersion: 4,
    name: "other",
    objects,
    layers: DEFAULT_LAYERS,
    camera: { x: 0, y: 0, zoom: 1 },
    workspaceWidth: 500,
    workspaceHeight: 300,
  });

  it("3 px is a click, 5 px moves the node all the way, as one undo step", () => {
    const three = screenPxToMm(3, 1);
    drag([30, 30], [30 + three, 30]);
    expect(get("p").points![2]).toEqual({ x: 30, y: 30 });
    expect(undoDepth()).toBe(0);

    const five = screenPxToMm(5, 1);
    drag([30, 30], [30 + five, 30]);
    expect(get("p").points![2].x).toBeCloseTo(30 + five, 9);
    expect(undoDepth()).toBe(1);
    useStore.getState().undo();
    expect(get("p")).toEqual(path("p"));
  });

  it("V mid-drag does not switch tools, and the release records one step", () => {
    renderHook(() => useKeyboardShortcuts());
    dragNode();
    expect(key({ key: "v" }).defaultPrevented).toBe(true);
    expect(useStore.getState().activeTool).toBe("node");
    handleViewportPointerMove(30, 50, pe());
    handleViewportPointerUp(30, 50, pe());
    expect(nodeY()).toBeCloseTo(50, 9);
    expect(undoDepth()).toBe(1);
    useStore.getState().undo();
    expect(nodeY()).toBe(30);
  });

  it("a tool change that does get through commits the drag", () => {
    renderHook(() => useKeyboardShortcuts());
    dragNode();
    key({ key: "Escape", shiftKey: true });
    expect(useStore.getState().activeTool).toBe("select");
    expect(undoDepth()).toBe(1);
    handleViewportPointerMove(30, 60, pe());
    handleViewportPointerUp(30, 60, pe());
    expect(nodeY()).toBeCloseTo(40, 9);
    expect(undoDepth()).toBe(1);
    useStore.getState().undo();
    expect(nodeY()).toBe(30);
  });

  it("Escape puts the node back and leaves undo alone", () => {
    dragNode();
    handleViewportKeyDown(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(get("p")).toEqual(path("p"));
    handleViewportPointerUp(30, 40, pe());
    expect(undoDepth()).toBe(0);
  });

  it("undo after opening another file mid-drag brings nothing back", () => {
    const theirs = { ...path("p"), name: "from the other file" };
    dragNode();
    useStore.getState().loadProject(otherFile([theirs]));
    handleViewportPointerMove(30, 50, pe());
    handleViewportPointerUp(30, 50, pe());
    expect(get("p")).toEqual(theirs);
    expect(undoDepth()).toBe(0);

    // nothing is left waiting to surface with the next edit either
    useStore.getState().beginPropertyEdit();
    useStore.getState().updateObject("p", { name: "edited" });
    useStore.getState().commitPropertyEdit();
    useStore.getState().undo();
    expect(get("p")).toEqual(theirs);
  });

  it("changing tool after another file was opened records nothing", () => {
    dragNode();
    useStore.getState().loadProject(otherFile([path("p")]));
    switchTool("select");
    expect(undoDepth()).toBe(0);
  });
});

describe("a pen path being drawn owns its keys and its file", () => {
  const click = (x: number, y: number) => {
    handleViewportPointerDown(x, y, pe());
    handleViewportPointerUp(x, y, pe());
  };
  const ids = () => useStore.getState().objects.map((o) => o.id);
  /** The anchors placed so far: the preview less its tail at the pointer. */
  const placed = () => useStore.getState().drawingObject?.points?.slice(0, -1);

  /** The card is selected, moved once (so there is something to undo), then P. */
  beforeEach(() => {
    renderHook(() => useKeyboardShortcuts());
    load([rect("card", 200, 200)], ["card"]);
    key({ key: "ArrowRight" });
    expect(undoDepth()).toBe(1);
    switchTool("pen");
  });

  // The pen is module state: end the path so the next test starts without one.
  afterEach(() => {
    key({ key: "Enter" });
  });

  const emptyFile = (): KerfProject => ({
    version: "0.6.0",
    formatVersion: 4,
    name: "other",
    objects: [],
    layers: DEFAULT_LAYERS,
    camera: { x: 0, y: 0, zoom: 1 },
    workspaceWidth: 500,
    workspaceHeight: 300,
  });

  it.each([
    ["Backspace", { key: "Backspace" }],
    ["Delete", { key: "Delete" }],
    ["Cmd+Z", { key: "z", metaKey: true }],
    ["Ctrl+Z", { key: "z", ctrlKey: true }],
  ])("%s drops the last point and leaves the design alone", (_name, init) => {
    for (const x of [10, 30, 50, 70]) click(x, 10);
    expect(key(init).defaultPrevented).toBe(true);
    expect(ids()).toEqual(["card"]);
    expect(get("card").transform.x).toBe(201);
    expect(undoDepth()).toBe(1);
    expect(placed()?.map((p) => p.x)).toEqual([10, 30, 50]);

    key({ key: "Enter" });
    const drawn = useStore.getState().objects[1];
    expect(drawn.points!.map((p) => p.x)).toEqual([10, 30, 50]);
    expect(drawn.transform).toMatchObject({ x: 10, width: 40 });
  });

  it("holding Backspace takes back the whole path and stops there", () => {
    click(10, 10);
    click(30, 10);
    key({ key: "Backspace" });
    for (let i = 0; i < 5; i++) key({ key: "Backspace", repeat: true });
    expect(useStore.getState().drawingObject).toBeNull();
    expect(ids()).toEqual(["card"]);

    // a fresh press, with nothing being drawn, is the ordinary Delete again
    key({ key: "Backspace" });
    expect(ids()).toEqual([]);
  });

  it("Backspace while the button shapes a point leaves the point before it straight", () => {
    click(10, 10);
    handleViewportPointerDown(30, 10, pe());
    handleViewportPointerMove(35, 15, pe());
    key({ key: "Backspace" });
    handleViewportPointerMove(40, 20, pe());
    handleViewportPointerUp(40, 20, pe());
    expect(placed()).toEqual([{ x: 10, y: 10 }]);
  });

  it("Backspace in a number field edits the field, not the path", () => {
    click(10, 10);
    click(30, 10);
    const field = document.createElement("input");
    document.body.appendChild(field);
    const e = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    field.dispatchEvent(e);
    field.remove();
    expect(e.defaultPrevented).toBe(false);
    expect(placed()).toHaveLength(2);
    expect(ids()).toEqual(["card"]);
  });

  it("opening another file drops the path at once, and Enter adds nothing to it", () => {
    for (const x of [10, 30, 50]) click(x, 10);
    useStore.getState().loadProject(emptyFile());
    expect(useStore.getState().drawingObject).toBeNull();
    key({ key: "Enter" });
    expect(ids()).toEqual([]);
    expect(undoDepth()).toBe(0);
  });

  it("the next click in the other file starts a path of its own", () => {
    for (const x of [10, 30, 50]) click(x, 10);
    useStore.getState().loadProject(emptyFile());
    click(100, 100);
    click(120, 100);
    key({ key: "Enter" });
    expect(useStore.getState().objects).toHaveLength(1);
    expect(useStore.getState().objects[0].points!.map((p) => p.x)).toEqual([100, 120]);
  });
});

describe("the Line tool", () => {
  beforeEach(() => useTool("line"));

  it("a click adds no line and no undo step", () => {
    handleViewportPointerDown(10, 10, pe());
    handleViewportPointerUp(10, 10, pe());
    expect(useStore.getState().objects).toEqual([]);
    expect(useStore.getState().drawingObject).toBeNull();
    expect(undoDepth()).toBe(0);
  });

  it("a short line drawn zoomed in is still a line", () => {
    zoomTo(8); // 0.5 mm is 15 screen px here
    drag([10, 10], [10.5, 10]);
    expect(useStore.getState().objects).toHaveLength(1);
    expect(useStore.getState().objects[0].transform.width).toBeCloseTo(0.5, 9);
    expect(undoDepth()).toBe(1);
  });

  it("a jittery click stays nothing with the grid on", () => {
    // 104.9 and 105.1 are on either side of a grid step: snapped, that is 10 mm.
    useStore.setState({ snapToGrid: true, gridSize: 10 });
    drag([104.9, 103], [104.9 + screenPxToMm(1, 1), 103]);
    expect(useStore.getState().objects).toEqual([]);
    expect(undoDepth()).toBe(0);
  });
});

describe("Snap to Grid puts both ends of a new shape on the grid", () => {
  beforeEach(() => useStore.setState({ snapToGrid: true, gridSize: 10 }));

  it("a line starts on the grid, so a level line is cut level", () => {
    useTool("line");
    drag([21.3, 19.2], [78.8, 20.4]);
    const [line] = useStore.getState().objects;
    expect(line.points).toEqual([
      { x: 20, y: 20 },
      { x: 80, y: 20 },
    ]);
    expect(line.transform).toMatchObject({ x: 20, y: 20, width: 60, height: 0 });
  });

  it.each([
    ["rectangle", "down and right", [14, 14], [36, 36]],
    ["rectangle", "up and left", [36, 36], [14, 14]],
    ["ellipse", "down and right", [14, 14], [36, 36]],
  ] as const)("a %s drawn %s from 14 to 36 reaches 40", (tool, _way, from, to) => {
    useTool(tool);
    drag([from[0], from[1]], [to[0], to[1]]);
    const { x, y, width, height } = useStore.getState().objects[0].transform;
    expect([x, y]).toEqual([10, 10]);
    expect([x + width, y + height]).toEqual([40, 40]);
  });

  it("with the grid off, a shape keeps the corners it was given", () => {
    useStore.setState({ snapToGrid: false });
    useTool("rectangle");
    drag([14, 14], [36, 37]);
    expect(useStore.getState().objects[0].transform).toMatchObject({
      x: 14,
      y: 14,
      width: 22,
      height: 23,
    });
  });
});

describe("a jittery click with a shape tool draws nothing", () => {
  it.each(["line", "rectangle", "ellipse"] as const)(
    "%s: under 4 screen px adds nothing, past it draws to the pointer",
    (tool) => {
      useTool(tool);
      zoomTo(0.25); // 2 px is 2.1 mm, big enough to be kept as a shape
      const jitter = screenPxToMm(2, 0.25);
      drag([10, 10], [10 + jitter, 10 + jitter]);
      expect(useStore.getState().objects).toEqual([]);
      expect(useStore.getState().drawingObject).toBeNull();
      expect(undoDepth()).toBe(0);

      const real = screenPxToMm(4, 0.25);
      drag([10, 10], [10 + real, 10 + real]);
      expect(useStore.getState().objects).toHaveLength(1);
      expect(useStore.getState().objects[0].transform.width).toBeCloseTo(real, 9);
      expect(undoDepth()).toBe(1);
    }
  );
});

describe("a shape with no width or no height is not added", () => {
  const nothingAdded = () => {
    expect(useStore.getState().objects).toEqual([]);
    expect(useStore.getState().drawingObject).toBeNull();
    expect(undoDepth()).toBe(0);
  };

  describe.each(["rectangle", "ellipse"] as const)("%s", (tool) => {
    beforeEach(() => useTool(tool));

    it.each([
      ["across", [248, 10]],
      ["down", [10, 248]],
    ] as const)("a straight drag %s", (_name, to) => {
      drag([10, 10], [to[0], to[1]]);
      nothingAdded();
    });

    it("a drag the grid flattens", () => {
      useStore.setState({ snapToGrid: true, gridSize: 10 });
      drag([10, 10], [60, 14]);
      nothingAdded();
    });
  });

  it("a straight line is still a line", () => {
    useTool("line");
    drag([10, 10], [248, 10]);
    expect(useStore.getState().objects).toHaveLength(1);
  });
});
