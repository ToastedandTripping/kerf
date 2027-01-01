/**
 * Kerf in the layer panel: a side and a full measured width over one stored
 * number. The sizes asked of the engine are written out, so a change to what an
 * existing project cuts has to be made here as well.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { render, fireEvent, cleanup, act, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { editLayer } from "../../../app/store/layerEdits";
import { DEFAULT_LAYERS, KERF_FORMAT_VERSION } from "../../../app/types";
import type { DesignObject, KerfProject, Layer } from "../../../app/types";
import { loadProjectWithMigrations } from "../../../lib/fileOps";
import { generateGcode } from "../../../lib/machine/gcodeGen";
import { DEFAULT_MATERIALS } from "../../../lib/materials";
import { presetPatch } from "../../../lib/presets";
import { holdStart, releaseStartHold, takeStartHold } from "../../ui/startHold";
import { LayerPanel } from "../LayerPanel";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

const CUT = DEFAULT_LAYERS.find((l) => l.name === "Cut")!.index;

type Pt = [number, number];
/** A 10 mm square with its corner at 20, 20, drawn in each direction. */
const SQUARE: Pt[] = [
  [20, 20],
  [30, 20],
  [30, 30],
  [20, 30],
];
const BACKWARDS: Pt[] = [...SQUARE].reverse();

const base = (id: string): DesignObject => ({
  id,
  type: "rectangle",
  name: id,
  transform: { x: 20, y: 20, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: CUT,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
});

const path = (id: string, points: Pt[], closed = true): DesignObject => ({
  ...base(id),
  type: "path",
  points: points.map(([x, y]) => ({ x, y })),
  closed,
});

function project(cut: Partial<Layer>, objects: DesignObject[] = [path("square", SQUARE)]) {
  const made: KerfProject = {
    version: "0.6.0",
    formatVersion: KERF_FORMAT_VERSION,
    name: "Invented",
    objects,
    layers: DEFAULT_LAYERS.map((l) => (l.index === CUT ? { ...l, ...cut } : { ...l })),
    camera: { x: 0, y: 0, zoom: 1 },
    workspaceWidth: 400,
    workspaceHeight: 400,
  };
  // As a file holds it, sharing nothing with the store.
  return JSON.parse(JSON.stringify(made)) as KerfProject;
}

const load = (made: KerfProject) => expect(loadProjectWithMigrations(made)).toBe(true);
const cut = () => useStore.getState().layers.find((l) => l.index === CUT)!;
const steps = () => useStore.getState().undoStack.length;
const result = {
  gcode: "G21\nG90\nM5\nM2",
  moves: [],
  totalDistance: 0,
  cutDistance: 0,
  travelDistance: 0,
  estimatedTimeSecs: 0,
  lineCount: 4,
};
const markCurrent = () => useStore.setState({ gcodeResult: result, gcodeStale: false });

/** Everything asked of the engine, which turns it into G-code by itself. */
async function request() {
  mockInvoke.mockClear();
  await generateGcode(undefined, () => {});
  return mockInvoke.mock.calls
    .filter(([cmd]) => cmd === "generate_gcode")
    .map(([, args]) => JSON.parse(JSON.stringify(args)));
}

/** The corners asked for, for each shape in turn. */
async function corners(): Promise<Pt[][]> {
  const calls = await request();
  type Sent = { paths: Array<{ points: Array<{ x: number; y: number }> }> };
  return calls.flatMap((args) =>
    (args.objects as Sent[]).map((o) => o.paths[0].points.map((p): Pt => [p.x, p.y]))
  );
}

function expectCorners(got: Pt[], want: Pt[]) {
  expect(got).toHaveLength(want.length);
  got.forEach(([x, y], i) => {
    expect(x).toBeCloseTo(want[i][0], 9);
    expect(y).toBeCloseTo(want[i][1], 9);
  });
}

function open() {
  const view = render(<LayerPanel />);
  const toggle = view.getByRole("button", { name: "Cut settings" });
  fireEvent.click(toggle);
  const row = within(toggle.parentElement!.parentElement!);
  const box = () => row.getByLabelText("Cut kerf width (measured)") as HTMLInputElement;
  const button = (name: string) => row.getByRole("button", { name });
  return {
    ...view,
    row,
    box,
    press: (name: string) => {
      fireEvent.pointerDown(button(name));
      fireEvent.click(button(name));
    },
    type: (text: string) => {
      fireEvent.change(box(), { target: { value: text } });
      fireEvent.keyDown(box(), { key: "Enter" });
    },
    /** The side shown as picked. */
    side: () =>
      ["Outside", "Inside", "Off"].filter((n) => button(n).getAttribute("aria-pressed") === "true"),
  };
}

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string) =>
    cmd === "generate_gcode" ? result : undefined
  );
  load(project({ kerfOffset: 0 }));
});
afterEach(cleanup);

