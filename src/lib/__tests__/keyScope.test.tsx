/**
 * Keys act only on what you can see (access AX1, KS-01 to KS-12): the key scopes, the mouse
 * focus rule and the Space rule, through the real useKeyboardShortcuts hook.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { useRef, useState } from "react";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import { useStore } from "../../app/store";
import type { DesignObject } from "../../app/types";
import { useKeyboardShortcuts } from "../shortcuts";
import { menuOpenedByMouse } from "../keyScope";
import { MenuBar } from "../../components/topbar/MenuBar";
import { fileOperations } from "../fileOps";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useEscapeClose } from "../hooks/useEscapeClose";

function Harness() {
  useKeyboardShortcuts();
  return null;
}

const RESULT = {
  gcode: "G0 X0 Y0",
  moves: [{ x: 0, y: 0, moveType: "rapid", speed: 1000, power: 0 }],
  totalDistance: 1,
  cutDistance: 0,
  travelDistance: 1,
  estimatedTimeSecs: 1,
  lineCount: 1,
};

function rect(id: string, x: number, over: Partial<DesignObject> = {}): DesignObject {
  return {
    id,
    type: "rectangle",
    name: id,
    transform: { x, y: x, width: 40, height: 30, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 1,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
    ...over,
  };
}

function pathWithNodes(): DesignObject {
  return {
    ...rect("p", 10),
    type: "path",
    points: [
      { x: 10, y: 10 },
      { x: 30, y: 10 },
      { x: 30, y: 30 },
    ],
    closed: true,
  };
}

const state = () => useStore.getState();

function seed(objects: DesignObject[] = [rect("a", 10), rect("b", 60), rect("c", 120)]) {
  useStore.setState({
    objects,
    objectsById: new Map(objects.map((o) => [o.id, o])),
    selectedIds: ["b"],
    selectedSet: new Set(["b"]),
    undoStack: [],
    redoStack: [],
    clipboard: [],
    activeTool: "select",
    nodeEditState: { pathId: null, selectedNodeIndex: null },
    gridVisible: true,
    snapToGrid: false,
    previewVisible: false,
    gcodeResult: null,
    openDialogs: new Set<string>(),
  });
}

function select(...ids: string[]) {
  useStore.setState({ selectedIds: ids, selectedSet: new Set(ids) });
}

function openPreview() {
  useStore.setState({ previewVisible: true, gcodeResult: RESULT });
}

const snapshot = () =>
  JSON.stringify([
    state().objects,
    state().selectedIds,
    state().activeTool,
    state().gridVisible,
    state().snapToGrid,
    state().clipboard,
    state().undoStack.length,
    state().nodeEditState,
  ]);

const focused = () => document.activeElement ?? document.body;

/** A keydown at the focused element, as the browser delivers one. */
function press(init: KeyboardEventInit, target: Element = focused()) {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

/** An element in the page, outside React. */
function add(tag: string, attrs: Record<string, string> = {}, parent: Element = document.body) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.appendChild(el);
  extras.push(el);
  return el;
}
let extras: Element[] = [];

/** A mouse click as Chromium and WebKitGTK deliver it: focus at mouse-down. */
function mouseClick(el: HTMLElement) {
  act(() => el.focus());
  fireEvent.mouseDown(el, { detail: 1 });
  fireEvent.mouseUp(el, { detail: 1 });
  fireEvent.click(el, { detail: 1 });
}

/** A press that ends somewhere else, so no click follows. */
function slideOff(el: HTMLElement) {
  act(() => el.focus());
  fireEvent.mouseDown(el, { detail: 1 });
  fireEvent.mouseUp(document.body, { detail: 0 });
}

const zoomAll = useStore.getState().zoomToFitAll;
const zoomSelection = useStore.getState().zoomToFitSelection;

beforeEach(() => {
  seed();
  render(<Harness />);
});

afterEach(() => {
  cleanup();
  for (const el of extras) el.remove();
  extras = [];
  vi.restoreAllMocks();
  useStore.setState({
    zoomToFitAll: zoomAll,
    zoomToFitSelection: zoomSelection,
    previewVisible: false,
    gcodeResult: null,
  });
});

