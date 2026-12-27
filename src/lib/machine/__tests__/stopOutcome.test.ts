import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

/** Makes the floor's sample throw, which is a fault inside a compute step. */
const epochFault = vi.hoisted(() => ({ on: false }));

vi.mock("../machineStatus", async (importOriginal) => {
  const real = await importOriginal<typeof import("../machineStatus")>();
  return {
    ...real,
    acceptedSnapshotEpoch: () => {
      if (epochFault.on) throw new Error("epoch read failed");
      return real.acceptedSnapshotEpoch();
    },
  };
});

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import * as ledger from "../activityLedger";
import * as stop from "../stopOutcome";
import { STOP_LAYER_Z, showStopFailsafe } from "../stopFailsafe";
import { consumeStatusOutcome, resetStatusConsumer } from "../machineStatus";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;
const realSetStopOutcome = useStore.getState().setStopOutcome;

const FAILSAFE_TEXT =
  "Kerf couldn't confirm the stop. Press the machine's emergency stop button now. Kerf hit an error while showing the stop's result, so don't rely on the job bar's stop line.";

const OK = { responses: ["ok"], drained: [], connId: 1 };

function defaultInvoke(cmd: string): Promise<unknown> {
  if (cmd === "serial_connect") return Promise.resolve({ banner: "Grbl 1.1h", connId: 1 });
  if (cmd === "serial_stream_job") return Promise.resolve("complete");
  return Promise.resolve(OK);
}

function acceptSnapshot(epoch = 1, seq = 1): void {
  consumeStatusOutcome({
    status: "<Idle>",
    events: [],
    kind: "report",
    snapshot: {
      epoch,
      seq,
      state: "idle",
      positionKind: null,
      position: null,
      wco: null,
      feed: null,
      spindle: null,
      accessory: "Unknown",
      units: "Unknown",
      raw: "<Idle>",
      unknownFields: [],
    },
  });
}

const confirmed = (epochAfter = 2): stop.StopResultWire => ({
  outcome: "confirmed",
  epochBefore: epochAfter - 1,
  epochAfter,
  messages: ["STOP: reset confirmed"],
});

const unconfirmed: stop.StopResultWire = {
  outcome: "submittedUnconfirmed",
  epoch: 1,
  messages: ["STOP: unconfirmed"],
};

/** One press as `emergencyStop` will make it: the ledger, then the outcome. */
function press(conn = 1) {
  ledger.stopReserve();
  const attempt = stop.beginStopAttempt(conn);
  return {
    attempt,
    answer(reply: stop.StopResultWire | { rejected: string }, connNow = conn): void {
      stop.settleStopAttempt(attempt, conn, connNow, reply);
      ledger.stopRelease(attempt);
    },
  };
}

function held() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A request whose reply the test releases. */
function holdRequest(cmd: ledger.LedgerCommand, args?: Record<string, unknown>) {
  const reply = held();
  mockInvoke.mockImplementationOnce(() => reply.promise);
  const done = ledger.invokeMachine(cmd, args);
  return {
    async settle(value: unknown = OK): Promise<void> {
      reply.resolve(value);
      await done;
    },
  };
}

const send = (command: string) => ledger.invokeMachine("serial_send", { command, conn: 1 });
const view = () => useStore.getState().stopOutcome;
const banner = () => document.getElementById("kerf-stop-failsafe");

function throwingSetter(): void {
  useStore.setState({
    setStopOutcome: () => {
      throw new Error("store write failed");
    },
  });
}

let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  vi.useFakeTimers();
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(defaultInvoke);
  epochFault.on = false;
  useStore.setState({ setStopOutcome: realSetStopOutcome, consoleLines: [] });
  ledger._testResetLedger();
  resetStatusConsumer();
  stop._testResetStopOutcome();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  vi.useRealTimers();
});

