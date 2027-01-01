import type { StoreApi } from "zustand";
import type { GenerationTicket, PublishOutcome } from "./generationInputs";
import type { StopOutcomeView } from "../../lib/machine/stopOutcome";
import type {
  ToolType,
  DesignObject,
  Layer,
  LineOverlay,
  CameraState,
  KerfProject,
  MaterialPreset,
  StartCorner,
  VariableTextConfig,
  NestConfig,
  NestResult,
} from "../types";

export type StoreSet = StoreApi<AppState>["setState"];
export type StoreGet = StoreApi<AppState>["getState"];

export interface Command {
  type: string;
  undo: () => void;
  redo: () => void;
}

export interface AppState {
  // Tool
  activeTool: ToolType;
  setActiveTool: (tool: ToolType) => void;

  // Objects
  objects: DesignObject[];
  objectsById: Map<string, DesignObject>;
  addObject: (obj: DesignObject) => void;
  updateObject: (id: string, partial: Partial<DesignObject>) => void;
  updateObjects: (updates: Array<{ id: string; partial: Partial<DesignObject> }>) => void;
  moveObjectsToLayer: (ids: string[], layerIndex: number) => void;
  removeObjects: (ids: string[]) => void;

  // Selection
  selectedIds: string[];
  selectedSet: Set<string>;
  setSelectedIds: (ids: string[]) => void;
  addToSelection: (id: string) => void;
  removeFromSelection: (id: string) => void;
  clearSelection: () => void;

  // Layers
  layers: Layer[];
  activeLayerIndex: number;
  setActiveLayerIndex: (index: number) => void;
  updateLayer: (index: number, partial: Partial<Layer>) => void;
  reorderLayers: (fromIndex: number, toIndex: number) => void;
  /** Update (or lazily create) the lineOverlay for a fillLine layer.
   *  Initialises lineOverlay with defaults if absent, then applies changes.
   *  Does NOT delete lineOverlay when mode changes away from fillLine — a
   *  fill→fillLine→fill→fillLine round-trip preserves the user's settings. */
  updateLineOverlay: (layerIndex: number, changes: Partial<LineOverlay>) => void;
  /** For undo and redo of a layer edit: sets `values` and removes the `absent`
   *  keys in one write. */
  restoreLayer: (index: number, values: Partial<Layer>, absent: Array<keyof Layer>) => void;

  // Camera
  camera: CameraState;
  setCamera: (camera: Partial<CameraState>) => void;

  // Workspace
  workspaceWidth: number;
  workspaceHeight: number;
  setWorkspaceSize: (w: number, h: number) => void;
  gridVisible: boolean;
  setGridVisible: (v: boolean) => void;
  snapToGrid: boolean;
  setSnapToGrid: (v: boolean) => void;
  gridSize: number;
  setGridSize: (s: number) => void;

  // Undo/Redo
  undoStack: Command[];
  redoStack: Command[];
  pushCommand: (cmd: Command) => void;
  undo: () => void;
  redo: () => void;
  withUndo: (type: string, fn: () => void) => void;
  _propertyEditSnapshot: { objects: DesignObject[]; selectedIds: string[] } | null;
  beginPropertyEdit: () => void;
  commitPropertyEdit: () => void;

  // Drawing state
  drawingObject: DesignObject | null;
  setDrawingObject: (obj: DesignObject | null) => void;

  // Project
  projectName: string;
  projectPath: string | null;
  isDirty: boolean;
  setProjectName: (name: string) => void;
  setProjectPath: (path: string | null) => void;
  setDirty: (dirty: boolean) => void;
  loadProject: (project: KerfProject) => void;
  toProject: () => KerfProject;

  // Clipboard
  clipboard: DesignObject[];
  setClipboard: (objects: DesignObject[]) => void;

  // Materials
  materials: MaterialPreset[];
  addMaterial: (m: MaterialPreset) => void;
  removeMaterial: (id: string) => void;
  updateMaterial: (id: string, partial: Partial<MaterialPreset>) => void;