interface Case {
  name: string;
  key: KeyboardEventInit;
  setup?: () => void;
}

const inPan = () => useStore.setState({ activeTool: "pan" });
const twoSelected = () => select("a", "b");
const onLayer = (layerIndex: number) => () =>
  seed([rect("a", 10), rect("b", 60, { layerIndex }), rect("c", 120)]);
const clip = () => useStore.setState({ clipboard: [rect("clip", 200)] });
const nodeTool = () => {
  seed([pathWithNodes()]);
  select("p");
  useStore.setState({ activeTool: "node", nodeEditState: { pathId: "p", selectedNodeIndex: 1 } });
};
const grouped = () => {
  select("a", "b");
  state().groupSelected();
};

/** Every canvas key Kerf binds, each from a state it changes. */
const CANVAS_KEYS: Case[] = [
  ...["v", "r", "e", "l", "p", "t", "n", "m"].map((k) => ({
    name: k,
    key: { key: k },
    setup: inPan,
  })),
  { name: "h", key: { key: "h" } },
  { name: "Delete", key: { key: "Delete" } },
  { name: "Backspace", key: { key: "Backspace" } },
  { name: "Cmd+Backspace", key: { key: "Backspace", metaKey: true } },
  { name: "node Delete", key: { key: "Delete" }, setup: nodeTool },
  ...["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].flatMap((k) => [
    { name: k, key: { key: k } },
    { name: `Ctrl+Shift+${k}`, key: { key: k, ctrlKey: true, shiftKey: true }, setup: twoSelected },
  ]),
  ...["PageUp", "PageDown"].flatMap((k) => [
    { name: k, key: { key: k } },
    { name: `Cmd+${k}`, key: { key: k, metaKey: true } },
  ]),
  { name: "Tab", key: { key: "Tab" } },
  { name: "Shift+Tab", key: { key: "Tab", shiftKey: true } },
  { name: "Escape", key: { key: "Escape" } },
  ...["1", "2", "3", "4", "5"].map((k) => ({ name: k, key: { key: k }, setup: onLayer(5) })),
  { name: "6", key: { key: "6" } },
  { name: "s", key: { key: "s" } },
  { name: "g", key: { key: "g" } },
  { name: "]", key: { key: "]" } },
  { name: "[", key: { key: "[" } },
  { name: "Ctrl+C", key: { key: "c", ctrlKey: true } },
  { name: "Ctrl+X", key: { key: "x", ctrlKey: true } },
  { name: "Ctrl+V", key: { key: "v", ctrlKey: true }, setup: clip },
  { name: "Alt+V", key: { key: "v", altKey: true }, setup: clip },
  { name: "Ctrl+D", key: { key: "d", ctrlKey: true } },
  { name: "Ctrl+A", key: { key: "a", ctrlKey: true } },
  { name: "Ctrl+Shift+I", key: { key: "i", ctrlKey: true, shiftKey: true } },
  { name: "Ctrl+Shift+H", key: { key: "h", ctrlKey: true, shiftKey: true } },
  { name: "Ctrl+Shift+V", key: { key: "v", ctrlKey: true, shiftKey: true } },
  { name: "Ctrl+Shift+C", key: { key: "c", ctrlKey: true, shiftKey: true } },
  { name: "Ctrl+G", key: { key: "g", ctrlKey: true }, setup: twoSelected },
  { name: "Ctrl+U", key: { key: "u", ctrlKey: true }, setup: grouped },
];

describe("KS-01 Preview covers the canvas", () => {
  it.each(CANVAS_KEYS)("$name changes something with Preview closed", ({ key, setup }) => {
    setup?.();
    const before = snapshot();
    press(key);
    expect(snapshot()).not.toBe(before);
  });

  it.each(CANVAS_KEYS)("$name changes nothing under Preview", ({ key, setup }) => {
    setup?.();
    openPreview();
    const before = snapshot();
    press(key);
    expect(snapshot()).toBe(before);
  });
});

