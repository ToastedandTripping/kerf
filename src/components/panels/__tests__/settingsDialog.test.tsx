/**
 * Preferences never stores a grid or bed Kerf cannot work with, and a bed size
 * changed there has to be confirmed again before START or jogging trusts it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

vi.mock("../../../lib/endSound", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/endSound")>()),
  playEndTone: vi.fn(),
}));

import { useStore } from "../../../app/store";
import { playEndTone } from "../../../lib/endSound";
import { SettingsDialog } from "../SettingsDialog";

const start = useStore.getState();
const onClose = vi.fn();

beforeEach(() => {
  useStore.setState({
    workspaceWidth: 500,
    workspaceHeight: 300,
    gridSize: 10,
    machineConnected: true,
    workspaceVerified: true,
  });
});

afterEach(() => {
  cleanup();
  onClose.mockReset();
  vi.mocked(playEndTone).mockReset();
  vi.unstubAllGlobals();
  localStorage.removeItem("kerf-canvas-scroll");
  localStorage.removeItem("kerf-end-sound");
  useStore.setState(start, true);
});

const WIDTH = 0;
const HEIGHT = 1;
const GRID = 2;
type Typed = Record<number, string>;

/** Types into the boxes, by their order on screen, and presses Save. */
function save(typed: Typed) {
  const { container } = render(<SettingsDialog open onClose={onClose} />);
  const boxes = container.querySelectorAll("input");
  for (const [i, text] of Object.entries(typed)) {
    fireEvent.change(boxes[Number(i)], { target: { value: text } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
}

function stored() {
  const s = useStore.getState();
  return { width: s.workspaceWidth, height: s.workspaceHeight, grid: s.gridSize };
}
const UNCHANGED = { width: 500, height: 300, grid: 10 };

describe("Preferences refuses what Kerf cannot use", () => {
  it.each<[string, Typed]>([
    ["a minus grid", { [GRID]: "-5" }],
    ["a tiny grid", { [GRID]: "0.0001" }],
    ["a grid just under the floor", { [GRID]: "0.49" }],
    ["a minus bed width", { [WIDTH]: "-400" }],
    ["a minus bed height", { [HEIGHT]: "-200" }],
    ["a width with a letter in it", { [WIDTH]: "40o" }],
    ["a good width beside a bad grid", { [WIDTH]: "400", [GRID]: "-5" }],
  ])("%s stores nothing", (_name, typed) => {
    save(typed);
    expect(stored()).toEqual(UNCHANGED);
    expect(useStore.getState().workspaceVerified).toBe(true);
  });

  it.each<[Typed, string]>([
    [{ [WIDTH]: "0" }, "Width must be a number above 0. Nothing was saved."],
    [{ [HEIGHT]: "" }, "Height must be a number above 0. Nothing was saved."],
    [{ [GRID]: "-5" }, "Grid Size must be 0.5 mm or more. Nothing was saved."],
  ])("%o says why and stays open", (typed, words) => {
    save(typed);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(words);
  });

  it("good numbers are stored and the window closes", () => {
    save({ [WIDTH]: "400.5", [HEIGHT]: "200", [GRID]: "0.5" });
    expect(stored()).toEqual({ width: 400.5, height: 200, grid: 0.5 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("is titled Preferences, as the menu that opens it is", () => {
    render(<SettingsDialog open onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: "Preferences" })).toBeTruthy();
    expect(screen.queryByText("Settings")).toBeNull();
  });

  it("each box has a spoken name", () => {
    render(<SettingsDialog open onClose={onClose} />);
    for (const name of ["Width (mm)", "Height (mm)", "Grid Size (mm)"]) {
      expect(screen.getByRole("textbox", { name })).toBeTruthy();
    }
  });
});

describe("a bed size changed in Preferences is not a confirmed one", () => {
  it.each<[string, Typed]>([
    ["width", { [WIDTH]: "600" }],
    ["height", { [HEIGHT]: "400" }],
  ])("a changed %s has to be confirmed again", (_name, typed) => {
    save(typed);
    expect(useStore.getState().workspaceVerified).toBe(false);
  });

  it("a changed grid leaves the confirmed bed alone", () => {
    save({ [GRID]: "5" });
    expect(stored()).toEqual({ ...UNCHANGED, grid: 5 });
    expect(useStore.getState().workspaceVerified).toBe(true);
  });
});

describe("Scrolling on the bed", () => {
  const box = () =>
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Scrolling on the bed" });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const kept = () => localStorage.getItem("kerf-canvas-scroll");

  it("starts on moving the view, with zooming as the other choice", () => {
    render(<SettingsDialog open onClose={onClose} />);
    expect(box().value).toBe("move");
    expect([...box().options].map((o) => o.text)).toEqual(["Moves the view", "Zooms"]);
  });

  it("is stored on Save and shown the next time", () => {
    const { rerender } = render(<SettingsDialog open onClose={onClose} />);
    fireEvent.change(box(), { target: { value: "zoom" } });
    expect(kept()).toBeNull();
    press("Save");
    expect(kept()).toBe("zoom");
    rerender(<SettingsDialog open={false} onClose={onClose} />);
    rerender(<SettingsDialog open onClose={onClose} />);
    expect(box().value).toBe("zoom");
    fireEvent.change(box(), { target: { value: "move" } });
    press("Save");
    expect(kept()).toBe("move");
  });

  it("Cancel stores nothing, and the choice is forgotten", () => {
    const { rerender } = render(<SettingsDialog open onClose={onClose} />);
    fireEvent.change(box(), { target: { value: "zoom" } });
    press("Cancel");
    expect(kept()).toBeNull();
    rerender(<SettingsDialog open={false} onClose={onClose} />);
    rerender(<SettingsDialog open onClose={onClose} />);
    expect(box().value).toBe("move");
  });

  it("a refused grid stores no choice either", () => {
    render(<SettingsDialog open onClose={onClose} />);
    fireEvent.change(box(), { target: { value: "zoom" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Grid Size (mm)" }), {
      target: { value: "-5" },
    });
    press("Save");
    expect(kept()).toBeNull();
  });
});

describe("Sound when a job ends", () => {
  const box = () =>
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Sound when a job ends" });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const kept = () => localStorage.getItem("kerf-end-sound");

  it("starts on", () => {
    render(<SettingsDialog open onClose={onClose} />);
    expect(box().checked).toBe(true);
  });

  it("is stored on Save and shown the next time", () => {
    const { rerender } = render(<SettingsDialog open onClose={onClose} />);
    fireEvent.click(box());
    expect(kept()).toBeNull();
    press("Save");
    expect(kept()).toBe("off");
    rerender(<SettingsDialog open={false} onClose={onClose} />);
    rerender(<SettingsDialog open onClose={onClose} />);
    expect(box().checked).toBe(false);
    fireEvent.click(box());
    press("Save");
    expect(kept()).toBe("on");
  });

  it("Cancel stores nothing", () => {
    render(<SettingsDialog open onClose={onClose} />);
    fireEvent.click(box());
    press("Cancel");
    expect(kept()).toBeNull();
  });

  const FINISHED_PLAY = "Play two rising notes";
  const NEEDS_YOU_PLAY = "Play three low notes";
  const played = () => vi.mocked(playEndTone).mock.calls;

  it.each([
    ["Two rising notes: the job finished.", FINISHED_PLAY, "finished"],
    ["Three low notes: go and look at the machine.", NEEDS_YOU_PLAY, "needsYou"],
  ])("%s has its own Play", (means, name, tone) => {
    render(<SettingsDialog open onClose={onClose} />);
    const play = screen.getByRole("button", { name });
    expect(play.textContent).toBe("Play");
    expect(play.parentElement!.textContent).toBe(`${means}Play`);
    expect(document.getElementById(play.getAttribute("aria-describedby")!)!.textContent).toBe(
      means
    );
    fireEvent.click(play);
    expect(played()).toEqual([[tone]]);
  });

  it("has the two sounds under the box, the finished one first", () => {
    render(<SettingsDialog open onClose={onClose} />);
    const order = [
      box(),
      screen.getByRole("button", { name: FINISHED_PLAY }),
      screen.getByRole("button", { name: NEEDS_YOU_PLAY }),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1].compareDocumentPosition(order[i])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it("playing changes nothing, with the box ticked or not", () => {
    render(<SettingsDialog open onClose={onClose} />);
    press(FINISHED_PLAY);
    press(NEEDS_YOU_PLAY);
    expect(box().checked).toBe(true);
    fireEvent.click(box());
    press(FINISHED_PLAY);
    press(NEEDS_YOU_PLAY);
    expect(box().checked).toBe(false);
    expect(played()).toEqual([["finished"], ["needsYou"], ["finished"], ["needsYou"]]);
    expect(kept()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("plays with the setting stored off, and leaves it off", () => {
    localStorage.setItem("kerf-end-sound", "off");
    render(<SettingsDialog open onClose={onClose} />);
    press(NEEDS_YOU_PLAY);
    expect(played()).toEqual([["needsYou"]]);
    expect(box().checked).toBe(false);
    expect(kept()).toBe("off");
  });

  it.each([
    ["no audio", undefined],
    [
      "audio that cannot be made",
      class {
        constructor() {
          throw new Error("no sound card");
        }
      },
    ],
  ])("both buttons are harmless with %s", async (_what, Audio) => {
    const real =
      await vi.importActual<typeof import("../../../lib/endSound")>("../../../lib/endSound");
    vi.mocked(playEndTone).mockImplementation(real.playEndTone);
    vi.stubGlobal("AudioContext", Audio);
    render(<SettingsDialog open onClose={onClose} />);
    press(FINISHED_PLAY);
    press(NEEDS_YOU_PLAY);
    expect(played()).toHaveLength(2);
    expect(vi.mocked(playEndTone).mock.results.map((r) => r.type)).toEqual(["return", "return"]);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("setGridSize", () => {
  it.each([-5, 0, 0.0001, NaN, Infinity])("keeps the old spacing when given %s", (bad) => {
    useStore.getState().setGridSize(bad);
    expect(useStore.getState().gridSize).toBe(10);
  });
});