  // Machine connection
  machineConnected: boolean;
  // F19: "door" added to handle Door:n GRBL substates ($10=0 machines)
  machineState: "idle" | "run" | "hold" | "alarm" | "door" | "disconnected";
  machinePosition: { x: number; y: number; z: number };
  grblSValueMax: number;
  grblLaserMode: boolean;
  /** The machine last reported laser mode on ($32=1) but no power scale ($30)
   *  above 0. `grblLaserMode` is then false because of `$30`, so nothing on
   *  screen may say laser mode is off. Written only by the settings read-back. */
  powerScaleUnread: boolean;
  grblAccelX: number;
  grblAccelY: number;
  grblMaxFeedRateX: number; // $110 — 0 = unknown (not yet connected/parsed)
  grblMaxFeedRateY: number; // $111 — 0 = unknown
  setMachineConnected: (connected: boolean) => void;
  setMachineState: (state: "idle" | "run" | "hold" | "alarm" | "door" | "disconnected") => void;
  setMachinePosition: (pos: { x: number; y: number; z: number }) => void;
  setGrblSValueMax: (v: number) => void;
  setGrblLaserMode: (v: boolean) => void;
  setPowerScaleUnread: (v: boolean) => void;
  setGrblAccel: (x: number, y: number) => void;
  setGrblMaxFeedRate: (x: number, y: number) => void;

  // Machine limit/homing flags (read from $20/$21/$22 on connect)
  grblSoftLimits: boolean; // $20: soft limits enabled in firmware
  grblHardLimits: boolean; // $21: hard limits enabled in firmware
  grblHoming: boolean; // $22: homing cycle enabled (requires limit switches)
  // Read-only alias of `trustHomed` (motion trust B2+B3): written only by
  // `setTrust`, never set directly. Homed comes from native snapshots.
  machineHomed: boolean;
  setGrblSoftLimits: (v: boolean) => void;
  setGrblHardLimits: (v: boolean) => void;
  setGrblHoming: (v: boolean) => void;

  // Motion trust (relay kerf-safety-motion-trust B2+B3): scalars copied from
  // accepted current-connection native snapshots by `consumeStatusOutcome`.
  // Native is authoritative; TS may only make them MORE conservative
  // between snapshots (provisional invalidation in connection.ts).
  trustHomed: boolean; // native: a clean $H at the current trust epoch
  trustUnitsMm: boolean; // native: $13=0 read on this connection since the last settings write
  motionPending: boolean; // native: a motion send is in flight
  trustObserved: boolean; // native: a barrier observation is current (observedSeq present)
  basisSeq: number | null; // the observation's snapshot seq: a jog's `jogBasis`
  basisPosition: { x: number; y: number; z: number } | null; // the observation's MPos: the clip's position
  /** Whether this machine homes (`$22`), as native read it on this connection.
   *  "unread" is not "off". Unlike `grblHoming`, it never outlives a connection. */
  homingSetting: "on" | "off" | "unread";
  /** native: the machine is locked by Kerf's own reset and nothing else. */
  resetLock: boolean;
  setTrust: (p: Partial<TrustScalars>) => void;

  // Work coordinate offset (WCO from GRBL status reports)
  workCoordOffset: { x: number; y: number };
  setWorkCoordOffset: (offset: { x: number; y: number }) => void;

  // The work origin Kerf saw being set, and what is in doubt about it. Runtime
  // only, never saved; written only by `lib/machine/workOrigin.ts`. The memory is
  // a stored object, replaced on change.
  originMemory: OriginMemory | null;
  originQuestion: OriginQuestion;
  setOriginState: (memory: OriginMemory | null, question: OriginQuestion) => void;

  // B2b: snapshot-derived fields
  positionKind: "machine" | "work" | null; // MPos vs WPos identity, never merged
  setPositionKind: (kind: "machine" | "work" | null) => void;
  spindleSpeed: number; // Last known spindle speed from snapshot
  setSpindleSpeed: (v: number) => void;
  feedRate: number; // Last known feed rate from snapshot
  setFeedRate: (v: number) => void;
  accessoryFlags: string | null; // Raw A: field flags, null = unknown (NOT off)
  setAccessoryFlags: (v: string | null) => void;
  statusStale: boolean; // B2b: true when last valid status is older than 3s
  setStatusStale: (v: boolean) => void;
  /** Display only: a job has ended and no status report has been accepted since,
   *  so the stored state is the one from before it. The status displays read
   *  this; no gate does (`statusStale` is theirs). Set by `setJobRunning`,
   *  cleared by `setTrust` when it carries a report's `basisSeq`. */
  statusAwaited: boolean;
  /** For an ending that keeps `jobRunning` true (drain "unknown"). */
  markStatusAwaited: () => void;

