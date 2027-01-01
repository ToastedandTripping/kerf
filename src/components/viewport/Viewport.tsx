import { useEffect, useRef, useCallback, useState } from "react";
import { Application, Container, Graphics, Text, TextStyle } from "pixi.js";
import { useShallow } from "zustand/shallow";
import { useStore } from "../../app/store";
import { getDirtyObjectIds, clearDirtyObjectIds, setCursorPosition } from "../../app/store";
import type { DesignObject, Layer } from "../../app/types";
import { hasPlaceholders } from "../../lib/variableText";
import { loadFont, BUNDLED_FONTS } from "../../app/store/geometryActions";

/** N1: Derived lookup from BUNDLED_FONTS — font key → CSS family string. */
const CSS_FONT_FAMILY: Record<string, string> = Object.fromEntries(
  BUNDLED_FONTS.map((f) => [f.key, f.cssFamily])
);
import {
  handleViewportPointerDown,
  handleViewportPointerMove,
  handleViewportPointerUp,
  getMarqueeState,
  getSelectionBBox,
  handleViewportDoubleClick,
  handleViewportClick,
  disarmPositionLaser,
  hitTestHandle,
  isDraggingRotateHandle,
  getActiveDragHandle,
  isPointerDragging,
  getMeasureState,
  isGestureLive,
  onGestureCancel,
  selectForContextMenu,
} from "../../lib/tools/toolHandler";
import { measureDistance, measureAngleDeg, formatMeasureLabel } from "../../lib/measure";
import { isMac } from "../../lib/platform";

import { PX_PER_MM, ROTATE_HANDLE_OFFSET_PX, screenPxToMm } from "../../lib/constants";
import { readCanvasScroll } from "../../lib/canvasPrefs";
import { wheelCamera, wheelPixels, zoomAt } from "../../lib/wheelCamera";
import { drawnLeaves, orientedHandlePoints, pathPointsToWorld } from "../../lib/geometry";
import { applyObjectRotation, applyTextImageTransform, renderImageObject } from "./renderHelpers";
import { clearTextures, evictTextures, setTextureReadyListener } from "./textureCache";
import {
  CANVAS_COLOURS,
  FILL_TINT_ALPHA,
  LINE_SETTLE_MS,
  MAX_SELECTION_BOXES,
  canvasLineWidth,
  colourNumber,
  burnGrouping,
  burnLayer,
  layerDisplayColor,
  layerDisplayTextColor,
  layersByIndex,
  sharedFillLeaves,
  solidBurn,
} from "./layerDisplayColor";
import type { SolidBurn } from "./layerDisplayColor";

// P8: Content hash cache keyed by display cache key (avoids rebuilding text/image when only transform changes)
const contentHashCache = new Map<string, string>();

/** Wheel events closer together than this belong to one swipe. */
const SWIPE_QUIET_MS = 150;
/** Wheel travel after which a swipe keeps the axis it has shown. */
const SWIPE_LOCK_DELTA = 8;
/** Most grid lines drawn along one side. Past this the grid is left out: the
 *  loop would hold the window, and STOP with it. */
const MAX_GRID_LINES = 10_000;

/** WebKit's own pinch event, which TypeScript's DOM types leave out. */
interface PinchEvent extends UIEvent {
  /** How far the fingers have spread since the pinch began, which is 1. */
  readonly scale: number;
  readonly clientX?: number;
  readonly clientY?: number;
}

