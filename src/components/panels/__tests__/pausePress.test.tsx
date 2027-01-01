/**
 * The PAUSE/RESUME button resumes only on a press that began on RESUME, and a press that began on
 * PAUSE stops the job whatever else arrives before it ends. Checked with the app's real window
 * listeners, installed in main.tsx's order, and with the button really focused.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../lib/machine/jobSession", () => ({
  beginJobSession: vi.fn(() => Promise.resolve(null)),
  stopActiveSession: vi.fn(),
}));
vi.mock("../../../lib/machine/jobStream", () => ({
  streamJob: vi.fn(),
  pauseJob: vi.fn(() => Promise.resolve()),
  resumeJob: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../../lib/machine/operatorStop", () => ({
  operatorStop: vi.fn(() => Promise.resolve()),
}));

import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { AppState } from "../../../app/store";
import { pauseJob, resumeJob } from "../../../lib/machine/jobStream";
import { installStopKey } from "../../../lib/stopKey";
import { installFirstClickGuard } from "../../../lib/firstClick";
import { installKeyScope } from "../../../lib/keyScope";
import { JobActionBar } from "../JobActionBar";

const pauses = vi.mocked(pauseJob);
const resumes = vi.mocked(resumeJob);

const set = (patch: Partial<AppState>) => act(() => useStore.setState(patch));
const hold = () => set({ machineState: "hold" });
const run = () => set({ machineState: "run" });

let uninstalls: (() => void)[] = [];
let windowFocused = true;
let el: HTMLButtonElement;

/** How many times the job was stopped and resumed. */
function expectCalls(stopped: number, resumed: number): void {
  expect({ stopped: pauses.mock.calls.length, resumed: resumes.mock.calls.length }).toEqual({
    stopped,
    resumed,
  });
}

const pointer = { pointerId: 1, isPrimary: true, button: 0 };

const focus = () => {
  act(() => el.focus());
  expect(document.activeElement).toBe(el);
};

/** The start of a mouse press, with the focus a webview gives the button after mousedown. */
function pressDown(): void {
  fireEvent.pointerDown(el, pointer);
  fireEvent.mouseDown(el, { detail: 1 });
  focus();
}

/** The end of a mouse press on the button, and the click that follows it. */
function release(): void {
  fireEvent.pointerUp(el, pointer);
  fireEvent.mouseUp(el, { detail: 1 });
  fireEvent.click(el, { detail: 1 });
}

const spaceDown = (repeat = false) => fireEvent.keyDown(el, { key: " ", code: "Space", repeat });

/** Space comes up, and the browser clicks. */
function spaceUp(): void {
  fireEvent.keyUp(el, { key: " ", code: "Space" });
  fireEvent.click(el, { detail: 0 });
}

/** Enter clicks as it goes down, unless the key was prevented. */
function enter(repeat = false): void {
  if (fireEvent.keyDown(el, { key: "Enter", code: "Enter", repeat })) {
    fireEvent.click(el, { detail: 0 });
  }
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  windowFocused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => windowFocused);
  useStore.setState({
    machineConnected: true,
    machineState: "run",
    jobRunning: true,
    statusStale: false,
    stopOutcome: null,
  });
  // As main.tsx has them at load, and the app after it.
  uninstalls = [installStopKey(), installFirstClickGuard(), installKeyScope()];
  render(<JobActionBar />);
  const found = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === "PAUSE"
  );
  if (!found) throw new Error("no PAUSE");
  el = found;
});

afterEach(() => {
  cleanup();
  for (const uninstall of uninstalls) uninstall();
  vi.restoreAllMocks();
});