  // The last STOP's outcome, for the job bar. Runtime only, never saved;
  // written only by `lib/machine/stopOutcome.ts`.
  stopOutcome: StopOutcomeView | null;
  setStopOutcome: (view: StopOutcomeView | null) => void;

  // Workspace verification — true only when $130/$131 were both > 0
  workspaceVerified: boolean;
  setWorkspaceVerified: (v: boolean) => void;
  // An opened file changed the origin while connected. A settings read knows the
  // bed size but not the origin, so only the operator's confirmation clears this.
  originUnchecked: boolean;
  setOriginUnchecked: (v: boolean) => void;

  // Derived: soft limits are actually active (must be checked outside selector)
  // softLimitsActive = grblSoftLimits && grblHoming && machineHomed
  // Exposed as a plain field updated by setters so selectors can read it as a primitive
  softLimitsActive: boolean;

  // Console
  consoleLines: Array<{ text: string; type: "sent" | "received" | "info" | "error" | "warning" }>;
  addConsoleLine: (text: string, type: "sent" | "received" | "info" | "error" | "warning") => void;
  clearConsole: () => void;
  /** The newest console line when the machine was last connected, or null. The line itself, so
   *  that the place is kept as older lines fall off. Written only by `markConnection`. */
  connectMark: AppState["consoleLines"][number] | null;
  markConnection: () => void;

  // G-code / Preview
  gcodeResult: {
    gcode: string;
    moves: Array<{ x: number; y: number; moveType: string; speed: number; power: number }>;
    totalDistance: number;
    cutDistance: number;
    travelDistance: number;
    estimatedTimeSecs: number;
    lineCount: number;
  } | null;
  gcodeStale: boolean;
  /** TB3 guard: incremented by loadProject (Open, Open Recent, New, autosave
   *  recovery). Runtime only; never saved. */
  projectEpoch: number;
  /** TB3 guard: sequence number of the most recently started generation.
   *  Never reset (not by loadProject, not by a panel remount). */
  generationSeq: number;
  /** Starts a generation: increments generationSeq and captures the project
   *  epoch and the generation inputs in one synchronous step. */
  beginGeneration: () => GenerationTicket;
  /** True while the ticket is still the newest generation in this project. */
  isTicketCurrent: (ticket: GenerationTicket) => boolean;
  /** The only production writer of a generated gcodeResult. Discards a result
   *  from another project or a superseded generation; publishes stale when any
   *  input changed since the ticket was taken. One synchronous action. */
  publishGeneration: (
    ticket: GenerationTicket,
    result: NonNullable<AppState["gcodeResult"]>
  ) => PublishOutcome;
  previewVisible: boolean;
  setPreviewVisible: (v: boolean) => void;
  jobRunning: boolean;
  jobProgress: number;
  setJobRunning: (running: boolean) => void;
  setJobProgress: (p: number) => void;
  // F18: serialBusy — set true by the material-test streaming loop for the
  // duration of its send and cleared on exit. NOTHING READS IT: no production
  // code path gates on this flag today. Reserved for the planned job-stream
  // gating in the streaming/abort remediation (docs/audit-2026-07-10.md §A).
  serialBusy: boolean;
  setSerialBusy: (busy: boolean) => void;

  // Z-Order
  /** Move every selected object one place, keeping their own order, as one undo step. */
  moveSelectionInOrder: (direction: "forward" | "backward") => void;
  moveObjectForward: (id: string) => void;
  moveObjectBackward: (id: string) => void;
  moveObjectToFront: (id: string) => void;
  moveObjectToBack: (id: string) => void;

  // Alignment
  alignObjects: (alignment: "left" | "right" | "top" | "bottom" | "hcenter" | "vcenter") => void;
  distributeObjects: (direction: "horizontal" | "vertical") => void;

  // Flip
  flipObjects: (axis: "horizontal" | "vertical") => void;

  // Group
  groupSelected: () => void;
  ungroupSelected: () => void;

  // Convert to Path
  convertToPath: (id: string) => void;
  convertTextToPath: (id: string) => Promise<void>;

  // Rotate 90
  rotate90: (direction: "cw" | "ccw") => void;

  // Array tools
  gridArray: (rows: number, cols: number, spacingX: number, spacingY: number) => void;
  circularArray: (count: number, radius: number, startAngle: number) => void;