describe("KS-02 Preview flagged open with no G-code", () => {
  it("draws nothing, so the keys work", () => {
    useStore.setState({ previewVisible: true, gcodeResult: null });
    press({ key: "Delete" });
    expect(state().objects.map((o) => o.id)).toEqual(["a", "c"]);
  });
});

function spyCommands() {
  return {
    newProject: vi.spyOn(fileOperations, "newProject").mockResolvedValue(undefined),
    openProject: vi.spyOn(fileOperations, "openProject").mockResolvedValue(undefined),
    save: vi.spyOn(fileOperations, "saveProject").mockResolvedValue(true),
    saveAs: vi.spyOn(fileOperations, "saveProjectAs").mockResolvedValue(true),
  };
}

function range() {
  const el = add("input", { type: "range" });
  act(() => el.focus());
  return el;
}

describe.each<[string, () => HTMLElement]>([
  ["the page", () => document.body],
  ["a range input (the Preview slider)", range],
  [
    "a button",
    () => {
      const el = add("button");
      act(() => el.focus());
      return el;
    },
  ],
])("KS-03 the commands that stay alive under Preview, with focus on %s", (_name, focus) => {
  beforeEach(() => {
    openPreview();
    focus();
  });

  it("New, Open, Save and Save As run", () => {
    const spies = spyCommands();
    press({ key: "n", metaKey: true });
    press({ key: "o", metaKey: true });
    press({ key: "s", metaKey: true });
    press({ key: "S", metaKey: true, shiftKey: true });
    for (const spy of Object.values(spies)) expect(spy).toHaveBeenCalledTimes(1);
  });

  it("Undo and Redo run", () => {
    act(() => state().duplicateInPlace());
    press({ key: "z", metaKey: true });
    expect(state().objects).toHaveLength(3);
    press({ key: "Z", metaKey: true, shiftKey: true });
    expect(state().objects).toHaveLength(4);
    press({ key: "z", ctrlKey: true });
    press({ key: "y", ctrlKey: true });
    expect(state().objects).toHaveLength(4);
  });

  it("the four zooms move the camera", () => {
    const all = vi.fn();
    const selection = vi.fn();
    useStore.setState({
      camera: { x: 0, y: 0, zoom: 1 },
      zoomToFitAll: all,
      zoomToFitSelection: selection,
    });
    expect(press({ key: "+", metaKey: true }).defaultPrevented).toBe(true);
    expect(state().camera.zoom).toBeCloseTo(1.25);
    press({ key: "=", metaKey: true });
    expect(state().camera.zoom).toBeCloseTo(1.5625);
    press({ key: "-", metaKey: true });
    expect(state().camera.zoom).toBeCloseTo(1.25);
    press({ key: "0", metaKey: true });
    expect(all).toHaveBeenCalledTimes(1);
    press({ key: "A", metaKey: true, shiftKey: true });
    expect(selection).toHaveBeenCalledTimes(1);
  });

  it("Cmd+C is left to the browser, and a canvas key does nothing", () => {
    expect(press({ key: "c", metaKey: true }).defaultPrevented).toBe(false);
    const before = snapshot();
    expect(press({ key: "Delete" }).defaultPrevented).toBe(false);
    expect(press({ key: "ArrowLeft" }).defaultPrevented).toBe(false);
    expect(snapshot()).toBe(before);
  });
});

describe("KS-03 a key a component already took", () => {
  it("is not run a second time from a slider under Preview", () => {
    act(() => state().duplicateInPlace());
    openPreview();
    const el = range();
    let taken = false;
    el.addEventListener("keydown", (e) => {
      e.preventDefault();
      taken = true;
    });
    press({ key: "z", metaKey: true });
    expect(taken).toBe(true);
    expect(state().objects).toHaveLength(4);
  });
});

