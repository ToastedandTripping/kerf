/**
 * Whole-design operations behind Flip, Rotate 90 and the arrays.
 *
 * Pure and store-free, like the rest of lib/geometry. Every answer is about the
 * shapes as they are drawn and cut, which is what composeGroupChild produces.
 * That composition is not touched here: saved projects generate as before.
 */
import type { DesignObject } from "../../app/types";
import {
  composedLeaves,
  computeAABB,
  movePartial,
  pointsBBox,
  pointsPartial,
  rotatePathPoint,
} from "./index";

export type MirrorAxis = "horizontal" | "vertical";

function normalizeDegrees(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function isPointsBearing(obj: DesignObject): boolean {
  return (obj.type === "path" || obj.type === "line") && !!obj.points && obj.points.length > 0;
}

/**
 * The box around every part of a selection, at each part's true reach: a turned
 * part inside a group counts as drawn, whatever the group's own box says.
 * A single part returns its own box exactly, with no rounding from x + w - x.
 */
export function selectionBounds(objs: ReadonlyArray<DesignObject>): {
  x: number;
  y: number;
  w: number;
  h: number;
} {
  // A group with no parts has only its own box to offer.
  const boxes = objs.flatMap((o) => {
    const leaves = composedLeaves(o);
    return leaves.length > 0 ? leaves.map((l) => computeAABB(l.obj)) : [computeAABB(o)];
  });
  if (boxes.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  if (boxes.length === 1) return boxes[0];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * Mirror an object across the line x = at (horizontal) or y = at (vertical).
 *
 * Reflecting a shape turned by r about its centre gives the reflected shape
 * turned by -r about the reflected centre, so the rotation changes sign.
 * Images and text toggle their flag, which the engine and the text layout apply
 * before the turn. A group mirrors its children in its own frame, across the
 * middle of its box, which is what it turns about. Its own flag is not used.
 */
export function mirrorAbout(obj: DesignObject, axis: MirrorAxis, at: number): DesignObject {
  const t = obj.transform;
  const horizontal = axis === "horizontal";
  const rotation = normalizeDegrees(-(t.rotation || 0));

  if (isPointsBearing(obj)) {
    const flip = (p: { x: number; y: number }) =>
      horizontal ? { x: 2 * at - p.x, y: p.y } : { x: p.x, y: 2 * at - p.y };
    const points = obj.points!.map((p) => ({
      ...p,
      ...flip(p),
      handleIn: p.handleIn ? flip(p.handleIn) : undefined,
      handleOut: p.handleOut ? flip(p.handleOut) : undefined,
    }));
    const partial = pointsPartial(obj, points);
    // The points carry the mirror, so a flag left on a path must not remain.
    return { ...obj, points, transform: { ...partial.transform, rotation, scaleX: 1, scaleY: 1 } };
  }

  const transform = {
    ...t,
    x: horizontal ? 2 * at - t.x - t.width : t.x,
    y: horizontal ? t.y : 2 * at - t.y - t.height,
    rotation,
  };

  if (obj.type === "group") {
    const middle = (horizontal ? t.width : t.height) / 2;
    return {
      ...obj,
      transform,
      children: obj.children?.map((c) => mirrorAbout(c, axis, middle)),
    };
  }

  if (horizontal) transform.scaleX = (t.scaleX ?? 1) * -1;
  else transform.scaleY = (t.scaleY ?? 1) * -1;
  return { ...obj, transform };
}

/** Turn an object about a point: its centre travels round, its angle adds up. */
export function rotateAbout(obj: DesignObject, cx: number, cy: number, deg: number): DesignObject {
  const t = obj.transform;
  const centre = { x: t.x + t.width / 2, y: t.y + t.height / 2 };
  const to = rotatePathPoint(centre, cx, cy, deg);
  const moved = movePartial(obj, t.x + (to.x - centre.x), t.y + (to.y - centre.y));
  return {
    ...obj,
    ...moved,
    transform: { ...moved.transform, rotation: normalizeDegrees((t.rotation || 0) + deg) },
  };
}

/**
 * Store each turned path inside a group as the outline it is drawn with now,
 * rotation 0. Nothing moves.
 *
 * composeGroupChild turns a path's points with the group, then turns the path
 * about the centre of its NEW box, and that centre shifts except at quarter
 * turns. With no turn left on the paths, the group turns as one rigid piece.
 */
export function bakeTurnedChildren(group: DesignObject): DesignObject {
  return group.type === "group" ? bakeUnder(group, 0) : group;
}

/** `parentDeg` is the turn of everything above obj, added up. */
function bakeUnder(obj: DesignObject, parentDeg: number): DesignObject {
  if (obj.type === "group") {
    const deg = parentDeg + (obj.transform.rotation || 0);
    return { ...obj, children: obj.children?.map((c) => bakeUnder(c, deg)) };
  }
  const own = obj.transform.rotation || 0;
  if (own === 0 || !isPointsBearing(obj)) return obj;
  // The pivot is the middle of the box around the points as the parents turn
  // them, brought back into the frame the points are stored in.
  const bb = pointsBBox(obj.points!.map((p) => rotatePathPoint(p, 0, 0, parentDeg)));
  const pivot = rotatePathPoint(
    { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 },
    0,
    0,
    -parentDeg
  );
  const points = obj.points!.map((p) => ({ ...p, ...rotatePathPoint(p, pivot.x, pivot.y, own) }));
  const partial = pointsPartial(obj, points);
  return { ...obj, points, transform: { ...partial.transform, rotation: 0 } };
}
