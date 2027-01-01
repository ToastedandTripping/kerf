/**
 * Canvas B10: what colour and line weight a shape is drawn in.
 *
 * Both positions of the switch are tested, whichever one ships. Nothing here
 * may write to an object: the file colour is what SVG export sends out.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { useStore } from "../../../app/store";
import type { DesignObject, Layer } from "../../../app/types";
import { DEFAULT_LAYERS } from "../../../app/types";
import { exportSvgContent } from "../../../lib/fileOps/svgExport";
import {
  CANVAS_COLOURS,
  CANVAS_COLOUR_SOURCE,
  CANVAS_LINE_PX,
  LINE_SETTLE_MS,
  canvasLineWidth,
  colourNumber,
  contrastRatio,
  MAX_CROSSING_ANCHORS,
  MAX_CROSSING_PAIRS,
  SHARED_BURN_NOTE,
  burnGroupKey,
  burnGrouping,
  burnLayer,
  burnsAsOneArea,
  clearCrossingMemo,
  crossingWork,
  layerDisplayColor,
  layerDisplayTextColor,
  layersByIndex,
  pathCrossing,
  sharedFillLeaves,
  solidBurn,
} from "../layerDisplayColor";
import type { BurnGrouping } from "../layerDisplayColor";
import { buildGroupObject, composedLeaves } from "../../../lib/geometry";
import { toCutObjectsForTest } from "../../../lib/machine/gcodeGen";

function shape(over: Partial<DesignObject> = {}): DesignObject {
  return {
    id: "s",
    type: "rectangle",
    name: "Shape",
    transform: { x: 10, y: 20, width: 30, height: 40, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 2,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#0000ff",
    strokeWidth: 1,
    opacity: 1,
    ...over,
  };
}

const ENGRAVE = "#e24a4a";
const SCORE = "#4ae28a";
const CUT = "#4a90e2";

/** The default layers with the list turned round, as after dragging them. */
function reordered(): Layer[] {
  return [...DEFAULT_LAYERS].reverse();
}

const TYPES: DesignObject["type"][] = ["rectangle", "ellipse", "line", "path", "text", "image"];

describe("layerDisplayColor", () => {
  it("ships drawing by layer", () => {
    expect(CANVAS_COLOUR_SOURCE).toBe("layer");
  });

  it('"file" gives every object its own stroke', () => {
    const byIndex = layersByIndex(DEFAULT_LAYERS);
    for (const type of TYPES) {
      expect(layerDisplayColor(shape({ type }), byIndex, "file")).toBe("#0000ff");
    }
  });

  it('"layer" gives the layer\'s colour', () => {
    const byIndex = layersByIndex(DEFAULT_LAYERS);
    expect(layerDisplayColor(shape({ layerIndex: 0 }), byIndex, "layer")).toBe(ENGRAVE);
    expect(layerDisplayColor(shape({ layerIndex: 1 }), byIndex, "layer")).toBe(SCORE);
    expect(layerDisplayColor(shape({ layerIndex: 2 }), byIndex, "layer")).toBe(CUT);
  });

  it("finds the layer by its index, not its place in the list, after a reorder", () => {
    const layers = reordered();
    // The Cut layer is no longer third in the list.
    expect(layers[2].index).not.toBe(2);
    const byIndex = layersByIndex(layers);
    expect(layerDisplayColor(shape({ layerIndex: 2 }), byIndex, "layer")).toBe(CUT);
    expect(layerDisplayColor(shape({ layerIndex: 0 }), byIndex, "layer")).toBe(ENGRAVE);
    expect(layerDisplayTextColor(shape({ type: "text", layerIndex: 1 }), byIndex, "layer")).toBe(
      SCORE
    );
  });

  it("falls back to the shape's own stroke when its layer is unknown", () => {
    const byIndex = layersByIndex(DEFAULT_LAYERS);
    expect(layerDisplayColor(shape({ layerIndex: 99 }), byIndex, "layer")).toBe("#0000ff");
    expect(layerDisplayColor(shape({ layerIndex: 2 }), new Map(), "layer")).toBe("#0000ff");
  });

  it("leaves an image alone in both positions", () => {
    const byIndex = layersByIndex(DEFAULT_LAYERS);
    const image = shape({ type: "image", stroke: "#123456", fill: "#654321" });
    expect(layerDisplayColor(image, byIndex, "layer")).toBe("#123456");
    expect(layerDisplayColor(image, byIndex, "file")).toBe("#123456");
  });

  it("the default source is the shipped one", () => {
    const byIndex = layersByIndex(DEFAULT_LAYERS);
    expect(layerDisplayColor(shape(), byIndex)).toBe(CUT);
    expect(layerDisplayTextColor(shape({ type: "text" }), byIndex)).toBe(CUT);
  });
});

/**
 * The tint shows what the generator burns solid. Each case names the route it
 * mirrors in gcodeGen.ts (toCutObjects) and the engine arm that route reaches.
 */
