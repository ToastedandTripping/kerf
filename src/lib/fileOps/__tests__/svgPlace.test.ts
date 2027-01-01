/**
 * An SVG shape arrives where the file draws it, at the size the file gives it.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject } from "../../../app/types";
import { readSvg } from "../svgDocument";
import { leftOutText, startRow } from "../importLayers";
import { svgPage } from "./importFixtures";

beforeEach(() => {
  useStore.setState({
    objects: [],
    selectedIds: [],
    layers: DEFAULT_LAYERS.map((l) => ({ ...l })),
    activeLayerIndex: 0,
  });
});

/** The one shape in a drawing. */
function only(svg: string): DesignObject {
  const built = readSvg(svg).build(null);
  expect(built).toHaveLength(1);
  return built[0];
}

/** The one shape on a page where one unit is one millimetre. */
const onPage = (body: string): DesignObject => only(svgPage(100, 100, body));

const place = ({ transform, points }: DesignObject) => ({ transform, points });

describe("numbers packed without separators", () => {
  const line = (transform: string) =>
    `<path d="M10 10H30V20" fill="none" stroke="#f00" transform="${transform}"/>`;

  it.each([
    ["translate(10-5)", "translate(10,-5)"],
    ["translate(.5.5)", "translate(0.5,0.5)"],
    ["rotate(45-10 20)", "rotate(45,-10,20)"],
    ["matrix(1 0 0-1 5 50)", "matrix(1,0,0,-1,5,50)"],
    ["translate(1e1-5)scale(2-1)", "translate(10,-5) scale(2,-1)"],
  ])("reads %s as %s", (packed, spaced) => {
    expect(place(onPage(line(packed)))).toEqual(place(onPage(line(spaced))));
  });

  it("puts a shape moved by translate(10-5) at the right spot", () => {
    expect(onPage(line("translate(10-5)")).transform).toMatchObject({ x: 20, y: 5 });
  });

  it("reads packed polygon points", () => {
    const shape = onPage('<polygon points="10-5 20-5 20 5.5.5.5" stroke="#f00"/>');
    expect(shape.points).toEqual([
      { x: 10, y: -5 },
      { x: 20, y: -5 },
      { x: 20, y: 5.5 },
      { x: 0.5, y: 0.5 },
    ]);
  });

  it.each([
    ["a move", '<path d="M0 0H9V9" stroke="#f00" transform="translate(10,oops)"/>'],
    ["a move of its group", '<g transform="translate(oops)"><rect width="9" height="9"/></g>'],
    ["a short matrix", '<rect width="9" height="9" transform="matrix(1 0 0 1 5)"/>'],
    ["a list of points", '<polygon points="1 2 x 4 5 6 7" stroke="#f00"/>'],
  ])("leaves out a shape with %s it cannot read, and says so", (_what, body) => {
    const read = readSvg(svgPage(100, 100, body));
    expect(read.build(null)).toEqual([]);
    expect(leftOutText(read.leftOut)).toBe("Left out: 1 shape Kerf couldn't read.");
  });
});

