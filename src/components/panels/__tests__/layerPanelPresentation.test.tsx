/**
 * What an open layer row shows, and which part of it drags.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { render, fireEvent, cleanup, within } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { DesignObject, Layer } from "../../../app/types";
import { LayerPanel } from "../LayerPanel";

function seed(objects: DesignObject[] = [], patch: Record<number, Partial<Layer>> = {}) {
  useStore.setState({
    layers: DEFAULT_LAYERS.map((l) => ({ ...l, ...(patch[l.index] ?? {}) })),
    materials: [],
    activeLayerIndex: 0,
    objects,
    objectsById: new Map(objects.map((o) => [o.id, o])),
    selectedIds: [],
    selectedSet: new Set(),
  });
}

beforeEach(() => seed());
afterEach(cleanup);

function shape(id: string, layerIndex: number, extra: Partial<DesignObject> = {}): DesignObject {
  return {
    id,
    type: "path",
    name: id,
    transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#000",
    strokeWidth: 1,
    opacity: 1,
    ...extra,
  };
}

const layers = () => useStore.getState().layers;

/** The panel with the named layer's settings open. */
function open(name: string) {
  const view = render(<LayerPanel />);
  const toggle = view.getByRole("button", { name: `${name} settings` });
  fireEvent.click(toggle);
  // Up from the toggle: the header, then the row.
  const header = toggle.parentElement!;
  return { ...view, header, row: header.parentElement! };
}

describe("dragging a layer", () => {
  it("U3-3: a press on the curve is not inside anything that drags", () => {
    seed([shape("photo", 0, { type: "image" })], { 0: { mode: "fill" } });
    const { header, row } = open("Engrave");
    fireEvent.click(within(row).getByText("Edit"));
    const canvas = document.querySelector('[role="dialog"] canvas')!;
    expect(canvas).not.toBeNull();
    expect(row.contains(canvas)).toBe(true);
    expect(canvas.closest('[draggable="true"]')).toBeNull();
    // The settings do not either, and the header still does.
    expect(within(row).getByText("Speed").closest('[draggable="true"]')).toBeNull();
    expect(within(header).getByText("Engrave").closest('[draggable="true"]')).not.toBeNull();
  });

  it("the header still moves the layer", () => {
    const { header, getByText } = open("Engrave");
    const names = layers().map((l) => l.name);
    fireEvent.dragStart(header);
    fireEvent.dragOver(getByText("Cut"));
    fireEvent.drop(getByText("Cut"));
    fireEvent.dragEnd(header);
    expect(layers().map((l) => l.name)).not.toEqual(names);
    expect(layers()[0].name).not.toBe("Engrave");
  });
});

