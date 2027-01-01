/**
 * Where a picture and a PDF page land, which is where they burn: the corner of the
 * bed when they are its size, the middle of it otherwise. And the DXF menu doors
 * open the window a dropped DXF opens.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  doc: null as unknown,
  openFile: vi.fn(),
  readText: vi.fn(),
  readBytes: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: h.openFile,
  save: vi.fn(),
  message: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: h.readText, readFile: h.readBytes }));

// pdf.js cannot load under jsdom, so the page is a stand-in.
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: Promise.resolve(h.doc), destroy: () => Promise.resolve() }),
  OPS: { stroke: 20, constructPath: 91 },
}));

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { importPdfVectors, openImageImport, openPdfImport } from "../../../app/App";
import { generateId, useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject } from "../../../app/types";
import { handleFileDrop } from "../../../lib/fileDrop";
import { fileOperations } from "../../../lib/fileOps";
import { extractVectorPaths } from "../../../lib/fileOps/pdfImport";
import { CARD_DXF, CARD_SVG } from "../../../lib/fileOps/__tests__/importFixtures";
import { importsDone, skipRest } from "../../../lib/importQueue";
import { _testResetJogAndBedState, machineConnection } from "../../../lib/machine/connection";
import { getRecentFiles } from "../../../lib/recentFiles";
import { ImageImportDialog } from "../ImageImportDialog";
import { PdfImportDialog } from "../PdfImportDialog";
import { SvgImportDialog } from "../SvgImportDialog";

const ISNT = "The picture isn't the size of the bed.";
const UNREAD =
  "Compared with the 500 × 300 mm bed shown, because Kerf hasn't read your machine's bed yet.";

/** The import windows, wired as App wires them. */
function Windows() {
  const open = useStore((s) => s.openDialogs);
  const data = useStore((s) => s.dialogData);
  const close = useStore((s) => s.closeDialog);
  const setData = useStore((s) => s.setDialogData);
  return (
    <>
      <SvgImportDialog
        open={open.has("svgImport")}
        svgContent={data.svgContent}
        onClose={() => {
          close("svgImport");
          setData({ svgContent: null });
        }}
      />
      <ImageImportDialog
        open={open.has("imageImport")}
        imageData={data.pendingImage?.data ?? null}
        fileName={data.pendingImage?.name ?? ""}
        imageWidth={data.pendingImage?.width ?? 0}
        imageHeight={data.pendingImage?.height ?? 0}
        widthMmOverride={data.pendingImage?.widthMm}
        heightMmOverride={data.pendingImage?.heightMm}
        detectedDpi={data.pendingImage?.detectedDpi}
        onClose={() => {
          close("imageImport");
          setData({ pendingImage: null });
        }}
        onImported={() => {}}
      />
      <PdfImportDialog
        open={open.has("pdfImport")}
        pdfData={data.pendingPdf?.data ?? null}
        fileName={data.pendingPdf?.name ?? ""}
        onClose={() => {
          close("pdfImport");
          setData({ pendingPdf: null });
        }}
        onImport={(image, width, height) => {
          close("pdfImport");
          openImageImport(image, "page.pdf", 0, 0, width, height);
        }}
        onImportVector={importPdfVectors}
        generateId={generateId}
      />
    </>
  );
}

const objects = (): DesignObject[] => useStore.getState().objects;
const setBed = (workspaceWidth: number, workspaceHeight: number) =>
  useStore.setState({ workspaceWidth, workspaceHeight });
const remember = (w: number, h: number) =>
  localStorage.setItem("kerf-last-bed", JSON.stringify({ w, h }));

const radio = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });
const why = () =>
  document.getElementById(screen.getByRole("radiogroup").getAttribute("aria-describedby")!)!;
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const importNow = () => press("Import");

/** At 254 DPI ten pixels are one millimetre. */
const openPicture = (widthMm: number, heightMm: number, data = "data:image/png;base64,AAAA") =>
  act(() =>
    openImageImport(data, "photo.png", widthMm * 10, heightMm * 10, undefined, undefined, 254)
  );

