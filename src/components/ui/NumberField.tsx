/**
 * NumberField: a number box that keeps what is typed and stores it once.
 *
 * Typing changes only a draft held here. The draft is read, limited and handed
 * to `onCommit` on Enter, on leaving the box, on the arrow keys, or on a press
 * anywhere else in the page. Escape drops it, and so does the undo key, which
 * only reaches the history when there is no draft.
 *
 * The press listener matters because a button can keep focus from moving, and
 * then `blur` never fires: without it START would run on the number stored
 * before the one the box shows. The listener never stops or cancels an event,
 * so the same press still reaches START or STOP. The `click` listener covers an
 * activation that arrives with no pointer press, as VoiceOver and other
 * assistive tools send without moving focus first.
 *
 * When a press on START, or leaving the box, throws the entry away (refused,
 * emptied, or limited to the number already there), the G-code stays current,
 * so the box holds that START press back through `startHold`.
 *
 * A limited, rounded or refused entry says so on a line that floats beside the
 * box, clear of other numbers. It takes no space and ignores the pointer, so it
 * never moves a button, and it goes when another control is used.
 */

import { forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { holdStart, isStart, releaseStartHold } from "./startHold";
import { historyKey, inOneStep } from "../../app/store/layerEdits";

interface NumberFieldProps {
  /** The name the box is announced by. */
  label: string;
  value: number;
  /** Called only when the stored number should change. */
  onCommit: (value: number) => void;
  /** The limit in force on this setting, applied once at commit. */
  limit?: (n: number) => number;
  /** Entries refused outright, where raising them to the limit would be unsafe. */
  refuse?: (n: number) => boolean;
  /** The real limits, for assistive technology. */
  min?: number;
  max?: number;
  /** Round the number on screen to this many places. The stored one is left. */
  places?: number;
  /** Set for a whole-number setting, to the name used when a decimal is typed.
   *  "1,200" is then twelve hundred, and only ".0" or ".00" may follow a point. */
  whole?: string;
  /** One arrow press. Shift makes it ten. */
  step?: number;
  /** How the line reads when the limit changes a number. */
  changed?: string;
  /** Box width in px. Left out, the box takes the room its row has. */
  width?: number;
  /** Which side of the box the line sits on. */
  side?: "left" | "right";
  /** Moves the line where the side alone would cover a neighbouring number. */
  lineAt?: React.CSSProperties;
  /** Set where the held buttons use this number themselves. No G-code goes
   *  stale there, so a limited entry holds the press as well. */
  sends?: boolean;
  title?: string;
  style?: React.CSSProperties;
}

/** The number a person meant, null when it cannot be told, or "fraction" for a
 *  decimal in a whole-number setting. A comma is a decimal point, except before
 *  groups of three digits, where it could be a thousands mark: whole-number
 *  settings read it as one and the rest refuse. */
function readNumber(raw: string, whole: boolean): number | "fraction" | null {
  let text = raw.replace(/^\u2212/, "-");
  if (/^[+-]?[1-9]\d{0,2}(,\d{3})+$/.test(text)) {
    if (!whole) return null;
    text = text.replace(/,/g, "");
  } else if (text.includes(",")) {
    if (whole) return null;
    text = text.replace(",", ".");
  }
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) return null;
  // "1.20" or "1.200" may be a slip for 1200, and reading 1 is unsafe.
  if (whole && text.includes(".") && !/\.0{0,2}$/.test(text)) return "fraction";
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** Brings a box into its scrolling column. Not `scrollIntoView`, which would
 *  also shift the clipped frames around the column, and the job bar with them.
 *  A box too tall for the column stops with its top still in view. */
export function reveal(el: HTMLElement) {
  let column = el.parentElement;
  while (column) {
    const scrolls = column.scrollHeight > column.clientHeight;
    if (scrolls && /auto|scroll/.test(getComputedStyle(column).overflowY)) break;
    column = column.parentElement;
  }
  if (!column) return;
  const box = el.getBoundingClientRect();
  const view = column.getBoundingClientRect();
  if (box.top < view.top) column.scrollTop += box.top - view.top - 16;
  else if (box.bottom > view.bottom) {
    column.scrollTop += Math.max(
      0,
      Math.min(box.bottom - view.bottom + 16, box.top - view.top - 8)
    );
  }
}

const boxStyle: React.CSSProperties = {
  background: "var(--bg-input)",
  border: "1px solid var(--border-control)",
  borderRadius: "var(--radius-sm)",
  color: "var(--text-primary)",
  padding: "3px 6px",
  fontSize: "var(--text-xs)",
  textAlign: "right",
  minHeight: "24px",
};

// Level with its own box: two lines fit inside the row and the gaps around it.
const lineStyle: React.CSSProperties = {
  position: "absolute",
  top: "50%",
  transform: "translateY(-50%)",
  zIndex: 20,
  width: "max-content",
  pointerEvents: "none",
  background: "var(--bg-elevated)",
  border: "1px solid var(--warning)",
  borderRadius: "var(--radius-sm)",
  color: "var(--text-primary)",
  padding: "0 6px",
  fontSize: "var(--text-xs)",
  lineHeight: "14px",
  textAlign: "left",
  textTransform: "none",
  letterSpacing: "normal",
  overflowWrap: "anywhere",
};

const besideStyle: Record<"left" | "right", React.CSSProperties> = {
  left: { right: "calc(100% + 4px)", maxWidth: "160px" },
  right: { left: "calc(100% + 4px)", maxWidth: "140px" },
};

/** The ref is the input itself, for callers that need to focus the box. */
export const NumberField = forwardRef<HTMLInputElement, NumberFieldProps>(function NumberField(
  {
    label,
    value,
    onCommit,
    limit,
    refuse,
    min,
    max,
    places,
    whole,
    step = 1,
    changed = "Limited to",
    width,
    side = "right",
    lineAt,
    sends,
    title,
    style,
  },
  ref
) {
  const [draft, setDraft] = useState<string | null>(null);
  // The line belongs to the number it was said about: once the stored value
  // moves by another door (a slider, a preset) it is no longer true.
  const [said, setSaid] = useState<{ text: string; about: number; bad?: boolean } | null>(null);
  const lineId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inputRef.current as HTMLInputElement, []);
  // One held arrow key is one undo step, however often it repeats.
  const arrow = useRef<object | null>(null);
  // Read by handlers that can run twice for one press (pointerdown, then blur).
  const draftRef = useRef<string | null>(null);

  // A project file written before a setting existed leaves it undefined.
  const shown =
    value === undefined || value === null
      ? ""
      : String(places === undefined ? value : Number(value.toFixed(places)));

  function hold(next: string | null) {
    draftRef.current = next;
    setDraft(next);
  }

  /** Says why nothing was stored. */
  function keep(why: string, who: "it" | "Kerf") {
    const kept = shown === "" ? "nothing changed" : `${who} kept ${shown}`;
    setSaid({ text: `${why}, so ${kept}.`, about: value, bad: true });
  }

  function refused(typed: number | string) {
    keep(`${typed} is too small here`, "Kerf");
  }

  /** Stores a readable number. True when a limit left the old one in place, or,
   *  with `sends`, when a limit changed the number at all. */
  function apply(typed: number): boolean {
    // A typed number is already whole; an arrow can start from a stored one that is not.
    const rounded = whole ? Math.round(typed) : typed;
    const next = limit ? limit(rounded) : rounded;
    if (next !== rounded) setSaid({ text: `${changed} ${next}.`, about: next });
    else if (rounded !== typed) setSaid({ text: `Rounded to ${next}.`, about: next });
    else setSaid(null);
    if (next !== value) {
      releaseStartHold();
      onCommit(next);
    }
    return next !== rounded && (next === value || !!sends);
  }

  /** Stores the draft's text. True when what was typed was thrown away. */
  function settle(text: string): boolean {
    if (text === "") {
      keep("The box was empty", "it");
      return true;
    }
    const typed = readNumber(text, !!whole);
    if (typed === "fraction") keep(`${whole} takes whole numbers`, "Kerf");
    else if (typed === null) keep(`Kerf couldn't read ${text}`, "it");
    else if (refuse?.(typed)) refused(text);
    else return apply(typed);
    return true;
  }

  /** What START, or `button`, says when it is held for this box, shown here as well. */
  function tell(button = "START"): string {
    const words = `${label} ${sends ? "now" : "still"} says ${shown}. Check it, then press ${button} again.`;
    setSaid({ text: words, about: value, bad: true });
    if (inputRef.current) reveal(inputRef.current);
    return words;
  }

  /** `holds` is set when the draft ends by a press on START, or by leaving the
   *  box, which may be on the way there. Enter leaves the person at the box. */
  function commit(holds: boolean) {
    const text = draftRef.current?.trim();
    if (text === undefined) return;
    hold(null);
    // The number already there: nothing is written, so nothing goes stale and
    // a preset keeps its name.
    if (text === shown) return;
    // Through the ref, so that the words give the number as it is by then.
    if (settle(text) && holds) holdStart((button) => tellRef.current(button));
  }

  // An arrow goes where typing could: a step onto a refused number is refused.
  function nudge(by: number) {
    const text = draftRef.current?.trim();
    let from = value;
    if (text !== undefined && text !== "") {
      const typed = readNumber(text, !!whole);
      if (typeof typed !== "number" || refuse?.(typed)) return commit(false);
      from = typed;
    }
    if (!Number.isFinite(from)) return;
    hold(null);
    // Six places clears binary noise such as 0.1 + 0.01.
    const next = Number((from + by).toFixed(6));
    if (refuse?.(next)) refused(next);
    else apply(next);
  }

  const commitRef = useRef(commit);
  const tellRef = useRef(tell);
  useLayoutEffect(() => {
    commitRef.current = commit;
    tellRef.current = tell;
  });

  const drafting = draft !== null;
  useLayoutEffect(() => {
    if (!drafting) return;
    const elsewhere = (e: Event) => {
      if (e.target !== inputRef.current) commitRef.current(isStart(e.target));
    };
    document.addEventListener("pointerdown", elsewhere, true);
    document.addEventListener("click", elsewhere, true);
    return () => {
      document.removeEventListener("pointerdown", elsewhere, true);
      document.removeEventListener("click", elsewhere, true);
    };
  }, [drafting]);

  const line = said !== null && Object.is(said.about, value) ? said.text : "";

  // The line goes once another control is used. These are added after the press
  // or key that raised it has been handled, so that one does not clear it.
  const saying = line !== "";
  useLayoutEffect(() => {
    if (!saying) return;
    const used = (e: Event) => {
      if (e.target !== inputRef.current) setSaid(null);
    };
    document.addEventListener("pointerdown", used, true);
    document.addEventListener("keydown", used, true);
    return () => {
      document.removeEventListener("pointerdown", used, true);
      document.removeEventListener("keydown", used, true);
    };
  }, [saying]);

  // Stop (Ctrl+. or Cmd+. and Shift+Escape) is never handled or stopped here.
  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (draftRef.current !== null && historyKey(e)) {
      // The box takes the key first: it gives back its own number and the
      // history is left alone.
      e.preventDefault();
      e.stopPropagation();
      hold(null);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter" && draftRef.current !== null) {
      e.preventDefault();
      commit(false);
    } else if (e.key === "Escape" && !e.shiftKey && draftRef.current !== null) {
      // Stopped only while there is something to undo, so that a dialog
      // around the box does not close under it.
      e.preventDefault();
      e.stopPropagation();
      hold(null);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      if (!e.repeat || !arrow.current) arrow.current = {};
      const by = (e.key === "ArrowUp" ? step : -step) * (e.shiftKey ? 10 : 1);
      inOneStep(arrow.current, () => nudge(by));
    }
  }

  return (
    <span
      style={{
        position: "relative",
        display: "inline-flex",
        ...(width === undefined ? { flex: 1, minWidth: 0 } : { flexShrink: 0 }),
      }}
    >
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        role="spinbutton"
        aria-label={label}
        aria-valuenow={Number.isFinite(value) ? value : undefined}
        // Read over valuenow, so a screen reader hears what the box shows.
        aria-valuetext={draft ?? shown}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-describedby={line ? lineId : undefined}
        aria-invalid={line && said?.bad ? true : undefined}
        autoComplete="off"
        spellCheck={false}
        value={draft ?? shown}
        title={title}
        onChange={(e) => {
          hold(e.target.value);
          setSaid(null);
        }}
        onKeyDown={handleKeyDown}
        onBlur={() => commit(true)}
        style={{ ...boxStyle, width: width === undefined ? "100%" : `${width}px`, ...style }}
      />
      {/* Always present, so that screen readers hear it arrive. */}
      <span
        id={lineId}
        role="status"
        style={
          line
            ? { ...lineStyle, ...besideStyle[side], ...lineAt }
            : { position: "absolute", pointerEvents: "none" }
        }
      >
        {line}
      </span>
    </span>
  );
});
