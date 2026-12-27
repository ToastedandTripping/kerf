/**
 * grblLine.ts -- one reading of a GRBL line, and what it can do to the laser.
 *
 * `normalizeGrblLine` is the controller's line reader as `connection.ts` and
 * native's `normalize_grbl_line` have it. The classifiers answer the activity
 * ledger's two questions: can this line command output, and is it a clean
 * laser-off. Both are conservative: a doubtful line is "on" and never clears.
 */

/** Normalize as GRBL 1.1's line reader does before it executes the line:
 *  drop ( ... ) comments, cut at ';', delete every char <= 0x20 and every '/',
 *  upper-case. (S3: extracted verbatim from isGrblSettingsWrite.) */
export function normalizeGrblLine(cmd: string): string {
  return (
    cmd
      .replace(/\([^)]*\)?/g, "")
      .split(";")[0]
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x20/]/g, "")
      .toUpperCase()
  );
}

/** The second view: upper-cased, whitespace removed, comments kept. */
function rawView(line: string): string {
  // eslint-disable-next-line no-control-regex
  return line.toUpperCase().replace(/[\x00-\x20]/g, "");
}

/** M3 or M4 with any leading zeros and no further digit (so never M30). GRBL's
 *  number reader takes a leading '+', so M+3 is M3. */
const SPINDLE_ON = /M\+?0*[34](?![0-9])/;

/** Exactly M5 or M05, optionally after a line number. No '+' here: failing to
 *  clear is the safe error. */
const CLEAN_M5 = /^(N\d+)?M0?5$/;

/** A line that resets the controller or runs its stored startup blocks, or
 *  stores one (which executes it). Takes the normalized view. */
function isStartupTrigger(norm: string): boolean {
  return /^\$(H|C|RST=|SLP|N\d+=)/.test(norm);
}

/** True when an S word carries a value that is not zero or does not parse. */
function hasLiveSWord(norm: string): boolean {
  for (const match of norm.matchAll(/S([+-]?(?:\d+(?:\.\d*)?|\.\d+))?/g)) {
    if (match[1] === undefined || Number(match[1]) !== 0) return true;
  }
  return false;
}

/** `$C` puts the controller into check mode (or resets it out), and there it
 *  answers ok to lines it does not run. */
export function isCheckModeToggle(line: string): boolean {
  return normalizeGrblLine(line).startsWith("$C");
}

/** True when the line may leave the laser commanded on. */
export function isEnergizingLine(line: string): boolean {
  const norm = normalizeGrblLine(line);
  if (SPINDLE_ON.test(norm) || SPINDLE_ON.test(rawView(line))) return true;
  if (isStartupTrigger(norm)) return true;
  // A `$` line's S is part of a system command, not a spindle word.
  return !norm.startsWith("$") && hasLiveSWord(norm);
}

/** The one line that can clear the commanded-output record: an M5 the
 *  controller reads as exactly M5. A line that is "on" by either view never
 *  clears, so `M5 (M3)` does not. */
export function isClearingLine(line: string): boolean {
  return CLEAN_M5.test(normalizeGrblLine(line)) && !isEnergizingLine(line);
}

/** How far back from its end a program is read for its last spindle word.
 *  Kerf's programs end in M5 within a few lines; one with no spindle word in
 *  this tail does not clear. */
export const PROGRAM_TAIL_LINES = 1000;

const isBreak = (char: string) => char === "\n" || char === "\r";

function lineStart(text: string, at: number): number {
  let start = at;
  while (start > 0 && !isBreak(text[start - 1])) start--;
  return start;
}

function lineEnd(text: string, at: number): number {
  let end = at;
  while (end < text.length && !isBreak(text[end])) end++;
  return end;
}

/** The program's last M3, M4 or M5, read from the end; null if the tail has
 *  none. The sign stays in the capture, so a last word of M+5 does not clear. */
function lastSpindleWord(text: string): string | null {
  let end = text.length;
  for (let read = 0; end >= 0 && read < PROGRAM_TAIL_LINES; read++) {
    const start = lineStart(text, end);
    let lastSpindle: string | null = null;
    const norm = normalizeGrblLine(text.slice(start, end));
    for (const match of norm.matchAll(/M(\+?)0*([345])(?![0-9])/g)) {
      lastSpindle = match[1] + match[2];
    }
    if (lastSpindle !== null) return lastSpindle;
    end = start - 1;
  }
  return null;
}

/** A whole program (buffered streaming). The ledger takes it as able to command
 *  output without reading it, so that nothing long runs ahead of the post; this
 *  answers only what else it needs, from the lines holding `$` and from the
 *  tail. `clears` means: its last spindle word is M5 (without a '+') and no line
 *  is a startup or reset trigger. `check` means a line toggles check mode. */
export function classifyProgram(text: string): { clears: boolean; check: boolean } {
  let trigger = false;
  let check = false;
  // Only a line holding `$` can be either.
  for (let at = text.indexOf("$"); at !== -1; ) {
    const end = lineEnd(text, at);
    const norm = normalizeGrblLine(text.slice(lineStart(text, at), end));
    if (isStartupTrigger(norm)) trigger = true;
    if (norm.startsWith("$C")) check = true;
    at = text.indexOf("$", end);
  }
  return { clears: !trigger && lastSpindleWord(text) === "5", check };
}
