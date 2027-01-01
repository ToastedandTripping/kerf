import { create } from "zustand";
import type { DesignObject, Layer } from "../types";
import { DEFAULT_LAYERS, KERF_FORMAT_VERSION, LINE_OVERLAY_DEFAULTS } from "../types";
import { clampPowerMin } from "../types";

/** Returns `v` with powerMin clamped to power. Shared by the layer writer and
 *  the line-overlay writer — the two doors through which every in-app edit to
 *  either field passes. Returns the same object when nothing needs correcting,
 *  so unrelated edits do not churn references. */
function clampLayerPower<T extends { power: number; powerMin: number }>(v: T): T {
  const clamped = clampPowerMin(v.power, v.powerMin);
  return clamped === v.powerMin ? v : { ...v, powerMin: clamped };
}
import { DEFAULT_MATERIALS } from "../../lib/materials";
import { createGeometryActions } from "./geometryActions";
import type { AppState, TrustScalars } from "./storeTypes";
import { deepCloneObject } from "./storeTypes";
import { buildObjectsById, selectionPatch } from "./storeHelpers";
import { MIN_GRID_MM, PX_PER_MM } from "../../lib/constants";
import { inputsChanged, selectGenerationInputs } from "./generationInputs";

export type { AppState } from "./storeTypes";
export { generateId } from "./storeTypes";

// --- P3: Module-level dirty tracking (not in Zustand state to avoid triggering subscribers) ---
let dirtyObjectIds: Set<string> = new Set();
export const getDirtyObjectIds = () => dirtyObjectIds;
export const clearDirtyObjectIds = () => {
  dirtyObjectIds = new Set();
};

// D3: recursively mark all descendants of a group dirty so the Viewport re-renders them
function markDescendantsDirty(obj: DesignObject) {
  if (obj.type === "group" && obj.children) {
    for (const child of obj.children) {
      dirtyObjectIds.add(child.id);
      markDescendantsDirty(child);
    }
  }
}

// refresh-cut-vs-screen F6: remap layerIndex at every group depth — the cut
// reads each LEAF's layer, so a top-level-only remap cut grouped parts with
// the swapped-in layer's power and speed. No `children` key on leaves.
function remapLayerIndexDeep(
  objects: DesignObject[],
  map: ReadonlyMap<number, number>
): DesignObject[] {
  return objects.map((o) => {
    const next: DesignObject = { ...o, layerIndex: map.get(o.layerIndex) ?? o.layerIndex };
    if (o.children !== undefined) next.children = remapLayerIndexDeep(o.children, map);
    return next;
  });
}

// refresh-cut-vs-screen F7: apply a layer-index PERMUTATION to live state.
// Reorder undo/redo use this rather than a layers+objects snapshot: some imports
// are not undoable, so a snapshot would revert them; a permutation commutes with
// them, and LIFO order means every earlier objects snapshot and layer edit step
// meets the numbering it was taken under.
function applyLayerIndexMap(state: AppState, map: ReadonlyMap<number, number>): Partial<AppState> {
  const layers = state.layers
    .map((l) => ({ ...l, index: map.get(l.index) ?? l.index }))
    .sort((a, b) => a.index - b.index);
  const objects = remapLayerIndexDeep(state.objects, map);
  return {
    layers,
    objects,
    objectsById: buildObjectsById(objects),
    activeLayerIndex: map.get(state.activeLayerIndex) ?? state.activeLayerIndex,
    isDirty: true,
    gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
  };
}

// --- P4: Module-level cursor position (removed from Zustand to avoid 60 set() calls/sec) ---
let _cursorPosition = { x: 0, y: 0 };
let _cursorListeners: Array<() => void> = [];

export function setCursorPosition(pos: { x: number; y: number }) {
  _cursorPosition = pos;
  for (const fn of _cursorListeners) fn();
}
export function getCursorPosition() {
  return _cursorPosition;
}
export function subscribeCursorPosition(fn: () => void) {
  _cursorListeners.push(fn);
  return () => {
    _cursorListeners = _cursorListeners.filter((f) => f !== fn);
  };
}

