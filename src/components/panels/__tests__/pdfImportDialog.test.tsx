/**
 * The PDF window draws the file it was given, and vector lines land where that
 * drawing shows them on turned, cropped and nested pages.
 *
 * pdf.js cannot load under jsdom, so the documents here are stand-ins. Their
 * page transforms are the ones pdf.js 6 works out for the page box and turn
 * named beside them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const h = vi.hoisted(() => ({
  tasks: new Map<unknown, { promise: Promise<unknown>; destroy: () => Promise<void> }>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: ({ data }: { data: unknown }) => h.tasks.get(data),
  OPS: {
    save: 10,
    restore: 11,
    transform: 12,
    stroke: 20,
    closeStroke: 21,
    setStrokeRGBColor: 58,
    paintFormXObjectBegin: 74,
    paintFormXObjectEnd: 75,
    beginAnnotation: 80,
    endAnnotation: 81,
    constructPath: 91,
  },
}));

import { render, screen, cleanup, act, fireEvent, waitFor } from "@testing-library/react";
import { DEFAULT_LAYERS, type DesignObject, type Layer } from "../../../app/types";
import { useStore } from "../../../app/store";
import { useImportQueue } from "../../../lib/importQueue";
import { _testResetJogAndBedState } from "../../../lib/machine/connection";
import { PdfImportDialog } from "../PdfImportDialog";

const layers = (): Layer[] => DEFAULT_LAYERS.map((l) => ({ ...l }));

const TRANSFORM = 12;
const STROKE = 20;
const FORM_BEGIN = 74;
const FORM_END = 75;
const STROKE_COLOUR = 58;
const ANNOTATION_BEGIN = 80;
const ANNOTATION_END = 81;
const PATH = 91;

const MM = 25.4 / 72;

type Op = [number, unknown];

interface Sheet {
  transform: number[];
  ops?: Op[];
}

/** Every sheet shows as 100 by 200 pt. */
const UPRIGHT = [1, 0, 0, -1, 0, 200];

let waitBeforeDrawn: Promise<void> | null = null;

/** Holds back the reading of a page's lines. */
let waitBeforeRead: Promise<void> | null = null;

/** A file of one page, or of several alike. `open` is what the window is given. */
function file(name: string, { transform, ops = [] }: Sheet = { transform: UPRIGHT }, numPages = 1) {
  const draw = vi.fn(({ canvas }: { canvas: HTMLCanvasElement }) => {
    canvas.dataset.drawn = name;
    return { promise: waitBeforeDrawn ?? Promise.resolve() };
  });
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({
      width: 100 * scale,
      height: 200 * scale,
      transform: transform.map((n) => n * scale),
    }),
    getOperatorList: async () => {
      await waitBeforeRead;
      return { fnArray: ops.map(([op]) => op), argsArray: ops.map(([, arg]) => arg) };
    },
    render: draw,
  };
  let ready!: () => void;
  const promise = new Promise((resolve) => {
    ready = () => resolve({ numPages, getPage: () => Promise.resolve(page) });
  });
  const destroy = vi.fn(() => Promise.resolve());
  const data = new ArrayBuffer(4);
  h.tasks.set(data, { promise, destroy });
  return { name: `${name}.pdf`, data, draw, ready, destroy };
}

type PdfFile = ReturnType<typeof file>;

const onImport = vi.fn();
const onImportVector = vi.fn();

