/**
 * The Position tool moves the head on a completed click on the canvas, never on the press, so a
 * click that only brings Kerf forward (lib/firstClick) cannot move it.
 *
 * Pixi never finishes initialising here: no pointer path needs it. jsdom reports an all-zero canvas
 * rectangle, so with the camera at the origin a client position is mm * PX_PER_MM.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

vi.mock("opentype.js", () => ({
  default: { load: vi.fn().mockRejectedValue(new Error("no fonts in jsdom")) },
}));

vi.mock("pixi.js", () => {
  class Application {
    init = () => new Promise<void>(() => {});
    destroy() {}
  }
  class Stub {}
  return {
    Application,
    Container: Stub,
    Graphics: Stub,
    Sprite: Stub,
    Text: Stub,
    TextStyle: Stub,
    Texture: { from: () => ({}) },
  };
});

import { render, act, cleanup } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { PX_PER_MM } from "../../../lib/constants";
import { machineConnection } from "../../../lib/machine/connection";
import { installFirstClickGuard } from "../../../lib/firstClick";
import { Viewport } from "../Viewport";

let canvas: HTMLDivElement;

/** One event at canvas mm (20, 20), `dx` screen px to the right of it. */
function send(type: string, { dx = 0, at, ...init }: MouseEventInit & Stamped = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 20 * PX_PER_MM + dx,
    clientY: 20 * PX_PER_MM,
    ...init,
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  if (at !== undefined) Object.defineProperty(event, "timeStamp", { value: at });
  act(() => {
    canvas.dispatchEvent(event);
  });
}

interface Stamped {
  dx?: number;
  at?: number;
}

const release = (dx = 0) => {
  send("pointerup", { dx });
  send("click", { dx, detail: 1 });
};

const jog = vi.fn();

beforeEach(() => {
  useStore.setState({
    activeTool: "positionLaser",
    machineConnected: true,
    machineState: "idle",
    camera: { x: 0, y: 0, zoom: 1 },
    workspaceWidth: 500,
    workspaceHeight: 300,
    originTop: false,
    textEditingId: null,
  });
  jog.mockClear();
  vi.spyOn(machineConnection, "jogTo").mockImplementation(jog);
  const root = render(<Viewport />).container;
  canvas = root.firstElementChild!.firstElementChild as HTMLDivElement;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Position tool", () => {
  it("moves on the completed click, not on the press", () => {
    send("pointerdown", { buttons: 1 });
    send("pointerup");
    expect(jog).not.toHaveBeenCalled();
    send("click", { detail: 1 });
    expect(jog.mock.calls).toEqual([[20, 280]]);
  });

  it.each([
    [3, 1],
    [5, 0],
  ])("released %i px from the press it moves %i times", (dx, times) => {
    send("pointerdown", { buttons: 1 });
    release(dx);
    expect(jog).toHaveBeenCalledTimes(times);
  });

  it("goes to the spot that was pressed", () => {
    send("pointerdown", { buttons: 1 });
    release(3);
    expect(jog.mock.calls).toEqual([[20, 280]]);
  });

  it("moves once for one press", () => {
    send("pointerdown", { buttons: 1 });
    release();
    send("click", { detail: 1 });
    expect(jog).toHaveBeenCalledTimes(1);
  });

  it("forgets a press that never clicked when the next one is a pan", () => {
    send("pointerdown", { buttons: 1 });
    send("pointerdown", { button: 1, buttons: 4 });
    release();
    expect(jog).not.toHaveBeenCalled();
  });

  it("does not move if the tool changed before the release", () => {
    send("pointerdown", { buttons: 1 });
    act(() => useStore.setState({ activeTool: "select" }));
    release();
    expect(jog).not.toHaveBeenCalled();
  });
});

describe("Position tool and the click that brings Kerf forward", () => {
  let uninstall: () => void;

  beforeEach(() => {
    uninstall = installFirstClickGuard();
  });

  afterEach(() => uninstall());

  const focusAt = (at: number) => {
    const event = new Event("focus");
    Object.defineProperty(event, "timeStamp", { value: at });
    act(() => void window.dispatchEvent(event));
  };

  it("does not move for a press made without focus", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    send("pointerdown", { buttons: 1 });
    release();
    expect(jog).not.toHaveBeenCalled();
  });

  it("does not move when an older WebKit lets the pointerdown through", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    focusAt(200_000);
    send("pointerdown", { buttons: 1, at: 200_400 });
    send("mousedown", { detail: 1, at: 199_980 });
    send("pointerup", { at: 200_440 });
    send("mouseup", { detail: 1, at: 200_440 });
    send("click", { detail: 1, at: 200_440 });
    expect(jog).not.toHaveBeenCalled();
  });

  it("moves for a press made with focus", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    focusAt(200_000);
    send("pointerdown", { buttons: 1, at: 201_000 });
    send("mousedown", { detail: 1, at: 201_000 });
    send("pointerup", { at: 201_040 });
    send("mouseup", { detail: 1, at: 201_040 });
    send("click", { detail: 1, at: 201_040 });
    expect(jog).toHaveBeenCalledTimes(1);
  });
});
