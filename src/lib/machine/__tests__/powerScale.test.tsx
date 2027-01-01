/**
 * T5-5: a machine whose power scale ends at 255 ($30=255).
 *
 * Everywhere else the scale is 1000, which is also the engine's fallback, so a
 * scale that was ignored would look right. On this machine it is about four
 * times the power asked for.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { render, fireEvent, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject } from "../../../app/types";
import { MaterialTestDialog } from "../../../components/panels/MaterialTestDialog";
import { generateGcode, previewImageDither } from "../gcodeGen";
import { _testResetJobSession } from "../jobSession";
import { SerialTraceRecorder } from "./serialTraceHarness";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;
let recorder: SerialTraceRecorder;

const object = (id: string, layerIndex: number, more: Partial<DesignObject>): DesignObject => ({
  id,
  type: "rectangle",
  name: id,
  transform: { x: 20, y: 20, width: 30, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
  ...more,
});

/** Only a report newer than the last one counts. */
let statusSeq = 0;

beforeEach(() => {
  mockInvoke.mockReset();
  recorder = new SerialTraceRecorder(() => ({ responses: ["ok"], drained: [] }));
  mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "generate_gcode" || cmd === "generate_image_gcode") {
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
    // A job reads a whole report before its first line. This machine does not home.
    if (cmd === "serial_get_status") {
      const raw = "<Idle|MPos:0.000,0.000,0.000|FS:0,0>";
      return {
        status: raw,
        events: [],
        kind: "report",
        snapshot: {
          epoch: 1,
          seq: ++statusSeq,
          state: "idle",
          positionKind: "MPos",
          position: [0, 0, 0],
          wco: null,
          feed: 0,
          spindle: 0,
          accessory: "Unknown",
          units: "Unknown",
          raw,
          unknownFields: [],
          homing: "off",
          motionPending: false,
        },
      };
    }
    return recorder.handler(cmd, args);
  });
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    layers: DEFAULT_LAYERS.map((l) => ({ ...l })),
    consoleLines: [],
    machineConnected: true,
    machineState: "idle",
    jobRunning: false,
    workspaceWidth: 400,
    workspaceHeight: 300,
    originTop: false,
    workspaceVerified: true,
    workCoordOffset: { x: 0, y: 0 },
    grblLaserMode: true,
    grblSValueMax: 255,
    statusStale: false,
    homingSetting: "off",
    trustHomed: false,
  });
});

afterEach(async () => {
  await recorder.dispose();
  _testResetJobSession();
  useStore.setState({ grblSValueMax: 1000, machineConnected: false, jobRunning: false });
});

/** The arguments of every call to `cmd`. */
const asked = (cmd: string) =>
  mockInvoke.mock.calls.filter(([c]) => c === cmd).map(([, args]) => args);

describe("a machine with $30=255 (T5-5)", () => {
  it("the scale reaches the engine with a drawing, a picture and the picture's preview", async () => {
    useStore.getState().addObject(object("part", 2, {}));
    useStore
      .getState()
      .addObject(object("photo", 0, { type: "image", imageData: "data:image/png;base64,AAAA" }));

    await generateGcode(undefined, () => {});
    expect(asked("generate_gcode")).toEqual([expect.objectContaining({ sValueMax: 255 })]);
    const picture = { request: expect.objectContaining({ sValueMax: 255 }) };
    expect(asked("generate_image_gcode")).toEqual([picture]);

    await previewImageDither("photo");
    expect(asked("preview_image_dither")).toEqual([picture]);
  });

  it("no line of a material test asks for more than 255", async () => {
    const onClose = vi.fn();
    const { getByText, getByLabelText } = render(<MaterialTestDialog open onClose={onClose} />);
    // Labels engrave real text, whose font does not load under jsdom.
    fireEvent.click(getByLabelText("Labels"));
    fireEvent.click(getByText("Send to Machine"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await waitFor(() => expect(useStore.getState().jobRunning).toBe(false), { timeout: 5000 });

    const powers = recorder
      .sentCommands()
      .flatMap((c) => [...c.split(";")[0].matchAll(/S(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1])));
    // The grid runs up to 100% power, so the strongest line is the scale itself.
    expect(Math.max(...powers)).toBe(255);
  });
});