export function Viewport() {
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  // R3: live rotation angle readout during rotate drag (null = not dragging rotate)
  const [rotationReadout, setRotationReadout] = useState<number | null>(null);
  // Measure tool: scalar tick counter bumped on every pointer-move while measure is active.
  // This is a scalar useState (NOT a new-object useStore selector) to avoid React Error 185.
  // Adding it to the selectionOverlay dep array causes the overlay to redraw with the live
  // measure preview. Mirrors the rotationReadout pattern exactly.
  const [measureTick, setMeasureTick] = useState(0);
  // R2 F1: flips once when the live Pixi app has built its refs. A scalar, so
  // it is safe from React Error 185; every canvas effect depends on it.
  const [pixiReady, setPixiReady] = useState(false);
  // R2 F5: bumped when an image texture finishes decoding (or fails), so the
  // objects effect reruns and draws it. A scalar, safe from React Error 185.
  const [textureTick, setTextureTick] = useState(0);
  // Bumped when what is drawn from marqueeRef changes, which alone renders
  // nothing. A scalar, safe from React Error 185.
  const [, setOverlayTick] = useState(0);
  // The press in progress: whose it is, which button bit holds it, and whether
  // the press itself reported that bit. Null when no button is being held.
  const gestureRef = useRef<{
    pointerId: number;
    button: 1 | 4;
    reportsButtons: boolean;
  } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const appRef = useRef<Application | null>(null);
  const worldRef = useRef<Container | null>(null);
  const gridRef = useRef<Graphics | null>(null);
  const workspaceRef = useRef<Graphics | null>(null);
  const objectsContainerRef = useRef<Container | null>(null);
  const drawingLayerRef = useRef<Graphics | null>(null);
  const selectionOverlayRef = useRef<Graphics | null>(null);
  const isPanning = useRef(false);
  const lastPan = useRef({ x: 0, y: 0 });
  const spaceHeld = useRef(false);
  // P5: Camera ref for deferred pan writes
  const panCameraRef = useRef({ x: 0, y: 0, zoom: 1 });
  // Persistent display object cache: maps object ID to its Pixi Container
  const displayCacheRef = useRef<Map<string, Container>>(new Map());
  // Text editing: tracks whether a commit/cancel is already in-progress so onBlur
  // doesn't double-fire when Enter/Escape already handled the action.
  const textEditCommittingRef = useRef(false);
  // Stores the original text content when entering edit mode, for Escape-revert.
  const textEditOriginalRef = useRef<string>("");

  const camera = useStore((s) => s.camera);
  const setCamera = useStore((s) => s.setCamera);
  const objects = useStore((s) => s.objects);
  const layers = useStore((s) => s.layers);
  const drawingObject = useStore((s) => s.drawingObject);
  const gridVisible = useStore((s) => s.gridVisible);
  const gridSize = useStore((s) => s.gridSize);
  const workspaceWidth = useStore((s) => s.workspaceWidth);
  const workspaceHeight = useStore((s) => s.workspaceHeight);
  const activeTool = useStore((s) => s.activeTool);
  const nodeEditState = useStore((s) => s.nodeEditState);
  const setNodeEditState = useStore((s) => s.setNodeEditState);
  const guides = useStore((s) => s.guides);
  // Text editing — scalar selectors only (never return new objects/arrays from useStore)
  const textEditingId = useStore((s) => s.textEditingId);
  const setTextEditingId = useStore((s) => s.setTextEditingId);
  const updateObject = useStore((s) => s.updateObject);
  const removeObjects = useStore((s) => s.removeObjects);
  const setActiveTool = useStore((s) => s.setActiveTool);

  // P7: Derived slice -- re-renders selection overlay when selected objects change.
  // Returns original store references so useShallow's === comparison is stable.
  const selectedTransforms = useStore(
    useShallow((s) => {
      return s.selectedIds
        .map((id) => s.objectsById.get(id))
        .filter((x): x is DesignObject => x != null);
    })
  );

  // The zoom the outlines are drawn for. It follows the camera only once the
  // zoom has been still for LINE_SETTLE_MS, so a run of zoom steps costs one
  // redraw of the shapes, not one per step. Until then the world's own scale
  // carries the lines. A scalar, safe from React Error 185.
  const [lineZoom, setLineZoom] = useState(() => useStore.getState().camera.zoom);
  useEffect(() => {
    if (camera.zoom === lineZoom) return;
    const timer = setTimeout(() => setLineZoom(camera.zoom), LINE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [camera.zoom, lineZoom]);
  // What the last objects pass was drawn from, to tell a restyle from an edit.
  const drawnFromRef = useRef<{
    objects: DesignObject[];
    layers: Layer[];
    lineZoom: number;
    textureTick: number;
  } | null>(null);
  // The grouped outlines that touched another of their group at the last objects pass.
  const sharedFillRef = useRef<Set<string>>(new Set());

  // Initialize Pixi.js
  useEffect(() => {
    if (!canvasRef.current || appRef.current) return;

    const app = new Application();
    // R2 F1: set synchronously by cleanup. Under StrictMode the first mount's
    // app is disposed before its init resolves; it must never go live.
    let disposed = false;
    // The display cache Map is never replaced, so capturing it here is the same object.
    const displayCache = displayCacheRef.current;
    const initPromise = app
      .init({
        preference: "webgl",
        resizeTo: canvasRef.current,
        background: CANVAS_COLOURS.offBed,
        antialias: true,
        resolution: window.devicePixelRatio || 1,
        autoDensity: true,
      })
      .then(() => {
        if (disposed || !canvasRef.current) return;
        canvasRef.current.appendChild(app.canvas as HTMLCanvasElement);
        appRef.current = app;

        const world = new Container();
        worldRef.current = world;
        app.stage.addChild(world);

        const workspace = new Graphics();
        workspaceRef.current = workspace;
        world.addChild(workspace);

        const grid = new Graphics();
        gridRef.current = grid;
        world.addChild(grid);

        const objectsContainer = new Container();
        objectsContainerRef.current = objectsContainer;
        world.addChild(objectsContainer);

        const drawingLayer = new Graphics();
        drawingLayerRef.current = drawingLayer;
        world.addChild(drawingLayer);

        const selectionOverlay = new Graphics();
        selectionOverlayRef.current = selectionOverlay;
        world.addChild(selectionOverlay);

        // Center workspace
        const cx = app.screen.width / 2;
        const cy = app.screen.height / 2;
        useStore.getState().setCamera({
          x: cx - (workspaceWidth * PX_PER_MM) / 2,
          y: cy - (workspaceHeight * PX_PER_MM) / 2,
          zoom: 1,
        });
        setPixiReady(true);
      })
      .catch((err) => console.error("Pixi.js init failed:", err));

    return () => {
      disposed = true;
      initPromise
        .then(() => {
          app.destroy(true);
          // R2 F1: only the app that owns the shared state may clear it. A
          // StrictMode app that never went live must not touch the live one's.
          if (appRef.current === app) {
            appRef.current = null;
            displayCache.clear();
            contentHashCache.clear();
            // Clear module-level caches — textures belong to the destroyed GPU context
            clearTextures();
          }
        })
        .catch((err) => console.error("Pixi.js destroy failed:", err));
    };
  }, []);

  // Update world transform when camera changes.
  // pixiReady is a real dependency, not lint: init's setCamera arrives through
  // zustand (sync lane) and renders BEFORE setPixiReady (a useState update from
  // a promise, default lane). This effect first runs with pixiReady false and
  // returns; without the dep it never reruns and the world sits at (0, 0).
  useEffect(() => {
    if (!pixiReady || !worldRef.current) return;
    worldRef.current.x = camera.x;
    worldRef.current.y = camera.y;
    worldRef.current.scale.set(camera.zoom);
  }, [camera, pixiReady]);

  // Draw grid
  useEffect(() => {
    if (!pixiReady || !gridRef.current) return;
    const g = gridRef.current;
    g.clear();
    if (!gridVisible) return;

    const w = workspaceWidth * PX_PER_MM;
    const h = workspaceHeight * PX_PER_MM;
    const step = gridSize * PX_PER_MM;
    // Written so that a size that is not a number is refused too.
    if (!(step > 0 && Math.max(w, h) / step <= MAX_GRID_LINES)) return;

    // Minor grid
    g.setStrokeStyle({ width: 0.5, color: 0xffffff, alpha: 0.06 });
    for (let x = 0; x <= w; x += step) {
      g.moveTo(x, 0).lineTo(x, h).stroke();
    }
    for (let y = 0; y <= h; y += step) {
      g.moveTo(0, y).lineTo(w, y).stroke();
    }

    // Major grid (every 10)
    const majorStep = step * 10;
    g.setStrokeStyle({ width: 1, color: 0xffffff, alpha: 0.12 });
    for (let x = 0; x <= w; x += majorStep) {
      g.moveTo(x, 0).lineTo(x, h).stroke();
    }
    for (let y = 0; y <= h; y += majorStep) {
      g.moveTo(0, y).lineTo(w, y).stroke();
    }
  }, [gridVisible, gridSize, workspaceWidth, workspaceHeight, pixiReady]);

  // Draw workspace boundary
  useEffect(() => {
    if (!pixiReady || !workspaceRef.current) return;
    const g = workspaceRef.current;
    g.clear();
    const w = workspaceWidth * PX_PER_MM;
    const h = workspaceHeight * PX_PER_MM;

    // Workspace background
    g.rect(0, 0, w, h).fill({ color: CANVAS_COLOURS.bed, alpha: 1 });
    // Workspace border
    g.setStrokeStyle({
      width: 1,
      color: CANVAS_COLOURS.bedOutline,
      alpha: CANVAS_COLOURS.bedOutlineAlpha,
    });
    g.rect(0, 0, w, h).stroke();
  }, [workspaceWidth, workspaceHeight, pixiReady]);

  // R2 F5: declared ABOVE the objects effect so the listener is in place
  // before the first objects render can start a texture load.
  useEffect(() => {
    setTextureReadyListener(() => setTextureTick((n) => n + 1));
    return () => setTextureReadyListener(null);
  }, []);

  // Draw objects with persistent cache (diff against previous state)
  useEffect(() => {
    if (!pixiReady || !objectsContainerRef.current) return;
    const container = objectsContainerRef.current;
    const cache = displayCacheRef.current;

    // P3: Dirty tracking -- only re-render changed objects during drag
    const dirty = getDirtyObjectIds();
    clearDirtyObjectIds();

    // A change of layers or of the settled zoom restyles every outline, so the
    // dirty set cannot narrow that pass. When the settled zoom is the only
    // thing that changed, text and images have nothing to redo.
    const last = drawnFromRef.current;
    const restyle = !!last && (last.layers !== layers || last.lineZoom !== lineZoom);
    const zoomOnly =
      !!last &&
      last.lineZoom !== lineZoom &&
      last.objects === objects &&
      last.layers === layers &&
      last.textureTick === textureTick;
    drawnFromRef.current = { objects, layers, lineZoom, textureTick };
    const byIndex = layersByIndex(layers);
    const lineWidth = canvasLineWidth(lineZoom);

    // W1b: group composition (translation + rotation; path/line points are
    // GROUP-LOCAL) lives in lib/geometry's composeGroupChild — the ONE
    // function shared with gcodeGen's flatten, so screen and cut agree.
    const leaves: Array<{ key: string; obj: DesignObject }> = [];
    for (const obj of objects) {
      for (const leaf of drawnLeaves(obj, layers)) leaves.push(leaf);
    }
    // A grouped outline's tint depends on whether it touches another outline
    // of its group, so that is settled before anything is drawn. A leaf for
    // which it changed is redrawn even when the dirty set does not name it.
    const sharedFill = sharedFillLeaves(leaves, byIndex, layers);
    const lastSharedFill = sharedFillRef.current;
    sharedFillRef.current = sharedFill;

    // Build set of IDs that should be visible this frame
    // Group leaves are keyed by full id path: "outer/inner/leaf" (depth 1: "groupId/childId")
    const activeIds = new Set<string>();

    // Worked out only for a shape that is about to be drawn.
    function burnOf(key: string, obj: DesignObject) {
      const layer = burnLayer(obj, byIndex, layers);
      return solidBurn(obj, layer, burnGrouping(key, obj, layer, sharedFill), key);
    }

    function ensureDisplayObject(key: string, obj: DesignObject) {
      activeIds.add(key);
      const existing = cache.get(key);
      if (existing) {
        const groupMoved = sharedFill.has(key) !== lastSharedFill.has(key);
        // P3: If dirty set is non-empty and this object isn't dirty, skip re-render
        if (!restyle && !groupMoved && dirty.size > 0 && !dirty.has(obj.id)) {
          return;
        }
        // Update existing: clear and re-render (cheaper than full teardown/rebuild)
        if (existing instanceof Graphics) {
          (existing as Graphics).clear();
          renderObject(existing as Graphics, obj, byIndex, lineWidth, burnOf(key, obj));
          applyObjectRotation(existing, obj.transform);
        } else if (!zoomOnly) {
          // P8: Content hash for text/image -- skip destroy+rebuild when only transform changed
          const hash = contentHash(obj, byIndex);
          // Content unchanged -- just update transform position. R2 F4: template
          // text (a plain Container) cannot be moved in place and falls through.
          if (contentHashCache.get(key) === hash && applyTextImageTransform(existing, obj)) {
            return;
          }
          // Content changed -- destroy and rebuild
          cache.delete(key);
          container.removeChild(existing);
          existing.destroy({ children: true });
          const newEl =
            obj.type === "text"
              ? renderTextObject(obj, byIndex)
              : obj.type === "image"
                ? renderImageObject(obj)
                : null;
          if (newEl) {
            contentHashCache.set(key, hash);
            applyObjectRotation(newEl, obj.transform);
            container.addChild(newEl);
            cache.set(key, newEl);
          }
        }
      } else {
        // Create new display object
        let el: Container | null;
        if (obj.type === "text") {
          el = renderTextObject(obj, byIndex);
          if (el) contentHashCache.set(key, contentHash(obj, byIndex));
        } else if (obj.type === "image") {
          el = renderImageObject(obj);
          if (el) contentHashCache.set(key, contentHash(obj, byIndex));
        } else {
          const g = new Graphics();
          renderObject(g, obj, byIndex, lineWidth, burnOf(key, obj));
          el = g;
        }
        if (el) {
          applyObjectRotation(el, obj.transform);
          container.addChild(el);
          cache.set(key, el);
        }
      }
    }

    for (const leaf of leaves) ensureDisplayObject(leaf.key, leaf.obj);

    // Remove stale entries
    for (const [key, displayObj] of cache) {
      if (!activeIds.has(key)) {
        container.removeChild(displayObj);
        displayObj.destroy({ children: true });
        cache.delete(key);
        contentHashCache.delete(key); // P8: clean up hash cache
      }
    }

    // Evict unused GPU textures (keyed by object ID). Plain recursive id walk
    // over every object regardless of visibility — images at any group depth.
    const activeImageIds = new Set<string>();
    const collectImageIds = (o: DesignObject, set: Set<string>) => {
      if (o.imageData) set.add(o.id);
      if (o.children) for (const c of o.children) collectImageIds(c, set);
    };
    for (const obj of objects) collectImageIds(obj, activeImageIds);
    evictTextures(activeImageIds);
    // textureTick is read only to rerun this effect when a decode settles.
    void textureTick;
  }, [objects, layers, pixiReady, textureTick, lineZoom]);

  // Draw temporary drawing object
  useEffect(() => {
    if (!pixiReady || !drawingLayerRef.current) return;
    const g = drawingLayerRef.current;
    g.clear();
    if (drawingObject) {
      const byIndex = layersByIndex(layers);
      const burn = solidBurn(drawingObject, burnLayer(drawingObject, byIndex, layers), "alone");
      renderObject(g, drawingObject, byIndex, canvasLineWidth(lineZoom), burn);
    }
  }, [drawingObject, layers, lineZoom, pixiReady]);

  // Draw selection indicators + handles + marquee (P7: uses derived slice)
  useEffect(() => {
    if (!pixiReady || !selectionOverlayRef.current) return;
    const g = selectionOverlayRef.current;
    g.clear();
    g.removeChildren();

    // Per-object selection outlines. White on a dark halo, never a layer's
    // colour: a colour on the canvas means a layer and nothing else. A large
    // selection draws none of them, only the one box round it all below.
    const ownBoxes = selectedTransforms.length <= MAX_SELECTION_BOXES ? selectedTransforms : [];
    for (const sel of ownBoxes) {
      if (!sel) continue;
      const t = sel.transform;
      const px = t.x * PX_PER_MM;
      const py = t.y * PX_PER_MM;
      const pw = t.width * PX_PER_MM;
      const ph = t.height * PX_PER_MM;
      const rot = ((t.rotation || 0) * Math.PI) / 180;

      const outline = () => {
        if (rot !== 0) {
          // Draw rotated bounding box (R2 core-16: the same corners the handles use)
          const o = orientedHandlePoints(t, 0);
          const corners = [o.nw, o.ne, o.se, o.sw].map((c) => [c.x * PX_PER_MM, c.y * PX_PER_MM]);
          g.moveTo(corners[0][0], corners[0][1]);
          for (let i = 1; i < 4; i++) g.lineTo(corners[i][0], corners[i][1]);
          g.closePath().stroke();
        } else {
          g.rect(px, py, pw, ph).stroke();
        }
      };
      // The halo is the 1 px line widened by 1 px on each side, drawn first.
      g.setStrokeStyle({
        width: 3 / camera.zoom,
        color: CANVAS_COLOURS.selectionHalo,
        alpha: CANVAS_COLOURS.selectionHaloAlpha,
      });
      outline();
      g.setStrokeStyle({
        width: 1 / camera.zoom,
        color: CANVAS_COLOURS.selection,
        alpha: CANVAS_COLOURS.selectionAlpha,
      });
      outline();

      // Lock indicator
      if (sel.locked) {
        const lockSize = 10 / camera.zoom;
        const lx = px + pw - lockSize - 2 / camera.zoom;
        const ly = py + 2 / camera.zoom;
        g.rect(lx, ly, lockSize, lockSize).fill({ color: 0xff8000, alpha: 0.6 });
      }
    }

    // Group bounding box with handles (when anything is selected)
    if (selectedTransforms.length > 0) {
      const bbox = getSelectionBBox();
      if (bbox) {
        // Multi-selection bounding box
        if (selectedTransforms.length > 1) {
          const bx = bbox.x * PX_PER_MM;
          const by = bbox.y * PX_PER_MM;
          const bw = bbox.w * PX_PER_MM;
          const bh = bbox.h * PX_PER_MM;
          g.setStrokeStyle({
            width: 3 / camera.zoom,
            color: CANVAS_COLOURS.selectionHalo,
            alpha: CANVAS_COLOURS.selectionHaloAlpha,
          });
          g.rect(bx, by, bw, bh).stroke();
          g.setStrokeStyle({
            width: 1 / camera.zoom,
            color: CANVAS_COLOURS.selection,
            alpha: CANVAS_COLOURS.selectionAlpha,
          });
          g.rect(bx, by, bw, bh).stroke();
        }

        const handleSize = 6 / camera.zoom;
        const hs = handleSize / 2;
        const edgeSize = 4 / camera.zoom;
        const ehs = edgeSize / 2;
        const rotateOffsetMm = screenPxToMm(ROTATE_HANDLE_OFFSET_PX, camera.zoom);

        if (selectedTransforms.length === 1) {
          // R1b: single-select — draw handles on the ROTATED rectangle
          const sel = selectedTransforms[0];
          const t = sel.transform;
          const handles = orientedHandlePoints(t, rotateOffsetMm);

          // Helper: convert mm handle pos to px
          const toPx = (pt: { x: number; y: number }) => ({
            x: pt.x * PX_PER_MM,
            y: pt.y * PX_PER_MM,
          });

          // Corner handles
          for (const key of ["nw", "ne", "sw", "se"] as const) {
            const { x: cx, y: cy } = toPx(handles[key]);
            g.rect(cx - hs, cy - hs, handleSize, handleSize).fill({ color: 0xffffff });
            g.setStrokeStyle({ width: 1 / camera.zoom, color: 0x4a90e2, alpha: 1 });
            g.rect(cx - hs, cy - hs, handleSize, handleSize).stroke();
          }

          // Edge midpoint handles
          for (const key of ["n", "s", "w", "e"] as const) {
            const { x: cx, y: cy } = toPx(handles[key]);
            g.rect(cx - ehs, cy - ehs, edgeSize, edgeSize).fill({ color: 0xffffff });
            g.setStrokeStyle({ width: 0.5 / camera.zoom, color: 0x4a90e2, alpha: 1 });
            g.rect(cx - ehs, cy - ehs, edgeSize, edgeSize).stroke();
          }

          // Rotation handle — stem from top-center (handles.n) to rotate anchor
          const { x: nx, y: ny } = toPx(handles.n);
          const { x: rx, y: ry } = toPx(handles.rotate);
          const rotR = 4 / camera.zoom;
          g.setStrokeStyle({ width: 0.5 / camera.zoom, color: 0x4a90e2, alpha: 0.6 });
          g.moveTo(nx, ny)
            .lineTo(rx, ry + rotR)
            .stroke();
          g.circle(rx, ry, rotR).fill({ color: 0xffffff });
          g.setStrokeStyle({ width: 1 / camera.zoom, color: 0x4a90e2, alpha: 1 });
          g.circle(rx, ry, rotR).stroke();
        } else {
          // Multi-select: AABB-based handles (unchanged)
          const bx = bbox.x * PX_PER_MM;
          const by = bbox.y * PX_PER_MM;
          const bw = bbox.w * PX_PER_MM;
          const bh = bbox.h * PX_PER_MM;

          // Corner handles
          const corners = [
            [bx, by],
            [bx + bw, by],
            [bx, by + bh],
            [bx + bw, by + bh],
          ];
          for (const [cx, cy] of corners) {
            g.rect(cx - hs, cy - hs, handleSize, handleSize).fill({ color: 0xffffff });
            g.setStrokeStyle({ width: 1 / camera.zoom, color: 0x4a90e2, alpha: 1 });
            g.rect(cx - hs, cy - hs, handleSize, handleSize).stroke();
          }

          // Edge midpoint handles
          const edges = [
            [bx + bw / 2, by],
            [bx + bw / 2, by + bh],
            [bx, by + bh / 2],
            [bx + bw, by + bh / 2],
          ];
          for (const [cx, cy] of edges) {
            g.rect(cx - ehs, cy - ehs, edgeSize, edgeSize).fill({ color: 0xffffff });
            g.setStrokeStyle({ width: 0.5 / camera.zoom, color: 0x4a90e2, alpha: 1 });
            g.rect(cx - ehs, cy - ehs, edgeSize, edgeSize).stroke();
          }

          // Rotation handle
          const rotY = by - ROTATE_HANDLE_OFFSET_PX / camera.zoom;
          const rotR = 4 / camera.zoom;
          g.setStrokeStyle({ width: 0.5 / camera.zoom, color: 0x4a90e2, alpha: 0.6 });
          g.moveTo(bx + bw / 2, by)
            .lineTo(bx + bw / 2, rotY + rotR)
            .stroke();
          g.circle(bx + bw / 2, rotY, rotR).fill({ color: 0xffffff });
          g.setStrokeStyle({ width: 1 / camera.zoom, color: 0x4a90e2, alpha: 1 });
          g.circle(bx + bw / 2, rotY, rotR).stroke();
        }
      }
    }
    // --- Node editing overlay ---
    if (activeTool === "node" && nodeEditState.pathId) {
      const pathObj = useStore.getState().objectsById.get(nodeEditState.pathId);
      if (!pathObj || !pathObj.points) {
        // Stale state -- path was deleted
        setNodeEditState({ pathId: null, selectedNodeIndex: null });
      } else {
        // R2 F7: draw nodes where the path is drawn (rotated about its centre).
        const pts = pathPointsToWorld(pathObj);
        const handleRadius = 4 / camera.zoom;
        const anchorSize = 6 / camera.zoom;
        const ahs = anchorSize / 2;

        for (let i = 0; i < pts.length; i++) {
          const pt = pts[i];
          const px = pt.x * PX_PER_MM;
          const py = pt.y * PX_PER_MM;

          // Draw handle lines and circles
          if (pt.handleIn) {
            const hx = pt.handleIn.x * PX_PER_MM;
            const hy = pt.handleIn.y * PX_PER_MM;
            g.setStrokeStyle({ width: 0.5 / camera.zoom, color: 0x888888, alpha: 0.8 });
            g.moveTo(px, py).lineTo(hx, hy).stroke();
            g.circle(hx, hy, handleRadius).fill({ color: 0x4a90e2, alpha: 1 });
          }
          if (pt.handleOut) {
            const hx = pt.handleOut.x * PX_PER_MM;
            const hy = pt.handleOut.y * PX_PER_MM;
            g.setStrokeStyle({ width: 0.5 / camera.zoom, color: 0x888888, alpha: 0.8 });
            g.moveTo(px, py).lineTo(hx, hy).stroke();
            g.circle(hx, hy, handleRadius).fill({ color: 0x4a90e2, alpha: 1 });
          }

          // Draw anchor square
          const isSelected = nodeEditState.selectedNodeIndex === i;
          if (isSelected) {
            g.rect(px - ahs, py - ahs, anchorSize, anchorSize).fill({ color: 0x4a90e2, alpha: 1 });
          } else {
            g.rect(px - ahs, py - ahs, anchorSize, anchorSize).fill({ color: 0xffffff, alpha: 1 });
            g.setStrokeStyle({ width: 1 / camera.zoom, color: 0x4a90e2, alpha: 1 });
            g.rect(px - ahs, py - ahs, anchorSize, anchorSize).stroke();
          }
        }
      }
    }
    // --- Measure overlay ---
    // Reads module-level measureState (NOT a useStore selector — Error-185-safe).
    // measureTick in the dep array forces this effect to re-run on every hover move.
    {
      const ms = getMeasureState();
      if (ms.active) {
        if (ms.diameterLabel !== null) {
          // Direct ellipse click: show diameter label at cursor center
          // (no line, just a text readout near the center of the screen)
          const labelStyle = new TextStyle({
            fontSize: 12,
            fill: 0xffd166,
            fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
          });
          const label = new Text({ text: ms.diameterLabel, style: labelStyle });
          // Position relative to the hoverPt if available, else center of canvas
          if (ms.hoverPt) {
            label.x = ms.hoverPt.x * PX_PER_MM + 8 / camera.zoom;
            label.y = ms.hoverPt.y * PX_PER_MM - 16 / camera.zoom;
          } else {
            label.x = 8 / camera.zoom;
            label.y = 8 / camera.zoom;
          }
          label.scale.set(1 / camera.zoom);
          g.addChild(label as unknown as Parameters<typeof g.addChild>[0]);
        } else if (ms.p1 !== null) {
          // Line measurement: draw segment from p1 to p2 (or hoverPt for live preview)
          const endPt = ms.p2 ?? ms.hoverPt;
          if (endPt) {
            const p1px = ms.p1.x * PX_PER_MM;
            const p1py = ms.p1.y * PX_PER_MM;
            const endpx = endPt.x * PX_PER_MM;
            const endpy = endPt.y * PX_PER_MM;

            // Draw measure line
            g.setStrokeStyle({ width: 1 / camera.zoom, color: 0xffd166, alpha: 0.9 });
            g.moveTo(p1px, p1py).lineTo(endpx, endpy).stroke();

            // Endpoint dots
            const dotR = 3 / camera.zoom;
            g.circle(p1px, p1py, dotR).fill({ color: 0xffd166, alpha: 1 });
            g.circle(endpx, endpy, dotR).fill({ color: 0xffd166, alpha: 1 });

            // Label at midpoint
            const midPx = (p1px + endpx) / 2;
            const midPy = (p1py + endpy) / 2;
            const dist = measureDistance(ms.p1, endPt);
            const angle = measureAngleDeg(ms.p1, endPt);
            const labelText = formatMeasureLabel(dist, angle);
            const labelStyle = new TextStyle({
              fontSize: 12,
              fill: 0xffd166,
              fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
            });
            const label = new Text({ text: labelText, style: labelStyle });
            label.x = midPx + 6 / camera.zoom;
            label.y = midPy - 16 / camera.zoom;
            label.scale.set(1 / camera.zoom);
            g.addChild(label as unknown as Parameters<typeof g.addChild>[0]);
          } else {
            // Only p1 set, no hover yet: draw p1 dot
            const p1px = ms.p1.x * PX_PER_MM;
            const p1py = ms.p1.y * PX_PER_MM;
            const dotR = 3 / camera.zoom;
            g.circle(p1px, p1py, dotR).fill({ color: 0xffd166, alpha: 1 });
          }
        }
      }
    }
  }, [selectedTransforms, camera.zoom, activeTool, nodeEditState, measureTick, pixiReady]);

  // Track marquee box for HTML overlay rendering
  const marqueeRef = useRef<{
    x: number;
    y: number;
    w: number;
    h: number;
    dir: "ltr" | "rtl";
  } | null>(null);

  // Space key for pan mode
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space" && !e.repeat) {
        spaceHeld.current = true;
        if (canvasRef.current) canvasRef.current.style.cursor = "grab";
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spaceHeld.current = false;
        if (canvasRef.current) canvasRef.current.style.cursor = getCursor(activeTool);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [activeTool]);

  // Capture original text content when entering text edit mode (for Escape-revert)
  // and snapshot the store for undo.
  useEffect(() => {
    if (textEditingId) {
      const store = useStore.getState();
      const obj = store.objectsById.get(textEditingId);
      textEditOriginalRef.current = obj?.text ?? "";
      store.beginPropertyEdit();
    }
  }, [textEditingId]);

  // Scroll and pinch. Native listeners, because React's wheel is passive and
  // cannot prevent the default. The camera is read from the store each time, so
  // no event in a quick run is lost between renders.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    // While a button is held, with any tool, the bed stays still: whatever the
    // press is drawing or dragging must not have it slide away underneath, and a
    // pan writes the camera when it ends, undoing any move made here.
    let releasedPress: typeof gestureRef.current = null;
    const isBusy = () => gestureRef.current !== null && gestureRef.current !== releasedPress;
    // A text press is let go over its new text box, where the canvas cannot hear.
    const handleRelease = (e: PointerEvent) => {
      if (gestureRef.current?.pointerId === e.pointerId) releasedPress = gestureRef.current;
    };

    // Whether the Ctrl key itself is down. A pinch that arrives as a wheel says
    // Ctrl too, with no key pressed.
    let ctrlDown = false;
    const handleCtrl = (e: KeyboardEvent) => {
      if (e.key === "Control") ctrlDown = e.type === "keydown";
    };
    const handleBlur = () => {
      ctrlDown = false;
    };

    // The swipe in progress: how far it has gone each way, whether Cmd or Ctrl
    // was held as it began, and its last event.
    let across = 0;
    let along = 0;
    let withKey = false;
    let lastAt = -Infinity;
    // The scale last seen of the pinch in progress. Null when there is none.
    let pinchScale: number | null = null;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      // The same pinch, already counted from WebKit's own events.
      if (e.ctrlKey && pinchScale !== null) return;
      if (isBusy()) return;
      const isPinch = e.ctrlKey && !ctrlDown;
      // A pinch that arrives as a wheel says nothing about a swipe's direction.
      if (!isPinch) {
        if (e.timeStamp - lastAt > SWIPE_QUIET_MS) {
          across = along = 0;
          // Kept for the whole swipe: a swipe coasts on after the fingers lift,
          // and a key pressed or let go meanwhile is not about the swipe.
          withKey = e.metaKey || e.ctrlKey;
        }
        lastAt = e.timeStamp;
        // A swipe's axis is the one it has travelled further along, fixed once
        // it has gone a little way, so a stray event at either end cannot turn a
        // sideways swipe into a zoom. A tie has not shown an axis yet.
        if (Math.max(across, along) < SWIPE_LOCK_DELTA || across === along) {
          const { dx, dy } = wheelPixels(e);
          across += Math.abs(dx);
          along += Math.abs(dy);
        }
      }
      const rect = el.getBoundingClientRect();
      const { camera: from, setCamera: moveCamera } = useStore.getState();
      const to = wheelCamera(
        from,
        {
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          pinch: isPinch,
          zoomKey: withKey,
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
          // A tie is sideways, and one unit of vertical travel is noise.
          vertical: along > across && along > 1,
        },
        readCanvasScroll()
      );
      if (to !== from) moveCamera(to);
    };

    const handlePinchStart = () => {
      pinchScale = 1;
    };
    const handlePinchChange = (event: Event) => {
      event.preventDefault();
      if (pinchScale === null) return;
      const e = event as PinchEvent;
      const factor = e.scale / pinchScale;
      if (!(factor > 0 && Number.isFinite(factor))) return;
      // Kept up to date through a drag, so its end does not release a jump.
      pinchScale = e.scale;
      if (isBusy()) return;
      const rect = el.getBoundingClientRect();
      const { camera: from, setCamera: moveCamera } = useStore.getState();
      // Nothing here proves the event says where it is. Without that, the middle.
      const { clientX = NaN, clientY = NaN } = e;
      const placed = Number.isFinite(clientX) && Number.isFinite(clientY);
      const x = placed ? clientX - rect.left : rect.width / 2;
      const y = placed ? clientY - rect.top : rect.height / 2;
      const to = zoomAt(from, factor, x, y);
      if (to !== from) moveCamera(to);
    };
    // On the window: a pinch over a panel must not zoom the page either, and one
    // that ends off the canvas has still ended.
    const preventPageZoom = (e: Event) => e.preventDefault();
    const handlePinchEnd = () => {
      pinchScale = null;
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    el.addEventListener("gesturestart", handlePinchStart);
    el.addEventListener("gesturechange", handlePinchChange);
    window.addEventListener("gesturestart", preventPageZoom);
    window.addEventListener("gestureend", handlePinchEnd);
    window.addEventListener("pointerup", handleRelease, true);
    window.addEventListener("pointercancel", handleRelease, true);
    window.addEventListener("keydown", handleCtrl, true);
    window.addEventListener("keyup", handleCtrl, true);
    window.addEventListener("blur", handleBlur);
    return () => {
      el.removeEventListener("wheel", handleWheel);
      el.removeEventListener("gesturestart", handlePinchStart);
      el.removeEventListener("gesturechange", handlePinchChange);
      window.removeEventListener("gesturestart", preventPageZoom);
      window.removeEventListener("gestureend", handlePinchEnd);
      window.removeEventListener("pointerup", handleRelease, true);
      window.removeEventListener("pointercancel", handleRelease, true);
      window.removeEventListener("keydown", handleCtrl, true);
      window.removeEventListener("keyup", handleCtrl, true);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  // Escape can end a drag from the keyboard: drop what was drawn for it now,
  // not at the next pointer move.
  useEffect(
    () =>
      onGestureCancel(() => {
        marqueeRef.current = null;
        setRotationReadout(null);
        setOverlayTick((n) => n + 1);
        if (canvasRef.current) {
          canvasRef.current.style.cursor = getCursor(useStore.getState().activeTool);
        }
      }),
    []
  );

  // The one way a press ends: a release, a cancel, or any sign the button is up.
  // No position is read here, so the artwork stays where it was last drawn.
  const endGesture = useCallback(
    (e: React.PointerEvent) => {
      gestureRef.current = null;
      if (isPanning.current) {
        // P5: Single sync to Zustand store when pan ends
        setCamera(panCameraRef.current);
        isPanning.current = false;
        if (canvasRef.current) {
          canvasRef.current.style.cursor = spaceHeld.current ? "grab" : getCursor(activeTool);
        }
        return;
      }

      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const worldX = (e.clientX - rect.left - camera.x) / camera.zoom / PX_PER_MM;
      const worldY = (e.clientY - rect.top - camera.y) / camera.zoom / PX_PER_MM;
      handleViewportPointerUp(worldX, worldY, e);
      marqueeRef.current = null;
      // R3: clear rotation readout on pointer-up
      setRotationReadout(null);
      // R2: reset cursor to tool default after drag ends
      if (canvasRef.current) {
        canvasRef.current.style.cursor = getCursor(activeTool);
      }
    },
    [camera, activeTool, setCamera]
  );

  // Mouse handlers for pan + tools
  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      const held = gestureRef.current;
      if (held) {
        // A second pointer cannot take over a drag.
        if (held.pointerId !== e.pointerId) return;
        // The same pointer pressing again means its release never arrived.
        endGesture(e);
      }
      // On macOS Ctrl+press is a right-click: it starts nothing.
      if (e.button === 0 && e.ctrlKey && isMac()) return;

      // Middle-button pan, spacebar-held pan, OR pan-tool left-drag all enter the same
      // isPanning / panCameraRef deferred-write path (no new camera math).
      const tool = useStore.getState().activeTool;
      const pans = e.button === 1 || (e.button === 0 && (spaceHeld.current || tool === "pan"));
      if (!pans) {
        if (e.button !== 0) return;
        // If text editing is active, let the input's blur handler commit the edit.
        // Bail here to avoid processing a canvas action before blur fires.
        if (useStore.getState().textEditingId !== null) return;
      }

      gestureRef.current = {
        pointerId: e.pointerId,
        button: e.button === 1 ? 4 : 1,
        reportsButtons: !!e.buttons,
      };
      // Keep the moves and the release coming when the pointer leaves the canvas.
      // Not for the text tool, whose press hands over to its text box.
      if (pans || tool !== "text") canvasRef.current?.setPointerCapture?.(e.pointerId);

      if (pans) {
        isPanning.current = true;
        lastPan.current = { x: e.clientX, y: e.clientY };
        // P5: Initialize pan camera ref from current camera state
        panCameraRef.current = { ...useStore.getState().camera };
        if (canvasRef.current) canvasRef.current.style.cursor = "grabbing";
        return;
      }

      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const worldX = (e.clientX - rect.left - camera.x) / camera.zoom / PX_PER_MM;
      const worldY = (e.clientY - rect.top - camera.y) / camera.zoom / PX_PER_MM;
      handleViewportPointerDown(worldX, worldY, e);
      // Jen-2: show grabbing cursor immediately on rotate-handle drag start
      if (canvasRef.current && getActiveDragHandle() === "rotate") {
        canvasRef.current.style.cursor = "grabbing";
      }
    },
    [camera, endGesture]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      const held = gestureRef.current;
      if (held) {
        if (e.pointerId !== held.pointerId) return;
        // The button is up and no release came: end here, without this position.
        // Only trusted from an engine that reported the button on the press.
        if (held.reportsButtons && (e.buttons & held.button) === 0) {
          endGesture(e);
          return;
        }
      }

      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;

      if (isPanning.current) {
        // P5: Direct Pixi update during pan -- no Zustand writes until pointer-up
        const dx = e.clientX - lastPan.current.x;
        const dy = e.clientY - lastPan.current.y;
        lastPan.current = { x: e.clientX, y: e.clientY };
        panCameraRef.current = {
          x: panCameraRef.current.x + dx,
          y: panCameraRef.current.y + dy,
          zoom: panCameraRef.current.zoom,
        };
        if (worldRef.current) {
          worldRef.current.x = panCameraRef.current.x;
          worldRef.current.y = panCameraRef.current.y;
        }
        return;
      }

      const worldX = (e.clientX - rect.left - camera.x) / camera.zoom / PX_PER_MM;
      const worldY = (e.clientY - rect.top - camera.y) / camera.zoom / PX_PER_MM;
      setCursorPosition({ x: Math.round(worldX * 100) / 100, y: Math.round(worldY * 100) / 100 });
      handleViewportPointerMove(worldX, worldY, e);

      // Measure live-preview: bump the scalar tick so the selectionOverlay effect
      // re-runs with the updated hoverPt. This is a scalar useState (not a new-object
      // useStore selector) — Error-185-safe, mirrors the rotationReadout pattern.
      if (useStore.getState().activeTool === "measure") {
        setMeasureTick((t) => t + 1);
      }

      // R2: hover cursor — single-select, select tool, not panning, not marquee.
      // Written via direct DOM to avoid Error-185 (never return fresh object from useStore).
      if (canvasRef.current && !isPanning.current) {
        const store = useStore.getState();
        const dragging = isPointerDragging();
        const marqueeActive = getMarqueeState() !== null;
        if (
          store.activeTool === "select" &&
          store.selectedIds.length === 1 &&
          !dragging &&
          !marqueeActive
        ) {
          const rot = store.objectsById.get(store.selectedIds[0])?.transform.rotation || 0;
          const handle = hitTestHandle(worldX, worldY, store.camera.zoom);
          canvasRef.current.style.cursor = getHandleCursor(handle, rot);
        } else if (!dragging) {
          canvasRef.current.style.cursor = getCursor(store.activeTool);
        }
      }

      // Update marquee overlay
      const marquee = getMarqueeState();
      if (marquee) {
        const sx = Math.min(marquee.startX, worldX);
        const sy = Math.min(marquee.startY, worldY);
        const sw = Math.abs(worldX - marquee.startX);
        const sh = Math.abs(worldY - marquee.startY);
        marqueeRef.current = { x: sx, y: sy, w: sw, h: sh, dir: marquee.direction };
        setOverlayTick((n) => n + 1);
      } else {
        marqueeRef.current = null;
      }

      // R3: live rotation readout — only during a rotate handle drag (not resize)
      if (isDraggingRotateHandle()) {
        const curStore = useStore.getState();
        if (curStore.selectedIds.length === 1) {
          const obj = curStore.objectsById.get(curStore.selectedIds[0]);
          if (obj) {
            setRotationReadout(Math.round(obj.transform.rotation));
          } else {
            setRotationReadout(null);
          }
        } else {
          setRotationReadout(null);
        }
      } else {
        setRotationReadout(null);
      }
    },
    [camera, setCamera, setMeasureTick, endGesture]
  );

  // Release and pointercancel. Another pointer's is not ours to end.
  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (gestureRef.current?.pointerId === e.pointerId) endGesture(e);
    },
    [endGesture]
  );

  // Derive the object currently being text-edited (stable: objects array is already selected above)
  const textEditingObj =
    textEditingId != null ? (objects.find((o) => o.id === textEditingId) ?? null) : null;

  // Compute marquee screen rect for overlay
  const mq = marqueeRef.current;
  const marqueeStyle: React.CSSProperties | null = mq
    ? {
        position: "absolute",
        left: camera.x + mq.x * PX_PER_MM * camera.zoom,
        top: camera.y + mq.y * PX_PER_MM * camera.zoom,
        width: mq.w * PX_PER_MM * camera.zoom,
        height: mq.h * PX_PER_MM * camera.zoom,
        border: `1px solid ${mq.dir === "ltr" ? "rgba(74,144,226,0.8)" : "rgba(78,226,74,0.8)"}`,
        background: mq.dir === "ltr" ? "rgba(74,144,226,0.1)" : "rgba(78,226,74,0.1)",
        pointerEvents: "none",
        zIndex: 5,
      }
    : null;

  return (
    <div style={{ width: "100%", height: "100%", position: "relative" }}>
      <div
        ref={canvasRef}
        style={{
          width: "100%",
          height: "100%",
          cursor: getCursor(activeTool),
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={(e) => {
          // Only the canvas's own capture: a child losing one bubbles here too.
          if (e.target === e.currentTarget) handlePointerUp(e);
        }}
        onDoubleClick={(e) => {
          const rect = canvasRef.current?.getBoundingClientRect();
          if (!rect) return;
          const worldX = (e.clientX - rect.left - camera.x) / camera.zoom / PX_PER_MM;
          const worldY = (e.clientY - rect.top - camera.y) / camera.zoom / PX_PER_MM;
          handleViewportDoubleClick(worldX, worldY);
        }}
        onPointerDownCapture={disarmPositionLaser}
        onClick={(e) => {
          const rect = canvasRef.current?.getBoundingClientRect();
          if (!rect) return;
          handleViewportClick(
            (e.clientX - rect.left - camera.x) / camera.zoom / PX_PER_MM,
            (e.clientY - rect.top - camera.y) / camera.zoom / PX_PER_MM
          );
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          // A menu opening over a live left-button drag would take its release.
          if (gestureRef.current?.button === 1 && isGestureLive()) return;
          const rect = canvasRef.current?.getBoundingClientRect();
          if (!rect) return;
          selectForContextMenu(
            (e.clientX - rect.left - camera.x) / camera.zoom / PX_PER_MM,
            (e.clientY - rect.top - camera.y) / camera.zoom / PX_PER_MM
          );
          if (useStore.getState().selectedIds.length > 0) {
            setContextMenu({ x: e.clientX, y: e.clientY });
          }
        }}
      />
      {marqueeStyle && <div style={marqueeStyle} />}
      {/* An empty bed says what to do. It takes no clicks and no drops. */}
      {objects.length === 0 && !drawingObject && (
        <div
          data-testid="empty-bed-prompt"
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "6px",
            textAlign: "center",
            pointerEvents: "none",
            zIndex: 4,
          }}
        >
          <div style={{ fontSize: "var(--text-md)", color: "var(--text-secondary)" }}>
            Drop an SVG, DXF, PDF or image here
          </div>
          <div style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>
            or use File &gt; Open
          </div>
        </div>
      )}
      {/* Right-click context menu */}
      {contextMenu && (
        <>
          <div
            style={{ position: "fixed", inset: 0, zIndex: 100 }}
            onClick={() => setContextMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setContextMenu(null);
            }}
          />
          <ContextMenuContent
            x={contextMenu.x}
            y={contextMenu.y}
            onClose={() => setContextMenu(null)}
          />
        </>
      )}
      {/* R3: Live rotation readout during rotate drag */}
      {rotationReadout !== null && (
        <div
          style={{
            position: "absolute",
            bottom: "12px",
            left: "50%",
            transform: "translateX(-50%)",
            background: "var(--bg-panel)",
            color: "var(--text-primary)",
            fontSize: "12px",
            padding: "4px 10px",
            borderRadius: "var(--radius-sm)",
            border: "1px solid var(--border)",
            pointerEvents: "none",
            zIndex: 10,
            letterSpacing: "0.3px",
          }}
        >
          {rotationReadout}°
        </div>
      )}
      {/* Smart alignment guides */}
      {guides.map((g, i) =>
        g.type === "v" ? (
          <div
            key={`guide-${i}`}
            style={{
              position: "absolute",
              left: camera.x + g.pos * PX_PER_MM * camera.zoom,
              top: 0,
              width: "1px",
              height: "100%",
              background: "rgba(255, 100, 100, 0.6)",
              pointerEvents: "none",
              zIndex: 6,
            }}
          />
        ) : (
          <div
            key={`guide-${i}`}
            style={{
              position: "absolute",
              left: 0,
              width: "100%",
              top: camera.y + g.pos * PX_PER_MM * camera.zoom,
              height: "1px",
              background: "rgba(255, 100, 100, 0.6)",
              pointerEvents: "none",
              zIndex: 6,
            }}
          />
        )
      )}
      {/* Text editing HTML overlay — absolutely positioned over the canvas, not a Pixi object */}
      {textEditingObj &&
        (() => {
          const fontSize = textEditingObj.fontSize ?? 16;
          const screenX = textEditingObj.transform.x * PX_PER_MM * camera.zoom + camera.x;
          const screenY = textEditingObj.transform.y * PX_PER_MM * camera.zoom + camera.y;

          const handleCommit = () => {
            const store = useStore.getState();
            const obj = store.textEditingId ? store.objectsById.get(store.textEditingId) : null;
            if (obj && (!obj.text || !obj.text.trim())) {
              removeObjects([obj.id]);
            }
            store.commitPropertyEdit();
            setTextEditingId(null);
            setActiveTool("select");
          };

          const handleCancel = () => {
            const store = useStore.getState();
            const obj = store.textEditingId ? store.objectsById.get(store.textEditingId) : null;
            if (obj) {
              const original = textEditOriginalRef.current;
              if (!original || !original.trim()) {
                removeObjects([obj.id]);
              } else {
                updateObject(obj.id, { text: original });
              }
            }
            store.commitPropertyEdit();
            setTextEditingId(null);
            setActiveTool("select");
          };

          const align = textEditingObj.textAlign ?? "left";

          return (
            <textarea
              key={textEditingObj.id}
              autoFocus
              title="Shift+Enter to confirm, Escape to cancel"
              value={textEditingObj.text ?? ""}
              style={{
                position: "absolute",
                left: screenX,
                top: screenY,
                fontSize: `${fontSize * camera.zoom}px`,
                fontFamily:
                  CSS_FONT_FAMILY[textEditingObj.fontFamily ?? "sans-serif"] ?? "sans-serif",
                color: layerDisplayTextColor(textEditingObj, layersByIndex(layers)),
                background: "rgba(255, 255, 255, 0.04)",
                border: "1px solid rgba(74, 144, 226, 0.4)",
                borderRadius: "2px",
                outline: "none",
                minWidth: "80px",
                minHeight: `${fontSize * camera.zoom * 1.3}px`,
                zIndex: 20,
                pointerEvents: "all",
                padding: "2px 4px",
                margin: 0,
                lineHeight: "1.3",
                resize: "none",
                overflow: "hidden",
                textAlign: align,
                whiteSpace: "pre",
              }}
              onChange={(e) => {
                const text = e.target.value;
                const fs = textEditingObj.fontSize ?? 16;
                const family = textEditingObj.fontFamily ?? "sans-serif";
                const lines = text.split("\n");
                // Crude estimate as immediate fallback
                const longestLine = lines.reduce((a, l) => Math.max(a, l.length), 0);
                const crudeWidth = Math.max(fs * 2, longestLine * fs * 0.6);
                const crudeHeight = Math.max(fs * 1.3, lines.length * fs * 1.3);
                updateObject(textEditingObj.id, {
                  text,
                  transform: {
                    ...textEditingObj.transform,
                    width: crudeWidth,
                    height: crudeHeight,
                  },
                });
                // Refine with actual font metrics when available
                loadFont(family)
                  .then((font) => {
                    const maxLineWidth = lines.reduce(
                      (max, line) => Math.max(max, font.getAdvanceWidth(line, fs)),
                      0
                    );
                    const accurate = Math.max(fs * 2, maxLineWidth);
                    const current = useStore.getState().objectsById.get(textEditingObj.id);
                    if (current && current.text === text) {
                      updateObject(textEditingObj.id, {
                        transform: {
                          ...current.transform,
                          width: accurate,
                          height: crudeHeight,
                        },
                      });
                    }
                  })
                  .catch(() => {
                    /* font unavailable — keep crude estimate */
                  });
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") {
                  e.preventDefault();
                  textEditCommittingRef.current = true;
                  handleCancel();
                } else if (e.key === "Enter" && e.shiftKey) {
                  // Shift+Enter commits
                  e.preventDefault();
                  textEditCommittingRef.current = true;
                  handleCommit();
                }
                // Plain Enter inserts a newline (default textarea behavior)
              }}
              onBlur={() => {
                if (textEditCommittingRef.current) {
                  textEditCommittingRef.current = false;
                  return;
                }
                handleCommit();
              }}
            />
          );
        })()}
    </div>
  );
}