describe("solidBurn: what will burn solid", () => {
  const NONE = { kind: "none" };
  const SHARED = { kind: "none", why: "shared" };
  const SHAPE = { kind: "shape" };

  function layer(mode: Layer["mode"], over: Partial<Layer> = {}): Layer {
    return { ...DEFAULT_LAYERS[0], index: 7, mode, ...over };
  }
  const FILL = layer("fill");
  const FILL_LINE = layer("fillLine");
  const OFFSET = layer("offsetFill");
  const LINE = layer("line");

  const rect = (over: Partial<DesignObject> = {}) => shape({ type: "rectangle", ...over });
  const ellipse = (over: Partial<DesignObject> = {}) => shape({ type: "ellipse", ...over });
  const triangle = (over: Partial<DesignObject> = {}) =>
    shape({
      type: "path",
      points: [
        { x: 10, y: 20 },
        { x: 40, y: 20 },
        { x: 40, y: 60 },
      ],
      closed: true,
      ...over,
    });
  const twoPoint = (over: Partial<DesignObject> = {}) =>
    shape({
      type: "path",
      points: [
        { x: 10, y: 20 },
        { x: 40, y: 60 },
      ],
      closed: false,
      ...over,
    });

  it("the default layers are Engrave filling, Score and Cut following lines", () => {
    expect(DEFAULT_LAYERS[0].mode).toBe("fill");
    expect(DEFAULT_LAYERS[1].mode).toBe("line");
    expect(DEFAULT_LAYERS[2].mode).toBe("line");
  });

  it("a line layer tints nothing, whatever the file painted", () => {
    for (const obj of [rect(), ellipse(), triangle(), rect({ cornerRadius: 3 })]) {
      expect(solidBurn({ ...obj, fill: "#000000" }, LINE, "alone")).toEqual(NONE);
      expect(solidBurn({ ...obj, fill: "#000000" }, LINE, "apart")).toEqual(NONE);
    }
  });

  it("the file's fill is never what decides", () => {
    for (const mode of [FILL, FILL_LINE, OFFSET]) {
      expect(solidBurn(triangle({ fill: null }), mode, "alone")).toEqual(SHAPE);
      expect(solidBurn(triangle({ fill: "#000000" }), mode, "alone")).toEqual(SHAPE);
    }
  });

  it("no layer at all tints nothing", () => {
    expect(solidBurn(rect(), undefined, "alone")).toEqual(NONE);
  });

  it("text, images and groups are never tinted", () => {
    for (const type of ["text", "image", "group"] as const) {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(shape({ type }), mode, "alone")).toEqual(NONE);
      }
    }
  });

  describe("rectangle", () => {
    it("sharp and level burns as drawn in every filling mode", () => {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(rect(), mode, "alone")).toEqual(SHAPE);
      }
    });

    it("rounded burns as drawn, turned or not (rastered from its outline)", () => {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(rect({ cornerRadius: 3 }), mode, "alone")).toEqual(SHAPE);
        const turned = rect({ cornerRadius: 3, transform: { ...shape().transform, rotation: 30 } });
        expect(solidBurn(turned, mode, "alone")).toEqual(SHAPE);
      }
    });

    it("sharp and turned burns as drawn in every filling mode, at any angle", () => {
      for (const rotation of [30, 45, 90, 200]) {
        const turned = rect({ transform: { ...shape().transform, rotation } });
        for (const mode of [FILL, FILL_LINE, OFFSET]) {
          expect(solidBurn(turned, mode, "alone")).toEqual(SHAPE);
        }
      }
    });

    it("in a group it still burns as its own area", () => {
      expect(solidBurn(rect(), FILL, "shared")).toEqual(SHAPE);
      expect(burnGroupKey("g/r", rect(), FILL)).toBeNull();
    });
  });

  describe("ellipse", () => {
    it("on its own burns as drawn, turned or not", () => {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(ellipse(), mode, "alone")).toEqual(SHAPE);
        const turned = ellipse({ transform: { ...shape().transform, rotation: 30 } });
        expect(solidBurn(turned, mode, "alone")).toEqual(SHAPE);
      }
    });

    it("alone in its group burns as drawn", () => {
      expect(solidBurn(ellipse(), FILL, "apart")).toEqual(SHAPE);
    });

    it("turned inside a group burns turned, as drawn; so does a circle", () => {
      const turned = ellipse({ transform: { ...shape().transform, rotation: 30 } });
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(turned, mode, "apart")).toEqual(SHAPE);
      }
      const circle = ellipse({
        transform: { ...shape().transform, width: 30, height: 30, rotation: 30 },
      });
      expect(solidBurn(circle, FILL, "apart")).toEqual(SHAPE);
    });
  });

  describe("path", () => {
    it("closed burns as drawn", () => {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(triangle(), mode, "alone")).toEqual(SHAPE);
      }
    });

    it("open with three points burns too: the engine closes it across its ends", () => {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(triangle({ closed: false }), mode, "alone")).toEqual(SHAPE);
      }
    });

    it("two points joined straight have no inside", () => {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(twoPoint(), mode, "alone")).toEqual(NONE);
        expect(solidBurn(twoPoint({ closed: true }), mode, "alone")).toEqual(NONE);
      }
    });

    it("two points joined by a curve enclose the area under it", () => {
      const curved = twoPoint({
        points: [
          { x: 10, y: 20, handleOut: { x: 10, y: 60 } },
          { x: 40, y: 60, handleIn: { x: 10, y: 60 } },
        ],
      });
      expect(solidBurn(curved, FILL, "alone")).toEqual(SHAPE);
      // One handle alone is drawn and cut straight.
      const oneHandle = twoPoint({
        points: [
          { x: 10, y: 20, handleOut: { x: 10, y: 60 } },
          { x: 40, y: 60 },
        ],
      });
      expect(solidBurn(oneHandle, FILL, "alone")).toEqual(NONE);
    });

    it("with no points there is nothing to burn", () => {
      expect(solidBurn(shape({ type: "path", points: [] }), FILL, "alone")).toEqual(NONE);
      expect(solidBurn(shape({ type: "path" }), FILL, "alone")).toEqual(NONE);
    });
  });

  it("a line is never tinted", () => {
    const line = shape({
      type: "line",
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
    });
    for (const mode of [FILL, FILL_LINE, OFFSET]) {
      expect(solidBurn(line, mode, "alone")).toEqual(NONE);
      expect(solidBurn(line, mode, "apart")).toEqual(NONE);
    }
  });

  describe("groups: one shared even-odd fill per layer and nearest group", () => {
    it("an outline that touches no other in its group burns as drawn", () => {
      expect(solidBurn(triangle(), FILL, "apart")).toEqual(SHAPE);
      expect(solidBurn(triangle(), FILL_LINE, "apart")).toEqual(SHAPE);
      // Grouped offset fill is rastered too, not ringed.
      expect(solidBurn(triangle(), OFFSET, "apart")).toEqual(SHAPE);
    });

    it("outlines that touch in one group are not tinted: holes and overlaps need the whole cluster", () => {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(triangle(), mode, "shared")).toEqual(SHARED);
        expect(solidBurn(ellipse(), mode, "shared")).toEqual(SHARED);
      }
    });

    it("the key is the layer and the nearest parent group", () => {
      expect(burnGroupKey("leaf", triangle(), FILL)).toBeNull();
      expect(burnGroupKey("g/leaf", triangle(), FILL)).toBe("7:g");
      expect(burnGroupKey("outer/inner/leaf", triangle(), FILL)).toBe("7:inner");
      expect(burnGroupKey("leaf", triangle({ groupId: "stored" }), FILL)).toBe("7:stored");
      expect(burnGroupKey("g/leaf", ellipse(), FILL_LINE)).toBe("7:g");
      expect(burnGroupKey("g/leaf", triangle(), LINE)).toBeNull();
      expect(burnGroupKey("g/leaf", triangle(), undefined)).toBeNull();
    });

    const square = (id: string, x: number, y: number, size: number, layerIndex = 0) =>
      triangle({
        id,
        layerIndex,
        transform: { x, y, width: size, height: size, rotation: 0, scaleX: 1, scaleY: 1 },
        points: [
          { x, y },
          { x: x + size, y },
          { x: x + size, y: y + size },
          { x, y: y + size },
        ],
      });
    const groupLayers: Layer[] = [
      { ...DEFAULT_LAYERS[0], index: 0, mode: "fill" },
      { ...DEFAULT_LAYERS[2], index: 2, mode: "line" },
      { ...DEFAULT_LAYERS[1], index: 5, mode: "fillLine" },
    ];
    const sharedOf = (leaves: Array<{ key: string; obj: DesignObject }>) =>
      [...sharedFillLeaves(leaves, layersByIndex(groupLayers), groupLayers)].sort();

    it("a letter with a hole shares; the letters beside it do not", () => {
      // H . O with its counter . L, as three separate places in one group.
      const leaves = [
        { key: "g/h", obj: square("h", 0, 0, 10) },
        { key: "g/o", obj: square("o", 20, 0, 10) },
        { key: "g/hole", obj: square("hole", 23, 3, 4) },
        { key: "g/l", obj: square("l", 40, 0, 10) },
      ];
      expect(sharedOf(leaves)).toEqual(["g/hole", "g/o"]);
    });

    it("one above the other with a gap between does not share", () => {
      expect(
        sharedOf([
          { key: "g/low", obj: square("low", 0, 20, 10) },
          { key: "g/high", obj: square("high", 0, 0, 10) },
        ])
      ).toEqual([]);
    });

    it("outlines that only touch at an edge share", () => {
      expect(
        sharedOf([
          { key: "g/a", obj: square("a", 0, 0, 10) },
          { key: "g/b", obj: square("b", 10, 0, 10) },
        ])
      ).toEqual(["g/a", "g/b"]);
    });

    it("the same place on another layer, in another group, or in no group does not share", () => {
      expect(
        sharedOf([
          { key: "g/a", obj: square("a", 0, 0, 10) },
          // Same group, another filling layer: a fill of its own.
          { key: "g/b", obj: square("b", 0, 0, 10, 5) },
          // Another group.
          { key: "k/c", obj: square("c", 0, 0, 10) },
          // A line layer has no shared fill.
          { key: "g/d", obj: square("d", 0, 0, 10, 2) },
          // Not in a group.
          { key: "e", obj: square("e", 0, 0, 10) },
        ])
      ).toEqual([]);
    });

    it("rectangles, lines and straight two-point paths never make an outline share", () => {
      expect(
        sharedOf([
          { key: "g/a", obj: square("a", 0, 0, 10) },
          {
            key: "g/r",
            obj: rect({ id: "r", layerIndex: 0, transform: square("x", 0, 0, 10).transform }),
          },
          // A straight two-point path and a line, both right across the square.
          {
            key: "g/t",
            obj: twoPoint({
              id: "t",
              layerIndex: 0,
              transform: square("x", 0, 0, 10).transform,
              points: [
                { x: 0, y: 0 },
                { x: 10, y: 10 },
              ],
            }),
          },
          {
            key: "g/l",
            obj: shape({
              id: "l",
              type: "line",
              layerIndex: 0,
              transform: square("x", 0, 0, 10).transform,
              points: [
                { x: 0, y: 10 },
                { x: 10, y: 0 },
              ],
            }),
          },
        ])
      ).toEqual([]);
    });

    it("a curve's handles count, so a bulge into a neighbour shares", () => {
      const bulging = square("a", 0, 0, 10);
      bulging.points = [
        { x: 0, y: 0 },
        { x: 10, y: 0, handleOut: { x: 16, y: 3 } },
        { x: 10, y: 10, handleIn: { x: 16, y: 7 } },
        { x: 0, y: 10 },
      ];
      const neighbour = { key: "g/b", obj: square("b", 14, 0, 10) };
      expect(sharedOf([{ key: "g/a", obj: bulging }, neighbour])).toEqual(["g/a", "g/b"]);
      expect(sharedOf([{ key: "g/a", obj: square("a", 0, 0, 10) }, neighbour])).toEqual([]);
    });

    it("a turned path is compared where the generator puts it", () => {
      // 20 x 2 at the origin, turned 90 degrees about (10, 1): it now spans y -9 to 11.
      const bar = triangle({
        id: "bar",
        layerIndex: 0,
        transform: { x: 0, y: 0, width: 20, height: 2, rotation: 90, scaleX: 1, scaleY: 1 },
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 2 },
          { x: 0, y: 2 },
        ],
      });
      const above = { key: "g/up", obj: square("up", 8, -8, 4) };
      const beside = { key: "g/side", obj: square("side", 15, 0, 2) };
      expect(sharedOf([{ key: "g/bar", obj: bar }, above])).toEqual(["g/bar", "g/up"]);
      expect(sharedOf([{ key: "g/bar", obj: bar }, beside])).toEqual([]);
    });

    it("an unknown layer is grouped on the first layer, as the generator does", () => {
      expect(
        sharedOf([
          { key: "g/a", obj: square("a", 0, 0, 10, 99) },
          { key: "g/b", obj: square("b", 5, 5, 10, 0) },
        ])
      ).toEqual(["g/a", "g/b"]);
    });

    it("burnGrouping reads alone, apart and shared", () => {
      const fill = groupLayers[0];
      const shared = new Set(["g/o"]);
      expect(burnGrouping("solo", square("solo", 0, 0, 10), fill, shared)).toBe("alone");
      expect(burnGrouping("g/h", square("h", 0, 0, 10), fill, shared)).toBe("apart");
      expect(burnGrouping("g/o", square("o", 0, 0, 10), fill, shared)).toBe("shared");
      expect(burnGrouping("g/r", rect(), fill, shared)).toBe("alone");
      expect(burnGrouping("g/h", square("h", 0, 0, 10), groupLayers[1], shared)).toBe("alone");
    });

    it("says so in Properties only for a group whose outlines burn together untinted", () => {
      expect(SHARED_BURN_NOTE).toBe("Burns as one filled area. Open Preview to see it.");
      const letterO = buildGroupObject(
        [square("o", 20, 0, 10), square("hole", 23, 3, 4)],
        "O",
        "O",
        0
      );
      const apart = buildGroupObject(
        [square("h", 0, 0, 10), square("l", 40, 0, 10)],
        "HL",
        "HL",
        0
      );
      expect(burnsAsOneArea(letterO, groupLayers)).toBe(true);
      expect(burnsAsOneArea(apart, groupLayers)).toBe(false);
      // Not a group, a hidden group, a line layer, output off: nothing to say.
      expect(burnsAsOneArea(square("solo", 0, 0, 10), groupLayers)).toBe(false);
      expect(burnsAsOneArea({ ...letterO, visible: false }, groupLayers)).toBe(false);
      const onLine = buildGroupObject(
        [square("o", 20, 0, 10, 2), square("hole", 23, 3, 4, 2)],
        "O2",
        "O2",
        2
      );
      expect(burnsAsOneArea(onLine, groupLayers)).toBe(false);
      const off = groupLayers.map((l) => (l.index === 0 ? { ...l, output: false } : l));
      expect(burnsAsOneArea(letterO, off)).toBe(false);
      // A scan angle slants the lines only, so the sentence still holds.
      const angled = groupLayers.map((l) => (l.index === 0 ? { ...l, scanAngle: 45 } : l));
      expect(burnsAsOneArea(letterO, angled)).toBe(true);
    });
  });

  describe("a curve that leaves its anchor box burns whole, and is tinted whole", () => {
    // A pill: 30 x 40 box, the right end rounded out 6 mm past x = 40.
    const pill = triangle({
      points: [
        { x: 10, y: 20 },
        { x: 40, y: 20, handleOut: { x: 48, y: 30 } },
        { x: 40, y: 60, handleIn: { x: 48, y: 50 } },
        { x: 10, y: 60 },
      ],
    });

    it("alone or in a group, in every filling mode", () => {
      for (const mode of [FILL, FILL_LINE, OFFSET]) {
        expect(solidBurn(pill, mode, "alone")).toEqual(SHAPE);
        expect(solidBurn(pill, mode, "apart")).toEqual(SHAPE);
      }
    });

    it("two level points joined by a curve, whose box has no height", () => {
      const level = shape({
        type: "path",
        transform: { x: 10, y: 20, width: 30, height: 0, rotation: 0, scaleX: 1, scaleY: 1 },
        points: [
          { x: 10, y: 20, handleOut: { x: 20, y: 40 } },
          { x: 40, y: 20, handleIn: { x: 30, y: 40 } },
        ],
        closed: false,
      });
      expect(solidBurn(level, FILL, "alone")).toEqual(SHAPE);
    });
  });

  describe("a scan angle or an angle per pass", () => {
    it("changes nothing: the lines slant and the burn stays the outline", () => {
      for (const mode of [
        layer("fill", { scanAngle: 45 }),
        layer("fill", { angleIncrement: 30, passes: 2 }),
        layer("fillLine", { scanAngle: 45 }),
        layer("offsetFill", { scanAngle: 45 }),
      ]) {
        expect(solidBurn(rect(), mode, "alone")).toEqual(SHAPE);
        expect(solidBurn(rect({ cornerRadius: 2 }), mode, "alone")).toEqual(SHAPE);
        expect(solidBurn(ellipse(), mode, "alone")).toEqual(SHAPE);
        expect(solidBurn(triangle(), mode, "alone")).toEqual(SHAPE);
        expect(solidBurn(triangle(), mode, "apart")).toEqual(SHAPE);
        expect(solidBurn(triangle(), mode, "shared")).toEqual(SHARED);
      }
    });
  });

  it("a layer with its output off burns nothing, so nothing on it is tinted", () => {
    for (const mode of ["fill", "fillLine", "offsetFill"] as const) {
      const off = layer(mode, { output: false });
      expect(solidBurn(triangle(), off, "alone")).toEqual(NONE);
      expect(solidBurn(rect(), off, "alone")).toEqual(NONE);
      expect(solidBurn(ellipse(), off, "apart")).toEqual(NONE);
      expect(solidBurn(triangle(), off, "shared")).toEqual(NONE);
    }
  });

  it("an unknown layer burns on the first layer, as the generator does", () => {
    const byIndex = layersByIndex(DEFAULT_LAYERS);
    expect(burnLayer(shape({ layerIndex: 99 }), byIndex, DEFAULT_LAYERS)).toBe(DEFAULT_LAYERS[0]);
    expect(burnLayer(shape({ layerIndex: 2 }), byIndex, DEFAULT_LAYERS)).toBe(DEFAULT_LAYERS[2]);
    expect(burnLayer(shape(), new Map(), [])).toBeUndefined();
  });
});

