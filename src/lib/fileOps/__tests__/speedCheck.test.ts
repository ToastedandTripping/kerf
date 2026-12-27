/**
 * Opening a project with speeds far beyond normal says so and changes nothing.
 * Older builds could save speeds multiplied by 60.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import { DEFAULT_MATERIALS } from "../../materials";
import type { Layer, MaterialPreset } from "../../../app/types";
import { fileOperations, loadProjectWithMigrations, parseAndValidateProject } from "../index";

const PRESET: MaterialPreset = {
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

/** The Score and Cut layers, as copies. */
function layers(scoreSpeed: number, cutSpeed: number): Layer[] {
  return [
    { ...DEFAULT_LAYERS[1], speed: scoreSpeed },
    { ...DEFAULT_LAYERS[2], speed: cutSpeed },
  ];
}

/** Read a file the way Open, Recent and crash recovery all do. */
function openFile(fileLayers: Layer[], materials: MaterialPreset[] = [], formatVersion = 4) {
  const project = parseAndValidateProject(
    JSON.stringify({
      version: "0.1.0",
      formatVersion,
      name: "Saved",
      objects: [],
      layers: fileLayers,
      camera: { x: 0, y: 0, zoom: 1 },
      workspaceWidth: 500,
      workspaceHeight: 300,
      materials,
    }),
    "recovery.kerf"
  );
  expect(loadProjectWithMigrations(project!)).toBe(true);
}

const warnings = () => useStore.getState().consoleLines.filter((l) => l.type === "warning");

beforeEach(() => {
  useStore.setState({ consoleLines: [], statusMessage: null, showConsole: false });
});

describe("opening a project with speeds far beyond normal", () => {
  it("S1: names each one in one warning and changes nothing", () => {
    openFile(layers(3000, 72000), [{ ...PRESET, speed: 36001 }]);

    expect(warnings().map((l) => l.text)).toEqual([
      "Check the speeds before you burn. Cut is set to 72000 mm/min; " +
        "preset My acrylic is set to 36001 mm/min. " +
        "An older Kerf could multiply speeds by 60 when you chose File > New. " +
        "If you raised power or passes to make up for it, put them back when you correct the speed.",
    ]);
    expect(useStore.getState().showConsole).toBe(true);
    expect(useStore.getState().statusMessage).toBe("Check the speeds before you burn");
    expect(useStore.getState().layers.map((l) => l.speed)).toEqual([3000, 72000]);
    expect(useStore.getState().materials.map((m) => m.speed)).toEqual([36001]);
  });

  it("S2: says nothing at the limit", () => {
    openFile(layers(36000, 36000), [{ ...PRESET, speed: 36000 }]);

    expect(warnings()).toEqual([]);
    expect(useStore.getState().statusMessage).toBeNull();
    expect(useStore.getState().showConsole).toBe(false);
  });

  it("S3: checks the line pass of a Fill+Line layer", () => {
    const [score] = layers(3000, 1200);
    openFile([
      {
        ...score,
        mode: "fillLine",
        lineOverlay: {
          power: 30,
          powerMin: 0,
          speed: 72000,
          passes: 1,
          powerMode: "variable",
        },
      },
    ]);

    expect(warnings()).toHaveLength(1);
    expect(warnings()[0].text).toContain("Score line pass is set to 72000 mm/min");
  });

  it("S4: judges an old mm/s file after converting it", () => {
    openFile(layers(20, 700), [], 1);

    expect(warnings()).toHaveLength(1);
    expect(warnings()[0].text).toContain("Cut is set to 42000 mm/min");
  });

  it.each([
    { formatVersion: 4, saved: 60000, cut: 1200 },
    { formatVersion: 1, saved: 1000, cut: 20 },
  ])("S6: skips empty presets in a version $formatVersion file", async (file) => {
    const damaged = [null, { ...PRESET, speed: file.saved }, null];

    openFile(
      layers(file.cut, file.cut),
      damaged as unknown as MaterialPreset[],
      file.formatVersion
    );

    expect(warnings()[0].text).toContain("preset My acrylic is set to 60000 mm/min");
    expect(useStore.getState().materials.map((m) => m.id)).toEqual(["custom_1"]);
    await fileOperations.newProject();
    expect(useStore.getState().materials).toHaveLength(DEFAULT_MATERIALS.length + 1);
  });

  it("S7: a preset list that is not a list loads as the built-in presets", async () => {
    openFile(layers(3000, 1200), { broken: true } as unknown as MaterialPreset[]);

    expect(useStore.getState().materials).toEqual(DEFAULT_MATERIALS);
    await fileOperations.newProject();
    expect(useStore.getState().materials).toEqual(DEFAULT_MATERIALS);
  });
});
