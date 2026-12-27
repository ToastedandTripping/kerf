/**
 * A click that only brings Kerf forward presses nothing but STOP.
 *
 * tauri.conf.json sets `acceptFirstMouse`, so on macOS the click that activates the window reaches
 * the page and one click on STOP stops. Left at that, the same click would press whatever else it
 * landed on, START and the jog keys included. So a press that began while the window did not have
 * focus is swallowed here, unless it is on an element carrying `data-stop-control`: STOP, and PAUSE
 * for as long as it reads PAUSE.
 *
 * One set of window capture-phase listeners, installed from main.tsx before React: they run before
 * React's root listeners and outlive a crash of the tree. `preventDefault` covers what a browser
 * does by itself (a checkbox, a slider, a select, a draggable row), which stopping propagation does
 * not. No keyboard event is listened to, and a click with no pointer behind it (`detail` 0) passes.
 *
 * The press is judged from what was true before it, because the order in which WebKit delivers the
 * window's focus and the mouse press is not fixed. Every doubt ignores the press; none of them can
 * touch STOP.
 *
 * With or without focus, a later click of a run counts only where the run began. The first click of
 * a double click can close a window, and the second would press whatever was behind it.
 */

const STOP_SELECTOR = "[data-stop-control]";

/** A press this soon after the window gained focus is the press that gave it focus. It also covers
 *  one stamped before the focus event: the button went down before the page was told. */
const FOCUS_GRACE_MS = 150;

/** Clicks this close in time and place to the last one are taken for the same run. */
const REPEAT_CLICK_MS = 500;
const REPEAT_CLICK_PX = 5;

/** How long a press lasts after its release. A mouse's click follows in the same task, but a tap's
 *  can come later, so no release ends it at once. */
const RELEASE_END_MS = 500;

/** The latest primary press, which is the one the mouse events and the click belong to. */
interface Press {
  /** null for a mouse press that sent no pointer event. */
  pointerId: number | null;
  ignored: boolean;
  /** What it began on. */
  on: EventTarget | null;
}

let press: Press | null = null;
/** Pointers whose pointerdown was swallowed, so their release is too. */
const ignoredPointers = new Set<number>();
/** The last window event was a blur. */
let blurred = false;
let focusedAt = -Infinity;
/** When and where a press was. */
interface Spot {
  at: number;
  x: number;
  y: number;
}
/** The last swallowed press of a run that began without focus. */
let activation: Spot | null = null;
/** The latest primary press, swallowed or not. */
let last: Spot | null = null;
/** What the current run of clicks began on. */
let first: EventTarget | null = null;

function onStop(e: Event): boolean {
  return e.target instanceof Element && e.target.closest(STOP_SELECTOR) !== null;
}

/**
 * What the mark lets through after the press. PAUSE's button gains it when RESUME turns to PAUSE, so
 * a press ignored on RESUME stays ignored on that button: it was decided when it was made.
 */
function exempt(e: Event): boolean {
  const ignoredOnIt = press?.ignored === true && controlOf(press.on) === controlOf(e.target);
  return onStop(e) && !ignoredOnIt;
}

/** The control a press is on. Anything else, the canvas included, is its own. */
function controlOf(target: EventTarget | null): EventTarget | null {
  if (!(target instanceof Element)) return target;
  return target.closest("button, input, select, textarea, label, a") ?? target;
}

function swallow(e: Event): void {
  e.preventDefault();
  e.stopImmediatePropagation();
}

function beganWithoutFocus(e: Event): boolean {
  const focused = document.hasFocus();
  // A blur with no focus after it on a page that says it has focus: WebKit sends neither while a
  // script dialog is up. Ignore this one press, then believe the page again.
  const unanswered = blurred;
  if (focused) blurred = false;
  return !focused || unanswered || e.timeStamp - focusedAt < FOCUS_GRACE_MS;
}

function near(from: Spot | null, e: MouseEvent): boolean {
  return (
    from !== null &&
    e.timeStamp - from.at < REPEAT_CLICK_MS &&
    Math.abs(e.clientX - from.x) <= REPEAT_CLICK_PX &&
    Math.abs(e.clientY - from.y) <= REPEAT_CLICK_PX
  );
}

function spotOf(e: MouseEvent): Spot {
  return { at: e.timeStamp, x: e.clientX, y: e.clientY };
}

function judge(e: MouseEvent): boolean {
  const ignored = beganWithoutFocus(e) || near(activation, e);
  // The next press is measured from this one, so a third and a fourth belong to the run too.
  if (ignored) activation = spotOf(e);
  return ignored;
}