describe("layerDisplayTextColor", () => {
  const byIndex = layersByIndex(DEFAULT_LAYERS);

  it("text follows its layer", () => {
    const text = shape({ type: "text", fill: "#000000", layerIndex: 1 });
    expect(layerDisplayTextColor(text, byIndex, "layer")).toBe(SCORE);
  });

  it('under "file", and on an unknown layer, text keeps the colour it was given', () => {
    const text = shape({ type: "text", fill: "#111111", stroke: "#222222" });
    expect(layerDisplayTextColor(text, byIndex, "file")).toBe("#111111");
    expect(layerDisplayTextColor({ ...text, fill: null }, byIndex, "file")).toBe("#222222");
    expect(layerDisplayTextColor({ ...text, layerIndex: 99 }, byIndex, "layer")).toBe("#111111");
  });
});

describe("colourNumber", () => {
  it("reads six and three digit hex", () => {
    expect(colourNumber("#4a90e2")).toBe(0x4a90e2);
    expect(colourNumber("#FFF")).toBe(0xffffff);
    expect(colourNumber("#1af")).toBe(0x11aaff);
    expect(colourNumber("000000")).toBe(0);
  });

  it("never hands Pixi a NaN: anything else draws light grey", () => {
    for (const bad of ["red", "url(#a)", "rgb(1, 2, 3)", "", "#12", "#gggggg"]) {
      const n = colourNumber(bad);
      expect(Number.isNaN(n)).toBe(false);
      expect(n).toBe(CANVAS_COLOURS.unreadable);
    }
  });
});