function windowFor(pdf: PdfFile | null) {
  let n = 0;
  return (
    <PdfImportDialog
      open={pdf !== null}
      pdfData={pdf?.data ?? null}
      fileName={pdf?.name ?? ""}
      onClose={() => {}}
      onImport={onImport}
      onImportVector={onImportVector}
      generateId={() => `id_${++n}`}
    />
  );
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

const importButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Import" });

const loaded = () => waitFor(() => expect(importButton().disabled).toBe(false));

const previewOf = async () =>
  (await screen.findByAltText<HTMLImageElement>("Page 1 preview")).getAttribute("src");

beforeEach(() => {
  h.tasks.clear();
  waitBeforeDrawn = null;
  waitBeforeRead = null;
  onImport.mockReset();
  onImportVector.mockReset();
  useImportQueue.setState({ label: "", waiting: 0 });
  useStore.setState({
    jobRunning: false,
    motionPending: false,
    machineState: "idle",
    layers: layers(),
    // Engrave, which fills: lines must not follow it.
    activeLayerIndex: 0,
    workspaceWidth: 500,
    workspaceHeight: 300,
    workspaceVerified: false,
    machineConnected: false,
  });
  localStorage.removeItem("kerf-last-bed");
  localStorage.removeItem("kerf-bed-confirmations");
  _testResetJogAndBedState();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({})) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement
  ) {
    return `data:${this.dataset.drawn}`;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the page the window shows", () => {
  it("draws the first file without the DPI being touched", async () => {
    const first = file("first");
    first.ready();
    render(windowFor(first));
    expect(await previewOf()).toBe("data:first");
  });

  it("never draws the last file under the next one's name", async () => {
    const first = file("first");
    first.ready();
    const view = render(windowFor(first));
    await loaded();
    view.rerender(windowFor(null));
    await settle();
    first.draw.mockClear();

    const second = file("second");
    view.rerender(windowFor(second));
    await settle();
    expect(screen.getByRole("dialog", { name: "Import second.pdf" })).toBeTruthy();
    expect(first.draw).not.toHaveBeenCalled();
    expect(screen.queryByAltText("Page 1 preview")).toBeNull();

    second.ready();
    expect(await previewOf()).toBe("data:second");
    expect(first.draw).not.toHaveBeenCalled();
  });

  it("draws a file that arrives while another is on screen", async () => {
    const first = file("first");
    first.ready();
    const view = render(windowFor(first));
    await loaded();

    const second = file("second");
    second.ready();
    view.rerender(windowFor(second));
    await waitFor(async () => expect(await previewOf()).toBe("data:second"));
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(second.destroy).not.toHaveBeenCalled();
  });

  it("lets go of the file when the window closes", async () => {
    const first = file("first");
    first.ready();
    const view = render(windowFor(first));
    await loaded();
    expect(first.destroy).not.toHaveBeenCalled();
    view.rerender(windowFor(null));
    await settle();
    expect(first.destroy).toHaveBeenCalledTimes(1);
  });

  it("brings in nothing from an import still working when the window closes", async () => {
    const first = file("first");
    first.ready();
    const view = render(windowFor(first));
    await loaded();
    await settle();

    let drawn!: () => void;
    waitBeforeDrawn = new Promise((resolve) => (drawn = resolve));
    first.draw.mockClear();
    fireEvent.click(importButton());
    await settle();
    expect(first.draw).toHaveBeenCalledTimes(1);

    view.rerender(windowFor(null));
    drawn();
    await settle();
    expect(onImport).not.toHaveBeenCalled();
  });

  it("says a page with no lines came in as a picture only once it has", async () => {
    const SAID = "This page has no lines, so it comes in as a picture. Choose its layer and place.";
    const importWithoutLines = async () => {
      useStore.setState({ statusMessage: "before" });
      const scan = file("scan");
      scan.ready();
      waitBeforeDrawn = null;
      const view = render(windowFor(scan));
      await loaded();
      await settle();
      fireEvent.click(screen.getByRole("button", { name: "As lines" }));
      let drawn!: () => void;
      waitBeforeDrawn = new Promise((resolve) => (drawn = resolve));
      scan.draw.mockClear();
      fireEvent.click(importButton());
      await settle();
      expect(scan.draw).toHaveBeenCalledTimes(1);
      return { view, drawn };
    };

    const dropped = await importWithoutLines();
    dropped.view.rerender(windowFor(null));
    dropped.drawn();
    await settle();
    expect(onImport).not.toHaveBeenCalled();
    expect(useStore.getState().statusMessage).toBe("before");
    cleanup();

    const kept = await importWithoutLines();
    kept.drawn();
    await settle();
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(useStore.getState().statusMessage).toBe(SAID);
  });

  it("still brings in the page when the window stays open", async () => {
    const first = file("first");
    first.ready();
    render(windowFor(first));
    await loaded();
    fireEvent.click(importButton());
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
    const [image, width, height] = onImport.mock.calls[0];
    expect(image).toBe("data:first");
    expect(width).toBeCloseTo(100 * MM, 9);
    expect(height).toBeCloseTo(200 * MM, 9);
  });
});

