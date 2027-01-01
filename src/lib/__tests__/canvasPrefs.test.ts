import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readCanvasScroll, saveCanvasScroll } from "../canvasPrefs";

const KEY = "kerf-canvas-scroll";

beforeEach(() => localStorage.removeItem(KEY));
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(KEY);
});

describe("what scrolling on the bed does", () => {
  it("moves the view until something else is chosen", () => {
    expect(readCanvasScroll()).toBe("move");
  });

  it.each(["", "ZOOM", "zooms", "null", '{"scroll":"zoom"}'])(
    "a damaged value %o moves the view",
    (raw) => {
      localStorage.setItem(KEY, raw);
      expect(readCanvasScroll()).toBe("move");
    }
  );

  it.each(["zoom", "move"] as const)("keeps %s", (choice) => {
    localStorage.setItem(KEY, choice === "zoom" ? "move" : "zoom");
    saveCanvasScroll(choice);
    expect(readCanvasScroll()).toBe(choice);
  });

  it("storage that cannot be used is no error, and moves the view", () => {
    const broken = () => {
      throw new Error("storage is off");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(broken);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(broken);
    expect(() => saveCanvasScroll("zoom")).not.toThrow();
    expect(readCanvasScroll()).toBe("move");
  });
});
