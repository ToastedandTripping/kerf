/**
 * B9a, W1: the sound of a Material Test, through its own Send button. The window,
 * generator, gate, session and job stream are real; only the IPC and the audio are
 * stand-ins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((event: unknown) => void) | null = null;
  }
  return { invoke: vi.fn(), Channel: MockChannel };
});

import { useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import { _testResetLedger } from "../../../lib/machine/activityLedger";
import { _testResetHoming } from "../../../lib/machine/homeBeforeJob";
import { _testResetJobSession } from "../../../lib/machine/jobSession";
import { resetStatusConsumer } from "../../../lib/machine/machineStatus";
import { operatorStop } from "../../../lib/machine/operatorStop";
import { _testResetStopOutcome } from "../../../lib/machine/stopOutcome";
import { releaseStartHold } from "../../ui/startHold";
import { MaterialTestDialog } from "../MaterialTestDialog";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;
const FINISHED = [660, 880];
const NEEDS_YOU = [330, 330, 330];

let heard: number[];

class FakeAudio extends EventTarget {
  state = "suspended";
  currentTime = 0;
  destination = {};
  async resume() {
    this.state = "running";
  }
  async suspend() {
    this.state = "suspended";
  }
  createGain() {
    const gain = { setValueAtTime: () => {}, linearRampToValueAtTime: () => {} };
    return { gain, connect: () => {}, disconnect: () => {} };
  }
  createOscillator() {
    const note = {
      frequency: { value: 0 },
      onended: null as (() => void) | null,
      connect: () => {},
      start: () => {
        heard.push(note.frequency.value);
      },
      stop: (at: number) => {
        setTimeout(() => note.onended?.(), at * 1000);
      },
    };
    return note;
  }
}

/** The last line of the program has been answered. */
let allSent: boolean;
/** The machine's state word after that. Throws once the cable is out. */
let after: () => string;
let seq = 0;

function report() {
  const word = allSent ? after() : "Idle";
  const raw = `<${word}|MPos:0.000,0.000,0.000|FS:0,0>`;
  return {
    status: raw,
    events: [],
    kind: "report",
    snapshot: {
      epoch: 1,
      seq: ++seq,
      state: word.toLowerCase(),
      positionKind: "MPos",
      position: [0, 0, 0],
      wco: null,
      feed: 0,
      spindle: 0,
      accessory: "Unknown",
      units: "Mm",
      raw,
      unknownFields: [],
      unitsMm: true,
      motionPending: false,
      homed: false,
      homing: "off",
    },
  };
}

const texts = () => useStore.getState().consoleLines.map((l) => l.text);
const running = () => useStore.getState().jobRunning;
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("AudioContext", FakeAudio);
  localStorage.clear();
  _testResetJobSession();
  _testResetLedger();
  _testResetStopOutcome();
  _testResetHoming();
  resetStatusConsumer();
  heard = [];
  allSent = false;
  after = () => "Idle";
  useStore.setState({
    consoleLines: [],
    layers: DEFAULT_LAYERS,
    activeLayerIndex: 0,
    machineConnected: true,
    machineState: "idle",
    jobRunning: false,
    jobProgress: 0,
    gcodeResult: null,
    gcodeStale: false,
    workspaceWidth: 500,
    workspaceHeight: 300,
    grblSValueMax: 1000,
    grblMaxFeedRateX: 30000,
    grblMaxFeedRateY: 30000,
    originTop: false,
    workspaceVerified: true,
    grblLaserMode: true,
    powerScaleUnread: false,
    workCoordOffset: { x: 0, y: 0 },
    trustUnitsMm: true,
    statusStale: false,
    originMemory: null,
    originQuestion: null,
    homingSetting: "off",
    trustHomed: false,
    motionPending: false,
    resetLock: false,
  });
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "serial_job_begin") return 7;
    if (cmd === "serial_send") {
      if (String(args.command).startsWith("M2")) allSent = true;
      return { responses: ["ok"], drained: [] };
    }
    if (cmd === "serial_stream_job") {
      allSent = true;
      return "complete";
    }
    if (cmd === "serial_get_status") return report();
    if (cmd === "serial_stop") {
      return { outcome: "confirmed", epochBefore: 1, epochAfter: 2, messages: [] };
    }
    return undefined;
  });
});

afterEach(async () => {
  await pass(1000);
  cleanup();
  releaseStartHold();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

/** Open the window, press Send, and let the whole program go out. */
async function send(mode: string) {
  localStorage.setItem("streamingMode", mode);
  function Harness() {
    const [shown, setShown] = useState(true);
    return <MaterialTestDialog open={shown} onClose={() => setShown(false)} />;
  }
  const view = render(<Harness />);
  // No labels, so no font is loaded.
  fireEvent.click(view.getByLabelText("Labels"));
  const button = view.getByRole("button", { name: "Send to Machine" });
  fireEvent.pointerDown(button);
  fireEvent.mouseDown(button);
  fireEvent.click(button, { detail: 1 });
  await pass(100);
  expect(allSent).toBe(true);
}

describe.each(["perLine", "buffered"])("Send, after the last line (%s)", (mode) => {
  it("5 seconds of Run: still running and silent, then finished on Idle", async () => {
    after = () => "Run";
    await send(mode);
    await pass(5900);
    expect(heard).toEqual([]);
    expect(running()).toBe(true);
    expect(texts()).not.toContain("Material test complete");

    after = () => "Idle";
    await pass(1000);
    expect(heard).toEqual(FINISHED);
    expect(running()).toBe(false);
    expect(texts()).toContain("Material test complete");
  });

  it("the cable is pulled: never finished, needs you, and STOP releases it", async () => {
    after = () => {
      throw "disconnected: device gone";
    };
    await send(mode);
    await pass(5900);
    expect(heard).toEqual([]);
    expect(running()).toBe(true);

    await pass(30_000);
    expect(heard).toEqual(NEEDS_YOU);
    expect(texts()).not.toContain("Material test complete");
    expect(texts()).toContain(
      "Material test drain timeout -- controller state unknown. Press STOP to release."
    );
    expect(running()).toBe(true);
    await act(async () => operatorStop());
    expect(running()).toBe(false);
  });
});
