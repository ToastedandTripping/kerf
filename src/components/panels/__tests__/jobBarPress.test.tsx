/**
 * Which presses the job bar's buttons act on. START, FRAME and RESUME take a keyboard or assistive
 * click, or a single click whose mousedown came while the button was already available. STOP and
 * PAUSE ignore nothing, and a press that began on PAUSE pauses even if it ends on RESUME. What each
 * button does is mocked: this is about whether it is asked to.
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
import { DEFAULT_LAYERS } from "../../../app/types";
import { beginJobSession } from "../../../lib/machine/jobSession";
import { pauseJob, resumeJob } from "../../../lib/machine/jobStream";
import { operatorStop } from "../../../lib/machine/operatorStop";
import { JobActionBar } from "../JobActionBar";

const starts = vi.mocked(beginJobSession);
const pauses = vi.mocked(pauseJob);
const resumes = vi.mocked(resumeJob);
const stops = vi.mocked(operatorStop);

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

const set = (patch: Partial<AppState>) => act(() => useStore.setState(patch));

function button(label: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === label
  );
  if (!found) throw new Error(`no ${label}`);
  return found;
}

/** A mouse click as a browser sends it: `detail` counts the clicks of this run of presses. */
function click(label: string, detail = 1): void {
  fireEvent.mouseDown(button(label), { detail });
  fireEvent.mouseUp(button(label), { detail });
  fireEvent.click(button(label), { detail });
}

