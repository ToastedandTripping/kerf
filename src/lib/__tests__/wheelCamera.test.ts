import { describe, it, expect } from "vitest";
import type { CameraState } from "../../app/types";
import type { CanvasScroll } from "../canvasPrefs";
import { MAX_ZOOM, MIN_ZOOM } from "../constants";
import { wheelCamera, zoomAt } from "../wheelCamera";
import type { CameraWheel } from "../wheelCamera";

const HOME: CameraState = { x: 0, y: 0, zoom: 1 };

function wheel(over: Partial<CameraWheel>): CameraWheel {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    pinch: false,
    zoomKey: false,
    x: 0,
    y: 0,
    vertical: true,
    ...over,
  };
}

/** The camera after `total` units of vertical scroll, split into `count` events. */
function split(total: number, count: number, over: Partial<CameraWheel>, scroll: CanvasScroll) {
  let camera = HOME;
  for (let i = 0; i < count; i++) {
    camera = wheelCamera(camera, wheel({ deltaY: total / count, ...over }), scroll);
  }
  return camera;
}

describe("zoom follows distance, not the number of events", () => {
  it.each([1, 20, 100])("40 units in %i events zoom by 1.1", (count) => {
    expect(split(-40, count, {}, "zoom").zoom).toBeCloseTo(1.1, 9);
    expect(split(40, count, {}, "zoom").zoom).toBeCloseTo(1 / 1.1, 9);
    expect(split(-40, count, { zoomKey: true }, "move").zoom).toBeCloseTo(1.1, 9);
  });

  it.each([1, 20])("a 20-unit pinch in %i events zooms by 1.22", (count) => {
    expect(split(-20, count, { pinch: true }, "move").zoom).toBeCloseTo(1.2214, 4);
    expect(split(-20, count, { pinch: true }, "zoom").zoom).toBeCloseTo(1.2214, 4);
  });

  it("one event zooms by 1.25 at most, in or out", () => {
    // A wheel that sends 100 a notch takes the whole of it.
    expect(split(-100, 1, {}, "zoom").zoom).toBeCloseTo(1.25, 9);
    expect(split(100, 1, {}, "zoom").zoom).toBeCloseTo(0.8, 9);
    expect(split(-5000, 1, { pinch: true }, "move").zoom).toBeCloseTo(1.25, 9);
    expect(split(5000, 1, { pinch: true }, "move").zoom).toBeCloseTo(0.8, 9);
  });
});

it("each event of a slow swipe, 4 units, zooms by about 1.01", () => {
  expect(split(-4, 1, {}, "zoom").zoom).toBeCloseTo(1.0096, 4);
});

describe("lines and pages are turned into pixels", () => {
  it.each([
    [1, 3, 48],
    [2, 1, 800],
  ])("deltaMode %i, %i units", (deltaMode, units, pixels) => {
    const e = wheel({ deltaX: units, deltaY: units, deltaMode });
    expect(wheelCamera(HOME, e, "move")).toEqual({ x: -pixels, y: -pixels, zoom: 1 });
  });
});

describe("zoomAt", () => {
  const from: CameraState = { x: 40, y: -25, zoom: 2 };

  it("keeps the bed point under the pointer", () => {
    const to = zoomAt(from, 1.2, 300, 170);
    expect(to.zoom).toBeCloseTo(2.4, 9);
    expect((300 - to.x) / to.zoom).toBeCloseTo((300 - from.x) / from.zoom, 9);
    expect((170 - to.y) / to.zoom).toBeCloseTo((170 - from.y) / from.zoom, 9);
  });

  it("stops at the nearest and farthest zoom without sliding", () => {
    const near = { ...from, zoom: MAX_ZOOM };
    const far = { ...from, zoom: MIN_ZOOM };
    expect(zoomAt(near, 1.2, 300, 170)).toBe(near);
    expect(zoomAt(far, 0.8, 300, 170)).toBe(far);
  });

  it.each([NaN, 0, -1])("a factor of %s changes nothing", (factor) => {
    expect(zoomAt(from, factor, 300, 170)).toBe(from);
  });
});

it("an event that goes nowhere returns the same camera", () => {
  expect(wheelCamera(HOME, wheel({}), "move")).toBe(HOME);
  expect(wheelCamera(HOME, wheel({}), "zoom")).toBe(HOME);
  expect(wheelCamera(HOME, wheel({ deltaY: 5, vertical: false }), "zoom")).toBe(HOME);
});
