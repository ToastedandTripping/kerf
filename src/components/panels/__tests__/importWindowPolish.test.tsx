/**
 * The import window, second look: the view is fitted after an import, the
 * picture shows what comes in, in the rows' colours, a waiting row is marked,
 * and a file with nothing to show gets no empty sheet.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type Layer } from "../../../app/types";
import {
  CARD_SVG,
  LOGO_SVG,
  SHEET_DXF,
  SHEET_SVG,
  svgPage,
} from "../../../lib/fileOps/__tests__/importFixtures";
import { noGuessWhy } from "../../../lib/fileOps/importLayers";
import { PREVIEW_INK, PREVIEW_STYLE } from "../../../lib/fileOps/importPreview";
import { readSvg } from "../../../lib/fileOps/svgDocument";
import { SvgImportDialog } from "../SvgImportDialog";

const layers = (): Layer[] => DEFAULT_LAYERS.map((l) => ({ ...l }));
const without = (name: string, change: Partial<Layer>): Layer[] =>
  layers().map((l) => (l.name === name ? { ...l, ...change } : l));
const onClose = vi.fn();
const FAR = { x: 1, y: 2, zoom: 5 };

beforeEach(() => {
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    layers: layers(),
    activeLayerIndex: 0,
    workspaceWidth: 500,
    workspaceHeight: 300,
    camera: { ...FAR },
    jobRunning: false,
    motionPending: false,
    machineState: "idle",
  });
});

afterEach(() => {
  cleanup();
  onClose.mockReset();
});

const open = (text: string) => render(<SvgImportDialog open svgContent={text} onClose={onClose} />);
const button = (name: RegExp | string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const primary = () => button("Import with Layers");
const importAll = () => button(/^Import all to /);
const pick = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } });
const page = () => document.body.textContent ?? "";
const camera = () => useStore.getState().camera;
const styleOf = (el: Element) => el.getAttribute("style") ?? "";

describe("the view after an import", () => {
  it.each([
    ["Import with Layers", primary],
    ["Import all", importAll],
  ])("is fitted to everything by %s", (_name, press) => {
    useStore.setState({ activeLayerIndex: 1 });
    open(SHEET_SVG);
    expect(camera()).toEqual(FAR);
    fireEvent.click(press());
    expect(useStore.getState().objects).toHaveLength(7);
    const after = camera();
    expect(after).not.toEqual(FAR);

    // The same view the Fit button gives.
    useStore.setState({ camera: { ...FAR } });
    useStore.getState().zoomToFitAll();
    expect(camera()).toEqual(after);
  });

  it("moves only the camera: the import is still one undo step", () => {
    open(SHEET_SVG);
    fireEvent.click(primary());
    expect(useStore.getState().undoStack).toHaveLength(1);
    expect(useStore.getState().selectedIds).toHaveLength(7);
  });

  it("stays where it was while nothing has been imported", () => {
    open(SHEET_SVG);
    pick("Layer for cut, red outline, 3 shapes", "skip");
    expect(camera()).toEqual(FAR);
  });
});

describe("the picture shows what comes in", () => {
  it("draws shapes under a clip or mask whole, and leaves out what Kerf leaves out", () => {
    expect(PREVIEW_STYLE).toContain("*{clip-path:none!important;mask:none!important}");
    expect(PREVIEW_STYLE).toContain("use,image,switch,foreignObject{display:none!important}");
    // The earlier rules still stand.
    expect(PREVIEW_STYLE).toContain(
      "*{vector-effect:non-scaling-stroke;stroke-width:1px!important}"
    );
    const { preview } = readSvg(
      svgPage(100, 100, '<g clip-path="url(#c)"><path d="M1 1H9V9Z" stroke="red"/></g>')
    );
    expect(preview).toContain(`${PREVIEW_STYLE}</style></svg>`);
  });

  it("draws each DXF shape in its row's colour, and in ink where that would not show", () => {
    open(SHEET_DXF);
    const picture = screen.getByRole("img", { name: "DXF preview" }) as HTMLImageElement;
    const text = decodeURIComponent(picture.src);
    const shapes = text.match(/<(path|ellipse) [^>]*>/g) ?? [];
    expect(shapes).toHaveLength(7);
    const coloured = (hex: string) => shapes.filter((s) => s.includes(`stroke="${hex}"`));
    expect(coloured("#ff0000")).toHaveLength(3);
    expect(coloured("#0000ff")).toHaveLength(3);
    // The engrave row is AutoCAD's black or white, which is white on paper.
    expect(shapes.filter((s) => !s.includes("stroke="))).toHaveLength(1);
    expect(text).not.toContain("#ffffff");
    expect(text).toContain(`<g fill="none" stroke="${PREVIEW_INK}">`);
  });
});

describe("a row that waits", () => {
  const WAITING = "Layer for 3-cut-holes-early, red outline, 3 shapes";
  const list = (name: string) => screen.getByRole("combobox", { name }) as HTMLSelectElement;

  it("has an amber edge and its own words until it is answered", () => {
    useStore.setState({ layers: without("Score", { output: false }) });
    open(CARD_SVG);
    expect(styleOf(list(WAITING))).toContain("var(--warning)");
    expect(list(WAITING).selectedOptions[0].text).toBe("Choose a layer");
    pick(WAITING, "2");
    expect(styleOf(list(WAITING))).not.toContain("var(--warning)");
  });

  it("leaves an answered row's edge alone", () => {
    open(SHEET_SVG);
    for (const select of screen.getAllByRole("combobox")) {
      expect(styleOf(select)).not.toContain("var(--warning)");
    }
  });

  it("says why Kerf could not choose", () => {
    useStore.setState({ layers: without("Score", { output: false }) });
    open(CARD_SVG);
    expect(page()).toContain(
      "Choose a layer for 3-cut-holes-early, red outline and 1 more. Score is switched off, so Kerf can't choose for you."
    );
  });

  describe("with neither Score nor Engrave usable", () => {
    const note = () => document.getElementById("svg-import-waiting")!.textContent;
    const MIXED = svgPage(
      100,
      100,
      '<path d="M1 1H9V9Z" fill="none" stroke="#ff0000"/><path d="M20 20H40V40H20Z" fill="#000000"/>'
    );
    const SCORE = "Score is switched off";
    const ENGRAVE = "Engrave isn't set to Fill";

    it.each([
      ["outlines", CARD_SVG, `${SCORE}, so`],
      ["filled shapes", LOGO_SVG, `${ENGRAVE}, so`],
      ["both", MIXED, `${SCORE} and ${ENGRAVE}, so`],
    ])("blames only what waiting %s need", (_what, file, why) => {
      useStore.setState({
        layers: without("Score", { output: false }).map((l) =>
          l.name === "Engrave" ? { ...l, mode: "line" as const } : l
        ),
      });
      open(file);
      expect(note()).toContain(`. ${why} Kerf can't choose for you.`);
    });

    it("stops blaming Score once every outline has its layer", () => {
      useStore.setState({
        layers: without("Score", { output: false }).map((l) =>
          l.name === "Engrave" ? { ...l, mode: "line" as const } : l
        ),
      });
      open(MIXED);
      const lists = screen.getAllByRole("combobox") as HTMLSelectElement[];
      const outline = lists.find((l) => l.getAttribute("aria-label")!.includes("red outline"))!;
      fireEvent.change(outline, { target: { value: "2" } });
      expect(note()).not.toContain(SCORE);
      expect(note()).toContain(ENGRAVE);
    });
  });

  it("names the cause, whichever it is", () => {
    expect(noGuessWhy(layers())).toBeNull();
    expect(noGuessWhy(without("Score", { visible: false }))).toBe("Score is switched off");
    expect(noGuessWhy(without("Score", { mode: "fill" }))).toBe("Score isn't set to Line");
    expect(noGuessWhy(without("Score", { power: 100, speed: 100 }))).toBe(
      "Score is set too strong for a guess"
    );
    expect(noGuessWhy(layers().filter((l) => l.name !== "Score"))).toBe(
      "There is no layer called Score"
    );
    expect(noGuessWhy(without("Engrave", { mode: "fillLine" }))).toBe("Engrave isn't set to Fill");
    expect(
      noGuessWhy(without("Score", { output: false }).filter((l) => l.name !== "Engrave"))
    ).toBe("Score is switched off and there is no layer called Engrave");
  });
});

describe("a file with nothing to show", () => {
  const well = () => document.querySelector(".k-import-preview");

  it("gets no empty sheet when it is damaged", () => {
    open(CARD_SVG.slice(0, 260));
    expect(screen.getByRole("alert").textContent).toContain("This file is damaged");
    expect(well()).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("still opens, and can be closed, when the file is empty", () => {
    open("");
    expect(screen.getByRole("alert").textContent).toContain("This file is damaged");
    expect(well()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("gets none when there is nothing Kerf can read", () => {
    open(svgPage(100, 100, "<desc>nothing here</desc>"));
    expect(screen.getByRole("alert").textContent).toBe(
      "There is nothing in this file Kerf can read."
    );
    expect(well()).toBeNull();
  });

  it("still shows the picture for a file with rows", () => {
    open(LOGO_SVG);
    expect(well()).not.toBeNull();
    expect(screen.getByRole("img", { name: "SVG preview" })).toBeTruthy();
  });
});

describe("Import all when it is off", () => {
  const BLUE = /74,\s*144,\s*226/;

  it("carries no blue tint or edge", () => {
    open(CARD_SVG);
    expect(importAll().disabled).toBe(true);
    expect(styleOf(importAll())).not.toMatch(BLUE);
    expect(styleOf(importAll())).toContain("var(--border)");
    expect(page()).toContain("Import all is off: Engrave fills shapes");
  });

  it("keeps its tint when it is on", () => {
    open(LOGO_SVG);
    expect(importAll().disabled).toBe(false);
    expect(styleOf(importAll())).toMatch(BLUE);
    expect(styleOf(importAll())).not.toContain("var(--border)");
  });
});
