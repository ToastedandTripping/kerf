/**
 * Where an imported drawing lands, which is where it burns.
 *
 * Ruling (.claude/DECISIONS.md, 2026-12-31): as drawn when its page is the size
 * of the bed, centred on the bed otherwise, with the other choice in the import
 * window. As drawn has no code here: the shapes go in untouched.
 */
import { movePartial } from "../geometry";
import type { DesignObject } from "../../app/types";

export interface Size {
  width: number;
  height: number;
}

/** A stated page in the units shapes arrive in, with its corner. */
export interface Frame extends Size {
  x: number;
  y: number;
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type Place = "drawn" | "centre";

/** Covers a page written in whole pixels or rounded inches. */
const BED_TOLERANCE_MM = 2;
/** So that a page worked out from a scale cannot miss the limit by rounding. */
const FLOAT_SLACK = 1e-6;
/** The page holds a shape, to this much. */
const HOLDS_MM = 0.01;

/** Both sides within the tolerance of one bed's, either way up. */
export function isBedSized(page: Size, beds: readonly Size[]): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= BED_TOLERANCE_MM + FLOAT_SLACK;
  return beds.some(
    (bed) =>
      (near(page.width, bed.width) && near(page.height, bed.height)) ||
      (near(page.width, bed.height) && near(page.height, bed.width))
  );
}

const bedWords = ({ width, height }: Size): string => `${width} × ${height} mm bed`;

export interface StartPlace {
  place: Place;
  reason: string;
  /** The page fits, but the shapes were not placed by it, so `reason` is a warning. */
  unsure: boolean;
}

/** Where a file lands by itself, and why. `known` is the last bed this computer
 *  knew for the machine, or null. `what` is the word for the page. */
export function startPlace(
  { page, frame }: { page: Size | null; frame: Frame | null },
  bed: Size,
  known: Size | null,
  what: "page" | "picture" = "page"
): StartPlace {
  const centre = (reason: string): StartPlace => ({ place: "centre", reason, unsure: false });
  const drawn = (whose: string): StartPlace => {
    // The page's size vouches for the place only when the shapes sit on the page
    // and its corner is the bed's.
    const placed = !!frame && Math.abs(frame.x) <= HOLDS_MM && Math.abs(frame.y) <= HOLDS_MM;
    return {
      place: "drawn",
      reason: placed
        ? `The ${what} is the size of ${whose} bed.`
        : "Kerf couldn't use this file's page to place the drawing. Check its place before you burn.",
      unsure: !placed,
    };
  };
  if (!page) return centre("Kerf found no page size in this file.");
  if (isBedSized(page, [bed])) return drawn("the");
  if (known && isBedSized(page, [known])) return drawn("your machine's");
  const compared = known
    ? ""
    : ` Compared with the ${bedWords(bed)} shown, because Kerf hasn't read your machine's bed yet.`;
  return centre(`The ${what} isn't the size of the bed.${compared}`);
}

/** The bed that counts. A drawing is centred on it and measured against it, and
 *  nothing else decides which it is. The one in use counts when it was read or
 *  confirmed for the connected machine. Otherwise the machine's last known bed
 *  does, and `note` says so, and with none known the bed shown. */
export function centreBed(
  bed: Size,
  known: Size | null,
  confirmed: boolean
): { on: Size; note: string | null } {
  if (confirmed || !known) return { on: bed, note: null };
  return { on: known, note: `Centred on your machine's ${bedWords(known)}.` };
}

/** To a tenth, as the import windows show it. */
export const tenthMm = (value: number): number => Math.round(value * 10) / 10;

const PAST_WORDS = {
  shapes: ["These shapes reach", "Some shapes sit", "They come"],
  page: ["The page reaches", "The page sits", "It comes"],
  picture: ["The picture reaches", "The picture sits", "It comes"],
} as const;

/** What to say when something goes past the bed that counts, or null. `remembered`
 *  is true when that bed is the machine's last known one, not the one shown. */
export function pastBed(
  { minX, minY, maxX, maxY }: Box,
  bed: Size,
  remembered: boolean,
  what: keyof typeof PAST_WORDS
): string | null {
  const [reach, sit, come] = PAST_WORDS[what];
  const whose = remembered ? "your machine's" : "the";
  const past = [
    maxX > bed.width + 0.01
      ? `${reach} ${tenthMm(maxX)} mm across, past ${whose} ${bed.width} mm bed.`
      : null,
    maxY > bed.height + 0.01
      ? `${reach} ${tenthMm(maxY)} mm top to bottom, past ${whose} ${bed.height} mm bed.`
      : null,
    minX < -0.01 || minY < -0.01 ? `${sit} off the edge of the bed.` : null,
  ].filter(Boolean);
  return past.length > 0 ? `${past.join(" ")} ${come} in at full size.` : null;
}

/** The box around every box. Null when there are none. */
export function boxAround(boxes: readonly Box[]): Box | null {
  if (boxes.length === 0) return null;
  const all = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const box of boxes) {
    all.minX = Math.min(all.minX, box.minX);
    all.minY = Math.min(all.minY, box.minY);
    all.maxX = Math.max(all.maxX, box.maxX);
    all.maxY = Math.max(all.maxY, box.maxY);
  }
  return all;
}

const holds = (page: Box, box: Box): boolean =>
  box.minX >= page.minX - HOLDS_MM &&
  box.minY >= page.minY - HOLDS_MM &&
  box.maxX <= page.maxX + HOLDS_MM &&
  box.maxY <= page.maxY + HOLDS_MM;

/** To 0.01 mm. The inner step drops float noise, so that an SVG and a DXF of
 *  the same page cannot round to different sides of a half. */
const hundredths = (value: number): number => Math.round(Math.round(value * 1e6) / 1e4) / 100;

/**
 * The one move that centres a drawing: its page when that holds every shape, so
 * files drawn on one page still line up, else the shapes' own box.
 */
export function centreOffset(frame: Frame | null, shapes: Box, bed: Size) {
  const page = frame && {
    minX: frame.x,
    minY: frame.y,
    maxX: frame.x + frame.width,
    maxY: frame.y + frame.height,
  };
  const from = page && holds(page, shapes) ? page : shapes;
  return {
    dx: hundredths(bed.width / 2 - (from.minX + from.maxX) / 2),
    dy: hundredths(bed.height / 2 - (from.minY + from.maxY) / 2),
  };
}

/** The whole drawing moved to the middle of the bed. Children are local to
 *  their group, so only the top-level shapes move. */
export function centred(objects: DesignObject[], frame: Frame | null, bed: Size): DesignObject[] {
  const shapes = boxAround(
    objects.map(({ transform: t }) => ({
      minX: t.x,
      minY: t.y,
      maxX: t.x + t.width,
      maxY: t.y + t.height,
    }))
  );
  if (!shapes) return objects;
  const { dx, dy } = centreOffset(frame, shapes, bed);
  return objects.map((obj) => ({
    ...obj,
    ...movePartial(obj, obj.transform.x + dx, obj.transform.y + dy),
  }));
}