describe("KS-04 Tab under Preview", () => {
  it("is prevented on the page and on a button, and nothing moves", () => {
    openPreview();
    expect(press({ key: "Tab" }).defaultPrevented).toBe(true);
    const el = add("button");
    act(() => el.focus());
    expect(press({ key: "Tab" }).defaultPrevented).toBe(true);
    expect(press({ key: "Tab", shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(el);
    expect(state().selectedIds).toEqual(["b"]);
  });

  it("is left to the browser on the slider, which keeps its arrows", () => {
    openPreview();
    range();
    expect(press({ key: "Tab" }).defaultPrevented).toBe(false);
  });
});

describe("KS-05 a number box with Preview open", () => {
  it("keeps Cmd+Z, digits, Backspace and Tab", () => {
    act(() => state().duplicateInPlace());
    openPreview();
    const el = add("input", { type: "number" });
    act(() => el.focus());
    const before = snapshot();
    for (const init of [
      { key: "z", metaKey: true },
      { key: "1" },
      { key: "Backspace" },
      { key: "Tab" },
    ]) {
      expect(press(init).defaultPrevented).toBe(false);
    }
    expect(snapshot()).toBe(before);
  });

  it("does not reach the node tool's Delete", () => {
    nodeTool();
    openPreview();
    const el = add("input", { type: "number" });
    act(() => el.focus());
    press({ key: "Delete" });
    expect(state().objects[0].points).toHaveLength(3);
  });
});

/** Counts the keys that get as far as `window`, where the canvas pan listens. */
function windowListener(type: "keydown" | "keyup" = "keydown") {
  const heard = vi.fn();
  window.addEventListener(type, heard);
  return { heard, stop: () => window.removeEventListener(type, heard) };
}

const SPACE = { key: " ", code: "Space" };

describe("KS-06 Space", () => {
  it("on a focused button is left alone and never reaches window, repeats included", () => {
    const el = add("button");
    act(() => el.focus());
    const down = windowListener();
    const up = windowListener("keyup");
    expect(press(SPACE).defaultPrevented).toBe(false);
    expect(press({ ...SPACE, repeat: true }).defaultPrevented).toBe(false);
    expect(down.heard).not.toHaveBeenCalled();
    fireEvent.keyUp(el, SPACE);
    expect(up.heard).toHaveBeenCalledTimes(1);
    down.stop();
    up.stop();
  });

  it("with focus on the page or in a field reaches window", () => {
    const down = windowListener();
    press(SPACE);
    const el = add("input", { type: "text" });
    act(() => el.focus());
    press(SPACE);
    expect(down.heard).toHaveBeenCalledTimes(2);
    down.stop();
  });

  it.each([
    ["under Preview", openPreview],
    ["with a dialog open", () => void add("div", { "aria-modal": "true" })],
  ])("%s never reaches window, and keyup does", (_name, setup) => {
    setup();
    const down = windowListener();
    const up = windowListener("keyup");
    expect(press(SPACE).defaultPrevented).toBe(false);
    fireEvent.keyUp(document.body, SPACE);
    expect(down.heard).not.toHaveBeenCalled();
    expect(up.heard).toHaveBeenCalledTimes(1);
    down.stop();
    up.stop();
  });

  it("other keys from a button still reach window", () => {
    const el = add("button");
    act(() => el.focus());
    const down = windowListener();
    press({ key: "?", code: "Slash" });
    expect(down.heard).toHaveBeenCalledTimes(1);
    down.stop();
  });
});

describe("KS-07 STOP keeps focus, PAUSE does not", () => {
  it("a clicked STOP keeps focus, and Space on it is untouched", () => {
    const stop = add("button", { "data-stop-variant": "idle" });
    mouseClick(stop);
    expect(document.activeElement).toBe(stop);
    expect(press(SPACE).defaultPrevented).toBe(false);
    slideOff(stop);
    expect(document.activeElement).toBe(stop);
  });

  it("a clicked PAUSE loses focus", () => {
    const pause = add("button");
    pause.textContent = "PAUSE";
    mouseClick(pause);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("KS-13 a press that ends anywhere but on its button leaves it unfocused", () => {
  function held(attrs: Record<string, string> = {}) {
    const el = add("button", attrs) as HTMLButtonElement;
    act(() => el.focus());
    fireEvent.pointerDown(el);
    return el;
  }

  // A disabled control gets `pointerup` but no `mouseup` that reaches `window`.
  it("released over a disabled neighbour, heard only as pointerup", () => {
    held();
    const neighbour = add("button", { disabled: "" });
    fireEvent.pointerUp(neighbour);
    expect(document.activeElement).toBe(document.body);
  });

  it("released on itself after disabling itself while held", () => {
    const el = held();
    // jsdom will not blur a disabled button, as a browser does, so the call is what is checked.
    const blur = vi.spyOn(el, "blur");
    el.disabled = true;
    fireEvent.pointerUp(el);
    expect(blur).toHaveBeenCalled();
  });

  it("released on itself: focus stays until the click, which follows", () => {
    const el = held();
    fireEvent.pointerUp(el);
    expect(document.activeElement).toBe(el);
  });

  it("loses the pointer capture", () => {
    fireEvent.lostPointerCapture(held());
    expect(document.activeElement).toBe(document.body);
  });

  it("the window loses focus before the release", () => {
    held();
    fireEvent.blur(window);
    expect(document.activeElement).toBe(document.body);
  });

  it("another element's blur is not the window's", () => {
    const el = held();
    fireEvent.blur(add("button"));
    expect(document.activeElement).toBe(el);
  });

  it("STOP keeps focus through all of them", () => {
    const stop = held({ "data-stop-variant": "idle" });
    fireEvent.pointerUp(document.body);
    fireEvent.lostPointerCapture(stop);
    fireEvent.blur(window);
    expect(document.activeElement).toBe(stop);
  });
});

describe("KS-16 leaving the window", () => {
  const leave = () => void fireEvent.blur(window);

  /** As Tab leaves it: focus, with no pointer press. */
  function reach(el: HTMLElement) {
    act(() => el.focus());
    return el;
  }

  function panel() {
    return add("div", { "data-motion-panel": "" });
  }

  const motion = (parent: Element, attrs: Record<string, string> = {}) =>
    add("button", { "data-motion": "", ...attrs }, parent);

  it("a button reached by Tab keeps the keyboard user's place", () => {
    const el = reach(add("button"));
    leave();
    expect(document.activeElement).toBe(el);
  });

  it.each(["pointerDown", "mouseDown"] as const)(
    "a button focused by a press (%s) lets go",
    (event) => {
      const el = add("button");
      fireEvent[event](el);
      reach(el);
      leave();
      expect(document.activeElement).toBe(document.body);
    }
  );

  it("a button pressed earlier and reached again by Tab keeps focus", () => {
    const el = add("button");
    fireEvent.pointerDown(el);
    press({ key: "Tab" });
    reach(el);
    leave();
    expect(document.activeElement).toBe(el);
  });

  it("STOP keeps focus, by Tab and by press", () => {
    const stop = reach(add("button", { "data-stop-variant": "idle" }, panel()));
    leave();
    expect(document.activeElement).toBe(stop);
    fireEvent.pointerDown(stop);
    leave();
    expect(document.activeElement).toBe(stop);
  });

  /** A panel whose motion button had keyboard focus when the window lost it. */
  function handedOff() {
    const box = panel();
    const row = add("div", {}, box);
    const held = motion(row);
    add("button", {}, row);
    reach(held);
    leave();
    return box;
  }

  it("a motion button gives focus to its panel, never to another button", () => {
    const box = handedOff();
    expect(document.activeElement).toBe(box);
    expect(box.getAttribute("tabindex")).toBe("-1");
  });

  it("from the panel Tab is the browser's, with or without Preview", () => {
    handedOff();
    expect(press({ key: "Tab" }).defaultPrevented).toBe(false);
    openPreview();
    expect(press({ key: "Tab", shiftKey: true }).defaultPrevented).toBe(false);
    expect(state().selectedIds).toEqual(["b"]);
  });

  it("from the panel the canvas keys do nothing, and Escape lets go", () => {
    handedOff();
    const before = snapshot();
    press({ key: "Delete" });
    press({ key: "ArrowLeft" });
    press({ key: "Enter" });
    expect(snapshot()).toBe(before);
    press({ key: "Escape" });
    expect(document.activeElement).toBe(document.body);
    expect(state().selectedIds).toEqual(["b"]);
  });

  it("a mouse press takes the panel out of reach again", () => {
    const box = handedOff();
    fireEvent.pointerDown(box);
    expect(document.activeElement).toBe(document.body);
    expect(box.hasAttribute("tabindex")).toBe(false);
  });

  it("a motion button with no panel lets go", () => {
    reach(add("button", { "data-motion": "" }));
    leave();
    expect(document.activeElement).toBe(document.body);
  });
});

/** Let React's change reach the menu watcher, and give a closing menu its 100 ms. */
const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

describe("KS-14 menu titles", () => {
  const title = (name = "File") => screen.getByRole("menuitem", { name });
  const isOpen = () => screen.queryByRole("menu") !== null;

  beforeEach(() => {
    render(<MenuBar />);
  });

  async function openByMouse() {
    mouseClick(title());
    await settle();
    expect(isOpen()).toBe(true);
  }

  async function openByKeyboard() {
    act(() => title().focus());
    press({ key: "Enter" });
    await settle();
    expect(isOpen()).toBe(true);
  }

  it.each<[string, () => void]>([
    ["the pointer leaves", () => void fireEvent.mouseLeave(title().parentElement!)],
    ["its title is clicked again", () => mouseClick(title())],
    ["Escape is pressed", () => void press({ key: "Escape" })],
  ])("a mouse-opened menu gives up its title when %s", async (_name, close) => {
    await openByMouse();
    expect(document.activeElement).toBe(title());
    close();
    await settle(150);
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(document.body);
    expect(state().selectedIds).toEqual(["b"]);
    expect(menuOpenedByMouse()).toBe(true);
  });

  it("a keyboard-opened menu returns to its title, and Escape changes nothing else", async () => {
    await openByKeyboard();
    press({ key: "Escape" });
    await settle(150);
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(title());
    expect(state().selectedIds).toEqual(["b"]);
    expect(menuOpenedByMouse()).toBe(false);
  });

  it("a keyboard opening after a mouse one keeps focus", async () => {
    await openByMouse();
    press({ key: "Escape" });
    await settle(150);
    await openByKeyboard();
    press({ key: "Escape" });
    await settle(150);
    expect(document.activeElement).toBe(title());
  });

  it.each(CANVAS_KEYS.filter((c) => ["Delete", "Backspace", "r", "s"].includes(c.name)))(
    "$name reaches the canvas from a title",
    ({ key, setup }) => {
      setup?.();
      act(() => title().focus());
      const before = snapshot();
      press(key);
      expect(snapshot()).not.toBe(before);
    }
  );

  it.each(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"])(
    "%s on a title does not nudge the selected shape",
    async (key) => {
      act(() => title("Edit").focus());
      const before = state().objects;
      press({ key });
      await settle();
      expect(state().objects).toBe(before);
    }
  );

  it("Escape on a title with no menu open lets go and keeps the selection", () => {
    act(() => title().focus());
    press({ key: "Escape" });
    expect(document.activeElement).toBe(document.body);
    expect(state().selectedIds).toEqual(["b"]);
  });

  it("Space on a title does not reach window", () => {
    act(() => title().focus());
    const down = windowListener();
    press(SPACE);
    expect(down.heard).not.toHaveBeenCalled();
    down.stop();
  });
});

/** Where focus was when the element's own click handler ran. */
function focusAtClick(el: HTMLElement) {
  const seen: (Element | null)[] = [];
  el.addEventListener("click", () => seen.push(document.activeElement));
  return seen;
}

describe("KS-08 a mouse press leaves no button focused", () => {
  it.each<[string, string, Record<string, string>]>([
    ["a button", "button", {}],
    ["the Machine header", "div", { role: "button", tabindex: "0" }],
    ["a menu item", "button", { role: "menuitem" }],
  ])("takes focus off %s before its handler runs", (_name, tag, attrs) => {
    const el = add(tag, attrs);
    const seen = focusAtClick(el);
    mouseClick(el);
    expect(seen).toEqual([document.body]);
    expect(document.activeElement).toBe(document.body);
  });

  it("works when the click lands on something inside the button", () => {
    const el = add("button");
    const icon = add("span", {}, el);
    act(() => el.focus());
    fireEvent.mouseDown(icon, { detail: 1 });
    fireEvent.mouseUp(icon, { detail: 1 });
    expect(document.activeElement).toBe(el);
    fireEvent.click(icon, { detail: 1 });
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps focus after a click by keyboard or assistive technology (detail 0)", () => {
    const el = add("button");
    act(() => el.focus());
    fireEvent.click(el, { detail: 0 });
    expect(document.activeElement).toBe(el);
  });

  it.each([
    ["a menu title", () => add("button", { role: "menuitem", "aria-haspopup": "menu" })],
    ["a button in a dialog", () => add("button", {}, add("div", { "aria-modal": "true" }))],
  ])("keeps focus on %s", (_name, make) => {
    const el = make();
    mouseClick(el);
    expect(document.activeElement).toBe(el);
    slideOff(el);
    expect(document.activeElement).toBe(el);
  });

  it("lets go when the press slides off and no click lands", () => {
    const el = add("button");
    slideOff(el);
    expect(document.activeElement).toBe(document.body);
  });

  it.each([1, 2])("lets go after a press of mouse button %i, which clicks nothing", (button) => {
    const el = add("button");
    act(() => el.focus());
    fireEvent.mouseDown(el, { button });
    fireEvent.mouseUp(el, { button });
    expect(document.activeElement).toBe(document.body);
  });

  it("lets go when a right press opens a menu that swallows the release", () => {
    const el = add("button");
    act(() => el.focus());
    fireEvent.contextMenu(el, { button: 2 });
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps focus for a menu key, which is not a mouse press", () => {
    const el = add("button");
    act(() => el.focus());
    fireEvent.contextMenu(el, { button: 0 });
    expect(document.activeElement).toBe(el);
  });

  it("lets go when the pointer press is cancelled", () => {
    const el = add("button");
    act(() => el.focus());
    fireEvent.pointerCancel(el);
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves a field alone", () => {
    const el = add("input", { type: "number" });
    act(() => el.focus());
    fireEvent.mouseUp(document.body);
    fireEvent.pointerCancel(document.body);
    expect(document.activeElement).toBe(el);
  });

  it("stops when the hook unmounts", () => {
    cleanup();
    const el = add("button");
    mouseClick(el);
    expect(document.activeElement).toBe(el);
    slideOff(el);
    expect(document.activeElement).toBe(el);
  });
});

/** Stays mounted while closed, like Kerf's dialogs: that is when focus is handed back. */
function Dialog({ expose }: { expose: (open: () => void) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, open);
  useEscapeClose(open, () => setOpen(false));
  expose(() => setOpen(true));
  if (!open) return null;
  return (
    <div ref={ref} role="dialog" aria-modal="true">
      <button onClick={() => setOpen(false)}>Done</button>
    </div>
  );
}

describe("KS-09 a dialog cannot hand focus back to a button the mouse used", () => {
  it("click Home, open a dialog, Tab, Escape: focus is on the page and Space reaches window", () => {
    // useFocusTrap only takes elements with a box, and jsdom lays nothing out.
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
    let open = () => {};
    render(<Dialog expose={(fn) => (open = fn)} />);
    const home = add("button");
    mouseClick(home);
    act(() => open());
    expect((focused() as HTMLElement).textContent).toBe("Done");
    press({ key: "Tab" });
    press({ key: "Escape" });
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(document.body);
    const down = windowListener();
    press(SPACE);
    expect(down.heard).toHaveBeenCalledTimes(1);
    down.stop();
  });
});

const DEAD_ON_A_BUTTON: [string, KeyboardEventInit][] = [
  ["Delete", { key: "Delete" }],
  ["Backspace", { key: "Backspace" }],
  ["Cmd+Delete", { key: "Delete", metaKey: true }],
  ["Cmd+Backspace", { key: "Backspace", metaKey: true }],
  ["1", { key: "1" }],
  ["r", { key: "r" }],
  ["s", { key: "s" }],
  ["g", { key: "g" }],
  ["]", { key: "]" }],
  ["[", { key: "[" }],
  ["ArrowLeft", { key: "ArrowLeft" }],
  ["ArrowDown", { key: "ArrowDown", shiftKey: true }],
  ["PageUp", { key: "PageUp" }],
  ["PageDown", { key: "PageDown" }],
  ["Cmd+PageUp", { key: "PageUp", metaKey: true }],
  ["Cmd+PageDown", { key: "PageDown", metaKey: true }],
  ["Enter", { key: "Enter" }],
];

describe.each<[string, string, Record<string, string>]>([
  ["a button", "button", {}],
  ["a role=button element", "div", { role: "button", tabindex: "0" }],
  ["a menu item", "button", { role: "menuitem" }],
])("KS-10 %s with focus, however it got there", (_name, tag, attrs) => {
  function focusIt() {
    const el = add(tag, attrs);
    act(() => el.focus());
    return el;
  }

  it.each(DEAD_ON_A_BUTTON)("%s does nothing and is not prevented", (_key, init) => {
    seed([rect("a", 10), rect("b", 60, { layerIndex: 5 }), rect("c", 120)]);
    focusIt();
    const before = snapshot();
    expect(press(init).defaultPrevented).toBe(false);
    expect(snapshot()).toBe(before);
  });

  it("the node tool's Delete does nothing", () => {
    nodeTool();
    focusIt();
    press({ key: "Delete" });
    expect(state().objects[0].points).toHaveLength(3);
  });

  it("Cmd+S, Cmd+D, Cmd+Z and Alt+V work", () => {
    const spies = spyCommands();
    focusIt();
    press({ key: "s", metaKey: true });
    expect(spies.save).toHaveBeenCalledTimes(1);
    press({ key: "d", metaKey: true });
    expect(state().objects).toHaveLength(4);
    press({ key: "z", metaKey: true });
    expect(state().objects).toHaveLength(3);
    act(clip);
    press({ key: "v", altKey: true });
    expect(state().objects).toHaveLength(4);
  });

  it("Tab does what it did: it steps the selected shape", () => {
    focusIt();
    expect(press({ key: "Tab" }).defaultPrevented).toBe(true);
    expect(state().selectedIds).toEqual(["c"]);
  });
});

describe("KS-11 Escape gives the keys back to the canvas", () => {
  it("takes focus off the button and keeps the selection, then Delete works", () => {
    const el = add("button");
    act(() => el.focus());
    useStore.setState({ activeTool: "rectangle" });
    press({ key: "Escape" });
    expect(document.activeElement).toBe(document.body);
    expect(state().selectedIds).toEqual(["b"]);
    expect(state().activeTool).toBe("rectangle");
    press({ key: "Delete" });
    expect(state().objects.map((o) => o.id)).toEqual(["a", "c"]);
  });

  it("a second Escape deselects", () => {
    const el = add("button");
    act(() => el.focus());
    press({ key: "Escape" });
    press({ key: "Escape" });
    expect(state().selectedIds).toEqual([]);
  });
});

const STOP_CHORDS: [string, KeyboardEventInit][] = [
  ["Cmd+.", { key: ".", code: "Period", metaKey: true }],
  ["Ctrl+.", { key: ".", code: "Period", ctrlKey: true }],
  ["Shift+Escape", { key: "Escape", code: "Escape", shiftKey: true }],
];

const SCOPES: [string, () => void][] = [
  ["canvas", () => {}],
  [
    "field",
    () => {
      const el = add("input");
      act(() => el.focus());
    },
  ],
  ["preview", openPreview],
  [
    "control",
    () => {
      const el = add("button");
      act(() => el.focus());
    },
  ],
  ["dialog", () => void add("div", { "aria-modal": "true" })],
];

describe.each(SCOPES)("KS-12 the Stop chords in the %s scope", (scope, setup) => {
  it.each(STOP_CHORDS)("%s is neither prevented nor stopped", (chord, init) => {
    setup();
    const before = snapshot();
    const holder = document.activeElement;
    const down = windowListener();
    expect(press(init).defaultPrevented).toBe(false);
    expect(down.heard).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(holder);
    // On the canvas Shift+Escape still deselects, as it did; the Stop key takes it first.
    if (scope !== "canvas" || chord !== "Shift+Escape") expect(snapshot()).toBe(before);
    down.stop();
  });
});