// --- B4.1: Shared undo-strip machinery ---
// Callers resolve their own before/after; this helper owns strip/capture/restore/push.
function pushObjectsUndo(
  type: string,
  beforeObjects: DesignObject[],
  beforeSelectedIds: string[],
  afterObjects: DesignObject[],
  afterSelectedIds: string[],
  pushCmd: (cmd: import("./storeTypes").Command) => void,
  getObjects: () => DesignObject[],
  setState: import("./storeTypes").StoreSet
) {
  const stripImageData = (objects: DesignObject[]): DesignObject[] =>
    objects.map((o) => (o.imageData ? { ...o, imageData: "__UNDO_REF__" } : o));
  const beforeSnapshot = stripImageData(beforeObjects);
  const afterSnapshot = stripImageData(afterObjects);
  const capturedImages = new Map<string, string>();
  for (const o of beforeObjects) {
    if (o.imageData && o.imageData !== "__UNDO_REF__") capturedImages.set(o.id, o.imageData);
  }
  for (const o of afterObjects) {
    if (o.imageData && o.imageData !== "__UNDO_REF__") capturedImages.set(o.id, o.imageData);
  }
  const restoreImageData = (snapshot: DesignObject[]): DesignObject[] => {
    const live = getObjects();
    const imageMap = new Map<string, string>(capturedImages);
    for (const o of live) {
      if (o.imageData && o.imageData !== "__UNDO_REF__") imageMap.set(o.id, o.imageData);
    }
    return snapshot.map((o) =>
      o.imageData === "__UNDO_REF__" ? { ...o, imageData: imageMap.get(o.id) } : o
    );
  };
  // F15: undo/redo restores must re-stale G-code — generate → undo a move →
  // START would otherwise cut the pre-undo design through a green gate.
  pushCmd({
    type,
    undo: () => {
      const restored = restoreImageData(beforeSnapshot);
      setState((state) => ({
        objects: restored,
        objectsById: buildObjectsById(restored),
        ...selectionPatch(beforeSelectedIds),
        isDirty: true,
        gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
      }));
    },
    redo: () => {
      const restored = restoreImageData(afterSnapshot);
      setState((state) => ({
        objects: restored,
        objectsById: buildObjectsById(restored),
        ...selectionPatch(afterSelectedIds),
        isDirty: true,
        gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
      }));
    },
  });
}

// --- Deep partial-apply helper ---
// Applies partials from updateMap to any object in the tree at any depth,
// preserving reference identity for unchanged subtrees (perf / Pixi reconciliation).
// NOTE: objectsById is intentionally a top-level-only index and is NOT updated here
// for nested ids — callers must not assume objectsById.get(nestedId) works.
function applyPartialsDeep(
  objects: DesignObject[],
  updateMap: Map<string, Partial<DesignObject>>
): DesignObject[] {
  return objects.map((o) => {
    const partial = updateMap.get(o.id);
    let next = partial ? { ...o, ...partial } : o;
    if (next.type === "group" && next.children) {
      const newChildren = applyPartialsDeep(next.children, updateMap);
      if (newChildren !== next.children) next = { ...next, children: newChildren };
    }
    return next;
  });
}

// --- B4.3: Shared z-order wrapper ---
// Owns withUndo + its own INLINE objects patch (it does NOT route through
// applyObjects); caller supplies the reordering.
// mutate returns new array or null (null = no-op, withUndo guard ensures no command pushed).
// F15: z-order stales G-code via the explicit ternary below — array order feeds
// within-layer emission order (toCutObjects' stable sort), so reordering changes the cut.
function reorderObjects(
  get: import("./storeTypes").StoreGet,
  set: import("./storeTypes").StoreSet,
  mutate: (objs: DesignObject[]) => DesignObject[] | null
) {
  get().withUndo("z-order", () => {
    set((state) => {
      const result = mutate([...state.objects]);
      if (result === null) return state;
      return {
        objects: result,
        objectsById: buildObjectsById(result),
        isDirty: true,
        gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
      };
    });
  });
}

/** reorderObjects for one object: the caller gets its index too. */
function withZOrder(
  id: string,
  get: import("./storeTypes").StoreGet,
  set: import("./storeTypes").StoreSet,
  mutate: (objs: DesignObject[], idx: number) => DesignObject[] | null
) {
  reorderObjects(get, set, (objs) =>
    mutate(
      objs,
      objs.findIndex((o) => o.id === id)
    )
  );
}

/** Motion trust with nothing vouched for (initial, and on disconnect). */
const UNTRUSTED: TrustScalars = {
  trustHomed: false,
  trustUnitsMm: false,
  motionPending: false,
  trustObserved: false,
  basisSeq: null,
  basisPosition: null,
  homingSetting: "unread",
  resetLock: false,
};

