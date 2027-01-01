import { describe, it, expect, beforeEach, vi } from "vitest";

// svgExport reads useStore.getState() — seed the store, no Tauri needed
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { useStore } from "../../../app/store";
import type { DesignObject, PathPoint } from "../../../app/types";
import { DEFAULT_LAYERS } from "../../../app/types";
import { exportSvgContent } from "../svgExport";
import { readSvg } from "../svgDocument";
import { _testImportSvgWithLayers } from "../../../components/panels/SvgImportDialog";
import { toCutObjectsForTest } from "../../machine/gcodeGen";

function makeRotatedRect(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  rotation: number
): DesignObject {
  return {
    id,
    type: "rectangle",
    name: `Rect ${id}`,
    transform: { x, y, width: w, height: h, rotation, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };
}

describe("svgExport", () => {
  beforeEach(() => {
    useStore.setState({
      objects: [],
      selectedIds: [],
      undoStack: [],
      redoStack: [],
      layers: DEFAULT_LAYERS,
      workspaceWidth: 300,
      workspaceHeight: 200,
    });
  });

  // D6 — rotated primitives must emit transform="rotate(deg cx cy)"
  it("D6: exports unrotated rect without rotate transform", () => {
    const obj = makeRotatedRect("r1", 10, 20, 50, 30, 0);
    useStore.getState().addObject(obj);
    const svg = exportSvgContent();
    // unrotated — no rotate transform should appear on this element
    expect(svg).not.toMatch(/transform="rotate\(/);
    expect(svg).toContain('x="10"');
  });

  it("D6: exports rotated rect with rotate(deg cx cy) at AABB center", () => {
    // Rect at (10,20) size 50×30, rotated 45 degrees
    // AABB center = (10+25, 20+15) = (35, 35)
    const obj = makeRotatedRect("r1", 10, 20, 50, 30, 45);
    useStore.getState().addObject(obj);
    const svg = exportSvgContent();
    // Must contain rotate with degrees=45, cx=35, cy=35
    expect(svg).toMatch(/transform="rotate\(45[,\s]+35[,\s]+35\)"/);
  });

  it("D6: exports rotated ellipse with rotate transform at AABB center", () => {
    const obj: DesignObject = {
      id: "e1",
      type: "ellipse",
      name: "Ellipse",
      transform: { x: 0, y: 0, width: 60, height: 40, rotation: 30, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#e2664a",
      strokeWidth: 1,
      opacity: 1,
    };
    useStore.getState().addObject(obj);
    const svg = exportSvgContent();
    // center = (30, 20), rotation = 30
    expect(svg).toMatch(/transform="rotate\(30[,\s]+30[,\s]+20\)"/);
  });

  it("D6: near-zero rotation does not emit rotate transform", () => {
    const obj = makeRotatedRect("r1", 0, 0, 100, 50, 0.0001);
    useStore.getState().addObject(obj);
    const svg = exportSvgContent();
    expect(svg).not.toMatch(/transform="rotate\(/);
  });
});

// P3-A (Finding 9): path and line rotation now exported
describe("P3-A Finding 9: path/line rotation export", () => {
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

  it("exports rotated path with rotate transform", () => {
    const obj: DesignObject = {
      id: "p1",
      type: "path",
      name: "Path 1",
      transform: { x: 10, y: 20, width: 30, height: 40, rotation: 90, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#4a90e2",
      strokeWidth: 1,
      opacity: 1,
      points: [
        { x: 10, y: 20 },
        { x: 40, y: 20 },
        { x: 40, y: 60 },
      ],
      closed: false,
    };
    useStore.getState().addObject(obj);
    const svg = exportSvgContent();
    // center = (10+15, 20+20) = (25, 40), rotation = 90
    expect(svg).toMatch(/transform="rotate\(90[,\s]+25[,\s]+40\)"/);
  });

  it("exports rotated line with rotate transform", () => {
    const obj: DesignObject = {
      id: "l1",
      type: "line",
      name: "Line 1",
      transform: { x: 0, y: 0, width: 100, height: 0, rotation: 45, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#e24a4a",
      strokeWidth: 2,
      opacity: 1,
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
    };
    useStore.getState().addObject(obj);
    const svg = exportSvgContent();
    // center = (50, 0), rotation = 45
    expect(svg).toMatch(/transform="rotate\(45[,\s]+50[,\s]+0\)"/);
  });

  it("does not add rotation to unrotated path", () => {
    const obj: DesignObject = {
      id: "p2",
      type: "path",
      name: "Path 2",
      transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#000",
      strokeWidth: 1,
      opacity: 1,
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
      closed: false,
    };
    useStore.getState().addObject(obj);
    const svg = exportSvgContent();
    expect(svg).not.toMatch(/transform="rotate\(/);
  });
});

// W1c (Fix 4): svgExport learns groups — post-F20 every compound-path import
// is a group; without the flatten, export silently lost those objects.
describe("svgExport groups (W1c Fix 4)", () => {
  beforeEach(() => {
    useStore.setState({
      objects: [],
      objectsById: new Map(),
      selectedIds: [],
      selectedSet: new Set(),
      undoStack: [],
      redoStack: [],
      consoleLines: [],
      layers: DEFAULT_LAYERS,
      workspaceWidth: 300,
      workspaceHeight: 200,
    });
  });

  function makeGroupOfPaths(): DesignObject {
    // Group at (10, 20) with two group-local closed square paths (W1b
    // convention: child points group-local, transform ≡ points bbox).
    const child = (id: string, off: number, size: number): DesignObject => ({
      id,
      type: "path",
      name: id,
      transform: { x: off, y: off, width: size, height: size, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#4a90e2",
      strokeWidth: 1,
      opacity: 1,
      points: [
        { x: off, y: off },
        { x: off + size, y: off },
        { x: off + size, y: off + size },
        { x: off, y: off + size },
      ],
      closed: true,
    });
    return {
      id: "g1",
      type: "group",
      name: "Group 1",
      transform: { x: 10, y: 20, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#ffffff",
      strokeWidth: 0,
      opacity: 1,
      children: [child("outer", 0, 10), child("inner", 2, 6)],
    };
  }

  it("flattens group children to world-frame elements (was: silently dropped)", () => {
    useStore.getState().addObject(makeGroupOfPaths());
    const svg = exportSvgContent();
    // Children emitted world-frame: group origin (10,20) + local coords
    expect(svg).toContain('d="M10,20 L20,20 L20,30 L10,30 Z"');
    expect(svg).toContain('d="M12,22 L18,22 L18,28 L12,28 Z"');
  });

  it("honors child visible: hidden children are not exported", () => {
    const group = makeGroupOfPaths();
    group.children![1] = { ...group.children![1], visible: false };
    useStore.getState().addObject(group);
    const svg = exportSvgContent();
    expect(svg).toContain('d="M10,20');
    expect(svg).not.toContain('d="M12,22');
  });

  it("emits the CLOSING curve's handles as a C before Z (was: degraded to a straight chord)", () => {
    const k = 0.5522847498 * 10;
    const circle: PathPoint[] = [
      { x: 30, y: 20, handleIn: { x: 30 + k, y: 20 }, handleOut: { x: 30 - k, y: 20 } },
      { x: 20, y: 30, handleIn: { x: 20, y: 30 - k }, handleOut: { x: 20, y: 30 + k } },
      { x: 30, y: 40, handleIn: { x: 30 - k, y: 40 }, handleOut: { x: 30 + k, y: 40 } },
      { x: 40, y: 30, handleIn: { x: 40, y: 30 + k }, handleOut: { x: 40, y: 30 - k } },
    ];
    useStore.getState().addObject({
      id: "c1",
      type: "path",
      name: "Circle",
      transform: { x: 20, y: 20, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#4a90e2",
      strokeWidth: 1,
      opacity: 1,
      points: circle,
      closed: true,
    });
    const svg = exportSvgContent();
    // 4 segments of a 4-anchor closed circle: 3 inner C + 1 closing C, then Z
    const d = svg.match(/d="([^"]+)"/)![1];
    expect(d.match(/C/g)).toHaveLength(4);
    // Closing C ends back at the first anchor, before Z
    expect(d).toMatch(/C40,[\d.]+ [\d.]+,20 30,20 Z$/);
  });

  it("ROUND-TRIP: polygonal donut import → export → re-import keeps exact world geometry; grouping does not survive (by design)", () => {
    _testImportSvgWithLayers(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100mm" height="100mm">
         <path d="M0 0 H10 V10 H0 Z M2 2 H8 V8 H2 Z" stroke="#000"/>
       </svg>`,
      null
    );
    expect(useStore.getState().objects).toHaveLength(1); // the F20 group
    const exported = exportSvgContent();

    // Re-import into a clean store
    useStore.setState({
      objects: [],
      objectsById: new Map(),
      selectedIds: [],
      selectedSet: new Set(),
      undoStack: [],
      redoStack: [],
      consoleLines: [],
    });
    _testImportSvgWithLayers(exported, null);
    const reimported = useStore.getState().objects;

    // Nothing vanished — but the children come back as two TOP-LEVEL paths:
    // group semantics do not survive the round-trip (documented non-goal;
    // each exported <path> is single-subpath, so re-import does not re-group).
    expect(reimported).toHaveLength(2);
    expect(reimported.every((o) => o.type === "path")).toBe(true);
    expect(reimported[0].points!.map((p) => ({ x: p.x, y: p.y }))).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]);
    expect(reimported[1].points!.map((p) => ({ x: p.x, y: p.y }))).toEqual([
      { x: 2, y: 2 },
      { x: 8, y: 2 },
      { x: 8, y: 8 },
      { x: 2, y: 8 },
    ]);
    expect(reimported[0].closed).toBe(true);
    expect(reimported[1].closed).toBe(true);
  });

  it("ROUND-TRIP: curved closed path — serialized cut geometry identical within float ε", () => {
    // A closed bezier circle (closing curve included). Equivalence is asserted
    // through the PRODUCTION serialization (toCutObjects sampling): the
    // re-imported representation differs (explicit return-to-start point with
    // handleIn) but must sample to the same polyline.
    const k = 0.5522847498 * 10;
    const circle: PathPoint[] = [
      { x: 30, y: 20, handleIn: { x: 30 + k, y: 20 }, handleOut: { x: 30 - k, y: 20 } },
      { x: 20, y: 30, handleIn: { x: 20, y: 30 - k }, handleOut: { x: 20, y: 30 + k } },
      { x: 30, y: 40, handleIn: { x: 30 - k, y: 40 }, handleOut: { x: 30 + k, y: 40 } },
      { x: 40, y: 30, handleIn: { x: 40, y: 30 + k }, handleOut: { x: 40, y: 30 - k } },
    ];
    const original: DesignObject = {
      id: "c1",
      type: "path",
      name: "Circle",
      transform: { x: 20, y: 20, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#4a90e2",
      strokeWidth: 1,
      opacity: 1,
      points: circle,
      closed: true,
    };
    useStore.getState().addObject(original);
    const exported = exportSvgContent();

    useStore.setState({
      objects: [],
      objectsById: new Map(),
      selectedIds: [],
      selectedSet: new Set(),
      undoStack: [],
      redoStack: [],
      consoleLines: [],
    });
    _testImportSvgWithLayers(exported, null);
    const reimported = useStore.getState().objects;
    expect(reimported).toHaveLength(1);

    const cutA = toCutObjectsForTest([original], DEFAULT_LAYERS).objects[0].paths[0];
    const cutB = toCutObjectsForTest(reimported, DEFAULT_LAYERS).objects[0].paths[0];
    expect(cutB.closed).toBe(true);
    expect(cutB.points.length).toBe(cutA.points.length);
    for (let i = 0; i < cutA.points.length; i++) {
      expect(cutB.points[i].x).toBeCloseTo(cutA.points[i].x, 9);
      expect(cutB.points[i].y).toBeCloseTo(cutA.points[i].y, 9);
    }
  });
});

describe("refresh-cut-vs-screen F4: SVG export keeps image and text flips", () => {
  beforeEach(() => {
    useStore.setState({
      objects: [],
      selectedIds: [],
      undoStack: [],
      redoStack: [],
      layers: DEFAULT_LAYERS,
      workspaceWidth: 300,
      workspaceHeight: 200,
    });
  });

  /** Apply an SVG transform list (rotate / translate / scale) to a point,
   *  right-to-left as SVG does. */
  function applySvgTransform(attr: string, x: number, y: number): { x: number; y: number } {
    const ops = [...attr.matchAll(/(rotate|translate|scale)\(([^)]*)\)/g)].map((m) => ({
      op: m[1],
      args: m[2]
        .split(/[\s,]+/)
        .filter((s) => s.length > 0)
        .map(Number),
    }));
    let px = x;
    let py = y;
    for (let i = ops.length - 1; i >= 0; i--) {
      const { op, args } = ops[i];
      if (op === "translate") {
        px += args[0];
        py += args[1] ?? 0;
      } else if (op === "scale") {
        px *= args[0];
        py *= args[1] ?? args[0];
      } else {
        const [a, cx = 0, cy = 0] = args;
        const r = (a * Math.PI) / 180;
        const dx = px - cx;
        const dy = py - cy;
        px = cx + dx * Math.cos(r) - dy * Math.sin(r);
        py = cy + dx * Math.sin(r) + dy * Math.cos(r);
      }
    }
    return { x: px, y: py };
  }

  function obj(
    type: "image" | "text" | "rectangle",
    t: { x: number; y: number; w: number; h: number; rot?: number; sx?: number; sy?: number }
  ): DesignObject {
    return {
      id: `${type}-1`,
      type,
      name: type,
      transform: {
        x: t.x,
        y: t.y,
        width: t.w,
        height: t.h,
        rotation: t.rot ?? 0,
        scaleX: t.sx ?? 1,
        scaleY: t.sy ?? 1,
      },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#4a90e2",
      strokeWidth: 1,
      opacity: 1,
      ...(type === "image" ? { imageData: "data:image/png;base64,AAAA" } : {}),
      ...(type === "text" ? { text: "KERF", fontSize: 10 } : {}),
    };
  }

  function transformOf(svg: string, tag: string): string {
    const m = svg.match(new RegExp(`<${tag}[^>]*?transform="([^"]*)"`));
    expect(m, `<${tag}> has a transform`).not.toBeNull();
    return m![1];
  }

  const near = (p: { x: number; y: number }, x: number, y: number) => {
    expect(p.x).toBeCloseTo(x, 9);
    expect(p.y).toBeCloseTo(y, 9);
  };

  it("(a) horizontally flipped image mirrors about its box centre", () => {
    useStore.getState().addObject(obj("image", { x: 10, y: 20, w: 40, h: 30, sx: -1 }));
    const tr = transformOf(exportSvgContent(), "image");
    near(applySvgTransform(tr, 10, 20), 50, 20);
    near(applySvgTransform(tr, 50, 50), 10, 50);
  });

  it("(b) vertically flipped text mirrors about its box centre", () => {
    useStore.getState().addObject(obj("text", { x: 5, y: 7, w: 40, h: 12, sy: -1 }));
    const tr = transformOf(exportSvgContent(), "text");
    near(applySvgTransform(tr, 5, 7), 5, 19);
  });

  it("(c) rotated and flipped image is flip-then-rotate (R·F) about the centre", () => {
    useStore.getState().addObject(obj("image", { x: 10, y: 20, w: 40, h: 30, rot: 90, sx: -1 }));
    const tr = transformOf(exportSvgContent(), "image");
    const cx = 30;
    const cy = 35;
    const rot = (p: { x: number; y: number }) => ({
      x: cx - (p.y - cy),
      y: cy + (p.x - cx),
    });
    for (const [x, y] of [
      [10, 20],
      [50, 20],
      [50, 50],
      [10, 50],
    ]) {
      const e = rot({ x: 2 * cx - x, y });
      near(applySvgTransform(tr, x, y), e.x, e.y);
    }
  });

  it("(d) flipped rotated rectangle exports exactly as before — no scale(", () => {
    useStore
      .getState()
      .addObject(obj("rectangle", { x: 10, y: 20, w: 40, h: 30, rot: 30, sx: -1 }));
    const svg = exportSvgContent();
    expect(svg).toContain('transform="rotate(30, 30, 35)"');
    expect(svg).not.toContain("scale(");
  });
});

describe("svgExport — a corner radius larger than the rectangle holds", () => {
  const rounded = (cornerRadius: number, rotation = 0): DesignObject => ({
    ...makeRotatedRect("round", 10, 20, 40, 20, rotation),
    cornerRadius,
  });
  const exported = (obj: DesignObject): string => {
    useStore.setState({
      objects: [obj],
      selectedIds: [],
      layers: DEFAULT_LAYERS,
      workspaceWidth: 300,
      workspaceHeight: 200,
    });
    return exportSvgContent();
  };

  it.each([
    [5, 5],
    [10, 10],
    [15, 10],
    [99, 10],
  ])("writes radius %d as the %d the cut uses, and reads the same back", (radius, cut) => {
    const svg = exported(rounded(radius));
    expect(svg).toContain(` rx="${cut}"`);
    const [back] = readSvg(svg).build(null);
    expect(back.type).toBe("rectangle");
    expect(back.cornerRadius).toBe(cut);
    expect(back.transform).toMatchObject({ x: 10, y: 20, width: 40, height: 20 });
  });

  it("limits it on a turned rectangle too", () => {
    expect(exported(rounded(15, 30))).toContain(' rx="10"');
  });

  it("writes no radius for sharp corners", () => {
    expect(exported(rounded(0))).not.toContain("rx=");
  });
});
