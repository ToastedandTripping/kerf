/**
 * The machine settings window: Kerf believes what the machine reads back, a
 * typed value is never dropped or sent without Enter, and the keyboard works.
 * The real connection code runs; only the native call is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { render, cleanup, fireEvent, act, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { _testResetLedger } from "../../../lib/machine/activityLedger";
import { machineConnection } from "../../../lib/machine/connection";
import { resetStatusConsumer } from "../../../lib/machine/machineStatus";
import { operatorStop } from "../../../lib/machine/operatorStop";
import { _testResetStopOutcome } from "../../../lib/machine/stopOutcome";
import { GrblSettingsDialog } from "../GrblSettingsDialog";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

/** What the fake machine holds. */
let held: Record<string, string>;
/** The reply to a write. The default takes the value and says ok. */
let onWrite: (key: string, value: string) => string[];
/** Whether the machine answers `$$` with its settings. */
let answersSettings: boolean;

function writes(): string[] {
  return mockInvoke.mock.calls
    .filter((c) => c[0] === "serial_send")
    .map((c) => (c[1] as { command: string }).command)
    .filter((c) => /^\$\d+=/.test(c));
}

beforeEach(() => {
  held = {
    "30": "1000",
    "32": "1",
    "110": "8000.000",
    "111": "7000.000",
    "120": "500.000",
    "121": "400.000",
    "130": "205.000",
  };
  answersSettings = true;
  onWrite = (key, value) => {
    held[key] = value;
    return ["ok"];
  };
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args?: { command?: string }) => {
    if (cmd !== "serial_send") return undefined;
    const command = args?.command ?? "";
    const write = command.match(/^\$(\d+)=(.*)$/);
    if (write) return { responses: onWrite(write[1], write[2]), drained: [] };
    if (command === "$$") {
      const lines = Object.entries(held).map(([k, v]) => `$${k}=${v}`);
      return { responses: answersSettings ? [...lines, "ok"] : ["error:8"], drained: [] };
    }
    return { responses: ["[VER:1.1h.20190830:]", "ok"], drained: [] };
  });
  localStorage.clear();
  useStore.setState({
    machineConnected: true,
    machineState: "idle",
    grblLaserMode: false,
    grblSValueMax: 1000,
    grblAccelX: 500,
    grblAccelY: 400,
    grblMaxFeedRateX: 8000,
    grblMaxFeedRateY: 7000,
    consoleLines: [],
  });
});

afterEach(cleanup);

async function openWindow() {
  const onClose = vi.fn();
  render(<GrblSettingsDialog open onClose={onClose} />);
  await waitFor(() => expect(screen.queryByText("Loading settings...")).toBeNull());
  return { onClose };
}

/** Open the box of the row that shows `value`, and type into it. */
async function type(value: string, typed: string): Promise<HTMLInputElement> {
  fireEvent.click(screen.getByText(value));
  const box = (await screen.findByDisplayValue(value)) as HTMLInputElement;
  fireEvent.change(box, { target: { value: typed } });
  return box;
}

