/**
 * Every number box in the layer panel and the strip, typed key by key.
 *
 * The expected numbers are written out rather than computed, so a change to a
 * limit has to be made here as well.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../lib/machine/jobSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/machine/jobSession")>()),
  beginJobSession: vi.fn(async () => null),
  stopActiveSession: vi.fn(),
}));

import { render, fireEvent, cleanup, act } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { Layer, LineOverlay } from "../../../app/types";
import { releaseStartHold } from "../../ui/startHold";
import { canStartJob } from "../../../lib/machine/canStartJob";
import { machineConnection } from "../../../lib/machine/connection";
import { beginJobSession, stopActiveSession } from "../../../lib/machine/jobSession";
import { ActiveLayerStrip } from "../ActiveLayerStrip";
import { JobActionBar } from "../JobActionBar";
import { LayerPanel } from "../LayerPanel";
import { MaterialLibrary } from "../MaterialLibrary";
import { useKeyboardShortcuts } from "../../../lib/shortcuts";

// Layer 0 shows every fill box and the outline pass; layer 1 every line box.
function seed() {
  const [engrave, score, ...rest] = DEFAULT_LAYERS.map((l) => ({ ...l }));
  const layers: Layer[] = [
    {
      ...engrave,
      mode: "fillLine",
      dither: "newsprint",
      power: 50,
      powerMin: 20,
      speed: 4000,
      passes: 2,
      interval: 0.3,
      newsprintCellSize: 7,
      newsprintAngle: 30,
      scanAngle: 45,
      angleIncrement: 12,
      overscan: 7,
      scanningOffset: 0.4,
      lineOverlay: { power: 80, powerMin: 15, speed: 1100, passes: 3, powerMode: "variable" },
    },
    {
      ...score,
      power: 30,
      powerMin: 10,
      speed: 3000,
      passes: 4,
      kerfOffset: 0.5,
      overcut: 1,
      leadIn: 2,
      leadOut: 3,
      tabSpacing: 20,
      tabWidth: 4,
      perforationCut: 5,
      perforationSkip: 6,
      activePreset: "Invented",
    },
    ...rest,
  ];
  useStore.setState({
    layers,
    activeLayerIndex: 1,
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    grblMaxFeedRateX: 6000,
    grblMaxFeedRateY: 5000,
    gcodeResult: null,
    gcodeStale: false,
    isDirty: false,
    machineConnected: false,
    jobRunning: false,
    statusMessage: "",
  });
}

/** A picture on each of the two layers, for the boxes only a picture brings. */
function addPictures() {
  const picture = (id: string, layerIndex: number) => ({
    id,
    type: "image" as const,
    name: id,
    transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#000",
    strokeWidth: 1,
    opacity: 1,
  });
  const objects = [...useStore.getState().objects, picture("p0", 0), picture("p1", 1)];
  useStore.setState({ objects, objectsById: new Map(objects.map((o) => [o.id, o])) });
}

