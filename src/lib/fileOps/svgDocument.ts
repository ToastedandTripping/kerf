import { useStore, generateId } from "../../app/store";
import { parsePathD } from "./svgImport";
import {
  pointsBBox,
  buildGroupObject,
  applyMatrix2x3,
  multiplyMatrix2x3,
  matrixMaxStretch,
  CURVE_CHORD_TOLERANCE_MM,
  type Matrix2x3,
} from "../geometry";
import type { DesignObject, PathPoint } from "../../app/types";
import {
  countRow,
  importRead,
  type FillState,
  type ImportRead,
  type ImportRow,
  type LeftOutKind,
  type RowChoice,
} from "./importLayers";
import { FAINT_ATTR, PREVIEW_STYLE, showsOnPaper } from "./importPreview";

type Matrix = Matrix2x3;
const identityMatrix: Matrix = [1, 0, 0, 1, 0, 0];

function getMatrixScale(m: Matrix) {
  return { sx: Math.sqrt(m[0] * m[0] + m[1] * m[1]), sy: Math.sqrt(m[2] * m[2] + m[3] * m[3]) };
}

/**
 * The numbers in a list. Optimisers drop every separator the format lets them,
 * so `10-5` is 10 and -5, and `.5.5` is 0.5 twice. Text that is not a number
 * makes the whole list null, so that the shape is refused, not moved.
 */
function readNumbers(text: string): number[] | null {
  const number = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  if (/[^\s,]/.test(text.replace(number, " "))) return null;
  return (text.match(number) ?? []).map(Number);
}

/** A transform this cannot read. `hasUnreadableNumber` leaves its shapes out. */
const unreadableMatrix: Matrix = [NaN, NaN, NaN, NaN, NaN, NaN];

function parseTransformAttr(attr: string): Matrix {
  let result: Matrix = [...identityMatrix];
  const transforms = attr.match(/\w+\([^)]*\)/g);
  if (!transforms) return result;
  for (const t of transforms) {
    const name = t.match(/^(\w+)/)?.[1] || "";
    const nums = readNumbers(t.match(/\(([^)]+)\)/)?.[1] || "");
    if (!nums) return unreadableMatrix;
    let m: Matrix;
    switch (name) {
      case "translate":
        m = [1, 0, 0, 1, nums[0] || 0, nums[1] || 0];
        break;
      case "scale": {
        const sx = nums[0] || 1;
        m = [sx, 0, 0, nums.length > 1 ? nums[1] : sx, 0, 0];
        break;
      }
      case "rotate": {
        const a = ((nums[0] || 0) * Math.PI) / 180;
        const c = Math.cos(a),
          s = Math.sin(a);
        if (nums.length >= 3) {
          const cx = nums[1],
            cy = nums[2];
          m = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
        } else m = [c, s, -s, c, 0, 0];
        break;
      }
      case "matrix":
        m = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
        break;
      default:
        continue;
    }
    result = multiplyMatrix2x3(result, m);
  }
  return result;
}

// Basic CSS colour names. The first name listed for a value is the word a row uses.
const COLOUR_NAMES: ReadonlyArray<readonly [string, string]> = [
  ["black", "#000000"],
  ["silver", "#c0c0c0"],
  ["gray", "#808080"],
  ["grey", "#808080"],
  ["white", "#ffffff"],
  ["maroon", "#800000"],
  ["red", "#ff0000"],
  ["purple", "#800080"],
  ["fuchsia", "#ff00ff"],
  ["magenta", "#ff00ff"],
  ["green", "#008000"],
  ["lime", "#00ff00"],
  ["olive", "#808000"],
  ["yellow", "#ffff00"],
  ["navy", "#000080"],
  ["blue", "#0000ff"],
  ["teal", "#008080"],
  ["aqua", "#00ffff"],
  ["cyan", "#00ffff"],
  ["orange", "#ffa500"],
];
const HEX_BY_NAME = new Map(COLOUR_NAMES);

/** `#rrggbb`, or null for anything this cannot convert. Nothing else may reach
 *  the canvas, which parses object colours as hex. */
export function toHex(value: string | null | undefined): string | null {
  const v = (value ?? "").trim().toLowerCase();
  const byName = HEX_BY_NAME.get(v);
  if (byName) return byName;
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  const rgb = v.match(/^rgba?\(([^)]*)\)$/);
  if (!rgb) return null;
  const parts = rgb[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length !== 3 && parts.length !== 4) return null;
  const channels = parts
    .slice(0, 3)
    .map((p) =>
      /^-?(\d+\.?\d*|\.\d+)%?$/.test(p) ? parseFloat(p) * (p.endsWith("%") ? 2.55 : 1) : NaN
    );
  if (channels.some(Number.isNaN)) return null;
  return `#${channels
    .map((c) =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`;
}

// The inherited properties that decide what is painted and whether it is seen.
const PAINT_PROPS = [
  "stroke",
  "fill",
  "stroke-width",
  "stroke-opacity",
  "fill-opacity",
  "visibility",
] as const;
type Declarations = Record<string, string>;

function parseDeclarations(text: string): Declarations {
  const out: Declarations = {};
  for (const decl of text.split(";")) {
    const colon = decl.indexOf(":");
    if (colon < 0) continue;
    const value = decl
      .slice(colon + 1)
      .replace(/!\s*important/i, "")
      .trim();
    if (value) out[decl.slice(0, colon).trim().toLowerCase()] = value;
  }
  return out;
}

interface StyleRule {
  selector: string;
  weight: number;
  decls: Declarations;
}