async function pressEnter(box: HTMLElement) {
  await act(async () => {
    fireEvent.keyDown(box, { key: "Enter" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(screen.queryByText("Loading settings...")).toBeNull());
}

const unsent = "Not sent. Press Enter to send $130 = 400.";

describe("a setting the machine refused", () => {
  it("a refused $30 leaves the power scale at what the machine holds", async () => {
    onWrite = () => ["error:8"];
    await openWindow();
    await pressEnter(await type("1000", "500"));
    expect(writes()).toEqual(["$30=500"]);
    expect(useStore.getState().grblSValueMax).toBe(1000);
  });

  it("a $30 that got no answer leaves the power scale at what the machine holds", async () => {
    onWrite = () => {
      throw new Error("no response");
    };
    await openWindow();
    await pressEnter(await type("1000", "500"));
    expect(useStore.getState().grblSValueMax).toBe(1000);
  });

  it("a $30 whose read-back never came is not believed either", async () => {
    onWrite = () => {
      answersSettings = false;
      return ["ok"];
    };
    await openWindow();
    await pressEnter(await type("1000", "500"));
    expect(useStore.getState().grblSValueMax).toBe(1000);
    expect(useStore.getState().grblLaserMode).toBe(false);
  });

  it("control: an accepted $30 becomes the power scale", async () => {
    await openWindow();
    await pressEnter(await type("1000", "500"));
    expect(useStore.getState().grblSValueMax).toBe(500);
    expect(screen.queryByDisplayValue("500")).toBeNull();
    expect(screen.getByText("500")).toBeTruthy();
  });

  it.each([
    ["$110", "8000.000", "9000"],
    ["$111", "7000.000", "9000"],
    ["$120", "500.000", "900"],
    ["$121", "400.000", "900"],
  ])("a refused %s leaves Kerf's speed and acceleration alone", async (_key, value, typed) => {
    onWrite = () => ["error:8"];
    await openWindow();
    await pressEnter(await type(value, typed));
    const s = useStore.getState();
    expect([s.grblMaxFeedRateX, s.grblMaxFeedRateY, s.grblAccelX, s.grblAccelY]).toEqual([
      8000, 7000, 500, 400,
    ]);
  });

  it("control: an accepted $121 is stored, and X keeps its own", async () => {
    await openWindow();
    await pressEnter(await type("400.000", "900"));
    expect(useStore.getState().grblAccelY).toBe(900);
    expect(useStore.getState().grblAccelX).toBe(500);
  });

  it("the refusal is said beside the box, with the typed value still in it", async () => {
    onWrite = () => ["error:8"];
    await openWindow();
    await pressEnter(await type("205.000", "400"));
    expect(screen.getByDisplayValue("400")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "Not saved. The machine refused it (error:8)."
    );
  });

  it("an ok for a value the machine did not keep is not shown as saved", async () => {
    onWrite = () => ["ok"];
    await openWindow();
    await pressEnter(await type("205.000", "400"));
    expect(screen.getByRole("alert").textContent).toBe(
      "Not saved as typed. The machine holds 205.000."
    );
  });

  it("the refusal is still said when the settings do not come back", async () => {
    onWrite = () => {
      answersSettings = false;
      return ["error:8"];
    };
    await openWindow();
    await pressEnter(await type("205.000", "400"));
    expect(screen.getByRole("alert").textContent).toBe(
      "$130 = 400: Not saved. The machine refused it (error:8)."
    );
  });
});

describe("a typed value", () => {
  it("stays when the box loses focus, says it was not sent, and sends nothing", async () => {
    await openWindow();
    const box = await type("205.000", "400");
    fireEvent.blur(box);
    expect(screen.getByDisplayValue("400")).toBeTruthy();
    expect(screen.getByText(unsent)).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it("stays when another row is opened", async () => {
    await openWindow();
    fireEvent.blur(await type("205.000", "400"));
    await type("1000", "900");
    expect(screen.getByDisplayValue("400")).toBeTruthy();
    expect(screen.getByDisplayValue("900")).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it("control: a box left unchanged closes without a word", async () => {
    await openWindow();
    fireEvent.click(screen.getByText("205.000"));
    fireEvent.blur(await screen.findByDisplayValue("205.000"));
    expect(screen.queryByDisplayValue("205.000")).toBeNull();
    expect(screen.queryByText(/Not sent/)).toBeNull();
  });
});

describe("no settings came", () => {
  it("connected: says the machine did not send them", async () => {
    answersSettings = false;
    await openWindow();
    expect(
      screen.getByText("The machine didn't send its settings. Try Refresh when it is idle.")
    ).toBeTruthy();
    expect(screen.queryByText(/Is the machine connected/)).toBeNull();
  });

  it("control: not connected still asks about the connection", async () => {
    answersSettings = false;
    useStore.setState({ machineConnected: false });
    await openWindow();
    expect(screen.getByText("No settings received. Is the machine connected?")).toBeTruthy();
  });
});

describe("keyboard", () => {
  it("Escape closes the window", async () => {
    const { onClose } = await openWindow();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape in a box ends the edit only, and focus goes back to the value", async () => {
    const { onClose } = await openWindow();
    const box = await type("205.000", "400");
    box.focus();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue("400")).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("205.000"));
    expect(writes()).toEqual([]);
  });

  it("a value is a button, and the Enter that opens it sends nothing while held", async () => {
    await openWindow();
    const value = screen.getByText("205.000");
    expect(value.tagName).toBe("BUTTON");
    fireEvent.click(value); // what Enter on a focused button does
    const box = await screen.findByDisplayValue("205.000");
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(box, { key: "Enter", repeat: true });
    await act(async () => {});
    expect(writes()).toEqual([]);
  });
});

describe("quiet during a job", () => {
  const DURING = "Settings can't be read or changed while a job runs.";
  const STOPPING = "Settings can't be read or changed until the machine has stopped.";
  const ASK = "Press Refresh to read the settings.";
  const LAST = "Last read values. Press Refresh to read them again.";
  const SILENT =
    "The machine hasn't reported Ready. If that doesn't change, disconnect and connect again.";
  const CONFIRMED = { outcome: "confirmed", messages: [], epochBefore: 1, epochAfter: 2 };
  const UNCONFIRMED = { outcome: "submittedUnconfirmed", messages: [], epoch: 1 };

  /** What a status query is answered with; null is busy, which carries no report. */
  let machineSays: "idle" | "run" | "alarm" | null;
  let epoch: number;
  let seq = 0;
  /** STOPs not answered yet, oldest first. */
  let stops: ((answer: unknown) => void)[];
  let stopsAnswered: boolean;
  /** One line whose reply is held back. */
  let hold: { command: string; until: Promise<void> } | null;
  let callsBefore: number;

  const posted = () =>
    mockInvoke.mock.calls
      .slice(callsBefore)
      .filter(([cmd]) => cmd === "serial_send")
      .map(([, args]) => (args as { command: string }).command);
  const reads = () => posted().filter((line) => line === "$$").length;
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  const setJob = (jobRunning: boolean) => act(() => useStore.setState({ jobRunning }));
  const refresh = () => screen.getByText("Refresh") as HTMLButtonElement;
  const value = (shown: string) => screen.getByText(shown) as HTMLButtonElement;
  const says = () => screen.getByRole("status").textContent;

  /** Kerf sent nothing by itself, Refresh is live again and asked for, and it reads once. */
  async function onlyRefreshReads(asked = ASK) {
    expect(posted()).toEqual([]);
    expect(says()).toBe(asked);
    expect(refresh().disabled).toBe(false);
    fireEvent.click(refresh());
    await settle();
    expect(reads()).toBe(1);
    expect(screen.queryByRole("status")).toBeNull();
  }

  /** The status poll asks once, and the machine answers `state`. */
  async function reports(state: "idle" | "run" | "alarm") {
    machineSays = state;
    await act(async () => void (await machineConnection.pollStatus()));
    await settle();
  }

  /** The operator's STOP, up to its dispatch. Its answer is held. */
  async function pressStop() {
    act(() => void operatorStop());
    await settle();
  }

  async function answerStop(answer: unknown) {
    stops.shift()!(answer);
    await settle();
  }

  function holdReply(command: string): () => void {
    let release!: () => void;
    hold = { command, until: new Promise((resolve) => (release = resolve)) };
    return release;
  }

  beforeEach(async () => {
    machineSays = "idle";
    epoch = 1;
    stops = [];
    stopsAnswered = false;
    hold = null;
    const base = mockInvoke.getMockImplementation() as (c: string, a?: unknown) => Promise<unknown>;
    mockInvoke.mockImplementation(async (cmd: string, args?: { command?: string }) => {
      if (cmd === "serial_connect") return { banner: "Grbl 1.1h ['$' for help]", connId: 3 };
      if (cmd === "serial_stop") {
        return stopsAnswered ? CONFIRMED : new Promise((resolve) => stops.push(resolve));
      }
      if (cmd === "serial_get_status") {
        if (machineSays === null) return { status: "", events: [], kind: "busy", snapshot: null };
        const snapshot = {
          epoch,
          seq: ++seq,
          state: machineSays,
          positionKind: "MPos",
          position: [0, 0, 0],
          wco: null,
          feed: 0,
          spindle: 0,
          accessory: "Unknown",
          units: "Unknown",
          raw: "",
          unknownFields: [],
        };
        return { status: "<report>", events: [], kind: "report", snapshot };
      }
      if (hold !== null && args?.command === hold.command) await hold.until;
      return base(cmd, args);
    });
    _testResetLedger();
    _testResetStopOutcome();
    useStore.setState({ jobRunning: false });
    await machineConnection.connect("/dev/ttyTEST", 115200);
    machineSays = null;
    callsBefore = mockInvoke.mock.calls.length;
  });

  afterEach(async () => {
    vi.useRealTimers();
    cleanup();
    stopsAnswered = true;
    for (const answer of stops) answer(CONFIRMED);
    useStore.setState({ jobRunning: false, machineState: "idle" });
    await machineConnection.disconnect();
    _testResetStopOutcome();
    _testResetLedger();
    resetStatusConsumer();
  });

  it("S1: opened during a job it sends nothing, and after it only Refresh reads", async () => {
    setJob(true);
    await openWindow();
    await settle();
    expect(posted()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe(DURING);
    expect(refresh().disabled).toBe(true);
    expect(screen.queryByText(/didn't send its settings/)).toBeNull();

    setJob(false);
    await settle();
    expect(posted()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe(STOPPING);
    expect(refresh().disabled).toBe(true);
    await reports("run");
    expect(posted()).toEqual([]);
    expect(refresh().disabled).toBe(true);

    await reports("idle");
    expect(screen.queryByText(/didn't send its settings/)).toBeNull();
    await onlyRefreshReads();
    expect(screen.getByText("205.000")).toBeTruthy();
    await reports("idle");
    expect(reads()).toBe(1);
  });

  it.each([
    ["a job", "idle"],
    ["a job", "alarm"],
    ["no job", "idle"],
    ["no job", "alarm"],
  ] as const)("S1: STOP with %s, then %s: the outcome stays until Refresh", async (job, state) => {
    await openWindow();
    callsBefore = mockInvoke.mock.calls.length;
    if (job === "a job") setJob(true);
    await pressStop();
    expect(useStore.getState().jobRunning).toBe(false);
    expect(useStore.getState().stopOutcome?.phase).toBe("pending");
    await reports("idle"); // a report, but the stop is not answered
    expect(posted()).toEqual([]);
    expect(refresh().disabled).toBe(true);

    machineSays = null;
    await answerStop(CONFIRMED);
    expect(useStore.getState().stopOutcome?.phase).toBe("confirmed");
    expect(says()).toBe(STOPPING + LAST);
    expect(refresh().disabled).toBe(true);

    epoch = 2;
    await reports(state);
    await reports(state);
    expect(useStore.getState().stopOutcome?.phase).toBe("confirmed");
    expect(value("205.000").disabled).toBe(true);
    await onlyRefreshReads(LAST);
    expect(value("205.000").disabled).toBe(false);
  });

  it("S1: with two STOPs, one answer is not enough", async () => {
    setJob(true);
    await openWindow();
    await pressStop();
    await pressStop();
    await answerStop(UNCONFIRMED);
    expect(useStore.getState().stopOutcome?.phase).toBe("uncertain");
    await reports("idle");
    expect(posted()).toEqual([]);
    expect(refresh().disabled).toBe(true);

    await answerStop(UNCONFIRMED);
    await reports("idle");
    await onlyRefreshReads();
  });

  it("S1: a position drawn from the job's own stream is not a report", async () => {
    setJob(true);
    await openWindow();
    setJob(false);
    resetStatusConsumer(); // no report accepted lately
    act(() => useStore.getState().setMachinePosition({ x: 1, y: 2, z: 0 }));
    await settle();
    expect(refresh().disabled).toBe(true);
    await reports("idle");
    await onlyRefreshReads();
  });

  it("S1: it shows the values it already had, and they cannot be edited", async () => {
    const { rerender } = render(<GrblSettingsDialog open onClose={() => {}} />);
    await screen.findByText("205.000");
    rerender(<GrblSettingsDialog open={false} onClose={() => {}} />);
    await settle();
    callsBefore = mockInvoke.mock.calls.length;
    setJob(true);
    rerender(<GrblSettingsDialog open onClose={() => {}} />);
    await settle();
    expect(says()).toBe(DURING + LAST);
    expect(value("205.000").disabled).toBe(true);
    fireEvent.click(value("205.000"));
    expect(screen.queryByDisplayValue("205.000")).toBeNull();
    expect(posted()).toEqual([]);
  });

  it("S1: closed during the job, it reads when it is opened again", async () => {
    setJob(true);
    const { rerender } = render(<GrblSettingsDialog open onClose={() => {}} />);
    rerender(<GrblSettingsDialog open={false} onClose={() => {}} />);
    setJob(false);
    await reports("idle");
    expect(posted()).toEqual([]);
    rerender(<GrblSettingsDialog open onClose={() => {}} />);
    await settle();
    expect(reads()).toBe(1);
  });

  it("S1: opened after the job but before a report, it waits for the report", async () => {
    const { rerender } = render(<GrblSettingsDialog open={false} onClose={() => {}} />);
    setJob(true);
    setJob(false);
    rerender(<GrblSettingsDialog open onClose={() => {}} />);
    await settle();
    expect(posted()).toEqual([]);
    await reports("idle");
    await onlyRefreshReads();
  });

  it("S2: a job begins while a value is being typed: it is kept and not sent", async () => {
    await openWindow();
    const box = await type("205.000", "400");
    callsBefore = mockInvoke.mock.calls.length;
    setJob(true);
    expect(says()).toBe(DURING + LAST);
    expect(box.readOnly).toBe(true);
    expect(screen.getByText("Not sent.")).toBeTruthy();
    await pressEnter(box);
    fireEvent.click(refresh());
    await settle();
    expect(posted()).toEqual([]);

    setJob(false);
    await reports("idle");
    expect(box.readOnly).toBe(true);
    await onlyRefreshReads(LAST);
    expect(screen.getByDisplayValue("400")).toBeTruthy();
    expect(screen.getByText(unsent)).toBeTruthy();
  });

  it("S2: Enter and Refresh look again when pressed, before the window is redrawn", async () => {
    await openWindow();
    const box = await type("205.000", "400");
    callsBefore = mockInvoke.mock.calls.length;
    act(() => {
      useStore.setState({ jobRunning: true });
      expect(refresh().disabled).toBe(false); // still as drawn before the job
      fireEvent.keyDown(box, { key: "Enter" });
      fireEvent.click(refresh());
    });
    await settle();
    expect(posted()).toEqual([]);
    expect(screen.getByDisplayValue("400")).toBeTruthy();
  });

  it("Refresh pressed just after STOP, before the window is redrawn, sends nothing", async () => {
    await openWindow();
    callsBefore = mockInvoke.mock.calls.length;
    act(() => {
      void operatorStop();
      expect(refresh().disabled).toBe(false); // still as drawn before the STOP
      fireEvent.click(refresh());
    });
    await settle();
    expect(posted()).toEqual([]);
    expect(stops).toHaveLength(1);
  });

  it("S2: a job that begins during the read gets no second line", async () => {
    const release = holdReply("$$");
    render(<GrblSettingsDialog open onClose={() => {}} />);
    await settle();
    expect(posted()).toEqual(["$$"]);
    setJob(true);
    release();
    await settle();
    expect(posted()).toEqual(["$$"]);
  });

  it("opened while a STOP is unanswered, with no job, it waits as well", async () => {
    await pressStop();
    await openWindow();
    await settle();
    expect(posted()).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe(STOPPING);
    await answerStop(CONFIRMED);
    expect(useStore.getState().stopOutcome?.phase).toBe("confirmed");
    expect(posted()).toEqual([]);
    epoch = 2;
    await reports("idle");
    await onlyRefreshReads();
  });

  it("STOP during a save: the read-back waits, and the old value is called old", async () => {
    await openWindow();
    const box = await type("205.000", "400");
    callsBefore = mockInvoke.mock.calls.length;
    const release = holdReply("$130=400");
    await pressEnter(box);
    await pressStop();
    release();
    await settle();
    expect(posted()).toEqual(["$130=400"]);
    expect(says()).toBe(STOPPING + LAST);
    expect(value("205.000").disabled).toBe(true);
    await answerStop(UNCONFIRMED);
    await reports("idle");
    expect(posted()).toEqual(["$130=400"]);
    expect(says()).toBe(LAST);
    fireEvent.click(refresh());
    await settle();
    expect(posted()).toEqual(["$130=400", "$$"]);
    expect(screen.getByText("400")).toBeTruthy();
  });

  it("STOP during a save: the next read gives Kerf the acceleration the machine took", async () => {
    await openWindow();
    const box = await type("500.000", "300");
    const release = holdReply("$120=300");
    await pressEnter(box);
    await pressStop();
    release();
    await settle();
    await answerStop(UNCONFIRMED);
    await reports("idle");
    fireEvent.click(refresh());
    await settle();
    expect(useStore.getState().grblAccelX).toBe(300);
    expect(useStore.getState().grblAccelY).toBe(400);
  });

  it("W1: a setting changed while the window was closed is not offered at its old value", async () => {
    held["32"] = "0";
    const { rerender } = render(<GrblSettingsDialog open onClose={() => {}} />);
    await screen.findByLabelText("Edit $32 Laser mode, 0");
    rerender(<GrblSettingsDialog open={false} onClose={() => {}} />);
    await act(async () => void (await machineConnection.enableLaserMode()));
    setJob(true);
    callsBefore = mockInvoke.mock.calls.length;
    rerender(<GrblSettingsDialog open onClose={() => {}} />);
    await settle();
    expect(says()).toBe(DURING + LAST);
    setJob(false);
    await reports("idle");
    const old = screen.getByLabelText("Edit $32 Laser mode, 0") as HTMLButtonElement;
    expect(old.disabled).toBe(true);
    await onlyRefreshReads(LAST);
    expect(screen.getByLabelText("Edit $32 Laser mode, 1")).toBeTruthy();
  });

  it("W1: opened again, the old values are off until the read is answered", async () => {
    const { rerender } = render(<GrblSettingsDialog open onClose={() => {}} />);
    await screen.findByText("205.000");
    await settle();
    rerender(<GrblSettingsDialog open={false} onClose={() => {}} />);
    const release = holdReply("$$");
    rerender(<GrblSettingsDialog open onClose={() => {}} />);
    await settle();
    expect(says()).toBe(LAST);
    expect(value("205.000").disabled).toBe(true);
    release();
    await settle();
    expect(screen.queryByRole("status")).toBeNull();
    expect(value("205.000").disabled).toBe(false);
  });

  it("W1: a setting written from elsewhere while it is open makes the list old", async () => {
    await openWindow();
    await act(async () => void (await machineConnection.send("$130=300")));
    expect(says()).toBe(LAST);
    expect(value("205.000").disabled).toBe(true);
    fireEvent.click(refresh());
    await settle();
    expect(screen.queryByRole("status")).toBeNull();
    expect(value("300").disabled).toBe(false);
  });

  it("W1: Enter looks again: a value read before another write is not sent over it", async () => {
    await openWindow();
    const box = await type("205.000", "400");
    callsBefore = mockInvoke.mock.calls.length;
    act(() => {
      void machineConnection.send("$130=300");
      expect(box.readOnly).toBe(false); // still as drawn before that write
      fireEvent.keyDown(box, { key: "Enter" });
    });
    await settle();
    expect(posted()).toEqual(["$130=300"]);
  });

  it("W1: a lost link makes the list old, and a new connection empties it", async () => {
    await openWindow();
    act(() => useStore.setState({ machineConnected: false })); // lost: no STOP is involved
    await act(async () => void (await machineConnection.disconnect()));
    expect(says()).toBe(LAST);
    expect(value("205.000").disabled).toBe(true);

    held["130"] = "999.000";
    machineSays = "idle";
    await act(async () => void (await machineConnection.connect("/dev/ttyOTHER", 115200)));
    expect(screen.queryByText("205.000")).toBeNull();
    await reports("idle");
    callsBefore = mockInvoke.mock.calls.length;
    await onlyRefreshReads();
    expect(value("999.000").disabled).toBe(false);
  });

  it("N3: after 10 seconds with no report it says so, and sends nothing", async () => {
    setJob(true);
    await openWindow();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setJob(false);
    act(() => void vi.advanceTimersByTime(9_999));
    expect(says()).toBe(STOPPING);
    act(() => void vi.advanceTimersByTime(1));
    expect(says()).toBe(SILENT);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(posted()).toEqual([]);
    vi.useRealTimers();
    await reports("idle");
    await onlyRefreshReads();
  });

  it("S4: with no job, opening, saving and Refresh send at once, as before", async () => {
    await openWindow();
    await pressEnter(await type("205.000", "400"));
    fireEvent.click(refresh());
    await settle();
    expect(posted()).toEqual(["$$", "$I", "$130=400", "$$", "$$"]);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
