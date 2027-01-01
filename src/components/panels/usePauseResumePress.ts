/**
 * PAUSE and RESUME are one button, and this says what a click on it does. It resumes only on a press
 * known to have begun while the button read RESUME. A press that began on PAUSE stops the job,
 * whatever the button reads when it ends, and a button reading PAUSE always stops. What a press
 * began on is noted at its real start, and only that press's own end changes the note. In doubt the
 * answer is stop, or nothing.
 *
 * A pointer press is noted at `pointerdown`, because a tap's `mousedown` comes only after the finger
 * has lifted. Its note outlives a blur: lib/keyScope takes focus off a clicked button before the
 * click is heard. A Space press clicks as the key comes up, so its note is dropped just after that,
 * or when focus leaves. Enter clicks as it goes down and needs no note.
 *
 * A disabled button, a cancelled pointer and lost capture can end a press with no click. The note
 * left behind is replaced by the next pointer press, and a keyboard or assistive click never reads a
 * pointer's. Lost capture drops nothing, since every tap ends with it before its click.
 */
import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { usePressGuard } from "./usePressGuard";

type Word = "pause" | "resume";

interface SpacePress {
  began: Word;
  /** The key has come up, so the next keyed click is this press's own. */
  up: boolean;
}

export function usePauseResumePress(reads: Word, canResume: boolean) {
  const guard = usePressGuard(canResume);
  const pointer = useRef<Word | null>(null);
  const space = useRef<SpacePress | null>(null);

  return {
    handlers: {
      onPointerDown: (e: PointerEvent) => {
        if (e.button === 0 && e.isPrimary) pointer.current = reads;
      },
      onMouseDown: (e: MouseEvent) => {
        if (e.button !== 0) return;
        // Filled here only for an engine that sent no pointer event.
        pointer.current ??= reads;
        guard.onMouseDown(e);
      },
      onKeyDown: (e: KeyboardEvent) => {
        // A held Enter clicks again and again. Having stopped the job, it must not then resume it.
        if (e.key === "Enter" && e.repeat && reads === "resume") e.preventDefault();
        // Repeat or not: WebKitGTK can mark a first press as a repeat (lib/stopKey).
        if (e.key === " ") space.current ??= { began: reads, up: false };
      },
      onKeyUp: (e: KeyboardEvent) => {
        const press = space.current;
        if (e.key !== " " || press === null) return;
        press.up = true;
        // The click follows this event, so the note is dropped after it.
        setTimeout(() => {
          if (space.current === press) space.current = null;
        }, 0);
      },
      onBlur: () => {
        space.current = null;
      },
    },

    /** What this click does, or null for nothing. */
    take(e: MouseEvent): "stop" | "resume" | null {
      // A keyboard or assistive click (detail 0) has no pointer press behind it.
      const keyed = e.detail === 0;
      const began = keyed ? (space.current?.began ?? null) : pointer.current;
      // Only its own click ends a press: a keyed click while Space is still down is not Space's.
      if (!keyed) pointer.current = null;
      else if (space.current?.up) space.current = null;
      const accepted = guard.accepts(e);
      if (reads === "pause" || began === "pause") return "stop";
      const known = began === "resume" || (keyed && began === null);
      return known && accepted ? "resume" : null;
    },
  };
}
