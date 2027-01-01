/**
 * UI polish A8: the status bar tint (ruling D4), the "Job running" reading
 * (s07-1a) and the transient message with its live region.
 *
 * The render tests live in this .ts file and use createElement.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { render, fireEvent, cleanup, act } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { streamJob } from "../../../lib/machine/jobStream";
import { JobSession, beginJobSession, _testResetJobSession } from "../../../lib/machine/jobSession";
import { consumeStatusOutcome, resetStatusConsumer } from "../../../lib/machine/machineStatus";
import type { MachineState } from "../../../lib/machine/machineStatus";
import { endJobEvidence } from "../../../lib/machine/lastSentLine";
import { StatusBar } from "../StatusBar";
import { statusBarTone } from "../statusBarTone";

const RUN = "var(--statusbar-tint-run)";
const WARNING = "var(--statusbar-tint-warning)";
const DANGER = "var(--statusbar-tint-danger)";

describe("statusBarTone (ruling D4)", () => {
  // Every state the display function can return, against both link states.
  const TABLE: [string, string | null][] = [
    ["idle", null],
    ["stale", null],
    ["disconnected", null],
    ["awaited", null],
    ["job", RUN],
    ["frame", RUN],
    ["materialTest", RUN],
    ["homingFirst", RUN],
    ["run", RUN],
    ["hold", WARNING],
    ["door", WARNING],
    ["alarm", DANGER],
  ];

  for (const [state, tone] of TABLE) {
    it(`${state}: ${tone ?? "no tint"} while connected, none while not`, () => {
      expect(statusBarTone(state, true)).toBe(tone);
      expect(statusBarTone(state, false)).toBeNull();
    });
  }

  it("the three tokens exist with the D4 colours", () => {
    const css = readFileSync(path.resolve(__dirname, "../../../index.css"), "utf8");
    expect(css).toContain("--statusbar-tint-run: #2b3a4c;");
    expect(css).toContain("--statusbar-tint-warning: #4c3f2b;");
    expect(css).toContain("--statusbar-tint-danger: #6c2a2a;");
  });
});

describe("StatusBar", () => {
  beforeEach(() => {
    _testResetJobSession();
    useStore.setState({
      machineConnected: true,
      machineState: "idle",
      statusStale: false,
      jobRunning: false,
      statusAwaited: false,
      statusMessage: null,
      showConsole: false,
      gridVisible: true,
      snapToGrid: false,
      objects: [],
      selectedIds: [],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const bar = (container: HTMLElement) => container.firstElementChild as HTMLElement;
  const button = (container: HTMLElement, text: string) => {
    const found = [...container.querySelectorAll("button")].find((b) => b.textContent === text);
    if (!found) throw new Error(`no button reading ${text}`);
    return found;
  };

  it("idle and connected reads Ready on an untinted bar", () => {
    const { container, getByText } = render(createElement(StatusBar));
    expect(getByText("Ready")).toBeTruthy();
    expect(bar(container).style.backgroundColor).toBe("var(--bg-panel)");
  });

  /** An accepted status report, through the real consumer. */
  const report = (seq: number, state: MachineState) =>
    act(() => {
      consumeStatusOutcome({
        status: "<report>",
        events: [],
        kind: "report",
        snapshot: {
          epoch: 1,
          seq,
          state,
          positionKind: "MPos",
          position: [0, 0, 0],
          wco: null,
          feed: 0,
          spindle: 0,
          accessory: "Unknown",
          units: "Unknown",
          raw: "<report>",
          unknownFields: [],
        },
      });
    });

  it("reads Job running with the run tint for the length of a job, then waits for a report", () => {
    resetStatusConsumer();
    useStore.getState().setJobRunning(true);
    const { container, getByText, queryByText } = render(createElement(StatusBar));
    expect(getByText("Job running")).toBeTruthy();
    expect(queryByText("Ready")).toBeNull();
    // Kerf's record, not the controller's word.
    expect(queryByText("Running")).toBeNull();
    expect(bar(container).style.backgroundColor).toBe(RUN);

    // The stored idle is from before the job: nothing has reported it since.
    act(() => useStore.getState().setJobRunning(false));
    expect(getByText("Checking status")).toBeTruthy();
    expect(queryByText("Ready")).toBeNull();
    expect(queryByText("Job running")).toBeNull();
    expect(bar(container).style.backgroundColor).toBe("var(--bg-panel)");

    // A provisional invalidation is not a report.
    act(() => useStore.getState().setTrust({ motionPending: true, trustObserved: false }));
    expect(getByText("Checking status")).toBeTruthy();

    report(1, "idle");
    expect(getByText("Ready")).toBeTruthy();
  });

  const SESSIONS = [
    ["Frame", "Framing"],
    ["Material test", "Material test running"],
  ];
  for (const [label, word] of SESSIONS) {
    it(`a ${label} session reads ${word}, on the run tint`, async () => {
      (invoke as ReturnType<typeof vi.fn>).mockImplementation(async () => 1);
      await beginJobSession(label);
      useStore.getState().setJobRunning(true);
      const { container, getByText, queryByText } = render(createElement(StatusBar));
      expect(getByText(word)).toBeTruthy();
      expect(queryByText("Job running")).toBeNull();
      expect(bar(container).style.backgroundColor).toBe(RUN);
    });
  }

  it("a connection that stays quiet after a job reads Stale", () => {
    useStore.getState().setJobRunning(true);
    useStore.getState().setJobRunning(false);
    const { getByText, queryByText } = render(createElement(StatusBar));
    act(() => useStore.setState({ statusStale: true }));
    expect(getByText("Stale")).toBeTruthy();
    expect(queryByText("Checking status")).toBeNull();
  });

  it("short of room, the readouts give way before the message", () => {
    const { container } = render(createElement(StatusBar));
    const readouts = bar(container).lastElementChild as HTMLElement;
    expect(readouts.style.flexShrink).toBe("100000");
    expect(readouts.style.minWidth).toBe("78px");
    expect(readouts.style.overflow).toBe("hidden");
    // The two buttons are what the minimum keeps.
    expect(readouts.firstElementChild!.textContent).toBe("Fit");
    expect(readouts.children[1].textContent).toBe("1:1");
  });

  it("Fit and 1:1 have names that say what they do", () => {
    const { container } = render(createElement(StatusBar));
    for (const [text, name] of [
      ["Fit", "Fit drawing to window"],
      ["1:1", "1:1 zoom"],
    ]) {
      expect(button(container, text).getAttribute("aria-label")).toBe(name);
      expect(button(container, text).title).toBe(name);
    }
  });

  it("a job flag cleared when no job was running changes nothing", () => {
    const { getByText } = render(createElement(StatusBar));
    act(() => useStore.getState().setJobRunning(false));
    expect(getByText("Ready")).toBeTruthy();
  });

  it("a new job started before any report reads Job running", () => {
    useStore.getState().setJobRunning(true);
    useStore.getState().setJobRunning(false);
    useStore.getState().setJobRunning(true);
    const { getByText } = render(createElement(StatusBar));
    expect(getByText("Job running")).toBeTruthy();
  });

  it("a real job that ends in an alarm never passes through Ready", async () => {
    resetStatusConsumer();
    _testResetJobSession();
    (invoke as ReturnType<typeof vi.fn>).mockImplementation(async (cmd: string) =>
      cmd === "serial_send" ? { responses: ["ALARM:1"], drained: [] } : undefined
    );
    useStore.getState().setJobRunning(true);
    const { getByText, queryByText } = render(createElement(StatusBar));

    await act(async () => {
      await streamJob("G1 X1", { label: "Job", session: new JobSession(1, "Job") });
    });
    expect(useStore.getState().jobRunning).toBe(false);
    expect(getByText("Checking status")).toBeTruthy();
    expect(queryByText("Ready")).toBeNull();

    report(1, "alarm");
    expect(getByText("Alarm")).toBeTruthy();
  });

  it("a real job given up as unknown reads Stale, not Job running", async () => {
    vi.useFakeTimers();
    try {
      resetStatusConsumer();
      _testResetJobSession();
      (invoke as ReturnType<typeof vi.fn>).mockImplementation(async (cmd: string) => {
        if (cmd === "serial_send") return { responses: ["ok"], drained: [] };
        // Never Idle, so the drain times out.
        if (cmd === "serial_get_status") return { status: "<Run|FS:100,0>", events: [] };
        return undefined;
      });
      useStore.getState().setJobRunning(true);
      const { container, getByText, queryByText } = render(createElement(StatusBar));

      await act(async () => {
        const done = streamJob("G1 X1", {
          label: "Job",
          waitForIdle: true,
          session: new JobSession(1, "Job"),
        });
        await vi.advanceTimersByTimeAsync(31_000);
        expect((await done).endState).toBe("unknown");
      });
      // The flag stays up so STOP stays live; the display does not follow it.
      expect(useStore.getState().jobRunning).toBe(true);
      expect(getByText("Stale")).toBeTruthy();
      expect(queryByText("Job running")).toBeNull();
      expect(bar(container).style.backgroundColor).toBe("var(--bg-panel)");

      // STOP releases the flag, and polling resumes.
      act(() => useStore.getState().setJobRunning(false));
      expect(getByText("Checking status")).toBeTruthy();
      report(1, "idle");
      expect(getByText("Ready")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the end of a job STOP already dropped does not undo a report since", () => {
    resetStatusConsumer();
    useStore.getState().setJobRunning(true);
    useStore.getState().setJobRunning(false);
    const { getByText } = render(createElement(StatusBar));
    report(1, "idle");
    act(() => endJobEvidence("Job"));
    expect(getByText("Ready")).toBeTruthy();
  });

  const OVER_A_JOB = [
    { seed: { machineState: "alarm" as const }, word: "Alarm", tint: DANGER },
    { seed: { machineState: "hold" as const }, word: "Paused", tint: WARNING },
    { seed: { machineState: "door" as const }, word: "Door Open", tint: WARNING },
    {
      seed: { machineState: "disconnected" as const, machineConnected: false },
      word: "Disconnected",
      tint: "var(--bg-panel)",
    },
    { seed: { statusStale: true }, word: "Stale", tint: "var(--bg-panel)" },
  ];

  for (const { seed, word, tint } of OVER_A_JOB) {
    it(`${word} wins over Job running`, () => {
      useStore.setState({ jobRunning: true, ...seed });
      const { container, getByText, queryByText } = render(createElement(StatusBar));
      expect(getByText(word)).toBeTruthy();
      expect(queryByText("Job running")).toBeNull();
      expect(bar(container).style.backgroundColor).toBe(tint);
    });
  }

  it("the state word is 12px, semibold and primary text, not the state colour", () => {
    useStore.setState({ machineState: "alarm" });
    const { getByText } = render(createElement(StatusBar));
    const word = getByText("Alarm");
    expect(word.style.fontSize).toBe("var(--text-sm)");
    expect(word.style.fontWeight).toBe("600");
    expect(word.style.color).toBe("var(--text-primary)");
  });

  it("the live region is there before the message, and the same node receives it", () => {
    const { getByRole } = render(createElement(StatusBar));
    const region = getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");

    const message = "There is no G-code to preview yet. Generate it when the job has finished.";
    act(() => useStore.setState({ statusMessage: message }));
    expect(getByRole("status")).toBe(region);
    expect(region.textContent).toBe(message);
  });

  it("the message has no width cap, ellipses only when squeezed and keeps its full text", () => {
    const message = "There is no G-code to preview yet. Generate it when the job has finished.";
    useStore.setState({ statusMessage: message });
    const { getByRole, getByText } = render(createElement(StatusBar));
    const text = getByText(message);
    expect(text.title).toBe(message);
    expect(text.style.maxWidth).toBe("");
    expect(text.style.overflow).toBe("hidden");
    expect(text.style.textOverflow).toBe("ellipsis");
    expect(text.style.whiteSpace).toBe("nowrap");
    expect(text.style.color).toBe("var(--text-primary)");
    // The region takes whatever the controls leave, and can shrink to nothing.
    const region = getByRole("status");
    expect(region.style.flexGrow).toBe("1");
    expect(region.style.flexBasis).toBe("auto");
    expect(region.style.minWidth).toBe("0px");
    expect(region.style.maxWidth).toBe("");
  });

  it("Console still toggles the console and says whether it is open", () => {
    const { container } = render(createElement(StatusBar));
    const toggle = button(container, "Console");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(useStore.getState().showConsole).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(useStore.getState().showConsole).toBe(false);
  });

  it("Grid and Snap are toggles: each flips its own setting and says which way it is", () => {
    const { container } = render(createElement(StatusBar));
    const grid = button(container, "Grid");
    const snap = button(container, "Snap");
    expect(grid.getAttribute("aria-pressed")).toBe("true");
    expect(snap.getAttribute("aria-pressed")).toBe("false");
    // On is a filled dot, off is a ring: a difference of shape, not hue.
    const dot = (b: HTMLElement) => b.firstElementChild as HTMLElement;
    expect(dot(grid).style.background).toBe("var(--text-secondary)");
    expect(dot(snap).style.background).toBe("transparent");
    expect(dot(snap).style.border).toBe("1px solid var(--text-secondary)");

    fireEvent.click(grid);
    expect(useStore.getState().gridVisible).toBe(false);
    expect(useStore.getState().snapToGrid).toBe(false);
    expect(grid.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(snap);
    expect(useStore.getState().snapToGrid).toBe(true);
    expect(useStore.getState().gridVisible).toBe(false);
    expect(snap.getAttribute("aria-pressed")).toBe("true");
  });

  it("Fit fits, and 1:1 sets the zoom to 1", () => {
    const fit = vi.fn();
    const original = useStore.getState().zoomToFitAll;
    useStore.setState({ zoomToFitAll: fit, camera: { ...useStore.getState().camera, zoom: 3 } });
    const { container } = render(createElement(StatusBar));
    fireEvent.click(button(container, "Fit"));
    expect(fit).toHaveBeenCalledTimes(1);
    fireEvent.click(button(container, "1:1"));
    expect(useStore.getState().camera.zoom).toBe(1);
    useStore.setState({ zoomToFitAll: original });
  });

  it("every status-bar button is at least 24 by 24", () => {
    const { container } = render(createElement(StatusBar));
    const buttons = [...container.querySelectorAll("button")];
    // Grid, Snap, Console, Fit, 1:1.
    expect(buttons).toHaveLength(5);
    for (const b of buttons) {
      expect(b.style.minHeight, b.textContent ?? "").toBe("24px");
      expect(b.style.minWidth, b.textContent ?? "").toBe("24px");
    }
  });
});
