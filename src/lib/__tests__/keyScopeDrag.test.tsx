/**
 * A live canvas drag takes the key first, in any scope (access AX1, KS-15). The drag check is
 * toolHandler's isGestureLive(); it and the key handler are stood in for here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

const drag = vi.hoisted(() => ({ live: false, taken: [] as string[], seen: [] as string[] }));

vi.mock("../tools/toolHandler", async (importOriginal) => {
  const real = await importOriginal<typeof import("../tools/toolHandler")>();
  return {
    ...real,
    isGestureLive: () => drag.live,
    handleViewportKeyDown: (e: KeyboardEvent) => {
      drag.seen.push(e.key);
      if (!drag.live) return real.handleViewportKeyDown(e);
      // As the real one does: the Stop chords pass, every other key is consumed.
      if ((e.key === "Escape" && e.shiftKey) || (e.key === "." && (e.ctrlKey || e.metaKey))) {
        return false;
      }
      e.preventDefault();
      drag.taken.push(e.key);
      return true;
    },
  };
});

import { render, cleanup, act } from "@testing-library/react";
import { useStore } from "../../app/store";
import { useKeyboardShortcuts } from "../shortcuts";

function Harness() {
  useKeyboardShortcuts();
  return null;
}

let extras: Element[] = [];
let heard = vi.fn();
const escapeOfPreview = (e: Event) => heard(e);

function add(tag: string, attrs: Record<string, string> = {}) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.appendChild(el);
  extras.push(el);
  return el;
}

function press(init: KeyboardEventInit) {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(e);
  });
  return e;
}

function openPreview() {
  act(() =>
    useStore.setState({
      previewVisible: true,
      gcodeResult: {
        gcode: "G0 X0 Y0",
        moves: [],
        totalDistance: 0,
        cutDistance: 0,
        travelDistance: 0,
        estimatedTimeSecs: 0,
        lineCount: 1,
      },
    })
  );
}

beforeEach(() => {
  drag.live = false;
  drag.taken = [];
  drag.seen = [];
  useStore.setState({ activeTool: "select", previewVisible: false, gcodeResult: null });
  render(<Harness />);
  // Preview's Escape: a window capture listener added after the app's own, when it opens.
  heard = vi.fn();
  window.addEventListener("keydown", escapeOfPreview, true);
});

afterEach(() => {
  window.removeEventListener("keydown", escapeOfPreview, true);
  cleanup();
  for (const el of extras) el.remove();
  extras = [];
  useStore.setState({ previewVisible: false, gcodeResult: null });
  vi.restoreAllMocks();
});

describe("KS-15 keys go to a live drag first", () => {
  it("when Preview opens mid-drag, and Preview does not hear them", () => {
    drag.live = true;
    openPreview();
    const undo = vi.spyOn(useStore.getState(), "undo");
    for (const init of [{ key: "z", metaKey: true }, { key: "Escape" }, { key: "Delete" }]) {
      expect(press(init).defaultPrevented).toBe(true);
    }
    expect(drag.taken).toEqual(["z", "Escape", "Delete"]);
    expect(undo).not.toHaveBeenCalled();
    expect(heard).not.toHaveBeenCalled();
  });

  it("when a button has focus", () => {
    drag.live = true;
    const el = add("button");
    act(() => el.focus());
    press({ key: "z", metaKey: true });
    press({ key: "Escape" });
    expect(drag.taken).toEqual(["z", "Escape"]);
    expect(document.activeElement).toBe(el);
  });

  it.each<[string, KeyboardEventInit]>([
    ["Space", { key: " ", code: "Space" }],
    ["Enter", { key: "Enter", code: "Enter" }],
  ])("but never %s on a focused STOP", (_name, init) => {
    drag.live = true;
    const stop = add("button", { "data-stop-variant": "solid" });
    const pressed = vi.fn();
    stop.addEventListener("keydown", pressed);
    for (const preview of [false, true]) {
      if (preview) openPreview();
      act(() => stop.focus());
      expect(press(init).defaultPrevented).toBe(false);
    }
    expect(pressed).toHaveBeenCalledTimes(2);
    expect(drag.taken).toEqual([]);
    // Any other key from STOP is still the drag's.
    press({ key: "Delete" });
    expect(drag.taken).toEqual(["Delete"]);
  });

  it.each<[string, KeyboardEventInit]>([
    ["Shift+Escape", { key: "Escape", shiftKey: true }],
    ["Cmd+.", { key: ".", code: "Period", metaKey: true }],
  ])("but %s passes", (_name, init) => {
    drag.live = true;
    openPreview();
    expect(press(init).defaultPrevented).toBe(false);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("but not under a dialog, which owns the keyboard", () => {
    drag.live = true;
    add("div", { "aria-modal": "true" });
    press({ key: "Escape" });
    expect(drag.seen).toEqual([]);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("and with no drag, Preview hears Escape", () => {
    openPreview();
    press({ key: "Escape" });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(drag.taken).toEqual([]);
  });

  it("Enter and Escape on a menu title never reach the tool keys, and Delete does", () => {
    const el = add("button", { role: "menuitem", "aria-haspopup": "menu" });
    act(() => el.focus());
    press({ key: "Enter" });
    press({ key: "Escape" });
    expect(drag.seen).toEqual([]);
    act(() => el.focus());
    press({ key: "Delete" });
    expect(drag.seen).toEqual(["Delete"]);
  });
});