/** Position and size of the last object, to a millionth. */
const landed = () => {
  const { x, y, width, height } = objects()[objects().length - 1].transform;
  return [x, y, width, height].map((n) => Math.round(n * 1e6) / 1e6);
};

beforeEach(() => {
  localStorage.clear();
  _testResetJogAndBedState();
  h.openFile.mockReset();
  h.readText.mockReset();
  h.readBytes.mockReset();
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    statusMessage: null,
    openDialogs: new Set<string>(),
    dialogData: {
      svgContent: null,
      pendingImage: null,
      ditherPreviewObjectId: null,
      pendingPdf: null,
    },
    isDirty: false,
    layers: DEFAULT_LAYERS.map((l) => ({ ...l })),
    activeLayerIndex: 0,
    workspaceWidth: 500,
    workspaceHeight: 300,
    workspaceVerified: false,
    machineConnected: false,
    jobRunning: false,
    motionPending: false,
    machineState: "idle",
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({})) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,PAGE");
  render(<Windows />);
});

afterEach(async () => {
  cleanup();
  skipRest();
  useStore.setState({ jobRunning: false, openDialogs: new Set<string>() });
  await importsDone();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a picture", () => {
  it("lands with its middle on the bed's, in one undo step", () => {
    setBed(400, 415);
    remember(400, 415);
    openPicture(100, 80);
    expect(radio("Centre of the bed").checked).toBe(true);
    expect(why().textContent).toBe(`${ISNT} Centred on your machine's 400 × 415 mm bed.`);
    importNow();
    expect(landed()).toEqual([150, 167.5, 100, 80]);
    expect(useStore.getState().undoStack).toHaveLength(1);
    act(() => useStore.getState().undo());
    expect(objects()).toEqual([]);
  });

  it.each([
    ["the size of the bed", 400, 415, 400, 415, "The picture is the size of the bed."],
    ["the bed turned", 415, 400, 400, 415, "The picture is the size of the bed."],
    [
      "the size of the remembered bed",
      400,
      415,
      500,
      300,
      "The picture is the size of your machine's bed.",
    ],
  ])("%s lands in the corner", (_what, width, height, bedWidth, bedHeight, reason) => {
    setBed(bedWidth, bedHeight);
    remember(400, 415);
    openPicture(width, height);
    expect(radio("Corner of the bed").checked).toBe(true);
    expect(why().textContent).toBe(reason);
    importNow();
    expect(landed()).toEqual([0, 0, width, height]);
  });

  it("is centred on the remembered bed while another one is shown", () => {
    remember(400, 415);
    openPicture(100, 80);
    importNow();
    expect(landed()).toEqual([150, 167.5, 100, 80]);
  });

  it("does the other thing when it is chosen, both ways", () => {
    setBed(400, 415);
    openPicture(100, 80);
    fireEvent.click(radio("Corner of the bed"));
    importNow();
    expect(landed()).toEqual([0, 0, 100, 80]);

    openPicture(399, 414);
    fireEvent.click(radio("Centre of the bed"));
    importNow();
    expect(landed()).toEqual([0.5, 0.5, 399, 414]);
  });

  it("keeps its middle on the bed's when a DPI is typed", () => {
    setBed(400, 415);
    openPicture(100, 80);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "508" } });
    importNow();
    expect(landed()).toEqual([175, 187.5, 50, 40]);
  });

  it("is judged by the size the typed DPI gives it", () => {
    setBed(400, 415);
    openPicture(200, 207.5);
    expect(radio("Centre of the bed").checked).toBe(true);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "127" } });
    expect(radio("Corner of the bed").checked).toBe(true);
    importNow();
    expect(landed()).toEqual([0, 0, 400, 415]);
  });

  it("follows the bed while nothing is pressed, and centres on the bed at the press", () => {
    openPicture(400, 415);
    expect(why().textContent).toBe(`${ISNT} ${UNREAD}`);
    act(() => setBed(400, 415));
    expect(radio("Corner of the bed").checked).toBe(true);
    importNow();
    expect(landed()).toEqual([0, 0, 400, 415]);

    act(() => setBed(500, 300));
    openPicture(100, 80);
    act(() => setBed(400, 415));
    importNow();
    expect(landed()).toEqual([150, 167.5, 100, 80]);
  });

  it("keeps a pressed choice when the bed changes, for that picture only", () => {
    openPicture(400, 415);
    fireEvent.click(radio("Centre of the bed"));
    act(() => setBed(400, 415));
    expect(radio("Centre of the bed").checked).toBe(true);
    press("Cancel");
    expect(objects()).toEqual([]);
    openPicture(400, 415);
    expect(radio("Corner of the bed").checked).toBe(true);
  });

  describe("while a machine connects behind the window", () => {
    /** What a settings read with this bed leaves behind. */
    const connect = (width: number, height: number) =>
      act(() => {
        remember(width, height);
        useStore.setState({
          machineConnected: true,
          workspaceVerified: true,
          workspaceWidth: width,
          workspaceHeight: height,
        });
      });

    it("follows the machine's bed with a choice Kerf made", () => {
      openPicture(400, 415);
      expect(radio("Centre of the bed").checked).toBe(true);
      connect(400, 415);
      expect(radio("Corner of the bed").checked).toBe(true);
      importNow();
      expect(landed()).toEqual([0, 0, 400, 415]);
    });

    it("keeps a choice the person made", () => {
      openPicture(100, 80);
      fireEvent.click(radio("Corner of the bed"));
      connect(400, 415);
      expect(radio("Corner of the bed").checked).toBe(true);
      importNow();
      expect(landed()).toEqual([0, 0, 100, 80]);
    });

    it("drops the remembered bed for the machine's own, when that is the size shown", () => {
      remember(400, 415);
      openPicture(100, 80);
      expect(why().textContent).toBe(`${ISNT} Centred on your machine's 400 × 415 mm bed.`);
      // No number changes, only that the bed shown is now known to be the machine's.
      act(() => useStore.setState({ machineConnected: true, workspaceVerified: true }));
      expect(why().textContent).toBe(ISNT);
      importNow();
      expect(landed()).toEqual([200, 110, 100, 80]);
    });

    it("stops saying the bed is unread once it is confirmed at the size shown", () => {
      openPicture(100, 80);
      expect(why().textContent).toBe(`${ISNT} ${UNREAD}`);
      act(() => void machineConnection.confirmBedSize(500, 300));
      expect(why().textContent).toBe(`${ISNT} Centred on your machine's 500 × 300 mm bed.`);
    });
  });

  describe("past the bed", () => {
    const warning = () => screen.queryByText(/It comes in at full size\.$/)?.textContent ?? null;

    it("says how far it reaches in the place that is chosen", () => {
      setBed(400, 415);
      openPicture(600, 500);
      expect(warning()).toBe(
        "The picture reaches 500 mm across, past the 400 mm bed. The picture reaches 457.5 mm top to bottom, past the 415 mm bed. The picture sits off the edge of the bed. It comes in at full size."
      );
      fireEvent.click(radio("Corner of the bed"));
      expect(warning()).toBe(
        "The picture reaches 600 mm across, past the 400 mm bed. The picture reaches 500 mm top to bottom, past the 415 mm bed. It comes in at full size."
      );
    });

    it("is said of a bed-sized picture that is turned", () => {
      setBed(400, 415);
      openPicture(415, 400);
      expect(warning()).toBe(
        "The picture reaches 415 mm across, past the 400 mm bed. It comes in at full size."
      );
    });

    it("measures against the machine's remembered bed, not the one shown", () => {
      remember(400, 415);
      openPicture(450, 100);
      expect(warning()).toBe(
        "The picture reaches 425 mm across, past your machine's 400 mm bed. The picture sits off the edge of the bed. It comes in at full size."
      );
    });

    it("says nothing of a picture that fits, or is over by less than the words can show", () => {
      setBed(400, 415);
      openPicture(100, 80);
      expect(warning()).toBeNull();
      press("Cancel");
      openPicture(400.04, 415.04);
      expect(warning()).toBeNull();
      fireEvent.click(radio("Centre of the bed"));
      expect(warning()).toBeNull();
    });

    it("stands above the choice and the buttons, in a window of one height", () => {
      setBed(400, 415);
      openPicture(600, 500);
      const dialog = screen.getByRole("dialog");
      expect(dialog.style.height).toBe("720px");
      const footer = dialog.children[2];
      expect(footer.firstElementChild!.textContent).toBe(warning());
      expect(footer.children[1].contains(why())).toBe(true);
      // Small enough to fit, then too odd to have a size.
      for (const dpi of ["1200", "5"]) {
        fireEvent.change(screen.getByRole("spinbutton"), { target: { value: dpi } });
        expect(warning()).toBeNull();
        expect(footer.firstElementChild!.contains(why())).toBe(true);
        expect(dialog.style.height).toBe("720px");
      }
    });
  });

  it("keeps the same room for the reason, whatever is chosen, typed or said", () => {
    openPicture(100, 80);
    const reason = why();
    const footer = screen.getByRole("dialog").children[2];
    expect(footer.contains(reason)).toBe(true);
    expect(footer.contains(screen.getByRole("button", { name: "Import" }))).toBe(true);
    const box = screen.getByRole("spinbutton");
    const still = () => {
      expect(why()).toBe(reason);
      // Two lines of 15px. The third went to the trace box's row.
      expect(reason.style.minHeight).toBe("30px");
    };
    still();
    fireEvent.click(radio("Corner of the bed"));
    still();
    // No size, so nothing is said about it.
    fireEvent.change(box, { target: { value: "5" } });
    expect(reason.textContent).toBe("");
    still();
  });
});

