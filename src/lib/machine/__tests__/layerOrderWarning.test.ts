/**
 * The console warning about a layer order that may free a part too soon.
 * Words only: the order that is sent is covered in gcodeGen.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { selectGenerationInputs } from "../../../app/store/generationInputs";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { DesignObject, Layer } from "../../../app/types";
import { generateGcode } from "../gcodeGen";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

const ENGRAVE: Layer = { ...DEFAULT_LAYERS[0], index: 0, name: "Engrave", mode: "fill" };
const SCORE: Layer = { ...DEFAULT_LAYERS[1], index: 1, name: "Score", mode: "line" };
const CUT: Layer = { ...DEFAULT_LAYERS[2], index: 2, name: "Cut", mode: "line" };
const BADGE: Layer = { ...DEFAULT_LAYERS[0], index: 3, name: "Badge", mode: "fillLine" };

type Box = [x: number, y: number, width: number, height: number];

function shape(
  type: DesignObject["type"],
  layer: Layer,
  [x, y, width, height]: Box,
  extra: Partial<DesignObject> = {},
  rotation = 0
): DesignObject {
  return {
    id: `${type}-${layer.name}-${x}-${y}`,
    type,
    name: type,
    transform: { x, y, width, height, rotation, scaleX: 1, scaleY: 1 },
    layerIndex: layer.index,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#000000",
    strokeWidth: 1,
    opacity: 1,
    ...extra,
  };
}

const rect = (layer: Layer, box: Box, rotation = 0) => shape("rectangle", layer, box, {}, rotation);
const picture = (layer: Layer, box: Box) =>
  shape("image", layer, box, { imageData: "data:image/png;base64,AA==" });
const group = (box: Box, children: DesignObject[]) => shape("group", ENGRAVE, box, { children });
const line = (layer: Layer, x1: number, y1: number, x2: number, y2: number) =>
  shape("path", layer, [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)], {
    points: [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ],
    closed: false,
  });

/** Every order warning the console gets for these layers, first layer first. */
async function orderWarnings(layers: Layer[], objects: DesignObject[]): Promise<string[]> {
  const lines: string[] = [];
  await generateGcode(
    { ...selectGenerationInputs(useStore.getState()), objects, layers, grblLaserMode: true },
    (msg, level) => {
      if (level === "warning" && /fires before an Engrave|runs before layer/.test(msg)) {
        lines.push(msg);
      }
    }
  );
  return lines;
}

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue({
    gcode: "",
    moves: [],
    totalDistance: 0,
    cutDistance: 0,
    travelDistance: 0,
    estimatedTimeSecs: 0,
    lineCount: 1,
  });
});

