/**
 * The SVG import window: a row for each group, a safe starting layer, and
 * nothing left out in silence.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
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
  pairs,
  svgPage,
} from "../../../lib/fileOps/__tests__/importFixtures";
import { readDxf } from "../../../lib/fileOps/dxfImport";
import { readSvg } from "../../../lib/fileOps/svgDocument";
import { _testResetJogAndBedState, machineConnection } from "../../../lib/machine/connection";
import { SvgImportDialog } from "../SvgImportDialog";

const layers = (): Layer[] => DEFAULT_LAYERS.map((l) => ({ ...l }));
const onClose = vi.fn();

beforeEach(() => {
  localStorage.removeItem("kerf-last-bed");
  localStorage.removeItem("kerf-bed-confirmations");
  _testResetJogAndBedState();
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
    workspaceVerified: false,
    machineConnected: false,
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
const place = (name: "As drawn" | "Centre of the bed") =>
  screen.getByRole("radio", { name }) as HTMLInputElement;
const why = () => document.getElementById("svg-import-lands-why")!.textContent;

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
    expect(page()).toContain("Some shapes sit off the edge of the bed. They come in at full size.");
    fireEvent.click(place("As drawn"));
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

describe("where the drawing lands", () => {
  const ISNT = "The page isn't the size of the bed.";
  const UNREAD =
    "Compared with the 500 × 300 mm bed shown, because Kerf hasn't read your machine's bed yet.";
  const setBed = (workspaceWidth: number, workspaceHeight: number) =>
    useStore.setState({ workspaceWidth, workspaceHeight });

  /** One of each kind the reader makes, on a page of any size. */
  const sheet = (width: number, height: number) =>
    svgPage(
      width,
      height,
      `<g id="cut" fill="none" stroke="#ff0000">
<path d="M0 0H${width}V${height}H0Z"/>
<path d="M10.1 20.3C30.7 5.9 50.2 60.1 70.9 20.3"/>
<path d="M100 100H140V140H100ZM110 110H130V130H110Z"/>
<rect x="200" y="200" width="33.3" height="21.7" transform="rotate(17 210 210)"/>
<circle cx="300.25" cy="77.7" r="12.35"/>
<line x1="33.3" y1="66.6" x2="99.9" y2="11.1"/>
</g>`
    );
  const CARD = svgPage(127, 178, '<path d="M0 0H127V178H0Z" stroke="#ff0000" fill="none"/>');

  /** Every number in a value, in order. */
  const numbers = (value: unknown): number[] =>
    typeof value === "number"
      ? [value]
      : value !== null && typeof value === "object"
        ? Object.values(value).flatMap(numbers)
        : [];
  const coords = (obj: DesignObject): number[] => [
    ...numbers(obj.transform),
    ...numbers(obj.points),
    ...(obj.children ?? []).flatMap(coords),
  ];
  /** Every coordinate in the project is the one the reader made, to the last digit. */
  function expectAsRead(text: string, reader = readSvg) {
    const read = reader(text).build(null).flatMap(coords);
    const landed = objects().flatMap(coords);
    expect(read.length).toBeGreaterThan(0);
    expect(landed).toHaveLength(read.length);
    expect(landed.filter((value, i) => !Object.is(value, read[i]))).toEqual([]);
  }
  const corner = () => [objects()[0].transform.x, objects()[0].transform.y];

  describe.each([
    ["upright", 400, 415],
    ["turned", 415, 400],
  ])("a bed-sized page, %s", (_way, width, height) => {
    it("stays to the last digit with the bed known now", () => {
      setBed(400, 415);
      open(sheet(width, height));
      expect(place("As drawn").checked).toBe(true);
      expect(why()).toBe("The page is the size of the bed.");
      fireEvent.click(primary());
      expect(objects()).toHaveLength(6);
      expectAsRead(sheet(width, height));
    });

    it("stays to the last digit with the machine off and its bed remembered", () => {
      localStorage.setItem("kerf-last-bed", JSON.stringify({ w: 400, h: 415 }));
      open(sheet(width, height));
      expect(place("As drawn").checked).toBe(true);
      expect(why()).toBe("The page is the size of your machine's bed.");
      fireEvent.click(primary());
      expect(objects()).toHaveLength(6);
      expectAsRead(sheet(width, height));
    });
  });

  it("centres a card, in one undo step, by either button", () => {
    setBed(400, 415);
    useStore.setState({ activeLayerIndex: 1 });
    for (const which of [primary, importAll]) {
      useStore.setState({ objects: [], undoStack: [] });
      open(CARD);
      expect(place("Centre of the bed").checked).toBe(true);
      expect(why()).toContain(ISNT);
      fireEvent.click(which());
      expect(corner()).toEqual([136.5, 118.5]);
      expect(useStore.getState().undoStack).toHaveLength(1);
      cleanup();
    }
  });

  it("does the other thing when it is chosen, both ways", () => {
    setBed(400, 415);
    open(CARD);
    fireEvent.click(place("As drawn"));
    expect(place("Centre of the bed").checked).toBe(false);
    fireEvent.click(primary());
    expectAsRead(CARD);
    cleanup();

    useStore.setState({ objects: [] });
    localStorage.setItem("kerf-last-bed", JSON.stringify({ w: 400, h: 415 }));
    setBed(500, 300);
    // Confirmed for the connected machine, so it wins over the remembered one.
    useStore.setState({ machineConnected: true, workspaceVerified: true });
    open(sheet(400, 415));
    fireEvent.click(place("Centre of the bed"));
    expect(why()).toBe("The page is the size of your machine's bed.");
    fireEvent.click(primary());
    expect(corner()).toEqual([50, -57.5]);
  });

  it("centres on the machine's remembered bed while no bed is confirmed, and says so", () => {
    const NOTE = "Centred on your machine's 400 × 415 mm bed.";
    localStorage.setItem("kerf-last-bed", JSON.stringify({ w: 400, h: 415 }));
    open(CARD);
    expect(why()).toBe(`${ISNT} ${NOTE}`);
    fireEvent.click(place("As drawn"));
    expect(why()).toBe(ISNT);
    fireEvent.click(place("Centre of the bed"));
    // The machine connects on a bed of its own, then goes away again.
    act(() => useStore.setState({ machineConnected: true, workspaceVerified: true }));
    expect(why()).toBe(ISNT);
    act(() => useStore.setState({ machineConnected: false, workspaceVerified: false }));
    expect(why()).toBe(`${ISNT} ${NOTE}`);
    fireEvent.click(primary());
    expect(corner()).toEqual([136.5, 118.5]);
  });

  it.each([
    [
      "no shape of a kind that is placed by the page",
      dxfFile([pairs([0, "LINE"], [8, "cut"], [10, 10], [20, 365], [11, 60], [21, 405])], {
        units: 4,
        page: [0, 0, 400, 415],
      }),
    ],
    [
      "a page that starts away from 0, 0",
      dxfFile(
        [
          polyline("cut", [
            [1010, 2365],
            [1060, 2365],
            [1060, 2405],
          ]),
        ],
        { units: 4, page: [1000, 2000, 1400, 2415] }
      ),
    ],
  ])("warns about a bed-sized DXF with %s, and moves nothing", (_what, dxf) => {
    setBed(400, 415);
    open(dxf);
    expect(place("As drawn").checked).toBe(true);
    expect(why()).toBe(
      "Kerf couldn't use this file's page to place the drawing. Check its place before you burn."
    );
    const box = document.getElementById("svg-import-lands-why")!;
    expect(box.getAttribute("style")).toContain("var(--warning-bg)");
    // Centring places it, so there is nothing left to check.
    fireEvent.click(place("Centre of the bed"));
    expect(why()).toBe("");
    expect(box.getAttribute("style")).not.toContain("warning");
    fireEvent.click(place("As drawn"));
    expect(why()).toContain("Check its place");
    fireEvent.click(primary());
    expect(objects()).toHaveLength(1);
    expectAsRead(dxf, readDxf);
  });

  describe("with 400 × 415 remembered and 500 × 300 shown", () => {
    beforeEach(() => localStorage.setItem("kerf-last-bed", JSON.stringify({ w: 400, h: 415 })));
    const part = (width: number, height: number, d: string) =>
      svgPage(width, height, `<path d="${d}" stroke="#ff0000" fill="none"/>`);

    it("does not warn about a sheet that fits the machine's bed", () => {
      open(part(400, 298, "M0 0H400V298H0Z"));
      expect(place("Centre of the bed").checked).toBe(true);
      expect(page()).toContain("Your machine's bed is 400 × 415 mm.");
      expect(page()).not.toContain("full size");
      cleanup();

      open(part(400, 415, "M0 0H400V415H0Z"));
      expect(place("As drawn").checked).toBe(true);
      expect(page()).not.toContain("full size");
    });

    it("warns about a shape past the machine's bed, though it is on the one shown", () => {
      open(part(600, 100, "M510 10H590V50H510Z"));
      expect(page()).toContain(
        "These shapes reach 490 mm across, past your machine's 400 mm bed. They come in at full size."
      );
    });

    it("measures the bed in use once it is confirmed for the connected machine", () => {
      open(part(600, 100, "M510 10H590V50H510Z"));
      act(() => useStore.setState({ machineConnected: true, workspaceVerified: true }));
      expect(page()).toContain("The bed is 500 × 300 mm.");
      // Centred on 500 now, so it reaches 540.
      expect(page()).toContain("These shapes reach 540 mm across, past the 500 mm bed.");
    });
  });

  // Mutant IP28, a DXF that never gives its page, is what breaks this one.
  it("does not warn about a bed-sized DXF whose shapes sit on its page", () => {
    setBed(400, 415);
    open(
      dxfFile(
        [
          polyline("cut", [
            [10, 365],
            [60, 365],
            [60, 405],
          ]),
        ],
        { units: 4, page: [0, 0, 400, 415] }
      )
    );
    expect(why()).toBe("The page is the size of the bed.");
    const line = document.getElementById("svg-import-lands-why")!;
    expect(line.getAttribute("style")).not.toContain("warning");
  });

  it("says what it compared with when no machine was ever connected", () => {
    open(sheet(400, 415));
    expect(place("Centre of the bed").checked).toBe(true);
    expect(why()).toBe(`${ISNT} ${UNREAD}`);
    fireEvent.click(place("As drawn"));
    fireEvent.click(primary());
    expectAsRead(sheet(400, 415));
  });

  it("follows the bed while nothing is pressed, and centres on the bed at the press", () => {
    open(sheet(400, 415));
    expect(place("Centre of the bed").checked).toBe(true);
    act(() => setBed(400, 415));
    expect(place("As drawn").checked).toBe(true);
    expect(why()).toBe("The page is the size of the bed.");
    fireEvent.click(primary());
    expectAsRead(sheet(400, 415));
    cleanup();

    useStore.setState({ objects: [] });
    setBed(500, 300);
    open(CARD);
    act(() => setBed(400, 415));
    fireEvent.click(primary());
    expect(corner()).toEqual([136.5, 118.5]);
  });

  it("keeps a pressed choice when the bed changes, for that file only", () => {
    const view = open(sheet(400, 415));
    // It is already on, and pressing it still counts as choosing it.
    fireEvent.click(place("Centre of the bed"));
    act(() => setBed(400, 415));
    expect(place("Centre of the bed").checked).toBe(true);
    expect(why()).toBe("The page is the size of the bed.");

    view.rerender(<SvgImportDialog open svgContent={sheet(400, 415) + "\n"} onClose={onClose} />);
    expect(place("As drawn").checked).toBe(true);
  });

  it("drops the words about an unread bed as soon as one is known", () => {
    open(CARD);
    expect(why()).toBe(`${ISNT} ${UNREAD}`);
    // The same size as the bed shown, so no number on screen changes.
    act(() => void machineConnection.confirmBedSize(500, 300));
    expect(why()).toBe(`${ISNT} Centred on your machine's 500 × 300 mm bed.`);
  });

  it("warns about the bed's edge for the place that is chosen", () => {
    const svg = svgPage(100, 100, '<path d="M-10 10H90V90H-10Z" stroke="red" fill="none"/>');
    open(svg);
    expect(page()).not.toContain("off the edge");
    fireEvent.click(place("As drawn"));
    expect(page()).toContain("Some shapes sit off the edge of the bed.");
  });

  it("keeps one height, with the buttons last, whatever is chosen or said", () => {
    open(svgPage(600, 200, '<path d="M10 10H520V100H10Z" stroke="red"/>'));
    const dialog = screen.getByRole("dialog");
    const footer = dialog.children[2];
    for (const name of ["Centre of the bed", "As drawn"] as const) {
      fireEvent.click(place(name));
      expect(dialog.style.height).toBe("640px");
      expect(footer.lastElementChild!.contains(primary())).toBe(true);
      expect(footer.lastElementChild!.querySelector("input")).toBeNull();
    }
  });

  it("keeps two rows' height in a small window, and scrolls the notes instead", () => {
    open(SHEET_SVG);
    const [, body, footer] = Array.from(screen.getByRole("dialog").children) as HTMLElement[];
    // It grows from nothing, so the notes give way only once it is this small.
    expect(body.getAttribute("style")).toMatch(/flex: 1 1 0/);
    expect(body.style.minHeight).toBe("96px");
    const notes = document.getElementById("svg-import-notes")!;
    expect(notes.style.overflowY).toBe("auto");
    expect(notes.contains(document.getElementById("svg-import-totals"))).toBe(true);
    // The place and the buttons never scroll away.
    expect(notes.querySelector("input, button")).toBeNull();
    expect(footer.contains(place("As drawn"))).toBe(true);
    expect((footer.lastElementChild as HTMLElement).style.flexShrink).toBe("0");
  });

  it.each([
    ["damaged", CARD_SVG.slice(0, 260)],
    ["empty", svgPage(100, 100, "<desc>nothing here</desc>")],
  ])("offers no place for a file that is %s", (_what, svg) => {
    open(svg);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toEqual([]);
  });

  it("says when it finds no page size in a DXF, and centres it", () => {
    setBed(400, 415);
    open(CARD_DXF);
    expect(why()).toBe("Kerf found no page size in this file.");
    fireEvent.click(primary());
    const left = Math.min(...objects().map((o) => o.transform.x));
    const top = Math.min(...objects().map((o) => o.transform.y));
    expect(left).toBeCloseTo(140, 9);
    expect(top).toBeCloseTo(167.5, 9);
  });
});
