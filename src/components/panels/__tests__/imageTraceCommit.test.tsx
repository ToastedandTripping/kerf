/**
 * The trace dialog's commit path: Cancel really cancels, a late or empty result
 * adds nothing, and the settings survive a close. The dialog is driven the way
 * App drives it, always mounted and told whether it is open.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { DesignObject } from "../../../app/types";
import { ImageTraceDialog } from "../ImageTraceDialog";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

interface Call {
  params: Record<string, unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}
let calls: Call[];

const NS = 'xmlns="http://www.w3.org/2000/svg"';

function traced(over: Record<string, unknown> = {}) {
  return {
    svg: `<svg ${NS}><path d="M0 0 L10 0 L10 10 Z" fill="#000000" transform="translate(1,2)"/></svg>`,
    pathCount: 1,
    widthPx: 100,
    heightPx: 50,
    ...over,
  };
}
const EMPTY = traced({ svg: `<svg ${NS}></svg>`, pathCount: 0 });
const CHANGED = "The picture changed while it was being traced, so nothing was added.";

const PICTURE: DesignObject = {
  id: "pic",
  type: "image",
  name: "logo.png",
  transform: { x: 10, y: 20, width: 100, height: 50, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#e24a4a",
  strokeWidth: 1,
  opacity: 1,
  imageData: "data:image/png;base64,AAAA",
};

function Harness() {
  const open = useStore((s) => s.openDialogs.has("trace"));
  return <ImageTraceDialog open={open} onClose={() => useStore.getState().closeDialog("trace")} />;
}

const state = () => useStore.getState();
const picture = () => state().objects.find((o) => o.id === "pic");
const openTrace = () => act(() => state().openDialog("trace"));

/** Lets the debounced preview fire, then answers it. */
async function preview(result: unknown = traced()) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  await act(async () => calls[calls.length - 1].resolve(result));
}

/** Presses Trace to Canvas and hands back the engine call it made. */
function commit(): Call {
  const before = calls.length;
  fireEvent.click(screen.getByText("Trace to Canvas"));
  expect(calls.length).toBe(before + 1);
  return calls[before];
}

const commitButton = () => screen.getByText("Trace to Canvas").closest("button")!;
const cancel = () => fireEvent.click(screen.getByText("Cancel"));

