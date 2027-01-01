/**
 * Opening a project replaces the bed size and the origin. The START check reads
 * those same settings, so a bed confirmed before the file was opened must not
 * vouch for the ones the file brought in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../index";
import { DEFAULT_LAYERS } from "../../types";
import type { KerfProject } from "../../types";
import { canStartJob } from "../../../lib/machine/canStartJob";
import { machineConnection, _testResetJogAndBedState } from "../../../lib/machine/connection";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

const MESSAGE =
  "This project was saved for a different bed or origin. " +
  "Check Origin and confirm the bed size in the Machine panel.";

const s = () => useStore.getState();

function file(over: Partial<KerfProject> = {}): KerfProject {
  return {
    version: "0.6.0",
    formatVersion: 4,
    name: "Opened",
    objects: [],
    layers: DEFAULT_LAYERS,
    camera: { x: 0, y: 0, zoom: 1 },
    workspaceWidth: 400,
    workspaceHeight: 415,
    originTop: true,
    ...over,
  };
}

/** What Generate leaves behind: a small cut at positive Y, inside any
 *  bottom-left bed and past home on an origin-top machine. */
function generated() {
  useStore.setState({
    gcodeResult: {
      gcode: "G21",
      moves: [
        { x: 10, y: 20, moveType: "cut", power: 500, speed: 600 },
        { x: 50, y: 80, moveType: "cut", power: 500, speed: 600 },
      ],
      totalDistance: 0,
      cutDistance: 0,
      travelDistance: 0,
      estimatedTimeSecs: 0,
      lineCount: 1,
    },
    gcodeStale: false,
  });
}

const BED_REFUSED = {
  ok: false,
  reason: "Confirm bed size first — Machine panel, Set bed size",
};

/** A full settings read, as the soft-limit buttons and every connect do. */
async function readSettings(...lines: string[]) {
  mockInvoke.mockResolvedValueOnce({ responses: [...lines, "ok"], drained: [] });
  expect(await machineConnection.queryGrblSettings()).toBe(true);
}
const MACHINE_BED = ["$30=1000", "$32=1", "$130=400", "$131=415"];

beforeEach(() => {
  vi.useFakeTimers();
  mockInvoke.mockReset();
  localStorage.clear();
  _testResetJogAndBedState();
  useStore.setState({
    machineConnected: true,
    machineState: "idle",
    jobRunning: false,
    statusStale: false,
    grblLaserMode: true,
    workspaceVerified: true,
    originUnchecked: false,
    // As reported by the machine; START refuses while the work origin is unknown.
    workCoordOffset: { x: 0, y: 0 },
    // Homing read as off: START refuses a machine whose homing is unread.
    homingSetting: "off",
    trustHomed: false,
    workspaceWidth: 400,
    workspaceHeight: 415,
    originTop: true,
    statusMessage: null,
    consoleLines: [],
    showConsole: false,
  });
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  useStore.setState({ machineConnected: false, workspaceVerified: false, gcodeResult: null });
});

describe("opening a project on a machine with a confirmed bed", () => {
  it("START refuses after a file with no origin turns the origin over", () => {
    s().loadProject(file({ originTop: undefined }));
    generated();

    expect(canStartJob(s())).toEqual(BED_REFUSED);
  });

  it.each([
    ["width", { workspaceWidth: 500 }],
    ["height", { workspaceHeight: 300 }],
    ["origin", { originTop: false }],
  ])("a different %s alone clears the confirmation", (_name, over) => {
    s().loadProject(file(over));
    expect(s().workspaceVerified).toBe(false);
  });

  it("the new bed is never in the store while it still counts as confirmed", () => {
    const seen: boolean[] = [];
    const stop = useStore.subscribe((state) => {
      if (state.workspaceWidth === 500) seen.push(state.workspaceVerified);
    });
    s().loadProject(file({ workspaceWidth: 500 }));
    stop();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(true);
  });

  it("says so in the status line, and names both setups in the open console", () => {
    s().loadProject(file({ workspaceWidth: 500, workspaceHeight: 300, originTop: undefined }));

    expect(s().statusMessage).toBe(MESSAGE);
    expect(s().consoleLines).toEqual([
      {
        text:
          `${MESSAGE} This machine was set to 400 x 415, origin top. ` +
          "The project says 500 x 300, origin bottom.",
        type: "warning",
      },
    ]);
    expect(s().showConsole).toBe(true);
  });

  it("still loads the file's own bed and origin", () => {
    s().loadProject(file({ workspaceWidth: 500, workspaceHeight: 300, originTop: undefined }));
    expect(s()).toMatchObject({ workspaceWidth: 500, workspaceHeight: 300, originTop: false });
  });
});