describe("a picture from the menu, which has no window", () => {
  const PIXELS = { width: 300, height: 300 };
  class FakeImage {
    width = PIXELS.width;
    height = PIXELS.height;
    onload: (() => void) | null = null;
    set src(_v: string) {
      this.onload?.();
    }
  }
  const said = () => useStore.getState().consoleLines.map((l) => l.text);

  beforeEach(() => {
    vi.stubGlobal("Image", FakeImage);
    h.openFile.mockResolvedValue("/somewhere/photo.png");
    h.readBytes.mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    setBed(400, 415);
  });

  it("is centred, and the console says so", async () => {
    Object.assign(PIXELS, { width: 300, height: 300 });
    await fileOperations.importImage();
    expect(landed()).toEqual([187.3, 194.8, 25.4, 25.4]);
    expect(said()).toEqual([
      "Image imported: 300x300px → 25x25mm (300 DPI assumed). Centred on the bed.",
    ]);
  });

  it("the size of the bed goes to the corner, and the console says so", async () => {
    Object.assign(PIXELS, { width: 4724, height: 4902 });
    await fileOperations.importImage();
    expect(landed().slice(0, 2)).toEqual([0, 0]);
    expect(said()[0]).toMatch(/Placed at the corner of the bed\.$/);
  });

  it("names the machine's bed when it is not the one shown", async () => {
    Object.assign(PIXELS, { width: 300, height: 300 });
    setBed(500, 300);
    remember(400, 415);
    await fileOperations.importImage();
    expect(landed()).toEqual([187.3, 194.8, 25.4, 25.4]);
    expect(said()[0]).toMatch(/Centred on your machine's 400 × 415 mm bed\.$/);
  });
});

const PATH = 91;
const STROKE = 20;
const POINTS_PER_MM = 72 / 25.4;

/** A path from its corners in mm, measured up from the bottom left of the page. */
const path = (...rings: [number, number][][]) => [
  STROKE,
  [
    new Float32Array(
      rings.flatMap((ring) => [
        ...ring.flatMap(([x, y], i) => [i === 0 ? 0 : 1, x * POINTS_PER_MM, y * POINTS_PER_MM]),
        4,
      ])
    ),
  ],
];

const box = (x: number, y: number, right: number, top: number): [number, number][] => [
  [x, y],
  [right, y],
  [right, top],
  [x, top],
];

/** A page with a border along its edge, and whatever else is given. */
function pdfPage(widthMm: number, heightMm: number, ...more: unknown[]) {
  const width = widthMm * POINTS_PER_MM;
  const height = heightMm * POINTS_PER_MM;
  const args = [path(box(0, 0, widthMm, heightMm)), ...more];
  return {
    getViewport: ({ scale }: { scale: number }) => ({
      width: width * scale,
      height: height * scale,
      transform: [scale, 0, 0, -scale, 0, height * scale],
    }),
    getOperatorList: async () => ({ fnArray: args.map(() => PATH), argsArray: args }),
    render: () => ({ promise: Promise.resolve() }),
  };
}

type Page = ReturnType<typeof pdfPage>;

async function openPage(page: Page) {
  h.doc = { numPages: 1, getPage: () => Promise.resolve(page) };
  act(() => openPdfImport(new ArrayBuffer(4), "page.pdf"));
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Import" }).disabled).toBe(false)
  );
}

