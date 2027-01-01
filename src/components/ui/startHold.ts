/**
 * One START press held back.
 *
 * A number box that throws away what was typed leaves the G-code current, so
 * nothing else would stop the press that did it from running the job on the
 * number from before. NumberField leaves the reason here and START reads it
 * before anything is sent. The Material Test window's Send, Frame and Copy use
 * its boxes' numbers directly, so they read it too. STOP, the job bar's FRAME
 * and every other button work as if it were not there.
 *
 * The hold belongs to that one press. Any later edit, store or use of another
 * control releases it. The rest of a double click, or of a held Enter, is still
 * the same press.
 */

/** `button` is the one held, where that is not START. */
type Tell = (button?: string) => string;

/** How long after the held click another one still counts as the same press. */
const SAME_PRESS_MS = 400;
// Not "change": a browser fires it when a typed box loses focus, which on a
// mouse press is just after the hold is made.
const EVENTS = ["pointerdown", "click", "input", "keydown", "keyup"];

let pending: Tell | null = null; // an entry was dropped and START has not been read
let spent: { tell: Tell; at: number } | null = null; // the press already held
let repeating = false;

export function isStart(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-start-job]") !== null;
}

function watch(e: Event): void {
  if (e.type === "keydown") repeating = (e as KeyboardEvent).repeat;
  else if (e.type === "keyup") repeating = false;
  else if (e.type === "pointerdown") {
    // A new press, even on START, is not the one that dropped the entry.
    pending = null;
    if (!isStart(e.target)) releaseStartHold();
  } else if (e.type === "click") {
    if (!isStart(e.target)) releaseStartHold();
  } else releaseStartHold(); // a box, slider or menu was edited
}

export function releaseStartHold(): void {
  pending = null;
  spent = null;
  repeating = false;
  for (const type of EVENTS) document.removeEventListener(type, watch, true);
}

/** `tell` shows the reason at the box and returns it for the held button. */
export function holdStart(tell: Tell): void {
  // Removed first so that, added during an event, they do not hear that one.
  releaseStartHold();
  pending = tell;
  for (const type of EVENTS) document.addEventListener(type, watch, true);
}

/** The reason START must not run this time, or null. `detail` is the click
 *  count of the activation: 0 from a keyboard, 2 or more in a double click.
 *  `button` names the one pressed in the reason, where that is not START. */
export function takeStartHold(detail = 0, button?: string): string | null {
  if (pending) {
    spent = { tell: pending, at: Date.now() };
    pending = null;
  } else if (!spent || !(detail > 1 || repeating || Date.now() - spent.at < SAME_PRESS_MS)) {
    releaseStartHold();
    return null;
  }
  return spent.tell(button);
}
