/**
 * Every dropped file gets its own window, in order, and never two at once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

// The doors App opens, without the rest of App.
vi.mock("../../app/App", async () => {
  const { useStore } = await import("../../app/store");
  return {
    openSvgImport: (svgContent: string) => {
      useStore.getState().setDialogData({ svgContent });
      useStore.getState().openDialog("svgImport");
    },
    openImageImport: (data: string, name: string, width: number, height: number) => {
      useStore.getState().setDialogData({ pendingImage: { data, name, width, height } });
      useStore.getState().openDialog("imageImport");
    },
    openPdfImport: vi.fn(),
  };
});

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useStore } from "../../app/store";
import { DEFAULT_LAYERS } from "../../app/types";
import { ImageImportDialog } from "../../components/panels/ImageImportDialog";
import { SvgImportDialog } from "../../components/panels/SvgImportDialog";
import { handleFileDrop } from "../fileDrop";
import { CARD_DXF, svgPage } from "../fileOps/__tests__/importFixtures";
import { importsDone, skipRest } from "../importQueue";

const IDLE = { jobRunning: false, motionPending: false, machineState: "idle" as const };
/** Longer than the queue's own pause, for "nothing more happens". */
const LONG = 500;
const SLOW = { timeout: 4000 };

/** The import windows as App mounts them, with a stand-in for Trace. */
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
        onClose={() => {
          close("imageImport");
          setData({ pendingImage: null });
        }}
        onImported={(autoTrace) => {
          if (autoTrace) setTimeout(() => useStore.getState().openDialog("trace"), 100);
        }}
      />
      {open.has("trace") && <div role="dialog" aria-modal="true" aria-label="Trace" />}
    </>
  );
}

let decodes = true;
class FakeImage {
  width = 300;
  height = 300;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_v: string) {
    queueMicrotask(() => (decodes ? this.onload?.() : this.onerror?.()));
  }
}

/** One 20 mm square, `x` mm from the left. */
const square = (x: number) =>
  svgPage(
    400,
    100,
    `<g id="cut" fill="none" stroke="#ff0000"><path d="M${x} 10H${x + 20}V30H${x}Z"/></g>`
  );

const drop = (...files: [name: string, body: string][]) =>
  act(() => {
    handleFileDrop(files.map(([name, body]) => new File([body], name)) as unknown as FileList);
  });
const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const dialogs = () => screen.queryAllByRole("dialog");
const titled = (name: string) => screen.findByRole("dialog", { name }, SLOW);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const count = () => useStore.getState().objects.length;
const consoleText = () => useStore.getState().consoleLines.map((l) => l.text);

beforeEach(() => {
  decodes = true;
  vi.stubGlobal("Image", FakeImage);
  useStore.setState({
    ...IDLE,
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    consoleLines: [],
    statusMessage: null,
    openDialogs: new Set<string>(),
    layers: DEFAULT_LAYERS.map((l) => ({ ...l })),
    activeLayerIndex: 1,
    workspaceWidth: 500,
    workspaceHeight: 300,
  });
  render(<Windows />);
});

afterEach(async () => {
  cleanup();
  skipRest();
  useStore.setState({ ...IDLE, openDialogs: new Set<string>() });
  await importsDone();
  vi.unstubAllGlobals();
});

