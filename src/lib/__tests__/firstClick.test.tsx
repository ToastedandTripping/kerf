/**
 * Which presses reach the app when the window did not have focus. Events are dispatched in the
 * order a browser sends them, each with its own `timeStamp`, through the DOM and React; only
 * `document.hasFocus` and the commands behind the job bar are mocked.
 *
 * What this cannot show: that WKWebView delivers the click that activates the window, what it
 * reports about focus at that moment, or that a browser's own controls stay put after
 * preventDefault. Those are owner checks on the Mac.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { useState } from "react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../machine/jobSession", () => ({
  beginJobSession: vi.fn(() => Promise.resolve(null)),
  stopActiveSession: vi.fn(),
}));
vi.mock("../machine/jobStream", () => ({
  streamJob: vi.fn(),
  pauseJob: vi.fn(() => Promise.resolve()),
  resumeJob: vi.fn(() => Promise.resolve()),
}));
vi.mock("../machine/operatorStop", () => ({
  operatorStop: vi.fn(() => Promise.resolve()),
}));

import { render, cleanup, act, screen } from "@testing-library/react";
import { useStore } from "../../app/store";
import type { AppState } from "../../app/store";
import { DEFAULT_LAYERS } from "../../app/types";
import { AppErrorBoundary } from "../../app/AppErrorBoundary";
import { JobActionBar } from "../../components/panels/JobActionBar";
import { beginJobSession } from "../machine/jobSession";
import { pauseJob, resumeJob } from "../machine/jobStream";
import { operatorStop } from "../machine/operatorStop";
import { installFirstClickGuard } from "../firstClick";

const starts = vi.mocked(beginJobSession);
const pauses = vi.mocked(pauseJob);
const resumes = vi.mocked(resumeJob);
const stops = vi.mocked(operatorStop);

let windowFocused: boolean;
/** The page's clock in ms. Every press takes a later time than the one before. */
let clock: number;
let uninstall: () => void;

const later = () => (clock += 1000);

interface Sent {
  at?: number;
  detail?: number;
  x?: number;
  y?: number;
  button?: number;
  pointerId?: number;
  pointerType?: string;
  isPrimary?: boolean;
}

function stamp<E extends Event>(event: E, fields: Record<string, unknown>): E {
  for (const [key, value] of Object.entries(fields)) {
    Object.defineProperty(event, key, { value });
  }
  return event;
}

/** Dispatch one mouse or pointer event. Returns whether its default was prevented. */
function send(target: EventTarget, type: string, sent: Sent = {}): boolean {
  const { at = clock, detail = 0, x = 0, y = 0, button = 0 } = sent;
  const { pointerId = 1, pointerType = "mouse", isPrimary = true } = sent;
  const event = stamp(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      detail,
      button,
      clientX: x,
      clientY: y,
    }),
    { timeStamp: at, ...(type.startsWith("pointer") ? { pointerId, pointerType, isPrimary } : {}) }
  );
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

const tick = (ms = 0) => act(() => void vi.advanceTimersByTime(ms));

/**
 * One left press and release. A prevented pointerdown sends no mousedown or mouseup, as the Pointer
 * Events standard has it; `compatAnyway` is an engine that sends them regardless.
 */
function press(target: Element, sent: Sent & { compatAnyway?: boolean } = {}): void {
  const { at = later(), detail = 1, compatAnyway = false, ...where } = sent;
  const down = { at, ...where };
  const up = { at: at + 40, ...where };
  const compat = !send(target, "pointerdown", down) || compatAnyway;
  if (compat) send(target, "mousedown", { ...down, detail });
  send(target, "pointerup", up);
  if (compat) send(target, "mouseup", { ...up, detail });
  send(target, "click", { ...up, detail });
  if (detail === 2) send(target, "dblclick", { ...up, detail });
  // Past the end of the press.
  tick(500);
}

function focusWindow(at: number = clock): void {
  windowFocused = true;
  act(() => void window.dispatchEvent(stamp(new Event("focus"), { timeStamp: at })));
}

function blurWindow(): void {
  windowFocused = false;
  act(() => void window.dispatchEvent(stamp(new Event("blur"), { timeStamp: clock })));
}

let did: string[];
const note = (what: string) => () => {
  did.push(what);
};

