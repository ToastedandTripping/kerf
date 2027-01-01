/**
 * The preset menu in the layer panel: the one picked is the one applied.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { render, fireEvent, cleanup } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { Layer, MaterialPreset } from "../../../app/types";
import { LayerPanel } from "../LayerPanel";

const birch: MaterialPreset = {
  id: "birch",
  name: "Cut",
  material: "Birch ply",
  thickness: "3mm",
  mode: "line",
  power: 90,
  powerMin: 0,
  speed: 600,
  passes: 2,
  airAssist: true,
  interval: 0.1,
};
const walnut: MaterialPreset = {
  id: "walnut",
  name: "Cut",
  material: "Walnut veneer",
  thickness: "0.6mm",
  mode: "line",
  power: 22,
  powerMin: 5,
  speed: 1700,
  passes: 1,
  airAssist: false,
  interval: 0.2,
};
const cherry: MaterialPreset = {
  ...walnut,
  id: "cherry",
  name: "Cherry score",
  material: "Cherry",
  speed: 1500,
};

/** The seven settings, as a layer that had the preset applied holds them. */
function settings(p: MaterialPreset): Partial<Layer> {
  const { mode, power, powerMin, speed, passes, airAssist, interval } = p;
  return { mode, power, powerMin, speed, passes, airAssist, interval };
}

function seed(extra: Partial<Layer> = {}) {
  useStore.setState({
    layers: DEFAULT_LAYERS.map((l, i) => (i === 1 ? { ...l, ...extra } : { ...l })),
    materials: [birch, walnut, cherry],
    activeLayerIndex: 1,
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
  });
}

beforeEach(() => seed());
afterEach(cleanup);

const layer = () => useStore.getState().layers[1];

function open() {
  const view = render(<LayerPanel />);
  fireEvent.click(view.container.querySelectorAll("button[aria-expanded]")[1]);
  const name = layer().name;
  const menu = view.container.querySelector<HTMLSelectElement>(
    `select[aria-label="${name} preset"]`
  );
  if (!menu) throw new Error("no preset menu");
  /** Picks by the words on screen, as a person does. */
  const pick = (words: string) => {
    const option = Array.from(menu.options).find((o) => o.text === words);
    if (!option) throw new Error(`no option reading ${words}`);
    fireEvent.change(menu, { target: { value: option.value } });
  };
  const shows = () => menu.options[menu.selectedIndex].text;
  return { ...view, menu, pick, shows };
}

describe("the preset menu", () => {
  it("tells two presets of one name apart", () => {
    const { menu } = open();
    expect(Array.from(menu.options).map((o) => o.text)).toEqual([
      "Custom",
      "Cut (Birch ply 3mm)",
      "Cut (Walnut veneer 0.6mm)",
      "Cherry score",
    ]);
  });

  it("P1: picking the second Cut applies the second one's numbers", () => {
    const { pick, shows } = open();
    pick("Cut (Walnut veneer 0.6mm)");
    expect(layer()).toMatchObject({
      mode: "line",
      power: 22,
      powerMin: 5,
      speed: 1700,
      passes: 1,
      airAssist: false,
      interval: 0.2,
      activePreset: "Cut",
      activePresetId: "walnut",
    });
    expect(shows()).toBe("Cut (Walnut veneer 0.6mm)");
  });

  it("P1: and the first can be picked after it", () => {
    const { pick, shows } = open();
    pick("Cut (Walnut veneer 0.6mm)");
    pick("Cut (Birch ply 3mm)");
    expect(layer()).toMatchObject({ power: 90, speed: 600, passes: 2, activePresetId: "birch" });
    expect(shows()).toBe("Cut (Birch ply 3mm)");
  });

  it("P3: an old file with a name only one preset has shows it", () => {
    seed({ ...settings(cherry), activePreset: "Cherry score" });
    expect(open().shows()).toBe("Cherry score");
  });

  it("P3: an old file with a shared name shows Custom", () => {
    seed({ ...settings(birch), activePreset: "Cut" });
    expect(open().shows()).toBe("Custom");
  });

  it("P3b: an id left behind with no name shows Custom", () => {
    seed({ ...settings(walnut), activePresetId: "walnut" });
    expect(open().shows()).toBe("Custom");
  });

  it("P3b: an id beside another preset's name shows the named one", () => {
    seed({ ...settings(cherry), activePreset: "Cherry score", activePresetId: "walnut" });
    expect(open().shows()).toBe("Cherry score");
  });

  it("W1: a name over other numbers shows Custom, and picking it applies it", () => {
    seed({ ...settings(birch), activePreset: "Cherry score", activePresetId: "cherry" });
    const { pick, shows } = open();
    expect(shows()).toBe("Custom");
    pick("Cherry score");
    expect(layer()).toMatchObject({ power: 22, speed: 1500, passes: 1 });
    expect(shows()).toBe("Cherry score");
  });

  it("P3c: a hand edit shows Custom and keeps the numbers", () => {
    const { pick, shows, container } = open();
    pick("Cut (Walnut veneer 0.6mm)");
    const speed = container.querySelector<HTMLInputElement>(
      `input[aria-label="${layer().name} speed"]`
    )!;
    fireEvent.change(speed, { target: { value: "1500" } });
    fireEvent.keyDown(speed, { key: "Enter" });
    expect(shows()).toBe("Custom");
    expect(layer()).toMatchObject({ power: 22, speed: 1500 });
    expect(layer().activePreset).toBeUndefined();
  });

  it("F3-10: an edit no preset holds keeps the name", () => {
    const { pick, shows, container, getByText } = open();
    pick("Cut (Walnut veneer 0.6mm)");
    fireEvent.click(getByText("Lock"));
    fireEvent.click(getByText(/Advanced/));
    const gap = container.querySelector<HTMLInputElement>(
      `input[aria-label="${layer().name} tab gap"]`
    )!;
    fireEvent.change(gap, { target: { value: "20" } });
    fireEvent.keyDown(gap, { key: "Enter" });
    expect(layer().tabSpacing).toBe(20);
    expect(layer().locked).toBe(true);
    expect(shows()).toBe("Cut (Walnut veneer 0.6mm)");
  });

  it("F3-10: an edit a preset does hold still drops it, after one that it does not", () => {
    const { pick, shows, getByText } = open();
    pick("Cut (Walnut veneer 0.6mm)");
    fireEvent.click(getByText("Lock"));
    fireEvent.click(getByText("Air Assist"));
    expect(shows()).toBe("Custom");
    expect(layer().activePreset).toBeUndefined();
  });

  it("picking Custom drops the name and keeps the numbers", () => {
    const { pick, shows } = open();
    pick("Cut (Walnut veneer 0.6mm)");
    pick("Custom");
    expect(shows()).toBe("Custom");
    expect(layer().activePreset).toBeUndefined();
    expect(layer()).toMatchObject({ power: 22, speed: 1700 });
  });
});
