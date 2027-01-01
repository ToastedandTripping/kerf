/**
 * The canvas notice for pictures that will burn too, and for hidden ones.
 * Everything here goes through ImageTraceDialog, almost all of it closed: the
 * notice has to outlive the dialog, or a hidden picture could be stranded.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { DesignObject, Layer } from "../../../app/types";
import { loadProjectWithMigrations } from "../../../lib/fileOps";
import { generateGcode } from "../../../lib/machine/gcodeGen";
import { ImageTraceDialog } from "../ImageTraceDialog";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;
const state = () => useStore.getState();

function picture(id: string, over: Partial<DesignObject> = {}): DesignObject {
  return {
    id,
    type: "image",
    name: `${id}.png`,
    transform: { x: 10, y: 20, width: 100, height: 50, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#e24a4a",
    strokeWidth: 1,
    opacity: 1,
    imageData: `data:image/png;base64,${id}`,
    ...over,
  };
}

function group(id: string, children: DesignObject[]): DesignObject {
  return { ...picture(id), type: "group", imageData: undefined, children };
}

function seed(objects: DesignObject[], layers: Layer[] = DEFAULT_LAYERS) {
  useStore.setState({
    objects,
    objectsById: new Map(objects.map((o) => [o.id, o])),
    layers,
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    activeLayerIndex: 0,
    openDialogs: new Set(),
    gcodeResult: null,
    gcodeStale: false,
  });
}

const closed = () => render(<ImageTraceDialog open={false} onClose={() => {}} />);
const notice = () => screen.getByRole("status");
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);
const byId = (id: string) => state().objects.find((o) => o.id === id)!;

/** The first layer (Engrave) changed, the rest as shipped. */
const firstLayer = (over: Partial<Layer>): Layer[] =>
  DEFAULT_LAYERS.map((l, i) => (i === 0 ? { ...l, ...over } : l));

const SENT =
  "logo.png has been traced and is still on the Engrave layer, so the job will burn it too.";
const HIDDEN = "logo.png is hidden, so it will be left out the next time you generate.";
const logo = (over: Partial<DesignObject> = {}) => picture("logo", { traced: true, ...over });

