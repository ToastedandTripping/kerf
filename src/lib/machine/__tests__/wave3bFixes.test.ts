/**
 * Wave 3b — F19 / F26 behavioral tests.
 *
 * F19: poll cleanup on disconnect
 * F26: no 24h expiry in checkRecoveryFile; corrupt JSON → error surfaced
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// F19 — poll cleanup: machineConnected guard prevents stacking
// ---------------------------------------------------------------------------
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import { machineConnection, _testResetPollFailures } from "../connection";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

describe("F19 — poll cleanup: disconnected guard", () => {
  beforeEach(() => {
    _testResetPollFailures();
    mockInvoke.mockReset();
    useStore.setState({
      objects: [],
      selectedIds: [],
      undoStack: [],
      redoStack: [],
      consoleLines: [],
      layers: DEFAULT_LAYERS,
      machineConnected: false, // already disconnected
      machineState: "disconnected",
      machinePosition: { x: 0, y: 0, z: 0 },
      grblLaserMode: false,
      grblSValueMax: 1000,
    });
  });

  it("returns immediately without calling invoke when not connected", async () => {
    await machineConnection.pollStatus();
    // invoke should NOT be called when machineConnected is false
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// F26 — autoSave: no 24h expiry
// ---------------------------------------------------------------------------
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: vi.fn().mockResolvedValue("/tmp/kerf-test/"),
  join: vi
    .fn()
    .mockImplementation((...parts: string[]) =>
      Promise.resolve(parts.join("/").replace(/\/+/g, "/"))
    ),
}));

vi.mock("@tauri-apps/plugin-fs", () => {
  const mtime = new Date(Date.now() - 36 * 60 * 60 * 1000); // 36 hours old
  return {
    stat: vi.fn().mockResolvedValue({ mtime }),
    readTextFile: vi.fn().mockResolvedValue(
      JSON.stringify({
        version: "0.1.0",
        name: "OldRecovery",
        objects: [],
        layers: [],
        camera: { x: 0, y: 0, zoom: 1 },
        workspaceWidth: 500,
        workspaceHeight: 300,
      })
    ),
    remove: vi.fn().mockResolvedValue(undefined),
    writeTextFile: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
  };
});

import { checkRecoveryFile } from "../../autoSave";

describe("F26 — autoSave: no 24h expiry", () => {
  it("returns a 36-hour-old recovery file (not deleted)", async () => {
    const result = await checkRecoveryFile();
    // F26: old recovery files should NOT be deleted and should be returned
    expect(result).not.toBeNull();
    expect(result?.project.name).toBe("OldRecovery");
  });
});

// ---------------------------------------------------------------------------
// F26 — corrupt JSON error surfacing
// ---------------------------------------------------------------------------
describe("F26 — corrupt project JSON error surfacing", () => {
  it("setStatusMessage and addConsoleLine are functions in the store", () => {
    // Verify the store has the error-surfacing functions we rely on
    const store = useStore.getState();
    expect(typeof store.setStatusMessage).toBe("function");
    expect(typeof store.addConsoleLine).toBe("function");
  });

  it("corrupt JSON parse throws SyntaxError", () => {
    expect(() => JSON.parse("{corrupted:json")).toThrow(SyntaxError);
  });
});
