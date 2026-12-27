/**
 * The picture in the import window. It sits on the paper-coloured well
 * (.claude/DECISIONS.md, 2026-10-02), and every line that will be imported has
 * to show on it, however thin or pale the file draws it.
 */

/** The value of `--bg-preview` in index.css. A picture cannot read the token. */
export const PREVIEW_PAPER = "#f4f1ea";

/** For lines with no colour of their own, and for lines too pale for the paper. */
export const PREVIEW_INK = "#1a1a1a";

/** Marks a shape that would not show on the paper in the file's own colours. */
export const FAINT_ATTR = "data-kerf-faint";

/**
 * Every line is one screen pixel wide whatever the file's width, because a
 * 0.1 mm line drawn to scale is a twentieth of a pixel. A faint shape gets an
 * ink line as well. The picture shows what comes in: Kerf ignores clips and
 * masks, so shapes under them are drawn whole, and what it leaves out is not
 * drawn.
 */
export const PREVIEW_STYLE =
  "*{vector-effect:non-scaling-stroke;stroke-width:1px!important}" +
  "*{clip-path:none!important;mask:none!important}" +
  "use,image,switch,foreignObject{display:none!important}" +
  `[${FAINT_ATTR}]{stroke:${PREVIEW_INK}!important;stroke-opacity:1!important}`;

const channel = (value: number): number => {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
}

/** WCAG contrast of a `#rrggbb` colour against the paper. */
export function contrastOnPaper(hex: string): number {
  const paper = luminance(PREVIEW_PAPER);
  const ink = luminance(hex);
  return (Math.max(paper, ink) + 0.05) / (Math.min(paper, ink) + 0.05);
}

/** 3:1 is the floor for a line. Red passes; white, yellow and orange do not. */
export const showsOnPaper = (hex: string): boolean => contrastOnPaper(hex) >= 3;
