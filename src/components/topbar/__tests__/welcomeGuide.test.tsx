/**
 * Help > Welcome Guide opens over the work instead of reloading the page, and
 * stays off the screen while the laser is connected, because it covers STOP.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { MenuBar } from "../MenuBar";

const REFUSAL = "Disconnect the laser first, then open the Welcome Guide.";

const RECT: DesignObject = {
  id: "r1",
  type: "rectangle",
  name: "Rect r1",
  transform: { x: 10, y: 10, width: 40, height: 30, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
};

const reload = vi.fn();
// In the built app window.confirm is replaced by an async function, so it
// returns a Promise, which is truthy whatever the answer turns out to be.
const confirmAsync = vi.fn(() => Promise.resolve(false));

beforeEach(() => {
  reload.mockClear();
  confirmAsync.mockClear();
  vi.stubGlobal("confirm", confirmAsync);
  vi.stubGlobal("location", { href: window.location.href, reload });
  localStorage.clear();
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    isDirty: false,
    machineConnected: false,
    statusMessage: null,
    consoleLines: [],
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// queryByRole only: a failing getByRole pretty-prints every role, and jsdom throws
// cloning the menu buttons' var() backgrounds, which would mask the assertion.
const guide = () => screen.queryByRole("dialog", { name: "Import Your Design" });
const helpTrigger = () =>
  screen.getAllByText("Help").find((el) => el.tagName === "BUTTON") as HTMLButtonElement;

function chooseWelcomeGuide() {
  fireEvent.click(helpTrigger());
  fireEvent.click(screen.getByText("Welcome Guide"));
}

function setConnected(value: boolean) {
  act(() => {
    useStore.setState({ machineConnected: value });
  });
}

describe("Help > Welcome Guide", () => {
  it("G1: opens over unsaved work without asking or reloading", () => {
    const objects = [RECT];
    useStore.setState({ objects, isDirty: true });
    render(<MenuBar />);

    chooseWelcomeGuide();

    expect(guide()).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
    expect(confirmAsync).not.toHaveBeenCalled();
    expect(useStore.getState().objects).toBe(objects);
    expect(useStore.getState().isDirty).toBe(true);
  });

  it("G2: refuses while connected, in the status line and the console", () => {
    useStore.setState({ machineConnected: true });
    render(<MenuBar />);

    chooseWelcomeGuide();

    expect(guide()).toBeNull();
    expect(useStore.getState().statusMessage).toBe(REFUSAL);
    expect(useStore.getState().consoleLines).toEqual([{ text: REFUSAL, type: "warning" }]);
  });

  it("G3: a connection closes it, and a disconnect does not bring it back", () => {
    render(<MenuBar />);
    chooseWelcomeGuide();
    expect(guide()).not.toBeNull();

    setConnected(true);
    expect(guide()).toBeNull();
    expect(document.activeElement).toBe(helpTrigger());

    setConnected(false);
    expect(guide()).toBeNull();
  });

  it("G3: a connection that drops again at once still closes it", () => {
    render(<MenuBar />);
    chooseWelcomeGuide();
    expect(guide()).not.toBeNull();

    // Both writes land before React renders, so no render ever sees "connected".
    act(() => {
      useStore.setState({ machineConnected: true });
      useStore.setState({ machineConnected: false });
    });

    expect(guide()).toBeNull();
  });

  it("G3: a connection made before the guide starts listening still hides it", () => {
    render(<MenuBar />);
    fireEvent.click(helpTrigger());

    // One act: the connection lands after the click but before any effect runs.
    act(() => {
      fireEvent.click(screen.getByText("Welcome Guide"));
      useStore.setState({ machineConnected: true });
    });

    expect(guide()).toBeNull();
  });

  it("G4: closing it returns focus to Help", () => {
    render(<MenuBar />);
    chooseWelcomeGuide();
    expect(document.activeElement).not.toBe(helpTrigger());

    fireEvent.click(screen.getByText("Skip"));

    expect(guide()).toBeNull();
    expect(document.activeElement).toBe(helpTrigger());
  });
});
