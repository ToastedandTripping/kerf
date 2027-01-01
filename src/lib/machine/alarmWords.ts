/**
 * The words of the Machine panel's alarm box, from facts the store holds. Pure.
 *
 * The box names no cause that Kerf doesn't know: a number only when it belongs to the alarm the
 * machine is in now, "Kerf reset it." only on native's word, and otherwise no cause at all.
 */

interface ConsoleLine {
  text: string;
  type: string;
}

export interface AlarmWords {
  title: string;
  cause: string | null;
  next: string;
}

/** GRBL's alarm numbers in plain words. The probe alarms (4, 5) and any number not here get no
 *  cause. Static protocol data. */
const CAUSES: Record<string, string> = {
  "1": "A limit switch was hit.",
  // No job is named: a line typed in the console can cause it too.
  "2": "A move asked for a spot past the end of travel.",
  "3": "It was reset while it was moving.",
  "6": "Homing didn't finish.",
  "7": "Homing didn't finish.",
  "8": "Homing didn't finish.",
  "9": "Homing didn't finish.",
};

/**
 * The number of the last alarm the console shows, if nothing since has put it behind us: null
 * from `since` back (the store's `connectMark`), once a `$H` or `$X` was sent, or where the
 * controller announced itself again in the middle of a connection.
 */
export function alarmNumber(
  lines: ReadonlyArray<ConsoleLine>,
  since: ConsoleLine | null = null
): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i] === since) return null;
    const { text, type } = lines[i];
    if (type === "sent") {
      // GRBL ignores spaces and case. A line that was typed is not an alarm, whatever it says.
      const sent = text.replace(/\s/g, "").toUpperCase();
      if (sent === "$X" || sent.startsWith("$H")) return null;
      continue;
    }
    const found = /ALARM:(\d+)/.exec(text);
    if (found) return found[1];
    // A restart that is seen in a line's answer. One the status poll sees writes no line.
    if (type === "received" && text.startsWith("Grbl ")) return null;
  }
  return null;
}

export function alarmWords(state: {
  consoleLines: ReadonlyArray<ConsoleLine>;
  connectMark: ConsoleLine | null;
  resetLock: boolean;
  homingSetting: "on" | "off" | "unread";
  /** `canStartJob`, asked of the whole store, admits the job and would home it first. */
  startHomesFirst: boolean;
}): AlarmWords {
  const shown = alarmNumber(state.consoleLines, state.connectMark);
  // `resetLock` says there has been no alarm but a plain 3 since the last home, so any other
  // number still on show is an older one.
  const number = state.resetLock && shown !== "3" ? null : shown;
  const cause =
    number !== null ? (CAUSES[number] ?? null) : state.resetLock ? "Kerf reset it." : null;
  const next = state.startHomesFirst
    ? "Press Home, or START will home it first."
    : state.homingSetting === "off"
      ? "Check it, then press Unlock."
      : "Check it, then press Home.";
  const title =
    number === null ? "The machine is locked." : `The machine is locked (alarm ${number}).`;
  return { title, cause, next };
}
