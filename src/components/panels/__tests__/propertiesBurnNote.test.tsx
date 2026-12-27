/**
 * Canvas B10: outlines that touch inside a group burn together as one
 * even-odd area, which the canvas cannot tint. Properties says so, so an
 * untinted letter with a hole is not read as "will not burn".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, cleanup, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { DEFAULT_LAYERS } from "../../../app/types";
import { buildGroupObject } from "../../../lib/geometry";
import { PropertiesPanel } from "../PropertiesPanel";

function square(id: string, x: number, y: number, size: number): DesignObject {
  return {
    id,
    type: "path",
    name: id,
    transform: { x, y, width: size, height: size, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#000000",
    strokeWidth: 1,
    opacity: 1,
    points: [
      { x, y },
      { x: x + size, y },
      { x: x + size, y: y + size },
      { x, y: y + size },
    ],
    closed: true,
  };
}

function show(objects: DesignObject[], selectedIds: string[], layers = DEFAULT_LAYERS) {
  useStore.setState({
    objects,
    objectsById: new Map(objects.map((o) => [o.id, o])),
    selectedIds,
    selectedSet: new Set(selectedIds),
    layers,
  });
  const { container } = render(<PropertiesPanel />);
  return container.querySelector('[data-testid="shared-burn-note"]');
}

const letterO = () =>
  buildGroupObject([square("o", 20, 0, 10), square("hole", 23, 3, 4)], "O", "O", 0);
const apart = () =>
  buildGroupObject([square("h", 0, 0, 10), square("l", 40, 0, 10)], "HL", "HL", 0);

beforeEach(() => {
  cleanup();
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    layers: DEFAULT_LAYERS,
  });
});

describe("Properties: the note for a shape that burns as one area", () => {
  it("is shown for a selected letter with a hole on Engrave", () => {
    const note = show([letterO()], ["O"]);
    expect(note?.textContent).toBe("Burns as one filled area. Open Preview to see it.");
    expect(note?.textContent).not.toContain("\u2014");
  });

  it("is not shown when the group's outlines are apart and tinted", () => {
    expect(show([apart()], ["HL"])).toBeNull();
  });

  it("is not shown for a plain shape, or when the letter is not the selection", () => {
    expect(show([square("solo", 0, 0, 10)], ["solo"])).toBeNull();
    cleanup();
    expect(show([letterO(), square("solo", 60, 0, 10)], ["solo"])).toBeNull();
  });

  it("is shown when the letter is one of several selected shapes", () => {
    expect(show([letterO(), square("solo", 60, 0, 10)], ["O", "solo"])).not.toBeNull();
  });

  it("is not shown on a line layer or with the layer's output off", () => {
    const line = DEFAULT_LAYERS.map((l) => (l.index === 0 ? { ...l, mode: "line" as const } : l));
    expect(show([letterO()], ["O"], line)).toBeNull();
    cleanup();
    const off = DEFAULT_LAYERS.map((l) => (l.index === 0 ? { ...l, output: false } : l));
    expect(show([letterO()], ["O"], off)).toBeNull();
  });
});

describe("Properties: the note is not re-checked on every move of a drag", () => {
  const note = (container: HTMLElement) =>
    container.querySelector('[data-testid="shared-burn-note"]');
  const setObjects = (objects: DesignObject[]) =>
    act(() => {
      useStore.setState({ objects, objectsById: new Map(objects.map((o) => [o.id, o])) });
    });
  const pair = (bx: number) =>
    buildGroupObject([square("a", 0, 0, 10), square("b", bx, 0, 10)], "G", "G", 0);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits until the shapes have been still for 150 ms", () => {
    useStore.setState({ selectedIds: ["G"], selectedSet: new Set(["G"]) });
    setObjects([pair(40)]);
    const { container } = render(<PropertiesPanel />);
    expect(note(container)).toBeNull();

    // Eight moves 20 ms apart bring "b" onto "a". Nothing is checked meanwhile.
    for (let i = 1; i <= 8; i++) {
      setObjects([pair(40 - i * 5)]);
      act(() => {
        vi.advanceTimersByTime(20);
      });
      expect(note(container)).toBeNull();
    }
    act(() => {
      vi.advanceTimersByTime(129);
    });
    expect(note(container)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(note(container)).not.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers at once when the selection or a layer changes", () => {
    setObjects([pair(5), square("solo", 60, 0, 10)]);
    useStore.setState({ selectedIds: ["solo"], selectedSet: new Set(["solo"]) });
    const { container } = render(<PropertiesPanel />);
    expect(note(container)).toBeNull();
    act(() => {
      useStore.setState({ selectedIds: ["G"], selectedSet: new Set(["G"]) });
    });
    expect(note(container)).not.toBeNull();
    act(() => {
      useStore.setState({
        layers: DEFAULT_LAYERS.map((l) => (l.index === 0 ? { ...l, output: false } : l)),
      });
    });
    expect(note(container)).toBeNull();
  });
});