beforeEach(() => {
  vi.clearAllMocks();
  releaseStartHold();
  seed();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const layer = (i: number) => useStore.getState().layers[i];
const overlay = () => layer(0).lineOverlay as LineOverlay;

function panel(extra?: React.ReactNode) {
  const view = render(
    <>
      <ActiveLayerStrip />
      <LayerPanel />
      {extra}
    </>
  );
  const toggles = view.container.querySelectorAll("button[aria-expanded]");
  fireEvent.click(toggles[0]);
  fireEvent.click(toggles[1]);
  for (const b of Array.from(view.container.querySelectorAll("button"))) {
    if (b.textContent?.includes("Advanced")) fireEvent.click(b);
  }
  const box = (name: string) => {
    const el = view.container.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`);
    if (!el) throw new Error(`no box named ${name}`);
    return el;
  };
  return { ...view, box };
}

/** One key at a time, adding to whatever the box holds by then, so that a box
 *  which rewrites itself shows it. The first key replaces a selection. */
function typeKeys(el: HTMLInputElement, text: string, clearFirst = false) {
  if (clearFirst) fireEvent.change(el, { target: { value: "" } });
  [...text].forEach((key, i) => {
    const before = i === 0 && !clearFirst ? "" : el.value;
    fireEvent.change(el, { target: { value: before + key } });
  });
}
const enter = (el: HTMLInputElement) => fireEvent.keyDown(el, { key: "Enter" });

/** "kept": refused, so the old number stays and the box says so. */
const K = "kept";
type Cell = number | typeof K;
const TYPED = ["600", "0.08", "0,08", "-0.08", "2.5", "1,200", "1.200", "0", "-600"];

// name, how to read it, then the stored number for each of TYPED.
// prettier-ignore
const FIELDS: Array<[string, () => number | undefined, ...Cell[]]> = [
  //                                                 600   0.08  0,08  -0.08  2.5  1,200 1.200  0    -600
  ["Score power",               () => layer(1).power,            100,  0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Score minimum power",       () => layer(1).powerMin,         30,   0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Score speed",               () => layer(1).speed,            600,  K,    K,    K,     K,     1200, K,   K,   K],
  ["Score passes",              () => layer(1).passes,           600,  K,    K,    K,     K,     1200, K,   K,   K],
  // The box holds the whole width; the layer stores half of it, plus or minus.
  ["Score kerf width (measured)", () => Math.abs(layer(1).kerfOffset) * 2, 4, 0.08, 0.08, K, 2.5, K, 1.2, 0,  K],
  ["Score overcut",             () => layer(1).overcut,          600,  0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Score lead-in",             () => layer(1).leadIn,           600,  0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Score lead-out",            () => layer(1).leadOut,          600,  0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Score tab gap",             () => layer(1).tabSpacing,       600,  0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Score tab width",           () => layer(1).tabWidth,         600,  0.5,  0.5,  0.5,   2.5, K,    1.2, 0.5, 0.5],
  ["Score perforation cut length",  () => layer(1).perforationCut,  600, 0.08, 0.08, 0,   2.5, K,    1.2, 0,   0],
  ["Score perforation skip length", () => layer(1).perforationSkip, 600, 0.08, 0.08, 0,   2.5, K,    1.2, 0,   0],
  ["Engrave power",             () => layer(0).power,            100,  0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Engrave minimum power",     () => layer(0).powerMin,         50,   0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Engrave speed",             () => layer(0).speed,            600,  K,    K,    K,     K,     1200, K,   K,   K],
  ["Engrave passes",            () => layer(0).passes,           600,  K,    K,    K,     K,     1200, K,   K,   K],
  ["Engrave interval",          () => layer(0).interval,         600,  0.08, 0.08, K,     2.5, K,    1.2, K,   K],
  ["Engrave cell size",         () => layer(0).newsprintCellSize, 20,  K,    K,    K,     K,   20,  K,    2,   2],
  ["Engrave halftone angle",    () => layer(0).newsprintAngle,   90,   0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Engrave scan angle",        () => layer(0).scanAngle,        240,  0.08, 0.08, -0.08, 2.5, K,    1.2, 0,   -240],
  ["Engrave angle per pass",    () => layer(0).angleIncrement,   600,  0.08, 0.08, -0.08, 2.5, K,    1.2, 0,   -600],
  ["Engrave overscan",          () => layer(0).overscan,         30,   0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Engrave scan offset",       () => layer(0).scanningOffset,   600,  0.08, 0.08, -0.08, 2.5, K,    1.2, 0,   -600],
  ["Engrave line pass power",   () => overlay().power,           100,  0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Engrave line pass speed",   () => overlay().speed,           600,  K,    K,    K,     K,     1200, K,   K,   K],
  ["Engrave line pass passes",  () => overlay().passes,          600,  K,    K,    K,     K,     1200, K,   K,   K],
  ["Active layer power",        () => layer(1).power,            100,  0.08, 0.08, 0,     2.5, K,    1.2, 0,   0],
  ["Active layer speed",        () => layer(1).speed,            600,  K,    K,    K,     K,     1200, K,   K,   K],
];

describe("N1: every box, every entry", () => {
  beforeEach(addPictures);

  it("every number box is in the table", () => {
    const { container } = panel();
    const names = Array.from(container.querySelectorAll('[role="spinbutton"]'), (e) =>
      e.getAttribute("aria-label")
    );
    expect(names.sort()).toEqual(FIELDS.map((f) => f[0]).sort());
  });

  describe.each(FIELDS)("%s", (name, read, ...cells) => {
    it.each(TYPED.map((t, i): [string, Cell] => [t, cells[i]]))("typed %s", (typed, expected) => {
      const { box } = panel();
      const el = box(name);
      const start = read();
      typeKeys(el, typed);
      expect(read()).toBe(start);
      expect(el.value).toBe(typed);
      enter(el);
      const line = el.nextElementSibling!.textContent;
      if (expected === K) {
        expect(read()).toBe(start);
        expect(el.value).toBe(String(start));
        expect(line).toContain(`kept ${start}.`);
      } else {
        expect(read()).toBe(expected);
        expect(el.value).toBe(String(expected));
      }
    });

    it("emptied keeps the old number", () => {
      const { box } = panel();
      const start = read();
      fireEvent.change(box(name), { target: { value: "" } });
      enter(box(name));
      expect(read()).toBe(start);
      expect(box(name).value).toBe(String(start));
    });
  });

  it.each(["Score speed", "Active layer speed"])("%s reads 12,000 and limits it", (name) => {
    const { box } = panel();
    typeKeys(box(name), "12,000");
    enter(box(name));
    expect(layer(1).speed).toBe(5000);
    expect(box(name).nextElementSibling!.textContent).toBe("Limited to 5000.");
  });
});

// At 1 mm/min the beam all but stands still, so a decimal is never rounded here.
describe("decimals in a whole-number box", () => {
  describe.each([
    ["Score speed", () => layer(1).speed, "Speed", 1200],
    ["Active layer speed", () => layer(1).speed, "Speed", 1200],
    ["Engrave speed", () => layer(0).speed, "Speed", 1200],
    ["Engrave line pass speed", () => overlay().speed, "Speed", 1200],
    ["Score passes", () => layer(1).passes, "Passes", 7],
    ["Engrave passes", () => layer(0).passes, "Passes", 7],
    ["Engrave line pass passes", () => overlay().passes, "Passes", 7],
  ])("%s", (name, read, kind, whole) => {
    it.each(["1.20", "1.5", "1.000", `${whole}.5`])("refuses %s in words", (typed) => {
      const { box } = panel();
      const start = read();
      typeKeys(box(name), typed);
      enter(box(name));
      expect(read()).toBe(start);
      expect(box(name).value).toBe(String(start));
      expect(box(name).nextElementSibling!.textContent).toBe(
        `${kind} takes whole numbers, so Kerf kept ${start}.`
      );
    });

    it.each([`${whole}.0`, `${whole}.00`])("takes %s", (typed) => {
      const { box } = panel();
      typeKeys(box(name), typed);
      enter(box(name));
      expect(read()).toBe(whole);
      expect(box(name).nextElementSibling!.textContent).toBe("");
    });
  });

  it("Engrave cell size refuses 6.5, which the engine cannot take", () => {
    addPictures();
    const { box } = panel();
    typeKeys(box("Engrave cell size"), "6.5");
    enter(box("Engrave cell size"));
    expect(layer(0).newsprintCellSize).toBe(7);
    expect(box("Engrave cell size").nextElementSibling!.textContent).toBe(
      "Cell size takes whole numbers, so Kerf kept 7."
    );
  });
});

function setLayer(index: number, partial: Partial<Layer>) {
  useStore.setState((s) => ({
    layers: s.layers.map((l, i) => (i === index ? { ...l, ...partial } : l)),
  }));
}

describe("Shift+Down never steps past what typing would refuse", () => {
  it.each([
    ["Engrave interval", 0, { interval: 0.1 }, "0 is too small here, so Kerf kept 0.1."],
    ["Score speed", 1, { speed: 10 }, "0 is too small here, so Kerf kept 10."],
    ["Active layer speed", 1, { speed: 10 }, "0 is too small here, so Kerf kept 10."],
    ["Score passes", 1, { passes: 4 }, "-6 is too small here, so Kerf kept 4."],
  ])("%s", (name, index, start, words) => {
    setLayer(index, start);
    const layers = useStore.getState().layers;
    const { box } = panel();
    fireEvent.keyDown(box(name), { key: "ArrowDown", shiftKey: true });
    expect(useStore.getState().layers).toBe(layers);
    expect(box(name).nextElementSibling!.textContent).toBe(words);
  });
});

describe("the cases from the walk", () => {
  it.each([
    ["Active layer speed", "600", () => layer(1).speed, 600],
    ["Score speed", "900", () => layer(1).speed, 900],
    ["Score passes", "3", () => layer(1).passes, 3],
    ["Score power", "60", () => layer(1).power, 60],
    ["Active layer power", "60", () => layer(1).power, 60],
    ["Engrave interval", "0.08", () => layer(0).interval, 0.08],
  ])("%s cleared, then %s", (name, typed, read, expected) => {
    const { box } = panel();
    typeKeys(box(name), typed, true);
    enter(box(name));
    expect(read()).toBe(expected);
    expect(box(name).value).toBe(String(expected));
  });

  it.each([
    ["Engrave interval", "0.08", () => layer(0).interval, 0.08],
    ["Score kerf width (measured)", "0.08", () => layer(1).kerfOffset, 0.04],
    ["Score kerf width (measured)", "-0.08", () => layer(1).kerfOffset, 0.5],
  ])("%s, %s typed over a selection", (name, typed, read, expected) => {
    const { box } = panel();
    typeKeys(box(name), typed);
    enter(box(name));
    expect(read()).toBe(expected);
  });
});

/** A machine and a program that the real gate accepts. */
const ready = () => {
  useStore.setState({
    machineConnected: true,
    machineState: "idle",
    jobRunning: false,
    workspaceVerified: true,
    workspaceWidth: 500,
    workspaceHeight: 300,
    // Origin at the top, so the moves on the bed have negative Y.
    originTop: true,
    grblLaserMode: true,
    statusStale: false,
    // Homing read as off: START refuses a machine whose homing is unread.
    homingSetting: "off",
    trustHomed: false,
    gcodeStale: false,
    gcodeResult: {
      gcode: "G21\nM2",
      moves: [
        { x: 1, y: -1, moveType: "rapid", speed: 0, power: 0 },
        { x: 2, y: -2, moveType: "cut", speed: 100, power: 100 },
      ],
      totalDistance: 1,
      cutDistance: 1,
      travelDistance: 0,
      estimatedTimeSecs: 1,
      lineCount: 2,
    },
  });
  // Without this a refused START would satisfy every "not started" below.
  expect(canStartJob(useStore.getState())).toEqual({ ok: true });
};

/** A press as a button that keeps focus from moving receives it. */
function pressWithoutFocus(target: Element): boolean {
  const down = fireEvent.pointerDown(target);
  target.addEventListener("mousedown", (e) => e.preventDefault(), { once: true });
  fireEvent.mouseDown(target);
  return down;
}

describe("START and STOP with a number still being typed", () => {
  it("N3: a press that leaves focus in the box still stores the number", () => {
    const { box, getByRole } = panel(<JobActionBar />);
    act(() => box("Score speed").focus());
    typeKeys(box("Score speed"), "900");
    pressWithoutFocus(getByRole("button", { name: "FRAME" }));
    expect(document.activeElement).toBe(box("Score speed"));
    expect(layer(1).speed).toBe(900);
  });

  it("N4: START then refuses, because the G-code is out of date", () => {
    ready();
    const { box, getByRole } = panel(<JobActionBar />);
    const start = getByRole("button", { name: "START" }) as HTMLButtonElement;
    expect(start.disabled).toBe(false);
    act(() => box("Score speed").focus());
    typeKeys(box("Score speed"), "900");
    pressWithoutFocus(start);
    expect(canStartJob(useStore.getState())).toEqual({
      ok: false,
      reason: "Design changed -- regenerate G-code",
    });
    fireEvent.click(start);
    expect(beginJobSession).not.toHaveBeenCalled();
  });

  it("N4b: the same for START activated with no pointer press", () => {
    ready();
    const { box, getByRole } = panel(<JobActionBar />);
    act(() => box("Score speed").focus());
    typeKeys(box("Score speed"), "900");
    fireEvent.click(getByRole("button", { name: "START" }));
    expect(layer(1).speed).toBe(900);
    expect(beginJobSession).not.toHaveBeenCalled();
  });

  it("N7: STOP stops exactly once and sends nothing else", () => {
    ready();
    useStore.setState({ jobRunning: true });
    const stop = vi.spyOn(machineConnection, "emergencyStop").mockResolvedValue(true);
    const { box, getByRole } = panel(<JobActionBar />);
    const button = getByRole("button", { name: "STOP" });
    const reached = vi.fn();
    button.addEventListener("pointerdown", reached);
    act(() => box("Score speed").focus());
    typeKeys(box("Score speed"), "900");
    vi.mocked(invoke).mockClear();

    expect(pressWithoutFocus(button)).toBe(true);
    fireEvent.click(button);

    expect(reached).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stopActiveSession).toHaveBeenCalledTimes(1);
    expect(beginJobSession).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(layer(1).speed).toBe(900);
  });
});

describe("C1: a press that drops an entry does not start the job", () => {
  const words = (name: string, n: number) =>
    `${name} still says ${n}. Check it, then press START again.`;
  const status = () => useStore.getState().statusMessage;

  function setup() {
    ready();
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const later = (ms = 500) => {
      now += ms;
    };
    const view = panel(<JobActionBar />);
    const start = view.getByRole("button", { name: "START" });
    /** A mouse press, which counts 1. A click with no count is a keyboard or assistive one. */
    const press = () => {
      pressWithoutFocus(start);
      fireEvent.click(start, { detail: 1 });
    };
    const draft = (text: string, name = "Score speed") => {
      act(() => view.box(name).focus());
      fireEvent.change(view.box(name), { target: { value: text } });
    };
    /** Leaving by keyboard, as Tab does. */
    const leave = (name = "Score speed") => act(() => view.box(name).blur());
    /** Stands for Generate, so that only the hold could stop START. */
    const generated = () => act(() => useStore.setState({ gcodeStale: false }));
    return { ...view, start, press, draft, later, leave, generated };
  }

  it.each([
    ["1.200", "Score speed"],
    ["", "Score speed"],
    ["1,20", "Score speed"],
    ["0", "Score speed"],
    ["1.200", "Active layer speed"],
  ])("typed %j in %s: held once, and the next press starts", (typed, name) => {
    const { box, press, draft, later } = setup();
    draft(typed, name);
    press();
    expect(beginJobSession).not.toHaveBeenCalled();
    expect(status()).toBe(words(name, 3000));
    expect(box(name).nextElementSibling!.textContent).toBe(words(name, 3000));
    expect(layer(1).speed).toBe(3000);
    later();
    press();
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  it("holds when a limit left the number as it was", () => {
    setLayer(1, { speed: 5000 });
    const { press, draft } = setup();
    draft("99999");
    press();
    expect(beginJobSession).not.toHaveBeenCalled();
    expect(status()).toBe(words("Score speed", 5000));
  });

  it("a stored number leaves START to refuse as out of date, as before", () => {
    const { press, draft } = setup();
    draft("900");
    press();
    expect(beginJobSession).not.toHaveBeenCalled();
    expect(canStartJob(useStore.getState()).reason).toBe("Design changed -- regenerate G-code");
    expect(status()).toBe("");
  });

  it("holds after the box is left by keyboard", () => {
    const { box, start, draft } = setup();
    draft("1.200");
    act(() => box("Score speed").blur());
    fireEvent.click(start);
    expect(beginJobSession).not.toHaveBeenCalled();
    expect(status()).toBe(words("Score speed", 3000));
  });

  it("holds START activated with no pointer press", () => {
    const { start, draft } = setup();
    draft("1.200");
    fireEvent.click(start);
    expect(beginJobSession).not.toHaveBeenCalled();
  });

  it("does not hold for an entry dropped by a press somewhere else", () => {
    const { press, draft } = setup();
    draft("1.200");
    pressWithoutFocus(document.body);
    press();
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  it("nor for one dropped by an assistive click somewhere else", () => {
    const { start, draft } = setup();
    draft("1.200");
    fireEvent.click(document.body);
    fireEvent.click(start);
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  it("belongs to the press that dropped the entry, not to a later one", () => {
    const { start, press, draft, later } = setup();
    draft("1.200");
    pressWithoutFocus(start); // let go off the button, so no click follows
    later();
    press();
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  // A browser fires `change` on a typed box as the press takes its focus.
  it("still holds when the box reports a change after the press", () => {
    const { box, start, draft } = setup();
    draft("1.200");
    pressWithoutFocus(start);
    box("Score speed").dispatchEvent(new Event("change", { bubbles: true }));
    fireEvent.click(start);
    expect(beginJobSession).not.toHaveBeenCalled();
  });

  it("does not hold after Enter, which leaves the person at the box", () => {
    const { box, press, draft } = setup();
    draft("1.200");
    enter(box("Score speed"));
    press();
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  // No pointer press, which would let an unread hold go by itself.
  it("nor for a START from the keyboard after Enter", () => {
    const { box, start, draft } = setup();
    draft("1.200");
    enter(box("Score speed"));
    fireEvent.click(start);
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the second click of a double click", 2, 50],
    ["a double click slower than the window", 2, 600],
    ["a second click inside 400 ms", 1, 300],
  ])("holds %s, and says the same", (_name, detail, gap) => {
    const { box, start, press, draft, later } = setup();
    draft("1.200");
    press();
    later(gap);
    pressWithoutFocus(start);
    fireEvent.click(start, { detail });
    expect(beginJobSession).not.toHaveBeenCalled();
    expect(status()).toBe(words("Score speed", 3000));
    expect(box("Score speed").nextElementSibling!.textContent).toBe(words("Score speed", 3000));
    later();
    press();
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  it("holds two quick keyboard activations, and takes a later one", () => {
    const { start, draft, leave, later } = setup();
    draft("1.200");
    leave();
    fireEvent.click(start);
    later(100);
    fireEvent.click(start);
    expect(beginJobSession).not.toHaveBeenCalled();
    later();
    fireEvent.click(start);
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  it("holds for as long as Enter is held down", () => {
    const { start, draft, leave, later } = setup();
    draft("1.200");
    leave();
    fireEvent.click(start);
    later(600);
    fireEvent.keyDown(start, { key: "Enter", repeat: true });
    fireEvent.click(start);
    expect(beginJobSession).not.toHaveBeenCalled();
    fireEvent.keyUp(start, { key: "Enter" });
    later();
    fireEvent.click(start);
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "typing a new number and Enter",
      (box: HTMLInputElement) => {
        fireEvent.change(box, { target: { value: "900" } });
        enter(box);
      },
    ],
    ["an arrow in the box", (box: HTMLInputElement) => fireEvent.keyDown(box, { key: "ArrowUp" })],
    [
      "a slider",
      (box: HTMLInputElement) =>
        fireEvent.input(box.parentElement!.parentElement!.querySelector('[type="range"]')!, {
          target: { value: "500" },
        }),
    ],
    ["another button", () => fireEvent.click(document.querySelector("button[aria-expanded]")!)],
  ])("lets go after %s", (_name, use) => {
    const { box, start, draft, leave, generated } = setup();
    draft("1.200");
    leave();
    use(box("Score speed"));
    generated();
    fireEvent.click(start);
    expect(beginJobSession).toHaveBeenCalledTimes(1);
  });

  it("gives the number as it is when START is pressed", () => {
    const { start, draft, leave } = setup();
    draft("1.200");
    leave();
    act(() => useStore.getState().updateLayer(1, { speed: 450 }));
    act(() => useStore.setState({ gcodeStale: false }));
    fireEvent.click(start);
    expect(status()).toBe(words("Score speed", 450));
  });

  it("never holds FRAME", () => {
    const { getByRole, draft } = setup();
    draft("1.200");
    const frame = getByRole("button", { name: "FRAME" });
    pressWithoutFocus(frame);
    fireEvent.click(frame);
    expect(beginJobSession).toHaveBeenCalledWith("Frame");
  });

  it("never holds STOP, which goes out at once", () => {
    ready();
    useStore.setState({ jobRunning: true });
    const stop = vi.spyOn(machineConnection, "emergencyStop").mockResolvedValue(true);
    const { box, getByRole } = panel(<JobActionBar />);
    act(() => box("Score speed").focus());
    fireEvent.change(box("Score speed"), { target: { value: "1.200" } });
    const button = getByRole("button", { name: "STOP" });
    pressWithoutFocus(button);
    fireEvent.click(button);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe("what a commit writes", () => {
  it("N5: the number already there writes nothing", () => {
    ready();
    const layers = useStore.getState().layers;
    const { box } = panel();
    for (const [name, same] of [
      ["Score speed", "3000"],
      ["Score power", "30"],
      ["Score kerf width (measured)", "1,0"],
      ["Active layer speed", "3,000"],
    ]) {
      typeKeys(box(name), same);
      enter(box(name));
    }
    expect(useStore.getState().layers).toBe(layers);
    expect(useStore.getState().gcodeStale).toBe(false);
    expect(useStore.getState().isDirty).toBe(false);
    expect(layer(1).activePreset).toBe("Invented");
  });

  // A project made on a faster machine holds numbers over this one's limit.
  it("N5: a number over the limit, typed back as it is, writes nothing", () => {
    setLayer(1, { speed: 5500 });
    ready(); // after the layer, whose change would mark the G-code out of date
    const layers = useStore.getState().layers;
    const { box } = panel();
    typeKeys(box("Score speed"), "5500");
    enter(box("Score speed"));
    expect(useStore.getState().layers).toBe(layers);
    expect(useStore.getState().gcodeStale).toBe(false);
    expect(layer(1).activePreset).toBe("Invented");
  });

  it("a changed number drops the preset name", () => {
    const { box } = panel();
    typeKeys(box("Score speed"), "900");
    enter(box("Score speed"));
    expect(layer(1).activePreset).toBeUndefined();
  });

  it("N6: pressing another layer stores the number on the first", () => {
    const { box, getByText } = panel();
    typeKeys(box("Active layer speed"), "900");
    const engraveRow = getByText("Engrave");
    fireEvent.pointerDown(engraveRow);
    fireEvent.click(engraveRow);
    expect(useStore.getState().activeLayerIndex).toBe(0);
    expect(layer(1).speed).toBe(900);
    expect(layer(0).speed).toBe(4000);
  });

  it("N6: a switch of layer with no press never lands the draft on the new one", () => {
    const { box } = panel();
    typeKeys(box("Active layer speed"), "900");
    act(() => useStore.getState().setActiveLayerIndex(0));
    fireEvent.pointerDown(document.body);
    expect(box("Active layer speed").value).toBe("4000");
    expect(layer(0).speed).toBe(4000);
  });

  it("says that Air Assist and Lock do nothing yet", () => {
    const { container } = panel();
    expect(container.textContent).toContain(
      "Air Assist and Lock do nothing yet. Kerf won't turn the air pump on."
    );
  });
});

describe("U7: undo from inside the panels, with the app's key handler mounted", () => {
  function Keys() {
    useKeyboardShortcuts();
    return null;
  }

  const rectangle = {
    id: "r1",
    type: "rectangle" as const,
    name: "Rectangle",
    transform: { x: 10, y: 10, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 1,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };

  beforeEach(() => {
    useStore.setState({ undoStack: [], redoStack: [] });
    useStore.getState().withUndo("add", () => useStore.getState().addObject(rectangle));
  });

  const steps = () => useStore.getState().undoStack.length;
  const drawn = () => useStore.getState().objects.filter((o) => o.type === "rectangle").length;

  function open() {
    const view = panel(<Keys />);
    /** The slider in the same row as the named box. */
    const slider = (name: string) =>
      view.box(name).closest("div")!.querySelector<HTMLInputElement>('input[type="range"]')!;
    const menu = () =>
      view.container.querySelector<HTMLSelectElement>(
        `select[aria-label="${layer(1).name} preset"]`
      )!;
    return { ...view, slider, menu };
  }

  const undoKey = (el: Element) => fireEvent.keyDown(el, { key: "z", metaKey: true });
  const redoKey = (el: Element) =>
    fireEvent.keyDown(el, { key: "Z", ctrlKey: true, shiftKey: true });

  function drag(el: HTMLInputElement, ...positions: number[]) {
    fireEvent.pointerDown(el);
    act(() => el.focus());
    for (const to of positions) fireEvent.change(el, { target: { value: String(to) } });
  }

  /** The layer is back, the rectangle is still there and one step is left. */
  function onlyTheEditWentBack(read: () => unknown, was: unknown) {
    expect(read()).toBe(was);
    expect(drawn()).toBe(1);
    expect(steps()).toBe(1);
  }

  it.each(["Score speed", "Active layer speed"])("from the box: %s", (name) => {
    const { box } = open();
    act(() => box(name).focus());
    typeKeys(box(name), "900");
    enter(box(name));
    expect(layer(1).speed).toBe(900);
    undoKey(box(name));
    onlyTheEditWentBack(() => layer(1).speed, 3000);
    expect(box(name).value).toBe("3000");
    expect(layer(1).activePreset).toBe("Invented");
    redoKey(box(name));
    expect(layer(1).speed).toBe(900);
  });

  it.each(["Score power", "Active layer power"])("from the slider: %s", (name) => {
    const { slider } = open();
    drag(slider(name), 40, 50, 60);
    expect(steps()).toBe(2);
    undoKey(slider(name));
    onlyTheEditWentBack(() => layer(1).power, 30);
  });

  it.each([
    ["Score power", () => layer(1).power],
    ["Score minimum power", () => layer(1).powerMin],
    ["Score speed", () => layer(1).speed],
    ["Engrave cell size", () => layer(0).newsprintCellSize],
    ["Engrave halftone angle", () => layer(0).newsprintAngle],
    ["Engrave line pass power", () => overlay().power],
    ["Engrave line pass speed", () => overlay().speed],
  ] as const)("one drag is one step, and the next is another: %s", (name, read) => {
    addPictures();
    const { slider } = open();
    // Positions as shares of the slider, far enough apart to read differently.
    const at = (share: number) => Math.round(Number(slider(name).max) * share);
    const start = read();
    drag(slider(name), at(0.25), at(0.5));
    const between = read();
    expect(between).not.toBe(start);
    drag(slider(name), at(0.4), at(0.15));
    expect(read()).not.toBe(between);
    expect(steps()).toBe(3);
    undoKey(slider(name));
    expect(read()).toBe(between);
    undoKey(slider(name));
    expect(read()).toBe(start);
    expect(drawn()).toBe(1);
  });

  it("from the preset menu after a pick", () => {
    const { menu } = open();
    act(() => menu().focus());
    fireEvent.change(menu(), { target: { value: "ply-3-cut" } });
    expect(layer(1)).toMatchObject({ power: 90, speed: 600, activePresetId: "ply-3-cut" });
    expect(steps()).toBe(2);
    undoKey(menu());
    onlyTheEditWentBack(() => layer(1).power, 30);
    expect(layer(1)).toMatchObject({ speed: 3000, powerMin: 10, activePreset: "Invented" });
    expect("activePresetId" in layer(1)).toBe(false);
  });

  it("from a button in the panel, one step and no more", () => {
    const { box, getByRole } = open();
    typeKeys(box("Score speed"), "900");
    enter(box("Score speed"));
    typeKeys(box("Score speed"), "800", true);
    enter(box("Score speed"));
    undoKey(getByRole("button", { name: `${layer(1).name} settings` }));
    expect(layer(1).speed).toBe(900);
    expect(steps()).toBe(2);
  });

  it("U8: a draft takes the key, and the history is left alone", () => {
    const { box } = open();
    typeKeys(box("Score speed"), "900");
    enter(box("Score speed"));
    typeKeys(box("Score speed"), "1", true);
    undoKey(box("Score speed"));
    expect(box("Score speed").value).toBe("900");
    expect(layer(1).speed).toBe(900);
    expect(steps()).toBe(2);
  });

  it("does nothing behind a dialog opened from the panel", () => {
    // The curve editor is offered only on a layer that holds a picture.
    addPictures();
    const { box, getByText, getAllByText } = open();
    typeKeys(box("Score speed"), "900");
    enter(box("Score speed"));
    fireEvent.click(getAllByText("Edit")[0]);
    undoKey(getByText("Apply"));
    expect(layer(1).speed).toBe(900);
    expect(steps()).toBe(2);
  });

  it.each(["Score speed", "Active layer speed"])("W3: a held arrow key is one step: %s", (name) => {
    const { box } = open();
    act(() => box(name).focus());
    fireEvent.keyDown(box(name), { key: "ArrowUp" });
    for (let i = 0; i < 60; i++) {
      fireEvent.keyDown(box(name), { key: "ArrowUp", repeat: true });
    }
    expect(layer(1).speed).toBe(3061);
    expect(steps()).toBe(2);
    undoKey(box(name));
    onlyTheEditWentBack(() => layer(1).speed, 3000);
  });

  it("W3: two presses of an arrow key are two steps", () => {
    const { box } = open();
    act(() => box("Score speed").focus());
    fireEvent.keyDown(box("Score speed"), { key: "ArrowUp" });
    fireEvent.keyDown(box("Score speed"), { key: "ArrowUp" });
    expect(steps()).toBe(3);
    undoKey(box("Score speed"));
    expect(layer(1).speed).toBe(3001);
  });

  describe("C1: a preset from the Materials panel is a step like any other", () => {
    const walnut = {
      id: "walnut",
      name: "Cut",
      material: "Walnut veneer",
      thickness: "0.6mm",
      mode: "line" as const,
      power: 22,
      powerMin: 5,
      speed: 1700,
      passes: 1,
      airAssist: false,
      interval: 0.2,
    };

    beforeEach(() => {
      useStore.setState({
        materials: [walnut],
        layers: useStore
          .getState()
          .layers.map((l) => (l.index === 1 ? { ...l, power: 90, speed: 600 } : l)),
      });
    });

    function openWithMaterials() {
      const view = panel(
        <>
          <Keys />
          <MaterialLibrary />
        </>
      );
      const apply = Array.from(view.container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("22% 1700mm/min")
      )!;
      return { ...view, apply };
    }

    it("type 40, apply, undo twice, redo twice: never a mix", () => {
      const { box, apply } = openWithMaterials();
      const start = layer(1);
      typeKeys(box("Score power"), "40");
      enter(box("Score power"));
      const typed = layer(1);
      expect(typed).toMatchObject({ power: 40, speed: 600 });
      fireEvent.click(apply);
      const applied = layer(1);
      expect(applied).toMatchObject({
        power: 22,
        speed: 1700,
        activePreset: "Cut",
        activePresetId: "walnut",
      });
      expect(steps()).toBe(3);
      undoKey(apply);
      expect(layer(1)).toEqual(typed);
      undoKey(apply);
      expect(layer(1)).toEqual(start);
      redoKey(apply);
      expect(layer(1)).toEqual(typed);
      redoKey(apply);
      expect(layer(1)).toEqual(applied);
      expect(drawn()).toBe(1);
    });

    it("applying after an undo leaves nothing to redo", () => {
      const { box, apply } = openWithMaterials();
      typeKeys(box("Score power"), "40");
      enter(box("Score power"));
      undoKey(apply);
      fireEvent.click(apply);
      const applied = layer(1);
      expect(useStore.getState().redoStack).toEqual([]);
      redoKey(apply);
      expect(layer(1)).toEqual(applied);
    });
  });
});