async function importLines(page: Page, place?: string) {
  await openPage(page);
  press("As lines");
  if (place) fireEvent.click(radio(place));
  const before = objects().length;
  importNow();
  await waitFor(() => expect(objects().length).toBeGreaterThan(before));
  return objects().slice(before);
}

async function importAsPicture(page: Page, place?: string) {
  await openPage(page);
  // The window keeps the way chosen last.
  press("As a picture");
  importNow();
  await screen.findByRole("radio", { name: "Corner of the bed" });
  if (place) fireEvent.click(radio(place));
  importNow();
  return objects()[objects().length - 1];
}

describe("a scanned page", () => {
  it("is asked for its place again, and the words say so before and after", async () => {
    setBed(400, 415);
    const page = pdfPage(210, 297);
    await openPage({ ...page, getOperatorList: async () => ({ fnArray: [], argsArray: [] }) });
    press("As lines");
    fireEvent.click(radio("As drawn"));
    expect(screen.getByRole("dialog").textContent).toContain(
      "A scanned page comes in as a picture, and you choose its layer and place in the next window."
    );
    importNow();
    await screen.findByRole("radio", { name: "Corner of the bed" });
    expect(useStore.getState().statusMessage).toBe(
      "This page has no lines, so it comes in as a picture. Choose its layer and place."
    );
    expect(radio("Centre of the bed").checked).toBe(true);
    expect(why().textContent).toContain("The picture isn't the size of the bed.");
    fireEvent.click(radio("Corner of the bed"));
    importNow();
    expect(landed().slice(0, 2)).toEqual([0, 0]);
  });
});