describe("several files in one drop", () => {
  it("opens one window for each, in order, and imports them all", async () => {
    drop(["front.svg", square(10)], ["middle.dxf", CARD_DXF], ["back.svg", square(200)]);
    const titles: string[] = [];
    let before = 0;
    for (let i = 0; i < 3; i++) {
      const dialog = await screen.findByRole("dialog", {}, SLOW);
      titles.push(document.getElementById(dialog.getAttribute("aria-labelledby")!)!.textContent!);
      press("Import with Layers");
      expect(count()).toBeGreaterThan(before);
      before = count();
      expect(dialogs()).toEqual([]);
    }
    expect(titles).toEqual([
      "Import SVG, file 1 of 3: front.svg",
      "Import DXF, file 2 of 3: middle.dxf",
      "Import SVG, file 3 of 3: back.svg",
    ]);
    await wait(LONG);
    expect(dialogs()).toEqual([]);
  });

  it("Skip file skips that file only", async () => {
    drop(["a.svg", square(10)], ["b.svg", square(50)], ["c.svg", square(90)]);
    await titled("Import SVG, file 1 of 3: a.svg");
    press("Import with Layers");
    await titled("Import SVG, file 2 of 3: b.svg");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    press("Skip file");
    await titled("Import SVG, file 3 of 3: c.svg");
    press("Import with Layers");
    expect(count()).toBe(2);
  });

  it("Skip the rest keeps the window and drops the files behind it", async () => {
    drop(["a.svg", square(10)], ["b.svg", square(50)], ["c.svg", square(90)]);
    await titled("Import SVG, file 1 of 3: a.svg");
    press("Skip the rest");
    await titled("Import a.svg");
    expect(screen.queryByRole("button", { name: "Skip the rest" })).toBeNull();
    // Alone again, so the button says Cancel.
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    press("Import with Layers");
    await wait(LONG);
    expect(dialogs()).toEqual([]);
    expect(count()).toBe(1);
  });

  it.each([
    ["a.svg", square(10), "Import SVG, file 1 of 2: a.svg", "Import with Layers"],
    ["a.png", "png", "Import Image, file 1 of 2: a.png", "Import"],
  ])("Skip the rest sits outside the button row of %s", async (name, body, title, main) => {
    drop([name, body], ["b.svg", square(50)]);
    const dialog = await titled(title);
    const skip = screen.getByRole("button", { name: "Skip the rest" });
    const row = screen.getByRole("button", { name: main }).parentElement!;
    expect(row.contains(screen.getByRole("button", { name: "Skip file" }))).toBe(true);
    expect(row.contains(skip)).toBe(false);
    // Last in the window, so that opening never puts focus on it.
    expect(dialog.lastElementChild).toBe(skip);
  });

  it("a second drop joins the end", async () => {
    drop(["a.svg", square(10)]);
    await titled("Import a.svg");
    drop(["b.svg", square(50)]);
    await titled("Import SVG, file 1 of 2: a.svg");
    press("Import with Layers");
    await titled("Import SVG, file 2 of 2: b.svg");
  });

  it("waits for the Trace window a picture opens, and never shows two", async () => {
    let most = 0;
    const unsubscribe = useStore.subscribe((s) => {
      most = Math.max(most, s.openDialogs.size);
    });
    drop(["photo.png", "png"], ["b.svg", square(50)]);
    await titled("Import Image, file 1 of 2: photo.png");
    press("Import");
    await titled("Trace");
    await wait(LONG);
    expect(dialogs()).toHaveLength(1);
    act(() => useStore.getState().closeDialog("trace"));
    await titled("Import SVG, file 2 of 2: b.svg");
    unsubscribe();
    expect(most).toBe(1);
  });

  it("goes on past a picture that cannot be read", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    decodes = false;
    drop(["photo.png", "png"], ["b.svg", square(50)]);
    await titled("Import SVG, file 2 of 2: b.svg");
    expect(consoleText()).toContain("Couldn't read photo.png. The image may be damaged.");
    quiet.mockRestore();
  });

  it.each(["empty.svg", "empty.dxf"])("shows %s as damaged, and goes on past it", async (name) => {
    drop([name, ""], ["b.svg", square(50)], ["c.png", "png"]);
    await screen.findByRole("dialog", { name: new RegExp(`file 1 of 3: ${name}$`) }, SLOW);
    expect(screen.getByRole("alert").textContent).toContain("This file is damaged");
    press("Skip file");
    await titled("Import SVG, file 2 of 3: b.svg");
    press("Import with Layers");
    await titled("Import Image, file 3 of 3: c.png");
    expect(count()).toBe(1);
  });
});

describe("while the machine is busy", () => {
  it("opens nothing, and takes the files up again when it stops", async () => {
    useStore.setState({ jobRunning: true });
    drop(["a.svg", square(10)], ["b.svg", square(50)]);
    expect(consoleText()).toEqual(["2 files are waiting for the machine to stop."]);
    await wait(LONG);
    expect(dialogs()).toEqual([]);
    act(() => useStore.setState(IDLE));
    await titled("Import SVG, file 1 of 2: a.svg");
  });

  it("closes the window on screen by name, and keeps the next file for later", async () => {
    drop(["a.svg", square(10)], ["b.svg", square(50)]);
    await titled("Import SVG, file 1 of 2: a.svg");
    act(() => useStore.setState({ motionPending: true }));
    await wait(LONG);
    expect(dialogs()).toEqual([]);
    expect(consoleText()).toEqual([
      "Kerf closed the import window because the machine is running. Drop a.svg again when it stops.",
      "1 file is waiting for the machine to stop.",
    ]);
    act(() => useStore.setState(IDLE));
    await titled("Import SVG, file 2 of 2: b.svg");
  });
});

describe("the closing message", () => {
  const importBoth = async (first: string, second: string) => {
    drop(["a.svg", first], ["b.svg", second]);
    await titled("Import SVG, file 1 of 2: a.svg");
    press("Import with Layers");
    await titled("Import SVG, file 2 of 2: b.svg");
    press("Import with Layers");
    await act(importsDone);
    return consoleText().filter((line) => line.startsWith("Imported"));
  };

  it("says when files lie on top of each other", async () => {
    expect(await importBoth(square(10), square(25))).toEqual([
      "Imported 2 files. Some of them lie on top of each other, so move them apart before you generate.",
    ]);
  });

  it("does not say so when they lie apart", async () => {
    expect(await importBoth(square(10), square(50))).toEqual(["Imported 2 files."]);
  });
});