function Controls() {
  return (
    <div onContextMenu={note("contextmenu")}>
      <button onClick={note("click")}>button</button>
      <button onMouseDown={note("mousedown")}>hold</button>
      <div
        data-testid="canvas"
        onPointerDown={note("pointerdown")}
        onPointerUp={note("pointerup")}
        onPointerMove={note("pointermove")}
        onDoubleClick={note("dblclick")}
        onClick={note("canvas click")}
      />
      <input type="checkbox" aria-label="box" onChange={note("checkbox")} />
      <label>
        words
        <input type="checkbox" onChange={note("label")} />
      </label>
      <input type="color" aria-label="colour" onClick={note("colour")} />
      <input type="text" aria-label="text" />
      <input type="range" aria-label="range" />
      <select aria-label="select">
        <option>one</option>
      </select>
      <div data-testid="backdrop" onClick={note("backdrop")} />
      <button data-stop-control onClick={note("stop")}>
        <span data-testid="stop-inside">halt</span>
      </button>
    </div>
  );
}

const plain = () => screen.getByRole("button", { name: "button" });
const canvas = () => screen.getByTestId("canvas");
const halt = () => screen.getByTestId("stop-inside");

const KINDS: [string, () => Element, string][] = [
  ["a button", plain, "click"],
  ["a button acting on mousedown", () => screen.getByText("hold"), "mousedown"],
  ["a canvas press", canvas, "pointerdown"],
  ["a canvas release", canvas, "pointerup"],
  ["a checkbox", () => screen.getByLabelText("box"), "checkbox"],
  ["a label", () => screen.getByText("words"), "label"],
  ["a colour picker", () => screen.getByLabelText("colour"), "colour"],
  ["a click-away backdrop", () => screen.getByTestId("backdrop"), "backdrop"],
];

/** The controls a browser works by itself, on the press. Preventing the press stops it. */
const NATIVE = ["text", "range", "select"];

beforeEach(() => {
  cleanup();
  vi.useFakeTimers();
  vi.clearAllMocks();
  windowFocused = true;
  clock = 100_000;
  did = [];
  vi.spyOn(document, "hasFocus").mockImplementation(() => windowFocused);
  uninstall = installFirstClickGuard();
});

afterEach(() => {
  cleanup();
  uninstall();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the setting and the install", () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, "../../..", file), "utf8");

  it("the window takes the first mouse", () => {
    const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
    expect(conf.app.windows[0].acceptFirstMouse).toBe(true);
  });

  it("main.tsx installs the guard once, before React renders", () => {
    const main = read("src/main.tsx");
    expect(main.match(/^installFirstClickGuard\(\);$/gm)).toHaveLength(1);
    expect(main.indexOf("\ninstallFirstClickGuard();")).toBeLessThan(
      main.indexOf("ReactDOM.createRoot")
    );
  });

  it("installing twice adds nothing, and the one uninstall removes it", () => {
    installFirstClickGuard();
    uninstall();
    render(<Controls />);
    windowFocused = false;
    press(plain());
    expect(did).toEqual(["click"]);
  });
});

describe("every kind of control", () => {
  it.each(KINDS)("%s acts while the window has focus", (_name, target, effect) => {
    render(<Controls />);
    press(target());
    expect(did).toContain(effect);
  });

  it.each(KINDS)("%s ignores a press made without focus", (_name, target) => {
    render(<Controls />);
    blurWindow();
    press(target());
    expect(did).toEqual([]);
  });

  it.each(KINDS)("%s ignores it on an engine that still sends mouse events", (_name, target) => {
    render(<Controls />);
    blurWindow();
    press(target(), { compatAnyway: true });
    expect(did).toEqual([]);
  });

  it.each(NATIVE)("the %s control's own press is prevented only without focus", (label) => {
    render(<Controls />);
    const control = screen.getByLabelText(label);
    expect(send(control, "pointerdown", { at: later() })).toBe(false);
    expect(send(control, "mousedown", { detail: 1 })).toBe(false);
    blurWindow();
    expect(send(control, "pointerdown", { at: later() })).toBe(true);
    expect(send(control, "mousedown", { detail: 1 })).toBe(true);
  });

  it.each([true, false])("a right press opens the menu only with focus: %s", (focused) => {
    render(<Controls />);
    if (!focused) blurWindow();
    const at = later();
    const right = { at, button: 2, detail: 1 };
    send(canvas(), "pointerdown", right);
    send(canvas(), "mousedown", right);
    send(canvas(), "contextmenu", { at, button: 2 });
    send(canvas(), "pointerup", right);
    send(canvas(), "mouseup", right);
    send(canvas(), "auxclick", right);
    tick();
    expect(did.includes("contextmenu")).toBe(focused);
  });
});

