/**
 * The words of the alarm box. The table gives what the console shows, where the connection began,
 * native's `resetLock`, `$22` and whether START would home first, and the words they must give.
 * No row may name a cause Kerf doesn't know.
 */
import { describe, it, expect } from "vitest";
import { alarmNumber, alarmWords } from "../alarmWords";

type Line = { text: string; type: "sent" | "received" | "info" | "error" | "warning" };
const sent = (text: string): Line => ({ text, type: "sent" });
const got = (text: string): Line => ({ text, type: "received" });
const alarm = (n: number): Line => ({ text: `ALARM:${n}`, type: "error" });
const BANNER = got("Grbl 1.1h ['$' for help]");
/** The first words of connections: the store's mark is on the line itself. */
const QUIET = got("Connected to /dev/ttyUSB0 at 115200 baud");
const HAL = got("GrblHAL 1.1f ['$' or '$HELP' for help]");
const BOOT = got("ets Jun  8 2016 ALARM:1 Grbl 1.1h ['$' for help]");

const LOCKED = "The machine is locked.";
const numbered = (n: number) => `The machine is locked (alarm ${n}).`;
const HIT = "A limit switch was hit.";
const PAST = "A move asked for a spot past the end of travel.";
const MOVING = "It was reset while it was moving.";
const HOMING = "Homing didn't finish.";
const OURS = "Kerf reset it.";
const HOME = "Check it, then press Home.";
const UNLOCK = "Check it, then press Unlock.";
const START_HOMES = "Press Home, or START will home it first.";

interface Row {
  lines: Line[];
  since?: Line;
  resetLock?: boolean;
  homing?: "on" | "off" | "unread";
  startHomes?: boolean;
  title: string;
  cause: string | null;
  next: string;
}

function row(lines: Line[], title: string, cause: string | null, patch: Partial<Row> = {}): Row {
  return { lines, title, cause, next: HOME, ...patch };
}

const OUR_RESET = { resetLock: true, startHomes: true, next: START_HOMES };

const ROWS: [string, Row][] = [
  ["our own reset", row([], LOCKED, OURS, OUR_RESET)],
  ["our own reset, answered ALARM:3", row([alarm(3)], numbered(3), MOVING, OUR_RESET)],
  ["our reset after an alarm homed away unseen", row([alarm(1)], LOCKED, OURS, OUR_RESET)],
  ["our own reset, and START would refuse", row([], LOCKED, OURS, { resetLock: true })],
  ["ALARM:1", row([alarm(1)], numbered(1), HIT)],
  ["ALARM:2", row([alarm(2)], numbered(2), PAST)],
  ["ALARM:3 that native does not call ours", row([alarm(3)], numbered(3), MOVING)],
  ["ALARM:4, a probe", row([alarm(4)], numbered(4), null)],
  ["ALARM:5, a probe", row([alarm(5)], numbered(5), null)],
  ["ALARM:6", row([alarm(6)], numbered(6), HOMING)],
  ["ALARM:7", row([alarm(7)], numbered(7), HOMING)],
  ["ALARM:8", row([alarm(8)], numbered(8), HOMING)],
  ["ALARM:9", row([alarm(9)], numbered(9), HOMING)],
  ["a number GRBL 1.1 does not have", row([alarm(12)], numbered(12), null)],
  ["the latest of two", row([alarm(1), alarm(8)], numbered(8), HOMING)],
  [
    "inside a longer line",
    row([{ text: "Send failed: alarm: ALARM:1", type: "error" }], numbered(1), HIT),
  ],
  ["an old alarm, then $X", row([alarm(1), sent("$X"), got("ok")], LOCKED, null)],
  ["an old alarm, then $H", row([alarm(1), sent("$H"), got("ok")], LOCKED, null)],
  ["the same typed as GRBL also takes it", row([alarm(1), sent("$ h")], LOCKED, null)],
  ["$X typed small", row([alarm(1), sent("$x")], LOCKED, null)],
  ["an alarm after the $H", row([sent("$H"), alarm(9)], numbered(9), HOMING)],
  ["$$ puts nothing behind us", row([alarm(1), sent("$$")], numbered(1), HIT)],
  ["a line that was only typed", row([sent("ALARM:1")], LOCKED, null)],
  ["an old alarm, then a restart seen in an answer", row([alarm(1), BANNER], LOCKED, null)],
  ["an alarm since the controller announced itself", row([BANNER, alarm(1)], numbered(1), HIT)],
  ["before a silent connect", row([alarm(1), QUIET], LOCKED, null, { since: QUIET })],
  ["before a GrblHAL connect", row([alarm(1), HAL, got("ok")], LOCKED, null, { since: HAL })],
  ["in the boot text of the connect", row([BOOT], LOCKED, null, { since: BOOT })],
  ["raised after the connect", row([QUIET, alarm(1)], numbered(1), HIT, { since: QUIET })],
  ["the connect's line fallen off", row([alarm(1)], numbered(1), HIT, { since: QUIET })],
  ["no number at all", row([got("ok")], LOCKED, null)],
  ["homing off", row([alarm(1)], numbered(1), HIT, { homing: "off", next: UNLOCK })],
  [
    "homing off, our own reset",
    row([], LOCKED, OURS, { resetLock: true, homing: "off", next: UNLOCK }),
  ],
  ["homing unread, our own reset", row([], LOCKED, OURS, { resetLock: true, homing: "unread" })],
  ["homing unread", row([], LOCKED, null, { homing: "unread" })],
];

describe("alarmWords", () => {
  it.each(ROWS)("%s", (_name, r) => {
    const words = alarmWords({
      consoleLines: r.lines,
      connectMark: r.since ?? null,
      resetLock: r.resetLock ?? false,
      homingSetting: r.homing ?? "on",
      startHomesFirst: r.startHomes ?? false,
    });
    expect(words).toEqual({ title: r.title, cause: r.cause, next: r.next });
  });

  it("has no number from an empty console", () => {
    expect(alarmNumber([])).toBeNull();
  });
});
