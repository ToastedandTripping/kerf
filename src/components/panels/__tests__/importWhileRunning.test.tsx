/**
 * No import window opens over STOP, and a drop while the machine is busy
 * imports nothing until the machine stops.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

vi.mock("../../../app/App", () => ({
  openSvgImport: vi.fn(),
  openImageImport: vi.fn(),
  openPdfImport: vi.fn(),
}));

// The PDF window never gets as far as pdf.js while refused; idle, it may wait forever.
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: vi.fn(() => ({
    promise: new Promise(() => {}),
    destroy: () => Promise.resolve(),
  })),
}));

import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";
import { openSvgImport, openImageImport, openPdfImport } from "../../../app/App";
import { useStore } from "../../../app/store";
import { droppedName, forgetDropped, handleFileDrop } from "../../../lib/fileDrop";
import { importsDone, skipRest } from "../../../lib/importQueue";
import { CARD_SVG } from "../../../lib/fileOps/__tests__/importFixtures";
import { SvgImportDialog } from "../SvgImportDialog";
import { ImageImportDialog } from "../ImageImportDialog";
import { PdfImportDialog } from "../PdfImportDialog";

const IDLE = { jobRunning: false, motionPending: false, machineState: "idle" as const };

const BUSY = [
  ["a job", { jobRunning: true }],
  ["a motion in flight", { motionPending: true }],
  ["run", { machineState: "run" as const }],
  ["hold", { machineState: "hold" as const }],
  ["door", { machineState: "door" as const }],
] as const;

const DXF = [
  ["0", "SECTION"],
  ["2", "ENTITIES"],
  ["0", "LINE"],
  ["10", "0"],
  ["20", "0"],
  ["11", "10"],
  ["21", "10"],
  ["0", "ENDSEC"],
  ["0", "EOF"],
]
  .map((pair) => pair.join("\n"))
  .join("\n");

const FILES = [
  ["card.svg", CARD_SVG],
  ["part.dxf", DXF],
  ["photo.png", "png"],
  ["sheet.pdf", "%PDF"],
] as const;

const drop = (name: string, body: string) => {
  const files = [new File([body], name)];
  handleFileDrop(files as unknown as FileList);
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const WAITING = "1 file is waiting for the machine to stop.";

const refusal = (name: string) =>
  `Kerf can't import while the machine is running. Drop ${name} again when it stops.`;

const closed = (name: string) =>
  `Kerf closed the import window because the machine is running. Drop ${name} again when it stops.`;

class FakeImage {
  width = 4;
  height = 4;
  onload: (() => void) | null = null;
  set src(_v: string) {
    queueMicrotask(() => this.onload?.());
  }
}

beforeEach(() => {
  vi.stubGlobal("Image", FakeImage);
  vi.clearAllMocks();
  useStore.setState({
    ...IDLE,
    objects: [],
    consoleLines: [],
    statusMessage: null,
    openDialogs: new Set<string>(),
  });
});

afterEach(async () => {
  cleanup();
  // No file and no timer is left over for the next test.
  skipRest();
  useStore.setState({ ...IDLE, openDialogs: new Set<string>() });
  await importsDone();
  forgetDropped(CARD_SVG);
  vi.unstubAllGlobals();
});

const consoleText = () => useStore.getState().consoleLines.map((l) => l.text);
const openers = () => [openSvgImport, openImageImport, openPdfImport];

describe.each(BUSY)("a drop during %s", (_state, busy) => {
  it.each(FILES)("%s opens nothing and adds nothing", async (name, body) => {
    useStore.setState(busy);
    drop(name, body);
    await settle();
    for (const opener of openers()) expect(opener).not.toHaveBeenCalled();
    expect(useStore.getState().objects).toEqual([]);
    expect(consoleText()).toEqual([WAITING]);
    expect(useStore.getState().statusMessage).toBe(WAITING);
  });
});

describe("when idle", () => {
  // A first dynamic import can be slow on a loaded computer.
  const SLOW = { timeout: 4000 };

  it.each([
    ["card.svg", CARD_SVG, openSvgImport],
    ["part.dxf", DXF, openSvgImport],
    ["photo.png", "png", openImageImport],
    ["sheet.pdf", "%PDF", openPdfImport],
  ])("%s goes where it did before", async (name, body, opener) => {
    drop(name, body);
    await vi.waitFor(() => expect(opener).toHaveBeenCalledTimes(1), SLOW);
  });

  it("a dropped DXF opens the window and adds nothing by itself", async () => {
    drop("part.dxf", DXF);
    await vi.waitFor(() => expect(openSvgImport).toHaveBeenCalledWith(DXF), SLOW);
    await settle();
    expect(useStore.getState().objects).toEqual([]);
  });

  it("names a dropped drawing in the status line once it is imported", async () => {
    drop("part.dxf", DXF);
    await vi.waitFor(() => expect(droppedName(DXF)).toBe("part.dxf"), SLOW);
    // The drop's own call lands later: wait, or the next test counts it.
    await vi.waitFor(() => expect(openSvgImport).toHaveBeenCalledTimes(1), SLOW);
    render(<SvgImportDialog open svgContent={DXF} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Import with Layers" }));
    expect(useStore.getState().statusMessage).toBe("Imported part.dxf -- 1 object");
  });
});

describe("several files at once", () => {
  const dropAll = (...names: string[]) =>
    handleFileDrop(names.map((name) => new File([CARD_SVG], name)) as unknown as FileList);

  it("names a file of a kind it cannot read, and takes the other", async () => {
    dropAll("notes.txt", "a.svg");
    await vi.waitFor(() => expect(openSvgImport).toHaveBeenCalledTimes(1), { timeout: 4000 });
    await settle();
    expect(openImageImport).not.toHaveBeenCalled();
    const message = "Left out: notes.txt. Kerf can't read that kind of file.";
    expect(consoleText()).toEqual([message]);
    expect(useStore.getState().statusMessage).toBe(message);
  });

  it("says nothing was taken when nothing could be", () => {
    dropAll("a.txt", "b.doc");
    expect(consoleText()).toEqual(["Nothing was imported. Kerf can't read a.txt, b.doc."]);
  });

  it("while busy, says how many are waiting", () => {
    useStore.setState({ jobRunning: true });
    dropAll("a.svg", "b.svg");
    expect(consoleText()).toEqual(["2 files are waiting for the machine to stop."]);
  });
});

/** Each window as App mounts it: open while the store says so. */
const WINDOWS = [
  [
    "svgImport",
    "the file",
    (open: boolean, onClose: () => void) => (
      <SvgImportDialog open={open} svgContent={CARD_SVG} onClose={onClose} />
    ),
  ],
  [
    "imageImport",
    "photo.png",
    (open: boolean, onClose: () => void) => (
      <ImageImportDialog
        open={open}
        imageData="data:image/png;base64,AAAA"
        fileName="photo.png"
        imageWidth={4}
        imageHeight={4}
        onClose={onClose}
        onImported={() => {}}
      />
    ),
  ],
  [
    "pdfImport",
    "sheet.pdf",
    (open: boolean, onClose: () => void) => (
      <PdfImportDialog
        open={open}
        pdfData={new ArrayBuffer(4)}
        fileName="sheet.pdf"
        onClose={onClose}
        onImport={() => {}}
      />
    ),
  ],
] as const;