describe("STOP", () => {
  it("acts on the press that brings Kerf forward, wherever inside it the press lands", () => {
    render(<Controls />);
    blurWindow();
    press(halt());
    expect(did).toEqual(["stop"]);
  });

  it("is never prevented or held back, pointer or mouse, press or release", () => {
    render(<Controls />);
    blurWindow();
    press(plain());
    const types = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"];
    expect(types.map((type) => send(halt(), type, { detail: 1 }))).toEqual(types.map(() => false));
  });

  it("is let through in the events of a press that began elsewhere and is still held", () => {
    render(<Controls />);
    blurWindow();
    send(plain(), "pointerdown", { at: later() });
    const types = ["mousedown", "mouseup", "click", "dblclick", "contextmenu", "touchend"];
    const prevented = [...types, "pointerup"].map((type) => send(halt(), type, { detail: 1 }));
    expect(prevented).not.toContain(true);
    expect(did).toContain("stop");
  });

  it("acts while an ignored press is still held by a release that never came", () => {
    render(<Controls />);
    blurWindow();
    send(plain(), "pointerdown", { at: later() });
    press(halt());
    expect(did).toEqual(["stop"]);
  });

  it("an element that lost the attribute still takes every click made with focus", () => {
    render(<Controls />);
    screen.getByText("halt").parentElement!.removeAttribute("data-stop-control");
    press(halt());
    expect(did).toEqual(["stop"]);
  });
});

const READY: Partial<AppState> = {
  objects: [],
  layers: DEFAULT_LAYERS,
  machineConnected: true,
  machineState: "idle",
  jobRunning: false,
  jobProgress: 0,
  gcodeResult: {
    gcode: "G1 X10 Y20\nG1 X50 Y80",
    moves: [
      { x: 10, y: 20, moveType: "cut", speed: 100, power: 50 },
      { x: 50, y: 80, moveType: "cut", speed: 100, power: 50 },
    ],
    totalDistance: 100,
    cutDistance: 100,
    travelDistance: 0,
    estimatedTimeSecs: 10,
    lineCount: 2,
  },
  gcodeStale: false,
  workspaceWidth: 500,
  workspaceHeight: 300,
  originTop: false,
  workspaceVerified: true,
  grblLaserMode: true,
  statusStale: false,
  motionPending: false,
  // Homing read as off: START refuses a machine whose homing is unread.
  homingSetting: "off",
  trustHomed: false,
  stopOutcome: null,
};

const named = (name: string) => screen.getByRole("button", { name });

