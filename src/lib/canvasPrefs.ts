/** What scrolling on the bed does. A pinch zooms either way. */
export type CanvasScroll = "move" | "zoom";

const CANVAS_SCROLL_KEY = "kerf-canvas-scroll";

/** The stored choice. A missing or damaged one moves the view. */
export function readCanvasScroll(): CanvasScroll {
  try {
    return localStorage.getItem(CANVAS_SCROLL_KEY) === "zoom" ? "zoom" : "move";
  } catch {
    // localStorage unavailable (private browsing, disabled storage) — use the default
    return "move";
  }
}

export function saveCanvasScroll(scroll: CanvasScroll): void {
  try {
    localStorage.setItem(CANVAS_SCROLL_KEY, scroll);
  } catch {
    // localStorage unavailable (private browsing, disabled storage) — non-critical, ignore
  }
}