beforeEach(() => {
  mockInvoke.mockReset();
  seed([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("which row is shown", () => {
  const cases: Array<[string, DesignObject[], Layer[], string]> = [
    ["a traced picture, its trace since deleted", [logo()], DEFAULT_LAYERS, SENT],
    ["a locked one, which still burns", [logo({ locked: true })], DEFAULT_LAYERS, SENT],
    ["one inside a group", [group("g", [group("h", [logo()])])], DEFAULT_LAYERS, SENT],
    [
      "one on an unknown layer, sent on the first",
      [logo({ layerIndex: 99 })],
      DEFAULT_LAYERS,
      SENT,
    ],
    ["a hidden layer", [logo()], firstLayer({ visible: false }), ""],
    ["a layer with output off", [logo()], firstLayer({ output: false }), ""],
    [
      "an unknown layer while the first is off",
      [logo({ layerIndex: 99 })],
      firstLayer({ output: false }),
      "",
    ],
    ["a picture nobody traced", [picture("logo")], DEFAULT_LAYERS, ""],
    ["a hidden picture", [picture("logo", { visible: false })], DEFAULT_LAYERS, HIDDEN],
    [
      "a hidden picture on a hidden layer",
      [picture("logo", { visible: false })],
      firstLayer({ visible: false }),
      HIDDEN,
    ],
    ["a hidden one in a group", [group("g", [logo({ visible: false })])], DEFAULT_LAYERS, HIDDEN],
  ];

  it.each(cases)("%s", (_name, objects, layers, words) => {
    seed(objects, layers);
    closed();
    expect(notice().querySelector("p")?.textContent ?? "").toBe(words);
  });

  it("is an empty status region when there is nothing to say, and takes no focus", () => {
    closed();
    expect(notice().textContent).toBe("");
    act(() => seed([logo()]));
    expect(notice().textContent).toContain(SENT);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("where it sits", () => {
  const row = () => notice().querySelector("p")!.parentElement!;
  const height = () => Number(notice().style.zIndex);
  const openPreview = () =>
    act(() => useStore.setState({ previewVisible: true, gcodeResult: {} as never }));

  beforeEach(() => {
    useStore.setState({ previewVisible: false });
  });

  it("stays under the right-click menu, and over the job preview when that is open", () => {
    seed([logo()]);
    closed();
    expect(height()).toBe(99);
    openPreview();
    expect(height()).toBe(100);
  });

  it("narrows while the job preview shows its figures", () => {
    seed([logo()]);
    closed();
    expect(row().style.maxWidth).not.toContain("390px");
    openPreview();
    expect(row().style.maxWidth).toContain("390px");
  });
});

describe("several pictures", () => {
  it("shows a sent row and a hidden row together", () => {
    seed([logo(), picture("other", { visible: false })]);
    closed();
    expect(notice().textContent).toContain(SENT);
    expect(notice().textContent).toContain("other.png is hidden");
    expect(buttons()).toEqual(["Hide the picture", "Leave it", "Show it", "Got it"]);
  });

  it("counts them and acts on all of them", () => {
    seed([logo(), picture("copy", { traced: true })]);
    closed();
    expect(notice().textContent).toContain(
      "2 traced pictures are still on layers in the job, so the job will burn them too."
    );
    press("Hide them");
    expect(state().undoStack).toHaveLength(1);
    expect(state().objects.map((o) => o.visible)).toEqual([false, false]);

    act(() => seed(["a", "b", "c"].map((id) => picture(id, { visible: false }))));
    expect(notice().textContent).toContain(
      "3 pictures are hidden, so they will be left out the next time you generate."
    );
    press("Show them");
    expect(state().objects.map((o) => o.visible)).toEqual([true, true, true]);
    expect(state().undoStack).toHaveLength(1);
    expect(notice().textContent).toBe("");
  });

  it("leaves them all, in one undo step", () => {
    seed([logo(), picture("copy", { traced: true })]);
    closed();
    press("Leave them");
    expect(state().objects.map((o) => o.traced)).toEqual([undefined, undefined]);
    expect(notice().textContent).toBe("");
    act(() => state().undo());
    expect(state().objects.map((o) => o.traced)).toEqual([true, true]);
  });

  it("shows one row after two traces of one picture", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mockInvoke.mockResolvedValue({
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 0 L10 10 Z"/></svg>',
      pathCount: 1,
      widthPx: 100,
      heightPx: 50,
    });
    seed([picture("logo")]);
    function Harness() {
      const open = useStore((s) => s.openDialogs.has("trace"));
      return <ImageTraceDialog open={open} onClose={() => state().closeDialog("trace")} />;
    }
    render(<Harness />);
    for (let i = 0; i < 2; i++) {
      act(() => {
        state().setSelectedIds(["logo"]);
        state().openDialog("trace");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      await act(async () => {
        fireEvent.click(screen.getByText("Trace to Canvas"));
      });
    }
    expect(state().objects).toHaveLength(3);
    expect(notice().querySelectorAll("p")).toHaveLength(1);
    expect(notice().textContent).toContain(SENT);
  });
});

describe("Hide, Show and Leave", () => {
  it("hides in one undo step and marks the G-code out of date", () => {
    seed([logo()]);
    useStore.setState({ gcodeResult: {} as never, selectedIds: ["logo"] });
    closed();
    press("Hide the picture");
    expect(byId("logo").visible).toBe(false);
    expect(state().gcodeStale).toBe(true);
    expect(state().selectedIds).toEqual([]);
    expect(state().undoStack).toHaveLength(1);
    act(() => state().undo());
    expect(byId("logo").visible).toBe(true);
    expect(notice().textContent).toContain(SENT);
  });

  it("drops a selected group that holds the picture, and keeps the rest", () => {
    seed([group("g", [logo()]), picture("other")]);
    useStore.setState({ selectedIds: ["g", "other"], selectedSet: new Set(["g", "other"]) });
    closed();
    press("Hide the picture");
    expect(state().selectedIds).toEqual(["other"]);
  });

  it("shows again in one undo step", () => {
    seed([picture("logo", { visible: false })]);
    closed();
    press("Show it");
    expect(byId("logo").visible).toBe(true);
    expect(state().undoStack).toHaveLength(1);
  });

  it("clears the flag on Leave it", () => {
    seed([logo()]);
    closed();
    press("Leave it");
    expect(byId("logo").traced).toBeUndefined();
    expect(byId("logo").visible).toBe(true);
    expect(state().undoStack).toHaveLength(1);
    expect(notice().textContent).toBe("");
  });

  it("can bring a hidden picture back after a save and reopen", () => {
    seed([logo()]);
    useStore.setState({ selectedIds: ["logo"], selectedSet: new Set(["logo"]) });
    closed();
    const before = byId("logo");
    press("Hide the picture");
    expect(state().selectedIds).toEqual([]);
    const saved = JSON.stringify(state().toProject());
    act(() => {
      loadProjectWithMigrations(JSON.parse(saved));
    });

    // A project just opened starts with the hidden row shrunk.
    expect(buttons()).toEqual(["1 picture hidden"]);
    press("1 picture hidden");
    press("Show it");
    expect(byId("logo")).toEqual(before);
  });

  it("shrinks on Got it, never vanishes, and opens again for a new Hide", () => {
    seed([picture("first", { visible: false }), logo()]);
    closed();
    press("Got it");
    expect(buttons()).toEqual(["Hide the picture", "Leave it", "1 picture hidden"]);
    press("Hide the picture");
    expect(buttons()).toEqual(["Show them", "Got it"]);
    press("Got it");
    press("2 pictures hidden");
    expect(buttons()).toEqual(["Show them", "Got it"]);
  });

  it("takes the picture out of what is sent", async () => {
    mockInvoke.mockResolvedValue({
      gcode: "G21\nG90\nM5\nM2",
      moves: [],
      totalDistance: 0,
      cutDistance: 0,
      travelDistance: 0,
      estimatedTimeSecs: 0,
      lineCount: 1,
    });
    const imageRequests = () =>
      mockInvoke.mock.calls.filter(([cmd]) => cmd === "generate_image_gcode").length;
    seed([logo()]);
    closed();
    await generateGcode();
    expect(imageRequests()).toBe(1);
    press("Hide the picture");
    await generateGcode();
    expect(imageRequests()).toBe(1);
  });
});
