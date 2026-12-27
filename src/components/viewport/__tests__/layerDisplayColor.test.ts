/**
 * Canvas B10: what colour and line weight a shape is drawn in.
 *
 * Both positions of the switch are tested, whichever one ships. Nothing here
 * may write to an object: the file colour is what SVG export sends out.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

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
  SHARED_BURN_NOTE,
  burnGroupKey,
  burnGrouping,
  burnLayer,
  burnsAsOneArea,
  curveLeavesAnchorBox,
  layerDisplayColor,
  layerDisplayTextColor,
  layersByIndex,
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

    it("sharp and turned burns as drawn on Fill and Line and on offset fill", () => {
      const turned = rect({ transform: { ...shape().transform, rotation: 30 } });
      expect(solidBurn(turned, FILL_LINE, "alone")).toEqual(SHAPE);
      expect(solidBurn(turned, OFFSET, "alone")).toEqual(SHAPE);
    });

    it("sharp and turned a quarter on Fill burns the box of the unturned rectangle", () => {
      // 30 x 40 at (10, 20), centre (25, 40). Turned 90 degrees the engine
      // scans a 40 x 30 box about that centre and then turns it by 90.
      const turned = rect({ transform: { ...shape().transform, rotation: 90 } });
      const burn = solidBurn(turned, FILL, "alone");
      expect(burn.kind).toBe("box");
      if (burn.kind !== "box") return;
      expect(burn.x).toBeCloseTo(5, 9);
      expect(burn.y).toBeCloseTo(25, 9);
      expect(burn.width).toBeCloseTo(40, 9);
      expect(burn.height).toBeCloseTo(30, 9);
    });

    it("sharp and turned 45 degrees on Fill burns a box larger than the rectangle", () => {
      const turned = rect({ transform: { ...shape().transform, rotation: 45 } });
      const burn = solidBurn(turned, FILL, "alone");
      expect(burn.kind).toBe("box");
      if (burn.kind !== "box") return;
      // (30 + 40) / sqrt(2) on each side, about the same centre.
      const side = 70 / Math.SQRT2;
      expect(burn.width).toBeCloseTo(side, 9);
      expect(burn.height).toBeCloseTo(side, 9);
      expect(burn.x + burn.width / 2).toBeCloseTo(25, 9);
      expect(burn.y + burn.height / 2).toBeCloseTo(40, 9);
    });

    it("a turn the engine ignores (under 0.001 degrees) is level", () => {
      const barely = rect({ transform: { ...shape().transform, rotation: 0.0005 } });
      expect(solidBurn(barely, FILL, "alone")).toEqual(SHAPE);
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

    it("turned inside a group is burned unturned, so it is not tinted; a circle is", () => {
      const turned = ellipse({ transform: { ...shape().transform, rotation: 30 } });
      expect(solidBurn(turned, FILL, "apart")).toEqual(NONE);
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
      // With a scan angle the burn is turned, so the plain sentence is not claimed.
      const angled = groupLayers.map((l) => (l.index === 0 ? { ...l, scanAngle: 45 } : l));
      expect(burnsAsOneArea(letterO, angled)).toBe(false);
    });
  });

  describe("a curve that leaves its anchor box", () => {
    // A pill: 30 x 40 box, the right end rounded out past x = 40.
    const pill = (bulge: number) =>
      triangle({
        points: [
          { x: 10, y: 20 },
          { x: 40, y: 20, handleOut: { x: 40 + bulge, y: 30 } },
          { x: 40, y: 60, handleIn: { x: 40 + bulge, y: 50 } },
          { x: 10, y: 60 },
        ],
      });

    it("is found from the curve itself, not from its handles", () => {
      // Both handles 8 mm out: the curve peaks 0.75 * 8 = 6 mm outside.
      expect(curveLeavesAnchorBox(pill(8))).toBe(true);
      // Handles 0.12 mm out: the curve peaks 0.09 mm outside, within tolerance.
      expect(curveLeavesAnchorBox(pill(0.12))).toBe(false);
      expect(curveLeavesAnchorBox(pill(0))).toBe(false);
      expect(curveLeavesAnchorBox(triangle())).toBe(false);
    });

    it("counts the closing curve of a closed path", () => {
      const closing = triangle({
        points: [
          { x: 10, y: 20, handleIn: { x: 2, y: 30 } },
          { x: 40, y: 20 },
          { x: 40, y: 60 },
          { x: 10, y: 60, handleOut: { x: 2, y: 50 } },
        ],
      });
      expect(curveLeavesAnchorBox(closing)).toBe(true);
      expect(curveLeavesAnchorBox({ ...closing, closed: false })).toBe(false);
    });

    it("is not tinted on a scanned fill, alone or in a group; offset fill alone follows it", () => {
      expect(solidBurn(pill(8), FILL, "alone")).toEqual(NONE);
      expect(solidBurn(pill(8), FILL_LINE, "alone")).toEqual(NONE);
      expect(solidBurn(pill(8), FILL, "apart")).toEqual(NONE);
      expect(solidBurn(pill(8), OFFSET, "apart")).toEqual(NONE);
      expect(solidBurn(pill(8), OFFSET, "alone")).toEqual(SHAPE);
      expect(solidBurn(pill(0.12), FILL, "alone")).toEqual(SHAPE);
    });

    it("two level points joined by a curve have a box of no height, and are not tinted", () => {
      const level = shape({
        type: "path",
        transform: { x: 10, y: 20, width: 30, height: 0, rotation: 0, scaleX: 1, scaleY: 1 },
        points: [
          { x: 10, y: 20, handleOut: { x: 20, y: 40 } },
          { x: 40, y: 20, handleIn: { x: 30, y: 40 } },
        ],
        closed: false,
      });
      expect(solidBurn(level, FILL, "alone")).toEqual(NONE);
    });
  });

  describe("a turned scan", () => {
    const ANGLED = layer("fill", { scanAngle: 45 });
    const STEPPED = layer("fill", { angleIncrement: 30, passes: 2 });

    it("turns what a scanned fill burns, so nothing scanned is tinted", () => {
      for (const mode of [ANGLED, STEPPED, layer("fillLine", { scanAngle: 45 })]) {
        expect(solidBurn(rect(), mode, "alone")).toEqual(NONE);
        expect(solidBurn(rect({ cornerRadius: 2 }), mode, "alone")).toEqual(NONE);
        expect(solidBurn(ellipse(), mode, "alone")).toEqual(NONE);
        expect(solidBurn(triangle(), mode, "alone")).toEqual(NONE);
        expect(solidBurn(triangle(), mode, "apart")).toEqual(NONE);
      }
    });

    it("a step per pass does nothing with one pass", () => {
      const onePass = layer("fill", { angleIncrement: 30, passes: 1 });
      expect(solidBurn(triangle(), onePass, "alone")).toEqual(SHAPE);
    });

    it("offset fill does not scan: a shape on its own is still tinted", () => {
      const offset = layer("offsetFill", { scanAngle: 45 });
      expect(solidBurn(triangle(), offset, "alone")).toEqual(SHAPE);
      expect(solidBurn(rect(), offset, "alone")).toEqual(SHAPE);
      // In a group it is rastered, and the scan angle applies again.
      expect(solidBurn(triangle(), offset, "apart")).toEqual(NONE);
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
  /** Kinds whose burn the canvas knowingly does not draw, though the generator
   *  asks for a fill: the engine burns something other than the drawn shape. */
  const KNOWN_UNTINTED = new Set(["grouped|ellipse, turned"]);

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
      const area = c.paths.some((path) => path.points.length >= 3);
      return c.layer.mode === "maskFill" ? area && c.width > 0 && c.height > 0 : area;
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
        const tinted = tintOf(group, layers).get("one");
        if (KNOWN_UNTINTED.has(`grouped|${name}`) && mode !== "line") {
          expect(asked, "the generator still asks for it").toBe(true);
          expect(tinted, "and the canvas knowingly leaves it untinted").toBe(false);
        } else {
          expect(tinted, "tinted").toBe(asked);
        }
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
