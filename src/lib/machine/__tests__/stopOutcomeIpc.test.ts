/**
 * The stop outcome through the real `machineConnection.emergencyStop()`, with
 * `invoke` mocked so each `serial_stop` answers when the test says.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((event: unknown) => void) | null = null;
  }
  return { invoke: vi.fn(), Channel: MockChannel };
});

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import * as ledger from "../activityLedger";
import * as stop from "../stopOutcome";
import { machineConnection } from "../connection";
import { beginJobSession, jobSessionBusy, _testResetJobSession } from "../jobSession";
import { streamJob } from "../jobStream";
import { resetStatusConsumer } from "../machineStatus";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

type Args = Record<string, any>;
let handlers: Record<string, (args: Args) => unknown>;
let conn = 0;
let seq = 0;

function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Run every pending microtask; no timer is due at 0 ms. */
const flush = () => vi.advanceTimersByTimeAsync(0);
const last = <T>(list: T[]): T => list[list.length - 1];

const confirmed = (epochAfter = 2) => ({
  outcome: "confirmed",
  epochBefore: epochAfter - 1,
  epochAfter,
  messages: ["STOP: reset confirmed"],
});
const unconfirmed = () => ({
  outcome: "submittedUnconfirmed",
  epoch: 1,
  messages: ["STOP: unconfirmed"],
});
const failed = () => ({
  outcome: "submissionFailed",
  epoch: 1,
  error: "no port",
  messages: ["STOP failed: could not send reset."],
});

const idleReport = (args: Args) => ({
  status: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
  events: [],
  kind: "report",
  connId: args.conn,
  snapshot: {
    epoch: 1,
    seq: ++seq,
    state: "idle",
    positionKind: "MPos",
    position: [0, 0, 0],
    wco: null,
    feed: 0,
    spindle: 0,
    accessory: "Unknown",
    units: "Unknown",
    raw: "<Idle>",
    unknownFields: [],
  },
});

function defaultHandlers(): void {
  handlers = {
    serial_connect: () => ({ banner: "Grbl 1.1h ['$' for help]", connId: ++conn }),
    serial_send: (a) => ({
      responses: a.command === "$$" ? ["$30=1000", "$32=1", "ok"] : ["ok"],
      drained: [],
      connId: a.conn,
    }),
    serial_get_status: idleReport,
    serial_stop: unconfirmed,
    serial_job_begin: () => 7,
    serial_stream_job: () => "complete",
  };
}

const connect = () => machineConnection.connect("/dev/ttyUSB0", 115200);
const press = () => machineConnection.emergencyStop();
const view = () => useStore.getState().stopOutcome;
const phase = () => view()?.phase ?? null;
const machineState = () => useStore.getState().machineState;
const texts = () => useStore.getState().consoleLines.map((l) => l.text);

/** Every later `serial_stop` waits for the test. */
function holdStops() {
  const held: ReturnType<typeof deferred>[] = [];
  handlers.serial_stop = () => {
    const d = deferred();
    held.push(d);
    return d.promise;
  };
  return held;
}

/** Every phase the store shows from here on. */
function watchPhases() {
  const seen: string[] = [];
  const unsubscribe = useStore.subscribe((s, prev) => {
    if (s.stopOutcome !== prev.stopOutcome && s.stopOutcome) seen.push(s.stopOutcome.phase);
  });
  return { seen, unsubscribe };
}

beforeEach(async () => {
  vi.useFakeTimers();
  mockInvoke.mockReset();
  defaultHandlers();
  mockInvoke.mockImplementation((cmd: string, args: Args) => {
    try {
      return Promise.resolve(handlers[cmd]?.(args));
    } catch (e) {
      return Promise.reject(e);
    }
  });
  localStorage.clear();
  ledger._testResetLedger();
  stop._testResetStopOutcome();
  resetStatusConsumer();
  _testResetJobSession();
  useStore.setState({
    consoleLines: [],
    machineConnected: false,
    machineState: "disconnected",
    jobRunning: false,
    grblLaserMode: false,
  });
  conn = 0;
  seq = 0;
  await connect();
});

afterEach(async () => {
  defaultHandlers();
  ledger.blockingEnd();
  await machineConnection.disconnect();
  vi.useRealTimers();
});