describe("classification of one answer", () => {
  it("shows pending at the press, before any answer", () => {
    acceptSnapshot();
    press();
    expect(view()).toEqual({
      episode: 1,
      connId: 1,
      phase: "pending",
      overdue: false,
      fault: false,
      underDialog: false,
    });
  });

  it("confirms a fresh reply above the floor", () => {
    acceptSnapshot();
    press().answer(confirmed(2));
    expect(view()?.phase).toBe("confirmed");
  });

  it.each<[string, stop.StopResultWire | { rejected: string }]>([
    ["submittedUnconfirmed", unconfirmed],
    ["submissionFailed", { outcome: "submissionFailed", epoch: 1, error: "x", messages: [] }],
    ["no epochAfter", { outcome: "confirmed", messages: [] }],
    ["a non-finite epochAfter", { outcome: "confirmed", epochAfter: NaN, messages: [] }],
    ["epochAfter at the floor", confirmed(1)],
    ["epochAfter below the floor", confirmed(0)],
    ["an unknown outcome", { outcome: "rebooted", epochAfter: 9, messages: [] }],
    ["a reply with no messages", { outcome: "confirmed", epochAfter: 9 } as stop.StopResultWire],
    ["an IPC rejection", { rejected: "ipc failed" }],
  ])("reads %s as uncertain", (_name, reply) => {
    acceptSnapshot();
    press().answer(reply);
    expect(view()?.phase).toBe("uncertain");
    expect(view()?.fault).toBe(false);
  });

  it("cannot confirm before any snapshot was accepted on the connection", () => {
    press().answer(confirmed(2));
    expect(view()?.phase).toBe("uncertain");
  });

  it("never confirms on connection 0", () => {
    acceptSnapshot();
    press(0).answer(confirmed(2));
    expect(view()?.phase).toBe("uncertain");
  });

  it("settles a connection-0 episode at its first answer", () => {
    acceptSnapshot();
    const a = press(0);
    press(0);
    a.answer(confirmed(2));
    expect(view()?.phase).toBe("uncertain");
  });

  it("reads a replay of an earlier stop's result as uncertain", () => {
    acceptSnapshot();
    press().answer(confirmed(2));
    expect(view()?.phase).toBe("confirmed");
    press().answer(confirmed(2));
    expect(view()?.phase).toBe("uncertain");
  });

  it("changes nothing for a reply made on another connection, but keeps its epoch", () => {
    acceptSnapshot();
    const a = press(1);
    const before = view();
    a.answer(confirmed(7), 2);
    expect(view()).toBe(before);
    expect(view()?.phase).toBe("pending");
    expect(stop._testStopFloor()).toBe(7);
  });
});

describe("episodes", () => {
  it("settles uncertain at the first uncertain answer and stays there", () => {
    acceptSnapshot();
    const a = press();
    const b = press();
    a.answer(unconfirmed);
    const settled = view();
    expect(settled?.phase).toBe("uncertain");
    expect(vi.getTimerCount()).toBe(0);
    b.answer(confirmed(2));
    vi.advanceTimersByTime(stop.STOP_OVERDUE_MS);
    expect(view()).toBe(settled);
  });

  it.each([
    ["first press first", false],
    ["second press first", true],
  ])("waits for every confirmed answer (%s)", (_name, reversed) => {
    acceptSnapshot();
    const a = press();
    const b = press();
    expect(view()?.episode).toBe(1);
    const [first, second] = reversed ? [b, a] : [a, b];
    first.answer(confirmed(2));
    expect(view()?.phase).toBe("pending");
    second.answer(confirmed(2));
    expect(view()?.phase).toBe("confirmed");
  });

  it("records that a dialog was open at the press", () => {
    expect(ledger.tryBeginBlocking(() => true)).toBe(true);
    press();
    expect(view()?.underDialog).toBe(true);
    ledger.blockingEnd();
  });
});