/** One closed outline. */
const OUTLINE: Sheet = {
  transform: UPRIGHT,
  ops: [[PATH, [STROKE, [new Float32Array([0, 0, 0, 1, 10, 0, 1, 10, 10, 1, 0, 10, 4])]]]],
};

const asLines = () => fireEvent.click(screen.getByRole("button", { name: "As lines" }));
const list = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Lines go on" });
const shownLayer = () => list().selectedOptions[0].text;
const note = () => document.getElementById("pdf-import-layer-note")!.textContent;
const change = (name: string, to: Partial<Layer>) =>
  useStore.setState({ layers: layers().map((l) => (l.name === name ? { ...l, ...to } : l)) });

describe("the layer lines go on", () => {
  async function openAsLines(name = "outline") {
    const pdf = file(name, OUTLINE);
    pdf.ready();
    const view = render(windowFor(pdf));
    await loaded();
    asLines();
    return view;
  }
  const landedOn = async () => {
    fireEvent.click(importButton());
    await waitFor(() => expect(onImportVector).toHaveBeenCalledTimes(1));
    const objects: DesignObject[] = onImportVector.mock.calls[0][0];
    expect(objects).toHaveLength(1);
    return objects[0].layerIndex;
  };

  it("is Score, by name and numbers, whatever layer is active", async () => {
    await openAsLines();
    expect(shownLayer()).toBe("Score (line, 30%, 3000 mm/min)");
    expect(note()).toBe("");
    expect(await landedOn()).toBe(1);
  });

  it("follows Score to its place in the list", async () => {
    const [engrave, score, ...rest] = layers();
    useStore.setState({
      layers: [score, engrave, ...rest].map((l, index) => ({ ...l, index })),
      activeLayerIndex: 1,
    });
    await openAsLines();
    expect(await landedOn()).toBe(0);
  });

  it.each([
    ["switched off", () => change("Score", { output: false }), "Score is switched off"],
    ["set to fill", () => change("Score", { mode: "fill" }), "Score isn't set to Line"],
    [
      "missing",
      () => useStore.setState({ layers: layers().filter((l) => l.name !== "Score") }),
      "There is no layer called Score",
    ],
  ])("waits for a choice when Score is %s", async (_what, set, why) => {
    set();
    await openAsLines();
    expect(shownLayer()).toBe("Choose a layer");
    expect(note()).toBe(`Choose a layer. ${why}, so Kerf can't choose for you.`);
    expect(importButton().disabled).toBe(true);
    fireEvent.click(importButton());
    await settle();
    expect(onImportVector).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();

    fireEvent.change(list(), { target: { value: "2" } });
    expect(shownLayer()).toBe("Cut (line, 100%, 1200 mm/min)");
    expect(note()).toBe("");
    expect(await landedOn()).toBe(2);
  });

  it("can still bring a picture in while lines have no layer", async () => {
    change("Score", { output: false });
    await openAsLines();
    fireEvent.click(screen.getByRole("button", { name: "As a picture" }));
    expect(importButton().disabled).toBe(false);
  });

  it.each([
    ["switched off", { output: false }, "Score is switched off"],
    ["hidden", { visible: false }, "Score is switched off"],
    ["set to fill", { mode: "fill" as const }, "Score isn't set to Line"],
    ["too strong", { power: 100, speed: 100 }, "Score is set too strong for a guess"],
  ])("never blames Engrave when Score is %s", async (_what, score, why) => {
    useStore.setState({
      layers: layers().map((l) =>
        l.name === "Score"
          ? { ...l, ...score }
          : l.name === "Engrave"
            ? { ...l, mode: "line" as const }
            : l
      ),
    });
    await openAsLines();
    expect(note()).toBe(`Choose a layer. ${why}, so Kerf can't choose for you.`);
  });

  it("says so when a light Cut is what rules Score out", async () => {
    change("Cut", { power: 10, speed: 3000 });
    await openAsLines();
    expect(note()).toBe(
      "Choose a layer. Score isn't lighter than Cut, so Kerf can't choose for you."
    );
  });

  it.each([
    ["switched off", { output: false }],
    ["hidden", { visible: false }],
  ])("says that nothing burns on a chosen layer that is %s", async (_what, off) => {
    change("Cut", off);
    await openAsLines();
    fireEvent.change(list(), { target: { value: "2" } });
    expect(note()).toBe("Cut is switched off, so these lines won't burn.");
  });

  it("says that a filling layer burns an outline solid", async () => {
    await openAsLines();
    fireEvent.change(list(), { target: { value: "0" } });
    expect(shownLayer()).toBe("Engrave (fill, 50%, 6000 mm/min)");
    expect(note()).toBe("Engrave fills shapes in, so an outline burns as a solid area.");
    expect(await landedOn()).toBe(0);
  });

  it("starts on Score again for the next file", async () => {
    const view = await openAsLines();
    fireEvent.change(list(), { target: { value: "2" } });
    view.rerender(windowFor(null));
    const next = file("next", OUTLINE);
    next.ready();
    view.rerender(windowFor(next));
    await loaded();
    expect(shownLayer()).toBe("Score (line, 30%, 3000 mm/min)");
    expect(await landedOn()).toBe(1);
  });

  it("brings in no lines once the window has closed", async () => {
    const view = await openAsLines();
    await settle();
    let read!: () => void;
    waitBeforeRead = new Promise((resolve) => (read = resolve));
    fireEvent.click(importButton());
    await settle();
    expect(list().disabled).toBe(true);
    view.rerender(windowFor(null));
    read();
    await settle();
    expect(onImportVector).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
  });

  it("says that a scanned page gets its layer and place in the next window", async () => {
    await openAsLines();
    expect(document.getElementById("pdf-import-scan-note")!.textContent).toContain(
      "A scanned page comes in as a picture, and you choose its layer and place in the next window."
    );
    expect(importButton().getAttribute("aria-describedby")).toContain("pdf-import-scan-note");
  });
});