function slider(label: string): HTMLInputElement {
  return screen.getByText(label).parentElement!.querySelector("input")!;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  calls = [];
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(
    (_cmd: string, args: { params: Record<string, unknown> }) =>
      new Promise((resolve, reject) => calls.push({ params: args.params, resolve, reject }))
  );
  useStore.setState({
    objects: [PICTURE],
    objectsById: new Map([[PICTURE.id, PICTURE]]),
    selectedIds: [PICTURE.id],
    selectedSet: new Set([PICTURE.id]),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    layers: DEFAULT_LAYERS,
    activeLayerIndex: 0,
    openDialogs: new Set(["trace"]),
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Cancel", () => {
  const ways: Array<[string, () => void]> = [
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
    ["the backdrop", () => fireEvent.click(screen.getByRole("dialog").previousElementSibling!)],
    ["Cancel", cancel],
  ];

  it.each(ways)("adds nothing when the dialog is left by %s", async (_name, leave) => {
    render(<Harness />);
    await preview();
    const run = commit();
    leave();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => run.resolve(traced()));
    expect(state().objects).toEqual([PICTURE]);
    expect(state().undoStack).toHaveLength(0);
  });

  it("keeps an old run's failure to itself after a reopen", async () => {
    render(<Harness />);
    await preview();
    const old = commit();
    cancel();
    openTrace();
    await preview();
    await act(async () => old.reject("the old run failed"));
    expect(screen.queryByText("the old run failed")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(commitButton().disabled).toBe(false);
  });

  it("leaves a newer run alone when the old one answers first", async () => {
    render(<Harness />);
    await preview();
    const old = commit();
    cancel();
    openTrace();
    await preview();
    commit();
    await act(async () => old.resolve(traced()));
    expect(state().objects).toEqual([PICTURE]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Tracing...")).toBeTruthy();
  });

  it("adds exactly one trace when the old run answers last", async () => {
    render(<Harness />);
    await preview();
    const old = commit();
    cancel();
    openTrace();
    await preview();
    const current = commit();
    await act(async () => current.resolve(traced()));
    await act(async () => old.resolve(traced()));
    expect(state().objects).toHaveLength(2);
    expect(state().undoStack).toHaveLength(1);
  });

  it("drops the result when the picture was deleted during the run", async () => {
    render(<Harness />);
    await preview();
    const run = commit();
    act(() => state().removeObjects(["pic"]));
    await act(async () => run.resolve(traced()));
    expect(state().objects).toEqual([]);
    expect(state().undoStack).toHaveLength(0);
  });

  it("drops the result when the project was replaced during the run", async () => {
    render(<Harness />);
    await preview();
    const run = commit();
    // The same file opened again: the same picture id, a different project.
    act(() => {
      state().loadProject(state().toProject());
    });
    await act(async () => run.resolve(traced()));
    expect(state().objects).toHaveLength(1);
    expect(picture()?.traced).toBeUndefined();
    // Nor is anything said about a picture of a project that is no longer open.
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(state().undoStack).toHaveLength(0);
  });
});

describe("a picture that changes during the run", () => {
  const at = PICTURE.transform;
  const changes: Array<[string, Partial<DesignObject>]> = [
    ["moved", { transform: { ...at, x: 11 } }],
    ["resized", { transform: { ...at, width: 101 } }],
    ["rotated", { transform: { ...at, rotation: 90 } }],
    ["flipped", { transform: { ...at, scaleX: -1 } }],
    ["given another source", { imageData: "data:image/png;base64,BBBB" }],
  ];

  it.each(changes)("is not traced once it has been %s", async (_name, change) => {
    render(<Harness />);
    await preview();
    const run = commit();
    act(() => state().updateObject("pic", change));
    await act(async () => run.resolve(traced()));
    expect(state().objects).toHaveLength(1);
    expect(picture()?.traced).toBeUndefined();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText(CHANGED)).toBeTruthy();
    expect(commitButton().disabled).toBe(false);
  });

  it("is not traced after an undo mid-run", async () => {
    act(() => {
      state().withUndo("move", () => state().updateObject("pic", { transform: { ...at, x: 60 } }));
    });
    render(<Harness />);
    await preview();
    const run = commit();
    act(() => state().undo());
    await act(async () => run.resolve(traced()));
    expect(picture()?.transform.x).toBe(10);
    expect(state().objects).toHaveLength(1);
    expect(state().undoStack).toHaveLength(0);
    expect(screen.getByText(CHANGED)).toBeTruthy();
  });

  it("is not traced after an undo renumbers the layers mid-run", async () => {
    act(() => state().reorderLayers(DEFAULT_LAYERS[0].index, DEFAULT_LAYERS[2].index));
    render(<Harness />);
    await preview();
    const run = commit();
    act(() => state().undo());
    await act(async () => run.resolve(traced()));
    expect(state().objects).toHaveLength(1);
    expect(state().undoStack).toHaveLength(0);
    expect(screen.getByText(CHANGED)).toBeTruthy();
  });

  it("is still traced when nothing about its placement or source changed", async () => {
    render(<Harness />);
    await preview();
    const run = commit();
    act(() => state().updateObject("pic", { locked: true }));
    await act(async () => run.resolve(traced()));
    expect(state().objects).toHaveLength(2);
  });
});

describe("while a trace runs", () => {
  const unavailable = (c: Element) => c.matches("[disabled], fieldset[disabled] *");

  it("leaves only Cancel available, with focus on it, and keeps the settings", async () => {
    render(<Harness />);
    await preview(traced({ hint: "lightOnTransparent" }));
    fireEvent.click(screen.getByText(/Advanced/));
    const dialog = screen.getByRole("dialog");
    const controls = () => Array.from(dialog.querySelectorAll("button, input, select"));
    const held = () => dialog.querySelector("fieldset")!.style.opacity;
    const words = "Tracing the full picture. This can take a while.";
    expect(held()).toBe("1");
    expect(screen.queryByText(words)).toBeNull();
    const run = commit();
    const cancelButton = screen.getByText("Cancel");
    expect(held()).toBe("0.4");
    expect(screen.getByText(words)).toBeTruthy();
    expect(controls().filter((c) => !unavailable(c))).toEqual([cancelButton]);
    expect(document.activeElement).toBe(cancelButton);
    await act(async () => run.resolve(EMPTY));
    expect(held()).toBe("1");
    expect(screen.queryByText(words)).toBeNull();
    expect(unavailable(slider("Threshold"))).toBe(false);
    expect(slider("Threshold").value).toBe("128");
    expect(document.activeElement).toBe(commitButton());
  });
});

describe("keys held on Cancel", () => {
  it("refuses a held Enter and nothing else", async () => {
    // jsdom's offsetParent is always null, which would have the focus trap
    // swallow every Tab itself.
    const laidOut = vi
      .spyOn(HTMLElement.prototype, "offsetParent", "get")
      .mockReturnValue(document.body);
    render(<Harness />);
    await preview();
    const button = screen.getByText("Cancel");
    const held = (key: string) => fireEvent.keyDown(button, { key, repeat: true });
    expect(held("Enter")).toBe(false);
    expect(held("Tab")).toBe(true);
    expect(held("ArrowDown")).toBe(true);
    expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(true);
    laidOut.mockRestore();
  });
});

describe("what stays in view", () => {
  // jsdom lays nothing out, so this holds the structure that does the work: one
  // part scrolls, and the message and the buttons are not in it.
  it("keeps the light-artwork message and both buttons out of the scrolling part", async () => {
    render(<Harness />);
    await preview(traced({ hint: "lightOnTransparent" }));
    const body = screen.getByTestId("trace-body");
    const message = screen.getByText("This is light artwork on a see-through background.");
    const offerButton = screen.getByRole("button", { name: "Trace its shape" });
    expect(body.style.overflow).toBe("auto");
    expect(screen.getByRole("dialog").style.overflow).toBe("hidden");
    expect(body.contains(screen.getByText("Threshold"))).toBe(true);
    for (const pinned of [message, offerButton, screen.getByText("Cancel"), commitButton()]) {
      expect(body.contains(pinned)).toBe(false);
    }
    const picture = screen.getByAltText("Trace preview");
    expect(message.compareDocumentPosition(picture) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it("opens with focus on the first preset, not on a message left from before", async () => {
    render(<Harness />);
    await preview(traced({ hint: "lightOnTransparent" }));
    cancel();
    openTrace();
    expect(document.activeElement).toBe(screen.getByText("Auto"));
  });
});

describe("what Trace its shape set", () => {
  const OTHER: DesignObject = { ...PICTURE, id: "two", name: "two.png" };
  const box = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
  const takeOffer = () => fireEvent.click(screen.getByRole("button", { name: "Trace its shape" }));

  beforeEach(() => {
    useStore.setState({ objects: [PICTURE, OTHER] });
  });

  /** Ticks Invert, then takes the offer for the first picture. */
  async function offered() {
    render(<Harness />);
    await preview();
    fireEvent.click(box("Invert"));
    await preview(traced({ hint: "lightOnTransparent" }));
    takeOffer();
    await preview();
  }

  function reopenOn(id: string) {
    cancel();
    act(() => state().setSelectedIds([id]));
    openTrace();
  }

  it("stays for the same picture and is put back for another", async () => {
    await offered();
    reopenOn("pic");
    expect(box("Trace transparency").checked).toBe(true);
    expect(box("Invert").checked).toBe(false);
    await preview();
    reopenOn("two");
    expect(box("Trace transparency").checked).toBe(false);
    expect(box("Invert").checked).toBe(true);
    await preview();
    expect(calls[calls.length - 1].params).toMatchObject({
      traceTransparency: false,
      invert: true,
    });
  });

  it("leaves alone the boxes the person changed afterwards", async () => {
    await offered();
    fireEvent.click(box("Trace transparency"));
    fireEvent.click(box("Trace transparency"));
    fireEvent.click(box("Invert"));
    fireEvent.click(box("Invert"));
    await preview();
    reopenOn("two");
    expect(box("Trace transparency").checked).toBe(true);
    expect(box("Invert").checked).toBe(false);
  });

  it("keeps a box the person ticked without being offered it", async () => {
    render(<Harness />);
    await preview();
    fireEvent.click(box("Trace transparency"));
    await preview();
    reopenOn("two");
    expect(box("Trace transparency").checked).toBe(true);
  });
});

describe("what a commit leaves behind", () => {
  it("leaves the picture itself in view and where it was: the notice asks, nothing hides by itself", async () => {
    render(<Harness />);
    await preview();
    const run = commit();
    await act(async () => run.resolve(traced()));
    expect(state().objects.length).toBeGreaterThan(1);
    expect(picture()).toEqual({ ...PICTURE, traced: picture()?.traced });
    expect(picture()?.traced).toBeTruthy();
  });

  it("takes the trace and the picture's flag away and back together", async () => {
    render(<Harness />);
    await preview();
    const run = commit();
    await act(async () => run.resolve(traced()));
    expect(state().objects).toHaveLength(2);
    expect(picture()?.traced).toBe(true);
    act(() => state().undo());
    expect(state().objects).toHaveLength(1);
    expect(picture()?.traced).toBeUndefined();
    act(() => state().redo());
    expect(state().objects).toHaveLength(2);
    expect(picture()?.traced).toBe(true);
  });

  it("stays open and says so when nothing was found", async () => {
    render(<Harness />);
    await preview(EMPTY);
    const run = commit();
    await act(async () => run.resolve(EMPTY));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Nothing was found to trace.")).toBeTruthy();
    expect(picture()?.traced).toBeUndefined();
    expect(state().undoStack).toHaveLength(0);
    expect(commitButton().disabled).toBe(false);
    // A changed setting is a new question, so the old answer goes.
    fireEvent.change(slider("Threshold"), { target: { value: "90" } });
    expect(screen.queryByText("Nothing was found to trace.")).toBeNull();
  });

  it("offers to trace the shape of light artwork, and does not do it unasked", async () => {
    render(<Harness />);
    await preview({ ...EMPTY, hint: "lightOnTransparent" });
    expect(screen.getByText("This is light artwork on a see-through background.")).toBeTruthy();
    const box = screen.getByLabelText("Trace transparency") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(calls[calls.length - 1].params.traceTransparency).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Trace its shape" }));
    expect(box.checked).toBe(true);
    expect(document.activeElement).toBe(box);
    await preview();
    expect(calls[calls.length - 1].params.traceTransparency).toBe(true);
    expect(screen.queryByRole("button", { name: "Trace its shape" })).toBeNull();
  });

  it("turns Invert off to trace the shape", async () => {
    render(<Harness />);
    await preview();
    fireEvent.click(screen.getByLabelText("Invert"));
    await preview(traced({ hint: "lightOnTransparent" }));
    expect(calls[calls.length - 1].params.invert).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Trace its shape" }));
    await preview();
    expect(calls[calls.length - 1].params).toMatchObject({
      traceTransparency: true,
      invert: false,
    });
  });
});

describe("settings", () => {
  it("are kept across a close and a reopen", async () => {
    render(<Harness />);
    await preview();
    fireEvent.change(slider("Threshold"), { target: { value: "90" } });
    cancel();
    openTrace();
    expect(slider("Threshold").value).toBe("90");
    await preview();
    expect(calls[calls.length - 1].params.threshold).toBe(90);
  });
});
