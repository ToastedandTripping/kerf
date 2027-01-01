/**
 * Every SVG group gets a row and a safe layer.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type CutMode, type DesignObject, type Layer } from "../../../app/types";
import { toCutObjectsForTest } from "../../machine/gcodeGen";
import { readSvg, toHex } from "../svgDocument";
import {
  startRow,
  pickLineLayer,
  burnMeasure,
  rowTitle,
  leftOutText,
  type ImportRead,
  type RowChoice,
} from "../importLayers";
import { CARD_SVG, SHEET_SVG, LOGO_SVG, svgPage } from "./importFixtures";

const layers = (): Layer[] => DEFAULT_LAYERS.map((l) => ({ ...l }));

beforeEach(() => {
  useStore.setState({
    objects: [],
    selectedIds: [],
    undoStack: [],
    redoStack: [],
    layers: layers(),
    activeLayerIndex: 0,
  });
});

/** Each row's title and the name of the layer it starts on. */
function starts(read: ImportRead, list: Layer[] = layers()): Array<[string, string]> {
  return read.rows.map((row) => {
    const { choice } = startRow(row, list);
    const where =
      choice === "skip"
        ? "Don't import"
        : choice === null
          ? "waiting"
          : list.find((l) => l.index === choice)!.name;
    return [rowTitle(row), where];
  });
}

const defaults = (read: ImportRead, list: Layer[] = layers()): Map<string, RowChoice> =>
  new Map(read.rows.map((r) => [r.key, startRow(r, list).choice]));

/** Start of the one row a small page produces. */
function one(body: string, list: Layer[] = layers()): string {
  const rows = starts(readSvg(svgPage(100, 100, body)), list);
  expect(rows).toHaveLength(1);
  return rows[0][1];
}

const SQUARE = '<path d="M10 10H30V30H10Z"/>';
const OPEN = '<path d="M10 10L30 10L30 30"/>';
const group = (name: string, paint: string, body = SQUARE): string =>
  `<g id="${name}" ${paint}>${body}</g>`;

describe("rows", () => {
  it("names, colours and counts every group, and gives an empty group no row", () => {
    expect(starts(readSvg(CARD_SVG))).toEqual([
      ["3-cut-holes-early · red outline · 3 shapes", "Score"],
      ["9-cut-rim-late · blue outline · 1 shape", "Score"],
    ]);
    expect(starts(readSvg(SHEET_SVG))).toEqual([
      ["engrave · black filled outline · 1 shape", "Engrave"],
      ["score · blue open line · 3 shapes", "Score"],
      ["cut · red outline · 3 shapes", "Cut"],
    ]);
    expect(starts(readSvg(LOGO_SVG))).toEqual([
      ["white background · 1 shape", "Don't import"],
      ["black fill · 2 shapes", "Engrave"],
    ]);
  });

  it("keeps two groups of one colour apart", () => {
    const read = readSvg(
      svgPage(
        100,
        100,
        group("left", 'fill="none" stroke="#f00"') + group("right", 'fill="none" stroke="#f00"')
      )
    );
    expect(read.rows.map(rowTitle)).toEqual([
      "left · red outline · 1 shape",
      "right · red outline · 1 shape",
    ]);
  });

  it("reads through generated names to the nearest real one", () => {
    for (const generated of [
      "g12",
      "Layer_1",
      "Group 12",
      "Vector_3",
      "layer",
      "path4",
      "rect-2",
      "Frame 7",
      "artboard",
    ]) {
      const read = readSvg(
        svgPage(
          100,
          100,
          `<g id="cut" fill="none" stroke="#f00">${group(generated, "", SQUARE)}</g>`
        )
      );
      expect([generated, read.rows.map((r) => r.name)]).toEqual([generated, ["cut"]]);
    }
  });

  it("prefers an Inkscape label to a generated id", () => {
    const body = `<g xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" id="layer1" inkscape:label="cut" fill="none" stroke="#f00">${SQUARE}</g>`;
    expect(readSvg(svgPage(100, 100, body)).rows.map((r) => r.name)).toEqual(["cut"]);
  });

  it("splits one group into an outline row and an open line row", () => {
    const read = readSvg(
      svgPage(100, 100, group("score", 'fill="none" stroke="#00f"', SQUARE + OPEN))
    );
    expect(read.rows.map(rowTitle)).toEqual([
      "score · blue outline · 1 shape",
      "score · blue open line · 1 shape",
    ]);
  });
});

