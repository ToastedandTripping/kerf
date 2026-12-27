/**
 * What the import window shows and says: a picture in which every line can be
 * seen, the file's name, the drawing's size, one line of totals, and rows and
 * buttons that stay in view in a small window.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

vi.mock("../../../app/App", () => ({
  openSvgImport: vi.fn(),
  openImageImport: vi.fn(),
  openPdfImport: vi.fn(),
}));

import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type Layer } from "../../../app/types";
import { droppedName, droppedOthers, handleFileDrop } from "../../../lib/fileDrop";
import { readDxf } from "../../../lib/fileOps/dxfImport";
import {
  CARD_DXF,
  CARD_SVG,
  LOGO_SVG,
  SHEET_DXF,
  SHEET_SVG,
  dxfFile,
  polyline,
  svgPage,
} from "../../../lib/fileOps/__tests__/importFixtures";
import {
  otherFilesText,
  sizeText,
  startRow,
  totalsText,
  type RowFacts,
} from "../../../lib/fileOps/importLayers";
import {
  FAINT_ATTR,
  PREVIEW_INK,
  PREVIEW_PAPER,
  PREVIEW_STYLE,
  contrastOnPaper,
  showsOnPaper,
} from "../../../lib/fileOps/importPreview";
import { readSvg } from "../../../lib/fileOps/svgDocument";
import { SvgImportDialog } from "../SvgImportDialog";

const css = readFileSync(path.resolve(__dirname, "../../../index.css"), "utf8");
/** The declarations of one class in index.css. */
const rule = (selector: string): string => {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`${selector} is not in src/index.css`);
  return css.slice(at, css.indexOf("}", at));
};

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
    jobRunning: false,
    motionPending: false,
    machineState: "idle",
  });
});

afterEach(() => {
  cleanup();
  onClose.mockReset();
  vi.restoreAllMocks();
});

const open = (text: string) => render(<SvgImportDialog open svgContent={text} onClose={onClose} />);
const button = (name: RegExp | string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const primary = () => button("Import with Layers");
const pick = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } });
const page = () => document.body.textContent ?? "";
const BUTTON = "Import with Layers: ";
/** The totals line, without the name of the button it describes. */
const totals = () => {
  const text = document.getElementById("svg-import-totals")?.textContent;
  return text?.startsWith(BUTTON) ? text.slice(BUTTON.length) : (text ?? null);
};
const picture = (format: "SVG" | "DXF") =>
  screen.getByRole("img", { name: `${format} preview` }) as HTMLImageElement;
const pictureText = (format: "SVG" | "DXF") => decodeURIComponent(picture(format).src);

const SCORE_ROW = "Layer for score, blue open line, 3 shapes";
const CUT_ROW = "Layer for cut, red outline, 3 shapes";