describe("the overlap rule", () => {
  beforeEach(() => acceptSnapshot());

  it.each([
    ["the line settles first", true],
    ["the stop settles first", false],
  ])("withholds Stopped for a console line in flight at the press (%s)", async (_n, lineFirst) => {
    const line = holdRequest("serial_send", { command: "G1 M3 S100", conn: 1 });
    const a = press();
    if (lineFirst) await line.settle();
    a.answer(confirmed(2));
    if (!lineFirst) await line.settle();
    expect(view()?.phase).toBe("uncertain");
  });

  it.each<[string, ledger.LedgerCommand, Record<string, unknown> | undefined]>([
    ["a job line", "serial_send", { command: "G1 X1 S100", conn: 1, jobEpoch: 7 }],
    ["a jog", "serial_send", { command: "$J=G91X1F100", conn: 1, jogBasis: 3 }],
    ["a job begin", "serial_job_begin", undefined],
  ])("confirms over %s in flight, which the fence orders", async (_name, cmd, args) => {
    const request = holdRequest(cmd, args);
    press().answer(confirmed(2));
    expect(view()?.phase).toBe("confirmed");
    await request.settle();
  });

  it("withholds Stopped for a stream in flight at the press", async () => {
    const stream = holdRequest("serial_stream_job", { gcode: "G0 X0", jobEpoch: 7 });
    press().answer(confirmed(2));
    expect(view()?.phase).toBe("uncertain");
    await stream.settle("cancelled");
  });

  it.each<[string, ledger.LedgerCommand, Record<string, unknown> | undefined]>([
    ["a console line", "serial_send", { command: "G0 X0", conn: 1 }],
    ["a job line", "serial_send", { command: "G1 X1", conn: 1, jobEpoch: 7 }],
    ["a job begin", "serial_job_begin", undefined],
    ["a stream", "serial_stream_job", { gcode: "G0 X0", jobEpoch: 7 }],
    ["a connect", "serial_connect", { portName: "p", baudRate: 115200 }],
  ])("withholds Stopped when %s is reserved after the press", async (_name, cmd, args) => {
    const a = press();
    await ledger.invokeMachine(cmd, args);
    a.answer(confirmed(2));
    expect(view()?.phase).toBe("uncertain");
  });

  it("is dirty while a hung stop is outstanding, and clean once it has answered", () => {
    const a = press();
    vi.advanceTimersByTime(stop.STOP_OVERDUE_MS);
    const b = press();
    expect(view()?.episode).toBe(2);
    b.answer(confirmed(3));
    expect(view()?.phase).toBe("uncertain");
    a.answer(confirmed(2));
    press().answer(confirmed(4));
    expect(view()?.phase).toBe("confirmed");
  });

  it("confirms with everything settled, leaves output on, and clears at the next command", async () => {
    await ledger.invokeMachine("serial_connect", { portName: "p", baudRate: 115200 });
    await send("M3 S100");
    press().answer(confirmed(2));
    expect(view()?.phase).toBe("confirmed");
    expect(ledger.outputMayBeOn()).toBe(true);

    const postedWhenCleared: number[] = [];
    mockInvoke.mockClear();
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (prev.stopOutcome && !s.stopOutcome) postedWhenCleared.push(mockInvoke.mock.calls.length);
    });
    await send("M5");
    unsubscribe();
    expect(ledger.outputMayBeOn()).toBe(false);
    expect(view()).toBeNull();
    expect(postedWhenCleared).toEqual([1]);
  });

  it("does not clear an uncertain line at the next command", async () => {
    press().answer(unconfirmed);
    await send("G0 X0");
    expect(view()?.phase).toBe("uncertain");
  });
});