describe("cascade", () => {
  const paintOf = (body: string, style = ""): { stroke?: string; fill?: string | null } => {
    const sheet = style ? `<style>${style}</style>` : "";
    const built = readSvg(svgPage(100, 100, sheet + body)).build(null);
    return { stroke: built[0].stroke, fill: built[0].fill };
  };
  const RED = "#ff0000";
  const BLUE = "#0000ff";
  const path = (attrs: string): string => `<path d="M10 10H30V30H10Z" ${attrs}/>`;

  it.each([
    ["inline beats rule", path('class="a" style="stroke:red"'), ".a{stroke:blue}", RED],
    ["rule beats attribute", path('class="a" stroke="blue"'), ".a{stroke:red}", RED],
    ["attribute beats parent", `<g stroke="blue">${path('stroke="red"')}</g>`, "", RED],
    ["parent is inherited", `<g stroke="red">${path("")}</g>`, "", RED],
    ["comma list, first", path('class="a"'), ".a, .b{stroke:red}", RED],
    ["comma list, second", path('class="b"'), ".a, .b{stroke:red}", RED],
    ["id beats class", path('class="a" id="p"'), "#p{stroke:red} .a{stroke:blue}", RED],
    ["class beats element", path('class="a"'), ".a{stroke:red} path{stroke:blue}", RED],
    ["later rule wins", path('class="a"'), ".a{stroke:blue} .a{stroke:red}", RED],
    [
      "at-rules and refused selectors are skipped",
      path('class="a"'),
      "@import url(x.css); @media print { .a{stroke:blue} } .a:::nope{stroke:blue} /* .a{stroke:blue} */ .a{stroke:red}",
      RED,
    ],
  ])("%s", (_name, body, style, stroke) => {
    expect(paintOf(body, style).stroke).toBe(stroke);
  });

  it("a child's none wins over a painted parent", () => {
    const read = readSvg(
      svgPage(100, 100, `<g stroke="red" fill="blue">${path('fill="none"')}</g>`)
    );
    expect(read.rows.map(rowTitle)).toEqual(["red outline · 1 shape"]);
    expect(read.build(null)[0].fill).toBeNull();
  });

  it("a zero fill or stroke opacity counts as none", () => {
    expect(paintOf(path('fill="blue" fill-opacity="0" stroke="red"')).fill).toBeNull();
    const read = readSvg(svgPage(100, 100, path('stroke="red" stroke-opacity="0" fill="blue"')));
    expect(read.rows.map(rowTitle)).toEqual(["blue fill · 1 shape"]);
    expect(paintOf(path('stroke="red" fill="#00000000"')).fill).toBeNull();
    expect(paintOf(path('stroke="red" fill="rgba(0,0,0,0)"')).fill).toBeNull();
    expect(paintOf(path('style="stroke:red; fill:blue !important"')).fill).toBe(BLUE);
  });

  it("converts only what it can read", () => {
    expect(toHex("#AbC")).toBe("#aabbcc");
    expect(toHex("#A0B1C2")).toBe("#a0b1c2");
    expect(toHex("rgb(1, 2, 3)")).toBe("#010203");
    expect(toHex("rgb(100% 0% 0%)")).toBe(RED);
    expect(toHex("Green")).toBe("#008000");
    for (const bad of ["url(#a)", "currentColor", "nonsense", "constructor", "#12", "", null]) {
      expect([bad, toHex(bad)]).toEqual([bad, null]);
    }
  });
});