/** CSS specificity folded into one number: ids, then classes, then elements. */
function specificity(selector: string): number {
  let ids = 0,
    classes = 0,
    types = 0;
  const rest = selector
    .replace(/\[[^\]]*\]/g, () => (classes++, " "))
    .replace(/::[\w-]+/g, () => (types++, " "))
    .replace(/#[\w-]+/g, () => (ids++, " "))
    .replace(/[.:][\w-]+/g, () => (classes++, " "));
  types += rest.match(/(^|[\s>+~(])[a-zA-Z][\w-]*/g)?.length ?? 0;
  return ids * 10000 + classes * 100 + types;
}

/** The stylesheet's rules, weakest first. `@` blocks and selectors the parser
 *  refuses are skipped. The document never enters the page. */
function parseStyleRules(svg: Element): StyleRule[] {
  const rules: StyleRule[] = [];
  const add = (prelude: string, body: string) => {
    if (prelude.startsWith("@")) return;
    const decls = parseDeclarations(body);
    for (const part of prelude.split(",")) {
      const selector = part.trim();
      try {
        svg.matches(selector);
      } catch {
        continue;
      }
      rules.push({ selector, weight: specificity(selector), decls });
    }
  };
  for (const styleEl of svg.querySelectorAll("style")) {
    const css = (styleEl.textContent || "").replace(/\/\*[\s\S]*?\*\//g, "");
    let depth = 0,
      start = 0,
      prelude = "";
    for (let i = 0; i < css.length; i++) {
      if (css[i] === "{") {
        if (depth === 0) {
          prelude = css.slice(start, i).trim();
          start = i + 1;
        }
        depth++;
      } else if (css[i] === "}") {
        if (depth === 1) add(prelude, css.slice(start, i));
        depth = Math.max(0, depth - 1);
        if (depth === 0) start = i + 1;
      } else if (css[i] === ";" && depth === 0) {
        start = i + 1;
      }
    }
  }
  // Array sort is stable, so among equals the later rule still comes last.
  return rules.sort((a, b) => a.weight - b.weight);
}

interface Styled {
  paint: Declarations;
  /** `display:none` or zero opacity: nothing inside this is drawn. */
  removed: boolean;
  /** Under a clip or a mask, which Kerf does not apply. */
  clipped: boolean;
}

/** Paint as CSS resolves it: inline style, stylesheet, attribute, then parent. */
function cascade(el: Element, rules: StyleRule[], parent: Declarations): Styled {
  const fromRules: Declarations = {};
  for (const rule of rules) if (el.matches(rule.selector)) Object.assign(fromRules, rule.decls);
  const inline = parseDeclarations(el.getAttribute("style") || "");
  const own = (prop: string): string | undefined =>
    inline[prop] ?? fromRules[prop] ?? el.getAttribute(prop)?.trim();
  const paint: Declarations = {};
  for (const prop of PAINT_PROPS) {
    const stated = own(prop);
    const value = stated && stated.toLowerCase() !== "inherit" ? stated : parent[prop];
    if (value) paint[prop] = value;
  }
  const opacity = own("opacity");
  return {
    paint,
    removed:
      own("display")?.toLowerCase() === "none" ||
      (opacity !== undefined && parseFloat(opacity) === 0),
    clipped: [own("clip-path"), own("mask")].some((v) => !!v && v.toLowerCase() !== "none"),
  };
}

interface Paint {
  state: "unstated" | "none" | "paint";
  /** Set only for a paint this can convert. */
  hex: string | null;
  raw: string;
}

function hasZeroAlpha(value: string): boolean {
  if (/^#([0-9a-f]{3}0|[0-9a-f]{6}00)$/.test(value)) return true;
  const fn = value.match(/^(?:rgb|hsl)a?\(([^)]*)\)$/);
  const parts = fn ? fn[1].split(/[\s,/]+/).filter(Boolean) : [];
  return parts.length === 4 && parseFloat(parts[3]) === 0;
}

function paintFrom(value: string | undefined, opacity: string | undefined): Paint {
  const none: Paint = { state: "none", hex: null, raw: "" };
  if (opacity !== undefined && parseFloat(opacity) === 0) return none;
  if (value === undefined) return { state: "unstated", hex: null, raw: "" };
  const v = value.toLowerCase();
  if (v === "none" || v === "transparent" || hasZeroAlpha(v)) return none;
  return { state: "paint", hex: toHex(v), raw: v };
}

interface ShapePaint {
  stroke: Paint;
  fill: Paint;
  strokeWidth: string | undefined;
}

const shapePaint = (stated: Declarations): ShapePaint => {
  const width = stated["stroke-width"];
  // A stroke with no width draws nothing.
  const thin = width !== undefined && parseFloat(width) === 0;
  return {
    stroke: paintFrom(thin ? "none" : stated["stroke"], stated["stroke-opacity"]),
    fill: paintFrom(stated["fill"], stated["fill-opacity"]),
    strokeWidth: width,
  };
};

const SVG_NS = "http://www.w3.org/2000/svg";
const INKSCAPE_NS = "http://www.inkscape.org/namespaces/inkscape";
const CONTAINER_TAGS = new Set(["svg", "g", "a"]);
const SHAPE_TAGS = new Set([
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "path",
  "text",
]);
// These would have drawn something, so the window names them.
const LEFT_OUT_TAGS = new Map<string, LeftOutKind>([
  ["use", "clone"],
  ["image", "picture"],
  ["switch", "switch"],
  ["foreignobject", "embedded"],
  ["flowroot", "flowed"],
]);

// Names a drawing program makes up. They say nothing about what a group is for.
// One character class after the word: a long id from a file cannot make it backtrack.
const GENERATED_NAME = /^(layer|g|group|vector|path|rect|frame|artboard)[ _\d-]*$/i;

function groupName(el: Element): string | null {
  const label = el.getAttributeNS(INKSCAPE_NS, "label");
  for (const candidate of [label, el.getAttribute("id")]) {
    const name = candidate?.trim();
    if (name && !GENERATED_NAME.test(name)) return name;
  }
  return null;
}

interface Shape {
  el: Element;
  tag: string;
  matrix: Matrix;
  paint: ShapePaint;
  name: string | null;
  clipped: boolean;
}

interface Walked {
  shapes: Shape[];
  leftOut: Map<LeftOutKind, number>;
}

const countLeftOut = (walked: Walked, kind: LeftOutKind) =>
  walked.leftOut.set(kind, (walked.leftOut.get(kind) ?? 0) + 1);

/** What an element takes from the elements around it. */
interface Above {
  paint: Declarations;
  name: string | null;
  removed: boolean;
  clipped: boolean;
}

const NOTHING_ABOVE: Above = { paint: {}, name: null, removed: false, clipped: false };

function walk(el: Element, parentMatrix: Matrix, above: Above, rules: StyleRule[], walked: Walked) {
  // Editor data lives in its own namespaces and draws nothing.
  if (el.namespaceURI && el.namespaceURI !== SVG_NS) return;
  const tag = el.localName.toLowerCase();
  const leftOut = LEFT_OUT_TAGS.get(tag);
  // Definitions, styles, titles, gradients and symbols draw nothing themselves.
  if (!leftOut && !CONTAINER_TAGS.has(tag) && !SHAPE_TAGS.has(tag)) return;

  const styled = cascade(el, rules, above.paint);
  const removed = above.removed || styled.removed;
  const clipped = above.clipped || styled.clipped;
  // Unlike the other two, a child can turn visibility back on.
  const visibility = styled.paint["visibility"]?.toLowerCase();
  const hidden = removed || visibility === "hidden" || visibility === "collapse";
  if (leftOut) {
    countLeftOut(walked, hidden ? "hidden" : leftOut);
    return;
  }

  const transformAttr = el.getAttribute("transform");
  let matrix = parentMatrix;
  if (transformAttr) matrix = multiplyMatrix2x3(parentMatrix, parseTransformAttr(transformAttr));

  if (SHAPE_TAGS.has(tag)) {
    if (tag === "text" && !el.textContent?.trim()) return;
    if (hidden) countLeftOut(walked, "hidden");
    else {
      const paint = shapePaint(styled.paint);
      walked.shapes.push({ el, tag, matrix, paint, name: above.name, clipped });
    }
    return;
  }
  const name = (tag === "g" ? groupName(el) : null) ?? above.name;
  const inside = { paint: styled.paint, name, removed, clipped };
  for (const child of el.children) walk(child, matrix, inside, rules, walked);
}

const NUMBER_ATTRS: Record<string, readonly string[]> = {
  rect: ["x", "y", "width", "height"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  text: ["x", "y"],
};

// A plain number, or px, which is the same thing. The geometry reads `50%` or
// `10mm` as 50 or 10 units, which is the wrong size.
const PLAIN_SIZE = /^\s*[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?(px)?\s*$/i;

// Read only where `mmInUnits` knows how many units a millimetre is.
const MM_SIZE = /^\s*[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?mm\s*$/i;

/** How many units one millimetre is, or null where `10mm` would be read wrongly. */
function mmInUnits(svg: SVGSVGElement, scale: number): number | null {
  if (!svg.getAttribute("viewBox")) return 1 / scale;
  return scale === 1 ? 1 : null;
}

/** A length in the units shapes are drawn in, or NaN. Of a list, the first. */
function lengthInUnits(value: string, unitsPerMm: number | null): number {
  const length = parseFloat(value);
  const first = value.trim().split(/[\s,]+/)[0];
  return unitsPerMm !== null && MM_SIZE.test(first) ? length * unitsPerMm : length;
}

const hasUnreadableNumber = ({ el, tag, matrix }: Shape, unitsPerMm: number | null): boolean =>
  !matrix.every(Number.isFinite) ||
  (NUMBER_ATTRS[tag] ?? []).some((attr) => {
    const value = el.getAttribute(attr);
    if (value === null) return false;
    // Text takes a list of positions, and only the first is used.
    if (tag === "text") return Number.isNaN(parseFloat(value));
    return !(PLAIN_SIZE.test(value) || (unitsPerMm !== null && MM_SIZE.test(value)));
  });

function isFiniteObject(obj: DesignObject): boolean {
  const { x, y, width, height } = obj.transform;
  return (
    [x, y, width, height].every(Number.isFinite) &&
    (obj.points ?? []).every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) &&
    (obj.children ?? []).every(isFiniteObject)
  );
}

function isClosedObject(obj: DesignObject): boolean {
  if (obj.type === "group") return (obj.children ?? []).every(isClosedObject);
  if (obj.type === "line") return false;
  if (obj.type === "path") return !!obj.closed;
  return true;
}

const PAGE_TOLERANCE_MM = 0.05;

/** A rectangle, or a path with no curves whose points are its own four corners. */
function isRectangle(obj: DesignObject): boolean {
  if (obj.type === "rectangle") return true;
  if (obj.type !== "path" || !obj.points) return false;
  const { x, y, width, height } = obj.transform;
  const side = (v: number, low: number, size: number) =>
    Math.abs(v - low) <= PAGE_TOLERANCE_MM
      ? 0
      : Math.abs(v - low - size) <= PAGE_TOLERANCE_MM
        ? 1
        : null;
  const corners = new Set<string>();
  for (const p of obj.points) {
    const sx = side(p.x, x, width);
    const sy = side(p.y, y, height);
    if (p.handleIn || p.handleOut || sx === null || sy === null) return false;
    corners.add(`${sx}${sy}`);
  }
  return corners.size === 4;
}

interface Size {
  width: number;
  height: number;
}

const coversPage = (obj: DesignObject, page: Size): boolean => {
  const { x, y, width, height } = obj.transform;
  return (
    x <= PAGE_TOLERANCE_MM &&
    y <= PAGE_TOLERANCE_MM &&
    x + width >= page.width - PAGE_TOLERANCE_MM &&
    y + height >= page.height - PAGE_TOLERANCE_MM
  );
};

/** The stated page: `shown` in mm, `covered` in the units shapes arrive in. */
function readPage(svg: SVGSVGElement, scale: number): { shown: Size; covered: Size } | null {
  const vb = (svg.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  if (vb.length >= 4 && vb[2] > 0 && vb[3] > 0) {
    const size = { width: vb[2] * scale, height: vb[3] * scale };
    return { shown: size, covered: size };
  }
  const length = (attr: string): number => {
    const value = (svg.getAttribute(attr) ?? "").trim();
    return value.endsWith("%") ? 0 : parseSvgLengthToMm(value);
  };
  const shown = { width: length("width"), height: length("height") };
  if (shown.width <= 0 || shown.height <= 0) return null;
  // Without a viewBox one user unit is one CSS pixel.
  const covered = {
    width: (shown.width / 0.2646) * scale,
    height: (shown.height / 0.2646) * scale,
  };
  return { shown, covered };
}

/** The same shape with sharp corners. How a rectangle's corners are rounded never
 *  decides whether it is the background. */
function withSharpCorners(shape: Shape): Shape {
  if (shape.tag !== "rect") return shape;
  const el = shape.el.cloneNode(false) as Element;
  el.removeAttribute("rx");
  el.removeAttribute("ry");
  return { ...shape, el };
}

/** `width="100%" height="100%"` is the whole page, whatever the numbers import as. */
const isFullPageRect = ({ el, tag }: Shape): boolean =>
  tag === "rect" &&
  el.getAttribute("width")?.trim() === "100%" &&
  el.getAttribute("height")?.trim() === "100%";

const colourWord = (paint: Paint): string =>
  paint.hex
    ? (COLOUR_NAMES.find(([, hex]) => hex === paint.hex)?.[0] ?? paint.hex)
    : "unknown colour";

function rowLabel({ stroke, fill }: ShapePaint, closed: boolean, background: boolean): string {
  const noun = closed ? "outline" : "open line";
  const stroked = stroke.state === "paint";
  if (background) {
    if (fill.state === "paint") return `${colourWord(fill)} background`;
    return `${fill.state === "none" ? "invisible" : "unpainted"} background`;
  }
  if (stroked) {
    const line = colourWord(stroke);
    if (fill.state !== "paint") return `${line} ${noun}`;
    const inside = colourWord(fill);
    return inside === line ? `${line} filled ${noun}` : `${line} ${noun}, ${inside} fill`;
  }
  if (fill.state === "paint") return `${colourWord(fill)} ${closed ? "fill" : "open fill"}`;
  return `${fill.state === "none" ? "invisible" : "unpainted"} ${noun}`;
}

function extractTextFonts(doc: Document): string[] {
  const fonts = new Set<string>();
  for (const el of doc.querySelectorAll("text, tspan")) {
    const style = el.getAttribute("style") || "";
    const fontFamilyMatch = style.match(/font-family\s*:\s*([^;]+)/);
    const fontFamily = fontFamilyMatch ? fontFamilyMatch[1].trim() : el.getAttribute("font-family");
    if (fontFamily) {
      // Remove quotes and split comma-separated fallbacks, take the first one
      const primary = fontFamily.replace(/['"]/g, "").split(",")[0].trim();
      if (primary) fonts.add(primary);
    }
    // Also check if there's no font-family but there is text — record as "unknown"
    if (!fontFamily && el.tagName.toLowerCase() === "text") {
      fonts.add("(unknown)");
    }
  }
  return Array.from(fonts);
}

// SVG import with a layer chosen for each row
function getViewBoxOffset(svg: SVGSVGElement): { x: number; y: number } {
  const vb = svg.getAttribute("viewBox");
  if (!vb) return { x: 0, y: 0 };
  const parts = vb.split(/[\s,]+/).map(Number);
  if (parts.length < 4) return { x: 0, y: 0 };
  return { x: parts[0] || 0, y: parts[1] || 0 };
}

/** A paint Kerf cannot convert is left as the file draws it. */
const showsInPreview = (paint: Paint): boolean =>
  paint.state === "paint" && (paint.hex === null || showsOnPaper(paint.hex));

/**
 * The file as a picture for the window: hairlines one pixel wide, and an ink
 * line on any shape whose own stroke and fill would both vanish on the paper.
 * One pass over the shapes and one serialisation, once per file. The marks are
 * taken off again, so the document `build` reads is as the file wrote it.
 */
function previewOf(svg: SVGSVGElement, shapes: readonly Shape[]): string {
  const faint = shapes
    .filter(({ paint }) => !showsInPreview(paint.stroke) && !showsInPreview(paint.fill))
    .map((shape) => shape.el);
  const style = svg.ownerDocument.createElementNS(SVG_NS, "style");
  style.textContent = PREVIEW_STYLE;
  for (const el of faint) el.setAttribute(FAINT_ATTR, "");
  svg.appendChild(style);
  try {
    return new XMLSerializer().serializeToString(svg);
  } finally {
    svg.removeChild(style);
    for (const el of faint) el.removeAttribute(FAINT_ATTR);
  }
}

const damagedSvg = (): ImportRead => ({
  format: "SVG",
  damaged: true,
  rows: [],
  leftOut: new Map(),
  clipped: 0,
  page: null,
  frame: null,
  fonts: [],
  preview: null,
  build: () => [],
});

/** Parses once. The rows count exactly what `build` will make. */
export function readSvg(svgText: string): ImportRead {
  try {
    return readSvgDocument(svgText);
  } catch (error) {
    // A file this cannot walk must not take the window down with it.
    console.error(error);
    return damagedSvg();
  }
}

function readSvgDocument(svgText: string): ImportRead {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, "image/svg+xml");
  const svg = doc.querySelector("svg");
  // Some engines keep the part before an error, which looks like a whole drawing.
  if (!svg || doc.getElementsByTagName("parsererror").length > 0) return damagedSvg();

  const globalScale = computeGlobalScale(svg);
  const unitsPerMm = mmInUnits(svg, globalScale);
  const styleMap = parseEmbeddedStyles(svg);

  const vbOffset = getViewBoxOffset(svg);
  const initialMatrix: Matrix =
    vbOffset.x !== 0 || vbOffset.y !== 0 ? [1, 0, 0, 1, -vbOffset.x, -vbOffset.y] : identityMatrix;

  const walked: Walked = { shapes: [], leftOut: new Map() };
  walk(svg, initialMatrix, NOTHING_ABOVE, parseStyleRules(svg), walked);
  const page = readPage(svg, globalScale);

  const make = (shape: Shape, layerIndex: number) =>
    parseSvgElementForImport(
      shape.el,
      shape.matrix,
      globalScale,
      unitsPerMm,
      styleMap,
      layerIndex,
      shape.paint
    );

  const rows = new Map<string, ImportRow>();
  const kept: Array<{ shape: Shape; key: string }> = [];
  let clipped = 0;
  for (const shape of walked.shapes) {
    // An unstroked 100% by 100% rectangle is a background, and is set aside as
    // one. A stroked one would be cut at the wrong size.
    const background100 = isFullPageRect(shape) && shape.paint.stroke.state !== "paint";
    const obj = hasUnreadableNumber(shape, unitsPerMm) && !background100 ? null : make(shape, 0);
    if (!obj || !isFiniteObject(obj)) {
      countLeftOut(walked, "unreadable");
      continue;
    }
    if (shape.clipped) clipped++;
    const { stroke, fill } = shape.paint;
    const stroked = stroke.state === "paint";
    const closed = isClosedObject(obj);
    const coversAsRectangle = (): boolean => {
      if (!page) return false;
      const sharp = make(withSharpCorners(shape), 0);
      return !!sharp && isRectangle(sharp) && coversPage(sharp, page.covered);
    };
    const background = !stroked && (isFullPageRect(shape) || coversAsRectangle());
    const rowFill: FillState =
      fill.state !== "paint" ? fill.state : fill.hex === "#ffffff" ? "white" : "paint";
    // For an outline, an absent fill and `fill="none"` are the same row.
    const fillKey =
      fill.state === "paint" ? (fill.hex ?? fill.raw) : stroked ? "" : (fill.state as string);
    const key = JSON.stringify([
      shape.name,
      stroked ? (stroke.hex ?? stroke.raw) : "",
      fillKey,
      closed,
      background,
    ]);
    countRow(
      rows,
      {
        key,
        name: shape.name,
        stroked,
        fill: rowFill,
        closed,
        background,
        label: rowLabel(shape.paint, closed, background),
        swatch: stroked ? stroke.hex : fill.hex,
      },
      obj
    );
    kept.push({ shape, key });
  }

  // A picture that cannot be made must not cost the import.
  let preview = svgText;
  try {
    preview = previewOf(
      svg,
      kept.map((k) => k.shape)
    );
  } catch (error) {
    console.error(error);
  }

  return {
    format: "SVG",
    damaged: false,
    rows: Array.from(rows.values()),
    leftOut: walked.leftOut,
    clipped,
    page: page?.shown ?? null,
    // The walk takes the viewBox corner off, so the page starts at 0, 0.
    frame: page && { x: 0, y: 0, ...page.covered },
    fonts: extractTextFonts(doc),
    preview,
    build(choices) {
      const active = useStore.getState().activeLayerIndex;
      // A row still waiting for a layer never falls back to the active one.
      if (choices && Array.from(rows.keys()).some((key) => (choices.get(key) ?? null) === null)) {
        return [];
      }
      const objects: DesignObject[] = [];
      for (const { shape, key } of kept) {
        const choice = choices ? choices.get(key) : active;
        if (typeof choice !== "number") continue;
        const obj = make(shape, choice);
        if (obj) objects.push(obj);
      }
      return objects;
    },
  };
}

export function importSvgWithLayers(
  svgText: string,
  choices: ReadonlyMap<string, RowChoice> | null
) {
  importRead(readSvg(svgText), choices);
}

function computeGlobalScale(svg: SVGSVGElement): number {
  const vb = svg.getAttribute("viewBox");
  const wAttr = svg.getAttribute("width");
  // Without a viewBox one user unit is one CSS pixel, whatever the width says.
  if (!vb) return 0.2646;
  const parts = vb.split(/[\s,]+/).map(Number);
  if (parts.length < 4 || parts[2] === 0) return 1;
  const vbWidth = parts[2];
  if (wAttr) {
    const widthMm = parseSvgLengthToMm(wAttr);
    if (widthMm > 0) return widthMm / vbWidth;
    const widthPx = parseFloat(wAttr);
    if (!isNaN(widthPx) && widthPx > 0) return (widthPx * 0.2646) / vbWidth;
  }
  return 0.2646;
}

function parseSvgLengthToMm(val: string): number {
  const num = parseFloat(val);
  if (isNaN(num)) return 0;
  if (val.endsWith("mm")) return num;
  if (val.endsWith("cm")) return num * 10;
  if (val.endsWith("in")) return num * 25.4;
  if (val.endsWith("pt")) return num * 0.3528;
  if (val.endsWith("pc")) return num * 4.2333;
  return num * 0.2646;
}

function parseEmbeddedStyles(svg: SVGSVGElement): Map<string, Record<string, string>> {
  const map = new Map<string, Record<string, string>>();
  for (const styleEl of svg.querySelectorAll("style")) {
    const css = styleEl.textContent || "";
    const ruleRegex = /([^{]+)\{([^}]+)\}/g;
    let match;
    while ((match = ruleRegex.exec(css)) !== null) {
      const selector = match[1].trim();
      const props: Record<string, string> = {};
      for (const decl of match[2].split(";")) {
        const [key, ...valParts] = decl.split(":");
        if (key && valParts.length) props[key.trim()] = valParts.join(":").trim();
      }
      map.set(selector, props);
    }
  }
  return map;
}

function getResolvedStyle(
  el: Element,
  prop: string,
  styleMap: Map<string, Record<string, string>>
): string | null {
  const inlineStyle = el.getAttribute("style") || "";
  const inlineMatch = inlineStyle.match(new RegExp(`${prop}\\s*:\\s*([^;]+)`));
  if (inlineMatch) return inlineMatch[1].trim();
  const attr = el.getAttribute(prop);
  if (attr) return attr;
  const classes = el.getAttribute("class");
  if (classes) {
    for (const cls of classes.split(/\s+/)) {
      const classProps = styleMap.get(`.${cls}`);
      if (classProps && classProps[prop]) return classProps[prop];
    }
  }
  return null;
}

/** A rounded rectangle's outline, its corners as curves, in the units it is drawn in. */
function roundedRectPoints(
  x: number,
  y: number,
  w: number,
  h: number,
  rx: number,
  ry: number
): PathPoint[] {
  // How far a handle falls short of the sharp corner, for a quarter of an ellipse.
  const hx = rx * (1 - 0.5522847498),
    hy = ry * (1 - 0.5522847498);
  const right = x + w,
    bottom = y + h;
  return [
    { x, y: y + ry, handleOut: { x, y: y + hy } },
    { x: x + rx, y, handleIn: { x: x + hx, y } },
    { x: right - rx, y, handleOut: { x: right - hx, y } },
    { x: right, y: y + ry, handleIn: { x: right, y: y + hy } },
    { x: right, y: bottom - ry, handleOut: { x: right, y: bottom - hy } },
    { x: right - rx, y: bottom, handleIn: { x: right - hx, y: bottom } },
    { x: x + rx, y: bottom, handleOut: { x: x + hx, y: bottom } },
    { x, y: bottom - ry, handleIn: { x, y: bottom - hy } },
  ];
}

function boundingBox(points: { x: number; y: number }[]) {
  const bb = pointsBBox(points);
  return {
    x: bb.x,
    y: bb.y,
    w: bb.width,
    h: bb.height,
  };
}

function parseSvgElementForImport(
  el: Element,
  matrix: Matrix,
  scale: number,
  unitsPerMm: number | null,
  styleMap: Map<string, Record<string, string>>,
  layerIndex: number,
  paint: ShapePaint
): DesignObject | null {
  const n = (from: Element, attr: string): number =>
    lengthInUnits(from.getAttribute(attr) ?? "", unitsPerMm) || 0;
  const tag = el.tagName.toLowerCase();
  const opacity = parseFloat(getResolvedStyle(el, "opacity", styleMap) || "1");

  const store = useStore.getState();
  const layerColor = toHex(store.layers[layerIndex]?.color) ?? "#4a90e2";
  // A colour that cannot be converted becomes the layer's; no fill stays none.
  const resolvedStroke = paint.stroke.hex ?? layerColor;
  const resolvedFill = paint.fill.state === "paint" ? (paint.fill.hex ?? layerColor) : null;
  const statedWidth = lengthInUnits(paint.strokeWidth ?? "1", unitsPerMm);
  const widthUnits = Number.isFinite(statedWidth) ? statedWidth : 1;

  const base: Omit<DesignObject, "type" | "transform"> = {
    id: generateId(),
    name: `Imported ${tag}`,
    layerIndex,
    visible: true,
    locked: false,
    fill: resolvedFill,
    stroke: resolvedStroke,
    strokeWidth: Math.max(0.5, widthUnits * scale),
    opacity,
  };

  // Detect rotation in matrix: angle = atan2(b, a) where matrix = [a, b, c, d, e, f]
  const matrixRotation = Math.atan2(matrix[1], matrix[0]);
  const isRotated = Math.abs(matrixRotation) > 0.001;

  switch (tag) {
    case "rect": {
      const x = n(el, "x"),
        y = n(el, "y"),
        w = n(el, "width"),
        h = n(el, "height");
      if (w === 0 && h === 0) return null;
      // A radius the file leaves out, or writes as "auto", is the other one.
      const stated = (attr: string) => {
        const value = lengthInUnits(el.getAttribute(attr) ?? "", unitsPerMm);
        return value >= 0 ? value : null;
      };
      const statedX = stated("rx"),
        statedY = stated("ry");
      const rx = Math.min(statedX ?? statedY ?? 0, w / 2),
        ry = Math.min(statedY ?? statedX ?? 0, h / 2);
      const ms = getMatrixScale(matrix);
      const cornerX = rx * ms.sx * scale,
        cornerY = ry * ms.sy * scale;
      // A rectangle here holds one radius and no turn. Any other rounded one is a path.
      const oval = Math.abs(cornerX - cornerY) > CURVE_CHORD_TOLERANCE_MM;
      const corners = [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ].map(([px, py]) => applyMatrix2x3(matrix, px, py));
      if (rx > 0 && ry > 0 && (isRotated || oval)) {
        const toMm = (p: { x: number; y: number }) => {
          const q = applyMatrix2x3(matrix, p.x, p.y);
          return { x: q.x * scale, y: q.y * scale };
        };
        const pts: PathPoint[] = roundedRectPoints(x, y, w, h, rx, ry).map((p) => ({
          ...toMm(p),
          ...(p.handleIn && { handleIn: toMm(p.handleIn) }),
          ...(p.handleOut && { handleOut: toMm(p.handleOut) }),
        }));
        const bb = boundingBox(pts);
        return {
          ...base,
          type: "path",
          transform: {
            x: bb.x,
            y: bb.y,
            width: bb.w,
            height: bb.h,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
          },
          points: pts,
          closed: true,
        };
      }
      if (isRotated) {
        // Rotated rect → path preserving geometry in world space.
        const pts = corners.map((c) => ({ x: c.x * scale, y: c.y * scale }));
        const bb = boundingBox(pts);
        return {
          ...base,
          type: "path",
          transform: {
            x: bb.x,
            y: bb.y,
            width: bb.w,
            height: bb.h,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
          },
          points: pts,
          closed: true,
        };
      }
      const bb = boundingBox(corners);
      return {
        ...base,
        type: "rectangle",
        transform: {
          x: bb.x * scale,
          y: bb.y * scale,
          width: bb.w * scale,
          height: bb.h * scale,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
        },
        cornerRadius: rx > 0 && ry > 0 ? cornerX : 0,
      };
    }
    case "circle": {
      const cx = n(el, "cx"),
        cy = n(el, "cy"),
        r = n(el, "r");
      if (r === 0) return null;
      const center = applyMatrix2x3(matrix, cx, cy);
      const ms = getMatrixScale(matrix);
      const rrx = r * ms.sx * scale,
        rry = r * ms.sy * scale;
      return {
        ...base,
        type: "ellipse",
        transform: {
          x: center.x * scale - rrx,
          y: center.y * scale - rry,
          width: rrx * 2,
          height: rry * 2,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
        },
      };
    }
    case "ellipse": {
      const cx = n(el, "cx"),
        cy = n(el, "cy"),
        erx = n(el, "rx"),
        ery = n(el, "ry");
      if (erx === 0 && ery === 0) return null;
      const center = applyMatrix2x3(matrix, cx, cy);
      const ms = getMatrixScale(matrix);
      const rrx = erx * ms.sx * scale,
        rry = ery * ms.sy * scale;
      if (isRotated) {
        // Rotated ellipse → 4-anchor bezier circle approximation in world space.
        // kappa ≈ 0.5522847498 for a unit circle bezier approximation.
        const K = 0.5522847498;
        // Compute semi-axis vectors in world space (rotated by matrix)
        const cosR = Math.cos(matrixRotation),
          sinR = Math.sin(matrixRotation);
        const ax = erx * ms.sx * scale * cosR,
          ay = erx * ms.sx * scale * sinR;
        const bx = -ery * ms.sy * scale * sinR,
          by = ery * ms.sy * scale * cosR;
        const c = { x: center.x * scale, y: center.y * scale };
        // 4 anchor points on ellipse at 0°, 90°, 180°, 270°
        const p0 = { x: c.x + ax, y: c.y + ay };
        const p1 = { x: c.x + bx, y: c.y + by };
        const p2 = { x: c.x - ax, y: c.y - ay };
        const p3 = { x: c.x - bx, y: c.y - by };
        const pts = [
          {
            x: p0.x,
            y: p0.y,
            handleIn: { x: p0.x - K * bx, y: p0.y - K * by },
            handleOut: { x: p0.x + K * bx, y: p0.y + K * by },
          },
          {
            x: p1.x,
            y: p1.y,
            handleIn: { x: p1.x + K * ax, y: p1.y + K * ay },
            handleOut: { x: p1.x - K * ax, y: p1.y - K * ay },
          },
          {
            x: p2.x,
            y: p2.y,
            handleIn: { x: p2.x + K * bx, y: p2.y + K * by },
            handleOut: { x: p2.x - K * bx, y: p2.y - K * by },
          },
          {
            x: p3.x,
            y: p3.y,
            handleIn: { x: p3.x - K * ax, y: p3.y - K * ay },
            handleOut: { x: p3.x + K * ax, y: p3.y + K * ay },
          },
        ];
        const bb = boundingBox(pts);
        return {
          ...base,
          type: "path",
          transform: {
            x: bb.x,
            y: bb.y,
            width: bb.w,
            height: bb.h,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
          },
          points: pts,
          closed: true,
        };
      }
      return {
        ...base,
        type: "ellipse",
        transform: {
          x: center.x * scale - rrx,
          y: center.y * scale - rry,
          width: rrx * 2,
          height: rry * 2,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
        },
      };
    }
    case "line": {
      const p1 = applyMatrix2x3(matrix, n(el, "x1"), n(el, "y1"));
      const p2 = applyMatrix2x3(matrix, n(el, "x2"), n(el, "y2"));
      const sp1 = { x: p1.x * scale, y: p1.y * scale },
        sp2 = { x: p2.x * scale, y: p2.y * scale };
      return {
        ...base,
        type: "line",
        transform: {
          x: Math.min(sp1.x, sp2.x),
          y: Math.min(sp1.y, sp2.y),
          width: Math.abs(sp2.x - sp1.x),
          height: Math.abs(sp2.y - sp1.y),
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
        },
        points: [sp1, sp2],
      };
    }
    case "polyline":
    case "polygon": {
      const raw = el.getAttribute("points") || "";
      const nums = readNumbers(raw);
      if (!nums || nums.length < 4) return null;
      const points: { x: number; y: number }[] = [];
      for (let i = 0; i < nums.length - 1; i += 2) {
        const p = applyMatrix2x3(matrix, nums[i], nums[i + 1]);
        points.push({ x: p.x * scale, y: p.y * scale });
      }
      const bb = boundingBox(points);
      return {
        ...base,
        type: "path",
        transform: {
          x: bb.x,
          y: bb.y,
          width: bb.w,
          height: bb.h,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
        },
        points,
        closed: tag === "polygon",
      };
    }
    case "path": {
      const d = el.getAttribute("d") || "";
      // W1c (F20): parsePathD returns SUBPATHS — a compound path (donut,
      // glyph, stroke-to-path output) becomes one path object per surviving
      // (≥2-point) contour, GROUPED when there is more than one, so the cut
      // contains no bridge segment through the workpiece. Per-subpath closed
      // flags replace the old whole-string trailing-Z regex.
      // lib-1: arc tolerance in the d string's own units — divide the mm
      // tolerance by the element matrix's largest stretch times the global scale.
      const stretch = matrixMaxStretch(matrix) * scale;
      const tol =
        stretch > 0 && Number.isFinite(stretch)
          ? CURVE_CHORD_TOLERANCE_MM / stretch
          : CURVE_CHORD_TOLERANCE_MM;
      const pathObjects: DesignObject[] = [];
      for (const sub of parsePathD(d, tol)) {
        if (sub.points.length < 2) continue;
        const points: PathPoint[] = sub.points.map((p) => {
          const tp = applyMatrix2x3(matrix, p.x, p.y);
          const result: PathPoint = { x: tp.x * scale, y: tp.y * scale };
          if (p.handleIn) {
            const hi = applyMatrix2x3(matrix, p.handleIn.x, p.handleIn.y);
            result.handleIn = { x: hi.x * scale, y: hi.y * scale };
          }
          if (p.handleOut) {
            const ho = applyMatrix2x3(matrix, p.handleOut.x, p.handleOut.y);
            result.handleOut = { x: ho.x * scale, y: ho.y * scale };
          }
          return result;
        });
        // W1b: anchors-only loop bbox; no ||1 clamp (true bbox at birth — the
        // hitTest ε band keeps collinear imports clickable)
        const bb = pointsBBox(points);
        pathObjects.push({
          ...base,
          id: generateId(),
          type: "path",
          transform: {
            x: bb.x,
            y: bb.y,
            width: bb.width,
            height: bb.height,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
          },
          points,
          closed: sub.closed,
        });
      }
      if (pathObjects.length === 0) return null;
      if (pathObjects.length === 1) return pathObjects[0];
      // Group via the ONE shared builder (group-local child re-base) — never
      // hand-rolled world-frame children, never groupSelected (undo/selection
      // coupled).
      return buildGroupObject(pathObjects, generateId(), base.name, layerIndex);
    }
    case "text": {
      const x = n(el, "x"),
        y = n(el, "y");
      const textContent = el.textContent || "";
      if (!textContent.trim()) return null;
      let fontSize = lengthInUnits(getResolvedStyle(el, "font-size", styleMap) || "16", unitsPerMm);
      const fontFamily = (getResolvedStyle(el, "font-family", styleMap) || "sans-serif").replace(
        /['"]/g,
        ""
      );
      const pos = applyMatrix2x3(matrix, x, y);
      const ms = getMatrixScale(matrix);
      fontSize = fontSize * ms.sy * scale;
      const estWidth = textContent.length * fontSize * 0.55,
        estHeight = fontSize * 1.3;
      return {
        ...base,
        type: "text",
        name: `Text: "${textContent.slice(0, 20)}"`,
        transform: {
          x: pos.x * scale,
          y: pos.y * scale - fontSize,
          width: estWidth,
          height: estHeight,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
        },
        text: textContent,
        fontSize,
        fontFamily,
        fill: resolvedFill || resolvedStroke,
      };
    }
    default:
      return null;
  }
}