describe("lifetime", () => {
  beforeEach(() => acceptSnapshot());

  it("ignores an older episode's late answer", () => {
    const a = press();
    vi.advanceTimersByTime(stop.STOP_OVERDUE_MS);
    press();
    const newer = view();
    a.answer(unconfirmed);
    expect(view()).toBe(newer);
    expect(view()?.phase).toBe("pending");
  });

  it("turns a pending view uncertain when its connection ends", () => {
    press(1);
    stop.stopConnectionEnded(2);
    expect(view()?.phase).toBe("pending");
    stop.stopConnectionEnded(1);
    expect(view()?.phase).toBe("uncertain");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves a settled view alone when its connection ends", () => {
    press(1).answer(confirmed(2));
    const settled = view();
    stop.stopConnectionEnded(1);
    expect(view()).toBe(settled);
  });

  it("drops another connection's view, records and banner at a new connection", () => {
    press(1);
    showStopFailsafe();
    expect(banner()).not.toBeNull();
    stop.stopConnectionStarted(2);
    expect(view()).toBeNull();
    expect(stop._testTrackedAttempts()).toBe(0);
    expect(banner()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(stop.stopBlocksDialogs()).toBe(false);
  });

  it("clears a settled view when a job begins, never a pending one", () => {
    const a = press();
    stop.stopJobBegan();
    expect(view()?.phase).toBe("pending");
    a.answer(unconfirmed);
    expect(view()?.phase).toBe("uncertain");
    stop.stopJobBegan();
    expect(view()).toBeNull();
  });
});

describe("the watchdog", () => {
  beforeEach(() => acceptSnapshot());

  it("marks a pending view overdue once, at 7000 ms", () => {
    press();
    vi.advanceTimersByTime(6999);
    expect(view()?.overdue).toBe(false);
    vi.advanceTimersByTime(1);
    expect(view()).toMatchObject({ phase: "pending", overdue: true });
    expect(vi.getTimerCount()).toBe(0);
    expect(stop.stopBlocksDialogs()).toBe(true);
  });

  it("does nothing once the stop settled", () => {
    press().answer(confirmed(2));
    const settled = view();
    vi.advanceTimersByTime(stop.STOP_OVERDUE_MS);
    expect(view()).toBe(settled);
    expect(view()?.overdue).toBe(false);
  });

  it("does not mark a later episode early", () => {
    const a = press();
    vi.advanceTimersByTime(1000);
    a.answer(unconfirmed);
    press();
    vi.advanceTimersByTime(6000);
    expect(view()).toMatchObject({ phase: "pending", overdue: false });
    vi.advanceTimersByTime(1000);
    expect(view()?.overdue).toBe(true);
  });

  it("lets a late confirmed answer settle an overdue view", () => {
    const a = press();
    vi.advanceTimersByTime(stop.STOP_OVERDUE_MS);
    a.answer(confirmed(2));
    expect(view()).toMatchObject({ phase: "confirmed", overdue: false });
    expect(stop.stopBlocksDialogs()).toBe(false);
  });
});

describe("transactional faults", () => {
  beforeEach(() => acceptSnapshot());

  function expectFailsafe(): void {
    expect(banner()?.textContent).toBe(FAILSAFE_TEXT);
    expect(banner()?.getAttribute("role")).toBe("alert");
    expect(banner()?.style.getPropertyValue("z-index")).toBe(String(STOP_LAYER_Z));
    expect(banner()?.style.getPropertyValue("pointer-events")).toBe("none");
  }

  it("a throwing compute step: returns 0, shows the banner and an uncertain view", () => {
    press().answer(confirmed(2));
    epochFault.on = true;
    ledger.stopReserve();
    expect(stop.beginStopAttempt(1)).toBe(0);
    expectFailsafe();
    expect(view()).toMatchObject({ phase: "uncertain", fault: true });
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("still shows the banner when the store write also throws", () => {
    press().answer(confirmed(2));
    epochFault.on = true;
    throwingSetter();
    ledger.stopReserve();
    expect(() => stop.beginStopAttempt(1)).not.toThrow();
    expectFailsafe();
  });

  it("a throwing subscriber leaves the episode committed and the connection faulted", () => {
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.stopOutcome !== prev.stopOutcome) throw new Error("subscriber failed");
    });
    const a = press();
    expect(a.attempt).toBe(0);
    expectFailsafe();
    expect(stop.stopBlocksDialogs()).toBe(true);
    unsubscribe();
    press().answer(confirmed(2));
    expect(view()).toMatchObject({ episode: 1, phase: "uncertain", fault: true });
  });

  it("a throw inside the watchdog's write shows the banner and leaves no timer", () => {
    press();
    throwingSetter();
    vi.advanceTimersByTime(stop.STOP_OVERDUE_MS);
    expectFailsafe();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a reply that throws on read is logged, and a new connection recovers", () => {
    const a = press();
    const poison = {
      outcome: "confirmed",
      messages: [],
      get epochAfter(): number {
        throw new Error("bad reply");
      },
    };
    expect(() => a.answer(poison)).not.toThrow();
    expect(consoleError).toHaveBeenCalledTimes(1);
    expectFailsafe();
    stop.stopConnectionStarted(2);
    expect(banner()).toBeNull();
    press(2).answer(confirmed(5));
    expect(view()?.phase).toBe("confirmed");
  });

  it("the guard reads the module, so a stale Stopped in the store opens nothing", () => {
    press().answer(confirmed(2));
    expect(stop.stopBlocksDialogs()).toBe(false);
    epochFault.on = true;
    throwingSetter();
    ledger.stopReserve();
    const attempt = stop.beginStopAttempt(1);
    ledger.stopRelease(attempt);
    expect(view()?.phase).toBe("confirmed");
    expect(stop.stopBlocksDialogs()).toBe(true);
    useStore.setState({ setStopOutcome: realSetStopOutcome });
    stop.stopConnectionStarted(2);
    expect(stop.stopBlocksDialogs()).toBe(false);
  });
});