describe("the place lines go", () => {
  const why = () =>
    document.getElementById(screen.getByRole("radiogroup").getAttribute("aria-describedby")!)!;
  const openLines = async () => {
    const pdf = file("outline", OUTLINE);
    pdf.ready();
    const view = render(windowFor(pdf));
    await loaded();
    asLines();
    return view;
  };

  it("is asked for lines only, with its reason, and keeps its room", async () => {
    await openLines();
    const reason = why();
    expect(place("Centre of the bed").checked).toBe(true);
    expect(reason.textContent).toBe(
      "The page isn't the size of the bed. Compared with the 500 × 300 mm bed shown, because Kerf hasn't read your machine's bed yet."
    );
    expect(reason.style.minHeight).toBe("30px");
    fireEvent.click(screen.getByRole("button", { name: "As a picture" }));
    expect(screen.queryByRole("radiogroup")).toBeNull();
    // Hidden, not taken away: that is what holds the buttons still.
    expect(document.contains(reason)).toBe(true);
  });

  it("follows the bed until one is pressed, and starts afresh for the next file", async () => {
    const view = await openLines();
    act(() => useStore.setState({ workspaceWidth: 100 * MM, workspaceHeight: 200 * MM }));
    expect(place("As drawn").checked).toBe(true);
    expect(why().textContent).toBe("The page is the size of the bed.");
    fireEvent.click(place("Centre of the bed"));
    expect(place("Centre of the bed").checked).toBe(true);

    view.rerender(windowFor(null));
    const next = file("next", OUTLINE);
    next.ready();
    view.rerender(windowFor(next));
    await loaded();
    expect(place("As drawn").checked).toBe(true);
  });

  it("is held while an import runs, and is worked out when the lines come in", async () => {
    await openLines();
    await settle();
    let read!: () => void;
    waitBeforeRead = new Promise((resolve) => (read = resolve));
    fireEvent.click(importButton());
    await settle();
    expect([place("As drawn").disabled, place("Centre of the bed").disabled]).toEqual([true, true]);
    act(() => useStore.setState({ workspaceWidth: 400, workspaceHeight: 415 }));
    read();
    await waitFor(() => expect(onImportVector).toHaveBeenCalledTimes(1));
    const [{ transform }]: DesignObject[] = onImportVector.mock.calls[0][0];
    // The outline is 10 points square, in the bottom left corner of the page.
    expect(transform.x).toBeCloseTo(182.36, 3);
    expect(transform.y).toBeCloseTo(172.22 + 190 * MM, 3);
  });
});