/** Whether `a` comes before `b` in the page. */
const before = (a: Node, b: Node) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe("the shapes on a layer", () => {
  it("U3-7: 200 shapes stay below the settings, closed until asked for", () => {
    seed(Array.from({ length: 200 }, (_, i) => shape(`path ${i}`, 2)));
    const { row } = open("Cut");
    // Not shown yet, so none can be in the way.
    expect(within(row).queryAllByText(/^path \d+$/)).toHaveLength(0);

    const list = within(row).getByRole("button", { name: "Objects (200)" });
    expect(list.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(list);
    expect(list.getAttribute("aria-expanded")).toBe("true");
    expect(within(row).getAllByText(/^path \d+$/)).toHaveLength(200);

    const first = within(row).getByText("path 0");
    expect(before(within(row).getByText("Power"), first)).toBe(true);
    expect(before(within(row).getByText(/Advanced/), first)).toBe(true);
    const box = first.closest("button")!.parentElement!;
    expect(box.style.maxHeight).toBe("160px");
    expect(box.style.overflowY).toBe("auto");
  });

  it("F3-9: a group with children on two layers counts on each", () => {
    const parts = [shape("a", 2), shape("b", 2), shape("c", 1)];
    seed([shape("g", 0, { type: "group", children: parts })]);
    const { getByRole } = render(<LayerPanel />);
    const header = (name: string) =>
      getByRole("button", { name: `${name} settings` }).parentElement!;
    expect(within(header("Cut")).queryByText("2")).not.toBeNull();
    for (const [name, count] of [
      ["Engrave", null],
      ["Score", 1],
      ["Cut", 2],
    ] as const) {
      fireEvent.click(getByRole("button", { name: `${name} settings` }));
      const row = header(name).parentElement!;
      const list = within(row).queryByRole("button", { name: /^Objects/ });
      expect([name, list?.textContent?.match(/\d+/)?.[0]]).toEqual([
        name,
        count === null ? undefined : String(count),
      ]);
    }
  });

  it("a grouped shape selects its group", () => {
    seed([shape("g", 0, { type: "group", children: [shape("a", 2)] }), shape("loose", 2)]);
    const { row } = open("Cut");
    fireEvent.click(within(row).getByRole("button", { name: /^Objects/ }));
    fireEvent.click(within(row).getByText("a"));
    expect(useStore.getState().selectedIds).toEqual(["g"]);
    fireEvent.click(within(row).getByText("loose"), { shiftKey: true });
    expect(useStore.getState().selectedIds).toEqual(["g", "loose"]);
  });
});

describe("Min Pwr", () => {
  it.each(["line", "fill", "offsetFill", "fillLine"] as const)(
    "F3-9: a %s layer with no picture shows none",
    (mode) => {
      seed([shape("a", 2), shape("photo", 0, { type: "image" })], { 2: { mode } });
      const { row } = open("Cut");
      expect(within(row).getAllByText("Power").length).toBeGreaterThan(0);
      expect(within(row).queryByText("Min Pwr")).toBeNull();
    }
  );

  it("a layer holding a picture inside a group shows it, and the outline pass does not", () => {
    const photo = shape("photo", 2, { type: "image" });
    seed([shape("g", 0, { type: "group", children: [photo] })], { 2: { mode: "fillLine" } });
    const { row } = open("Cut");
    expect(within(row).getByText("Line Pass")).not.toBeNull();
    expect(within(row).getAllByText("Min Pwr")).toHaveLength(1);
    const box = row.querySelector('input[aria-label="Cut minimum power"]');
    expect(box).not.toBeNull();
  });
});

describe("Dither and Curve", () => {
  const PICTURE_ONLY = ["Dither", "Cell Size", "Angle", "Curve"];
  const curve = [
    { x: 0, y: 80 },
    { x: 255, y: 10 },
  ];
  const stored: Partial<Layer> = {
    dither: "newsprint",
    newsprintCellSize: 9,
    newsprintAngle: 20,
    powerCurve: curve,
  };
  const shown = (row: HTMLElement) =>
    PICTURE_ONLY.filter((label) => within(row).queryByText(label) !== null);

  it.each(["fill", "fillLine"] as const)(
    "a %s layer with no picture shows neither, and keeps what is stored",
    (mode) => {
      seed([shape("a", 0), shape("photo", 2, { type: "image" })], { 0: { mode, ...stored } });
      const before = layers()[0];
      const { row } = open("Engrave");
      expect(shown(row)).toEqual([]);
      // The settings a filled shape does burn with stay.
      for (const label of ["Interval", "Order", "Scan Angle"]) {
        expect(within(row).queryByText(label), label).not.toBeNull();
      }
      expect(layers()[0]).toBe(before);
      expect(layers()[0]).toMatchObject(stored);
    }
  );

  it.each(["fill", "fillLine"] as const)("a %s layer with a picture shows them", (mode) => {
    seed([shape("photo", 0, { type: "image" })], { 0: { mode, ...stored } });
    expect(shown(open("Engrave").row)).toEqual(PICTURE_ONLY);
  });
});

describe("the chips", () => {
  const chip = (row: HTMLElement, name: string) => within(row).getByRole("button", { name });
  const look = (el: HTMLElement) => [el.style.color, el.style.background];
  const BLUE = ["var(--accent-text)", "var(--accent-bg)"];

  it.each([
    ["Air Assist", "airAssist"],
    ["Lock", "locked"],
  ] as const)("%s is never blue, and still toggles", (name, key) => {
    seed([], { 0: { [key]: true } });
    const { row } = open("Engrave");
    expect(chip(row, name).getAttribute("aria-pressed")).toBe("true");
    expect(look(chip(row, name)).join()).not.toContain("accent");

    fireEvent.click(chip(row, name));
    expect(layers()[0][key]).toBe(false);
    expect(chip(row, name).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip(row, name));
    expect(layers()[0][key]).toBe(true);
  });

  it("the ones that work are lit in the blue meant for words", () => {
    seed([], { 0: { cutInnerFirst: true, bidirectional: true, crossHatch: false } });
    const { row } = open("Engrave");
    expect(look(chip(row, "Inner First"))).toEqual(BLUE);
    expect(look(chip(row, "Bidir"))).toEqual(BLUE);
    expect(chip(row, "Cross").getAttribute("aria-pressed")).toBe("false");
    expect(look(chip(row, "Cross"))).not.toEqual(BLUE);
  });

  it("the open settings have the same dark ground on the active layer as on any other", () => {
    const ground = (name: string) => {
      const { row } = open(name);
      const body = row.lastElementChild as HTMLElement;
      cleanup();
      return body.style.background;
    };
    // Engrave is the active one.
    expect(ground("Engrave")).toBe(ground("Cut"));
    expect(ground("Engrave")).not.toContain("--bg-active");
  });
});

describe("the layer row's own buttons", () => {
  const NAMES = ["Cut settings", "Cut output", "Cut visible"];

  it("are 24 by 24, and none can be squeezed", () => {
    const { header } = open("Cut");
    for (const name of NAMES) {
      const { width, height, flexShrink } = within(header).getByRole("button", { name }).style;
      expect([name, width, height, flexShrink]).toEqual([name, "24px", "24px", "0"]);
    }
  });

  it("output and visible say which state they are in", () => {
    const { header } = open("Cut");
    const cut = () => layers().find((l) => l.name === "Cut")!;
    for (const [name, key] of [
      ["Cut output", "output"],
      ["Cut visible", "visible"],
    ] as const) {
      const button = within(header).getByRole("button", { name });
      expect(button.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(button);
      expect(cut()[key]).toBe(false);
      expect(button.getAttribute("aria-pressed")).toBe("false");
    }
  });
});

describe("the sliders", () => {
  it("are all the one blue, the outline pass included", () => {
    seed([shape("photo", 0, { type: "image" })], { 0: { mode: "fillLine" } });
    const { row } = open("Engrave");
    const sliders = Array.from(row.querySelectorAll<HTMLInputElement>('input[type="range"]'));
    // Power, Min Pwr and Speed, then Power and Speed for the outline.
    expect(sliders.map((s) => s.style.accentColor)).toEqual(Array(5).fill("var(--accent)"));
  });

  it("a Speed slider and its row can shrink, so mm/min stays on the panel", () => {
    const { row } = open("Cut");
    const slider = row
      .querySelector('input[aria-label="Cut speed"]')!
      .closest("div")!
      .querySelector<HTMLInputElement>('input[type="range"]')!;
    const content = slider.parentElement!.parentElement!;
    expect(parseFloat(slider.style.minWidth)).toBe(0);
    expect(parseFloat(content.style.minWidth)).toBe(0);
  });
});

describe("tabs beside perforation", () => {
  /** The title and the fade of each box in the two rows. */
  function boxes(patch: Partial<Layer>) {
    seed([], { 2: { mode: "line", ...patch } });
    const { row } = open("Cut");
    fireEvent.click(within(row).getByText(/Advanced/));
    return ["tab gap", "tab width", "perforation cut length", "perforation skip length"].map(
      (name) => {
        const box = row.querySelector<HTMLInputElement>(`input[aria-label="Cut ${name}"]`)!;
        return [box.title, box.style.opacity];
      }
    );
  }

  it("F3-9: with both set, the tabs are the ones ignored", () => {
    expect(boxes({ tabSpacing: 20, perforationCut: 3, perforationSkip: 1 })).toEqual([
      ["Perforation is on, so tabs are ignored.", "0.4"],
      ["Perforation is on, so tabs are ignored.", "0.4"],
      ["Cut length", ""],
      ["Skip length", ""],
    ]);
  });

  it("one perforation length alone leaves the tabs working", () => {
    expect(boxes({ tabSpacing: 20, perforationCut: 3, perforationSkip: 0 })).toEqual([
      ["", "1"],
      ["", "1"],
      ["Cut length", ""],
      ["Skip length", ""],
    ]);
  });
});