describe("what burns", () => {
  // What the importer produced after the pure move, before any behaviour change:
  // one user unit is 1 mm in these fixtures and it moved no point, so these are
  // the fixtures' own coordinates, element by element in file order.
  type Point = [number, number];
  const contour = (closed: boolean, ...points: Point[]) => {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    return {
      box: [x, y, Math.max(...xs) - x, Math.max(...ys) - y],
      paths: [{ closed, points }],
    };
  };
  const shut = (...points: Point[]) => contour(true, ...points);
  const open = (...points: Point[]) => contour(false, ...points);
  const rect = (x1: number, y1: number, x2: number, y2: number) =>
    shut([x1, y1], [x2, y1], [x2, y2], [x1, y2]);
  const BEFORE: Record<string, ReturnType<typeof contour>[]> = {
    card: [
      rect(10, 10, 30, 30),
      shut([40, 10], [60, 10], [50, 30]),
      shut([75, 20], [80, 14], [85, 20], [80, 26]),
      rect(0, 0, 120, 80),
    ],
    sheet: [
      rect(20, 20, 60, 40),
      open([20, 60], [90, 60]),
      open([20, 70], [90, 70]),
      open([20, 80], [60, 90], [90, 80]),
      rect(110, 40, 250, 160),
      rect(130, 60, 160, 90),
      rect(190, 100, 220, 130),
    ],
    logo: [
      // The page rectangle: a <rect> element, which the cut reads by its box.
      { box: [0, 0, 100, 50], paths: [] },
      rect(10, 10, 40, 40),
      shut([60, 10], [90, 10], [75, 40]),
    ],
  };
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const geometry = (objects: DesignObject[]) =>
    objects.map((o) => {
      const cut = toCutObjectsForTest([o], layers()).objects[0];
      return {
        box: [cut.x, cut.y, cut.width, cut.height].map(round),
        paths: cut.paths.map((p) => ({
          closed: p.closed,
          points: p.points.map((q) => [round(q.x), round(q.y)]),
        })),
      };
    });
  const onLayer = (objects: DesignObject[]) =>
    objects.map((o) => layers().find((l) => l.index === o.layerIndex)!.name);

  it.each([
    ["card", CARD_SVG, [0, 1, 2, 3], ["Score", "Score", "Score", "Score"]],
    [
      "sheet",
      SHEET_SVG,
      [0, 1, 2, 3, 4, 5, 6],
      ["Engrave", "Score", "Score", "Score", "Cut", "Cut", "Cut"],
    ],
    // The white page rectangle, first in the file, is left out.
    ["logo", LOGO_SVG, [1, 2], ["Engrave", "Engrave"]],
  ])("%s: no point moves, only layers change", (name, svg, kept, expected) => {
    const read = readSvg(svg);
    const built = read.build(defaults(read));
    expect(onLayer(built)).toEqual(expected);
    expect(geometry(built)).toEqual(kept.map((i) => BEFORE[name][i]));
  });
});

describe("names", () => {
  const OUTLINE = 'fill="none" stroke="#f00"';

  it.each(["cut", "CUT", " Cut "])("an outline named '%s' starts on Cut", (name) => {
    expect(one(group(name, OUTLINE))).toBe("Cut");
  });

  it.each(["3-cut-holes-early", "CUTOUT", "cut 2", "precut"])(
    "a near match '%s' starts on Score",
    (name) => {
      expect(one(group(name, OUTLINE))).toBe("Score");
    }
  );

  it("an outline with no fill attribute still counts as an outline", () => {
    expect(one(group("cut", 'stroke="#f00"'))).toBe("Cut");
    expect(one(group("cut", 'stroke="#f00"', OPEN))).toBe("Cut");
  });

  it.each([
    ["stroked and filled", 'stroke="#f00" fill="#000"'],
    ["stroked and filled white", 'stroke="#f00" fill="#fff"'],
    ["filled with no stroke", 'fill="#000"'],
    ["unpainted", ""],
    ["invisible", 'stroke="none" fill="none"'],
  ])("anything else named cut starts on Score: %s", (_what, paint) => {
    expect(one(group("cut", paint))).toBe("Score");
  });

  it("says why", () => {
    const why = (paint: string, list: Layer[] = layers()) =>
      startRow(readSvg(svgPage(100, 100, group("cut", paint))).rows[0], list).reason;
    expect(why(OUTLINE)).toBe("Named cut.");
    expect(why('stroke="#f00" fill="#000"')).toBe(
      "Named cut, but filled. Choose Cut if these go through."
    );
    const off = layers().map((l) => (l.name === "Cut" ? { ...l, output: false } : l));
    expect(why(OUTLINE, off)).toBe("Named cut, but the Cut layer is off or isn't set to Line.");
    const none = layers().filter((l) => l.name !== "Cut");
    expect(why(OUTLINE, none)).toBe("Named cut, but there is no layer called Cut.");
    expect(one(group("cut", OUTLINE), off)).toBe("Score");
  });
});

