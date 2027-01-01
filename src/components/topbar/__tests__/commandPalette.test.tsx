/**
 * The command palette can be heard, and opens Trace (access AX4, CP-01 to CP-04).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn().mockResolvedValue(null),
  save: vi.fn().mockResolvedValue(null),
  ask: vi.fn().mockResolvedValue(false),
  confirm: vi.fn().mockResolvedValue(false),
  // New and Open stop at "save your changes?", so no row replaces the project under the next.
  message: vi.fn().mockResolvedValue("Cancel"),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readTextFile: vi.fn().mockRejectedValue(new Error("no file")),
  readFile: vi.fn().mockRejectedValue(new Error("no file")),
  writeTextFile: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
  exists: vi.fn().mockResolvedValue(false),
  remove: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
}));

import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { CommandPalette } from "../CommandPalette";

function object(id: string, type: DesignObject["type"]): DesignObject {
  return {
    id,
    type,
    name: id,
    transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };
}

function seed(objects: DesignObject[], selected: string[]) {
  useStore.setState({
    objects,
    objectsById: new Map(objects.map((o) => [o.id, o])),
    selectedIds: selected,
    selectedSet: new Set(selected),
    undoStack: [],
    redoStack: [],
    clipboard: [],
    activeTool: "select",
    nodeEditState: { pathId: null, selectedNodeIndex: null },
    openDialogs: new Set<string>(),
    consoleLines: [],
    statusMessage: null,
    gcodeResult: null,
    isDirty: true,
  });
}

const last = <T,>(list: T[]) => list[list.length - 1];
const openPalette = () => fireEvent.keyDown(window, { key: "k", ctrlKey: true });
const input = () => screen.getByPlaceholderText(/command/i) as HTMLInputElement;
const options = () => screen.queryAllByRole("option");
const selected = () => options().filter((o) => o.getAttribute("aria-selected") === "true");

function run(search: string) {
  openPalette();
  fireEvent.change(input(), { target: { value: search } });
  fireEvent.keyDown(input(), { key: "Enter" });
}

const dialogs = () => [...useStore.getState().openDialogs];

let scrolled: HTMLElement[] = [];
const scrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  scrolled = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this);
  };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockRejectedValue(new Error("Rust backend not available"));
  seed([], []);
  render(<CommandPalette />);
});

afterEach(() => {
  cleanup();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  vi.restoreAllMocks();
});

const REFUSAL = "Select one picture first, then choose Trace Image.";

describe("CP-01 Trace Image", () => {
  it("opens with one picture selected", () => {
    seed([object("pic", "image")], ["pic"]);
    run("trace");
    expect(dialogs()).toEqual(["trace"]);
    expect(useStore.getState().statusMessage).toBeNull();
  });

  it.each([
    ["nothing selected", [object("pic", "image")], []],
    ["a rectangle selected", [object("r", "rectangle")], ["r"]],
    ["two pictures selected", [object("a", "image"), object("b", "image")], ["a", "b"]],
  ])("refuses in words with %s", (_name, objects, ids) => {
    seed(objects, ids);
    run("trace");
    expect(dialogs()).toEqual([]);
    expect(useStore.getState().statusMessage).toBe(REFUSAL);
    expect(last(useStore.getState().consoleLines)).toEqual({
      text: "Select an image object to trace",
      type: "error",
    });
  });
});

describe("CP-02 the highlighted row stays in view", () => {
  const active = () => document.getElementById(input().getAttribute("aria-activedescendant")!);

  it("is asked to scroll into view as the arrows move, and the input names it", () => {
    openPalette();
    for (let i = 0; i < 20; i++) fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(active()).toBe(options()[20]);
    expect(selected()).toEqual([options()[20]]);
    expect(last(scrolled)).toBe(options()[20]);
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    expect(last(scrolled)).toBe(options()[19]);
  });

  it("follows the filtered list", () => {
    openPalette();
    for (let i = 0; i < 20; i++) fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.change(input(), { target: { value: "zoom" } });
    expect(active()).toBe(options()[0]);
    expect(last(scrolled)).toBe(options()[0]);
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(active()).toBe(options()[1]);
    expect(last(scrolled)).toBe(options()[1]);
    fireEvent.change(input(), { target: { value: "no such command" } });
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("a pointer highlights a row without scrolling the list", () => {
    openPalette();
    scrolled = [];
    fireEvent.mouseMove(options()[5]);
    expect(selected()).toEqual([options()[5]]);
    expect(scrolled).toEqual([]);
  });
});

/** Every dialog a palette row may open. `materialTest` is left out: its dialog moves the head. */
const PALETTE_DIALOGS = [
  "grbl",
  "nesting",
  "notes",
  "qr",
  "settings",
  "shortcuts",
  "trace",
  "variableText",
];

describe("CP-03 no row reaches the machine", () => {
  it("running every row sends no serial command and opens only the listed dialogs", async () => {
    openPalette();
    const ids = options().map((o) => o.id);
    expect(ids.length).toBeGreaterThan(50);
    fireEvent.keyDown(window, { key: "Escape" });

    const opened = new Set<string>();
    for (const id of ids) {
      act(() => seed([object("pic", "image")], ["pic"]));
      openPalette();
      await act(async () => {
        fireEvent.click(document.getElementById(id)!);
        // The file rows import their Tauri modules on demand.
        await vi.dynamicImportSettled();
      });
      for (const name of dialogs()) opened.add(name);
    }
    const serial = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd.startsWith("serial_"));
    expect(serial).toEqual([]);
    expect([...opened].sort()).toEqual(PALETTE_DIALOGS);
  });
});

describe("CP-04 roles and names", () => {
  it("names the box and the list, and marks the highlighted row", () => {
    openPalette();
    const box = screen.getByRole("combobox", { name: "Commands" });
    const list = screen.getByRole("listbox", { name: "Commands" });
    expect(box).toBe(input());
    expect(box.getAttribute("aria-controls")).toBe(list.id);
    expect(box.getAttribute("aria-expanded")).toBe("true");
    expect(box.getAttribute("aria-autocomplete")).toBe("list");
    expect(options().every((o) => list.contains(o))).toBe(true);
    expect(selected()).toEqual([options()[0]]);
    expect(box.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(options()[0].textContent).toContain("New Project");
  });

  it.each(["Trace Image", "Keyboard Shortcuts", "Zoom In", "Zoom Out"])("has a %s row", (name) => {
    openPalette();
    expect(screen.queryByText(name)).not.toBeNull();
  });

  it("Zoom In, Zoom Out and Keyboard Shortcuts do what they say", () => {
    useStore.setState({ camera: { x: 0, y: 0, zoom: 1 } });
    run("Zoom In");
    expect(useStore.getState().camera.zoom).toBeCloseTo(1.25);
    run("Zoom Out");
    expect(useStore.getState().camera.zoom).toBeCloseTo(1);
    run("Keyboard Shortcuts");
    expect(dialogs()).toEqual(["shortcuts"]);
  });
});
