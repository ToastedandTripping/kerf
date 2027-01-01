/**
 * START, FRAME and RESUME move the head. A mouse click on one counts only if its mousedown came
 * while the button was already available, and only as a single click: a press that began before the
 * button enabled, and the second click of a double click, do nothing. Only the primary button's
 * mousedown is noted. A keyboard or assistive click (detail 0) always counts. STOP and PAUSE use no
 * guard, and a press that began on PAUSE pauses even if it is released on RESUME
 * (usePauseResumePress).
 */
import { useLayoutEffect, useRef, type MouseEvent } from "react";

export function usePressGuard(available: boolean) {
  const period = useRef(0);
  const pressedIn = useRef(-1);

  // A new period each time it becomes available, set before the next event can arrive.
  useLayoutEffect(() => {
    if (available) period.current += 1;
  }, [available]);

  return {
    /** React does not call this on a disabled button. */
    onMouseDown: (e: MouseEvent) => {
      if (e.button === 0) pressedIn.current = period.current;
    },
    accepts: (e: MouseEvent) => {
      const began = pressedIn.current;
      pressedIn.current = -1;
      return e.detail === 0 || (e.detail === 1 && began === period.current);
    },
  };
}