describe("a PDF page", () => {
  const INSIDE = path(box(10, 10, 30, 40), box(15, 15, 25, 35));
  /** A line that runs off the page, as artwork with a bleed does. */
  const OVERHANG = path(box(20, 20, 160, 30));

  it.each([
    ["a small page", 100, 80, [INSIDE], 150, 167.5],
    ["a small page with a line that runs off it", 100, 80, [OVERHANG], 150, 167.5],
    ["a page the size of the bed", 400, 415, [INSIDE], 0, 0],
    ["the same with a line that runs off it", 400, 415, [path(box(390, 20, 450, 30))], 0, 0],
  ])("%s covers the same place as lines and as a picture", async (_what, w, height, more, x, y) => {
    setBed(400, 415);
    const page = pdfPage(w, height, ...more);
    // The first path is the page's own edge.
    const [border] = await importLines(page);
    const picture = await importAsPicture(page);
    for (const { transform } of [border, picture]) {
      expect(Math.abs(transform.x - x)).toBeLessThan(0.1);
      expect(Math.abs(transform.y - y)).toBeLessThan(0.1);
      expect(Math.abs(transform.width - w)).toBeLessThan(0.1);
      expect(Math.abs(transform.height - height)).toBeLessThan(0.1);
    }
  });

  it("covers the same place both ways when the other place is chosen", async () => {
    setBed(400, 415);
    const page = pdfPage(100, 80, INSIDE);
    const [border] = await importLines(page, "As drawn");
    const picture = await importAsPicture(page, "Corner of the bed");
    expect(border.transform.x).toBeCloseTo(0, 3);
    expect(border.transform.y).toBeCloseTo(0, 3);
    expect([picture.transform.x, picture.transform.y]).toEqual([0, 0]);
  });

  /** Everything but the ids, which are new each time. */
  const withoutIds = (list: DesignObject[]): unknown[] =>
    list.map(({ id: _id, children, ...rest }) => ({
      ...rest,
      children: children && withoutIds(children),
    }));

  it.each([
    ["the bed in use", 400, 415],
    ["the remembered bed", 500, 300],
  ])("the size of %s goes in as lines just as it was read", async (_what, bedWidth, bedHeight) => {
    setBed(bedWidth, bedHeight);
    remember(400, 415);
    // Not the bed's exact size, so that centring it would show.
    const page = pdfPage(399, 414, INSIDE);
    const lines = await importLines(page);
    const read = await extractVectorPaths(
      page,
      page.getViewport({ scale: 1 }).transform,
      () => "",
      1
    );
    expect(read).toHaveLength(2);
    expect(withoutIds(lines)).toEqual(withoutIds(read));
  });

  it("moves a small page's lines as one, and changes nothing else", async () => {
    setBed(400, 415);
    const page = pdfPage(100, 80, INSIDE);
    const lines = await importLines(page);
    const read = await extractVectorPaths(
      page,
      page.getViewport({ scale: 1 }).transform,
      () => "",
      1
    );
    lines.forEach((line, i) => {
      expect(line.transform.x - read[i].transform.x).toBeCloseTo(150, 6);
      expect(line.transform.y - read[i].transform.y).toBeCloseTo(167.5, 6);
      expect(line.transform.width).toBeCloseTo(read[i].transform.width, 6);
      expect(line.transform.height).toBeCloseTo(read[i].transform.height, 6);
    });
    // A shape with a hole: its parts are local to the group and stay as they were.
    expect(lines[1].type).toBe("group");
    expect(withoutIds(lines[1].children!)).toEqual(withoutIds(read[1].children!));
    expect(useStore.getState().undoStack).toHaveLength(1);
  });
});

