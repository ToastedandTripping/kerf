/**
 * START can be held because the machine gave no usable power scale ($30) while
 * laser mode ($32) is on. Every place that explains the hold must then name
 * `$30` and never say laser mode is off. The state is always reached through a
 * real settings reply; only the native call is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { render, cleanup, fireEvent, act, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject } from "../../../app/types";
import { POWER_SCALE_TEXT } from "../../../lib/machine/canStartJob";
import { machineConnection } from "../../../lib/machine/connection";
import { generateGcode } from "../../../lib/machine/gcodeGen";
import { JobActionBar } from "../JobActionBar";
import { MachinePanel } from "../MachinePanel";
import { MaterialTestDialog } from "../MaterialTestDialog";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;
/** The same fault said beside the button that reads `$30` again. */
const PANEL_TEXT =
  "The machine sent no usable power scale ($30). Read it again, or set it in Machine Settings.";
const LASER_OFF = /laser mode( \(\$32\))? is (off|disabled)/i;

/** What the machine answers to `$$`. */
let settings: string[];

function sent(): string[] {
  return mockInvoke.mock.calls
    .filter(([cmd]) => cmd === "serial_send")
    .map(([, args]) => (args as { command: string }).command);
}

function consoleTexts(): string[] {
  return useStore.getState().consoleLines.map((l) => l.text);
}

/** Read `$$` with the given reply. */
async function machineSays(...reply: string[]) {
  settings = reply;
  await act(async () => void (await machineConnection.send("$$")));
}

function emptyResult() {
  return {
    gcode: "G21\nG90\nM5\nM2",
    moves: [],
    totalDistance: 0,
    cutDistance: 0,
    travelDistance: 0,
    estimatedTimeSecs: 0,
    lineCount: 4,
  };
}

function rect(layerIndex: number): DesignObject {
  return {
    id: "r1",
    type: "rectangle",
    name: "r1",
    transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#000",
    strokeWidth: 1,
    opacity: 1,
  };
}

beforeEach(() => {
  settings = [];
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args?: { command?: string }) => {
    if (cmd === "list_serial_ports") return [];
    if (cmd === "generate_gcode") return emptyResult();
    if (cmd === "serial_send")
      return { responses: args?.command === "$$" ? settings : ["ok"], drained: [] };
    return undefined;
  });
  localStorage.clear();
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
    jobRunning: false,
    statusStale: false,
    workspaceVerified: true,
    workspaceWidth: 500,
    workspaceHeight: 300,
    originTop: false,
    gcodeResult: null,
    gcodeStale: false,
    grblSValueMax: 1000,
    grblLaserMode: false,
    powerScaleUnread: false,
    stopOutcome: null,
    motionPending: false,
  });
});

afterEach(cleanup);

describe.each([
  ["no $30 line", ["$32=1", "ok"]],
  ["a $30 of 0", ["$30=0", "$32=1", "ok"]],
])("laser mode on, %s", (_name, reply) => {
  it("the job bar names the power scale", async () => {
    await machineSays(...reply);
    const { getByTestId, container } = render(<JobActionBar />);
    expect(getByTestId("job-refusal").textContent).toBe(POWER_SCALE_TEXT);
    expect(container.textContent).not.toMatch(LASER_OFF);
  });

  it("the Machine panel names the power scale and offers to read it again", async () => {
    await machineSays(...reply);
    const { getByText, queryByText, container } = render(<MachinePanel />);
    // The panel does not send the reader to the panel they are in.
    const box = getByText(PANEL_TEXT).parentElement!;
    expect(box.contains(getByText("Read $30 Again"))).toBe(true);
    expect(queryByText(/^Enable Laser Mode/)).toBeNull();
    expect(container.textContent).not.toMatch(LASER_OFF);
  });

  it.each(["Constant power", "Variable power (laser mode)"])(
    "the material test names the power scale above and on both buttons: %s",
    async (mode) => {
      await machineSays(...reply);
      const { getByText, getByTestId, getByTitle, container } = render(
        <MaterialTestDialog open onClose={vi.fn()} />
      );
      fireEvent.click(getByTitle(mode));
      expect(getByTestId("material-test-standing").textContent).toBe(POWER_SCALE_TEXT);
      expect((getByText("Send to Machine") as HTMLButtonElement).title).toBe(POWER_SCALE_TEXT);
      expect((getByText("Frame") as HTMLButtonElement).title).toBe(POWER_SCALE_TEXT);
      expect(container.textContent).not.toMatch(LASER_OFF);
    }
  );

  it.each([
    ["a filled job", 0, "variable"],
    ["a constant-power line job", 2, "constant"],
  ] as const)("generating %s warns about the power scale only", async (_job, layer, powerMode) => {
    await machineSays(...reply);
    useStore.setState({
      consoleLines: [],
      layers: DEFAULT_LAYERS.map((l) => ({ ...l, powerMode })),
    });
    useStore.getState().addObject(rect(layer));
    await generateGcode();
    expect(consoleTexts().some((t) => t.startsWith(POWER_SCALE_TEXT))).toBe(true);
    expect(consoleTexts().some((t) => LASER_OFF.test(t))).toBe(false);
  });
});

describe("the way out", () => {
  it("Read $30 Again sends only $$, and a good reply clears the hold", async () => {
    await machineSays("$32=1", "ok");
    const { getByText, queryByText } = render(<MachinePanel />);
    getByText(PANEL_TEXT);
    mockInvoke.mockClear();
    settings = ["$30=500", "$32=1", "ok"];
    fireEvent.click(getByText("Read $30 Again"));
    await waitFor(() => expect(queryByText(PANEL_TEXT)).toBeNull());
    expect(sent()).toEqual(["$$"]);
    expect(useStore.getState().grblLaserMode).toBe(true);
    expect(useStore.getState().grblSValueMax).toBe(500);
  });

  it("a reply with no settings in it does not change the reason", async () => {
    await machineSays("$32=1", "ok");
    await machineSays("error:8");
    const { getByTestId } = render(<JobActionBar />);
    expect(getByTestId("job-refusal").textContent).toBe(POWER_SCALE_TEXT);
  });
});

describe("the power scale is not blamed for anything else", () => {
  it("$32=0 still says laser mode is off, on the bar and in the panel", async () => {
    await machineSays("$32=1", "ok");
    await machineSays("$32=0", "ok");
    const bar = render(<JobActionBar />);
    expect(bar.getByTestId("job-refusal").textContent).toMatch(LASER_OFF);
    cleanup();
    const panel = render(<MachinePanel />);
    expect(panel.container.textContent).toMatch(LASER_OFF);
    panel.getByText("Enable Laser Mode ($32=1)");
  });

  it("a settings write drops the old reason", async () => {
    await machineSays("$32=1", "ok");
    expect(useStore.getState().powerScaleUnread).toBe(true);
    await machineConnection.send("$32=0");
    expect(useStore.getState().powerScaleUnread).toBe(false);
  });

  it("a disconnect drops the old reason", async () => {
    await machineSays("$32=1", "ok");
    expect(useStore.getState().powerScaleUnread).toBe(true);
    await machineConnection.disconnect();
    expect(useStore.getState().powerScaleUnread).toBe(false);
  });
});
