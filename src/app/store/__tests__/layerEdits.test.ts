/**
 * Layer edits in the undo history.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { useStore } from "../index";
import { editLayer, editLayers, editOverlay, historyKey, inOneStep } from "../layerEdits";
import { DEFAULT_LAYERS } from "../../types";
import type { DesignObject, Layer } from "../../types";

const rect: DesignObject = {
  id: "r1",
  type: "rectangle",
  name: "Rectangle",
  transform: { x: 10, y: 10, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 1,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
};

const RESULT = {
  gcode: "G21\nM2",
  moves: [],
  totalDistance: 0,
  cutDistance: 0,
  travelDistance: 0,
  estimatedTimeSecs: 0,
  lineCount: 2,
};

beforeEach(() => {
  const layers: Layer[] = DEFAULT_LAYERS.map((l, i) =>
    i === 1 ? { ...l, power: 30, powerMin: 10, speed: 3000 } : { ...l }
  );
  useStore.setState({
    layers,
    activeLayerIndex: 1,
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    _propertyEditSnapshot: null,
    gcodeResult: null,
    gcodeStale: false,
    isDirty: false,
  });
});

const state = () => useStore.getState();
const layer = (i: number) => state().layers[i];
const steps = () => state().undoStack.length;
const undo = () => state().undo();
const redo = () => state().redo();

describe("one edit, one step", () => {
  it("undo and redo put the number back and forth", () => {
    editLayer(1, { speed: 900 });
    expect(steps()).toBe(1);
    undo();
    expect(layer(1).speed).toBe(3000);
    redo();
    expect(layer(1).speed).toBe(900);
  });

  it("U1: a drag of 40 changes is one step", () => {
    const drag = {};
    for (let i = 1; i <= 40; i++) editLayer(1, { power: 30 + i }, drag);
    expect(steps()).toBe(1);
    undo();
    expect(layer(1).power).toBe(30);
    redo();
    expect(layer(1).power).toBe(70);
  });

  it("U1: the next drag is its own step", () => {
    editLayer(1, { power: 40 }, {});
    editLayer(1, { power: 50 }, {});
    expect(steps()).toBe(2);
    undo();
    expect(layer(1).power).toBe(40);
  });

  it("edits that bring no token take the one from inOneStep", () => {
    const held = {};
    inOneStep(held, () => editLayer(1, { speed: 900 }));
    inOneStep(held, () => editLayer(1, { speed: 910 }));
    expect(steps()).toBe(1);
    editLayer(1, { speed: 920 });
    expect(steps()).toBe(2);
  });

  it("an edit with no token never joins another", () => {
    editLayer(1, { power: 40 });
    editLayer(1, { power: 50 });
    expect(steps()).toBe(2);
  });

  it("a token does not join across another write to the layers", () => {
    const focus = {};
    editLayer(1, { power: 40 }, focus);
    state().updateLayer(1, { speed: 700 });
    editLayer(1, { power: 50 }, focus);
    expect(steps()).toBe(2);
    undo();
    expect(layer(1)).toMatchObject({ power: 40, speed: 700 });
  });

  it("a token does not join across an undo and a redo", () => {
    const focus = {};
    editLayer(1, { power: 40 }, focus);
    undo();
    redo();
    editLayer(1, { power: 50 }, focus);
    expect(steps()).toBe(2);
  });

  it("a token does not join across a drawing step", () => {
    const focus = {};
    editLayer(1, { power: 40 }, focus);
    state().withUndo("add", () => state().addObject(rect));
    editLayer(1, { power: 50 }, focus);
    expect(steps()).toBe(3);
  });

  it("an edit that changes nothing adds no step and keeps redo", () => {
    editLayer(1, { power: 40 });
    undo();
    editLayer(1, { power: 30 });
    expect(steps()).toBe(0);
    expect(state().redoStack.length).toBe(1);
  });

  it("U10: three layers change and come back in one step", () => {
    const before = state().layers.map((l) => l.speed);
    editLayers([
      { index: 0, partial: { speed: 111 } },
      { index: 1, partial: { speed: 222 } },
      { index: 2, partial: { speed: 333 } },
    ]);
    expect(steps()).toBe(1);
    undo();
    expect(state().layers.map((l) => l.speed)).toEqual(before);
    redo();
    expect([layer(0).speed, layer(1).speed, layer(2).speed]).toEqual([111, 222, 333]);
  });
});

describe("what a step holds", () => {
  it("U2: edit, reorder, edit, then three undos return the start", () => {
    const start = state().layers;
    editLayer(1, { speed: 900 });
    state().reorderLayers(1, 0);
    editLayer(0, { power: 55 });
    const end = state().layers;
    undo();
    undo();
    undo();
    expect(state().layers).toEqual(start);
    redo();
    redo();
    redo();
    expect(state().layers).toEqual(end);
  });

  it("U3: Power lowered under Min Pwr comes back with it", () => {
    editLayer(1, { power: 5 });
    expect(layer(1).powerMin).toBe(5);
    undo();
    expect(layer(1)).toMatchObject({ power: 30, powerMin: 10 });
  });

  it("U4: an import made after the edit survives its undo", () => {
    editLayer(1, { speed: 900 });
    state().addObject(rect);
    undo();
    expect(layer(1).speed).toBe(3000);
    expect(state().objects).toEqual([rect]);
  });

  it("U5: undo and redo leave G-code out of date and the project unsaved", () => {
    editLayer(1, { speed: 900 });
    useStore.setState({ gcodeResult: RESULT, gcodeStale: false, isDirty: false });
    undo();
    expect(state().gcodeStale).toBe(true);
    expect(state().isDirty).toBe(true);
    useStore.setState({ gcodeStale: false });
    redo();
    expect(state().gcodeStale).toBe(true);
  });

  it("a key the layer did not have goes back to absent", () => {
    editLayer(1, { activePreset: "Cut", activePresetId: "walnut" });
    expect(layer(1).activePresetId).toBe("walnut");
    undo();
    expect("activePresetId" in layer(1)).toBe(false);
    expect("activePreset" in layer(1)).toBe(false);
    redo();
    expect(layer(1)).toMatchObject({ activePreset: "Cut", activePresetId: "walnut" });
  });

  it("U6: an outline pass that was absent returns to absent", () => {
    state().updateLayer(1, { mode: "fillLine" });
    expect("lineOverlay" in layer(1)).toBe(false);
    editOverlay(1, { power: 60 });
    expect(layer(1).lineOverlay?.power).toBe(60);
    undo();
    expect("lineOverlay" in layer(1)).toBe(false);
    redo();
    expect(layer(1).lineOverlay?.power).toBe(60);
  });

  it("a drag on the outline pass is one step", () => {
    state().updateLineOverlay(1, { power: 80 });
    const drag = {};
    editOverlay(1, { power: 70 }, drag);
    editOverlay(1, { power: 60 }, drag);
    expect(steps()).toBe(1);
    undo();
    expect(layer(1).lineOverlay?.power).toBe(80);
  });

  it("an old outline pass with Min Pwr above Power is not written back", () => {
    useStore.setState({
      layers: state().layers.map((l) =>
        l.index === 1
          ? {
              ...l,
              mode: "fillLine" as const,
              lineOverlay: {
                power: 40,
                powerMin: 60,
                speed: 1200,
                passes: 1,
                powerMode: "variable" as const,
              },
            }
          : l
      ),
    });
    editOverlay(1, { speed: 900 });
    undo();
    expect(layer(1).lineOverlay).toMatchObject({ speed: 1200, power: 40, powerMin: 40 });
  });

  it("U9: an open Properties edit is recorded before the layer edit", () => {
    state().addObject(rect);
    state().beginPropertyEdit();
    state().updateObject("r1", { name: "Renamed" });
    editLayer(1, { speed: 900 });
    undo();
    expect(layer(1).speed).toBe(3000);
    expect(state().objects[0].name).toBe("Renamed");
    undo();
    expect(state().objects[0].name).toBe("Rectangle");
  });
});

describe("historyKey", () => {
  const press = (key: string, extra = {}) =>
    historyKey({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...extra });

  it("reads Cmd+Z and Ctrl+Z, and their Shift forms", () => {
    expect(press("z", { metaKey: true })).toBe("undo");
    expect(press("z", { ctrlKey: true })).toBe("undo");
    expect(press("Z", { metaKey: true, shiftKey: true })).toBe("redo");
    expect(press("Z", { ctrlKey: true, shiftKey: true })).toBe("redo");
  });

  it("reads nothing else, and never a Stop key", () => {
    expect(press("z")).toBeNull();
    expect(press("z", { ctrlKey: true, altKey: true })).toBeNull();
    expect(press(".", { ctrlKey: true })).toBeNull();
    expect(press("Escape", { shiftKey: true })).toBeNull();
  });
});
