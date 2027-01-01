/**
 * The one way Kerf speaks to a screen reader without moving focus.
 *
 *   announce("Saved.")                          polite
 *   announce("Connection lost.", { now: true }) assertive: an alarm, a lost link, a failed stop
 *
 * At most one message a second. In a job one ordinary message waits and a newer one replaces it;
 * outside a job up to three wait in order. Urgent messages wait apart, in order, and go first.
 *
 * Whoever adopts this removes the live attribute from the visible element, so nothing speaks twice.
 *
 * The two regions live in the open dialog when there is one, because a live region outside an
 * aria-modal dialog is dropped (WebKit bug 276553). They carry aria-live and no role, so a
 * component's own `status` or `alert` stays the only one. Nothing here throws, takes focus or
 * writes to the store.
 */
import { useStore } from "../../app/store";

/** Least time between two messages. */
const GAP_MS = 1000;
/** A region has to be in the page this long before its text is read. */
const SETTLE_MS = 100;
const LINE_MS = 10_000;
const MAX_WAITING = 3;
const DIALOG = '[aria-modal="true"]';

type Politeness = "polite" | "assertive";

interface Region {
  el: HTMLElement;
  placedAt: number;
}

const regions: Partial<Record<Politeness, Region>> = {};
let ordinary: string[] = [];
let urgent: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let spokenText = "";
let spokenAt = Number.NEGATIVE_INFINITY;

/** The dialog holding focus, else the last one in the page, else the page. */
function host(): Element {
  const focused = document.activeElement?.closest(DIALOG);
  if (focused) return focused;
  const dialogs = document.querySelectorAll(DIALOG);
  return dialogs[dialogs.length - 1] ?? document.body;
}

/** Make the region, or move it to where it will be heard. */
function place(politeness: Politeness): Region {
  let region = regions[politeness];
  if (!region) {
    const el = document.createElement("div");
    el.setAttribute("aria-live", politeness);
    el.dataset.announce = politeness;
    el.style.cssText =
      "position:absolute;top:0;left:0;width:1px;height:1px;overflow:hidden;" +
      "clip-path:inset(50%);white-space:nowrap";
    region = regions[politeness] = { el, placedAt: 0 };
  }
  const parent = host();
  if (region.el.parentElement !== parent || !region.el.isConnected) {
    // Old lines would be read again from their new place.
    region.el.textContent = "";
    parent.appendChild(region.el);
    region.placedAt = Date.now();
  }
  return region;
}

function write(politeness: Politeness, text: string, check = true): void {
  try {
    // Placed again here: the dialog may have closed while the message waited.
    const region = place(politeness);
    const settling = region.placedAt + SETTLE_MS - Date.now();
    if (settling > 0) {
      spokenAt = Date.now() + settling;
      setTimeout(() => write(politeness, text, check), settling);
      return;
    }
    const line = document.createElement("div");
    line.textContent = text;
    region.el.appendChild(line);
    spokenAt = Date.now();
    setTimeout(() => line.remove(), LINE_MS);
    // A dialog that closes, or takes focus, can take the line away before it is read.
    if (check) {
      setTimeout(() => {
        if (!line.isConnected) write(politeness, text, false);
      }, SETTLE_MS);
    }
  } catch {
    // A message that cannot be shown is lost. The caller is not told.
  }
}

/** A job that has started leaves only the newest ordinary message waiting. */
function cutForJob(): boolean {
  const running = useStore.getState().jobRunning;
  if (running) ordinary = ordinary.slice(-1);
  return running;
}

/** Speak the next waiting message if its second has passed, else set the one timer for it. */
function pump(): void {
  if (timer !== null || (urgent.length === 0 && ordinary.length === 0)) return;
  // Bounded, so a clock set backwards cannot hold speech back.
  const wait = Math.min(spokenAt + GAP_MS - Date.now(), GAP_MS + SETTLE_MS);
  if (wait > 0) {
    timer = setTimeout(() => {
      timer = null;
      try {
        cutForJob();
        pump();
      } catch {
        // As in write().
      }
    }, wait);
    return;
  }
  const politeness: Politeness = urgent.length > 0 ? "assertive" : "polite";
  const text = (urgent.length > 0 ? urgent : ordinary).shift()!;
  spokenText = text;
  spokenAt = Date.now();
  write(politeness, text);
  pump();
}

export function announce(text: string, options: { now?: boolean } = {}): void {
  try {
    if (!text) return;
    const running = cutForJob();
    const justSaid = text === spokenText && Date.now() - spokenAt < GAP_MS;
    if (options.now) {
      if (justSaid || urgent.includes(text)) return;
      // Waiting as ordinary news, it moves up.
      ordinary = ordinary.filter((t) => t !== text);
      urgent = [...urgent, text].slice(-MAX_WAITING);
    } else {
      if (urgent.includes(text) || ordinary.includes(text)) return;
      if (justSaid) {
        // In a job it is also the latest word, so an older waiting line is out of date.
        if (running) ordinary = [];
        return;
      }
      ordinary = [...ordinary, text].slice(running ? -1 : -MAX_WAITING);
    }
    pump();
  } catch {
    // Speaking is never a reason for the caller to fail.
  }
}

/** Put the regions in a dialog as it takes focus, so they have settled before the next message. */
function onFocusIn(e: FocusEvent): void {
  try {
    const inDialog = e.target instanceof Element && e.target.closest(DIALOG) !== null;
    if (!inDialog && !regions.polite && !regions.assertive) return;
    place("polite");
    place("assertive");
  } catch {
    // As in write().
  }
}

if (typeof document !== "undefined") document.addEventListener("focusin", onFocusIn);

/** Test only: forget what was said and what waits, and take the regions out of the page. */
export function _resetAnnounce(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  ordinary = [];
  urgent = [];
  spokenText = "";
  spokenAt = Number.NEGATIVE_INFINITY;
  regions.polite?.el.remove();
  regions.assertive?.el.remove();
  delete regions.polite;
  delete regions.assertive;
}