describe("a fault belongs to its connection", () => {
  const poison = {
    outcome: "confirmed",
    messages: [],
    get epochAfter(): number {
      throw new Error("bad reply");
    },
  };

  it("an earlier connection's throwing reply leaves the current one untouched", () => {
    acceptSnapshot(1);
    const a = press(1);
    stop.stopConnectionStarted(2);
    resetStatusConsumer();
    acceptSnapshot(3);
    const b = press(2);
    b.answer(confirmed(4));
    // A's stop is still in flight, so B's episode is dirty.
    expect(view()?.phase).toBe("uncertain");
    const current = view();
    const floor = stop._testStopFloor();

    a.answer(poison, 2);
    expect(view()).toBe(current);
    expect(banner()).toBeNull();
    expect(stop.stopFaulted()).toBe(false);
    expect(stop._testStopFloor()).toBe(floor);
    expect(consoleError).toHaveBeenCalledTimes(1);

    press(2).answer(confirmed(5));
    expect(view()?.phase).toBe("confirmed");
  });

  it("a connection-0 reply read after a new connection does not fault it", () => {
    acceptSnapshot(1);
    const a = press(0);
    stop.stopConnectionStarted(2);
    a.answer(poison, 2);
    expect(stop.stopFaulted()).toBe(false);
    expect(banner()).toBeNull();
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it("a connect does not forget a hung stop", async () => {
    acceptSnapshot(1);
    press(1);
    mockInvoke.mockImplementationOnce(() => Promise.resolve({ banner: "Grbl 1.1h", connId: 2 }));
    await ledger.invokeMachine("serial_connect", { portName: "p", baudRate: 115200 });
    stop.stopConnectionStarted(2);
    resetStatusConsumer();
    acceptSnapshot(3);
    press(2).answer(confirmed(4));
    expect(view()?.phase).toBe("uncertain");
  });

  it("the same reply on the current connection faults it", () => {
    acceptSnapshot(1);
    press(1).answer(poison);
    expect(banner()?.textContent).toBe(FAILSAFE_TEXT);
    expect(view()).toMatchObject({ phase: "uncertain", fault: true });
  });
});

describe("bounded retention", () => {
  it("a press beyond the cap keeps its episode from reading Stopped", () => {
    acceptSnapshot();
    const presses = Array.from({ length: stop.MAX_TRACKED_ATTEMPTS + 1 }, () => press());
    for (const p of presses.slice(0, stop.MAX_TRACKED_ATTEMPTS)) p.answer(confirmed(2));
    expect(view()).toMatchObject({ episode: 1, phase: "uncertain" });
  });

  it("caps records and timers across 100 presses that never resolve", () => {
    acceptSnapshot();
    let last = press();
    for (let i = 1; i < 100; i++) {
      if (i % 10 === 0) vi.advanceTimersByTime(stop.STOP_OVERDUE_MS);
      last = press();
      expect(stop._testTrackedAttempts()).toBeLessThanOrEqual(stop.MAX_TRACKED_ATTEMPTS);
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
      expect(view()?.phase).toBe("pending");
    }
    expect(stop._testTrackedAttempts()).toBe(stop.MAX_TRACKED_ATTEMPTS);
    last.answer(confirmed(2));
    expect(view()?.phase).not.toBe("confirmed");
    stop.stopConnectionStarted(2);
    expect(stop._testTrackedAttempts()).toBe(0);
  });
});