describe("the picture", () => {
  it("sits on the paper token, with nothing painted over it inline", () => {
    open(SHEET_SVG);
    const well = picture("SVG").parentElement!;
    expect(well.className).toBe("k-import-preview");
    expect(well.style.background).toBe("");
    expect(rule(".k-import-preview")).toContain("background: var(--bg-preview);");
    expect(rule(".k-import-preview")).toContain("border: 1px solid var(--preview-border);");
    expect(css).toContain(`--bg-preview: ${PREVIEW_PAPER};`);
  });

  it("draws every SVG line one pixel wide, whatever the file's width", () => {
    expect(PREVIEW_STYLE).toContain(
      "*{vector-effect:non-scaling-stroke;stroke-width:1px!important}"
    );
    open(SHEET_SVG);
    const text = pictureText("SVG");
    expect(text).toContain('stroke-width="0.1"');
    expect(text).toContain(`${PREVIEW_STYLE}</style></svg>`);
  });

  it("draws a DXF in ink, one pixel wide", () => {
    open(SHEET_DXF);
    const text = pictureText("DXF");
    expect(text).toContain(`stroke="${PREVIEW_INK}"`);
    expect(text.match(/vector-effect="non-scaling-stroke"/g)).toHaveLength(7);
    expect(contrastOnPaper(PREVIEW_INK)).toBeGreaterThanOrEqual(4.5);
  });

  it("knows which colours show on the paper", () => {
    expect(contrastOnPaper("#000000")).toBeGreaterThan(18);
    expect(contrastOnPaper("#ff0000")).toBeGreaterThan(3.5);
    expect(contrastOnPaper("#ff0000")).toBeLessThan(3.6);
    for (const dark of ["#000000", "#ff0000", "#0000ff", "#808080"]) {
      expect(showsOnPaper(dark)).toBe(true);
    }
    for (const pale of ["#ffffff", "#ffff00", "#ffa500", "#00ffff", "#c0c0c0"]) {
      expect(showsOnPaper(pale)).toBe(false);
    }
  });

  it("gives an ink line to a shape too pale to see, and to no other", () => {
    const shape = (id: string, paint: string) => `<path id="${id}" d="M10 10H30V30H10Z" ${paint}/>`;
    const { preview } = readSvg(
      svgPage(
        100,
        100,
        [
          shape("pale-line", 'fill="none" stroke="#ffffff"'),
          shape("pale-fill", 'fill="#ffff00"'),
          shape("unseen", 'fill="none" stroke="none"'),
          shape("pale-both", 'fill="#ffffff" stroke="#ffff00"'),
          shape("red-line", 'fill="none" stroke="#ff0000"'),
          shape("pale-fill-dark-line", 'fill="#ffffff" stroke="#000000"'),
          shape("solid", 'fill="#000000"'),
          shape("unstated", ""),
        ].join("")
      )
    );
    const faint = Array.from(preview!.matchAll(/<path id="([\w-]+)"[^>]*>/g))
      .filter(([tag]) => tag.includes(FAINT_ATTR))
      .map(([, id]) => id);
    expect(faint).toEqual(["pale-line", "pale-fill", "unseen", "pale-both", "unstated"]);
    expect(PREVIEW_STYLE).toContain(
      `[${FAINT_ATTR}]{stroke:${PREVIEW_INK}!important;stroke-opacity:1!important}`
    );
  });

  it("still imports a shape it marked", () => {
    const read = readSvg(svgPage(100, 100, '<path d="M10 10H30V30H10Z" stroke="#ffffff"/>'));
    expect(read.preview).toContain(`stroke="#ffffff" ${FAINT_ATTR}`);
    expect(read.build(null)).toHaveLength(1);
  });

  it("draws 2,000 shapes once, however many choices change", { timeout: 30000 }, () => {
    const shapes = Array.from({ length: 2000 }, (_, i) => {
      const x = (i % 100) * 5;
      const y = Math.floor(i / 100) * 10;
      return `<path d="M${x} ${y}H${x + 3}V${y + 3}H${x}Z"/>`;
    }).join("");
    const many = svgPage(
      500,
      300,
      `<g id="cut" fill="none" stroke="#ff0000">${shapes}</g>
<g id="score" fill="none" stroke="#0000ff"><path d="M1 250L9 259"/></g>`
    );
    const serialise = vi.spyOn(XMLSerializer.prototype, "serializeToString");
    const encode = vi.spyOn(globalThis, "encodeURIComponent");
    // The two passes over the whole drawing: writing it out, and encoding it.
    const whole = () => encode.mock.calls.filter(([text]) => String(text).length > 10000).length;
    open(many);
    const written = serialise.mock.calls.length;
    const encoded = whole();
    expect(written).toBeGreaterThan(0);
    expect(encoded).toBeGreaterThan(0);
    const before = picture("SVG").src;

    pick("Layer for cut, red outline, 2000 shapes", "skip");
    pick("Layer for cut, red outline, 2000 shapes", "2");
    pick("Layer for score, blue open line, 1 shape", "skip");
    expect(totals()).toBe("2000 lines on Cut, 1 not imported.");
    expect(serialise.mock.calls.length).toBe(written);
    expect(whole()).toBe(encoded);
    expect(picture("SVG").src).toBe(before);
  });
});

describe("the file's name", () => {
  const dropAll = (...names: string[]) =>
    handleFileDrop(names.map((name) => new File([SHEET_SVG], name)) as unknown as FileList);

  it("names the format when the drawing was not dropped", () => {
    open(CARD_SVG);
    expect(screen.getByRole("dialog", { name: "Import SVG" })).toBeTruthy();
    expect(droppedOthers(CARD_SVG)).toEqual([]);
    expect(page()).not.toContain("other file");
  });

  it("puts a dropped file's name in the title, and lists the files left out", async () => {
    dropAll("a.svg", "notes.txt", "b.svg");
    await vi.waitFor(() => expect(droppedName(SHEET_SVG)).toBe("a.svg"), { timeout: 4000 });
    expect(droppedOthers(SHEET_SVG)).toEqual(["notes.txt", "b.svg"]);
    open(SHEET_SVG);
    expect(screen.getByRole("dialog", { name: "Import a.svg" })).toBeTruthy();
    expect(page()).toContain(
      "2 other files were left out: notes.txt, b.svg. Kerf takes one at a time, so drop them next."
    );
  });

  it("lists nothing when the file came alone", async () => {
    dropAll("only.svg");
    await vi.waitFor(() => expect(droppedName(SHEET_SVG)).toBe("only.svg"), { timeout: 4000 });
    open(SHEET_SVG);
    expect(screen.getByRole("dialog", { name: "Import only.svg" })).toBeTruthy();
    expect(page()).not.toContain("other file");
  });

  it("words one file and several", () => {
    expect(otherFilesText([])).toBeNull();
    expect(otherFilesText(["b.svg"])).toBe(
      "1 other file was left out: b.svg. Kerf takes one at a time, so drop it next."
    );
  });
});