/** P8: Content hash for text/image objects -- skip GPU texture rebuild when only transform changed */
function contentHash(obj: DesignObject, byIndex: ReadonlyMap<number, Layer>): string {
  if (obj.type === "text")
    return `${obj.text}|${obj.fontSize}|${obj.fontFamily}|${obj.textAlign}|${layerDisplayTextColor(obj, byIndex)}|${obj.opacity}|${obj.transform.width}`;
  if (obj.type === "image")
    return `${obj.imageData?.slice(0, 50)}|${obj.opacity}|${JSON.stringify(obj.imageAdjustments)}`;
  return "";
}

function getCursor(tool: string): string {
  switch (tool) {
    case "select":
      return "default";
    case "pen":
      return "crosshair";
    case "node":
      return "default";
    case "text":
      return "text";
    case "measure":
      return "crosshair";
    case "pan":
      return "grab";
    default:
      return "crosshair";
  }
}

/**
 * R2: Map a handle type + object rotation to a CSS cursor.
 * For resize handles: pick the CSS resize direction nearest the handle's actual
 * screen orientation after applying the object's rotation.
 * For the rotate handle: "grab".
 * For null (no handle): "default".
 */
function getHandleCursor(
  handle: import("../../lib/tools/toolHandler").HandleType,
  rotationDeg: number
): string {
  if (!handle) return "default";
  if (handle === "rotate") return "grab";

  // Base screen angle for each handle in an unrotated object (degrees, 0=east, CCW)
  const baseAngles: Record<string, number> = {
    e: 0,
    w: 180,
    s: 270,
    n: 90,
    se: 315,
    nw: 135,
    ne: 45,
    sw: 225,
  };
  const baseAngle = baseAngles[handle] ?? 0;
  // Actual screen angle after rotation
  const actualAngle = (((baseAngle + rotationDeg) % 360) + 360) % 360;

  // Snap to the 4 CSS resize cursor directions (each spans 45° either side)
  // 0°/180°=ew, 90°/270°=ns, 45°/225°=nesw, 135°/315°=nwse
  const snapped = (Math.round(actualAngle / 45) * 45) % 180;
  switch (snapped) {
    case 0:
      return "ew-resize";
    case 45:
      return "nesw-resize";
    case 90:
      return "ns-resize";
    case 135:
      return "nwse-resize";
    default:
      return "ew-resize";
  }
}