describe("a picture after a cut", () => {
  it("warns when the picture is inside a group", async () => {
    const got = await orderWarnings(
      [CUT, ENGRAVE],
      [group([0, 0, 50, 50], [rect(CUT, [0, 0, 50, 50]), picture(ENGRAVE, [10, 10, 20, 20])])]
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("fires before an Engrave");
  });

  it("warns when the grouped picture is on a line layer", async () => {
    const got = await orderWarnings(
      [CUT, SCORE],
      [group([0, 0, 50, 50], [rect(CUT, [0, 0, 50, 50]), picture(SCORE, [10, 10, 20, 20])])]
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("fires before an Engrave");
  });
});

describe("a line layer before a line layer", () => {
  it("warns once, with both names, for a scored line inside a cut square", async () => {
    const got = await orderWarnings(
      [CUT, SCORE],
      [
        rect(CUT, [0, 0, 50, 50]),
        line(SCORE, 10, 10, 40, 40),
        line(SCORE, 10, 40, 40, 10),
        rect(SCORE, [20, 20, 5, 5]),
      ]
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toContain('layer "Cut" runs before layer "Score"');
    expect(got[0]).toContain('Drag "Score" above "Cut"');
  });

  it("warns for a fold line that runs from edge to edge", async () => {
    const got = await orderWarnings(
      [CUT, SCORE],
      [rect(CUT, [0, 0, 50, 50]), line(SCORE, 0, 25, 50, 25)]
    );
    expect(got).toHaveLength(1);
  });

  it("places a turned outline where it is cut", async () => {
    // A 40 by 10 bar stood on end. The line is inside it only once it is turned.
    const mark = line(SCORE, 20, -8, 20, 18);
    expect(await orderWarnings([CUT, SCORE], [rect(CUT, [0, 0, 40, 10], 90), mark])).toHaveLength(
      1
    );
    expect(await orderWarnings([CUT, SCORE], [rect(CUT, [0, 0, 40, 10]), mark])).toEqual([]);
  });

  it.each<[string, Layer[], DesignObject[]]>([
    [
      "Score before Cut around it",
      [SCORE, CUT],
      [line(SCORE, 10, 10, 40, 40), rect(CUT, [0, 0, 50, 50])],
    ],
    [
      "a score beside the cut part",
      [CUT, SCORE],
      [rect(CUT, [0, 0, 50, 50]), line(SCORE, 60, 10, 90, 40)],
    ],
    [
      "a score that crosses the cut",
      [CUT, SCORE],
      [rect(CUT, [0, 0, 50, 50]), line(SCORE, 40, 25, 70, 25)],
    ],
    [
      "a score in the corner a cut circle leaves out",
      [CUT, SCORE],
      [shape("ellipse", CUT, [0, 0, 50, 50]), line(SCORE, 1, 1, 4, 4)],
    ],
    [
      "the same square on both layers",
      [CUT, SCORE],
      [rect(CUT, [0, 0, 50, 50]), rect(SCORE, [0, 0, 50, 50])],
    ],
    [
      "a score inside a cut line that is not closed",
      [CUT, SCORE],
      [
        shape("path", CUT, [0, 0, 50, 50], {
          points: [
            { x: 0, y: 0 },
            { x: 50, y: 0 },
            { x: 50, y: 50 },
            { x: 0, y: 50 },
          ],
          closed: false,
        }),
        line(SCORE, 20, 20, 30, 30),
      ],
    ],
    [
      "a cut layer with its output off",
      [{ ...CUT, output: false }, SCORE],
      [rect(CUT, [0, 0, 50, 50]), line(SCORE, 10, 10, 40, 40)],
    ],
  ])("says nothing for %s", async (_, layers, objects) => {
    expect(await orderWarnings(layers, objects)).toEqual([]);
  });
});

describe("a Fill + Line outline before another layer", () => {
  it("warns when a later fill lies inside it", async () => {
    const got = await orderWarnings(
      [BADGE, ENGRAVE],
      [rect(BADGE, [0, 0, 50, 50]), rect(ENGRAVE, [10, 10, 10, 10])]
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toContain('layer "Badge" runs before layer "Engrave"');
    expect(got[0]).toContain('Drag "Engrave" above "Badge"');
  });

  it("says nothing when the later cut goes round it", async () => {
    const got = await orderWarnings(
      [BADGE, CUT],
      [rect(BADGE, [10, 10, 10, 10]), rect(CUT, [0, 0, 50, 50])]
    );
    expect(got).toEqual([]);
  });
});

describe("two layers that would warn in either order", () => {
  // A cut outline round a scored border, with a cut hanging hole inside the border.
  const sign = [
    rect(CUT, [0, 0, 60, 60]),
    rect(SCORE, [5, 5, 40, 40]),
    shape("ellipse", CUT, [20, 10, 5, 5]),
  ];

  it.each<[string, Layer[]]>([
    ["Score before Cut", [SCORE, CUT]],
    ["Cut before Score", [CUT, SCORE]],
  ])("states the risk but never asks for the swap: %s", async (_, layers) => {
    const got = await orderWarnings(layers, sign);
    expect(got).toHaveLength(1);
    expect(got[0]).toContain(`layer "${layers[0].name}" runs before layer "${layers[1].name}"`);
    expect(got[0]).toContain("No order of these layers clears that");
    expect(got[0]).not.toContain("Drag");
  });

  it("goes quiet once the outer outline has a layer of its own that runs last", async () => {
    const outer: Layer = { ...CUT, index: 4, name: "Outline" };
    const split = [rect(outer, [0, 0, 60, 60]), ...sign.slice(1)];
    expect(await orderWarnings([CUT, SCORE, outer], split)).toEqual([]);
  });

  describe("a Fill + Line badge with a cut hole in it", () => {
    const hole = shape("ellipse", CUT, [20, 20, 5, 5]);
    const badge = [rect(BADGE, [0, 0, 50, 50]), hole];

    it.each<[string, Layer[]]>([
      ["badge first", [BADGE, CUT]],
      ["hole first", [CUT, BADGE]],
    ])("gets the same advice in either order: %s", async (_, layers) => {
      const got = await orderWarnings(layers, badge);
      expect(got).toHaveLength(1);
      expect(got[0]).toContain(`layer "${layers[0].name}" runs before layer "${layers[1].name}"`);
      expect(got[0]).toContain("a separate Line layer that runs after them");
      expect(got[0]).toContain("set that layer to Fill");
      expect(got[0]).not.toContain("Drag");
    });

    it("goes quiet once that advice is followed", async () => {
      const filled: Layer = { ...BADGE, mode: "fill" };
      const outline: Layer = { ...CUT, index: 4, name: "Outline" };
      const split = [...badge, rect(outline, [0, 0, 50, 50])];
      expect(await orderWarnings([filled, CUT, outline], split)).toEqual([]);
    });

    it("names the layer to drag when another engraving can be cleared", async () => {
      const got = await orderWarnings(
        [CUT, BADGE, ENGRAVE],
        [...badge, rect(ENGRAVE, [100, 0, 10, 10])]
      );
      expect(got).toHaveLength(2);
      expect(got[0]).toContain('Drag "Engrave" above "Cut"');
      expect(got[1]).toContain('layer "Cut" runs before layer "Badge"');
      expect(got[1]).not.toContain("Drag");
    });
  });

  it.each([
    [0, 1, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ])("never asks for a drag among three layers in a ring: %i, %i, %i", async (...order) => {
    // Each has an outline round a shape on the next, and no two round each other.
    const ring = ["One", "Two", "Three"].map((name, i): Layer => ({ ...CUT, index: 10 + i, name }));
    const objects = ring.flatMap((layer, i) => [
      rect(layer, [i * 100, 0, 30, 30]),
      rect(ring[(i + 1) % 3], [i * 100 + 10, 10, 5, 5]),
    ]);
    const layers = order.map((i) => ring[i]);
    const got = await orderWarnings(layers, objects);
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("No order of these layers clears that");
    for (const { name } of ring) expect(got[0]).toContain(`"${name}"`);
    expect(got[0]).not.toContain("Drag");
  });

  it("does not hide another layer that dragging does clear", async () => {
    const fold: Layer = { ...SCORE, index: 4, name: "Fold" };
    const got = await orderWarnings([SCORE, CUT, fold], [...sign, line(fold, 5, 55, 55, 55)]);
    expect(got).toHaveLength(2);
    expect(got[0]).toContain('Drag "Fold" above "Cut"');
    expect(got[1]).toContain('layer "Score" runs before layer "Cut"');
  });
});