describe("the order around the dispatch", () => {
  it("writes nothing about the stop before serial_stop is posted", async () => {
    let atDispatch: unknown;
    handlers.serial_stop = () => {
      atDispatch = { view: view(), empty: ledger.inFlightEmpty(), line: last(texts()) };
      return confirmed();
    };
    await press();
    expect(atDispatch).toEqual({ view: null, empty: true, line: "Emergency stop initiated" });
    expect(mockInvoke.mock.calls.filter((c) => c[0] === "serial_stop")).toEqual([["serial_stop"]]);
  });

  it("shows pending at once, and Stopped only when the controller answers", async () => {
    const held = holdStops();
    const done = press();
    expect(phase()).toBe("pending");
    expect(ledger.inFlightEmpty()).toBe(false);
    held[0].resolve(confirmed());
    await done;
    expect(phase()).toBe("confirmed");
    expect(ledger.inFlightEmpty()).toBe(true);
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("releases the ledger and reads uncertain when the IPC rejects", async () => {
    handlers.serial_stop = () => Promise.reject("ipc closed");
    await press();
    expect(ledger.inFlightEmpty()).toBe(true);
    expect(phase()).toBe("uncertain");
    expect(machineState()).toBe("alarm");
    expect(texts().some((t) => t.startsWith("E-stop send failed: ipc closed."))).toBe(true);
  });
});

describe("two stops", () => {
  it("waits for both before saying Stopped, whatever the order", async () => {
    const held = holdStops();
    const a = press();
    const b = press();
    held[1].resolve(confirmed());
    await b;
    expect(phase()).toBe("pending");
    held[0].resolve(confirmed());
    await a;
    expect(phase()).toBe("confirmed");
  });

  it("reads uncertain at the first uncertain answer, before the watchdog, and stays", async () => {
    const held = holdStops();
    const a = press();
    const b = press();
    held[1].resolve(unconfirmed());
    await b;
    expect(phase()).toBe("uncertain");
    held[0].resolve(confirmed());
    await a;
    expect(phase()).toBe("uncertain");
  });

  it("reads a replay of the last stop's result as uncertain, then a newer one as Stopped", async () => {
    handlers.serial_stop = () => confirmed(2);
    await press();
    expect(phase()).toBe("confirmed");
    await press();
    expect(phase()).toBe("uncertain");
    handlers.serial_stop = () => confirmed(3);
    await press();
    expect(phase()).toBe("confirmed");
  });
});

describe("connections", () => {
  async function reconnect(): Promise<void> {
    handlers.serial_stop = unconfirmed;
    await machineConnection.disconnect();
    await connect();
  }

  it("never says Stopped before a snapshot on the new connection, pressed twice", async () => {
    await machineConnection.disconnect();
    handlers.serial_get_status = (a) => ({
      status: "",
      events: [],
      kind: "busy",
      snapshot: null,
      connId: a.conn,
    });
    await connect();
    const held = holdStops();
    const a = press();
    const b = press();
    held[0].resolve(confirmed(50));
    held[1].resolve(confirmed(50));
    await Promise.all([a, b]);
    expect(phase()).toBe("uncertain");
  });

  it("an earlier connection's failed stop does not set alarm on the new one", async () => {
    const held = holdStops();
    const a = press();
    await reconnect();
    held[0].resolve(failed());
    await a;
    expect(machineState()).toBe("idle");
    expect(view()).toBeNull();
    expect(texts()).toContain("STOP failed: could not send reset.");
  });

  it("an earlier connection's rejection does not set alarm on the new one", async () => {
    const held = holdStops();
    const a = press();
    await reconnect();
    held[0].reject("port gone");
    await a;
    expect(machineState()).toBe("idle");
    expect(view()).toBeNull();
  });

  it("an earlier connection's unreadable reply does not fault the new one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const held = holdStops();
    const a = press();
    await reconnect();
    held[0].resolve({
      messages: [],
      get outcome(): string {
        throw new Error("unreadable");
      },
    });
    await a;
    expect(stop.stopFaulted()).toBe(false);
    vi.restoreAllMocks();
  });

  it("control: a failed stop on the current connection does set alarm", async () => {
    handlers.serial_stop = failed;
    await press();
    expect(machineState()).toBe("alarm");
    expect(phase()).toBe("uncertain");
  });

  it("a stop still pending when its connection closes turns uncertain", async () => {
    const held = holdStops();
    void press();
    // Disconnect presses its own stop, which joins and is confirmed.
    handlers.serial_stop = () => confirmed();
    await machineConnection.disconnect();
    expect(held).toHaveLength(1);
    expect(phase()).toBe("uncertain");
  });

  it.each<[string, () => unknown, string]>([
    ["confirmed", confirmed, "disconnected"],
    ["submissionFailed", failed, "alarm"],
  ])("a press mid-disconnect (%s) is never Stopped", async (_name, answer, after) => {
    const teardown = deferred();
    handlers.serial_disconnect = () => teardown.promise;
    const closing = machineConnection.disconnect();
    await flush();
    expect(last(mockInvoke.mock.calls)[0]).toBe("serial_disconnect");

    handlers.serial_stop = () => answer();
    await press();
    expect(phase()).toBe("uncertain");
    // Connection 0 keeps today's alarm on a failed reset.
    if (after === "alarm") expect(machineState()).toBe("alarm");
    teardown.resolve(undefined);
    await closing;
  });
});

describe("Stopped needs a clean episode", () => {
  /** Press, admit something while the reset is unanswered, then answer. */
  async function delayedReply(admit: () => Promise<unknown>): Promise<string[]> {
    const held = holdStops();
    const a = press();
    const watch = watchPhases();
    await admit();
    held[0].resolve(confirmed());
    await a;
    watch.unsubscribe();
    return watch.seen;
  }

  it("a reply arriving after a new job was admitted", async () => {
    const seen = await delayedReply(() => beginJobSession("job"));
    expect(seen).not.toContain("confirmed");
    // The job began while the stop was pending, so its line is not cleared.
    expect(phase()).toBe("uncertain");
    expect(jobSessionBusy()).toBe(true);
  });

  it("a reply arriving after a jog was sent", async () => {
    const seen = await delayedReply(() =>
      machineConnection.send("$J=G21 G91 X1.000 F1000", { jogBasis: 1 })
    );
    expect(seen).not.toContain("confirmed");
    expect(phase()).toBe("uncertain");
  });

  it("a reply that resolves inside the job's admission", async () => {
    const held = holdStops();
    const a = press();
    const watch = watchPhases();
    handlers.serial_job_begin = () => {
      held[0].resolve(confirmed());
      return 7;
    };
    await beginJobSession("job");
    await a;
    watch.unsubscribe();
    expect(watch.seen).not.toContain("confirmed");
  });

  it.each(["stop first", "line first"])(
    "a console line in flight at the press, answered %s",
    async (order) => {
      const line = deferred();
      handlers.serial_send = () => line.promise;
      const sent = machineConnection.send("G1 M3 S100");
      const held = holdStops();
      const watch = watchPhases();
      const a = press();
      const answerStop = async () => {
        held[0].resolve(confirmed());
        await a;
      };
      const answerLine = async () => {
        line.resolve({ responses: ["ok"], drained: [], connId: conn });
        await sent;
      };
      if (order === "stop first") {
        await answerStop();
        await answerLine();
      } else {
        await answerLine();
        await answerStop();
      }
      watch.unsubscribe();
      expect(watch.seen).not.toContain("confirmed");
      expect(phase()).toBe("uncertain");
      expect(ledger.outputMayBeOn()).toBe(true);
      expect(stop.stopBlocksDialogs()).toBe(true);
    }
  );

  it("a buffered stream in flight, through the real jobStream", async () => {
    localStorage.setItem("streamingMode", "buffered");
    const session = (await beginJobSession("Job"))!;
    useStore.setState({ jobRunning: true });
    const stream = deferred<string>();
    handlers.serial_stream_job = () => stream.promise;
    const run = streamJob("G1 X1 S0\nM5", { label: "Job", session });
    await flush();

    const held = holdStops();
    const a = press();
    held[0].resolve(confirmed(2));
    await a;
    expect(phase()).toBe("uncertain");

    // And while the first stop hangs past its deadline, a second one.
    const b = press();
    await vi.advanceTimersByTimeAsync(stop.STOP_OVERDUE_MS);
    const c = press();
    held[2].resolve(confirmed(3));
    await c;
    expect(phase()).toBe("uncertain");

    held[1].resolve(confirmed(3));
    await b;
    useStore.setState({ jobRunning: false });
    stream.resolve("cancelled");
    await run;
  });
});

describe("jobs and hung stops", () => {
  it("a new job clears a settled line", async () => {
    await press();
    expect(phase()).toBe("uncertain");
    expect(jobSessionBusy()).toBe(false);
    expect(await beginJobSession("job")).not.toBeNull();
    expect(view()).toBeNull();
    expect(jobSessionBusy()).toBe(true);
  });

  it("a hung stop goes overdue and stays in the ledger", async () => {
    holdStops();
    void press();
    await vi.advanceTimersByTimeAsync(stop.STOP_OVERDUE_MS);
    expect(view()).toMatchObject({ phase: "pending", overdue: true });
    expect(ledger.inFlightEmpty()).toBe(false);
  });

  it("1000 presses that never resolve are all dispatched, with bounded records", () => {
    holdStops();
    const timers = vi.getTimerCount();
    mockInvoke.mockClear();
    for (let i = 0; i < 1000; i++) void press();
    expect(mockInvoke.mock.calls.filter((c) => c[0] === "serial_stop")).toHaveLength(1000);
    expect(stop._testTrackedAttempts()).toBeLessThanOrEqual(stop.MAX_TRACKED_ATTEMPTS);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timers + 1);
  });

  it("a display that throws still leaves the stop, its messages and its alarm", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.stopOutcome !== prev.stopOutcome) throw new Error("subscriber");
    });
    handlers.serial_stop = failed;
    await expect(press()).resolves.toBe(false);
    unsubscribe();
    expect(texts()).toContain("STOP failed: could not send reset.");
    expect(machineState()).toBe("alarm");
    expect(stop.stopFaulted()).toBe(true);
    expect(ledger.inFlightEmpty()).toBe(true);
    vi.restoreAllMocks();
  });
});