/**
 * Draws one vector shape. The colour is its layer's and the outline is
 * `lineWidth` world units, which the caller sizes to 1.5 px on screen. The
 * tint is what the generator will burn solid (`solidBurn`), never the file's
 * fill. The shape's own stroke, stroke width and fill are not read here and
 * are kept for SVG export.
 */
function renderObject(
  g: Graphics,
  obj: DesignObject,
  byIndex: ReadonlyMap<number, Layer>,
  lineWidth: number,
  burn: SolidBurn
) {
  const t = obj.transform;
  const px = t.x * PX_PER_MM;
  const py = t.y * PX_PER_MM;
  const pw = t.width * PX_PER_MM;
  const ph = t.height * PX_PER_MM;

  const strokeColor = colourNumber(layerDisplayColor(obj, byIndex));
  const tint = { color: strokeColor, alpha: obj.opacity * FILL_TINT_ALPHA };
  // Tints the outline itself: the path is filled, then stroked.
  const fillStyle = burn.kind === "shape" ? tint : null;

  g.setStrokeStyle({ width: lineWidth, color: strokeColor, alpha: obj.opacity });

  switch (obj.type) {
    case "rectangle": {
      const r = obj.cornerRadius || 0;
      if (r > 0) {
        g.roundRect(px, py, pw, ph, r * PX_PER_MM);
      } else {
        g.rect(px, py, pw, ph);
      }
      if (fillStyle) g.fill(fillStyle);
      g.stroke();
      break;
    }
    case "ellipse": {
      g.ellipse(px + pw / 2, py + ph / 2, pw / 2, ph / 2);
      if (fillStyle) g.fill(fillStyle);
      g.stroke();
      break;
    }
    case "line": {
      if (obj.points && obj.points.length >= 2) {
        g.moveTo(obj.points[0].x * PX_PER_MM, obj.points[0].y * PX_PER_MM);
        g.lineTo(obj.points[1].x * PX_PER_MM, obj.points[1].y * PX_PER_MM);
        g.stroke();
      } else {
        g.moveTo(px, py);
        g.lineTo(px + pw, py + ph);
        g.stroke();
      }
      break;
    }
    case "path": {
      if (obj.points && obj.points.length >= 2) {
        g.moveTo(obj.points[0].x * PX_PER_MM, obj.points[0].y * PX_PER_MM);
        for (let i = 1; i < obj.points.length; i++) {
          const pt = obj.points[i];
          const prev = obj.points[i - 1];
          if (prev.handleOut && pt.handleIn) {
            g.bezierCurveTo(
              prev.handleOut.x * PX_PER_MM,
              prev.handleOut.y * PX_PER_MM,
              pt.handleIn.x * PX_PER_MM,
              pt.handleIn.y * PX_PER_MM,
              pt.x * PX_PER_MM,
              pt.y * PX_PER_MM
            );
          } else {
            g.lineTo(pt.x * PX_PER_MM, pt.y * PX_PER_MM);
          }
        }
        if (obj.closed && obj.points.length >= 2) {
          const lastPt = obj.points[obj.points.length - 1];
          const firstPt = obj.points[0];
          if (lastPt.handleOut && firstPt.handleIn) {
            g.bezierCurveTo(
              lastPt.handleOut.x * PX_PER_MM,
              lastPt.handleOut.y * PX_PER_MM,
              firstPt.handleIn.x * PX_PER_MM,
              firstPt.handleIn.y * PX_PER_MM,
              firstPt.x * PX_PER_MM,
              firstPt.y * PX_PER_MM
            );
          }
          g.closePath();
        }
        if (fillStyle) g.fill(fillStyle);
        g.stroke();
      }
      break;
    }
  }
}