// That the whole page shows at 600 px tall takes a photo: there is no layout here.
describe("the page preview in a short window", () => {
  it("takes its height from the window's, and sets none of its own", async () => {
    const pdf = file("outline", OUTLINE);
    pdf.ready();
    render(windowFor(pdf));
    const box = (await screen.findByAltText("Page 1 preview")).parentElement!;
    expect(box.className).toBe("k-pdf-preview");
    expect(box.style.height).toBe("");
    const css = readFileSync(path.resolve(__dirname, "../../../index.css"), "utf8");
    const at = css.indexOf(".k-pdf-preview {");
    expect(at).toBeGreaterThan(-1);
    expect(css.slice(at, css.indexOf("}", at))).toContain("height: clamp(120px, 30vh, 240px);");
  });
});

describe("a page past the bed", () => {
  const warning = () => screen.queryByText(/It comes in at full size\.$/)?.textContent ?? null;

  it("is told for the place lines go, above everything that must stay put", async () => {
    // The sheet is 35.3 by 70.6 mm.
    useStore.setState({ workspaceWidth: 70, workspaceHeight: 35 });
    const pdf = file("outline", OUTLINE);
    pdf.ready();
    render(windowFor(pdf));
    await loaded();
    const dialog = screen.getByRole("dialog");
    expect(warning()).toBeNull();
    asLines();
    expect(place("As drawn").checked).toBe(true);
    expect(warning()).toBe(
      "The page reaches 70.6 mm top to bottom, past the 35 mm bed. It comes in at full size."
    );
    const footer = dialog.children[2];
    expect(footer.firstElementChild!.textContent).toBe(warning());
    expect(footer.lastElementChild!.contains(importButton())).toBe(true);
    expect(dialog.style.height).toBe("640px");

    fireEvent.click(place("Centre of the bed"));
    expect(warning()).toBe(
      "The page reaches 52.8 mm top to bottom, past the 35 mm bed. The page sits off the edge of the bed. It comes in at full size."
    );
    fireEvent.click(screen.getByRole("button", { name: "As a picture" }));
    expect(warning()).toBeNull();
    expect(dialog.style.height).toBe("640px");
  });

  it("says nothing about a page that fits", async () => {
    const pdf = file("outline", OUTLINE);
    pdf.ready();
    render(windowFor(pdf));
    await loaded();
    asLines();
    expect(warning()).toBeNull();
  });
});

