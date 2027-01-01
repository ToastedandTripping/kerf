/**
 * W1c — fallback deletion: Rust-engine failure must be LOUD and BLOCKING,
 * exercised through the PRODUCTION MachinePanel handler (the single
 * generateGcode caller):
 *  - console error (durable record) + status line (3s transient pointer)
 *  - gcodeResult untouched (null on first generation, previous value on
 *    stale regenerate) — the null/stale gates keep START and FRAME blocked
 *  - the preview button never opens an empty preview on a failed generation
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { render, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import type { AppState } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { DEFAULT_LAYERS } from "../../../app/types";
import * as geometryActions from "../../../app/store/geometryActions";
import { MachinePanel } from "../MachinePanel";
import { JobActionBar } from "../JobActionBar";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

function previousResult(): NonNullable<AppState["gcodeResult"]> {
  return {
    gcode: "G1 X10 Y20\nG1 X50 Y80",
    moves: [
      { x: 10, y: 20, moveType: "cut", speed: 100, power: 50 },
      { x: 50, y: 80, moveType: "cut", speed: 100, power: 50 },
    ],
    totalDistance: 100,
    cutDistance: 100,
    travelDistance: 0,
    estimatedTimeSecs: 10,
    lineCount: 2,
  };
}

function makeRect(id: string): DesignObject {
  return {
    id,
    type: "rectangle",
    name: `Rect ${id}`,
    transform: { x: 10, y: 10, width: 20, height: 15, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };
}

function seedBase() {
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    layers: DEFAULT_LAYERS,
    machineConnected: true,
    machineState: "idle",
    machinePosition: { x: 0, y: 0, z: 0 },
    jobRunning: false,
    jobProgress: 0,
    gcodeResult: null,
    gcodeStale: false,
    previewVisible: false,
    statusMessage: null,
    workspaceWidth: 500,
    workspaceHeight: 300,
    grblSValueMax: 1000,
    // NOTE-1: workspaceVerified is now fail-closed (undefined blocks); seed as true
    // so this suite tests G-code failure gating, not workspace verification gating.
    workspaceVerified: true,
    // $32=1 gate: seed as true so this suite tests G-code failure, not laser mode.
    grblLaserMode: true,
    // B2b: statusStale must be false for canStartJob to pass.
    statusStale: false,
  });
}

/** Engine mock: serial endpoints work, G-code generation always fails. */
function mockBrokenEngine() {
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "list_serial_ports") return [];
    if (cmd === "serial_get_status")
      return { status: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>", events: [] };
    if (cmd === "generate_gcode" || cmd === "generate_image_gcode")
      throw new Error("engine exploded");
    return undefined;
  });
}

function consoleTexts(): string[] {
  return useStore.getState().consoleLines.map((l) => l.text);
}

describe("Rust-engine failure is loud and blocking (fallback deleted)", () => {
  beforeEach(() => {
    cleanup();
    mockInvoke.mockReset();
    localStorage.clear();
    seedBase();
  });

  it("FIRST-generation failure: console + status line, gcodeResult stays null, START/FRAME blocked", async () => {
    mockBrokenEngine();
    useStore.getState().addObject(makeRect("r1"));
    const { getByText } = render(
      <>
        <MachinePanel />
        <JobActionBar />
      </>
    );

    fireEvent.click(getByText("Generate G-code"));
    await waitFor(() =>
      expect(
        consoleTexts().some(
          (t) => t.includes("G-code generation failed") && t.includes("engine exploded")
        )
      ).toBe(true)
    );
    expect(useStore.getState().statusMessage).toBe("G-code generation failed — see console");
    expect(useStore.getState().gcodeResult).toBeNull();

    const start = getByText("START") as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.title).toBe("Generate G-code first");
    const frame = getByText("FRAME") as HTMLButtonElement;
    expect(frame.disabled).toBe(true);
    expect(frame.title).toBe("Generate G-code first");
  });

  it("text whose font fails: no result, START/FRAME blocked, the console names the text", async () => {
    const convert = vi
      .spyOn(geometryActions, "textObjectToPaths")
      .mockRejectedValue(new Error("no such font"));
    try {
      // The engine works here: only the text is at fault.
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === "list_serial_ports") return [];
        if (cmd === "serial_get_status")
          return { status: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>", events: [] };
        if (cmd === "generate_gcode") return previousResult();
        return undefined;
      });
      useStore.getState().addObject(makeRect("border"));
      useStore.getState().addObject({
        ...makeRect("word"),
        type: "text",
        name: "KERF",
        text: "KERF",
        fontSize: 10,
        fontFamily: "sans-serif",
      });
      const { getByText } = render(
        <>
          <MachinePanel />
          <JobActionBar />
        </>
      );

      fireEvent.click(getByText("Generate G-code"));
      // Either ending writes a line that starts like this, so a job that goes
      // through fails on the checks below and not on a timeout.
      await waitFor(() =>
        expect(consoleTexts().some((t) => /^G-code generat(ed|ion failed)/.test(t))).toBe(true)
      );
      expect(useStore.getState().gcodeResult).toBeNull();
      expect((getByText("START") as HTMLButtonElement).disabled).toBe(true);
      expect((getByText("FRAME") as HTMLButtonElement).disabled).toBe(true);
      const errors = useStore.getState().consoleLines.filter((l) => l.type === "error");
      expect(errors.some((l) => l.text.includes('Text "KERF"'))).toBe(true);
    } finally {
      convert.mockRestore();
    }
  });

  it("STALE-regenerate failure: gcodeResult keeps its previous value, stale gate still blocks", async () => {
    mockBrokenEngine();
    const prev = previousResult();
    useStore.setState({ gcodeResult: prev });
    useStore.getState().addObject(makeRect("r1")); // objects write flips gcodeStale
    expect(useStore.getState().gcodeStale).toBe(true);
    const { getByText } = render(
      <>
        <MachinePanel />
        <JobActionBar />
      </>
    );

    fireEvent.click(getByText("Regenerate G-code"));
    await waitFor(() =>
      expect(consoleTexts().some((t) => t.includes("G-code generation failed"))).toBe(true)
    );
    // Untouched, not nulled: the previous result object is still there…
    expect(useStore.getState().gcodeResult).toBe(prev);
    // …and the STALE gate (set by the edit that prompted regeneration) blocks.
    expect(useStore.getState().gcodeStale).toBe(true);
    const start = getByText("START") as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.title).toBe("Design changed -- regenerate G-code");
    expect((getByText("FRAME") as HTMLButtonElement).disabled).toBe(true);
  });

  it("preview button does NOT open the preview when generation fails", async () => {
    mockBrokenEngine();
    useStore.getState().addObject(makeRect("r1"));
    const { getByText } = render(
      <>
        <MachinePanel />
        <JobActionBar />
      </>
    );

    fireEvent.click(getByText("Preview"));
    await waitFor(() =>
      expect(consoleTexts().some((t) => t.includes("G-code generation failed"))).toBe(true)
    );
    expect(useStore.getState().previewVisible).toBe(false);
  });
});