describe("a settings read after the file changed the origin", () => {
  it("takes the machine's bed size but START still refuses, and says why", async () => {
    s().loadProject(file({ workspaceWidth: 500, originTop: undefined }));
    await readSettings(...MACHINE_BED);
    generated();

    expect(s()).toMatchObject({ workspaceWidth: 400, workspaceHeight: 415, originTop: false });
    expect(canStartJob(s())).toEqual(BED_REFUSED);
    expect(s().consoleLines.slice(-1)[0]).toEqual({
      text:
        "The project you opened changed Origin, and the machine's settings don't say which origin is right. " +
        "Check Origin and confirm the bed size in the Machine panel.",
      type: "warning",
    });
  });

  it("still refuses when an earlier file had already cleared the confirmation", async () => {
    s().loadProject(file({ workspaceWidth: 500 }));
    s().loadProject(file({ originTop: false }));
    await readSettings(...MACHINE_BED);
    expect(s().workspaceVerified).toBe(false);
  });

  it("opening the project again does not count as checking", async () => {
    s().loadProject(file({ originTop: false }));
    s().loadProject(file({ originTop: false }));
    await readSettings(...MACHINE_BED);
    expect(s().workspaceVerified).toBe(false);
  });

  it.each([
    ["the machine reports", MACHINE_BED],
    ["Kerf remembers", ["$30=1000", "$32=1", "$100=80", "$101=80"]],
  ])("a new connection does not confirm the bed %s", async (_name, settings) => {
    const key = "port=/dev/ttyUSB0|$3=-|$23=-|$100=80|$101=80|$130=-|$131=-";
    localStorage.setItem("kerf-bed-confirmations", JSON.stringify([{ key, w: 400, h: 415 }]));
    s().loadProject(file({ workspaceWidth: 500, originTop: false }));
    mockInvoke.mockImplementation(async (cmd: string, args?: { command?: string }) => {
      if (cmd === "serial_connect") return { banner: "Grbl 1.1h ['$' for help]", connId: 7 };
      if (cmd === "serial_send" && args?.command === "$$")
        return { responses: [...settings, "ok"], drained: [] };
      if (cmd === "serial_get_status")
        return { status: "", events: [], kind: "noResponse", snapshot: null };
      return { responses: ["ok"], drained: [] };
    });
    await machineConnection.disconnect();
    const connecting = machineConnection.connect("/dev/ttyUSB0");
    await vi.advanceTimersByTimeAsync(0);
    await connecting;
    const { machineConnected, workspaceWidth, workspaceVerified } = s();
    await machineConnection.disconnect();

    expect({ machineConnected, workspaceWidth, workspaceVerified }).toEqual({
      machineConnected: true,
      workspaceWidth: 400,
      workspaceVerified: false,
    });
  });

  it("the operator's confirmation settles it, and later reads trust the machine again", async () => {
    s().loadProject(file({ originTop: false }));
    await readSettings(...MACHINE_BED);
    expect(machineConnection.confirmBedSize(400, 415)).toBe(true);
    generated();
    expect(canStartJob(s())).toEqual({ ok: true });

    // As after a reconnect: the settings alone vouch for the bed again, and nothing nags.
    useStore.setState({ workspaceVerified: false, consoleLines: [] });
    await readSettings(...MACHINE_BED);
    expect(s().workspaceVerified).toBe(true);
    expect(s().consoleLines.filter((l) => l.type === "warning")).toEqual([]);
  });

  it("a file that changed only the size is settled by the machine's own size", async () => {
    s().loadProject(file({ workspaceWidth: 500 }));
    expect(s().workspaceVerified).toBe(false);
    await readSettings(...MACHINE_BED);
    expect(s()).toMatchObject({ workspaceWidth: 400, workspaceVerified: true });
  });
});

describe("opening a project that changes nothing about the machine", () => {
  it("the same bed and origin stay confirmed, and nothing is said", () => {
    s().loadProject(file());
    expect(s().workspaceVerified).toBe(true);
    expect(s().statusMessage).toBeNull();
    expect(s().consoleLines).toEqual([]);
    expect(s().showConsole).toBe(false);
  });

  it("an unconfirmed bed stays unconfirmed when the file matches it", () => {
    useStore.setState({ workspaceVerified: false });
    s().loadProject(file());
    expect(s().workspaceVerified).toBe(false);
  });

  it("with no machine connected, another bed loads without a word", () => {
    // Confirmed on purpose: only the connected check may keep this quiet.
    useStore.setState({ machineConnected: false, workspaceVerified: true });
    s().loadProject(file({ workspaceWidth: 500, originTop: false }));
    expect(s().originUnchecked).toBe(false);
    expect(s().statusMessage).toBeNull();
    expect(s().consoleLines).toEqual([]);
  });
});