describe("a press that began on PAUSE stops the job", () => {
  it("by mouse, though focus is taken off the button before the click", () => {
    pressDown();
    hold();
    expect(el.textContent).toBe("RESUME");
    release();
    // The focus rule did run.
    expect(document.activeElement).not.toBe(el);
    expectCalls(1, 0);
  });

  it("by Space, with another key going down before it comes up", () => {
    focus();
    spaceDown();
    hold();
    spaceDown(true);
    fireEvent.keyDown(el, { key: "Shift", code: "ShiftLeft" });
    spaceUp();
    expectCalls(1, 0);
  });

  it("by mouse, with a key going down during it", () => {
    pressDown();
    hold();
    fireEvent.keyDown(el, { key: "Shift", code: "ShiftLeft" });
    release();
    expectCalls(1, 0);
  });

  it("by touch, whose mousedown comes only after the finger has lifted", () => {
    const touch = { ...pointer, pointerType: "touch" };
    fireEvent.pointerDown(el, touch);
    hold();
    fireEvent.pointerUp(el, touch);
    fireEvent.lostPointerCapture(el, touch);
    fireEvent.mouseDown(el, { detail: 1 });
    focus();
    fireEvent.mouseUp(el, { detail: 1 });
    fireEvent.click(el, { detail: 1 });
    expectCalls(1, 0);
  });

  it("by mouse, with the right button pressed during it", () => {
    pressDown();
    hold();
    fireEvent.pointerDown(el, { ...pointer, button: 2 });
    fireEvent.mouseDown(el, { button: 2, detail: 1 });
    fireEvent.contextMenu(el, { button: 2 });
    fireEvent.mouseUp(el, { button: 2, detail: 1 });
    release();
    expectCalls(1, 0);
  });

  it("by mouse, with a second finger put down during it", () => {
    pressDown();
    hold();
    fireEvent.pointerDown(el, { pointerId: 2, isPrimary: false, button: 0 });
    release();
    expectCalls(1, 0);
  });

  it("by a first Space press that is marked as a repeat", () => {
    focus();
    spaceDown(true);
    hold();
    spaceUp();
    expectCalls(1, 0);
  });

  it("by Space, though Enter clicks while it is still down", () => {
    focus();
    spaceDown();
    hold();
    enter();
    expectCalls(1, 0);
    spaceUp();
    expectCalls(2, 0);
  });

  it("though the button was disabled for a moment during it", () => {
    pressDown();
    set({ machineConnected: false });
    hold();
    set({ machineConnected: true });
    release();
    expectCalls(1, 0);
  });

  it("when it is the press that brings Kerf forward", () => {
    windowFocused = false;
    pressDown();
    hold();
    release();
    expectCalls(1, 0);
    // The first-click guard is in play: the same press made on RESUME is ignored.
    pressDown();
    release();
    expectCalls(1, 0);
  });
});

describe("Enter goes by the word as it goes down", () => {
  it("held across the change, it stops and does not then resume", () => {
    focus();
    enter();
    hold();
    enter(true);
    expectCalls(1, 0);
    enter();
    expectCalls(1, 1);
  });

  it("stops on PAUSE even if marked as a repeat", () => {
    focus();
    enter(true);
    expectCalls(1, 0);
  });
});

describe("a press that is over is not read again", () => {
  it("a mouse press that slid off: an assistive click resumes, and so does the next press", () => {
    pressDown();
    fireEvent.pointerUp(document.body, pointer);
    fireEvent.mouseUp(document.body, { detail: 1 });
    hold();
    fireEvent.click(el, { detail: 0 });
    expectCalls(0, 1);
    pressDown();
    release();
    expectCalls(0, 2);
  });

  it("a Space press that focus left in the middle of", () => {
    focus();
    spaceDown();
    fireEvent.blur(window);
    expect(document.activeElement).toBe(el.closest("[data-motion-panel]"));
    hold();
    fireEvent.click(el, { detail: 0 });
    expectCalls(0, 1);
  });

  it("a Space press that came up with no click", async () => {
    focus();
    spaceDown();
    fireEvent.keyUp(el, { key: " ", code: "Space" });
    await act(() => new Promise((done) => setTimeout(done, 5)));
    hold();
    fireEvent.click(el, { detail: 0 });
    expectCalls(0, 1);
  });

  it("a right press, which is never noted", () => {
    fireEvent.pointerDown(el, { ...pointer, button: 2 });
    fireEvent.mouseDown(el, { button: 2, detail: 1 });
    hold();
    // From an engine that sends no pointer event.
    fireEvent.mouseDown(el, { detail: 1 });
    fireEvent.click(el, { detail: 1 });
    expectCalls(0, 1);
  });
});

describe("RESUME", () => {
  it("a mouse press that began on it resumes", () => {
    hold();
    pressDown();
    release();
    expectCalls(0, 1);
  });

  it("a Space press that began on it resumes", () => {
    hold();
    focus();
    spaceDown();
    spaceUp();
    expectCalls(0, 1);
  });

  it("a press that began on it stops if the button reads PAUSE by the click", () => {
    hold();
    focus();
    spaceDown();
    run();
    spaceUp();
    expectCalls(1, 0);
  });
});