describe("the job bar and the crash screen", () => {
  beforeEach(() => {
    useStore.setState(READY);
  });

  it("one press on STOP stops with the window behind", () => {
    render(<JobActionBar />);
    blurWindow();
    press(named("STOP"));
    expect(stops).toHaveBeenCalledTimes(1);
  });

  it.each(["START", "FRAME"])("%s does nothing until the window has focus", (label) => {
    render(<JobActionBar />);
    blurWindow();
    press(named(label));
    expect(starts).not.toHaveBeenCalled();
    focusWindow(later());
    press(named(label));
    expect(starts).toHaveBeenCalledTimes(1);
  });

  const running = () => useStore.setState({ machineState: "run", jobRunning: true });
  const held = () => useStore.setState({ machineState: "hold", jobRunning: true });

  it("PAUSE acts on the press that brings Kerf forward, and on a quick second one", () => {
    running();
    render(<JobActionBar />);
    blurWindow();
    press(named("PAUSE"));
    expect(pauses).toHaveBeenCalledTimes(1);
    focusWindow(clock);
    press(named("PAUSE"), { at: clock + 200, detail: 2 });
    expect(pauses).toHaveBeenCalledTimes(2);
  });

  it("RESUME does nothing until the window has focus", () => {
    held();
    render(<JobActionBar />);
    blurWindow();
    press(named("RESUME"));
    expect([resumes.mock.calls.length, pauses.mock.calls.length]).toEqual([0, 0]);
    focusWindow(later());
    press(named("RESUME"));
    expect(resumes).toHaveBeenCalledTimes(1);
  });

  it("a press from behind that began on PAUSE pauses though it ends on RESUME", () => {
    running();
    render(<JobActionBar />);
    blurWindow();
    const at = later();
    send(named("PAUSE"), "pointerdown", { at });
    send(named("PAUSE"), "mousedown", { at, detail: 1 });
    act(held);
    send(named("RESUME"), "pointerup", { at });
    send(named("RESUME"), "mouseup", { at, detail: 1 });
    send(named("RESUME"), "click", { at, detail: 1 });
    expect([pauses.mock.calls.length, resumes.mock.calls.length]).toEqual([1, 0]);
  });

  it("a press from behind that began on RESUME does nothing though it ends on PAUSE", () => {
    held();
    render(<JobActionBar />);
    blurWindow();
    const at = later();
    send(named("RESUME"), "pointerdown", { at });
    act(running);
    expect(send(named("PAUSE"), "pointerup", { at })).toBe(true);
    expect(send(named("PAUSE"), "mouseup", { at, detail: 1 })).toBe(true);
    expect(send(named("PAUSE"), "click", { at, detail: 1 })).toBe(true);
    expect([pauses.mock.calls.length, resumes.mock.calls.length]).toEqual([0, 0]);
  });

  it("the crash screen's STOP acts on the first press, and its Retry does not", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let broken = true;
    function Child() {
      if (broken) throw new Error("boom");
      return <p>recovered</p>;
    }
    render(
      <AppErrorBoundary>
        <Child />
      </AppErrorBoundary>
    );
    broken = false;
    blurWindow();
    press(named("STOP"));
    expect(stops).toHaveBeenCalledTimes(1);
    press(named("Retry"));
    expect(screen.queryByText("recovered")).toBeNull();
    focusWindow(later());
    press(named("Retry"));
    expect(screen.queryByText("recovered")).toBeTruthy();
  });
});

describe("the order of focus and press", () => {
  /** A button press `after` ms after the window's focus event; negative is a button that went
   *  down before the page was told. */
  it.each([
    [-3000, []],
    [-1, []],
    [0, []],
    [149, []],
    [150, ["click"]],
    [200, ["click"]],
  ])("a press %i ms after focus returns", (after, expected) => {
    render(<Controls />);
    blurWindow();
    focusWindow(200_000);
    press(plain(), { at: 200_000 + after });
    expect(did).toEqual(expected);
  });

  it("a press that arrives before the focus event stays ignored through its release", () => {
    render(<Controls />);
    blurWindow();
    const at = later();
    send(plain(), "pointerdown", { at });
    focusWindow(at + 2);
    send(plain(), "pointerup", { at: at + 400 });
    send(plain(), "click", { at: at + 400, detail: 1 });
    expect(did).toEqual([]);
  });

  it("an old mousedown time ignores the click a late pointerdown time let through", () => {
    render(<Controls />);
    blurWindow();
    focusWindow(200_000);
    send(canvas(), "pointerdown", { at: 200_400 });
    send(canvas(), "mousedown", { at: 199_980, detail: 1 });
    send(canvas(), "pointerup", { at: 200_440 });
    send(canvas(), "mouseup", { at: 200_440, detail: 1 });
    send(canvas(), "click", { at: 200_440, detail: 1 });
    // The release still reaches what saw the press, so no drag is left open.
    expect(did).toEqual(["pointerdown", "pointerup"]);
  });

  it("a page that has not had focus since it loaded ignores the press", () => {
    render(<Controls />);
    windowFocused = false;
    press(plain());
    expect(did).toEqual([]);
  });

  it("a blur with no focus after it costs one press while the page reports focus", () => {
    render(<Controls />);
    blurWindow();
    windowFocused = true;
    press(plain());
    expect(did).toEqual([]);
    press(plain());
    expect(did).toEqual(["click"]);
  });

  it("a press made while the page reports no focus does not use the blur up", () => {
    render(<Controls />);
    blurWindow();
    press(plain());
    windowFocused = true;
    press(plain());
    expect(did).toEqual([]);
  });

  it("an element's focus and blur say nothing about the window", () => {
    render(<Controls />);
    const field = screen.getByLabelText("text");
    act(() => void field.dispatchEvent(stamp(new Event("blur"), { timeStamp: clock })));
    press(plain(), { at: 300_000 });
    act(() => void field.dispatchEvent(stamp(new Event("focus"), { timeStamp: 400_000 })));
    press(plain(), { at: 400_010 });
    expect(did).toEqual(["click", "click"]);
  });
});