describe("K1 and K2: the size asked for", () => {
  it("K1: 0.15 on Outside stores 0.075 and asks for 10.15", async () => {
    const { press, type, side, box, row } = open();
    press("Outside");
    type("0.15");
    expect(cut().kerfOffset).toBe(0.075);
    expect(side()).toEqual(["Outside"]);
    expect(box().value).toBe("0.15");
    row.getByText("Each edge moves out 0.075 mm. Holes in these shapes grow too.");
    const [square] = await corners();
    expect(square[1][0] - square[0][0]).toBeCloseTo(10.15, 9);
    expect(square[2][1] - square[1][1]).toBeCloseTo(10.15, 9);
  });

  it("K2: Inside asks for 9.85, whichever way round the ring is drawn", async () => {
    load(project({ kerfOffset: 0 }, [path("one", SQUARE), path("other", BACKWARDS)]));
    const { press, type, side, row } = open();
    press("Inside");
    type("0.15");
    expect(cut().kerfOffset).toBe(-0.075);
    expect(side()).toEqual(["Inside"]);
    row.getByText("Each edge moves in 0.075 mm. For a layer that holds only holes or slots.");
    const inner: Pt[] = [
      [20.075, 20.075],
      [29.925, 20.075],
      [29.925, 29.925],
      [20.075, 29.925],
    ];
    const [one, other] = await corners();
    expectCorners(one, inner);
    expectCorners(other, [...inner].reverse());
  });

  it("changing the side keeps the width", () => {
    load(project({ kerfOffset: 0.08 }));
    const { press, box } = open();
    press("Inside");
    expect(cut().kerfOffset).toBe(-0.08);
    expect(box().value).toBe("0.16");
    press("Outside");
    expect(cut().kerfOffset).toBe(0.08);
  });
});

describe("K3: an existing project keeps its cut sizes and its G-code", () => {
  const grown = (by: number): Pt[] => [
    [20 - by, 20 - by],
    [30 + by, 20 - by],
    [30 + by, 30 + by],
    [20 - by, 30 + by],
  ];

  it.each([
    [0.075, "Outside", "0.15"],
    [-0.075, "Inside", "0.15"],
    [0.08, "Outside", "0.16"],
    [0, "Off", ""],
  ])("stored %s", async (stored, side, width) => {
    const shapes = [path("square", SQUARE), base("rectangle")];
    load(project({ kerfOffset: stored }, shapes));
    const untouched = await request();

    load(project({ kerfOffset: stored }, shapes));
    markCurrent();
    const layers = useStore.getState().layers;
    const view = open();
    expect(view.side()).toEqual([side]);
    expect(view.box().value).toBe(width);
    // Visited, and the side already set pressed, as a look round would.
    act(() => view.box().focus());
    fireEvent.keyDown(view.box(), { key: "Enter" });
    act(() => view.box().blur());
    view.press(side);
    expect(useStore.getState().layers).toBe(layers);
    expect(useStore.getState().isDirty).toBe(false);
    expect(useStore.getState().gcodeStale).toBe(false);
    expect(steps()).toBe(0);
    expect(cut().kerfOffset).toBe(stored);

    // The same request, byte for byte, and the size written out.
    expect(await request()).toEqual(untouched);
    const sent = untouched[0].objects;
    expect(sent).toHaveLength(2);
    const points = (o: { paths: Array<{ points: Array<{ x: number; y: number }> }> }) =>
      o.paths[0].points.map((p): Pt => [p.x, p.y]);
    expectCorners(points(sent[0]), grown(stored));
    if (stored === 0) {
      // The engine draws a plain rectangle from its box.
      expect(sent[1]).toMatchObject({ paths: [], x: 20, y: 20, width: 10, height: 10 });
    } else {
      expectCorners(points(sent[1]), grown(stored));
    }

    // Saved and opened again: the same number, the same request.
    const saved = JSON.parse(JSON.stringify(useStore.getState().toProject())) as KerfProject;
    expect(saved.layers.find((l) => l.index === CUT)!.kerfOffset).toBe(stored);
    load(saved);
    expect(cut().kerfOffset).toBe(stored);
    expect(await request()).toEqual(untouched);
  });

  it.each([0.075, -0.075, 0])("a preset leaves a layer at %s alone", (stored) => {
    load(project({ kerfOffset: stored }));
    const preset = DEFAULT_MATERIALS.find((m) => m.mode === "line")!;
    act(() => editLayer(CUT, presetPatch(preset)));
    expect(cut().power).toBe(preset.power);
    expect(cut().kerfOffset).toBe(stored);
  });

  it("a kerf edit leaves the preset's name on the layer", () => {
    const preset = DEFAULT_MATERIALS.find((m) => m.mode === "line")!;
    act(() => editLayer(CUT, presetPatch(preset)));
    const { press, type } = open();
    press("Outside");
    type("0.15");
    expect(cut().activePreset).toBe(preset.name);
  });
});