beforeEach(() => {
  cleanup();
  useStore.setState(READY);
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe.each(["START", "FRAME"])("%s", (label) => {
  it("acts on a single click, and on a keyboard or assistive click", () => {
    render(<JobActionBar />);
    click(label);
    expect(starts).toHaveBeenCalledTimes(1);
    fireEvent.click(button(label), { detail: 0 });
    expect(starts).toHaveBeenCalledTimes(2);
  });

  it("ignores the second and third click of a run", () => {
    render(<JobActionBar />);
    click(label, 2);
    click(label, 3);
    expect(starts).not.toHaveBeenCalled();
  });

  it("ignores a press that began before it was available", () => {
    set({ gcodeStale: true });
    render(<JobActionBar />);
    expect(button(label).disabled).toBe(true);
    fireEvent.mouseDown(button(label), { detail: 1 });
    set({ gcodeStale: false });
    fireEvent.click(button(label), { detail: 1 });
    expect(starts).not.toHaveBeenCalled();
    click(label);
    expect(starts).toHaveBeenCalledTimes(1);
  });

  it("ignores a press held across its going away and coming back", () => {
    render(<JobActionBar />);
    fireEvent.mouseDown(button(label), { detail: 1 });
    set({ statusStale: true });
    set({ statusStale: false });
    fireEvent.click(button(label), { detail: 1 });
    expect(starts).not.toHaveBeenCalled();
  });

  it("is not armed again by a right press", () => {
    render(<JobActionBar />);
    fireEvent.mouseDown(button(label), { detail: 1 });
    set({ statusStale: true });
    set({ statusStale: false });
    fireEvent.mouseDown(button(label), { button: 2, detail: 1 });
    fireEvent.click(button(label), { detail: 1 });
    expect(starts).not.toHaveBeenCalled();
  });

  it("ignores a mouse click with no mousedown of its own", () => {
    render(<JobActionBar />);
    click(label);
    fireEvent.click(button(label), { detail: 1 });
    expect(starts).toHaveBeenCalledTimes(1);
  });
});

describe("PAUSE and RESUME", () => {
  const running: Partial<AppState> = { jobRunning: true, machineState: "run" };

  it("PAUSE takes every click", () => {
    set(running);
    render(<JobActionBar />);
    click("PAUSE", 1);
    click("PAUSE", 2);
    fireEvent.click(button("PAUSE"), { detail: 1 });
    fireEvent.click(button("PAUSE"), { detail: 0 });
    expect(pauses).toHaveBeenCalledTimes(4);
    expect(resumes).not.toHaveBeenCalled();
  });

  // PAUSE is a stop, so nothing the guard refuses on RESUME may be refused here. In each case the
  // press was never noted as begun on PAUSE, which is the only way to reach the guarded branch.
  it("PAUSE takes the second click of a double click whose first did nothing", () => {
    render(<JobActionBar />);
    // No job yet: PAUSE is disabled and the first click, mousedown and all, does nothing.
    expect(button("PAUSE").disabled).toBe(true);
    click("PAUSE", 1);
    expect(pauses).not.toHaveBeenCalled();
    // The job starts under the pointer; the second click arrives counted as 2.
    set(running);
    fireEvent.mouseUp(button("PAUSE"), { detail: 2 });
    fireEvent.click(button("PAUSE"), { detail: 2 });
    expect(pauses).toHaveBeenCalledTimes(1);
    expect(resumes).not.toHaveBeenCalled();
  });

  it("PAUSE takes a click whose mousedown came before it was available", () => {
    render(<JobActionBar />);
    expect(button("PAUSE").disabled).toBe(true);
    fireEvent.mouseDown(button("PAUSE"), { detail: 1 });
    set(running);
    fireEvent.mouseUp(button("PAUSE"), { detail: 1 });
    fireEvent.click(button("PAUSE"), { detail: 1 });
    expect(pauses).toHaveBeenCalledTimes(1);
    expect(resumes).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    "a mouse press that began on PAUSE pauses though it ends on RESUME (click %i)",
    (detail) => {
      set(running);
      render(<JobActionBar />);
      fireEvent.mouseDown(button("PAUSE"), { detail });
      set({ machineState: "hold" });
      fireEvent.mouseUp(button("RESUME"), { detail });
      fireEvent.click(button("RESUME"), { detail });
      expect(pauses).toHaveBeenCalledTimes(1);
      expect(resumes).not.toHaveBeenCalled();
      // The next press began on RESUME.
      click("RESUME");
      expect(resumes).toHaveBeenCalledTimes(1);
      expect(pauses).toHaveBeenCalledTimes(1);
    }
  );

  it("a Space press that began on PAUSE pauses though it ends on RESUME", () => {
    set(running);
    render(<JobActionBar />);
    fireEvent.keyDown(button("PAUSE"), { key: " " });
    set({ machineState: "hold" });
    fireEvent.keyDown(button("RESUME"), { key: " ", repeat: true });
    fireEvent.keyUp(button("RESUME"), { key: " " });
    fireEvent.click(button("RESUME"), { detail: 0 });
    expect(pauses).toHaveBeenCalledTimes(1);
    expect(resumes).not.toHaveBeenCalled();
  });

  it.each([
    ["Enter", () => void fireEvent.keyDown(button("RESUME"), { key: "Enter" })],
    ["focus leaving and an assistive click", () => void fireEvent.blur(button("RESUME"))],
  ])("a PAUSE press let go off the button is forgotten: then %s resumes", (_name, then) => {
    set(running);
    render(<JobActionBar />);
    fireEvent.mouseDown(button("PAUSE"), { detail: 1 });
    set({ machineState: "hold" });
    then();
    fireEvent.click(button("RESUME"), { detail: 0 });
    expect(resumes).toHaveBeenCalledTimes(1);
    expect(pauses).not.toHaveBeenCalled();
  });

  it("RESUME takes a single click that began on it, or a keyboard click", () => {
    set(running);
    render(<JobActionBar />);
    set({ machineState: "hold" });
    click("RESUME", 2);
    expect(resumes).not.toHaveBeenCalled();
    click("RESUME");
    expect(resumes).toHaveBeenCalledTimes(1);
    fireEvent.click(button("RESUME"), { detail: 0 });
    expect(resumes).toHaveBeenCalledTimes(2);
  });

  it("a press held from an earlier hold does not resume", () => {
    set({ ...running, machineState: "hold" });
    render(<JobActionBar />);
    fireEvent.mouseDown(button("RESUME"), { detail: 1 });
    set({ machineState: "run" });
    set({ machineState: "hold" });
    fireEvent.click(button("RESUME"), { detail: 1 });
    expect(resumes).not.toHaveBeenCalled();
  });
});

describe("STOP", () => {
  it("acts on every click, whatever began it and however many came before", () => {
    render(<JobActionBar />);
    click("STOP", 1);
    click("STOP", 2);
    fireEvent.click(button("STOP"), { detail: 1 });
    fireEvent.click(button("STOP"), { detail: 0 });
    expect(stops).toHaveBeenCalledTimes(4);
  });

  it("acts on a press that began before it was enabled", () => {
    set({ machineConnected: false, machineState: "disconnected" });
    render(<JobActionBar />);
    fireEvent.mouseDown(button("STOP"), { detail: 1 });
    set({ machineConnected: true, machineState: "idle" });
    fireEvent.click(button("STOP"), { detail: 1 });
    expect(stops).toHaveBeenCalledTimes(1);
  });
});
