/**
 * Who owns a key, judged by the element that has focus when it is pressed. The first row that
 * matches wins (ARCHITECTURE.md, "Who owns a key"):
 *
 *   dialog   an aria-modal element is open
 *   field    a text box, number box, slider, checkbox, dropdown or editable text
 *   preview  Preview covers the canvas
 *   control  a button, or anything with the role button or menuitem, menu titles excepted, or a
 *            motion panel holding a keyboard user's place
 *   canvas   everything else, menu titles included
 *
 * A mouse press leaves no button focused, so whatever has focus is what the user means. A
 * pointer press that ends anywhere but on the button it began on never leaves a motion button
 * focused. Leaving the window drops a button focused by the pointer, and moves focus off a motion
 * button however it was reached. Space from a dialog, Preview or a button never reaches the canvas, and is never
 * prevented, so the focused button (STOP included) is pressed as the browser would press it.
 *
 * The Stop chords belong to none of this. Nothing here prevents or stops them.
 *
 * Tab from a button steps the selected shape, except inside a `data-tab-panel`, where it goes on
 * to the panel's next control.
 */
import { useStore } from "../app/store";
import { isModalOpen } from "./openModal";
import { FOCUSABLE_SELECTORS } from "./hooks/useFocusTrap";

export type KeyScope = "dialog" | "field" | "preview" | "control" | "canvas";

const BUTTON = 'button, [role="button"], [role="menuitem"]';

/** On buttons that can move the head or fire. Their panel carries `data-motion-panel`. */
const MOTION = "[data-motion]";
const MOTION_PANEL = "[data-motion-panel]";

export function isMotionPanel(el: EventTarget | null): boolean {
  return el instanceof Element && el.matches(MOTION_PANEL);
}

/** A panel with no motion button in it, whose buttons keep Tab for moving between its controls. */
const TAB_PANEL = "[data-tab-panel]";

/**
 * True if Tab from this button has another control to go to inside its own panel. At the panel's
 * edge it does what it does on any button, so it never carries focus on to the job bar.
 */
export function tabStaysInPanel(el: HTMLElement, back: boolean): boolean {
  const panel = el.closest(TAB_PANEL);
  if (!panel) return false;
  const stops = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTORS));
  const at = stops.indexOf(el);
  return back ? at > 0 : at >= 0 && at < stops.length - 1;
}

// The button the last pointer press began on, until Tab moves focus.
let pressed: Element | null = null;

/** A menu bar title. Canvas keys still work while one has focus; Space and Enter are its own. */
export function isMenuTitle(el: EventTarget | null): boolean {
  return el instanceof Element && el.getAttribute("aria-haspopup") === "menu";
}

// How the last menu was opened, and whether the Escape being handled is closing one.
let openedByMouse = false;
let escapeClosesMenu = false;

/** True if the last menu was opened with the mouse, so focus should not go back to its title. */
export function menuOpenedByMouse(): boolean {
  return openedByMouse;
}

/** True if the Escape now being handled found its menu title's menu open. */
export function menuWasOpen(): boolean {
  return escapeClosesMenu;
}

/** True while Preview is drawn over the canvas. The flag alone draws nothing without G-code. */
export function previewCovers(): boolean {
  const s = useStore.getState();
  return s.previewVisible && s.gcodeResult !== null;
}

/** A field that takes typing. A slider or a checkbox is a field that does not. */
export function isTextField(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    return !["range", "checkbox", "radio", "button", "submit", "reset"].includes(el.type);
  }
  return el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable === true;
}

export function keyScope(target: EventTarget | null): KeyScope {
  if (isModalOpen()) return "dialog";
  const el = target instanceof Element ? (target as HTMLElement) : null;
  if (
    el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable)
  ) {
    return "field";
  }
  if (previewCovers()) return "preview";
  if (el?.matches(BUTTON) && !isMenuTitle(el)) return "control";
  if (isMotionPanel(el)) return "control";
  return "canvas";
}

/** New, Open, Save, Save As, Undo, Redo and the four zooms. */
function isPreviewCommand(e: KeyboardEvent): boolean {
  if (!e.ctrlKey && !e.metaKey) return false;
  const key = e.key.toLowerCase();
  return ["n", "o", "s", "z", "y", "=", "+", "-", "0"].includes(key) || (e.shiftKey && key === "a");
}

/** What a focused button leaves to Kerf: Cmd and Ctrl shortcuts, Alt+V and Tab. */
function isControlCommand(e: KeyboardEvent): boolean {
  const key = e.key.toLowerCase();
  if (key === "tab") return true;
  if (["delete", "backspace", "pageup", "pagedown"].includes(key)) return false;
  return e.ctrlKey || e.metaKey || (e.altKey && key === "v");
}

/** True if the global shortcut handler may act on this key. */
export function shortcutMayRun(scope: KeyScope, e: KeyboardEvent): boolean {
  switch (scope) {
    case "canvas":
      return true;
    case "preview":
      return isPreviewCommand(e);
    case "control":
      return isControlCommand(e);
    case "field":
      // Preview opens with focus on its slider, so under Preview a field that takes no typing
      // still passes the Preview commands. A key a component already took is not run twice.
      return (
        previewCovers() &&
        !isTextField(e.target as Element) &&
        !e.defaultPrevented &&
        isPreviewCommand(e)
      );
    case "dialog":
      return false;
  }
}