  // Selection helpers
  invertSelection: () => void;
  selectByLayer: (layerIndex: number) => void;
  selectNext: () => void;
  selectPrev: () => void;
  duplicateInPlace: () => void;

  // Zoom helpers
  zoomToFitSelection: () => void;
  zoomToFitAll: () => void;

  // Boolean operations
  booleanUnion: () => void;
  booleanDifference: () => void;
  booleanIntersection: () => void;
  booleanXor: () => void;
  offsetPaths: (distance: number) => void;

  // Start corner for cut ordering
  startCorner: StartCorner;
  setStartCorner: (corner: StartCorner) => void;

  // Device origin: true = Y=0 at top (common for diode/CO2 lasers), false = Y=0 at bottom (standard GRBL)
  originTop: boolean;
  setOriginTop: (v: boolean) => void;

  // Project notes
  projectNotes: string;
  setProjectNotes: (notes: string) => void;

  // Smart guides
  guides: Array<{ type: "h" | "v"; pos: number }>;
  setGuides: (g: Array<{ type: "h" | "v"; pos: number }>) => void;

  // UI
  showConsole: boolean;
  setShowConsole: (v: boolean) => void;
  /** Bumped by revealConsole so an open, scrolled-up log moves to the newest line. */
  consoleReveal: number;
  revealConsole: () => void;
  statusMessage: string | null;
  setStatusMessage: (msg: string | null) => void;
  // Node editing
  nodeEditState: { pathId: string | null; selectedNodeIndex: number | null };
  setNodeEditState: (state: { pathId: string | null; selectedNodeIndex: number | null }) => void;

  // Text editing
  textEditingId: string | null;
  setTextEditingId: (id: string | null) => void;

  // Dialog state
  openDialogs: Set<string>;
  openDialog: (name: string) => void;
  closeDialog: (name: string) => void;
  // Dialog data (payloads for dialogs that need them)
  dialogData: {
    svgContent: string | null;
    pendingImage: {
      data: string;
      name: string;
      width: number;
      height: number;
      widthMm?: number;
      heightMm?: number;
      detectedDpi?: number;
    } | null;
    ditherPreviewObjectId: string | null;
    pendingPdf: { data: ArrayBuffer; name: string } | null;
  };
  setDialogData: (data: Partial<AppState["dialogData"]>) => void;

  // Variable text generation
  generateVariableText: (config: VariableTextConfig) => Promise<void>;

  // Auto-nesting
  nestObjects: (config: NestConfig) => Promise<NestResult>;
}

let idCounter = 0;
export function generateId(): string {
  return `obj_${Date.now()}_${++idCounter}`;
}

/** Deep-clone a DesignObject, assigning fresh IDs to the root and all children
 *  recursively. Prevents shared-ID aliasing when duplicating groups. */
export function deepCloneObject(obj: DesignObject): DesignObject {
  const clone: DesignObject = {
    ...obj,
    id: generateId(),
    points: obj.points ? obj.points.map((p) => ({ ...p })) : obj.points,
  };
  if (obj.children) {
    clone.children = obj.children.map((child) => deepCloneObject(child));
  }
  return clone;
}

/** - `cleared`: a reset took the work origin, or may have.
 *  - `beforeHome`: it was set before homing, which moves the zero it was measured
 *    from. */
export type OriginQuestion = "cleared" | "beforeHome" | null;

export interface OriginMemory {
  /** As the machine reported them; null until it has. */
  x: number | null;
  y: number | null;
  /** What x and y are in. "unknown": native had not read `$13=0`. */
  unit: "mm" | "unknown";
  /** At least part of it was measured while the machine was not homed. */
  setUnhomed: boolean;
  /** What the last origin line did: see `originLine` in `workOrigin.ts`. After a
   *  `clear`, known numbers are an origin stored in the controller. */
  line: "set" | "part" | "clear" | "other";
  /** That line was answered `ok` and no report has given the offset since. */
  waiting: boolean;
  /** Native's trust epoch before that line. While the value is not known, a report
   *  from another one may come from after a reset. */
  epoch: number | null;
}

/** The motion-trust scalars `setTrust` writes. */
export interface TrustScalars {
  trustHomed: boolean;
  trustUnitsMm: boolean;
  motionPending: boolean;
  trustObserved: boolean;
  basisSeq: number | null;
  basisPosition: { x: number; y: number; z: number } | null;
  homingSetting: "on" | "off" | "unread";
  resetLock: boolean;
}
