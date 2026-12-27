/**
 * The SVG import window: a row for each group, a safe starting layer, and
 * nothing left out in silence.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject, type Layer } from "../../../app/types";
import {
  CARD_DXF,
  CARD_SVG,
  SHEET_DXF,
  SHEET_SVG,
  dxfFile,
  polyline,
  LOGO_SVG,
  svgPage,
} from "../../../lib/fileOps/__tests__/importFixtures";
import { SvgImportDialog } from "../SvgImportDialog";

const layers = (): Layer[] => DEFAULT_LAYERS.map((l) => ({ ...l }));
const onClose = vi.fn();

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
  });
});

afterEach(() => {
  cleanup();
  onClose.mockReset();
});

const open = (svg: string) => render(<SvgImportDialog open svgContent={svg} onClose={onClose} />);

const button = (name: RegExp | string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const primary = () => button("Import with Layers");
const importAll = () => button(/^Import all to /);
const pick = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } });

const objects = (): DesignObject[] => useStore.getState().objects;
const onLayers = () =>
  objects().map((o) => useStore.getState().layers.find((l) => l.index === o.layerIndex)!.name);
const page = () => document.body.textContent ?? "";

describe("the rows", () => {
  it("imports the defaults in one undo step", () => {
    open(SHEET_SVG);
    fireEvent.click(primary());
    expect(onLayers()).toEqual(["Engrave", "Score", "Score", "Score", "Cut", "Cut", "Cut"]);
    expect(useStore.getState().undoStack).toHaveLength(1);
    expect(useStore.getState().selectedIds).toHaveLength(7);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows each row with its reason and the numbers of every choice", () => {
    open(SHEET_SVG);
    expect(page()).toContain("cut · red outline · 3 shapes");
    expect(page()).toContain("Named cut.");
    expect(page()).toContain("Named engrave, and filled.");
    const select = screen.getByRole("combobox", {
      name: "Layer for cut, red outline, 3 shapes",
    }) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.text)).toEqual([
      "Don't import",
      "Engrave (fill, 50%, 6000 mm/min)",
      "Score (line, 30%, 3000 mm/min)",
      "Cut (line, 100%, 1200 mm/min)",
      "Custom 4 (line, 100%, 1200 mm/min)",
      "Custom 5 (line, 100%, 1200 mm/min)",
      "Custom 6 (line, 100%, 1200 mm/min)",
    ]);
    expect(select.selectedOptions[0].text).toBe("Cut (line, 100%, 1200 mm/min)");
  });

  it("shows both sets of numbers on a Fill+Line layer, and more than one pass", () => {
    useStore.setState({
      layers: layers().map((l, i) =>
        i === 0 ? { ...l, mode: "fillLine" as const } : i === 2 ? { ...l, passes: 2 } : l
      ),
    });
    open(CARD_SVG);
    expect(page()).toContain("Engrave (fill+line, 50%, 6000 mm/min, then line 100%, 1200 mm/min)");
    expect(page()).toContain("Cut (line, 100%, 1200 mm/min, 2 passes)");
  });

  it("gives every dropdown a spoken name", () => {
    open(SHEET_SVG);
    const names = screen.getAllByRole("combobox").map((s) => s.getAttribute("aria-label"));
    expect(names).toEqual([
      "Layer for engrave, black filled outline, 1 shape",
      "Layer for score, blue open line, 3 shapes",
      "Layer for cut, red outline, 3 shapes",
    ]);
  });

  it("leaves out a row set to Don't import, by default or by hand", () => {
    open(LOGO_SVG);
    fireEvent.click(primary());
    expect(onLayers()).toEqual(["Engrave", "Engrave"]);
    cleanup();

    useStore.setState({ objects: [] });
    open(SHEET_SVG);
    pick("Layer for score, blue open line, 3 shapes", "skip");
    fireEvent.click(primary());
    expect(onLayers()).toEqual(["Engrave", "Cut", "Cut", "Cut"]);
    const lines = useStore.getState().consoleLines;
    expect(lines[lines.length - 1].text).toContain("3 shapes set to Don't import.");
  });

  it("never gives a chosen row the active layer", () => {
    useStore.setState({ activeLayerIndex: 5 });
    open(SHEET_SVG);
    pick("Layer for score, blue open line, 3 shapes", "3");
    fireEvent.click(primary());
    expect(onLayers()).toEqual([
      "Engrave",
      "Custom 4",
      "Custom 4",
      "Custom 4",
      "Cut",
      "Cut",
      "Cut",
    ]);
  });

  it("keeps a pick to the file it was made for", () => {
    const view = open(SHEET_SVG);
    pick("Layer for cut, red outline, 3 shapes", "skip");
    view.rerender(<SvgImportDialog open svgContent={SHEET_SVG + "\n"} onClose={onClose} />);
    fireEvent.click(primary());
    expect(onLayers()).toContain("Cut");
  });
});

describe("waiting for a layer", () => {
  it("is off, says which row waits, and never falls back to the active layer", () => {
    useStore.setState({
      activeLayerIndex: 2,
      layers: layers().map((l) => (l.name === "Score" ? { ...l, output: false } : l)),
    });
    open(CARD_SVG);
    expect(primary().disabled).toBe(true);
    expect(page()).toContain("Choose a layer for 3-cut-holes-early, red outline and 1 more.");
    fireEvent.click(primary());
    expect(objects()).toEqual([]);

    pick("Layer for 3-cut-holes-early, red outline, 3 shapes", "2");
    expect(primary().disabled).toBe(true);
    pick("Layer for 9-cut-rim-late, blue outline, 1 shape", "2");
    expect(primary().disabled).toBe(false);
  });

  it("is off when every row is set aside", () => {
    open(LOGO_SVG);
    pick("Layer for black fill, 2 shapes", "skip");
    expect(primary().disabled).toBe(true);
    expect(importAll().disabled).toBe(true);
    expect(page()).toContain("Every row is set to Don't import.");
  });
});

describe("the import all button", () => {
  it("names the active layer with its numbers, and skips the rows set aside", () => {
    useStore.setState({ activeLayerIndex: 1 });
    open(LOGO_SVG);
    expect(importAll().textContent).toBe("Import all to Score (line, 30%, 3000 mm/min)");
    fireEvent.click(importAll());
    expect(onLayers()).toEqual(["Score", "Score"]);
    expect(useStore.getState().undoStack).toHaveLength(1);
  });

  it("puts only hex colours on the canvas, through both buttons", () => {
    const colours = ["red", "white", "orange", "rgb(1,2,3)", "url(#a)", "currentColor", "nonsense"];
    const svg = svgPage(
      100,
      100,
      colours
        .map((c, i) => `<g id="art${i}" fill="${c}" stroke="${c}"><path d="M1 1H9V9H1Z"/></g>`)
        .join("")
    );
    useStore.setState({ activeLayerIndex: 1 });
    for (const which of [primary, importAll]) {
      useStore.setState({ objects: [] });
      open(svg);
      fireEvent.click(which());
      expect(objects()).toHaveLength(colours.length);
      for (const obj of objects()) {
        expect(obj.stroke).toMatch(/^#[0-9a-f]{6}$/);
        expect(obj.fill).toMatch(/^#[0-9a-f]{6}$/);
      }
      cleanup();
    }
  });
});

describe("the order warning", () => {
  const WARNING = "Cut runs before Score in this project, so parts could come loose first.";

  it("stays quiet on the default order", () => {
    open(SHEET_SVG);
    expect(page()).not.toContain("runs before");
  });

  it("goes by list position, not by the layer's number", () => {
    const [engrave, score, cut, ...rest] = layers();
    useStore.setState({ layers: [engrave, cut, score, ...rest] });
    open(SHEET_SVG);
    expect(page()).toContain(`${WARNING} Drag Cut below Score in the Layers panel.`);
    pick("Layer for score, blue open line, 3 shapes", "skip");
    expect(page()).not.toContain("runs before");
  });

  it("names the last layer Cut would run before", () => {
    const [engrave, score, cut, ...rest] = layers();
    useStore.setState({ layers: [cut, engrave, score, ...rest] });
    open(SHEET_SVG);
    expect(page()).toContain(WARNING);
    cleanup();
    useStore.setState({ layers: [cut, score, engrave, ...rest] });
    open(SHEET_SVG);
    expect(page()).toContain("Drag Cut below Engrave in the Layers panel.");
  });
});

describe("nothing left out in silence", () => {
  it("counts a clone and a picture, not editor settings", () => {
    open(
      svgPage(
        100,
        100,
        `<metadata/><use href="#a"/><image width="3" height="3"/><path d="M1 1H9V9H1Z" stroke="red"/>`
      )
    );
    expect(page()).toContain("Left out: 1 clone, 1 picture.");
  });

  it("calls a broken file damaged and turns the import buttons off", () => {
    open(CARD_SVG.slice(0, 260));
    expect(screen.getByRole("alert").textContent).toBe(
      "This file is damaged, so Kerf can't tell whether it is complete. Export it again."
    );
    expect(primary().disabled).toBe(true);
    expect(importAll().disabled).toBe(true);
  });

  it("says when there is nothing to read", () => {
    open(svgPage(100, 100, "<desc>nothing here</desc>"));
    expect(screen.getByRole("alert").textContent).toBe(
      "There is nothing in this file Kerf can read."
    );
    expect(primary().disabled).toBe(true);
    expect(importAll().disabled).toBe(true);
  });

  it("states the page and the bed, and warns when shapes reach past it", () => {
    open(SHEET_SVG);
    expect(page()).toContain("Page 300 × 200 mm. The bed is 500 × 300 mm.");
    expect(page()).not.toContain("full size");
    cleanup();
    open(svgPage(600, 200, '<path d="M10 10H520V100H10Z" stroke="red"/>'));
    expect(page()).toContain(
      "These shapes reach 520 mm across, past the 500 mm bed. They come in at full size."
    );
  });
});

describe("import all while the active layer fills", () => {
  const REASON = "Import all is off: Engrave fills shapes, and some of these are outlines.";
  const fillMode = (mode: Layer["mode"]) =>
    useStore.setState({ layers: layers().map((l, i) => (i === 0 ? { ...l, mode } : l)) });

  it.each(["fill", "offsetFill", "fillLine"] as const)(
    "is shown but off, with its reason, when outlines are kept: %s",
    (mode) => {
      fillMode(mode);
      open(CARD_SVG);
      expect(importAll().disabled).toBe(true);
      expect(page()).toContain(REASON);
      fireEvent.click(importAll());
      expect(objects()).toEqual([]);
    }
  );

  it("still lets a row's own list choose a fill", () => {
    open(CARD_SVG);
    pick("Layer for 3-cut-holes-early, red outline, 3 shapes", "0");
    fireEvent.click(primary());
    expect(onLayers()).toEqual(["Engrave", "Engrave", "Engrave", "Score"]);
  });

  it("is on when every kept row is filled and closed", () => {
    open(LOGO_SVG);
    expect(importAll().disabled).toBe(false);
    expect(page()).not.toContain("Import all is off");
  });

  it("counts an open filled line as an outline", () => {
    open(svgPage(100, 100, '<path d="M1 1L9 1L9 9" fill="#000"/>'));
    expect(importAll().disabled).toBe(true);
  });

  it("comes back on when the outline rows are set aside", () => {
    open(SHEET_SVG);
    pick("Layer for score, blue open line, 3 shapes", "skip");
    pick("Layer for cut, red outline, 3 shapes", "skip");
    expect(importAll().disabled).toBe(false);
  });
});

describe("hidden and clipped art", () => {
  it("says what was hidden and that a clip is ignored", () => {
    open(
      svgPage(
        100,
        100,
        `<g id="cut" stroke="red" fill="none" display="none"><path d="M1 1H9V9Z"/></g>
<g clip-path="url(#c)"><path d="M1 1H9V9Z" stroke="red"/></g>`
      )
    );
    expect(page()).toContain("Left out: 1 hidden shape.");
    expect(page()).toContain(
      "1 shape sits under a clip or mask in the file. Kerf ignores the clip, so it comes in whole."
    );
  });
});

describe("a DXF in the same window", () => {
  it("shows rows, the page and a picture, and adds nothing until accepted", () => {
    open(SHEET_DXF);
    expect(page()).toContain("Import DXF");
    expect(page()).toContain("engrave · black or white outline · 1 shape");
    expect(page()).toContain("score · blue open line · 3 shapes");
    expect(page()).toContain("cut · red outline · 3 shapes");
    expect(page()).toContain("Named cut.");
    expect(page()).toContain("DXF outlines fill separately, so holes would burn solid.");
    expect(page()).not.toContain("state its units");
    expect(page()).toContain("Page 300 × 200 mm.");
    const preview = screen.getByRole("img", { name: "DXF preview" }) as HTMLImageElement;
    expect(decodeURIComponent(preview.src)).toContain('stroke="#1a1a1a"');
    expect(objects()).toEqual([]);

    fireEvent.click(primary());
    expect(onLayers()).toEqual(["Score", "Score", "Score", "Score", "Cut", "Cut", "Cut"]);
    expect(useStore.getState().undoStack).toHaveLength(1);
    expect(useStore.getState().statusMessage).toBe("Imported DXF -- 7 objects");
  });

  it("says when the file states no units", () => {
    open(
      dxfFile([
        polyline("a", [
          [0, 0],
          [5, 0],
        ]),
      ])
    );
    expect(page()).toContain(
      "This file doesn't state its units. Kerf reads it as millimetres, which makes the drawing 5 × 0 mm."
    );
  });

  it("starts both card rows on Score", () => {
    open(CARD_DXF);
    fireEvent.click(primary());
    expect(onLayers()).toEqual(["Score", "Score", "Score", "Score"]);
  });

  it("shows a switched-off layer set aside", () => {
    open(
      dxfFile(
        [
          polyline("cut", [
            [0, 0],
            [5, 0],
            [5, 5],
          ]),
        ],
        { layers: [["cut", -1]] }
      )
    );
    expect(page()).toContain("cut · red outline, off in the file · 1 shape");
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("skip");
    expect(primary().disabled).toBe(true);
  });

  it("calls a cut-off DXF damaged", () => {
    open(SHEET_DXF.slice(0, SHEET_DXF.length / 2));
    expect(screen.getByRole("alert").textContent).toContain("This file is damaged");
    expect(primary().disabled).toBe(true);
  });
});