export const useStore = create<AppState>((set, get) => ({
  // Tool
  activeTool: "select",
  setActiveTool: (tool) => set({ activeTool: tool }),

  // Objects
  objects: [],
  objectsById: new Map(),
  addObject: (obj) =>
    set((state) => {
      const newObjects = [...state.objects, obj];
      return {
        objects: newObjects,
        objectsById: buildObjectsById(newObjects),
        isDirty: true,
        gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
      };
    }),
  updateObject: (id, partial) => {
    dirtyObjectIds.add(id);
    // D3: if the target is a group, mark all descendants dirty so the Viewport re-renders them
    const existing = get().objectsById.get(id);
    if (existing) markDescendantsDirty(existing);
    set((state) => {
      const newObjects = applyPartialsDeep(state.objects, new Map([[id, partial]]));
      return {
        objects: newObjects,
        objectsById: buildObjectsById(newObjects),
        isDirty: true,
        gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
      };
    });
  },
  updateObjects: (updates) => {
    for (const u of updates) {
      dirtyObjectIds.add(u.id);
      // D3: mark all descendants dirty
      const existing = get().objectsById.get(u.id);
      if (existing) markDescendantsDirty(existing);
    }
    set((state) => {
      const updateMap = new Map(updates.map((u) => [u.id, u.partial]));
      const newObjects = applyPartialsDeep(state.objects, updateMap);
      return {
        objects: newObjects,
        objectsById: buildObjectsById(newObjects),
        isDirty: true,
        gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
      };
    });
  },
  moveObjectsToLayer: (ids, layerIndex) => {
    const state = get();
    const layerColor = state.layers[layerIndex]?.color || "#4a90e2";
    // Recursive descendant collector — matches the unbounded depth of applyPartialsDeep.
    function collectDescendantIds(obj: DesignObject, acc: string[]): void {
      acc.push(obj.id);
      if (obj.type === "group" && obj.children) {
        for (const child of obj.children) collectDescendantIds(child, acc);
      }
    }
    const allIds: string[] = [];
    for (const id of ids) {
      const obj = state.objectsById.get(id);
      if (obj) {
        collectDescendantIds(obj, allIds);
      } else {
        allIds.push(id);
      }
    }
    state.withUndo("move-to-layer", () => {
      get().updateObjects(
        allIds.map((id) => ({ id, partial: { layerIndex, stroke: layerColor } }))
      );
    });
    const layerName = state.layers[layerIndex]?.name ?? `Layer ${layerIndex + 1}`;
    state.addConsoleLine(
      `Moved ${ids.length} object${ids.length !== 1 ? "s" : ""} to ${layerName}`,
      "info"
    );
  },
  removeObjects: (ids) =>
    set((state) => {
      const newObjects = state.objects.filter((o) => !ids.includes(o.id));
      const newSelectedIds = state.selectedIds.filter((id) => !ids.includes(id));
      return {
        objects: newObjects,
        objectsById: buildObjectsById(newObjects),
        selectedIds: newSelectedIds,
        selectedSet: new Set(newSelectedIds),
        isDirty: true,
        gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
      };
    }),

  // Selection
  selectedIds: [],
  selectedSet: new Set(),
  setSelectedIds: (ids) => set(selectionPatch(ids)),
  addToSelection: (id) =>
    set((state) => {
      if (state.selectedSet.has(id)) return state;
      const newIds = [...state.selectedIds, id];
      return { selectedIds: newIds, selectedSet: new Set(newIds) };
    }),
  removeFromSelection: (id) =>
    set((state) => {
      const newIds = state.selectedIds.filter((i) => i !== id);
      return { selectedIds: newIds, selectedSet: new Set(newIds) };
    }),
  clearSelection: () => set({ selectedIds: [], selectedSet: new Set() }),

  // Layers
  layers: DEFAULT_LAYERS,
  activeLayerIndex: 0,
  setActiveLayerIndex: (index) => set({ activeLayerIndex: index }),
  // F15: layer params (power/speed/mode/passes…) feed G-code, so every layer
  // write stales it. Name/color edits over-trigger; accepted — safe direction,
  // not worth a field carve-out.
  // P3-B: isDirty was missing — a session that only adjusts layer settings
  // (the most common workflow) would not trigger save prompts.
  // W4 (second door): the clamp is applied to the MERGED layer, here, rather
  // than at each control. Three call sites could write the invalid pair —
  // LayerPanel's power inputs, its Power Mode <select>, and preset application
  // in both LayerPanel and MaterialLibrary — and only the first was clamped.
  // The <select> is the one that mattered: an old project holding
  // power: 40 / powerMin: 60 (legal and inert while it was constant) flipped to
  // Variable and SAVED with 60 intact. This build displays 40 and emits S400
  // because the Rust clamp catches it at generation, but generation-side
  // enforcement does not travel with the document — a shipped v0.8.28 reading
  // that same file has no clamp and emits M4 S600.
  //
  // Clamping the merged result closes all three doors and every future one,
  // which is why it is here and not at the controls. The Rust clamp remains the
  // enforcement point for what the machine receives.
  updateLayer: (index, partial) =>
    set((state) => ({
      layers: state.layers.map((l) =>
        l.index === index ? clampLayerPower({ ...l, ...partial }) : l
      ),
      isDirty: true,
      gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
    })),
  reorderLayers: (fromIndex, toIndex) => {
    // Belt-and-braces: close any open property-edit snapshot under the
    // pre-reorder numbering (no-op when none is open).
    get().commitPropertyEdit();
    const state = get();
    const newLayers = [...state.layers];
    const fromPos = newLayers.findIndex((l) => l.index === fromIndex);
    const toPos = newLayers.findIndex((l) => l.index === toIndex);
    if (fromPos === -1 || toPos === -1 || fromPos === toPos) return;
    const [moved] = newLayers.splice(fromPos, 1);
    newLayers.splice(toPos, 0, moved);
    const indexMap = new Map<number, number>();
    newLayers.forEach((l, i) => indexMap.set(l.index, i));
    const inverse = new Map<number, number>();
    for (const [from, to] of indexMap) inverse.set(to, from);
    set((s) => applyLayerIndexMap(s, indexMap));
    get().pushCommand({
      type: "reorder-layers",
      undo: () => set((s) => applyLayerIndexMap(s, inverse)),
      redo: () => set((s) => applyLayerIndexMap(s, indexMap)),
    });
  },
  // F15: updateLineOverlay is a direct generation-input writer — stales G-code.
  // Lazily initialises lineOverlay with defaults if absent (lifecycle: entering
  // fillLine mode initialises it only if absent; a mode change AWAY from fillLine
  // does NOT delete it, preserving round-trip settings).
  // P3-B: isDirty was missing — lineOverlay edits are layer-level changes.
  updateLineOverlay: (layerIndex, changes) =>
    set((state) => ({
      layers: state.layers.map((l) => {
        if (l.index !== layerIndex) return l;
        const existing = l.lineOverlay ?? LINE_OVERLAY_DEFAULTS;
        return { ...l, lineOverlay: clampLayerPower({ ...existing, ...changes }) };
      }),
      isDirty: true,
      gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
    })),
  // Undo and redo of a layer edit. A key the layer did not have is removed in
  // the same write, and the pair is clamped as at every other door, including
  // an outline pass handed back whole as an old file may have left it.
  restoreLayer: (index, values, absent) =>
    set((state) => ({
      layers: state.layers.map((l) => {
        if (l.index !== index) return l;
        const next: Layer = { ...l, ...values };
        if (values.lineOverlay) next.lineOverlay = clampLayerPower(values.lineOverlay);
        for (const key of absent) delete (next as Partial<Layer>)[key];
        return clampLayerPower(next);
      }),
      isDirty: true,
      gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
    })),

  // Camera
  camera: { x: 0, y: 0, zoom: 1 },
  setCamera: (camera) => set((state) => ({ camera: { ...state.camera, ...camera } })),

  // Workspace
  workspaceWidth: 500,
  workspaceHeight: 300,
  // F15: workspace size is the Y-flip basis for G-code. Stales on VALUE CHANGE
  // only — queryGrblSettings re-sets it on every connect, and a same-value
  // write must not force a pointless regenerate.
  setWorkspaceSize: (w, h) =>
    set((state) => ({
      workspaceWidth: w,
      workspaceHeight: h,
      gcodeStale:
        (w !== state.workspaceWidth || h !== state.workspaceHeight) && state.gcodeResult !== null
          ? true
          : state.gcodeStale,
    })),
  gridVisible: true,
  setGridVisible: (v) => set({ gridVisible: v }),
  snapToGrid: false,
  setSnapToGrid: (v) => set({ snapToGrid: v }),
  gridSize: 10,
  // A spacing the canvas could not draw, or snapping divide by, is not stored.
  setGridSize: (s) => {
    if (Number.isFinite(s) && s >= MIN_GRID_MM) set({ gridSize: s });
  },

  // Undo/Redo
  undoStack: [],
  redoStack: [],
  pushCommand: (cmd) =>
    set((state) => {
      const MAX_UNDO = 50;
      const newStack = [...state.undoStack, cmd];
      return {
        undoStack:
          newStack.length > MAX_UNDO ? newStack.slice(newStack.length - MAX_UNDO) : newStack,
        redoStack: [],
      };
    }),
  undo: () => {
    const { undoStack, redoStack } = get();
    if (undoStack.length === 0) return;
    const cmd = undoStack[undoStack.length - 1];
    cmd.undo();
    set({
      undoStack: undoStack.slice(0, -1),
      redoStack: [...redoStack, cmd],
    });
  },
  redo: () => {
    const { undoStack, redoStack } = get();
    if (redoStack.length === 0) return;
    const cmd = redoStack[redoStack.length - 1];
    cmd.redo();
    set({
      redoStack: redoStack.slice(0, -1),
      undoStack: [...undoStack, cmd],
    });
  },
  withUndo: (type, fn) => {
    const beforeObjects = get().objects;
    const beforeSelectedIds = get().selectedIds;
    fn();
    const afterObjects = get().objects;
    const afterSelectedIds = get().selectedIds;
    if (beforeObjects !== afterObjects) {
      pushObjectsUndo(
        type,
        beforeObjects,
        beforeSelectedIds,
        afterObjects,
        afterSelectedIds,
        get().pushCommand,
        () => get().objects,
        set
      );
    }
  },
  _propertyEditSnapshot: null,
  beginPropertyEdit: () => {
    if (!get()._propertyEditSnapshot) {
      set({ _propertyEditSnapshot: { objects: get().objects, selectedIds: get().selectedIds } });
    }
  },
  commitPropertyEdit: () => {
    const snapshot = get()._propertyEditSnapshot;
    if (snapshot && snapshot.objects !== get().objects) {
      const afterObjects = get().objects;
      const afterSelectedIds = get().selectedIds;
      pushObjectsUndo(
        "property-edit",
        snapshot.objects,
        snapshot.selectedIds,
        afterObjects,
        afterSelectedIds,
        get().pushCommand,
        () => get().objects,
        set
      );
    }
    set({ _propertyEditSnapshot: null });
  },

  // Drawing
  drawingObject: null,
  setDrawingObject: (obj) => set({ drawingObject: obj }),

  // Project
  projectName: "Untitled",
  projectPath: null,
  isDirty: false,
  setProjectName: (name) => set({ projectName: name }),
  setProjectPath: (path) => set({ projectPath: path }),
  setDirty: (dirty) => set({ isDirty: dirty }),
  loadProject: (project) => {
    const before = get();
    const originTop = project.originTop ?? false;
    // The START check reads the bed and origin the file just replaced, so it
    // would pass a job placed for another machine. The confirmation goes in the
    // same write as the new values. File > New passes the current ones back.
    const bedReplaced =
      before.machineConnected &&
      before.workspaceVerified &&
      (project.workspaceWidth !== before.workspaceWidth ||
        project.workspaceHeight !== before.workspaceHeight ||
        originTop !== before.originTop);
    // Not tied to a confirmed bed: a first file may already have cleared that.
    const originReplaced = before.machineConnected && originTop !== before.originTop;
    set((state) => ({
      // TB3 guard: a generation started in the replaced project is discarded.
      projectEpoch: state.projectEpoch + 1,
      objects: project.objects,
      objectsById: buildObjectsById(project.objects),
      layers: project.layers.map((l) => ({ ...l, output: l.output ?? true })),
      camera: project.camera,
      workspaceWidth: project.workspaceWidth,
      workspaceHeight: project.workspaceHeight,
      projectName: project.name,
      projectNotes: project.notes || "",
      materials: project.materials || DEFAULT_MATERIALS,
      startCorner: project.startCorner || "bottomLeft",
      originTop,
      originUnchecked: originReplaced || state.originUnchecked,
      workspaceVerified: bedReplaced ? false : state.workspaceVerified,
      isDirty: false,
      selectedIds: [],
      selectedSet: new Set(),
      undoStack: [],
      redoStack: [],
      gcodeResult: null,
      gcodeStale: false,
      projectPath: null,
      nodeEditState: { pathId: null, selectedNodeIndex: null },
    }));
    if (!bedReplaced) return;
    const message =
      "This project was saved for a different bed or origin. " +
      "Check Origin and confirm the bed size in the Machine panel.";
    const setup = (w: number, h: number, top: boolean) =>
      `${w} x ${h}, origin ${top ? "top" : "bottom"}`;
    get().setStatusMessage(message);
    get().addConsoleLine(
      `${message} ` +
        `This machine was set to ${setup(before.workspaceWidth, before.workspaceHeight, before.originTop)}. ` +
        `The project says ${setup(project.workspaceWidth, project.workspaceHeight, originTop)}.`,
      "warning"
    );
    // The status line is cut short and gone in seconds, and the console is hidden by default.
    get().revealConsole();
  },
  toProject: () => {
    const state = get();
    return {
      version: "0.6.0",
      formatVersion: KERF_FORMAT_VERSION,
      name: state.projectName,
      objects: state.objects,
      // W5: a saved file must STATE its power mode, never leave it to be
      // inferred from an absent key. `lineOverlay` was previously written only
      // by the v<3 migration and by updateLineOverlay, so a Fill+Line layer
      // whose overlay panel was never opened saved with no overlay at all —
      // indistinguishable on disk from a pre-flip file, and therefore
      // mis-stamped `constant` by the load-time materialiser. Persisting it
      // explicitly here is what stops the class; the formatVersion 4 gate on
      // the loader only handles the files that already exist.
      //
      // Uses the CURRENT defaults deliberately: this is a file being written
      // now, by this build, and variable is what it is actually cutting with.
      // Non-mutating — the store's own layers are untouched.
      layers: state.layers.map((l) =>
        l.mode === "fillLine" && !l.lineOverlay
          ? { ...l, lineOverlay: { ...LINE_OVERLAY_DEFAULTS } }
          : l
      ),
      camera: state.camera,
      workspaceWidth: state.workspaceWidth,
      workspaceHeight: state.workspaceHeight,
      notes: state.projectNotes,
      materials: state.materials,
      startCorner: state.startCorner,
      originTop: state.originTop,
    };
  },

  // Clipboard
  clipboard: [],
  setClipboard: (objects) => set({ clipboard: objects }),

  // Materials
  materials: DEFAULT_MATERIALS,
  // P3-B: isDirty was missing on all material mutations — materials are
  // persisted in the project file, so changes must trigger save prompts.
  addMaterial: (m) => set((state) => ({ materials: [...state.materials, m], isDirty: true })),
  removeMaterial: (id) =>
    set((state) => ({ materials: state.materials.filter((m) => m.id !== id), isDirty: true })),
  updateMaterial: (id, partial) =>
    set((state) => ({
      materials: state.materials.map((m) => (m.id === id ? { ...m, ...partial } : m)),
      isDirty: true,
    })),

  // Machine connection
  machineConnected: false,
  machineState: "disconnected",
  machinePosition: { x: 0, y: 0, z: 0 },
  // C1: hydrate grblSValueMax at INIT time from localStorage so any pre-connect
  // G-code generation uses the correct persisted value (lazy hydrate would leak
  // 1000 → 4× overpower on $30=255 machines). Fall back to 1000 if absent/bad.
  grblSValueMax: (() => {
    try {
      const raw = localStorage.getItem("kerf-s-value-max");
      if (raw === null) return 1000;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : 1000;
    } catch {
      return 1000;
    }
  })(),
  grblLaserMode: false,
  powerScaleUnread: false,
  grblAccelX: 500,
  grblAccelY: 500,
  grblMaxFeedRateX: 0,
  grblMaxFeedRateY: 0,
  setMachineConnected: (connected) =>
    set(
      connected
        ? { machineConnected: true }
        : {
            machineConnected: false,
            machineHomed: false,
            softLimitsActive: false,
            ...UNTRUSTED,
          }
    ),
  setMachineState: (state) => set({ machineState: state }),
  setMachinePosition: (pos) => set({ machinePosition: pos }),
  // F15: S-values are baked into generated G-code (different $30 machine =
  // stale). Value-change only — re-set on every connect by queryGrblSettings.
  // C1: also persists to localStorage so the value survives restarts.
  setGrblSValueMax: (v) => {
    try {
      localStorage.setItem("kerf-s-value-max", String(v));
    } catch {
      /* ignore quota/security errors */
    }
    set((state) => ({
      grblSValueMax: v,
      gcodeStale: v !== state.grblSValueMax && state.gcodeResult !== null ? true : state.gcodeStale,
    }));
  },
  setGrblLaserMode: (v) => set({ grblLaserMode: v }),
  setPowerScaleUnread: (v) => set({ powerScaleUnread: v }),
  setGrblAccel: (x, y) => set({ grblAccelX: x, grblAccelY: y }),
  setGrblMaxFeedRate: (x, y) => set({ grblMaxFeedRateX: x, grblMaxFeedRateY: y }),

  // Workstream A: $20/$21/$22 + machineHomed + derived softLimitsActive
  grblSoftLimits: false,
  grblHardLimits: false,
  grblHoming: false,
  machineHomed: false,
  softLimitsActive: false,
  setGrblSoftLimits: (v) =>
    set((state) => {
      const active = v && state.grblHoming && state.machineHomed;
      return { grblSoftLimits: v, softLimitsActive: active };
    }),
  setGrblHardLimits: (v) => set({ grblHardLimits: v }),
  setGrblHoming: (v) =>
    set((state) => {
      const active = state.grblSoftLimits && v && state.machineHomed;
      return { grblHoming: v, softLimitsActive: active };
    }),
  // Motion trust (B2+B3). `machineHomed` is written here only, as an alias.
  ...UNTRUSTED,
  setTrust: (p) =>
    set((state) => {
      const trustHomed = p.trustHomed ?? state.trustHomed;
      return {
        ...p,
        // Only an accepted status report carries `basisSeq` (machineStatus.ts);
        // the provisional invalidations in connection.ts do not.
        statusAwaited: "basisSeq" in p ? false : state.statusAwaited,
        machineHomed: trustHomed,
        softLimitsActive: state.grblSoftLimits && state.grblHoming && trustHomed,
      };
    }),

  // Workstream B: work coordinate offset
  workCoordOffset: { x: 0, y: 0 },
  setWorkCoordOffset: (offset) => set({ workCoordOffset: offset }),
  originMemory: null,
  originQuestion: null,
  setOriginState: (memory, question) => set({ originMemory: memory, originQuestion: question }),

  // B2b: snapshot-derived fields
  positionKind: null,
  setPositionKind: (kind) => set({ positionKind: kind }),
  spindleSpeed: 0,
  setSpindleSpeed: (v) => set({ spindleSpeed: v }),
  feedRate: 0,
  setFeedRate: (v) => set({ feedRate: v }),
  accessoryFlags: null,
  setAccessoryFlags: (v) => set({ accessoryFlags: v }),
  statusStale: true, // B2b: starts stale (no valid status yet)
  setStatusStale: (v) => set({ statusStale: v }),
  stopOutcome: null,
  setStopOutcome: (view) => set({ stopOutcome: view }),

  // Workstream E: workspace verification
  workspaceVerified: false,
  setWorkspaceVerified: (v) => set({ workspaceVerified: v }),
  originUnchecked: false,
  setOriginUnchecked: (v) => set({ originUnchecked: v }),

  // Console
  consoleLines: [],
  addConsoleLine: (text, type) =>
    set((state) => ({
      consoleLines: [...state.consoleLines.slice(-500), { text, type }],
    })),
  clearConsole: () => set({ consoleLines: [] }),
  connectMark: null,
  markConnection: () =>
    set((state) => ({ connectMark: state.consoleLines[state.consoleLines.length - 1] ?? null })),

  // G-code / Preview
  gcodeResult: null,
  gcodeStale: false,
  projectEpoch: 0,
  generationSeq: 0,
  beginGeneration: () => {
    const state = get();
    const ticket = {
      seq: state.generationSeq + 1,
      epoch: state.projectEpoch,
      inputs: selectGenerationInputs(state),
    };
    set({ generationSeq: ticket.seq });
    return ticket;
  },
  isTicketCurrent: (ticket) => {
    const state = get();
    return ticket.epoch === state.projectEpoch && ticket.seq === state.generationSeq;
  },
  publishGeneration: (ticket, result) => {
    const state = get();
    if (ticket.epoch !== state.projectEpoch) return "discarded-project";
    if (ticket.seq !== state.generationSeq) return "discarded-superseded";
    const stale = inputsChanged(ticket.inputs, selectGenerationInputs(state));
    set({ gcodeResult: result, gcodeStale: stale });
    return stale ? "published-stale" : "published";
  },
  previewVisible: false,
  setPreviewVisible: (v) => set({ previewVisible: v }),
  jobRunning: false,
  jobProgress: 0,
  statusAwaited: false,
  markStatusAwaited: () => set({ statusAwaited: true }),
  setJobRunning: (running) =>
    set((state) => ({
      jobRunning: running,
      // A job that ends leaves the pre-job state stored; a new one supersedes it.
      statusAwaited: running === state.jobRunning ? state.statusAwaited : !running,
    })),
  setJobProgress: (p) => set({ jobProgress: p }),
  // F18: serialBusy — written by MaterialTestDialog's streaming loop only.
  // No reader exists in production code; setting it currently gates nothing.
  // See storeTypes.ts for the reserved use.
  serialBusy: false,
  setSerialBusy: (busy) => set({ serialBusy: busy }),

  // Z-Order
  moveSelectionInOrder: (direction) => {
    const { selectedSet } = get();
    const step = direction === "forward" ? 1 : -1;
    reorderObjects(get, set, (objs) => {
      let moved = false;
      // Start at the end the parts move towards, so each one steps past the next
      // part that is not selected and never past another selected one.
      for (let i = step === 1 ? objs.length - 2 : 1; i >= 0 && i < objs.length; i -= step) {
        if (!selectedSet.has(objs[i].id) || selectedSet.has(objs[i + step].id)) continue;
        [objs[i], objs[i + step]] = [objs[i + step], objs[i]];
        moved = true;
      }
      return moved ? objs : null;
    });
  },
  moveObjectForward: (id) =>
    withZOrder(id, get, set, (objs, idx) => {
      if (idx < 0 || idx >= objs.length - 1) return null;
      [objs[idx], objs[idx + 1]] = [objs[idx + 1], objs[idx]];
      return objs;
    }),
  moveObjectBackward: (id) =>
    withZOrder(id, get, set, (objs, idx) => {
      if (idx <= 0) return null;
      [objs[idx - 1], objs[idx]] = [objs[idx], objs[idx - 1]];
      return objs;
    }),
  moveObjectToFront: (id) =>
    withZOrder(id, get, set, (objs, idx) => {
      if (idx < 0) return null;
      const [obj] = objs.splice(idx, 1);
      objs.push(obj);
      return objs;
    }),
  moveObjectToBack: (id) =>
    withZOrder(id, get, set, (objs, idx) => {
      if (idx < 0) return null;
      const [obj] = objs.splice(idx, 1);
      objs.unshift(obj);
      return objs;
    }),

  // Geometry actions (align, flip, group, boolean, array, convert, offset)
  ...createGeometryActions(set, get),

  // Selection helpers
  invertSelection: () => {
    const { objects, selectedIds } = get();
    set(
      selectionPatch(
        objects
          .filter((o) => !selectedIds.includes(o.id) && o.visible && !o.locked)
          .map((o) => o.id)
      )
    );
  },
  selectByLayer: (layerIndex) => {
    const { objects } = get();
    set(
      selectionPatch(
        objects
          .filter((o) => o.layerIndex === layerIndex && o.visible && !o.locked)
          .map((o) => o.id)
      )
    );
  },
  selectNext: () => {
    const { objects, selectedIds } = get();
    const visible = objects.filter((o) => o.visible && !o.locked);
    if (visible.length === 0) return;
    if (selectedIds.length === 0) {
      set(selectionPatch([visible[0].id]));
      return;
    }
    const currentIdx = visible.findIndex((o) => o.id === selectedIds[selectedIds.length - 1]);
    const nextIdx = (currentIdx + 1) % visible.length;
    set(selectionPatch([visible[nextIdx].id]));
  },
  selectPrev: () => {
    const { objects, selectedIds } = get();
    const visible = objects.filter((o) => o.visible && !o.locked);
    if (visible.length === 0) return;
    if (selectedIds.length === 0) {
      set(selectionPatch([visible[visible.length - 1].id]));
      return;
    }
    const currentIdx = visible.findIndex((o) => o.id === selectedIds[selectedIds.length - 1]);
    const prevIdx = (currentIdx - 1 + visible.length) % visible.length;
    set(selectionPatch([visible[prevIdx].id]));
  },
  duplicateInPlace: () => {
    if (get().selectedIds.length === 0) return;
    get().withUndo("duplicate", () => {
      const { selectedIds, objects, addObject } = get();
      const selected = objects.filter((o) => selectedIds.includes(o.id));
      const newIds: string[] = [];
      for (const obj of selected) {
        const clone = deepCloneObject(obj);
        clone.name = obj.name + " copy";
        addObject(clone);
        newIds.push(clone.id);
      }
      set(selectionPatch(newIds));
    });
  },

  // Zoom helpers
  zoomToFitSelection: () => {
    const { selectedIds, objects, workspaceWidth, workspaceHeight } = get();
    const selected = objects.filter((o) => selectedIds.includes(o.id));
    if (selected.length === 0) return;

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const obj of selected) {
      minX = Math.min(minX, obj.transform.x);
      minY = Math.min(minY, obj.transform.y);
      maxX = Math.max(maxX, obj.transform.x + obj.transform.width);
      maxY = Math.max(maxY, obj.transform.y + obj.transform.height);
    }

    const padding = 50;
    const viewW = workspaceWidth * PX_PER_MM || 800;
    const viewH = workspaceHeight * PX_PER_MM || 600;
    const objW = (maxX - minX) * PX_PER_MM;
    const objH = (maxY - minY) * PX_PER_MM;

    const zoom = Math.min((viewW - padding * 2) / objW, (viewH - padding * 2) / objH, 10);
    const cx = ((minX + maxX) / 2) * PX_PER_MM;
    const cy = ((minY + maxY) / 2) * PX_PER_MM;

    set({ camera: { zoom, x: viewW / 2 - cx * zoom, y: viewH / 2 - cy * zoom } });
  },
  zoomToFitAll: () => {
    const { objects, workspaceWidth, workspaceHeight } = get();

    if (objects.length === 0) {
      set({ camera: { x: 50, y: 50, zoom: 1 } });
      return;
    }

    let minX = 0,
      minY = 0;
    let maxX = workspaceWidth,
      maxY = workspaceHeight;
    for (const obj of objects) {
      minX = Math.min(minX, obj.transform.x);
      minY = Math.min(minY, obj.transform.y);
      maxX = Math.max(maxX, obj.transform.x + obj.transform.width);
      maxY = Math.max(maxY, obj.transform.y + obj.transform.height);
    }

    const padding = 50;
    const viewW = window.innerWidth * 0.7;
    const viewH = window.innerHeight * 0.8;
    const objW = (maxX - minX) * PX_PER_MM;
    const objH = (maxY - minY) * PX_PER_MM;

    const zoom = Math.min((viewW - padding * 2) / objW, (viewH - padding * 2) / objH, 10);
    const cx = ((minX + maxX) / 2) * PX_PER_MM;
    const cy = ((minY + maxY) / 2) * PX_PER_MM;

    set({ camera: { zoom, x: viewW / 2 - cx * zoom, y: viewH / 2 - cy * zoom } });
  },

  // Start corner
  startCorner: "topLeft",
  // F15: start corner feeds the G-code optimizer (cut order), so it stales.
  setStartCorner: (corner) =>
    set((state) => ({
      startCorner: corner,
      isDirty: true,
      gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
    })),

  // Device origin
  originTop: true,
  setOriginTop: (v) =>
    set((state) => ({
      originTop: v,
      isDirty: true,
      gcodeStale: state.gcodeResult !== null ? true : state.gcodeStale,
    })),

  // Project notes
  projectNotes: "",
  setProjectNotes: (notes) => set({ projectNotes: notes, isDirty: true }),

  // Smart guides
  guides: [],
  setGuides: (g) => set({ guides: g }),

  // UI
  showConsole: false,
  setShowConsole: (v) => set({ showConsole: v }),
  consoleReveal: 0,
  revealConsole: () => set((s) => ({ showConsole: true, consoleReveal: s.consoleReveal + 1 })),
  statusMessage: null,
  setStatusMessage: (msg) => {
    set({ statusMessage: msg });
    if (msg !== null) {
      setTimeout(() => {
        if (get().statusMessage === msg) set({ statusMessage: null });
      }, 3000);
    }
  },
  // Node editing
  nodeEditState: { pathId: null, selectedNodeIndex: null },
  setNodeEditState: (state) => set({ nodeEditState: state }),

  // Text editing
  textEditingId: null,
  setTextEditingId: (id) => set({ textEditingId: id }),

  // Dialog state
  openDialogs: new Set(),
  openDialog: (name) =>
    set((state) => {
      const next = new Set(state.openDialogs);
      next.add(name);
      return { openDialogs: next };
    }),
  closeDialog: (name) =>
    set((state) => {
      const next = new Set(state.openDialogs);
      next.delete(name);
      return { openDialogs: next };
    }),
  dialogData: {
    svgContent: null,
    pendingImage: null,
    ditherPreviewObjectId: null,
    pendingPdf: null,
  },
  setDialogData: (data) =>
    set((state) => ({
      dialogData: { ...state.dialogData, ...data },
    })),
}));

// TB3 guard: the one structural post-publication staleness raiser. Registered
// at module load, directly after create, so it is the first listener: its
// nested write completes (and re-notifies) before any later listener sees the
// triggering notification. Covers every writer of every generation input.
// A write that changes gcodeResult itself (publishGeneration, loadProject, or
// test seeding) is left alone.
useStore.subscribe((state, prev) => {
  if (
    state.gcodeResult !== null &&
    state.gcodeResult === prev.gcodeResult &&
    !state.gcodeStale &&
    inputsChanged(prev, state)
  ) {
    useStore.setState({ gcodeStale: true });
  }
});