describe("line weight", () => {
  it("is 1.5 px on screen at 25, 100 and 400 per cent", () => {
    expect(CANVAS_LINE_PX).toBe(1.5);
    expect(canvasLineWidth(1)).toBe(1.5);
    for (const zoom of [0.25, 1, 4, 0.1, 50]) {
      expect(canvasLineWidth(zoom) * zoom).toBeCloseTo(1.5, 10);
    }
  });

  it("a zoom of nothing cannot make an endless line", () => {
    expect(canvasLineWidth(0)).toBe(1.5);
    expect(Number.isFinite(canvasLineWidth(-1))).toBe(true);
  });

  it("settles 150 ms after the zoom stops", () => {
    expect(LINE_SETTLE_MS).toBe(150);
  });
});

describe("line contrast", () => {
  it("the ratio is the WCAG one", () => {
    expect(contrastRatio(0xffffff, 0x000000)).toBeCloseTo(21, 5);
    expect(contrastRatio(0x000000, 0xffffff)).toBeCloseTo(21, 5);
    expect(contrastRatio(0x777777, 0x777777)).toBeCloseTo(1, 5);
  });

  it("each of the six layer colours is 3:1 on the bed and off it", () => {
    expect(DEFAULT_LAYERS).toHaveLength(6);
    for (const layer of DEFAULT_LAYERS) {
      const colour = colourNumber(layer.color);
      expect(colour, layer.name).not.toBe(CANVAS_COLOURS.unreadable);
      expect(contrastRatio(colour, CANVAS_COLOURS.bed), layer.name).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(colour, CANVAS_COLOURS.offBed), layer.name).toBeGreaterThanOrEqual(3);
    }
  });

  it("the weakest of them, Engrave on the bed, is 4.0", () => {
    expect(contrastRatio(colourNumber(ENGRAVE), CANVAS_COLOURS.bed)).toBeCloseTo(4.02, 1);
  });

  it("the white selection outline at 0.85 is far above 3:1 on the bed", () => {
    // 0.85 white over #222222 is #dedede.
    expect(contrastRatio(0xdedede, CANVAS_COLOURS.bed)).toBeGreaterThan(10);
  });
});

describe("SVG export keeps the file's colours", () => {
  beforeEach(() => {
    useStore.setState({
      objects: [],
      objectsById: new Map(),
      selectedIds: [],
      selectedSet: new Set(),
      undoStack: [],
      redoStack: [],
      layers: DEFAULT_LAYERS,
      workspaceWidth: 300,
      workspaceHeight: 200,
    });
  });

  it("a blue outline on the Cut layer, filled black, exports blue and black", () => {
    const original = shape({ id: "blue", stroke: "#0000ff", fill: "#000000", strokeWidth: 0.25 });
    useStore.getState().addObject(original);
    const before = exportSvgContent();

    const stored = useStore.getState().objectsById.get("blue")!;
    const byIndex = layersByIndex(useStore.getState().layers);
    // The canvas asks for its colours...
    expect(layerDisplayColor(stored, byIndex, "layer")).toBe(CUT);
    expect(solidBurn(stored, burnLayer(stored, byIndex, DEFAULT_LAYERS), "alone")).toEqual({
      kind: "none",
    });

    // ...and nothing stored or exported moves.
    expect(useStore.getState().objectsById.get("blue")).toEqual(original);
    const after = exportSvgContent();
    expect(after).toBe(before);
    expect(after).toContain('stroke="#0000ff"');
    expect(after).toContain('fill="#000000"');
    expect(after).toContain('stroke-width="0.25"');
    expect(after).not.toContain(CUT);
  });
});

/**
 * The tint against what the generator is really asked to fill. Each case goes
 * through the real toCutObjects, so a change of routing there turns this red
 * instead of leaving the canvas quietly wrong. No Rust is involved: this reads
 * the request, shape kind by shape kind.
 */