describe("the window's controls", () => {
  const openWindow = async (pages = 1) => {
    const pdf = file("sheet", OUTLINE, pages);
    pdf.ready();
    render(windowFor(pdf));
    await loaded();
    await settle();
  };

  it("shows the DPI for a picture only, and keeps its room for lines", async () => {
    await openWindow();
    expect(screen.queryByRole("combobox")).toBeNull();
    const number = screen.getByRole("spinbutton", { name: "DPI" });
    asLines();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    // Hidden, not taken away: that is what holds the buttons still.
    expect(document.contains(number)).toBe(true);
  });

  it("marks the chosen way in blue, and never in tan", async () => {
    await openWindow();
    for (const name of ["As a picture", "As lines"]) {
      const button = screen.getByRole("button", { name });
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(button.getAttribute("style")).toContain("var(--accent-text)");
    }
    expect(importButton().style.background).toBe("var(--accent-strong)");
    expect(document.body.innerHTML).not.toContain("--accent-warm");
  });

  it("draws the page on paper", async () => {
    await openWindow();
    const well = screen.getByAltText("Page 1 preview").parentElement!;
    expect(well.style.background).toBe("var(--bg-preview)");
    expect(document.body.innerHTML).not.toMatch(/#111111|rgb\(17, 17, 17\)/);
  });

  it("offers each page as a button", async () => {
    await openWindow(3);
    const second = screen.getByRole("button", { name: "Page 2" });
    expect(second.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(second);
    expect(second.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Page 1" }).getAttribute("aria-pressed")).toBe(
      "false"
    );
    expect(await screen.findByAltText("Page 2 preview")).toBeTruthy();
    await settle();
  });

  it("shows a page without its thumbnail when that cannot be drawn", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Only the large preview and the import name a type.
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementation((type?: string) => {
      if (!type) throw new Error("no room");
      return "data:drawn";
    });
    await openWindow(3);
    for (const page of [1, 2, 3]) {
      const button = screen.getByRole("button", { name: `Page ${page}` });
      expect(button.textContent).toBe(String(page));
      expect(button.querySelector("img")).toBeNull();
    }
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await previewOf()).toBe("data:drawn");
    fireEvent.click(importButton());
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
  });

  it("holds the page and the mode while an import runs, and only then", async () => {
    await openWindow(2);
    const held = ["Page 1", "Page 2", "As a picture", "As lines"].map((name) =>
      screen.getByRole<HTMLButtonElement>("button", { name })
    );
    expect(held.map((b) => b.disabled)).toEqual([false, false, false, false]);
    asLines();
    let read!: () => void;
    waitBeforeRead = new Promise((resolve) => (read = resolve));
    fireEvent.click(importButton());
    await settle();
    expect(held.map((b) => b.disabled)).toEqual([true, true, true, true]);
    read();
    await waitFor(() => expect(onImportVector).toHaveBeenCalledTimes(1));
    await settle();
    expect(held.map((b) => b.disabled)).toEqual([false, false, false, false]);
  });

  it("lets a page be chosen while the thumbnails are still being drawn", async () => {
    waitBeforeDrawn = new Promise(() => {});
    const pdf = file("slow", OUTLINE, 2);
    pdf.ready();
    render(windowFor(pdf));
    const second = await screen.findByRole<HTMLButtonElement>("button", { name: "Page 2" });
    expect(importButton().disabled).toBe(true);
    expect(second.disabled).toBe(false);
  });

  it("a page that cannot be drawn shows no other page's picture, and its error leaves with it", async () => {
    await openWindow(3);
    expect(await previewOf()).toBe("data:sheet");
    const drawable = vi.mocked(HTMLCanvasElement.prototype.toDataURL);
    drawable.mockImplementation(() => {
      throw new Error("no room");
    });
    fireEvent.click(screen.getByRole("button", { name: "Page 3" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Preview render failed");
    expect(screen.queryByAltText("Page 3 preview")).toBeNull();
    expect(screen.getByText("No preview")).toBeTruthy();

    drawable.mockImplementation(() => "data:again");
    fireEvent.click(screen.getByRole("button", { name: "Page 1" }));
    expect(await previewOf()).toBe("data:again");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("puts an error over the picture, not between it and the buttons", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementation(() => {
      throw new Error("no room");
    });
    const pdf = file("broken");
    pdf.ready();
    render(windowFor(pdf));
    expect((await screen.findByRole("alert")).style.position).toBe("absolute");
    await settle();
  });
});

describe("several files at once", () => {
  it("names the file and its place, and says what each button does", async () => {
    useImportQueue.setState({ label: "file 2 of 3: sheet.pdf", waiting: 1 });
    const pdf = file("sheet");
    pdf.ready();
    render(windowFor(pdf));
    await loaded();
    const dialog = screen.getByRole("dialog", { name: "Import PDF, file 2 of 3: sheet.pdf" });
    expect(screen.getByRole("button", { name: "Skip file" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(dialog.lastElementChild!.textContent).toBe("Skip the rest");
    await settle();
  });
});

describe("the DPI box", () => {
  const box = () => screen.getByRole<HTMLInputElement>("spinbutton");

  /** Clears the box, then adds one key at a time to whatever it then shows. */
  function type(text: string) {
    fireEvent.change(box(), { target: { value: "" } });
    for (const key of text) fireEvent.change(box(), { target: { value: box().value + key } });
  }

  async function openWindow() {
    const first = file("first");
    first.ready();
    render(windowFor(first));
    await loaded();
  }

  it("takes 300 as it is typed", async () => {
    await openWindow();
    type("300");
    expect(box().value).toBe("300");
    fireEvent.blur(box());
    expect(box().value).toBe("300");
    expect(screen.getByText(/417 x 833 px/)).toBeTruthy();
    await settle();
  });

  it.each([
    ["900", "600"],
    ["20", "72"],
    ["", "150"],
  ])("typed %j, settles on %s when it is left", async (typed, kept) => {
    await openWindow();
    type(typed);
    expect(box().value).toBe(typed);
    fireEvent.blur(box());
    expect(box().value).toBe(kept);
    await settle();
  });
});

const place = (name: "As drawn" | "Centre of the bed") =>
  screen.getByRole<HTMLInputElement>("radio", { name });

describe("where vector lines land", () => {
  async function vectorsOf(sheet: Sheet, chosen = true): Promise<DesignObject[]> {
    const pdf = file("sheet", sheet);
    pdf.ready();
    render(windowFor(pdf));
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "As lines" }));
    // The sheet is far smaller than the bed, so by itself it would be centred.
    if (chosen) fireEvent.click(place("As drawn"));
    onImportVector.mockClear();
    fireEvent.click(importButton());
    await waitFor(() => expect(onImportVector).toHaveBeenCalledTimes(1));
    cleanup();
    return onImportVector.mock.calls[0][0];
  }

  type Place = (u: number, v: number) => [number, number];

  /** An open line with a curve at its end, so a turn or a mirror cannot hide. */
  const drawing = (place: Place): Op[] => [
    [
      PATH,
      [
        STROKE,
        [
          new Float32Array([
            0,
            ...place(10, 20),
            1,
            ...place(60, 20),
            2,
            ...place(70, 40),
            ...place(80, 50),
            ...place(60, 90),
          ]),
        ],
      ],
    ],
  ];

  /** Anchors and handles in points from the top left of the sheet. */
  const placesOf = (objects: DesignObject[]) =>
    objects.map((o) =>
      o.points!.map((p) =>
        [p, p.handleIn, p.handleOut].map((at) =>
          at ? [Math.round((at.x / MM) * 1e4) / 1e4, Math.round((at.y / MM) * 1e4) / 1e4] : null
        )
      )
    );

  const AS_SHOWN = [
    [
      [[10, 180], null, null],
      [[60, 180], null, [70, 160]],
      [[60, 110], [80, 150], null],
    ],
  ];

  it("keeps an upright page as it was", async () => {
    const plain = await vectorsOf({ transform: UPRIGHT, ops: drawing((u, v) => [u, v]) });
    expect(placesOf(plain)).toEqual(AS_SHOWN);
  });

  it("keeps a page the size of the bed as it was, with nothing chosen", async () => {
    useStore.setState({ workspaceWidth: 100 * MM, workspaceHeight: 200 * MM });
    const plain = await vectorsOf({ transform: UPRIGHT, ops: drawing((u, v) => [u, v]) }, false);
    expect(placesOf(plain)).toEqual(AS_SHOWN);
  });

  it("moves anchors and handles alike when the page is centred", async () => {
    const [moved] = await vectorsOf({ transform: UPRIGHT, ops: drawing((u, v) => [u, v]) }, false);
    // The page is 35.28 by 70.56 mm, on a bed of 500 by 300.
    const [dx, dy] = [232.36, 114.72];
    const at = (u: number, v: number) => [
      expect.closeTo(u * MM + dx, 3),
      expect.closeTo(v * MM + dy, 3),
    ];
    const [first, second, third] = moved.points!;
    expect([first.x, first.y]).toEqual(at(10, 180));
    expect([second.handleOut!.x, second.handleOut!.y]).toEqual(at(70, 160));
    expect([third.handleIn!.x, third.handleIn!.y]).toEqual(at(80, 150));
    expect([third.x, third.y]).toEqual(at(60, 110));
  });

  it("follows a page whose crop box does not start at 0,0", async () => {
    // Box [20, 30, 120, 230].
    const cropped = await vectorsOf({
      transform: [1, 0, 0, -1, -20, 230],
      ops: drawing((u, v) => [u + 20, v + 30]),
    });
    expect(placesOf(cropped)).toEqual(AS_SHOWN);
  });

  it("follows a page turned by 90 with a crop offset", async () => {
    // Box [20, 30, 220, 130], turned 90.
    const turned = await vectorsOf({
      transform: [0, 1, 1, 0, -30, -20],
      ops: drawing((u, v) => [220 - v, 30 + u]),
    });
    expect(placesOf(turned)).toEqual(AS_SHOWN);
  });

  const square: Op = [
    PATH,
    [STROKE, [new Float32Array([0, 0, 0, 1, 10, 0, 1, 10, 10, 1, 0, 10, 4])]],
  ];

  const boxesOf = (objects: DesignObject[]) =>
    objects.map(({ transform: t }) =>
      [t.x, t.y, t.width, t.height].map((n) => Math.round((n / MM) * 1e4) / 1e4)
    );

  it("sizes and places artwork inside a nested form, and only that", async () => {
    const objects = await vectorsOf({
      transform: UPRIGHT,
      ops: [
        [TRANSFORM, [1, 0, 0, 1, 5, 0]],
        [FORM_BEGIN, [new Float32Array([2, 0, 0, 2, 10, 20]), null]],
        square,
        [FORM_END, []],
        square,
      ],
    });
    expect(boxesOf(objects)).toEqual([
      [15, 160, 20, 20],
      [5, 190, 10, 10],
    ]);
  });

  it("ends a form's own moves with the form, when it has no matrix", async () => {
    const objects = await vectorsOf({
      transform: UPRIGHT,
      ops: [[FORM_BEGIN, [null, null]], [TRANSFORM, [3, 0, 0, 3, 0, 0]], [FORM_END, []], square],
    });
    expect(boxesOf(objects)).toEqual([[0, 190, 10, 10]]);
  });

  it("puts each stamp in its own rectangle, whatever was drawn before it", async () => {
    const objects = await vectorsOf({
      transform: UPRIGHT,
      ops: [
        // The page leaves a move and a colour in force.
        [TRANSFORM, [3, 0, 0, 3, 7, 0]],
        [STROKE_COLOUR, ["#ff0000"]],
        // Rect [30, 40, 50, 60], BBox [0, 0, 10, 10], and a matrix of its own.
        [
          ANNOTATION_BEGIN,
          ["1R", [30, 40, 50, 60], [2, 0, 0, 2, 28, 36], [1, 0, 0, 1, 1, 2], false],
        ],
        square,
        [ANNOTATION_END, []],
        // Rect [70, 10, 80, 20], same BBox, no matrix.
        [
          ANNOTATION_BEGIN,
          ["2R", [70, 10, 80, 20], [1, 0, 0, 1, 70, 10], [1, 0, 0, 1, 0, 0], false],
        ],
        square,
        [ANNOTATION_END, []],
      ],
    });
    expect(boxesOf(objects)).toEqual([
      [30, 140, 20, 20],
      [70, 180, 10, 10],
    ]);
    expect(objects.map((o) => o.stroke)).toEqual(["#000000", "#000000"]);
  });

  it("turns a stamp with its page", async () => {
    // Page box [0, 0, 200, 100], turned 90. Rect [40, 10, 60, 40].
    const objects = await vectorsOf({
      transform: [0, 1, 1, 0, 0, 0],
      ops: [
        [
          ANNOTATION_BEGIN,
          ["1R", [40, 10, 60, 40], [2, 0, 0, 3, 40, 10], [1, 0, 0, 1, 0, 0], false],
        ],
        square,
        [ANNOTATION_END, []],
      ],
    });
    expect(boxesOf(objects)).toEqual([[10, 40, 30, 20]]);
  });
});