describe("one press, from start to end", () => {
  it("a drag begun without focus reaches nothing but its moves", () => {
    render(<Controls />);
    blurWindow();
    const at = later();
    send(canvas(), "pointerdown", { at });
    focusWindow(at + 5);
    send(canvas(), "pointermove", { at: at + 600, x: 80 });
    send(canvas(), "pointerup", { at: at + 900, x: 80 });
    send(canvas(), "click", { at: at + 900, x: 80, detail: 1 });
    expect(did).toEqual(["pointermove"]);
  });

  it("a release that never arrives leaves the next press working", () => {
    render(<Controls />);
    blurWindow();
    send(canvas(), "pointerdown", { at: later() });
    focusWindow(later());
    press(canvas());
    expect(did).toEqual(["pointerdown", "pointerup", "canvas click"]);
  });

  it("a release that never arrives costs at most one click without a pointer", () => {
    render(<Controls />);
    blurWindow();
    send(plain(), "pointerdown", { at: later() });
    focusWindow(later());
    send(plain(), "click", { detail: 1 });
    tick();
    send(plain(), "click", { detail: 1 });
    expect(did).toEqual(["click"]);
  });

  it.each([
    ["pointerup", 499, []],
    ["pointerup", 500, ["click"]],
    ["pointercancel", 500, ["click"]],
    ["mouseup", 500, ["click"]],
  ])("after %s the press lasts until %i ms", (end, wait, expected) => {
    render(<Controls />);
    blurWindow();
    send(plain(), "pointerdown", { at: later() });
    send(plain(), end);
    tick(wait);
    send(plain(), "click", { detail: 1 });
    expect(did).toEqual(expected);
  });

  it("a mouse press with no pointer events is ignored to its end too", () => {
    render(<Controls />);
    blurWindow();
    const at = later();
    send(plain(), "mousedown", { at, detail: 1 });
    send(plain(), "mouseup", { at, detail: 1 });
    send(plain(), "click", { at, detail: 1 });
    send(plain(), "dblclick", { at, detail: 2 });
    expect(did).toEqual([]);
    tick();
    send(plain(), "click", { detail: 1 });
    expect(did).toEqual(["click"]);
  });

  it("a second finger does not let the first one's press through", () => {
    render(<Controls />);
    blurWindow();
    const at = later();
    const first = { at, pointerId: 7, pointerType: "touch" };
    send(plain(), "pointerdown", first);
    focusWindow(at);
    const second = { at: at + 800, pointerId: 8, pointerType: "touch", isPrimary: false };
    expect(send(canvas(), "pointerdown", second)).toBe(false);
    send(canvas(), "pointerup", second);
    expect(send(plain(), "pointerup", first)).toBe(true);
    send(plain(), "click", { at: at + 900, detail: 1 });
    expect(did).toEqual(["pointerdown", "pointerup"]);
  });

  it("a tap without focus loses its touch events and its late click", () => {
    render(<Controls />);
    const heard: string[] = [];
    for (const type of ["touchstart", "touchend", "touchcancel"]) {
      canvas().addEventListener(type, () => heard.push(type));
    }
    const touch = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      act(() => void canvas().dispatchEvent(event));
      return event.defaultPrevented;
    };
    blurWindow();
    const tap = { at: later(), pointerType: "touch", pointerId: 3 };
    send(canvas(), "pointerdown", tap);
    expect(touch("touchstart")).toBe(true);
    send(canvas(), "pointerup", tap);
    expect(touch("touchend")).toBe(true);
    expect(touch("touchcancel")).toBe(true);
    tick(400);
    send(canvas(), "click", { detail: 1 });
    expect([heard, did]).toEqual([[], []]);
  });
});