describe.each(WINDOWS)("the %s window", (dialog, named, element) => {
  function Host({ onClose }: { onClose: () => void }) {
    const open = useStore((s) => s.openDialogs.has(dialog));
    return element(open, () => {
      onClose();
      useStore.getState().closeDialog(dialog);
    });
  }

  it.each(BUSY)("refuses to open during %s, and closes itself", (_state, busy) => {
    useStore.setState(busy);
    useStore.getState().openDialog(dialog);
    const onClose = vi.fn();
    render(<Host onClose={onClose} />);
    expect(document.querySelector("[aria-modal]")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useStore.getState().openDialogs.has(dialog)).toBe(false);
    expect(consoleText()).toEqual([refusal(named)]);
    expect(useStore.getState().statusMessage).toBe(refusal(named));

    // It does not turn up when the machine stops.
    act(() => useStore.setState(IDLE));
    expect(document.querySelector("[aria-modal]")).toBeNull();
  });

  it.each(BUSY)("closes itself, and says so, when %s starts", (_state, busy) => {
    useStore.getState().openDialog(dialog);
    const onClose = vi.fn();
    render(<Host onClose={onClose} />);
    expect(screen.getByRole("dialog").getAttribute("aria-modal")).toBe("true");

    act(() => useStore.setState(busy));
    expect(document.querySelector("[aria-modal]")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useStore.getState().openDialogs.has(dialog)).toBe(false);
    expect(consoleText()).toEqual([closed(named)]);

    act(() => useStore.setState(IDLE));
    expect(document.querySelector("[aria-modal]")).toBeNull();
  });

  it("paints nothing over a busy machine, even before it is closed", () => {
    render(element(true, vi.fn()));
    act(() => useStore.setState({ jobRunning: true }));
    expect(document.querySelector("[aria-modal]")).toBeNull();
  });

  it("asks again on the next opening", () => {
    render(<Host onClose={() => {}} />);
    act(() => useStore.getState().openDialog(dialog));
    expect(screen.getByRole("dialog")).toBeTruthy();
    act(() => useStore.getState().closeDialog(dialog));
    act(() => useStore.setState({ jobRunning: true }));
    act(() => useStore.getState().openDialog(dialog));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