/** A later click of a run that has left what the run began on. */
function strayed(e: MouseEvent, later: boolean): boolean {
  return later && first !== null && controlOf(e.target) !== first;
}

/** Ends this press after `wait` ms, unless a later one has replaced it by then. */
function endAfter(ended: Press, wait: number): void {
  setTimeout(() => {
    if (press === ended) press = null;
  }, wait);
}

function onPointerDown(e: PointerEvent): void {
  // Judged afresh each time, so a release that never arrived leaves nothing behind.
  ignoredPointers.delete(e.pointerId);
  // Some engines put the click count on pointerdown and some put 0, so time and place count too.
  const later = e.detail > 1 || near(last, e);
  const ignored = !onStop(e) && (judge(e) || strayed(e, later));
  // A second finger sends no mouse events or click, so it does not replace the first's press.
  if (e.isPrimary !== false) {
    press = { pointerId: e.pointerId, ignored, on: e.target };
    last = spotOf(e);
  }
  if (!ignored) return;
  ignoredPointers.add(e.pointerId);
  swallow(e);
}

/** pointerup and pointercancel. */
function onPointerEnd(e: PointerEvent): void {
  const ignored = ignoredPointers.delete(e.pointerId);
  if (press !== null && press.pointerId === e.pointerId) endAfter(press, RELEASE_END_MS);
  if (ignored && !exempt(e)) swallow(e);
}

/**
 * Judged again: this event carries the time the button went down, which some WebKit versions do not
 * put on pointerdown. A swallowed pointerdown sends no mousedown at all; where one arrives anyway,
 * it has that press's time and place, so it is judged the same. `detail` is the system's own count of
 * a run of clicks, which holds where its double-click time is longer than REPEAT_CLICK_MS.
 */
function onMouseDown(e: MouseEvent): void {
  // A count of 1 starts a run, on STOP as anywhere.
  if (e.detail <= 1) first = controlOf(e.target);
  if (onStop(e)) return;
  const unfocused = judge(e) || (e.detail > 1 && activation !== null);
  if (!unfocused) activation = null;
  press = { pointerId: null, ignored: unfocused || strayed(e, e.detail > 1), on: e.target };
  if (press.ignored) swallow(e);
}

function onMouseUp(e: MouseEvent): void {
  if (!press?.ignored) return;
  endAfter(press, RELEASE_END_MS);
  if (!exempt(e)) swallow(e);
}

/**
 * click, auxclick and dblclick. A keyboard or programmatic click has `detail` 0. The click ends the
 * press, which is what ends one whose release never arrived; its dblclick follows before the timer.
 */
function onClick(e: MouseEvent): void {
  if (!press?.ignored || e.detail === 0 || exempt(e)) return;
  endAfter(press, 0);
  swallow(e);
}

/** contextmenu, touchstart, touchend and touchcancel. */
function onRestOfPress(e: Event): void {
  if (press?.ignored && !exempt(e)) swallow(e);
}

/** Only the window's own focus and blur: an element's also pass through a capture listener. */
function onFocus(e: Event): void {
  if (e.target !== e.currentTarget) return;
  blurred = false;
  focusedAt = e.timeStamp;
}

function onBlur(e: Event): void {
  if (e.target === e.currentTarget) blurred = true;
}

const LISTENERS = [
  ["pointerdown", onPointerDown],
  ["pointerup", onPointerEnd],
  ["pointercancel", onPointerEnd],
  ["mousedown", onMouseDown],
  ["mouseup", onMouseUp],
  ["click", onClick],
  ["auxclick", onClick],
  ["dblclick", onClick],
  ["contextmenu", onRestOfPress],
  ["touchstart", onRestOfPress],
  ["touchend", onRestOfPress],
  ["touchcancel", onRestOfPress],
  ["focus", onFocus],
  ["blur", onBlur],
] as [string, EventListener][];

/** `passive: false`, or a window's touch listeners may not call preventDefault. */
const OPTIONS = { capture: true, passive: false };

let installed = false;

function uninstallFirstClickGuard(): void {
  for (const [type, listener] of LISTENERS) window.removeEventListener(type, listener, OPTIONS);
  press = null;
  ignoredPointers.clear();
  blurred = false;
  focusedAt = -Infinity;
  activation = null;
  last = null;
  first = null;
  installed = false;
}

/** Install the guard. Idempotent. Returns the uninstall function, which only tests use. */
export function installFirstClickGuard(): () => void {
  if (!installed) {
    for (const [type, listener] of LISTENERS) window.addEventListener(type, listener, OPTIONS);
    installed = true;
  }
  return uninstallFirstClickGuard;
}