describe("a drawing opened again", () => {
  it("shows no name and no left-out files from an old drop", async () => {
    handleFileDrop([
      new File([LOGO_SVG], "first.svg"),
      new File([LOGO_SVG], "second.svg"),
    ] as unknown as FileList);
    await vi.waitFor(() => expect(droppedName(LOGO_SVG)).toBe("first.svg"), { timeout: 4000 });
    open(LOGO_SVG);
    expect(page()).toContain("1 other file was left out: second.svg.");
    fireEvent.click(button("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(droppedName(LOGO_SVG)).toBeNull();
    expect(droppedOthers(LOGO_SVG)).toEqual([]);
    cleanup();

    open(LOGO_SVG);
    expect(screen.getByRole("dialog", { name: "Import SVG" })).toBeTruthy();
    expect(page()).not.toContain("other file");
  });

  it("still names the file in the status line when it is imported", async () => {
    handleFileDrop([new File([LOGO_SVG], "first.svg")] as unknown as FileList);
    await vi.waitFor(() => expect(droppedName(LOGO_SVG)).toBe("first.svg"), { timeout: 4000 });
    open(LOGO_SVG);
    fireEvent.click(primary());
    expect(useStore.getState().statusMessage).toBe("Imported first.svg -- 2 objects");
    expect(droppedName(LOGO_SVG)).toBeNull();
  });
});

describe("a DXF with a blank first line", () => {
  const file = dxfFile(
    [
      polyline("cut", [
        [0, 0],
        [5, 0],
        [5, 5],
      ]),
    ],
    { units: 4, layers: [["cut", -1]] }
  );

  it("still sets a switched-off layer aside", () => {
    for (const text of [file, `\n${file}`, `\r\n${file}`]) {
      const [row] = readDxf(text).rows;
      expect(row.off).toBe(true);
      expect(startRow(row, layers()).choice).toBe("skip");
    }
  });
});

describe("an inch DXF with a blank first line", () => {
  const part = polyline("part", [
    [0, 0],
    [1, 0],
    [1, 1],
  ]);
  const file = dxfFile([part], { units: 1 });

  it("reads its units, so it comes in at the size it states", () => {
    for (const text of [file, `\n${file}`, `\r\n\r\n${file}`]) {
      const read = readDxf(text);
      expect(read.unitless).toBe(false);
      expect(sizeText(read.rows)).toBe("25.4 × 25.4 mm");
    }
  });

  it("says so on screen when the units cannot be read", () => {
    open(`\n${dxfFile([part])}`);
    expect(page()).toContain(
      "This file doesn't state its units. Kerf reads it as millimetres, which makes the drawing 1 × 1 mm."
    );
  });
});

describe("the drawing's size", () => {
  it("is stated beside the page and the bed, and follows the rows kept", () => {
    open(SHEET_SVG);
    expect(page()).toContain(
      "The drawing is 230 × 140 mm. Page 300 × 200 mm. The bed is 500 × 300 mm."
    );
    pick(CUT_ROW, "skip");
    expect(page()).toContain("The drawing is 70 × 70 mm.");
  });

  it("is stated for a file with no page", () => {
    open(CARD_DXF);
    expect(page()).toContain("The drawing is 120 × 80 mm. The bed is 500 × 300 mm.");
    expect(page()).not.toContain("Page ");
  });

  it("measures the whole file while every row is set aside", () => {
    open(LOGO_SVG);
    expect(page()).toContain("The drawing is 80 × 30 mm.");
    pick("Layer for black fill, 2 shapes", "skip");
    expect(page()).toContain("The drawing is 100 × 50 mm.");
  });

  it("rounds to a tenth of a millimetre, and says nothing with no rows", () => {
    const bounds = { minX: 1.04, minY: -2, maxX: 128.06, maxY: 176.449 };
    expect(sizeText([{ bounds }])).toBe("127 × 178.4 mm");
    expect(sizeText([])).toBeNull();
  });
});

describe("the totals line", () => {
  it("says what lands where, in the order the layers run", () => {
    open(SHEET_SVG);
    expect(totals()).toBe("1 filled solid on Engrave, 3 lines on Score, 3 lines on Cut.");
  });

  it("stays true as the choices change", () => {
    open(SHEET_SVG);
    pick(SCORE_ROW, "skip");
    expect(totals()).toBe("1 filled solid on Engrave, 3 lines on Cut, 3 not imported.");
    pick(CUT_ROW, "1");
    expect(totals()).toBe(
      "1 filled solid on Engrave, 3 lines on Score, 3 not imported. Nothing is set to Cut."
    );
  });

  it("does not promise a burn for straight lines put on a filling layer", () => {
    open(SHEET_SVG);
    pick(CUT_ROW, "1");
    // Two of the three score lines are straight. The third bends, so it fills.
    pick(SCORE_ROW, "0");
    expect(totals()).toBe(
      "2 filled solid on Engrave, 3 lines on Score. 2 lines on Engrave will not burn: a filling layer fills areas, and these have none. Nothing is set to Cut."
    );
  });

  it("says which button it describes", () => {
    useStore.setState({ activeLayerIndex: 2 });
    open(CARD_SVG);
    expect(document.getElementById("svg-import-totals")!.textContent).toBe(
      "Import with Layers: 4 lines on Score. Nothing is set to Cut."
    );
    expect(button(/^Import all to Cut /)).toBeTruthy();
  });

  it("says so when nothing is set to Cut, and why a near name is not a cut", () => {
    open(CARD_SVG);
    expect(totals()).toBe("4 lines on Score. Nothing is set to Cut.");
    expect(page()).toContain(
      "Not named exactly cut, so it starts on Score. Choose Cut if these go through."
    );
  });

  it("counts the rows that wait", () => {
    useStore.setState({
      layers: layers().map((l) => (l.name === "Score" ? { ...l, output: false } : l)),
    });
    open(CARD_SVG);
    expect(totals()).toBe("4 waiting for a layer. Nothing is set to Cut.");
    expect(page()).toContain(
      "Not named exactly cut, so it waits for your choice. Choose Cut if these go through."
    );
  });

  it("is read out with the main button, and sits with the buttons", () => {
    open(SHEET_SVG);
    const line = document.getElementById("svg-import-totals")!;
    expect(line.getAttribute("role")).toBe("status");
    expect(primary().getAttribute("aria-describedby")).toBe("svg-import-totals");
    expect(line.style.color).toBe("var(--text-primary)");
  });

  it("is absent for a damaged file", () => {
    open(CARD_SVG.slice(0, 260));
    expect(totals()).toBeNull();
  });

  const row = (count: number, choice: number, closed = true, flat = 0) => ({
    count,
    choice,
    closed,
    flat,
  });

  it("takes its words from the layer's mode, and says when a layer is off", () => {
    const fillLine = layers().map((l, i) => (i === 0 ? { ...l, mode: "fillLine" as const } : l));
    expect(totalsText([row(2, 0)], fillLine)).toBe(
      "2 filled solid and outlined on Engrave. Nothing is set to Cut."
    );
    const cutOff = layers().map((l) => (l.name === "Cut" ? { ...l, output: false } : l));
    expect(totalsText([row(3, 2)], cutOff)).toBe("3 shapes on Cut, which is switched off.");
    expect(totalsText([row(1, 2)], layers())).toBe("1 line on Cut.");
    expect(totalsText([row(3, 2, false, 3)], layers())).toBe("3 lines on Cut.");
    expect(totalsText([], layers())).toBeNull();
  });

  it("matches the engine for open shapes on a filling layer", () => {
    const NONE = "will not burn: a filling layer fills areas, and";
    expect(totalsText([row(1, 0, false, 1)], layers())).toBe(
      `1 line on Engrave ${NONE} this has none. Nothing is set to Cut.`
    );
    expect(totalsText([row(3, 0, false, 0)], layers())).toBe(
      "3 filled solid on Engrave. Nothing is set to Cut."
    );
    const offset = layers().map((l, i) => (i === 0 ? { ...l, mode: "offsetFill" as const } : l));
    expect(totalsText([row(2, 0), row(3, 0, false, 2)], offset)).toBe(
      `3 filled solid on Engrave. 2 lines on Engrave ${NONE} these have none. Nothing is set to Cut.`
    );
    // Fill+Line outlines closed shapes only.
    const fillLine = layers().map((l, i) => (i === 0 ? { ...l, mode: "fillLine" as const } : l));
    expect(totalsText([row(2, 0), row(3, 0, false, 2)], fillLine)).toBe(
      `2 filled solid and outlined on Engrave, 1 filled solid but not outlined on Engrave. 2 lines on Engrave ${NONE} these have none. Nothing is set to Cut.`
    );
  });

  it("counts the open shapes that enclose nothing, in both formats", () => {
    const open4 = svgPage(
      100,
      100,
      `<g id="marks" fill="none" stroke="#0000ff">
<line x1="10" y1="10" x2="40" y2="30"/>
<path d="M10 50L25 50L40 50"/>
<path d="M10 70L25 80L40 70"/>
<path d="M10 90C20 80 30 80 40 90"/>
</g>`
    );
    const [marks] = readSvg(open4).rows;
    expect([marks.count, marks.closed, marks.flat]).toEqual([4, false, 2]);
    const score = readDxf(SHEET_DXF).rows.find((r) => r.name === "score")!;
    expect([score.count, score.flat]).toEqual([3, 2]);
    for (const closed of readSvg(SHEET_SVG).rows.filter((r) => r.closed)) {
      expect(closed.flat).toBe(0);
    }
  });
});

describe("a name that only contains cut", () => {
  const outline = (name: string | null): RowFacts => ({
    name,
    stroked: true,
    fill: "none",
    closed: true,
    background: false,
  });
  const NEAR = "Not named exactly cut, so it starts on Score. Choose Cut if these go through.";

  it.each(["3-cut-holes-early", "CUTOUT", "cut 2", "precut"])("'%s' says why", (name) => {
    const start = startRow(outline(name), layers());
    expect(start.reason).toBe(NEAR);
    expect(start.choice).toBe(1);
  });

  it.each(["cut", "score", "outline", null])("'%s' does not", (name) => {
    expect(startRow(outline(name), layers()).reason).not.toBe(NEAR);
  });

  it("gives an unnamed outline no reason, as before", () => {
    expect(startRow(outline(null), layers())).toEqual({ choice: 1, reason: null });
  });
});

describe("a small window", () => {
  it("takes its width and height from the window, not a fixed size", () => {
    open(SHEET_SVG);
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toBe("k-import-window");
    expect(dialog.style.width).toBe("");
    expect(dialog.style.maxHeight).toBe("");
    expect(rule(".k-import-window")).toContain("width: min(640px, calc(100vw - 32px));");
    expect(rule(".k-import-window")).toContain("max-height: calc(100vh - 48px);");
  });

  it("gives up the picture's height first", () => {
    open(SHEET_SVG);
    expect(picture("SVG").parentElement!.style.height).toBe("");
    expect(rule(".k-import-preview")).toContain("height: clamp(72px, 20vh, 160px);");
  });

  it("scrolls the rows and never the buttons or the totals", () => {
    open(SHEET_SVG);
    const [, body, footer] = Array.from(screen.getByRole("dialog").children) as HTMLElement[];
    expect(body.getAttribute("style")).toContain("overflow-y: auto");
    expect(body.querySelectorAll("select")).toHaveLength(3);
    expect(body.querySelector("button")).toBeNull();
    expect(footer.getAttribute("style")).not.toContain("overflow");
    expect(footer.querySelectorAll("button")).toHaveLength(3);
    expect(footer.contains(document.getElementById("svg-import-totals"))).toBe(true);
  });

  it("carries no tip under the rows", () => {
    open(SHEET_SVG);
    expect(page()).not.toContain("Select any object");
    expect(page()).not.toContain("press 1-6");
  });
});

describe("colours and edges", () => {
  it("fills the main button with the one blue, and never with tan", () => {
    open(SHEET_SVG);
    expect(primary().style.background).toBe("var(--accent-strong)");
    pick(SCORE_ROW, "skip");
    pick(CUT_ROW, "skip");
    pick("Layer for engrave, black filled outline, 1 shape", "skip");
    expect(primary().disabled).toBe(true);
    expect(primary().style.background).toBe("var(--bg-input)");
    expect(document.body.innerHTML).not.toContain("--accent-warm");
  });

  it("gives the lists and Cancel an edge that can be seen", () => {
    open(SHEET_SVG);
    for (const list of screen.getAllByRole("combobox") as HTMLSelectElement[]) {
      expect(list.className).toBe("k-select");
      expect(list.style.border).toBe("");
      expect(list.style.background).toBe("");
      expect(list.style.padding).toBe("");
    }
    expect(rule(".k-select")).toContain("border: 1px solid var(--border-control);");
    expect(button("Cancel").getAttribute("style")).toContain("var(--border-control)");
  });
});