/** A click or a release keeps focus on these. */
function keepsFocus(el: Element): boolean {
  return (
    // STOP, so that Space presses it again. PAUSE is not exempt: it turns into RESUME.
    el.hasAttribute("data-stop-variant") ||
    // Menu titles, for the arrow keys. A mouse-opened one lets go when its menu closes.
    isMenuTitle(el) ||
    // In a dialog there is no canvas to give keys to.
    el.closest('[aria-modal="true"]') !== null
  );
}

/** Take focus off `el` if it is a focused button that is not exempt. */
function letGo(el: Element | null): void {
  if (!(el instanceof HTMLElement) || el !== document.activeElement) return;
  if (el.matches(BUTTON) && !keepsFocus(el)) el.blur();
}

/** `detail` is 0 for a press by keyboard or assistive technology, which keeps focus. */
function onClick(e: MouseEvent): void {
  if (e.detail === 0 || !(e.target instanceof Element)) return;
  const button = e.target.closest(BUTTON);
  if (isMenuTitle(button)) openedByMouse = true;
  letGo(button);
}

/**
 * Focus moves to a button at mouse-down, so a press that ends anywhere but on the button it
 * began on has to let go: it slid off, it was a right or middle press, or the button disabled
 * itself while held. Heard as `pointerup` as well as `mouseup`, because no mouse event from a
 * disabled control reaches `window`.
 */
function onRelease(e: MouseEvent): void {
  const held = document.activeElement;
  if (!held) return;
  const clickFollows =
    e.button === 0 &&
    e.target instanceof Node &&
    held.contains(e.target) &&
    !held.matches(":disabled");
  if (!clickFollows) letGo(held);
}

/** The press was taken over, so its end may never be seen. */
function onPressLost(): void {
  letGo(document.activeElement);
}

function onPressStart(e: Event): void {
  // A panel takes focus only to hold a keyboard user's place, never from the mouse.
  for (const panel of document.querySelectorAll<HTMLElement>(`${MOTION_PANEL}[tabindex]`)) {
    panel.blur();
    panel.removeAttribute("tabindex");
  }
  if (e.target instanceof Element) pressed = e.target.closest(BUTTON);
}

function onTab(e: KeyboardEvent): void {
  if (e.key === "Tab") pressed = null;
}

/**
 * Move a motion button's focus to its panel, never to another button: Space or Enter there
 * would press it.
 */
function handOff(held: HTMLElement): void {
  const panel = held.closest<HTMLElement>(MOTION_PANEL);
  if (!panel) {
    held.blur();
    return;
  }
  panel.tabIndex = -1;
  panel.focus();
}

/**
 * Only the window losing focus: an element's blur also passes a capture listener. A button the
 * pointer focused lets go. One reached by the keyboard keeps its place, unless it can move the
 * head: then focus moves off it, so Space on return moves nothing. STOP always keeps focus.
 */
function onWindowBlur(e: Event): void {
  if (e.target !== e.currentTarget) return;
  const held = document.activeElement;
  if (!(held instanceof HTMLElement)) return;
  if (held === pressed) letGo(held);
  else if (held.matches(MOTION)) handOff(held);
}

/** A native context menu can swallow the mouse-up of a right press. */
function onContextMenu(e: MouseEvent): void {
  if (e.button === 2) letGo(document.activeElement);
}

/** Keeps Space from arming the canvas pan when it belongs to something else. */
function onSpace(e: KeyboardEvent): void {
  if (e.code !== "Space") return;
  const scope = keyScope(e.target);
  if (scope === "dialog" || scope === "preview" || scope === "control" || isMenuTitle(e.target)) {
    e.stopPropagation();
  }
  // On a panel Space does nothing at all, not even scroll.
  if (isMotionPanel(e.target)) e.preventDefault();
}

/** Looked at before the menu bar acts on the key. */
function onMenuKey(e: KeyboardEvent): void {
  const onTitle = isMenuTitle(e.target);
  if (onTitle && ["Enter", " ", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
    openedByMouse = false;
  }
  escapeClosesMenu =
    onTitle && (e.target as Element).getAttribute("aria-expanded") === "true" && e.key === "Escape";
}

/** A menu opened with the mouse gives up its title's focus as it closes. */
function onMenuChange(records: MutationRecord[]): void {
  for (const { target } of records) {
    if (!openedByMouse || !isMenuTitle(target) || target !== document.activeElement) continue;
    const title = target as HTMLElement;
    if (title.getAttribute("aria-expanded") === "false") title.blur();
  }
}

/**
 * The focus rule (capture, so it runs before the button's own handler), the menu rule and the
 * Space rule (on `document`, so it runs before the `window` listeners). Keyup is left alone: a
 * pan that began can always end. Returns the uninstall function.
 */
export function installKeyScope(): () => void {
  openedByMouse = false;
  escapeClosesMenu = false;
  pressed = null;
  const listeners: [string, EventListener][] = [
    ["pointerdown", onPressStart],
    ["mousedown", onPressStart],
    ["keydown", onTab as EventListener],
    ["click", onClick as EventListener],
    ["mouseup", onRelease as EventListener],
    ["pointerup", onRelease as EventListener],
    ["pointercancel", onPressLost],
    ["lostpointercapture", onPressLost],
    ["blur", onWindowBlur],
    ["contextmenu", onContextMenu as EventListener],
    ["keydown", onMenuKey as EventListener],
  ];
  for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
  document.addEventListener("keydown", onSpace);
  const menus = new MutationObserver(onMenuChange);
  menus.observe(document.body, { subtree: true, attributeFilter: ["aria-expanded"] });
  return () => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
    document.removeEventListener("keydown", onSpace);
    menus.disconnect();
  };
}