describe("the tint agrees with what the generator is asked to fill", () => {
  type Cut = ReturnType<typeof toCutObjectsForTest>["objects"][number];
  const FILLS = ["fill", "maskFill", "offsetFill"];

  const T = { x: 10, y: 20, width: 30, height: 40, rotation: 0, scaleX: 1, scaleY: 1 };
  const kinds = {
    "sharp rectangle": (id: string) => shape({ id, type: "rectangle", layerIndex: 0 }),
    "sharp rectangle, turned": (id: string) =>
      shape({ id, type: "rectangle", layerIndex: 0, transform: { ...T, rotation: 30 } }),
    "rounded rectangle": (id: string) =>
      shape({ id, type: "rectangle", layerIndex: 0, cornerRadius: 4 }),
    ellipse: (id: string) => shape({ id, type: "ellipse", layerIndex: 0 }),
    "ellipse, turned": (id: string) =>
      shape({ id, type: "ellipse", layerIndex: 0, transform: { ...T, rotation: 30 } }),
    "closed path": (id: string) =>
      shape({
        id,
        type: "path",
        layerIndex: 0,
        points: [
          { x: 10, y: 20 },
          { x: 40, y: 20 },
          { x: 40, y: 60 },
        ],
        closed: true,
      }),
    "open path": (id: string) =>
      shape({
        id,
        type: "path",
        layerIndex: 0,
        points: [
          { x: 10, y: 20 },
          { x: 40, y: 20 },
          { x: 40, y: 60 },
        ],
        closed: false,
      }),
    "two points, curved": (id: string) =>
      shape({
        id,
        type: "path",
        layerIndex: 0,
        points: [
          { x: 10, y: 20, handleOut: { x: 10, y: 60 } },
          { x: 40, y: 60, handleIn: { x: 10, y: 60 } },
        ],
        closed: false,
      }),
    "two points, straight": (id: string) =>
      shape({
        id,
        type: "path",
        layerIndex: 0,
        points: [
          { x: 10, y: 20 },
          { x: 40, y: 60 },
        ],
        closed: false,
      }),
    "two level points, curved": (id: string) =>
      shape({
        id,
        type: "path",
        layerIndex: 0,
        transform: { ...T, height: 0 },
        points: [
          { x: 10, y: 20, handleOut: { x: 20, y: 40 } },
          { x: 40, y: 20, handleIn: { x: 30, y: 40 } },
        ],
        closed: false,
      }),
    line: (id: string) =>
      shape({
        id,
        type: "line",
        layerIndex: 0,
        points: [
          { x: 10, y: 20 },
          { x: 40, y: 60 },
        ],
      }),
    text: (id: string) => shape({ id, type: "text", layerIndex: 0, text: "Hi", fontSize: 10 }),
    image: (id: string) => shape({ id, type: "image", layerIndex: 0 }),
  };
  function layersWith(mode: Layer["mode"], over: Partial<Layer> = {}): Layer[] {
    return [{ ...DEFAULT_LAYERS[0], index: 0, mode, visible: true, output: true, ...over }];
  }

  /** True when the request holds a fill of this leaf with an area to burn. */
  function askedToFill(cuts: Cut[], id: string): boolean {
    return cuts.some((c) => {
      if (c.id !== id || !FILLS.includes(c.layer.mode)) return false;
      if (c.layer.mode === "fill") {
        // The engine's fill arm takes a bare primitive or one closed four-point path.
        return c.paths.length === 0 && c.objType === "rectangle";
      }
      if (c.layer.mode === "offsetFill" && c.paths.length === 0) {
        return c.objType === "rectangle" || c.objType === "ellipse";
      }
      // A box of no width or height does not rule a fill out: since the
      // turned-fill fix the engine grows the mask to hold a curve that leaves it.
      return c.paths.some((path) => path.points.length >= 3);
    });
  }

  function tintOf(top: DesignObject, layers: Layer[]): Map<string, boolean> {
    const byIndex = layersByIndex(layers);
    const leaves = composedLeaves(top);
    const shared = sharedFillLeaves(leaves, byIndex, layers);
    const out = new Map<string, boolean>();
    for (const leaf of leaves) {
      const l = burnLayer(leaf.obj, byIndex, layers);
      const grouping: BurnGrouping = burnGrouping(leaf.key, leaf.obj, l, shared);
      out.set(leaf.obj.id, solidBurn(leaf.obj, l, grouping).kind !== "none");
    }
    return out;
  }

  for (const mode of ["line", "fill", "fillLine", "offsetFill"] as const) {
    for (const [name, make] of Object.entries(kinds)) {
      it(`${name} on its own, ${mode}`, () => {
        const layers = layersWith(mode);
        const obj = make("one");
        const cuts = toCutObjectsForTest([obj], layers).objects;
        expect(tintOf(obj, layers).get("one"), "tinted").toBe(askedToFill(cuts, "one"));
      });

      it(`${name} alone in a group, ${mode}`, () => {
        const layers = layersWith(mode);
        const group = buildGroupObject([make("one")], "grp", "Group", 0);
        const cuts = toCutObjectsForTest([group], layers).objects;
        // A rectangle stays itself; any other outline is sent under its group's id.
        const asked = askedToFill(cuts, "one") || askedToFill(cuts, "grp");
        // TF-34: no kind is left out. Whatever is asked for is tinted.
        expect(tintOf(group, layers).get("one"), "tinted").toBe(asked);
      });
    }

    it(`output off, ${mode}: nothing is asked for and nothing is tinted`, () => {
      const layers = layersWith(mode, { output: false });
      for (const [name, make] of Object.entries(kinds)) {
        const obj = make("one");
        const cuts = toCutObjectsForTest([obj], layers).objects;
        expect(cuts, name).toEqual([]);
        expect(tintOf(obj, layers).get("one"), name).toBe(false);
      }
    });
  }

  it("grouped outlines are merged under the key the canvas uses", () => {
    const layers = layersWith("fill");
    const a = kinds["closed path"]("a");
    const b = { ...kinds.ellipse("b"), transform: { ...T, x: 100 } };
    const group = buildGroupObject([a, b], "grp", "Group", 0);
    const cuts = toCutObjectsForTest([group], layers).objects;
    const merged = cuts.filter((c) => c.layer.mode === "maskFill");
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe("grp");
    expect(merged[0].paths).toHaveLength(2);
    for (const leaf of composedLeaves(group)) {
      expect(burnGroupKey(leaf.key, leaf.obj, layers[0])).toBe(
        `${merged[0].layerIndex}:${merged[0].groupId}`
      );
    }
    // Apart in one group: one request, and both are tinted.
    expect([...tintOf(group, layers).values()]).toEqual([true, true]);
  });

  it("a rectangle over an outline in one group: both burn whole, and both are tinted", () => {
    const layers = layersWith("fill");
    // The rectangle covers the outline's whole box.
    const group = buildGroupObject(
      [kinds["closed path"]("p"), kinds["sharp rectangle"]("r")],
      "grp",
      "Group",
      0
    );
    const cuts = toCutObjectsForTest([group], layers).objects;
    // The rectangle is asked for by itself, so it is no part of the group's even-odd fill.
    expect(cuts.find((c) => c.id === "grp")?.paths).toHaveLength(1);
    const tint = tintOf(group, layers);
    expect(tint.get("p")).toBe(askedToFill(cuts, "grp"));
    expect(tint.get("r")).toBe(askedToFill(cuts, "r"));
    expect([tint.get("p"), tint.get("r")]).toEqual([true, true]);
  });

  it("a line and a straight two-point path across an outline do not take its tint", () => {
    const layers = layersWith("fill");
    // Both lie along the outline's long side, inside its box.
    const group = buildGroupObject(
      [kinds["closed path"]("p"), kinds.line("l"), kinds["two points, straight"]("t")],
      "grp",
      "Group",
      0
    );
    const leaves = composedLeaves(group);
    // They do go into the group's request, as outlines with no inside...
    const cuts = toCutObjectsForTest([group], layers).objects;
    const merged = cuts.find((c) => c.id === "grp");
    expect(merged?.paths.map((path) => path.points.length)).toEqual([3, 2, 2]);
    // ...so the even-odd rule leaves the real outline exactly as it burns alone,
    // and nothing counts as touching it.
    expect(sharedFillLeaves(leaves, layersByIndex(layers), layers).size).toBe(0);
    const tint = tintOf(group, layers);
    expect(tint.get("p")).toBe(askedToFill(cuts, "grp"));
    expect([tint.get("p"), tint.get("l"), tint.get("t")]).toEqual([true, false, false]);
  });

  it("a rectangle in a group is asked for by itself, never merged", () => {
    const layers = layersWith("fill");
    const group = buildGroupObject(
      [kinds["sharp rectangle"]("r"), kinds["closed path"]("p")],
      "grp",
      "Group",
      0
    );
    const cuts = toCutObjectsForTest([group], layers).objects;
    expect(cuts.find((c) => c.id === "r")?.layer.mode).toBe("fill");
    expect(cuts.find((c) => c.id === "grp")?.paths).toHaveLength(1);
    expect(burnGroupKey("grp/r", kinds["sharp rectangle"]("r"), layers[0])).toBeNull();
  });
});