describe("a drawing with no viewBox", () => {
  const drawing = (attrs: string, body: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
  const square = '<rect x="0" y="0" width="200" height="200" fill="none" stroke="#f00"/>';

  it.each([
    ["in pixels", 'width="200" height="200"'],
    ["in millimetres", 'width="100mm" height="100mm"'],
    ["nowhere", ""],
  ])("reads a unit as a pixel when its size is stated %s", (_what, attrs) => {
    const { transform } = only(drawing(attrs, square));
    expect(transform.width).toBeCloseTo(52.92, 6);
    expect(transform.height).toBeCloseTo(52.92, 6);
  });

  it("agrees with the page it states", () => {
    const read = readSvg(drawing('width="200" height="200"', square));
    const [shape] = read.build(null);
    expect(shape.transform.width).toBeCloseTo(read.page!.width, 6);
  });

  it("keeps lengths written in mm, beside lengths that are not", () => {
    const { transform } = only(
      drawing(
        'width="100mm" height="100mm"',
        '<rect x="10mm" y="100" width="20mm" height="5mm" stroke="#f00"/>'
      )
    );
    expect(transform.x).toBeCloseTo(10, 6);
    expect(transform.y).toBeCloseTo(26.46, 6);
    expect(transform.width).toBeCloseTo(20, 6);
    expect(transform.height).toBeCloseTo(5, 6);
  });

  it("keeps text placed and sized in mm", () => {
    const text = only(
      drawing(
        'width="100mm" height="100mm"',
        '<text x="10mm 14mm" y="30mm" font-size="5mm">Hi</text>'
      )
    );
    expect(text.fontSize).toBeCloseTo(5, 6);
    expect(text.transform.x).toBeCloseTo(10, 6);
    expect(text.transform.y).toBeCloseTo(25, 6);
  });
});

describe("a drawing with a viewBox in mm", () => {
  it("imports to exactly the numbers in the file", () => {
    const shape = onPage(
      '<rect x="12.7" y="3.3" width="40.1" height="20.9" rx="2.3" stroke="#f00"/>'
    );
    expect(shape.type).toBe("rectangle");
    expect(shape.transform).toMatchObject({ x: 12.7, y: 3.3 });
    expect(shape.transform.width).toBeCloseTo(40.1, 12);
    expect(shape.transform.height).toBeCloseTo(20.9, 12);
    expect(shape.cornerRadius).toBe(2.3);
  });
});

describe("rounded corners", () => {
  const box = (attrs: string) => `<rect x="10" y="20" width="40" height="20" ${attrs}/>`;

  it("keeps them round on a turned rectangle", () => {
    const shape = onPage(box('rx="5" stroke="#f00" transform="rotate(30)"'));
    expect(shape.type).toBe("path");
    expect(shape.closed).toBe(true);
    // Turned back, so that the rectangle is level again.
    const angle = (-30 * Math.PI) / 180;
    const level = (p: { x: number; y: number }) => ({
      x: p.x * Math.cos(angle) - p.y * Math.sin(angle),
      y: p.x * Math.sin(angle) + p.y * Math.cos(angle),
    });
    const points = shape.points!;
    const centres = [
      { x: 15, y: 25 },
      { x: 45, y: 25 },
      { x: 45, y: 35 },
      { x: 15, y: 35 },
    ];
    let corner = 0;
    points.forEach((from, i) => {
      const to = points[(i + 1) % points.length];
      if (!from.handleOut || !to.handleIn) return;
      const [a, b, c, d] = [from, from.handleOut, to.handleIn, to].map(level);
      const middle = {
        x: (a.x + 3 * b.x + 3 * c.x + d.x) / 8,
        y: (a.y + 3 * b.y + 3 * c.y + d.y) / 8,
      };
      const centre = centres[corner++];
      for (const p of [a, middle, d]) {
        expect(Math.hypot(p.x - centre.x, p.y - centre.y)).toBeCloseTo(5, 2);
      }
    });
    expect(corner).toBe(4);
  });

  it("scales them with the group they are in", () => {
    const shape = onPage(`<g transform="scale(0.5)">${box('rx="5" stroke="#f00"')}</g>`);
    expect(shape.type).toBe("rectangle");
    expect(shape.transform).toMatchObject({ width: 20, height: 10 });
    expect(shape.cornerRadius).toBeCloseTo(2.5, 9);
  });

  it.each([
    ["ry alone", 'ry="5"', 5],
    ["ry beside an automatic rx", 'rx="auto" ry="5"', 5],
    ["rx alone", 'rx="5"', 5],
    ["a zero rx", 'rx="0" ry="5"', 0],
    ["neither", "", 0],
  ])("reads %s", (_what, attrs, radius) => {
    const shape = onPage(box(`${attrs} stroke="#f00"`));
    expect(shape.type).toBe("rectangle");
    expect(shape.cornerRadius).toBe(radius);
  });

  it.each([
    ["two different radii", 'rx="8" ry="4"', 8, 4],
    ["a stretched rectangle", 'rx="4" transform="scale(2 1)"', 8, 4],
    ["radii larger than the rectangle", 'rx="99"', 20, 10],
  ])("draws oval corners for %s", (_what, attrs, rx, ry) => {
    const shape = onPage(box(`${attrs} stroke="#f00"`));
    expect(shape.type).toBe("path");
    const { x, y } = shape.transform;
    const [first, second] = shape.points!;
    expect(first.x - x).toBeCloseTo(0, 9);
    expect(first.y - y).toBeCloseTo(ry, 9);
    expect(second.x - x).toBeCloseTo(rx, 9);
    expect(second.y - y).toBeCloseTo(0, 9);
  });

  it("keeps a turned rectangle with sharp corners at four points", () => {
    const shape = onPage(box('stroke="#f00" transform="rotate(30)"'));
    expect(shape.points).toHaveLength(4);
  });
});

describe("a page-sized rectangle with rounded corners", () => {
  const start = (body: string) => {
    const { rows } = readSvg(svgPage(100, 50, body));
    expect(rows).toHaveLength(1);
    return { background: rows[0].background, choice: startRow(rows[0], DEFAULT_LAYERS).choice };
  };
  const wide = 'width="100" height="50"';

  it.each([
    ["turned", 'width="50" height="100" rx="3" transform="translate(100 0) rotate(90)"'],
    ["mirrored", `${wide} rx="3" transform="translate(100 0) scale(-1 1)"`],
    ["given oval corners", `${wide} rx="8" ry="4"`],
    ["given radii larger than itself", `${wide} rx="99"`],
    ["stretched", 'width="50" height="50" rx="4" transform="scale(2 1)"'],
    ["left as it is", `${wide} rx="3"`],
  ])("is still the background when it is %s", (_what, attrs) => {
    for (const fill of ['fill="#000"', ""]) {
      expect(start(`<rect ${attrs} ${fill}/>`)).toEqual({ background: true, choice: "skip" });
    }
  });

  it("is not the background when it is smaller than the page, or stroked", () => {
    const small = '<rect width="60" height="50" rx="8" ry="4" fill="#000"/>';
    expect(start(small).background).toBe(false);
    expect(start(`<rect ${wide} rx="8" ry="4" stroke="#f00"/>`).background).toBe(false);
  });
});