const OFF = "Shapes are cut on the line. Choose Outside or Inside to use a kerf.";

describe("K4: Off", () => {
  it("gives the drawn size, and one undo brings the side and the width back", async () => {
    load(project({ kerfOffset: -0.075 }));
    const { press, side, box, row } = open();
    press("Off");
    expect(cut().kerfOffset).toBe(0);
    expect(side()).toEqual(["Off"]);
    expect(box().value).toBe("");
    row.getByText(OFF);
    expectCorners((await corners())[0], SQUARE);
    act(() => useStore.getState().undo());
    expect(cut().kerfOffset).toBe(-0.075);
    expect(side()).toEqual(["Inside"]);
    expect(box().value).toBe("0.15");
  });

  it("pressing a side again brings the width back, and says so", () => {
    load(project({ kerfOffset: 0.08 }));
    const { press, box, row } = open();
    press("Off");
    press("Inside");
    expect(cut().kerfOffset).toBe(-0.08);
    expect(box().value).toBe("0.16");
    row.getByText("The width is back at 0.16 mm, the last one this layer had.");
  });

  it("brings the width back after the settings were closed and opened", () => {
    load(project({ kerfOffset: 0.08 }));
    const { press, getByRole } = open();
    press("Off");
    const toggle = getByRole("button", { name: "Cut settings" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    press("Outside");
    expect(cut().kerfOffset).toBe(0.08);
  });

  it("the width does not follow into another project", () => {
    load(project({ kerfOffset: 0.08 }));
    const { press, box, side } = open();
    press("Off");
    act(() => load(project({ kerfOffset: 0 })));
    expect(side()).toEqual(["Off"]);
    press("Outside");
    expect(cut().kerfOffset).toBe(0);
    expect(box().value).toBe("0");
  });

  it("nor onto the layer that takes its place in the list", () => {
    load(project({ kerfOffset: 0.08 }));
    const { press, container } = open();
    press("Off");
    const other = useStore.getState().layers.find((l) => l.name === "Score")!;
    act(() => useStore.getState().reorderLayers(CUT, other.index));
    const groups = container.querySelectorAll<HTMLElement>('[role="group"][aria-label$="side"]');
    expect(Array.from(groups, (g) => g.getAttribute("aria-label"))).toEqual(["Score kerf side"]);
    fireEvent.click(within(groups[0]).getByRole("button", { name: "Outside" }));
    expect(useStore.getState().layers.map((l) => l.kerfOffset)).toEqual(
      useStore.getState().layers.map(() => 0)
    );
  });
});

describe("Off turns the width box off", () => {
  it("shows no number, takes no focus or typing, and says what to do", () => {
    load(project({ kerfOffset: 0.075 }));
    const { press, box, row } = open();
    press("Off");
    expect(box().disabled).toBe(true);
    expect(box().value).toBe("");
    act(() => box().focus());
    expect(document.activeElement).not.toBe(box());
    row.getByText(OFF);
    press("Outside");
    expect(box().disabled).toBe(false);
  });

  it("an undo to Off from inside the box moves to the Off button, and redo works there", () => {
    const { press, type, box, row } = open();
    press("Outside");
    act(() => box().focus());
    type("0.15");
    fireEvent.keyDown(box(), { key: "z", ctrlKey: true });
    expect(cut().kerfOffset).toBe(0);
    expect(box().disabled).toBe(true);
    const off = row.getByRole("button", { name: "Off" });
    expect(document.activeElement).toBe(off);
    fireEvent.keyDown(off, { key: "z", ctrlKey: true, shiftKey: true });
    expect(cut().kerfOffset).toBe(0.075);
  });

  it.each(["abc", ""])("START does not wait on %j left in the box", (left) => {
    load(project({ kerfOffset: 0.075 }));
    const { box, row } = open();
    // By keyboard: out of the box, on to Off, and Enter.
    act(() => box().focus());
    fireEvent.change(box(), { target: { value: left } });
    const off = row.getByRole("button", { name: "Off" });
    act(() => off.focus());
    fireEvent.click(off);
    expect(cut().kerfOffset).toBe(0);
    expect(takeStartHold()).toBeNull();
    act(() => useStore.getState().undo());
    expect(box().value).toBe("0.15");
  });

  it("lets go of a hold made as Off is pressed", () => {
    load(project({ kerfOffset: 0.075 }));
    const { row } = open();
    const off = row.getByRole("button", { name: "Off" });
    // Made after the page has heard the click, so only the button can drop it.
    const late = () => holdStart(() => "still held");
    off.addEventListener("click", late);
    fireEvent.click(off);
    off.removeEventListener("click", late);
    expect(cut().kerfOffset).toBe(0);
    expect(takeStartHold()).toBeNull();
    releaseStartHold();
  });
});

describe("K5: one press or one entry is one step", () => {
  it("marks the G-code out of date once each, and undo marks it again", () => {
    load(project({ kerfOffset: 0.075 }));
    const { press, type } = open();
    let writes = 0;
    const stop = useStore.subscribe((s, was) => {
      if (s.layers !== was.layers) writes++;
    });
    const once = (act_: () => void, stored: number, undoSteps: number) => {
      markCurrent();
      writes = 0;
      act_();
      expect(cut().kerfOffset).toBe(stored);
      expect(writes).toBe(1);
      expect(steps()).toBe(undoSteps);
      expect(useStore.getState().gcodeStale).toBe(true);
    };
    once(() => press("Inside"), -0.075, 1);
    once(() => type("0.2"), -0.1, 2);
    once(() => press("Off"), 0, 3);
    once(() => act(() => useStore.getState().undo()), -0.1, 2);
    stop();
  });
});

describe("K6: a side with no width", () => {
  it("shows the side and writes nothing until there is a width", () => {
    markCurrent();
    const layers = useStore.getState().layers;
    const { press, type, side, row } = open();
    press("Inside");
    expect(side()).toEqual(["Inside"]);
    row.getByText("Type the kerf width. Until then, shapes are cut on the line.");
    expect(useStore.getState().layers).toBe(layers);
    expect(useStore.getState().gcodeStale).toBe(false);
    expect(useStore.getState().isDirty).toBe(false);
    expect(steps()).toBe(0);
    type("0.2");
    expect(cut().kerfOffset).toBe(-0.1);
    // Undone, nothing is stored, and the panel does not claim a side.
    act(() => useStore.getState().undo());
    expect(cut().kerfOffset).toBe(0);
    expect(side()).toEqual(["Off"]);
  });

  it("there and back is one step, and another side is a new one", () => {
    load(project({ kerfOffset: 0.075 }));
    const { press } = open();
    press("Inside");
    press("Outside");
    expect(cut().kerfOffset).toBe(0.075);
    expect(steps()).toBe(1);
    press("Inside");
    expect(steps()).toBe(1);
    press("Off");
    expect(steps()).toBe(2);
    act(() => useStore.getState().undo());
    expect(cut().kerfOffset).toBe(-0.075);
    act(() => useStore.getState().undo());
    expect(cut().kerfOffset).toBe(0.075);
  });
});

describe("the width box", () => {
  it("refuses a minus number and says what to do instead", () => {
    load(project({ kerfOffset: 0.075 }));
    const { type, box, row } = open();
    const words = "Pick Inside instead of a minus number.";
    type("-0.15");
    expect(cut().kerfOffset).toBe(0.075);
    expect(box().value).toBe("0.15");
    row.getByText(words);
    fireEvent.change(box(), { target: { value: "0.2" } });
    expect(row.queryByText(words)).toBeNull();
  });

  it.each([
    ["Outside", 2],
    ["Inside", -2],
  ])("stops at 4 mm on %s, the same 2 mm an edge as before", (side, stored) => {
    const { press, type } = open();
    press(side);
    type("9");
    expect(cut().kerfOffset).toBe(stored);
  });

  // An assistive click arrives with no pointer press before it.
  it("a side activated straight after typing uses the number just typed", () => {
    load(project({ kerfOffset: 0.075 }));
    const { box, row } = open();
    fireEvent.change(box(), { target: { value: "0.3" } });
    fireEvent.click(row.getByRole("button", { name: "Inside" }));
    expect(cut().kerfOffset).toBe(-0.15);
  });
});

describe("where the controls are", () => {
  it("shows them on a line layer without opening Advanced", () => {
    const { row } = open();
    expect(row.getByRole("group", { name: "Cut kerf side" })).toBeTruthy();
    fireEvent.click(row.getByText(/Advanced/));
    expect(row.getAllByLabelText(/kerf width/)).toHaveLength(1);
  });

  it("says that a Fill + Line outline takes no kerf", () => {
    load(project({ mode: "fillLine", kerfOffset: 0.075 }));
    const { row } = open();
    row.getByText("Kerf isn't applied to this layer's outline.");
    expect(row.queryByRole("group", { name: "Cut kerf side" })).toBeNull();
  });
});

describe("K8: open lines", () => {
  it.each(["Outside", "Inside"])("are left alone on %s", async (side) => {
    const line = SQUARE.slice(0, 3);
    load(project({ kerfOffset: 0 }, [path("open", line, false)]));
    const { press, type } = open();
    press(side);
    type("0.15");
    expect(cut().kerfOffset).not.toBe(0);
    expect(await corners()).toEqual([line]);
  });
});