/**
 * TF-30: the tint against the burn itself.
 *
 * `17_turned_fills.json` holds one design and the engine requests made from it
 * (`turnedFill.test.ts` checks that `toCutObjects` still makes exactly those).
 * `17_turned_fills.gcode` is what the real engine wrote for those requests.
 * Here the design goes through the canvas's own rule, and the area it tints is
 * laid over the powered moves of that program, object by object, both ways.
 * A change in what the engine burns re-records the program, and this goes red
 * until the tint shows the same area. Nothing of the engine is copied here:
 * the outlines are sampled and turned by this file's own arithmetic.
 */
describe("TF-30: the tint is the area golden 17 burns", () => {
  type Pt = { x: number; y: number };
  const GOLDEN = resolve(__dirname, "../../../../src-tauri/tests/golden");
  const spec = JSON.parse(readFileSync(resolve(GOLDEN, "17_turned_fills.json"), "utf8")) as {
    design: { layers: Layer[]; objects: DesignObject[] };
    workspaceHeight: number;
  };
  const program = readFileSync(resolve(GOLDEN, "17_turned_fills.gcode"), "utf8");

  /** Powered moves by object id, in canvas mm (y down). */
  function poweredMoves(): Map<string, Array<[Pt, Pt]>> {
    const out = new Map<string, Array<[Pt, Pt]>>();
    let id: string | null = null;
    let at: Pt = { x: 0, y: spec.workspaceHeight };
    for (const line of program.split("\n")) {
      const section = /^; (?:Engrave|Mask Fill|Offset Fill): (\S+) \(/.exec(line);
      if (section) {
        id = section[1];
        continue;
      }
      if (line.startsWith("; KERF:FOOTER_BEGIN")) id = null;
      if (!/^G[01]\b/.test(line)) continue;
      const code = line.split(";")[0];
      const x = /X(-?[\d.]+)/.exec(code);
      const y = /Y(-?[\d.]+)/.exec(code);
      if (!x && !y) continue;
      const to: Pt = {
        x: x ? Number(x[1]) : at.x,
        y: y ? spec.workspaceHeight - Number(y[1]) : at.y,
      };
      const power = /S(-?[\d.]+)/.exec(code);
      if (id && code.startsWith("G1") && power && Number(power[1]) > 0) {
        const list = out.get(id) ?? [];
        list.push([at, to]);
        out.set(id, list);
      }
      at = to;
    }
    return out;
  }

  function turn(p: Pt, cx: number, cy: number, degrees: number): Pt {
    const rad = (degrees * Math.PI) / 180;
    const dx = p.x - cx;
    const dy = p.y - cy;
    return {
      x: cx + dx * Math.cos(rad) - dy * Math.sin(rad),
      y: cy + dx * Math.sin(rad) + dy * Math.cos(rad),
    };
  }

  /** The outline the canvas fills for a leaf drawn as "shape", in canvas mm. */
  function tintedOutline(leaf: DesignObject): Pt[] {
    const t = leaf.transform;
    const cx = t.x + t.width / 2;
    const cy = t.y + t.height / 2;
    let pts: Pt[] = [];
    if (leaf.type === "rectangle") {
      pts = [
        { x: t.x, y: t.y },
        { x: t.x + t.width, y: t.y },
        { x: t.x + t.width, y: t.y + t.height },
        { x: t.x, y: t.y + t.height },
      ];
    } else if (leaf.type === "ellipse") {
      for (let i = 0; i < 180; i++) {
        const a = (2 * Math.PI * i) / 180;
        pts.push({ x: cx + (t.width / 2) * Math.cos(a), y: cy + (t.height / 2) * Math.sin(a) });
      }
    } else if (leaf.type === "path" && leaf.points) {
      const p = leaf.points;
      const count = leaf.closed ? p.length : p.length - 1;
      for (let i = 0; i < count; i++) {
        const from = p[i];
        const to = p[(i + 1) % p.length];
        pts.push({ x: from.x, y: from.y });
        if (!from.handleOut || !to.handleIn) continue;
        for (let k = 1; k < 48; k++) {
          const u = k / 48;
          const v = 1 - u;
          const b = (a0: number, a1: number, a2: number, a3: number) =>
            v * v * v * a0 + 3 * v * v * u * a1 + 3 * v * u * u * a2 + u * u * u * a3;
          pts.push({
            x: b(from.x, from.handleOut.x, to.handleIn.x, to.x),
            y: b(from.y, from.handleOut.y, to.handleIn.y, to.y),
          });
        }
      }
      if (!leaf.closed) pts.push({ x: p[p.length - 1].x, y: p[p.length - 1].y });
    }
    return pts.map((q) => turn(q, cx, cy, t.rotation || 0));
  }

  function inside(q: Pt, poly: Pt[]): boolean {
    let odd = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) {
        odd = !odd;
      }
    }
    return odd;
  }

  function toSegment(q: Pt, a: Pt, b: Pt): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const u =
      len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2));
    return Math.hypot(q.x - (a.x + u * dx), q.y - (a.y + u * dy));
  }

  /** How far outside the outline a point lies; 0 inside. */
  function outsideBy(q: Pt, poly: Pt[]): number {
    if (inside(q, poly)) return 0;
    let best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      best = Math.min(best, toSegment(q, poly[i], poly[j]));
    }
    return best;
  }

  const moves = poweredMoves();
  const byIndex = layersByIndex(spec.design.layers);

  it("the program holds powered moves for all six objects of the design", () => {
    expect([...moves.keys()].sort()).toEqual(spec.design.objects.map((o) => o.id).sort());
    for (const list of moves.values()) expect(list.length).toBeGreaterThan(5);
  });

  for (const top of spec.design.objects) {
    it(`${top.id}: every powered move lies in the tint, and the tint is burned all over`, () => {
      const leaves = composedLeaves(top);
      const shared = sharedFillLeaves(leaves, byIndex, spec.design.layers);
      // Each object of this design is one outline.
      expect(leaves).toHaveLength(1);
      const leaf = leaves[0];
      const layer = burnLayer(leaf.obj, byIndex, spec.design.layers);
      const burn = solidBurn(leaf.obj, layer, burnGrouping(leaf.key, leaf.obj, layer, shared));
      // Tinted, and as the outline itself: that is all the canvas can draw.
      expect(burn).toEqual({ kind: "shape" });

      const tint = tintedOutline(leaf.obj);
      expect(tint.length).toBeGreaterThanOrEqual(3);
      const burned = moves.get(top.id) ?? [];

      // Inside: no powered move leaves the tint by more than 1 mm.
      let worst = 0;
      for (const [a, b] of burned) {
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.25));
        for (let k = 0; k <= steps; k++) {
          const q = { x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps };
          worst = Math.max(worst, outsideBy(q, tint));
        }
      }
      expect(worst, "furthest a powered move goes outside the tint, mm").toBeLessThanOrEqual(1);

      // Covered: every point of the tint is within 1.5 mm of a powered move.
      const xs = tint.map((q) => q.x);
      const ys = tint.map((q) => q.y);
      let gap = 0;
      let points = 0;
      for (let x = Math.min(...xs); x <= Math.max(...xs); x += 1) {
        for (let y = Math.min(...ys); y <= Math.max(...ys); y += 1) {
          const q = { x, y };
          if (!inside(q, tint)) continue;
          points++;
          let near = Infinity;
          for (const [a, b] of burned) near = Math.min(near, toSegment(q, a, b));
          gap = Math.max(gap, near);
        }
      }
      expect(points, "grid points inside the tint").toBeGreaterThan(50);
      expect(gap, "furthest a tinted point lies from any powered move, mm").toBeLessThanOrEqual(
        1.5
      );
    });
  }
});

