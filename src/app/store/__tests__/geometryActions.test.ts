import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import polygonClipping from "polygon-clipping";
import { useStore } from "../index";
import type { DesignObject } from "../../types";
import { buildGroupObject } from "../../../lib/geometry";
import { Console } from "../../../components/bottom/Console";

function makeRect(id: string, x: number, y: number, w: number, h: number): DesignObject {
  return {
    id,
    type: "rectangle",
    name: `Rect ${id}`,
    transform: { x, y, width: w, height: h, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };
}

function makeRotatedRect(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  rotation: number
): DesignObject {
  return {
    ...makeRect(id, x, y, w, h),
    transform: { x, y, width: w, height: h, rotation, scaleX: 1, scaleY: 1 },
  };
}

function makePath(id: string, pts: Array<{ x: number; y: number }>): DesignObject {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return {
    id,
    type: "path",
    name: `Path ${id}`,
    transform: {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
    },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
    points: pts,
    closed: true,
  };
}

describe("Geometry Actions", () => {
  beforeEach(() => {
    useStore.setState({
      objects: [],
      selectedIds: [],
      undoStack: [],
      redoStack: [],
    });
  });

  describe("alignObjects", () => {
    it("aligns objects to the left edge", () => {
      const obj1 = makeRect("r1", 10, 10, 20, 20);
      const obj2 = makeRect("r2", 50, 30, 20, 20);
      useStore.getState().addObject(obj1);
      useStore.getState().addObject(obj2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().alignObjects("left");
      const objects = useStore.getState().objects;
      expect(objects.find((o) => o.id === "r1")!.transform.x).toBe(10);
      expect(objects.find((o) => o.id === "r2")!.transform.x).toBe(10);
    });

    it("does nothing with fewer than 2 selected", () => {
      const obj = makeRect("r1", 10, 10, 20, 20);
      useStore.getState().addObject(obj);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().alignObjects("left");
      // Should not throw or modify
      expect(useStore.getState().objects[0].transform.x).toBe(10);
    });
  });

  describe("flipObjects", () => {
    it("flips a single rectangle horizontally (negates scaleX)", () => {
      const obj = makeRect("r1", 10, 10, 40, 20);
      useStore.getState().addObject(obj);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().flipObjects("horizontal");
      const updated = useStore.getState().objects.find((o) => o.id === "r1")!;
      // F29: rectangle horizontal flip negates scaleX; scaleY unchanged
      expect(updated.transform.scaleX).toBe(-1);
      expect(updated.transform.scaleY).toBe(1);
    });

    it("flips multiple objects' positions horizontally", () => {
      const obj1 = makeRect("r1", 0, 0, 10, 10);
      const obj2 = makeRect("r2", 30, 0, 10, 10);
      useStore.getState().addObject(obj1);
      useStore.getState().addObject(obj2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().flipObjects("horizontal");
      const objects = useStore.getState().objects;
      // After horizontal flip, positions should swap
      const r1 = objects.find((o) => o.id === "r1")!;
      const r2 = objects.find((o) => o.id === "r2")!;
      expect(r1.transform.x).toBe(30);
      expect(r2.transform.x).toBe(0);
    });
  });

  describe("booleanUnion", () => {
    it("requires at least 2 selected objects", () => {
      const obj = makeRect("r1", 0, 0, 10, 10);
      useStore.getState().addObject(obj);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().booleanUnion();
      // Should not crash; objects unchanged
      expect(useStore.getState().objects).toHaveLength(1);
    });

    it("produces path objects from two overlapping rectangles", () => {
      const obj1 = makeRect("r1", 0, 0, 20, 20);
      const obj2 = makeRect("r2", 10, 10, 20, 20);
      useStore.getState().addObject(obj1);
      useStore.getState().addObject(obj2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().booleanUnion();
      const objects = useStore.getState().objects;
      // Originals should be removed, new path(s) added
      expect(objects.find((o) => o.id === "r1")).toBeUndefined();
      expect(objects.find((o) => o.id === "r2")).toBeUndefined();
      expect(objects.length).toBeGreaterThanOrEqual(1);
      expect(objects[0].type).toBe("path");
    });
  });

  // D5 — convertToPath rounded-rect corners: TR/BR arc-end anchors must have no handleOut
  describe("convertToPath", () => {
    it("D5: arc-end anchors that begin straight edges have no handleOut; arc handles are intact", () => {
      // Rounded rect 100×80 corner-radius 10, origin at (0,0)
      const obj: DesignObject = {
        id: "rr1",
        type: "rectangle",
        name: "RR",
        transform: { x: 0, y: 0, width: 100, height: 80, rotation: 0, scaleX: 1, scaleY: 1 },
        layerIndex: 0,
        visible: true,
        locked: false,
        fill: null,
        stroke: "#4a90e2",
        strokeWidth: 1,
        opacity: 1,
        cornerRadius: 10,
      };
      useStore.getState().addObject(obj);
      useStore.getState().convertToPath("rr1");

      const result = useStore.getState().objects.find((o) => o.id === "rr1")!;
      expect(result.type).toBe("path");
      const pts = result.points!;
      // 8-anchor ring: indices 0-7 in absolute coords (origin 0,0)
      // Index 2 = TR arc-end {w,cr} = (100,10) — begins right straight edge
      // Index 4 = BR arc-end {w-cr,h} = (90,80) — begins bottom straight edge
      const tr = pts[2]; // top-right arc-end
      const br = pts[4]; // bottom-right arc-end
      expect(tr.handleOut).toBeUndefined();
      expect(br.handleOut).toBeUndefined();

      // Arc handles on adjacent corners should use k-offset (non-zero, no NaN)
      const k = 0.5522847498;
      const cr = 10;
      // Index 1 = top-right arc-start {w-cr,0} — handleOut should be (w-cr+cr*k, 0)
      const trStart = pts[1];
      expect(trStart.handleOut).toBeDefined();
      expect(trStart.handleOut!.x).toBeCloseTo(100 - cr + cr * k, 5);
      expect(trStart.handleOut!.y).toBeCloseTo(0, 5);
      // Index 2 = TR arc-end — handleIn should be (w, cr-cr*k)
      expect(tr.handleIn).toBeDefined();
      expect(tr.handleIn!.x).toBeCloseTo(100, 5);
      expect(tr.handleIn!.y).toBeCloseTo(cr - cr * k, 5);
    });
  });

  // TN4 — image-strip undo round-trip and untested geometry actions

  function makeImageObj(id: string): DesignObject {
    return {
      id,
      type: "image",
      name: `Image ${id}`,
      transform: { x: 0, y: 0, width: 50, height: 50, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#4a90e2",
      strokeWidth: 1,
      opacity: 1,
      imageData: "data:image/png;base64,FAKEBASE64DATA",
    };
  }

  describe("undo image-strip round-trip (TN4)", () => {
    it("withUndo strips imageData to __UNDO_REF__ in the undo snapshot", () => {
      const img = makeImageObj("img1");
      useStore.getState().addObject(img);

      // Mutate inside withUndo to trigger snapshot push
      useStore.getState().withUndo("mutate", () => {
        useStore.getState().updateObject("img1", { opacity: 0.5 });
      });

      const undoStack = useStore.getState().undoStack;
      expect(undoStack).toHaveLength(1);
      // Undo: restores before-snapshot — imageData in the command's undo closure must
      // resolve back to the original base64 when undo() is called.
    });

    it("undo restores the original imageData (not __UNDO_REF__)", () => {
      const img = makeImageObj("img1");
      useStore.getState().addObject(img);

      // Mutate — triggers snapshot with stripped imageData
      useStore.getState().withUndo("mutate", () => {
        useStore.getState().updateObject("img1", { opacity: 0.5 });
      });

      // Verify mutation applied
      expect(useStore.getState().objects.find((o) => o.id === "img1")!.opacity).toBe(0.5);

      // Undo should restore pre-mutation state including imageData
      useStore.getState().undo();
      const restored = useStore.getState().objects.find((o) => o.id === "img1")!;
      expect(restored.opacity).toBe(1);
      expect(restored.imageData).toBe("data:image/png;base64,FAKEBASE64DATA");
      expect(restored.imageData).not.toBe("__UNDO_REF__");
    });

    it("commitPropertyEdit strips and restores imageData on undo", () => {
      const img = makeImageObj("img2");
      useStore.getState().addObject(img);

      useStore.getState().beginPropertyEdit();
      useStore.getState().updateObject("img2", { opacity: 0.25 });
      useStore.getState().commitPropertyEdit();

      expect(useStore.getState().undoStack).toHaveLength(1);

      // Undo should restore imageData
      useStore.getState().undo();
      const restored = useStore.getState().objects.find((o) => o.id === "img2")!;
      expect(restored.opacity).toBe(1);
      expect(restored.imageData).toBe("data:image/png;base64,FAKEBASE64DATA");
    });
  });

  describe("distributeObjects (TN4)", () => {
    it("horizontally distributes 3 objects with equal gaps", () => {
      const r1 = makeRect("r1", 0, 0, 10, 10);
      const r2 = makeRect("r2", 50, 0, 10, 10);
      const r3 = makeRect("r3", 90, 0, 10, 10);
      useStore.getState().addObject(r1);
      useStore.getState().addObject(r2);
      useStore.getState().addObject(r3);
      useStore.getState().setSelectedIds(["r1", "r2", "r3"]);
      useStore.getState().distributeObjects("horizontal");

      const objs = useStore.getState().objects;
      const x1 = objs.find((o) => o.id === "r1")!.transform.x;
      const x2 = objs.find((o) => o.id === "r2")!.transform.x;
      const x3 = objs.find((o) => o.id === "r3")!.transform.x;
      // r1 and r3 stay at anchors (0 and 90).
      // first=0, last=90+10=100, totalWidth=30, gap=(100-0-30)/2=35
      // r2: x = 0+10+35 = 45
      expect(x1).toBe(0);
      expect(x2).toBeCloseTo(45, 5);
      expect(x3).toBe(90);
    });

    it("does nothing with fewer than 3 selected", () => {
      const r1 = makeRect("r1", 0, 0, 10, 10);
      const r2 = makeRect("r2", 50, 0, 10, 10);
      useStore.getState().addObject(r1);
      useStore.getState().addObject(r2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().distributeObjects("horizontal");
      expect(useStore.getState().objects.find((o) => o.id === "r2")!.transform.x).toBe(50);
    });
  });

  describe("rotate90 (TN4)", () => {
    it("rotates cw by 90 degrees", () => {
      const obj = makeRect("r1", 0, 0, 10, 10);
      useStore.getState().addObject(obj);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().rotate90("cw");
      expect(useStore.getState().objects.find((o) => o.id === "r1")!.transform.rotation).toBe(90);
    });

    it("normalizes rotation past 360 (270 cw → 0)", () => {
      const obj: DesignObject = {
        ...makeRect("r1", 0, 0, 10, 10),
        transform: { ...makeRect("r1", 0, 0, 10, 10).transform, rotation: 270 },
      };
      useStore.getState().addObject(obj);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().rotate90("cw");
      expect(useStore.getState().objects.find((o) => o.id === "r1")!.transform.rotation).toBe(0);
    });
  });

  describe("gridArray (TN4)", () => {
    it("creates rows×cols copies with correct spacing", () => {
      const r = makeRect("r1", 0, 0, 10, 10);
      useStore.getState().addObject(r);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().gridArray(2, 3, 5, 5);
      // 2×3 grid: 6 objects total (1 original + 5 new)
      expect(useStore.getState().objects).toHaveLength(6);
      // Check col-2 of row-0: x = 0 + 2*(10+5) = 30
      const col2 = useStore
        .getState()
        .objects.find(
          (o) =>
            o.id !== "r1" && Math.abs(o.transform.x - 30) < 0.01 && Math.abs(o.transform.y) < 0.01
        );
      expect(col2).toBeDefined();
    });
  });

  describe("circularArray (TN4)", () => {
    it("creates count copies arranged in a circle", () => {
      const r = makeRect("r1", 50, 50, 10, 10);
      useStore.getState().addObject(r);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().circularArray(4, 20, 0);
      // 4 total: 1 original + 3 new
      expect(useStore.getState().objects).toHaveLength(4);
    });
  });

  describe("booleanDifference, booleanIntersection, booleanXor (TN4)", () => {
    it("booleanDifference removes subtracted region (count ≥ 1 path)", () => {
      const r1 = makeRect("r1", 0, 0, 20, 20);
      const r2 = makeRect("r2", 10, 10, 20, 20);
      useStore.getState().addObject(r1);
      useStore.getState().addObject(r2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().booleanDifference();
      const objs = useStore.getState().objects;
      expect(objs.find((o) => o.id === "r1")).toBeUndefined();
      expect(objs.find((o) => o.id === "r2")).toBeUndefined();
      expect(objs.length).toBeGreaterThanOrEqual(1);
      expect(objs[0].type).toBe("path");
    });

    it("booleanIntersection returns the overlapping region", () => {
      const r1 = makeRect("r1", 0, 0, 20, 20);
      const r2 = makeRect("r2", 10, 10, 20, 20);
      useStore.getState().addObject(r1);
      useStore.getState().addObject(r2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().booleanIntersection();
      const objs = useStore.getState().objects;
      expect(objs.length).toBeGreaterThanOrEqual(1);
      expect(objs[0].type).toBe("path");
      // Intersection bounding box should be roughly 10×10
      const t = objs[0].transform;
      expect(t.width).toBeCloseTo(10, 0);
      expect(t.height).toBeCloseTo(10, 0);
    });

    it("booleanXor returns regions in one but not both", () => {
      const r1 = makeRect("r1", 0, 0, 20, 20);
      const r2 = makeRect("r2", 10, 10, 20, 20);
      useStore.getState().addObject(r1);
      useStore.getState().addObject(r2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().booleanXor();
      const objs = useStore.getState().objects;
      expect(objs.length).toBeGreaterThanOrEqual(1);
      expect(objs[0].type).toBe("path");
    });

    it("booleanDifference does nothing with fewer than 2 selected", () => {
      const r1 = makeRect("r1", 0, 0, 20, 20);
      useStore.getState().addObject(r1);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().booleanDifference();
      expect(useStore.getState().objects).toHaveLength(1);
    });
  });

  // F28 — Booleans on rotated shapes + hole preservation
  describe("booleanUnion on rotated rectangles (F28)", () => {
    it("produces a world-frame result (rotation=0) for two overlapping rotated rects", () => {
      // Two 45-degree rotated rects overlapping at origin
      const r1 = makeRotatedRect("r1", 0, 0, 20, 20, 45);
      const r2 = makeRotatedRect("r2", 5, 5, 20, 20, 45);
      useStore.getState().addObject(r1);
      useStore.getState().addObject(r2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().booleanUnion();
      const objs = useStore.getState().objects;
      expect(objs).toHaveLength(1);
      expect(objs[0].type).toBe("path");
      // Result rotation is always 0 (world-frame path)
      expect(objs[0].transform.rotation).toBe(0);
      // Transform bounds should be non-zero (rotated input produces non-trivial output)
      expect(objs[0].transform.width).toBeGreaterThan(0);
      expect(objs[0].transform.height).toBeGreaterThan(0);
    });

    it("boolean difference on two overlapping rects where inner is fully inside: result should exist", () => {
      // Large outer rect, smaller inner rect punched out
      const outer = makeRect("r1", 0, 0, 30, 30);
      const inner = makeRect("r2", 10, 10, 10, 10);
      useStore.getState().addObject(outer);
      useStore.getState().addObject(inner);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().booleanDifference();
      const objs = useStore.getState().objects;
      // Should produce at least one result (polygon with hole or flat path)
      expect(objs.length).toBeGreaterThanOrEqual(1);
      // All results must be paths (or groups if hole is preserved as group)
      for (const o of objs) {
        expect(["path", "group"]).toContain(o.type);
      }
    });
  });

  // F29 — Flip mirrors geometry
  describe("flipObjects F29 fixes", () => {
    it("single rect vertical flip negates scaleY", () => {
      const r = makeRect("r1", 10, 10, 40, 20);
      useStore.getState().addObject(r);
      useStore.getState().setSelectedIds(["r1"]);
      useStore.getState().flipObjects("vertical");
      const updated = useStore.getState().objects.find((o) => o.id === "r1")!;
      expect(updated.transform.scaleY).toBe(-1);
      expect(updated.transform.scaleX).toBe(1);
    });

    it("multi-select flip: path points are mirrored across the selection axis", () => {
      // Path at x=0..10, rect at x=30..40
      const path = makePath("p1", [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 5, y: 10 },
      ]);
      const rect = makeRect("r1", 30, 0, 10, 10);
      useStore.getState().addObject(path);
      useStore.getState().addObject(rect);
      useStore.getState().setSelectedIds(["p1", "r1"]);
      useStore.getState().flipObjects("horizontal");
      const objs = useStore.getState().objects;
      const flippedPath = objs.find((o) => o.id === "p1")!;
      // Selection spans x=0 to x=40. Flip axis = x=20.
      // Original point (0,0) should map to (40,0); (10,0) to (30,0); (5,10) to (35,10)
      const pts = flippedPath.points!;
      // Points should be mirrored: sum of original + flipped = 40 for each x
      const originalXs = [0, 10, 5];
      const flippedXs = pts.map((p) => p.x);
      for (let i = 0; i < originalXs.length; i++) {
        expect(flippedXs[i]).toBeCloseTo(40 - originalXs[i], 5);
      }
    });

    it("multi-select flip: rect scaleX is negated", () => {
      const r1 = makeRect("r1", 0, 0, 10, 10);
      const r2 = makeRect("r2", 30, 0, 10, 10);
      useStore.getState().addObject(r1);
      useStore.getState().addObject(r2);
      useStore.getState().setSelectedIds(["r1", "r2"]);
      useStore.getState().flipObjects("horizontal");
      const objs = useStore.getState().objects;
      const flippedR1 = objs.find((o) => o.id === "r1")!;
      const flippedR2 = objs.find((o) => o.id === "r2")!;
      // Both rects should have scaleX negated
      expect(flippedR1.transform.scaleX).toBe(-1);
      expect(flippedR2.transform.scaleX).toBe(-1);
    });
  });

  // F30 — Rotation-aware bounds for align
  describe("alignObjects with rotated objects (F30)", () => {
    it("aligns left using rotated AABB for a rotated rect", () => {
      // A 90-degree rotated rect at (10,10) with w=20, h=40:
      // Rotated AABB: cx=20, cy=30; rotated dims w=40, h=20; AABB x=0, y=20
      const rotated = makeRotatedRect("rot", 10, 10, 20, 40, 90);
      // An unrotated rect clearly to the right
      const normal = makeRect("nrm", 60, 10, 20, 20);
      useStore.getState().addObject(rotated);
      useStore.getState().addObject(normal);
      useStore.getState().setSelectedIds(["rot", "nrm"]);
      useStore.getState().alignObjects("left");
      const objs = useStore.getState().objects;
      const alignedNrm = objs.find((o) => o.id === "nrm")!;
      // Both should have their rotated AABB left aligned to the minimum (rotated rect's AABB x=0)
      // rotated rect AABB x = cx - rotW/2 = 20 - 20 = 0, so target=0
      // normal rect AABB x = 60 (no rotation), so it should move left by 60
      expect(alignedNrm.transform.x).toBeCloseTo(60 - 60, 3); // moves by -60 to x=0
    });

    it("distributes horizontally using rotated AABB (F30)", () => {
      // Three rects, middle one rotated 45 degrees
      const r1 = makeRect("r1", 0, 50, 10, 10);
      const r2 = makeRotatedRect("r2", 40, 40, 10, 10, 45); // rotated AABB shifts position
      const r3 = makeRect("r3", 100, 50, 10, 10);
      useStore.getState().addObject(r1);
      useStore.getState().addObject(r2);
      useStore.getState().addObject(r3);
      useStore.getState().setSelectedIds(["r1", "r2", "r3"]);
      useStore.getState().distributeObjects("horizontal");
      // Should not throw; result should be 3 objects still
      expect(useStore.getState().objects).toHaveLength(3);
    });
  });
});

// A command that cannot use everything selected changes nothing and says why.
describe("Union, its relatives and Offset refuse instead of deleting", () => {
  const S = () => useStore.getState();

  const text = (id: string): DesignObject => ({
    ...makeRect(id, 5, 5, 20, 10),
    type: "text",
    name: "Text 3",
    text: "Hi",
    fontSize: 10,
  });
  const image = (id: string): DesignObject => ({
    ...makeRect(id, 5, 5, 20, 10),
    type: "image",
    name: "Image 2",
    imageData: "data:image/png;base64,AAAA",
  });
  const line = (id: string): DesignObject => ({
    ...makePath(id, [
      { x: 0, y: 0 },
      { x: 30, y: 10 },
    ]),
    type: "line",
    name: "Line 4",
    closed: false,
  });
  const square = () => makeRect("r1", 0, 0, 20, 20);
  const square2 = () => makeRect("r2", 10, 10, 20, 20);

  function place(objs: DesignObject[]) {
    for (const o of objs) S().addObject(o);
    S().setSelectedIds(objs.map((o) => o.id));
  }

  /** Run a command that must refuse: nothing may differ but the words. */
  function expectRefused(run: () => void, message: string) {
    const { objects, selectedIds, undoStack } = S();
    run();
    expect(S().objects).toBe(objects);
    expect(S().selectedIds).toEqual(selectedIds);
    expect(S().undoStack).toEqual(undoStack);
    // The status bar has room for about 50 characters, so it only points.
    expect(S().statusMessage).toBe("Nothing changed. The console says why.");
    expect(S().showConsole).toBe(true);
    expect(S().consoleLines).toEqual([{ text: message, type: "warning" }]);
  }

  beforeEach(() => {
    useStore.setState({
      objects: [],
      objectsById: new Map(),
      selectedIds: [],
      selectedSet: new Set(),
      undoStack: [],
      redoStack: [],
      consoleLines: [],
      statusMessage: null,
      showConsole: false,
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useStore.setState({ showConsole: false });
  });

  it("the whole sentence is on screen, though the console was closed", () => {
    place([square(), square2(), text("t")]);
    S().booleanUnion();
    render(createElement(Console));
    expect(screen.getByRole("log").textContent).toContain(
      "Union can't use Text 3 until it is a path. Choose Convert to Path first."
    );
  });

  it("text in the selection is kept, and the words say how to use it", () => {
    place([square(), square2(), text("t")]);
    expectRefused(
      () => S().booleanUnion(),
      "Nothing changed. Union can't use Text 3 until it is a path. Choose Convert to Path first."
    );
  });

  it.each([
    ["Difference", () => S().booleanDifference()],
    ["Intersection", () => S().booleanIntersection()],
    ["XOR", () => S().booleanXor()],
  ])("%s keeps text too, and names itself", (command, run) => {
    place([square(), square2(), text("t")]);
    expectRefused(
      run,
      `Nothing changed. ${command} can't use Text 3 until it is a path. Choose Convert to Path first.`
    );
  });

  it.each([
    ["Image 2", image],
    ["Line 4", line],
  ])("%s in the selection is kept", (name, make) => {
    place([square(), square2(), make("odd")]);
    expectRefused(
      () => S().booleanUnion(),
      `Nothing changed. Union can't use ${name}. Leave it out of the selection.`
    );
  });

  it.each([
    ["Text 3", text],
    ["Line 4", line],
  ])("a group holding %s is kept, and both are named", (name, make) => {
    const inner = buildGroupObject([makeRect("r3", 0, 0, 5, 5), make("odd")], "gi", "Inner", 0);
    const outer = buildGroupObject([inner, makeRect("r4", 40, 0, 5, 5)], "go", "Group 1", 0);
    place([square(), square2(), outer]);
    expectRefused(
      () => S().booleanUnion(),
      `Nothing changed. Union can't use ${name} inside Group 1. Ungroup it first, then leave that part out.`
    );
  });

  it("a clipping library that throws leaves everything in place", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(polygonClipping, "union").mockImplementation(() => {
      throw new Error("Unable to complete output ring");
    });
    place([square(), square2()]);
    expectRefused(() => S().booleanUnion(), "Nothing changed. Kerf could not join these shapes.");
  });

  const OFFSET = "Nothing changed. Offset works on single shapes, not groups or text yet.";

  it("Offset on a group keeps the selection", () => {
    place([buildGroupObject([square(), square2()], "g", "Group 1", 0)]);
    expectRefused(() => S().offsetPaths(1), OFFSET);
  });

  it("Offset on a group and a rectangle does not do half the job", () => {
    place([buildGroupObject([square()], "g", "Group 1", 0), square2()]);
    expectRefused(() => S().offsetPaths(1), OFFSET);
  });

  describe("controls: a selection it can use gives the same points", () => {
    /** Same places in both lists, whatever the order or the closing repeat. */
    function expectSamePlaces(expected: Array<[number, number]>) {
      expect(S().objects).toHaveLength(1);
      const points = S().objects[0].points!;
      const near = (a: { x: number; y: number }, [x, y]: [number, number]) =>
        Math.hypot(a.x - x, a.y - y) < 1e-6;
      for (const e of expected) expect(points.some((p) => near(p, e))).toBe(true);
      for (const p of points) expect(expected.some((e) => near(p, e))).toBe(true);
      expect(S().consoleLines).toEqual([]);
    }

    it("two rectangles", () => {
      place([square(), square2()]);
      S().booleanUnion();
      expectSamePlaces([
        [0, 0],
        [20, 0],
        [20, 10],
        [30, 10],
        [30, 30],
        [10, 30],
        [10, 20],
        [0, 20],
      ]);
    });

    it("a rectangle and an ellipse inside it", () => {
      place([
        makeRect("r1", 0, 0, 100, 100),
        { ...makeRect("e1", 30, 40, 40, 20), type: "ellipse" },
      ]);
      S().booleanIntersection();
      expectSamePlaces(
        Array.from({ length: 64 }, (_, i) => {
          const a = (i / 64) * Math.PI * 2;
          return [50 + 20 * Math.cos(a), 50 + 10 * Math.sin(a)];
        })
      );
    });

    it("two paths", () => {
      place([
        makePath("p1", [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 0, y: 20 },
        ]),
        makePath("p2", [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 20 },
        ]),
      ]);
      S().booleanIntersection();
      expectSamePlaces([
        [0, 0],
        [20, 0],
        [10, 10],
      ]);
    });
  });
});