function renderTextObject(
  obj: DesignObject,
  byIndex: ReadonlyMap<number, Layer>
): Container | null {
  if (!obj.text) return null;
  const t = obj.transform;
  const px = t.x * PX_PER_MM;
  const py = t.y * PX_PER_MM;

  const style = new TextStyle({
    fontFamily:
      CSS_FONT_FAMILY[obj.fontFamily ?? "sans-serif"] ??
      "-apple-system, BlinkMacSystemFont, sans-serif",
    fontSize: (obj.fontSize || 16) * PX_PER_MM,
    fill: colourNumber(layerDisplayTextColor(obj, byIndex)),
    align: obj.textAlign ?? "left",
    wordWrap: t.width > 0,
    wordWrapWidth: t.width > 0 ? t.width * PX_PER_MM : undefined,
  });

  const isTemplate = hasPlaceholders(obj);

  // If template, wrap in container with indicator
  if (isTemplate) {
    const container = new Container();
    const text = new Text({ text: obj.text, style });
    text.x = px;
    text.y = py;
    text.alpha = obj.opacity;

    const sx = t.scaleX ?? 1;
    const sy = t.scaleY ?? 1;
    if (sx < 0) {
      text.scale.x *= -1;
      text.x += t.width * PX_PER_MM;
    }
    if (sy < 0) {
      text.scale.y *= -1;
      text.y += t.height * PX_PER_MM;
    }

    container.addChild(text);

    // Dashed border indicator for template text
    const pw = Math.max(t.width * PX_PER_MM, text.width);
    const ph = Math.max(t.height * PX_PER_MM, text.height);
    const indicator = new Graphics();
    // Warm accent tint at 10% opacity
    indicator.rect(px - 2, py - 2, pw + 4, ph + 4);
    indicator.fill({ color: 0xe8894a, alpha: 0.1 });
    indicator.setStrokeStyle({ width: 1, color: 0xe8894a, alpha: 0.5 });
    indicator.stroke();
    container.addChildAt(indicator, 0);

    return container;
  }

  const text = new Text({ text: obj.text, style });
  text.x = px;
  text.y = py;
  text.alpha = obj.opacity;

  // Apply flip (scaleX/scaleY from transform)
  const sx = t.scaleX ?? 1;
  const sy = t.scaleY ?? 1;
  if (sx < 0) {
    text.scale.x *= -1;
    text.x += t.width * PX_PER_MM;
  }
  if (sy < 0) {
    text.scale.y *= -1;
    text.y += t.height * PX_PER_MM;
  }

  return text;
}