describe.each([
  ["Import DXF...", () => fileOperations.importDxf()],
  ["Open...", () => fileOperations.openProject()],
])("a DXF through %s", (_door, choose) => {
  beforeEach(() => {
    h.openFile.mockResolvedValue("/somewhere/card.dxf");
    h.readText.mockResolvedValue(CARD_DXF);
  });

  it("opens the window with both choices, and brings in nothing until the press", async () => {
    await choose();
    await screen.findByRole("dialog", { name: "Import DXF" });
    expect(objects()).toEqual([]);
    expect(radio("As drawn")).toBeTruthy();
    expect(radio("Centre of the bed")).toBeTruthy();

    press("Import with Layers");
    expect(objects().length).toBeGreaterThan(0);
    expect(useStore.getState().undoStack).toHaveLength(1);
    act(() => useStore.getState().undo());
    expect(objects()).toEqual([]);
    expect(getRecentFiles()).toEqual([]);
  });

  it("brings in nothing when it is cancelled", async () => {
    await choose();
    await screen.findByRole("dialog", { name: "Import DXF" });
    press("Cancel");
    expect(objects()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is refused while a job runs", async () => {
    useStore.setState({ jobRunning: true });
    await choose();
    await waitFor(() =>
      expect(useStore.getState().statusMessage).toMatch(/can't import while the machine is running/)
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useStore.getState().openDialogs.size).toBe(0);
    expect(objects()).toEqual([]);
  });

  it("holds a dropped file back until its window has closed", async () => {
    await choose();
    await screen.findByRole("dialog", { name: "Import DXF" });
    act(() => handleFileDrop([new File([CARD_SVG], "later.svg")] as unknown as FileList));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(useStore.getState().dialogData.svgContent).toBe(CARD_DXF);
    press("Cancel");
    await screen.findByRole("dialog", { name: "Import later.svg" }, { timeout: 4000 });
  });
});
