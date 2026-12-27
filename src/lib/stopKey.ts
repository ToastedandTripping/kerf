/**
 * The keyboard STOP: Ctrl+. (Cmd+. on macOS) and Shift+Esc (DECISIONS 2026-10-05).
 *
 * One window capture-phase listener, installed at module load from main.tsx. Capture runs before
 * React's root container, so a component that stops propagation (the canvas text editor) cannot
 * swallow the chord, and before every dialog's Escape handler. It depends on no component, so it
 * keeps working after a render crash has replaced the UI.
 */

import { useStore } from "../app/store";
import { operatorStop } from "./machine/operatorStop";

/**
 * True for either Stop chord. `isComposing` is deliberately not consulted: a chord the page
 * receives during composition is one the input method did not take. A key the input method does
 * take arrives as `key: "Process"` or not at all, and matches neither branch.
 */
export function isStopChord(e: KeyboardEvent): boolean {
  // Chord 1. `key` is "." on most layouts. US and UK report ">" with Shift held, so that shape is
  // matched by physical key too. `code` alone is never enough: "Period" is the letter V on Dvorak,
  // and Ctrl+V must not stop the machine.
  if ((e.ctrlKey || e.metaKey) && (e.key === "." || (e.code === "Period" && e.key === ">"))) {
    return true;
  }
  // Chord 2. Shift and nothing else.
  return e.key === "Escape" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
}

/**
 * The current hold already sent a stop. `e.repeat` alone cannot say so: it means the key was
 * already down, and a hold can begin before it is a chord ("." just before Ctrl, Escape before
 * Shift).
 *
 * macOS sends no keyup for a key released while Cmd is held, so nothing depends on one arriving. A
 * flag left set costs only a chord that the webview marks as a repeat.
 */
let holdStopped = false;

function endHold(): void {
  holdStopped = false;
}

/**
 * Leaving the window ends the hold: the keyup goes elsewhere, and WebKitGTK then marks the next
 * press of the same key as a repeat. An element's blur also reaches a capture listener, so only an
 * event aimed at the window itself counts.
 */
function onBlur(e: Event): void {
  if (e.target === e.currentTarget) endHold();
}

function onStopKey(e: KeyboardEvent): void {
  if (!isStopChord(e)) {
    if (!e.repeat) endHold();
    return;
  }
  // Consumed whether or not a machine is connected, so the chords behave the same in every state.
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.repeat && holdStopped) return;
  // The STOP button's `disabled`. A refused press leaves the hold unstopped.
  if (!useStore.getState().machineConnected) return;
  holdStopped = true;
  void operatorStop();
}

let installed = false;

function uninstallStopKey(): void {
  window.removeEventListener("keydown", onStopKey, { capture: true });
  window.removeEventListener("keyup", endHold, { capture: true });
  window.removeEventListener("blur", onBlur, { capture: true });
  endHold();
  installed = false;
}

/** Install the Stop keys. Idempotent. Returns the uninstall function, which only tests use. */
export function installStopKey(): () => void {
  if (!installed) {
    window.addEventListener("keydown", onStopKey, { capture: true });
    // Only ends the hold: it never consumes or alters the keyup.
    window.addEventListener("keyup", endHold, { capture: true });
    window.addEventListener("blur", onBlur, { capture: true });
    installed = true;
  }
  return uninstallStopKey;
}