describe("the rest of a run of clicks", () => {
  /** A press that brings Kerf forward at (100, 100); the window has focus 10 ms later. */
  function forward(): number {
    render(<Controls />);
    blurWindow();
    const at = later();
    press(canvas(), { at, x: 100, y: 100 });
    focusWindow(at + 10);
    return at;
  }
  const clicks = () => did.filter((what) => what === "canvas click").length;

  it.each([
    [300, 100, 100],
    [499, 105, 95],
  ])("a second press is ignored: %i ms later at %i, %i", (after, x, y) => {
    const at = forward();
    press(canvas(), { at: at + after, x, y, detail: 2 });
    expect(did).toEqual([]);
  });

  it.each([
    [500, 100, 100],
    [300, 106, 100],
    [300, 100, 94],
  ])("is a press of its own: %i ms later at %i, %i", (after, x, y) => {
    const at = forward();
    press(canvas(), { at: at + after, x, y });
    expect(clicks()).toBe(1);
  });

  it("goes on while each press follows the last, whatever the system counts", () => {
    const at = forward();
    press(canvas(), { at: at + 400, x: 104, y: 100 });
    press(canvas(), { at: at + 800, x: 108, y: 100 });
    press(canvas(), { at: at + 1200, x: 108, y: 104 });
    expect(did).toEqual([]);
    press(canvas(), { at: at + 1700, x: 108, y: 104 });
    expect(clicks()).toBe(1);
  });

  it("holds its second and third click where the system's double-click time is long", () => {
    const at = forward();
    press(canvas(), { at: at + 900, x: 100, y: 100, detail: 2 });
    press(canvas(), { at: at + 1800, x: 100, y: 100, detail: 3 });
    expect([clicks(), did.includes("dblclick")]).toEqual([0, false]);
    press(canvas(), { at: at + 3000, x: 100, y: 100 });
    expect(clicks()).toBe(1);
  });

  it("is over once a new run starts: the user's own double click then works", () => {
    const at = forward();
    press(canvas(), { at: at + 2000, x: 100, y: 100 });
    press(canvas(), { at: at + 2200, x: 100, y: 100, detail: 2 });
    expect([clicks(), did.includes("dblclick")]).toEqual([2, true]);
  });
});

/** A window over some controls. It closes on the first click of Cancel or of its backdrop, so a
 *  second click at the same place lands on what was behind it: here, sent to it directly. */
function Window() {
  const [open, setOpen] = useState(true);
  const close = () => {
    did.push("closed");
    setOpen(false);
  };
  return (
    <div>
      <button onClick={note("fire")}>
        <span data-testid="fire-inside">Fire</span>
      </button>
      <div
        data-testid="surface"
        onPointerDown={note("pointerdown")}
        onClick={note("surface click")}
        onDoubleClick={note("dblclick")}
      />
      <input type="text" aria-label="words" />
      <button data-stop-control onClick={note("stop")}>
        halt
      </button>
      {open && (
        <div data-testid="shade" onClick={(e) => e.target === e.currentTarget && close()}>
          <button onClick={close}>Cancel</button>
        </div>
      )}
    </div>
  );
}