describe("layers", () => {
  const facts = readSvg(
    svgPage(
      100,
      100,
      group("plain", 'fill="none" stroke="#f00"') +
        group("cut", 'fill="none" stroke="#f00"') +
        group("Cut", 'fill="#000" stroke="#f00"') +
        group("CUT", 'fill="#000"') +
        group("cutout", 'fill="none" stroke="#f00"') +
        group("engrave", 'fill="#000"') +
        group("Engrave", 'fill="none" stroke="#000"') +
        group("shade", 'fill="#000"') +
        group("bare", "")
    )
  ).rows;
  const isExactCutOutline = (r: (typeof facts)[number]) =>
    r.name?.toLowerCase() === "cut" && r.stroked && r.fill === "none";
  const isOutline = (r: (typeof facts)[number]) => r.fill !== "paint";

  type Change = (l: Layer) => Layer;
  const set =
    (patch: Partial<Layer>): Change =>
    (l) => ({ ...l, ...patch });
  const variants: Change[] = [
    set({}),
    set({ output: false }),
    set({ visible: false }),
    set({ mode: "fill" as CutMode }),
    set({ mode: "offsetFill" as CutMode }),
    set({ mode: "fillLine" as CutMode }),
    set({ name: "Renamed" }),
    set({ mode: "line" as CutMode, power: 90, speed: 600, activePreset: "Plywood 3mm Cut" }),
  ];

  it("over every setup, only an exact cut outline starts on Cut and no outline starts filled", () => {
    const bad: string[] = [];
    for (const [e, engrave] of variants.entries())
      for (const [s, score] of variants.entries())
        for (const [c, cut] of variants.entries())
          for (const reversed of [false, true]) {
            const list = layers().map((l, i) =>
              i === 0 ? engrave(l) : i === 1 ? score(l) : i === 2 ? cut(l) : l
            );
            if (reversed) list.reverse();
            for (const row of facts) {
              const { choice } = startRow(row, list);
              if (choice === "skip" || choice === null) continue;
              const layer = list.find((l) => l.index === choice)!;
              const at = `${rowTitle(row)} -> ${layer.name} [${e},${s},${c},${reversed}]`;
              if (choice === 2 && !isExactCutOutline(row)) bad.push(`cut: ${at}`);
              if (isOutline(row) && layer.mode !== "line") bad.push(`filled: ${at}`);
              if (!layer.visible || layer.output === false) bad.push(`off: ${at}`);
              if (layer.mode === "fillLine") bad.push(`fill+line: ${at}`);
              if (choice === 1 && burnMeasure(layer) > 0.03) bad.push(`heavy: ${at}`);
            }
          }
    expect(bad).toEqual([]);
  });

  it("asks when Score is off", () => {
    const list = layers().map((l) => (l.name === "Score" ? { ...l, output: false } : l));
    expect(one(group("plain", 'fill="none" stroke="#f00"'), list)).toBe("waiting");
  });

  it("does not trust a Score carrying the cardboard preset", () => {
    const list = layers().map((l) =>
      l.name === "Score" ? { ...l, power: 40, speed: 1200, activePreset: "Cardboard 2mm Cut" } : l
    );
    // Lighter than the default Cut (0.083), heavier than three default scores.
    expect(pickLineLayer(list)).toBeNull();
    expect(one(group("plain", 'fill="none" stroke="#f00"'), list)).toBe("waiting");
  });

  it("does not trust a Score that burns as hard as this project's Cut", () => {
    const list = layers().map((l) => (l.name === "Cut" ? { ...l, power: 30, speed: 3000 } : l));
    expect(pickLineLayer(list)).toBeNull();
  });

  it("with no layer named Cut, the limit alone decides", () => {
    const noCut = layers().filter((l) => l.name !== "Cut");
    expect(pickLineLayer(noCut)?.name).toBe("Score");
    expect(pickLineLayer(noCut.map((l) => (l.name === "Score" ? { ...l, speed: 900 } : l)))).toBe(
      null
    );
    expect(one(group("cut", 'fill="none" stroke="#f00"'), noCut)).toBe("Score");
  });

  it("does not take a Fill+Line layer as the engraving layer", () => {
    const list = layers().map((l) =>
      l.name === "Engrave" ? { ...l, mode: "fillLine" as CutMode } : l
    );
    expect(one(group("engrave", 'fill="#000"'), list)).toBe("waiting");
    expect(one(group("shade", 'fill="#000"'), list)).toBe("waiting");
  });
});

