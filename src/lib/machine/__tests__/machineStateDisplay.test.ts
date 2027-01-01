/**
 * s07-1a: what the status bar and the Machine header show while a job runs.
 *
 * The table below is the whole product of stored state, link, staleness and
 * job, written out row by row so it does not restate the function's logic.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === "list_serial_ports" ? [] : undefined)),
}));

import { createElement } from "react";
import { render, cleanup, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { MachinePanel } from "../../../components/panels/MachinePanel";
import {
  MACHINE_STATE_COLORS,
  MACHINE_STATE_LABELS,
  displayMachineState,
} from "../machineStateDisplay";
import { beginJobSession, _testResetJobSession } from "../jobSession";

const STORED = ["idle", "run", "hold", "alarm", "door", "disconnected"] as const;
type Row = [string, string, string, string, string, string];

/** Connected rows: [statusStale, jobRunning, statusAwaited, shown per STORED entry] */
const CONNECTED: [boolean, boolean, boolean, Row][] = [
  [false, false, false, ["idle", "run", "hold", "alarm", "door", "disconnected"]],
  [false, false, true, ["awaited", "awaited", "hold", "alarm", "door", "disconnected"]],
  [false, true, false, ["job", "job", "hold", "alarm", "door", "disconnected"]],
  [false, true, true, ["stale", "stale", "hold", "alarm", "door", "disconnected"]],
  [true, false, false, ["stale", "stale", "stale", "stale", "stale", "stale"]],
  [true, false, true, ["stale", "stale", "stale", "stale", "stale", "stale"]],
  [true, true, false, ["stale", "stale", "stale", "stale", "stale", "stale"]],
  [true, true, true, ["stale", "stale", "stale", "stale", "stale", "stale"]],
];

describe("displayMachineState over every combination", () => {
  for (const [stale, job, awaited, expected] of CONNECTED) {
    it(`connected, stale=${stale} job=${job} awaited=${awaited}`, () => {
      const shown = STORED.map((s) => displayMachineState(s, true, stale, job, awaited));
      expect(shown).toEqual(expected);
    });
  }

  it("not connected always reads disconnected", () => {
    for (const [stale, job, awaited] of CONNECTED) {
      for (const s of STORED) {
        expect(displayMachineState(s, false, stale, job, awaited)).toBe("disconnected");
      }
    }
  });

  it("a state it has never heard of shows itself, not Job running", () => {
    expect(displayMachineState("something-new", true, false, true, true)).toBe("something-new");
  });

  it("a frame and a material test are named by their session label", () => {
    const during = (label: string, state = "idle", stale = false) =>
      displayMachineState(state, true, stale, true, false, label);
    expect(during("Frame")).toBe("frame");
    expect(during("Material test")).toBe("materialTest");
    expect(during("Job")).toBe("job");
    expect(during("Frame", "alarm")).toBe("alarm");
    expect(during("Material test", "idle", true)).toBe("stale");
    expect(displayMachineState("idle", true, false, false, false, "Frame")).toBe("idle");
    expect(MACHINE_STATE_LABELS.frame).toBe("Framing");
    expect(MACHINE_STATE_LABELS.materialTest).toBe("Material test running");
    expect(MACHINE_STATE_LABELS.awaited).toBe("Checking status");
  });

  it("a job that homes first says so, whatever its label, and only while it runs", () => {
    const homing = (state: string, job = true, stale = false, label = "Job") =>
      displayMachineState(state, true, stale, job, false, label, true);
    for (const label of ["Job", "Frame", "Material test"]) {
      expect(homing("idle", true, false, label)).toBe("homingFirst");
    }
    // STOP drops the job flag before `$H` is answered.
    expect(homing("idle", false)).toBe("idle");
    expect(homing("idle", true, true)).toBe("stale");
    expect(homing("alarm")).toBe("alarm");
    expect(homing("hold")).toBe("hold");
    expect(homing("door")).toBe("door");
    expect(MACHINE_STATE_LABELS.homingFirst).toBe("Homing first");
    expect(MACHINE_STATE_COLORS.homingFirst).toBe("var(--accent-text)");
  });

  it("paused and door dots are amber, and the alarm dot reads on its dark red", () => {
    expect(MACHINE_STATE_COLORS.hold).toBe("var(--warning)");
    expect(MACHINE_STATE_COLORS.door).toBe("var(--warning)");
    expect(MACHINE_STATE_COLORS.alarm).toBe("var(--danger-text)");
  });

  it("Job running has its own words and the blue text token", () => {
    expect(MACHINE_STATE_LABELS.job).toBe("Job running");
    expect(MACHINE_STATE_COLORS.job).toBe("var(--accent-text)");
    // The controller's own Run keeps its own word.
    expect(MACHINE_STATE_LABELS.run).toBe("Running");
  });
});

describe("Machine panel header during a job", () => {
  afterEach(cleanup);

  it("reads Job running as written, and a stored alarm or stale still wins", () => {
    useStore.setState({
      machineConnected: true,
      machineState: "idle",
      statusStale: false,
      jobRunning: true,
      statusAwaited: false,
      consoleLines: [],
    });
    const { getByText, queryByText } = render(createElement(MachinePanel));
    // The header capitalises its raw state words; this one must not become
    // "Job Running".
    expect(getByText("Job running").style.textTransform).toBe("none");
    expect(queryByText("idle")).toBeNull();

    act(() => useStore.setState({ machineState: "alarm" }));
    expect(getByText("alarm")).toBeTruthy();
    expect(queryByText("Job running")).toBeNull();

    act(() => useStore.setState({ machineState: "idle", statusStale: true }));
    expect(getByText("stale")).toBeTruthy();
    expect(queryByText("Job running")).toBeNull();

    // The job ends: the stored idle is from before it, so no report, no "idle".
    act(() => {
      useStore.setState({ statusStale: false });
      useStore.getState().setJobRunning(false);
    });
    expect(getByText("Checking status").style.textTransform).toBe("none");
    expect(queryByText("idle")).toBeNull();

    act(() => useStore.getState().setTrust({ basisSeq: null }));
    expect(getByText("idle")).toBeTruthy();
    expect(queryByText("Job running")).toBeNull();
  });

  it("reads Framing during a frame", async () => {
    _testResetJobSession();
    useStore.setState({
      machineConnected: true,
      machineState: "idle",
      statusStale: false,
      jobRunning: false,
      statusAwaited: false,
      consoleLines: [],
    });
    await beginJobSession("Frame");
    useStore.getState().setJobRunning(true);
    const { getByText } = render(createElement(MachinePanel));
    expect(getByText("Framing")).toBeTruthy();
    _testResetJobSession();
  });
});
