/**
 * File > New keeps the current setup: bed size, start corner and origin.
 * Those four values go into the generate request, so they decide where the
 * next job burns. Opening an existing file is a different path and keeps its
 * own defaults.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  message: vi.fn().mockResolvedValue("No"), // "Don't Save"
  save: vi.fn(),
  open: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: vi.fn(),
  readTextFile: vi.fn(),
  readFile: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import { DEFAULT_MATERIALS } from "../../materials";
import type { DesignObject, MaterialPreset, StartCorner } from "../../../app/types";
import { generateGcode } from "../../machine/gcodeGen";
import { fileOperations, loadProjectWithMigrations, parseAndValidateProject } from "../index";

const mockInvoke = vi.mocked(invoke);

/** New hands the loader the shared defaults. Frozen, any write in place throws. */
function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  Object.values(value).forEach(deepFreeze);
  Object.freeze(value);
}
deepFreeze(DEFAULT_LAYERS);
deepFreeze(DEFAULT_MATERIALS);

/** A 40 x 30 rectangle at x 10, y 10. */
const RECT: DesignObject = {
  id: "r1",
  type: "rectangle",
  name: "Rect r1",
  transform: { x: 10, y: 10, width: 40, height: 30, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
};

/** What a top-left owner's work must be generated with. The engine puts this
 *  rectangle at Y -10 to -40. */
const TOP_LEFT_400 = {
  originTop: true,
  startCorner: "topLeft",
  workspaceWidth: 400,
  workspaceHeight: 415,
};

/** What the same work was generated with after New before this fix (the
 *  engine put it at Y 290 to 260). It is still what a file that names no
 *  origin and a 500 x 300 bed loads as. */
const LOAD_DEFAULTS_500 = {
  originTop: false,
  startCorner: "bottomLeft",
  workspaceWidth: 500,
  workspaceHeight: 300,
};

const CUSTOM_PRESET: MaterialPreset = {
  id: "custom_1",
  name: "My acrylic",
  material: "Acrylic",
  thickness: "3mm",
  mode: "line",
  power: 80,
  powerMin: 0,
  speed: 450,
  passes: 1,
  airAssist: true,
  interval: 0.1,
};

function setSetup(width: number, height: number, startCorner: StartCorner, originTop: boolean) {
  useStore.setState({
    workspaceWidth: width,
    workspaceHeight: height,
    startCorner,
    originTop,
  });
}

function setup() {
  const { workspaceWidth, workspaceHeight, startCorner, originTop } = useStore.getState();
  return { originTop, startCorner, workspaceWidth, workspaceHeight };
}

/** Draw the rectangle, generate, and return the one generate_gcode request. */
async function generateRequest(): Promise<Record<string, unknown>> {
  mockInvoke.mockClear();
  useStore.getState().addObject(structuredClone(RECT));
  await generateGcode();
  const calls = mockInvoke.mock.calls.filter(([cmd]) => cmd === "generate_gcode");
  expect(calls).toHaveLength(1);
  return structuredClone(calls[0][1]) as Record<string, unknown>;
}

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue({
    gcode: "G21\nG90\nM5\nM2",
    moves: [],
    totalDistance: 0,
    cutDistance: 0,
    travelDistance: 0,
    estimatedTimeSecs: 0,
    lineCount: 4,
  });
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    layers: DEFAULT_LAYERS,
    materials: DEFAULT_MATERIALS,
    isDirty: false,
    projectPath: null,
  });
});

describe("File > New keeps the current setup", () => {
  it("N1: leaves bed size, start corner and origin alone, even with unsaved work", async () => {
    setSetup(400, 415, "topLeft", true);
    useStore.getState().addObject(structuredClone(RECT));
    expect(useStore.getState().isDirty).toBe(true);

    await fileOperations.newProject();

    expect(useStore.getState().objects).toEqual([]);
    expect(setup()).toEqual(TOP_LEFT_400);
  });

  it("N2: the same drawing sends the same generate request before and after New", async () => {
    setSetup(400, 415, "topLeft", true);
    const before = await generateRequest();

    await fileOperations.newProject();
    const after = await generateRequest();

    expect(before).toMatchObject(TOP_LEFT_400);
    expect(after).toEqual(before);
  });

  it("N5: a saved preset survives New, and each built-in is listed once", async () => {
    useStore.getState().addMaterial({ ...CUSTOM_PRESET });
    const before = structuredClone(useStore.getState().materials);

    await fileOperations.newProject();

    const { materials } = useStore.getState();
    expect(materials).toEqual(before);
    expect(materials).toContainEqual(CUSTOM_PRESET);
    expect(new Set(materials.map((m) => m.id)).size).toBe(DEFAULT_MATERIALS.length + 1);
    expect(materials).toHaveLength(DEFAULT_MATERIALS.length + 1);
  });

  it("N6: New twice leaves every layer and preset speed as it was", async () => {
    useStore.getState().addMaterial({ ...CUSTOM_PRESET });
    const presetSpeeds = useStore.getState().materials.map((m) => m.speed);

    await fileOperations.newProject();
    await fileOperations.newProject();

    const state = useStore.getState();
    expect(state.layers.map((l) => l.speed)).toEqual([6000, 3000, 1200, 1200, 1200, 1200]);
    expect(state.materials.map((m) => m.speed)).toEqual(presetSpeeds);
    expect(presetSpeeds[presetSpeeds.length - 1]).toBe(450);
  });

  it("N7: built-in presets come fresh from Kerf, not from the opened file", async () => {
    const inflated = DEFAULT_MATERIALS.map((m) => ({ ...m, speed: m.speed * 60 }));
    const file = parseAndValidateProject(
      JSON.stringify({
        version: "0.1.0",
        formatVersion: 4,
        name: "Inflated",
        objects: [],
        layers: DEFAULT_LAYERS,
        camera: { x: 0, y: 0, zoom: 1 },
        workspaceWidth: 500,
        workspaceHeight: 300,
        materials: [...inflated, CUSTOM_PRESET],
      }),
      "inflated.kerf"
    );
    expect(loadProjectWithMigrations(file!, { fromDisk: true })).toBe(true);

    await fileOperations.newProject();

    const { materials } = useStore.getState();
    expect(materials).toEqual([...DEFAULT_MATERIALS, CUSTOM_PRESET]);
    expect(materials.find((m) => m.id === "ply-3-cut")?.speed).toBe(600);
  });

  it("N3: a file that names no origin still loads bottom-left", async () => {
    setSetup(400, 415, "topLeft", true);
    const file = parseAndValidateProject(
      JSON.stringify({
        version: "0.1.0",
        formatVersion: 4,
        name: "Old",
        objects: [],
        layers: DEFAULT_LAYERS,
        camera: { x: 0, y: 0, zoom: 1 },
        workspaceWidth: 500,
        workspaceHeight: 300,
      }),
      "old.kerf"
    );
    expect(loadProjectWithMigrations(file!, { fromDisk: true })).toBe(true);

    expect(setup()).toEqual(LOAD_DEFAULTS_500);
    expect(await generateRequest()).toMatchObject(LOAD_DEFAULTS_500);
  });

  it("N4: a bottom-left machine stays bottom-left", async () => {
    setSetup(400, 415, "bottomLeft", false);

    await fileOperations.newProject();

    expect(setup()).toEqual({ ...TOP_LEFT_400, startCorner: "bottomLeft", originTop: false });
  });
});