describe("TF-31: turned ovals in a group are compared where they burn", () => {
  const fillLayers: Layer[] = [{ ...DEFAULT_LAYERS[0], index: 0, mode: "fill", output: true }];
  const oval = (id: string, cy: number): DesignObject =>
    shape({
      id,
      type: "ellipse",
      layerIndex: 0,
      transform: { x: 0, y: cy - 10, width: 40, height: 20, rotation: 90, scaleX: 1, scaleY: 1 },
    });
  function tints(apart: number) {
    const group = buildGroupObject([oval("a", 50), oval("b", 50 + apart)], "ovals", "Ovals", 0);
    const byIndex = layersByIndex(fillLayers);
    const leaves = composedLeaves(group);
    const shared = sharedFillLeaves(leaves, byIndex, fillLayers);
    return {
      group,
      shared: [...shared].sort(),
      burns: leaves.map((leaf) =>
        solidBurn(leaf.obj, fillLayers[0], burnGrouping(leaf.key, leaf.obj, fillLayers[0], shared))
      ),
    };
  }

  it("21 mm apart their unturned boxes clear each other, but turned they cross: neither is tinted", () => {
    const { group, shared, burns } = tints(21);
    expect(shared).toEqual(["ovals/a", "ovals/b"]);
    expect(burns).toEqual([
      { kind: "none", why: "shared" },
      { kind: "none", why: "shared" },
    ]);
    expect(burnsAsOneArea(group, fillLayers)).toBe(true);
  });

  it("41 mm apart they stand clear, and both are tinted", () => {
    const { group, shared, burns } = tints(41);
    expect(shared).toEqual([]);
    expect(burns).toEqual([{ kind: "shape" }, { kind: "shape" }]);
    expect(burnsAsOneArea(group, fillLayers)).toBe(false);
  });

  it("an oval turned 45 degrees is boxed as it leans, not as its unturned box", () => {
    // 40 x 20 about (20, 50) turned 45: half extents sqrt(250) = 15.81 both ways.
    const leaning = (id: string, cx: number): DesignObject =>
      shape({
        id,
        type: "ellipse",
        layerIndex: 0,
        transform: { x: cx - 20, y: 40, width: 40, height: 20, rotation: 45, scaleX: 1, scaleY: 1 },
      });
    const byIndex = layersByIndex(fillLayers);
    const sharedAt = (gap: number) => {
      const group = buildGroupObject([leaning("a", 20), leaning("b", 20 + gap)], "g", "G", 0);
      return sharedFillLeaves(composedLeaves(group), byIndex, fillLayers).size;
    };
    // Unturned boxes 40 wide would touch at 40 and under; the leaning ones at 31.6.
    expect(sharedAt(36)).toBe(0);
    expect(sharedAt(31)).toBe(2);
  });
});

describe("TF-32: a scan angle slants the lines and leaves the tint alone", () => {
  const angled: Layer[] = [
    { ...DEFAULT_LAYERS[0], index: 0, mode: "fill", output: true, scanAngle: 45 },
  ];
  const stepped: Layer[] = [
    { ...DEFAULT_LAYERS[0], index: 0, mode: "fill", output: true, angleIncrement: 30, passes: 3 },
  ];
  const square = (id: string, x: number, y: number, size: number): DesignObject =>
    shape({
      id,
      type: "path",
      layerIndex: 0,
      transform: { x, y, width: size, height: size, rotation: 0, scaleX: 1, scaleY: 1 },
      points: [
        { x, y },
        { x: x + size, y },
        { x: x + size, y: y + size },
        { x, y: y + size },
      ],
      closed: true,
    });

  for (const [name, layers] of [
    ["a scan angle", angled],
    ["an angle per pass", stepped],
  ] as const) {
    it(`with ${name}, shapes on their own and apart in a group are tinted`, () => {
      expect(solidBurn(square("s", 0, 0, 10), layers[0], "alone")).toEqual({ kind: "shape" });
      expect(solidBurn(square("s", 0, 0, 10), layers[0], "apart")).toEqual({ kind: "shape" });
      expect(solidBurn(shape({ type: "ellipse" }), layers[0], "alone")).toEqual({ kind: "shape" });
      expect(solidBurn(shape({ type: "rectangle" }), layers[0], "alone")).toEqual({
        kind: "shape",
      });
      expect(solidBurn(shape({ type: "rectangle", cornerRadius: 3 }), layers[0], "alone")).toEqual({
        kind: "shape",
      });
    });

    it(`with ${name}, a letter with a hole reads shared and gets the note`, () => {
      const letterO = buildGroupObject(
        [square("o", 20, 0, 10), square("hole", 23, 3, 4)],
        "O",
        "O",
        0
      );
      const leaves = composedLeaves(letterO);
      const shared = sharedFillLeaves(leaves, layersByIndex(layers), layers);
      expect(shared.size).toBe(2);
      for (const leaf of leaves) {
        expect(
          solidBurn(leaf.obj, layers[0], burnGrouping(leaf.key, leaf.obj, layers[0], shared))
        ).toEqual({ kind: "none", why: "shared" });
      }
      expect(burnsAsOneArea(letterO, layers)).toBe(true);
    });
  }
});

/**
 * A path whose outline crosses itself burns by the even-odd rule: the overlap
 * stays clear. Pixi would fill it, so it gets no tint and the Properties note.
 */