function ContextMenuContent({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const layers = useStore((s) => s.layers);
  const selectedIds = useStore((s) => s.selectedIds);

  function moveToLayer(layerIndex: number) {
    useStore.getState().moveObjectsToLayer(selectedIds, layerIndex);
    onClose();
  }

  const itemStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "6px 12px",
    fontSize: "12px",
    color: "var(--text-primary)",
    cursor: "pointer",
    border: "none",
    background: "none",
    width: "100%",
    textAlign: "left",
  };

  return (
    <div
      style={{
        position: "fixed",
        left: x,
        top: y,
        zIndex: 101,
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
        minWidth: "160px",
        padding: "4px 0",
      }}
    >
      <div
        style={{
          padding: "4px 12px 6px",
          fontSize: "10px",
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.5px",
        }}
      >
        Move to Layer
      </div>
      {layers.map((l) => (
        <button
          key={l.index}
          style={itemStyle}
          onClick={() => moveToLayer(l.index)}
          onMouseEnter={(e) => {
            (e.target as HTMLElement).style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(e) => {
            (e.target as HTMLElement).style.background = "none";
          }}
        >
          <div
            style={{
              width: "10px",
              height: "10px",
              borderRadius: "2px",
              background: l.color,
              flexShrink: 0,
            }}
          />
          <span>{l.name}</span>
        </button>
      ))}
      <div style={{ height: "1px", background: "var(--border)", margin: "4px 0" }} />
      <button
        style={itemStyle}
        onClick={() => {
          const store = useStore.getState();
          store.withUndo("delete", () => store.removeObjects(selectedIds));
          onClose();
        }}
        onMouseEnter={(e) => {
          (e.target as HTMLElement).style.background = "var(--bg-hover)";
        }}
        onMouseLeave={(e) => {
          (e.target as HTMLElement).style.background = "none";
        }}
      >
        <span style={{ color: "#e24a4a" }}>Delete</span>
      </button>
    </div>
  );
}