describe("a later click of a run counts only where the run began", () => {
  const fire = () => screen.getByRole("button", { name: "Fire" });
  const surface = () => screen.getByTestId("surface");
  const words = () => screen.getByLabelText("words");
  const halted = () => screen.getByRole("button", { name: "halt" });
  const cancel = () => screen.getByRole("button", { name: "Cancel" });
  const shade = () => screen.getByTestId("shade");

  /** A click that closes the window. Returns the time of the press. */
  function closeBy(on: () => Element): number {
    render(<Window />);
    const at = later();
    press(on(), { at });
    expect(did).toEqual(["closed"]);
    did = [];
    return at;
  }

  it.each([
    ["Cancel", cancel],
    ["the backdrop", shade],
  ])("the second half of a double click on %s presses nothing behind it", (_name, on) => {
    const at = closeBy(on);
    press(fire(), { at: at + 150, detail: 2 });
    expect(did).toEqual([]);
  });

  it("nor does it reach the canvas, not even its pointerdown", () => {
    const at = closeBy(cancel);
    press(surface(), { at: at + 150, detail: 2 });
    expect(did).toEqual([]);
  });

  it("a third and a fourth click are part of the run too", () => {
    const at = closeBy(cancel);
    press(fire(), { at: at + 300, detail: 2 });
    press(fire(), { at: at + 600, detail: 3 });
    press(surface(), { at: at + 900, detail: 4 });
    expect(did).toEqual([]);
  });

  it("holds by the system's count where its double-click time is long", () => {
    const at = closeBy(cancel);
    press(fire(), { at: at + 900, detail: 2 });
    press(fire(), { at: at + 1800, detail: 3 });
    expect(did).toEqual([]);
  });

  it("holds the canvas by the count an engine puts on pointerdown", () => {
    const at = closeBy(cancel);
    expect(send(surface(), "pointerdown", { at: at + 900, detail: 2 })).toBe(true);
    expect(did).toEqual([]);
  });

  it("a press the system counts as new, later or further off, works", () => {
    const at = closeBy(cancel);
    press(fire(), { at: at + 600 });
    press(surface(), { at: at + 700, x: 40 });
    expect(did).toEqual(["fire", "pointerdown", "surface click"]);
  });

  it("STOP takes the second click", () => {
    const at = closeBy(cancel);
    press(halted(), { at: at + 150, detail: 2 });
    expect(did).toEqual(["stop"]);
  });

  it("a run that began on STOP presses nothing else", () => {
    render(<Window />);
    const at = later();
    press(halted(), { at });
    press(fire(), { at: at + 150, detail: 2 });
    expect(did).toEqual(["stop"]);
  });

  it("double and triple clicks on one button all count, its contents and edge alike", () => {
    render(<Window />);
    const at = later();
    press(screen.getByTestId("fire-inside"), { at });
    press(fire(), { at: at + 150, detail: 2 });
    press(screen.getByTestId("fire-inside"), { at: at + 300, detail: 3 });
    expect(did).toEqual(["fire", "fire", "fire"]);
  });

  it("a double click on the canvas still reaches it", () => {
    render(<Window />);
    const at = later();
    press(surface(), { at });
    press(surface(), { at: at + 150, detail: 2 });
    expect(did.filter((what) => what === "dblclick")).toHaveLength(1);
    expect(did.filter((what) => what === "pointerdown")).toHaveLength(2);
  });

  it("selecting a word in a field is left alone", () => {
    render(<Window />);
    const at = later();
    press(words(), { at });
    const second = { at: at + 150, detail: 2 };
    expect(send(words(), "pointerdown", second)).toBe(false);
    expect(send(words(), "mousedown", second)).toBe(false);
  });
});

it("a STOP click with no press of its own passes though an ignored press began around it", () => {
  render(
    <div data-testid="row">
      <button data-stop-control onClick={note("stop")}>
        halt
      </button>
    </div>
  );
  blurWindow();
  send(screen.getByTestId("row"), "pointerdown", { at: later() });
  send(screen.getByRole("button", { name: "halt" }), "click", { detail: 1 });
  expect(did).toEqual(["stop"]);
});

describe("keyboard and assistive clicks", () => {
  it.each([
    ["a click a keyboard or a script makes", 0],
    ["an assistive click with no pointer before it", 1],
  ])("%s passes without focus", (_name, detail) => {
    render(<Controls />);
    blurWindow();
    press(plain());
    send(plain(), "click", { detail });
    expect(did).toEqual(["click"]);
  });

  it("an assistive press that sends pointer events passes with focus", () => {
    render(<Controls />);
    press(plain());
    expect(did).toEqual(["click"]);
  });

  it("a key pressed during an ignored press is heard, and so is its click", () => {
    render(<Controls />);
    const keys = vi.fn();
    window.addEventListener("keydown", keys);
    blurWindow();
    send(canvas(), "pointerdown", { at: later() });
    const key = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    act(() => void plain().dispatchEvent(key));
    send(plain(), "click", { detail: 0 });
    window.removeEventListener("keydown", keys);
    expect([keys.mock.calls.length, key.defaultPrevented]).toEqual([1, false]);
    expect(did).toEqual(["click"]);
  });
});