describe("a path that crosses itself", () => {
  const fill: Layer[] = [{ ...DEFAULT_LAYERS[0], index: 0, mode: "fill", output: true }];
  const NOTED = { kind: "none", why: "shared" };
  const TINTED = { kind: "shape" };

  function pathOf(id: string, points: DesignObject["points"], closed = true): DesignObject {
    const xs = (points ?? []).map((p) => p.x);
    const ys = (points ?? []).map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return shape({
      id,
      type: "path",
      layerIndex: 0,
      transform: {
        x,
        y,
        width: Math.max(...xs) - x,
        height: Math.max(...ys) - y,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
      },
      points,
      closed,
    });
  }
  /** A five-pointed star drawn in one stroke, 20 mm across: every side crosses two others. */
  const star = pathOf(
    "star",
    [0, 2, 4, 1, 3].map((k) => {
      const a = (-90 + 72 * k) * (Math.PI / 180);
      return { x: 50 + 10 * Math.cos(a), y: 50 + 10 * Math.sin(a) };
    })
  );
  /** The same five points taken in order round the ring: a plain pentagon. */
  const pentagon = pathOf(
    "pentagon",
    [0, 1, 2, 3, 4].map((k) => {
      const a = (-90 + 72 * k) * (Math.PI / 180);
      return { x: 50 + 10 * Math.cos(a), y: 50 + 10 * Math.sin(a) };
    })
  );
  /** A bow tie: four corners joined crosswise. */
  const bowTie = pathOf("bow", [
    { x: 0, y: 0 },
    { x: 20, y: 10 },
    { x: 20, y: 0 },
    { x: 0, y: 10 },
  ]);
  /** A figure eight in two curves, crossing at its waist. */
  const eight = pathOf("eight", [
    { x: 10, y: 0, handleIn: { x: -10, y: 0 }, handleOut: { x: 30, y: 0 } },
    { x: 10, y: 40, handleIn: { x: -10, y: 40 }, handleOut: { x: 30, y: 40 } },
  ]);
  /** A circle in four curves. */
  const K = 5.5228;
  const circle = pathOf("circle", [
    { x: 10, y: 0, handleIn: { x: 10 - K, y: 0 }, handleOut: { x: 10 + K, y: 0 } },
    { x: 20, y: 10, handleIn: { x: 20, y: 10 - K }, handleOut: { x: 20, y: 10 + K } },
    { x: 10, y: 20, handleIn: { x: 10 + K, y: 20 }, handleOut: { x: 10 - K, y: 20 } },
    { x: 0, y: 10, handleIn: { x: 0, y: 10 + K }, handleOut: { x: 0, y: 10 - K } },
  ]);
  /** An open S: one curve that does not cross the straight line closing it... */
  const arch = pathOf(
    "arch",
    [
      { x: 0, y: 0, handleOut: { x: 0, y: 20 } },
      { x: 30, y: 0, handleIn: { x: 30, y: 20 } },
    ],
    false
  );
  /** ...and one that does: it swings to both sides of that line. */
  const ess = pathOf(
    "ess",
    [
      { x: 0, y: 0, handleOut: { x: 10, y: 30 } },
      { x: 30, y: 0, handleIn: { x: 20, y: -30 } },
    ],
    false
  );

  beforeEach(() => {
    clearCrossingMemo();
  });

  it("finds the star, the bow tie, the figure eight and the S", () => {
    expect(pathCrossing(star)).toBe("crosses");
    expect(pathCrossing(bowTie)).toBe("crosses");
    expect(pathCrossing(eight)).toBe("crosses");
    expect(pathCrossing(ess)).toBe("crosses");
  });

  it("passes a pentagon, a circle of curves, an arch and a plain triangle", () => {
    expect(pathCrossing(pentagon)).toBe("clear");
    expect(pathCrossing(circle)).toBe("clear");
    expect(pathCrossing(arch)).toBe("clear");
    expect(
      pathCrossing(
        pathOf("tri", [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 0, y: 10 },
        ])
      )
    ).toBe("clear");
  });

  it("a file that repeats its first point as its last has not crossed itself", () => {
    const repeated = pathOf("rep", [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 0, y: 0 },
    ]);
    expect(pathCrossing(repeated)).toBe("clear");
  });

  it("nor has an open outline that ends where it began", () => {
    // The sampler drops the repeated point of a closed path only.
    const ring = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 0, y: 0 },
    ];
    expect(pathCrossing(pathOf("ring", ring, false))).toBe("clear");
  });

  it("the crossing ones get no tint and the note; the plain ones are tinted", () => {
    for (const mode of ["fill", "fillLine", "offsetFill"] as const) {
      const layer = { ...fill[0], mode };
      for (const crossed of [star, bowTie, eight, ess]) {
        expect(solidBurn(crossed, layer, "alone"), crossed.id).toEqual(NOTED);
        expect(solidBurn(crossed, layer, "apart"), crossed.id).toEqual(NOTED);
      }
      for (const plain of [pentagon, circle, arch]) {
        expect(solidBurn(plain, layer, "alone"), plain.id).toEqual(TINTED);
      }
    }
    expect(burnsAsOneArea(star, fill)).toBe(true);
    expect(burnsAsOneArea(pentagon, fill)).toBe(false);
    expect(burnsAsOneArea({ ...star, visible: false }, fill)).toBe(false);
    // In a group too, and on a line layer there is nothing to say.
    expect(burnsAsOneArea(buildGroupObject([star], "g", "G", 0), fill)).toBe(true);
    expect(burnsAsOneArea(star, [{ ...fill[0], mode: "line" }])).toBe(false);
  });

  it("a line layer never pays for the search", () => {
    solidBurn(star, { ...fill[0], mode: "line" }, "alone", "star");
    solidBurn(star, { ...fill[0], output: false }, "alone", "star");
    expect(crossingWork).toEqual({ searches: 0, pairs: 0 });
  });

  describe("cost, by count", () => {
    /** A comb: n teeth along x, closed underneath. It does not cross itself. */
    function comb(teeth: number, dx = 0, dy = 0): DesignObject {
      const points: Array<{ x: number; y: number }> = [];
      for (let k = 0; k <= teeth; k++) points.push({ x: dx + k, y: dy + (k % 2 === 0 ? 5 : 10) });
      points.push({ x: dx + teeth, y: dy }, { x: dx, y: dy });
      return pathOf("comb", points);
    }

    it("1,500 sides are searched in a few pairs each, not all against all", () => {
      const big = comb(1500);
      expect(pathCrossing(big)).toBe("clear");
      expect(crossingWork.searches).toBe(1);
      // All against all would be over a million pairs.
      expect(crossingWork.pairs).toBeLessThan(5 * 1503);
    });

    it("a tall comb costs the same as a flat one", () => {
      const flat = comb(1500);
      const tall = pathOf(
        "tall",
        (flat.points ?? []).map((p) => ({ x: p.y, y: p.x }))
      );
      expect(pathCrossing(tall)).toBe("clear");
      expect(crossingWork.pairs).toBeLessThan(5 * 1503);
    });

    it("is searched once per shape: redrawing or moving it searches nothing", () => {
      expect(solidBurn(comb(300), fill[0], "alone", "k")).toEqual(TINTED);
      expect(crossingWork.searches).toBe(1);
      const pairs = crossingWork.pairs;
      // Drawn again, then dragged about, as on every move of a drag.
      for (let step = 0; step < 50; step++) {
        expect(solidBurn(comb(300, step * 0.37, step * 1.13), fill[0], "alone", "k")).toEqual(
          TINTED
        );
      }
      expect(crossingWork).toEqual({ searches: 1, pairs });
      // A change of shape searches once more, and a different leaf has its own answer.
      const bent = comb(300);
      bent.points![4] = { x: 4, y: 30 };
      solidBurn(bent, fill[0], "alone", "k");
      expect(crossingWork.searches).toBe(2);
      solidBurn(star, fill[0], "alone", "other");
      expect(crossingWork.searches).toBe(3);
      expect(solidBurn(comb(300), fill[0], "alone", "k")).toEqual(TINTED);
      expect(crossingWork.searches).toBe(4);
    });

    it("a kept answer is not handed to a shape that only looks alike", () => {
      expect(solidBurn(pentagon, fill[0], "alone", "same-key")).toEqual(TINTED);
      // Same key, same five points, another order.
      expect(solidBurn({ ...star, id: "pentagon" }, fill[0], "alone", "same-key")).toEqual(NOTED);
    });

    it(`above ${MAX_CROSSING_ANCHORS} points nothing is searched: no tint, and the note`, () => {
      const huge = comb(MAX_CROSSING_ANCHORS);
      expect(huge.points!.length).toBeGreaterThan(MAX_CROSSING_ANCHORS);
      expect(pathCrossing(huge)).toBe("unknown");
      expect(crossingWork).toEqual({ searches: 0, pairs: 0 });
      expect(solidBurn(huge, fill[0], "alone")).toEqual(NOTED);
      expect(burnsAsOneArea(huge, fill)).toBe(true);
      // One point under the limit is searched and tinted.
      const under = comb(MAX_CROSSING_ANCHORS - 3);
      expect(under.points!.length).toBe(MAX_CROSSING_ANCHORS);
      expect(solidBurn(under, fill[0], "alone")).toEqual(TINTED);
    });

    it("a search that runs past its pair limit stops and answers unknown, never a guess", () => {
      // A tight slanted hatch: 1,500 long strokes zigzagging between two
      // lines, closed round the outside. No stroke crosses another, but nearly
      // every one overlaps nearly every other whichever way the sweep runs.
      const points: Array<{ x: number; y: number }> = [];
      for (let k = 0; k < 750; k++) {
        points.push({ x: 0.2 * k, y: 0 }, { x: 100.1 + 0.2 * k, y: 100 });
      }
      points.push({ x: 300, y: 100 }, { x: 300, y: -10 }, { x: -1, y: -10 });
      const hatch = pathOf("hatch", points);
      expect(pathCrossing(hatch)).toBe("unknown");
      expect(crossingWork).toEqual({ searches: 1, pairs: MAX_CROSSING_PAIRS + 1 });
      expect(solidBurn(hatch, fill[0], "alone")).toEqual(NOTED);
      expect(burnsAsOneArea(hatch, fill)).toBe(true);
    });
  });
});
