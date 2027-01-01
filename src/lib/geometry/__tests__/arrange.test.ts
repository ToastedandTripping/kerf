/**
 * The pure operations behind Flip, Rotate 90 and the arrays, on the cases the
 * commands cannot show. The commands themselves are checked against plain
 * arithmetic in src/app/store/__tests__/arrangeCommands.test.ts.
 */
import { describe, it, expect } from "vitest";
import type { DesignObject, PathPoint } from "../../../app/types";
import { buildGroupObject, composedLeaves, pathPointsToWorld, pointsBBox } from "../index";
import { bakeTurnedChildren, mirrorAbout, rotateAbout, selectionBounds } from "../arrange";

const base = {
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
};

function path(id: string, points: PathPoint[], rotation = 0): DesignObject {
  return {
    ...base,
    id,
    name: id,
    type: "path",
    closed: true,
    points,
    transform: { ...pointsBBox(points), rotation, scaleX: 1, scaleY: 1 },
  };
}

function group(id: string, children: DesignObject[], rotation = 0): DesignObject {
  const g = buildGroupObject(children, id, id, 0);
  return { ...g, transform: { ...g.transform, rotation } };
}

const triangle = (id: string, x: number, y: number, rotation = 0) =>
  path(
    id,
    [
      { x, y, handleOut: { x: x + 9, y: y - 4 } },
      { x: x + 30, y, handleIn: { x: x + 21, y: y - 2 } },
      { x: x + 8, y: y + 12 },
    ],
    rotation
  );

/** Anchors and handles of every leaf as drawn. */
const drawn = (obj: DesignObject) =>
  composedLeaves(obj)
    .flatMap((l) => pathPointsToWorld(l.obj))
    .flatMap((p) => [p, p.handleIn, p.handleOut])
    .filter((p): p is { x: number; y: number } => !!p);

describe("bakeTurnedChildren", () => {
  it.each([0, 25])("moves nothing, with the group turned %s degrees", (deg) => {
    const inner = group("inner", [triangle("t2", 50, 10, 40), triangle("t3", 90, 0)], 15);
    const g = group("g", [triangle("t1", 0, 0, 30), inner], deg);
    const baked = bakeTurnedChildren(g);

    const before = drawn(g);
    const after = drawn(baked);
    expect(after).toHaveLength(before.length);
    before.forEach((p, i) => {
      expect(after[i].x).toBeCloseTo(p.x, 6);
      expect(after[i].y).toBeCloseTo(p.y, 6);
    });
    for (const leaf of composedLeaves(baked)) expect(leaf.obj.transform.rotation).toBe(0);
  });

  it("leaves a single object alone", () => {
    const t = triangle("t", 0, 0, 30);
    expect(bakeTurnedChildren(t)).toBe(t);
  });
});

describe("selectionBounds", () => {
  it("measures the parts, not a group box that no longer fits them", () => {
    const g = group("g", [triangle("t", 10, 20)]);
    const stretched = { ...g, transform: { ...g.transform, width: 300, height: 200 } };
    expect(selectionBounds([stretched])).toEqual({ x: 10, y: 20, w: 30, h: 12 });
  });

  it("gives a single object its own box, digit for digit", () => {
    const o = triangle("t", 0, 0);
    const rect: DesignObject = {
      ...o,
      type: "rectangle",
      points: undefined,
      transform: { ...o.transform, x: 0.1, y: 0.1, width: 0.2, height: 0.7 },
    };
    expect(selectionBounds([rect])).toEqual({ x: 0.1, y: 0.1, w: 0.2, h: 0.7 });
  });
});

describe("objects with nothing in them", () => {
  it("an empty group and a path with no points come through without NaN", () => {
    const empty: DesignObject = { ...group("g", [triangle("t", 0, 0)]), children: [] };
    const noPoints: DesignObject = { ...triangle("p", 0, 0), points: [] };
    for (const o of [empty, noPoints]) {
      const { x, y, width, height } = o.transform;
      expect(mirrorAbout(o, "horizontal", x + width / 2).transform).toMatchObject({ x, y });
      expect(mirrorAbout(o, "horizontal", x + width / 2).transform.rotation).toBe(0);
      expect(rotateAbout(o, x + width / 2, y + height / 2, 90).transform).toMatchObject({
        x,
        y,
        rotation: 90,
      });
      expect(selectionBounds([o])).toEqual({ x, y, w: width, h: height });
    }
    expect(mirrorAbout(empty, "vertical", 0).children).toEqual([]);
  });
});
