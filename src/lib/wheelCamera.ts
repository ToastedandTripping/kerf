import type { CameraState } from "../app/types";
import type { CanvasScroll } from "./canvasPrefs";
import { MAX_ZOOM, MIN_ZOOM } from "./constants";

/** 40 units of scroll zoom by 1.10, 4 by about 1.01, and 100 reach the cap of
 *  1.25 below. A mouse wheel may send 40 or 100 a notch, a slow swipe 4 an event. */
const SCROLL_ZOOM_PER_UNIT = Math.log(1.1) / 40;
/** A pinch travels far fewer units than a scroll does. */
const PINCH_ZOOM_PER_UNIT = 0.01;
/** The most one event may zoom, in or out. */
const MAX_ZOOM_PER_EVENT = 1.25;
/** Pixels in one unit of each `deltaMode`: pixel, line, page. */
const PIXELS_PER_UNIT = [1, 16, 800];

type WheelDeltas = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">;

export interface CameraWheel extends WheelDeltas {
  /** The event is a pinch that arrived as a wheel. */
  pinch: boolean;
  /** Cmd or Ctrl was held as the swipe began. */
  zoomKey: boolean;
  /** The pointer, in pixels from the canvas's top left corner. */
  x: number;
  y: number;
  /** The swipe this event belongs to has shown itself to be vertical. */
  vertical: boolean;
}

/** How far a wheel event went, in pixels, whatever unit it came in. */
export function wheelPixels(e: WheelDeltas): { dx: number; dy: number } {
  const unit = PIXELS_PER_UNIT[e.deltaMode] ?? 1;
  return { dx: e.deltaX * unit, dy: e.deltaY * unit };
}

/** Zooms by `factor`, keeping the bed point under (x, y) where it is. */
export function zoomAt(camera: CameraState, factor: number, x: number, y: number): CameraState {
  if (!(factor > 0)) return camera;
  const step = Math.max(1 / MAX_ZOOM_PER_EVENT, Math.min(MAX_ZOOM_PER_EVENT, factor));
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, camera.zoom * step));
  if (zoom === camera.zoom) return camera;
  const grown = zoom / camera.zoom;
  return {
    zoom,
    x: x - (x - camera.x) * grown,
    y: y - (y - camera.y) * grown,
  };
}

/** Where one wheel event takes the camera. The same camera when nowhere. */
export function wheelCamera(
  camera: CameraState,
  e: CameraWheel,
  scroll: CanvasScroll
): CameraState {
  const { dx, dy } = wheelPixels(e);
  if (e.pinch || e.zoomKey || (scroll === "zoom" && e.vertical)) {
    // By distance, not by event, so a swipe zooms the same however it is split.
    const perUnit = e.pinch ? PINCH_ZOOM_PER_UNIT : SCROLL_ZOOM_PER_UNIT;
    return zoomAt(camera, Math.exp(-dy * perUnit), e.x, e.y);
  }
  // With scrolling set to zoom, only its sideways part moves the view.
  const down = scroll === "zoom" ? 0 : dy;
  if (dx === 0 && down === 0) return camera;
  return { ...camera, x: camera.x - dx, y: camera.y - down };
}