describe("engraving", () => {
  it("a closed, filled shape named engrave starts on Engrave", () => {
    expect(one(group("engrave", 'fill="#000" stroke="#000"'))).toBe("Engrave");
    expect(one(group(" ENGRAVE ", 'fill="url(#a)"'))).toBe("Engrave");
  });

  it.each([
    ["fill none", 'fill="none" stroke="#000"', SQUARE],
    ["white fill and a stroke", 'fill="#fff" stroke="#000"', SQUARE],
    ["no stated fill", 'stroke="#000"', SQUARE],
    ["open lines", 'fill="#000" stroke="#000"', OPEN],
    ["open lines, fill only", 'fill="#000"', OPEN],
    ["unpainted", "", SQUARE],
  ])("named engrave starts on Score: %s", (_what, paint, body) => {
    expect(one(group("engrave", paint, body))).toBe("Score");
  });

  it("an unnamed filled shape with no stroke starts on Engrave", () => {
    expect(one(group("shade", 'fill="#333"'))).toBe("Engrave");
  });
});

describe("backgrounds", () => {
  const rect = (fill: string) => `<rect x="0" y="0" width="100" height="100" ${fill}/>`;
  const corners = (fill: string) => `<path d="M0 0H100V100H0Z" ${fill}/>`;

  it.each(['fill="#f5f5f5"', 'fill="#000"', 'fill="url(#a)"', "", 'fill="none"'])(
    "a page-sized unstroked rectangle (%s) is not imported",
    (fill) => {
      expect(one(rect(fill))).toBe("Don't import");
      expect(one(corners(fill))).toBe("Don't import");
    }
  );

  it("reads 100% by 100% as the whole page", () => {
    // On a 300 x 200 page the rectangle imports as 100 x 100 and covers nothing,
    // so only the percent rule can catch it.
    const read = readSvg(svgPage(300, 200, '<rect width="100%" height="100%" fill="#f5f5f5"/>'));
    expect(starts(read).map((row) => row[1])).toEqual(["Don't import"]);
  });

  it.each([
    ["half the page", '<rect width="100%" height="50%" fill="#f5f5f5"/>'],
    ["a stroked full page", '<rect width="100%" height="100%" fill="none" stroke="#f00"/>'],
    ["an inch suffix", '<rect width="1in" height="10" stroke="#f00"/>'],
    ["a percent radius", '<circle cx="50" cy="50" r="10%" stroke="#f00"/>'],
  ])("does not import a size it would read wrongly: %s", (_what, body) => {
    const read = readSvg(svgPage(300, 200, `<g id="cut">${body}</g>`));
    expect(read.rows).toEqual([]);
    expect(leftOutText(read.leftOut)).toBe("Left out: 1 shape Kerf couldn't read.");
  });

  it("reads mm without a viewBox, and refuses it where one unit is not one millimetre", () => {
    const line = '<line x1="10mm" y1="0" x2="20mm" y2="0" stroke="#f00"/>';
    const svg = (attrs: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${line}</svg>`;
    const [bare] = readSvg(svg('width="100mm" height="100mm"')).build(null);
    expect(bare.transform.x).toBeCloseTo(10, 9);
    expect(bare.transform.width).toBeCloseTo(10, 9);
    const scaled = readSvg(svg('width="200mm" viewBox="0 0 100 100"'));
    expect(leftOutText(scaled.leftOut)).toBe("Left out: 1 shape Kerf couldn't read.");
  });

  it("reads a px size as a number", () => {
    expect(one('<rect width="10px" height=" 1e1 " fill="#000"/>')).toBe("Engrave");
  });

  it("leaves a white unstroked shape out, wherever it is", () => {
    expect(one('<path d="M10 10H30V30H10Z" fill="white"/>')).toBe("Don't import");
    expect(one(group("cut", 'fill="#fff"'))).toBe("Don't import");
  });

  it("keeps a stroked page-sized outline, and a smaller rectangle", () => {
    expect(one(corners('fill="none" stroke="#00f"'))).toBe("Score");
    expect(one(rect('stroke="#000" fill="#f5f5f5"'))).toBe("Score");
    expect(one('<rect width="99" height="100" fill="#000"/>')).toBe("Engrave");
    expect(one('<path d="M0 0L100 0L50 100Z" fill="#000"/>')).toBe("Engrave");
  });

  it("measures against the page through a viewBox offset and a unit scale", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="200mm" viewBox="50 50 100 100"><rect x="50" y="50" width="100" height="100" fill="#000"/></svg>`;
    expect(starts(readSvg(svg)).map((s) => s[1])).toEqual(["Don't import"]);
    expect(readSvg(svg).page).toEqual({ width: 200, height: 200 });
  });
});

describe("colours from a group", () => {
  it.each(["red", "white", "orange", "rgb(1,2,3)", "url(#a)", "currentColor", "nonsense"])(
    "%s reaches the canvas as hex",
    (colour) => {
      const read = readSvg(svgPage(100, 100, group("art", `fill="${colour}" stroke="${colour}"`)));
      const built = read.build(null);
      expect(built).toHaveLength(1);
      expect(built[0].stroke).toMatch(/^#[0-9a-f]{6}$/);
      expect(built[0].fill).toMatch(/^#[0-9a-f]{6}$/);
      const bare = readSvg(svgPage(100, 100, group("art", `stroke="${colour}"`))).build(null);
      expect(bare[0].fill).toBeNull();
    }
  );

  it("gives an unreadable colour the colour of the layer it lands on", () => {
    const read = readSvg(svgPage(100, 100, group("art", 'stroke="url(#a)"')));
    const built = read.build(new Map([[read.rows[0].key, 2]]));
    expect(built[0].stroke).toBe(DEFAULT_LAYERS[2].color);
  });

  it("never hands the canvas a width it cannot draw", () => {
    const built = readSvg(
      svgPage(100, 100, group("art", 'stroke="red" stroke-width="thin"'))
    ).build(null);
    expect(Number.isFinite(built[0].strokeWidth)).toBe(true);
  });
});

describe("left out and damaged", () => {
  const BODY = `<defs><path id="d" d="M0 0H1"/></defs>
<sodipodi:namedview xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" id="n"/>
<metadata/><desc>words</desc><linearGradient id="g"/><symbol id="s"><rect width="1" height="1"/></symbol>
<use href="#d"/><use href="#d"/><use href="#d"/><image width="4" height="4"/>
<path d="M10 10H30V30H10Z" stroke="red"/>`;

  it("counts only what would have drawn", () => {
    const read = readSvg(svgPage(100, 100, BODY));
    expect(leftOutText(read.leftOut)).toBe("Left out: 3 clones, 1 picture.");
    expect(read.rows.map((r) => r.count)).toEqual([1]);
  });

  it("counts a shape with unreadable numbers, and builds nothing from it", () => {
    const read = readSvg(
      svgPage(
        100,
        100,
        `<rect width="abc" height="5"/><polyline points="a b c d"/><circle cx="1" cy="1" r="x"/>
<switch><path d="M0 0H5"/></switch><foreignObject/>`
      )
    );
    expect(read.rows).toEqual([]);
    expect(leftOutText(read.leftOut)).toBe(
      "Left out: 3 shapes Kerf couldn't read, 1 switch block, 1 embedded object."
    );
    expect(read.build(null)).toEqual([]);
  });

  it.each([
    ["cut off halfway", CARD_SVG.slice(0, CARD_SVG.length / 2)],
    ["not an SVG", "<html><body/></html>"],
    ["not XML", "M0 0H10"],
    // What a webview that keeps the part before an error hands over.
    [
      "kept in part by the engine",
      svgPage(100, 100, '<parsererror/><path d="M0 0H9V9Z" stroke="red"/>'),
    ],
  ])("calls a file damaged: %s", (_what, text) => {
    const read = readSvg(text);
    expect(read.damaged).toBe(true);
    expect(read.rows).toEqual([]);
    expect(read.build(null)).toEqual([]);
  });

  it("builds nothing while any row is waiting for a layer", () => {
    const read = readSvg(SHEET_SVG);
    const choices = defaults(read);
    choices.set(read.rows[1].key, null);
    expect(read.build(choices)).toEqual([]);
    choices.delete(read.rows[1].key);
    expect(read.build(choices)).toEqual([]);
  });
});

describe("art the file hides", () => {
  const OUTLINE = 'fill="none" stroke="#f00"';
  const read = (body: string, style = "") =>
    readSvg(svgPage(100, 100, (style ? `<style>${style}</style>` : "") + body));

  it.each([
    ["display", 'display="none"', ""],
    ["display in a style", 'style="display:none"', ""],
    ["display from a stylesheet", 'class="off"', ".off{display:none}"],
    ["visibility", 'visibility="hidden"', ""],
    ["visibility in a style", 'style="visibility: collapse"', ""],
    ["zero opacity", 'opacity="0"', ""],
    ["zero opacity in a style", 'style="opacity:0%"', ""],
  ])("a hidden group named cut is not imported: %s", (_what, hide, style) => {
    const result = read(`<g id="cut" ${OUTLINE} ${hide}>${SQUARE}${OPEN}</g>`, style);
    expect(result.rows).toEqual([]);
    expect(leftOutText(result.leftOut)).toBe("Left out: 2 hidden shapes.");
    expect(result.build(null)).toEqual([]);
  });

  it("a hidden group named cut adds nothing to a visible one", () => {
    const layer = (id: string, extra: string) =>
      `<g xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" id="${id}" inkscape:label="cut" ${OUTLINE} ${extra}>${SQUARE}</g>`;
    const result = read(layer("layer1", "") + layer("layer2", 'style="display:none"'));
    expect(result.rows.map(rowTitle)).toEqual(["cut · red outline · 1 shape"]);
    expect(result.build(null)).toHaveLength(1);
    expect(leftOutText(result.leftOut)).toBe("Left out: 1 hidden shape.");
  });

  it("a child can turn visibility back on, but not display or opacity", () => {
    const child = (attr: string) => `<path d="M1 1H9V9Z" ${attr}/>`;
    const inside = (parent: string, attr: string) =>
      read(`<g ${OUTLINE} ${parent}>${child(attr)}</g>`).rows.length;
    expect(inside('visibility="hidden"', 'visibility="visible"')).toBe(1);
    expect(inside('display="none"', 'display="inline"')).toBe(0);
    expect(inside('opacity="0"', 'opacity="1"')).toBe(0);
  });

  it("counts a hidden clone as hidden", () => {
    expect(leftOutText(read('<g display="none"><use href="#a"/></g>').leftOut)).toBe(
      "Left out: 1 hidden shape."
    );
  });

  it("treats a stroke with no width as no stroke", () => {
    const result = read(`<g id="cut" ${OUTLINE} stroke-width="0">${SQUARE}</g>`);
    expect(starts(result)).toEqual([["cut · invisible outline · 1 shape", "Score"]]);
  });

  it.each(['clip-path="url(#c)"', 'mask="url(#m)"', 'style="clip-path:url(#c)"'])(
    "imports a shape under %s whole, and counts it",
    (clip) => {
      const result = read(
        `<defs><clipPath id="c"><rect width="1" height="1"/></clipPath></defs><g ${clip}><g ${OUTLINE}>${SQUARE}</g></g>${SQUARE}`
      );
      expect(result.clipped).toBe(1);
      expect(result.build(null)).toHaveLength(2);
    }
  );
});
