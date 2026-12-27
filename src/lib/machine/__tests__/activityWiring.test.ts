/**
 * The activity ledger through the real machine modules: what is recorded, what
 * a file dialog shuts out, when idle counts, and what Kerf's own traffic does
 * to the commanded-output record. The last block runs the installed Tauri
 * bridge scripts, not a stub of them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { act, fireEvent, render } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((event: unknown) => void) | null = null;
  }
  return { invoke: vi.fn(), Channel: MockChannel };
});

/** The "original" fetch the bridge watch wraps at module load. */
const net = vi.hoisted(() => {
  const state = {
    transport: (_url: string): Promise<Response> => Promise.reject(new Error("no transport")),
  };
  window.fetch = ((url: string) => state.transport(url)) as unknown as typeof window.fetch;
  return state;
});

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import * as ledger from "../activityLedger";
import * as stop from "../stopOutcome";
import {
  getLastSendFailure,
  getLinkNotice,
  LINK_LIMIT_MS,
  machineConnection,
  _testConnId,
  _testResetPollFailures,
} from "../connection";
import { MachinePanel } from "../../../components/panels/MachinePanel";
import { PROGRAM_TAIL_LINES } from "../grblLine";
import { beginJobSession, _testResetJobSession } from "../jobSession";
import { streamJob } from "../jobStream";
import { resetStatusConsumer } from "../machineStatus";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

type Args = Record<string, any>;
let handlers: Record<string, (args: Args) => unknown>;
let conn = 0;
let seq = 0;

const BANNER = "Grbl 1.1h ['$' for help]";
const DIALOG_REFUSAL =
  "refused: blocking-dialog: A file dialog is open. Close it before starting a job, moving the machine or connecting.";
const NOT_CONNECTING = "Not connecting while a file dialog is open. Close it, then connect.";
const AUTO_SKIPPED =
  "Auto-connect skipped: a file dialog was open. Press Connect when it is closed.";
const PORT = {
  name: "/dev/ttyUSB0",
  portType: "USB",
  vid: null,
  pid: null,
  manufacturer: null,
  product: null,
};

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

const ok = (args: Args, responses = ["ok"]) => ({ responses, drained: [], connId: args.conn });

const report = (args: Args, state = "idle", at = ++seq) => ({
  status: `<${state === "idle" ? "Idle" : "Run"}|MPos:0.000,0.000,0.000|FS:0,0>`,
  events: [],
  kind: "report",
  connId: args.conn,
  snapshot: {
    epoch: 1,
    seq: at,
    state,
    positionKind: "MPos",
    position: [0, 0, 0],
    wco: null,
    feed: 0,
    spindle: 0,
    accessory: "Unknown",
    units: "Unknown",
    raw: "",
    unknownFields: [],
  },
});

const confirmed = (messages = ["STOP: reset confirmed"]) => ({
  outcome: "confirmed",
  epochBefore: 1,
  epochAfter: 2,
  messages,
});

function defaultHandlers(): void {
  handlers = {
    list_serial_ports: () => [PORT],
    serial_connect: () => ({ banner: BANNER, connId: ++conn }),
    serial_send: (a) => ok(a, a.command === "$$" ? ["$30=1000", "$32=1", "ok"] : ["ok"]),
    serial_get_status: (a) => report(a),
    serial_stop: () => ({ outcome: "submittedUnconfirmed", epoch: 1, messages: [] }),
    serial_job_begin: () => 7,
    serial_stream_job: () => "complete",
  };
}

function direct(cmd: string, args: Args): Promise<unknown> {
  try {
    return Promise.resolve(handlers[cmd]?.(args));
  } catch (e) {
    return Promise.reject(e);
  }
}

const connect = () => machineConnection.connect("/dev/ttyUSB0", 115200);
const send = (command: string) => machineConnection.send(command);
const texts = () => useStore.getState().consoleLines.map((l) => l.text);
const posted = () => mockInvoke.mock.calls.map((c) => c[0] as string);
const openDialog = () => ledger.tryBeginBlocking(() => true);

/** Connected, with Kerf's record saying the laser is off. */
async function laserOff(): Promise<void> {
  await send("M5");
  expect(ledger.outputMayBeOn()).toBe(false);
}

beforeEach(async () => {
  vi.useFakeTimers();
  mockInvoke.mockReset();
  defaultHandlers();
  mockInvoke.mockImplementation(direct);
  localStorage.clear();
  ledger._testResetLedger();
  stop._testResetStopOutcome();
  resetStatusConsumer();
  _testResetJobSession();
  _testResetPollFailures();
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
  mockInvoke.mockClear();
});

afterEach(async () => {
  defaultHandlers();
  mockInvoke.mockImplementation(direct);
  ledger.blockingEnd();
  await machineConnection.disconnect();
  vi.useRealTimers();
});

// ── one record per request, for exactly its IPC's life ──────────────────────

describe("every writing command is in the ledger while it is in flight", () => {
  it.each<[string, string, () => Promise<unknown>]>([
    ["send", "serial_send", () => send("G0 X1")],
    ["sendByte", "serial_send_byte", () => machineConnection.sendByte(0x21)],
    ["the $32 write", "serial_send", () => machineConnection.enableLaserMode()],
    ["the $$ readback", "serial_send", () => machineConnection.readbackGrblSettings()],
    ["a job begin", "serial_job_begin", () => beginJobSession("job")],
    ["abortJob", "serial_abort_job", () => machineConnection.abortJob()],
    ["connect", "serial_connect", () => connect()],
  ])("%s", async (_name, cmd, start) => {
    const usual = handlers[cmd];
    const reply = deferred();
    let held: Args | null = null;
    handlers[cmd] = (a) => {
      if (held) return usual?.(a);
      held = a ?? {};
      return reply.promise;
    };
    const before = ledger.activityGeneration();
    const done = start();
    expect(posted()).toContain(cmd);
    expect(ledger.inFlightEmpty()).toBe(false);
    expect(ledger.activityGeneration()).toBe(before + 1);
    reply.resolve(usual?.(held ?? {}));
    await done;
    expect(ledger.inFlightEmpty()).toBe(true);
    expect(ledger.activityGeneration()).toBeGreaterThan(before + 1);
  });

  it("a buffered stream", async () => {
    localStorage.setItem("streamingMode", "buffered");
    const session = (await beginJobSession("Job"))!;
    useStore.setState({ jobRunning: true });
    const stream = deferred<string>();
    handlers.serial_stream_job = () => stream.promise;
    const run = streamJob("M5", { label: "Job", session });
    await flush();
    expect(posted()).toContain("serial_stream_job");
    expect(ledger.inFlightEmpty()).toBe(false);
    stream.resolve("cancelled");
    useStore.setState({ jobRunning: false });
    await run;
    expect(ledger.inFlightEmpty()).toBe(true);
  });

  it("disconnect", async () => {
    await laserOff();
    const teardown = deferred();
    handlers.serial_disconnect = () => teardown.promise;
    const done = machineConnection.disconnect();
    await flush();
    expect(posted()).toContain("serial_disconnect");
    expect(ledger.inFlightEmpty()).toBe(false);
    teardown.resolve(undefined);
    await done;
    expect(ledger.inFlightEmpty()).toBe(true);
  });
});

// ── a file dialog's lifetime ────────────────────────────────────────────────

describe("nothing but STOP is sent while a file dialog is open", () => {
  beforeEach(async () => {
    await laserOff();
    mockInvoke.mockClear();
    expect(openDialog()).toBe(true);
  });

  it.each(["G0 X1", "$H"])("refuses the line %s", async (line) => {
    expect(await send(line)).toEqual([DIALOG_REFUSAL]);
    expect(texts()).toContain(
      "Not sent: A file dialog is open. Close it before starting a job, moving the machine or connecting."
    );
    expect(posted()).toEqual([]);
  });

  it("refuses a job and a resume byte", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await beginJobSession("job")).toBeNull();
    await expect(machineConnection.sendByte(0x7e)).rejects.toBe(DIALOG_REFUSAL);
    expect(posted()).toEqual([]);
    vi.restoreAllMocks();
  });

  it("refuses a soft reset and says it failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await machineConnection.softReset();
    expect(posted()).toEqual([]);
    expect(texts()).toContain("Soft reset send failed");
    vi.restoreAllMocks();
  });

  it("refuses a reconnect with the plain reason", async () => {
    await expect(connect()).rejects.toEqual({ message: NOT_CONNECTING, suggestions: [] });
    expect(posted()).toEqual([]);
    expect(texts()).toContain(NOT_CONNECTING);
    expect(texts().some((t) => t.startsWith("Connection failed"))).toBe(false);
    // The connection that is up is left as it is.
    expectLink(1);
  });

  it("posts STOP in the same task, and notes that the dialog was open", async () => {
    handlers.serial_stop = () => confirmed([">M3S100:ok", "STOP: reset confirmed"]);
    const done = machineConnection.emergencyStop();
    expect(posted()).toEqual(["serial_stop"]);
    await done;
    expect(useStore.getState().stopOutcome).toMatchObject({
      phase: "confirmed",
      underDialog: true,
    });
    expect(ledger.outputMayBeOn()).toBe(true);
    expect(ledger.blockingOpen()).toBe(true);

    ledger.blockingEnd();
    const quiet = () => !ledger.outputMayBeOn();
    expect(ledger.tryBeginBlocking(quiet)).toBe(false);
    await laserOff();
    expect(ledger.tryBeginBlocking(quiet)).toBe(true);
  });
});

describe("a dialog opened while disconnected", () => {
  it("is not joined by a late auto-connect", async () => {
    await machineConnection.disconnect();
    const ports = deferred<unknown[]>();
    handlers.list_serial_ports = () => ports.promise;
    const auto = machineConnection.autoConnect();
    expect(openDialog()).toBe(true);
    mockInvoke.mockClear();
    ports.resolve([PORT]);
    expect(await auto).toBe(false);
    expect(posted()).toEqual([]);
    expect(texts()).toContain(AUTO_SKIPPED);
    expect(ledger.blockingOpen()).toBe(true);

    ledger.blockingEnd();
    await connect();
    expect(posted()).toContain("serial_connect");
  });

  it("control: a failed connect says nothing about a dialog", async () => {
    await machineConnection.disconnect();
    handlers.serial_connect = () => Promise.reject("port busy");
    expect(await machineConnection.autoConnect()).toBe(false);
    expect(texts()).not.toContain(AUTO_SKIPPED);
    expect(texts()).toContain("Connection failed: port busy");
  });
});

// ── idle evidence ───────────────────────────────────────────────────────────

describe("an idle report counts only if nothing moved since it was asked for", () => {
  beforeEach(async () => {
    await laserOff();
  });

  it("control: a fresh Idle with nothing in flight", async () => {
    expect(ledger.idleProven()).toBe(false);
    await machineConnection.pollStatus();
    expect(ledger.idleProven()).toBe(true);
  });

  it("not one asked for while a jog's send was held", async () => {
    const jog = deferred();
    handlers.serial_send = () => jog.promise;
    const sent = send("$J=G21 G91 X1.000 F1000");
    const answer = deferred();
    let asked: Args = {};
    handlers.serial_get_status = (a) => {
      asked = a;
      return answer.promise;
    };
    const poll = machineConnection.pollStatus();
    jog.resolve(ok({ conn }));
    await sent;
    answer.resolve(report(asked));
    await poll;
    expect(ledger.idleProven()).toBe(false);

    handlers.serial_get_status = (a) => report(a);
    await machineConnection.pollStatus();
    expect(ledger.idleProven()).toBe(true);
  });

  it("not a Run report", async () => {
    handlers.serial_get_status = (a) => report(a, "run");
    await machineConnection.pollStatus();
    expect(ledger.idleProven()).toBe(false);
  });

  it("not a report the store refused as old", async () => {
    await machineConnection.pollStatus();
    handlers.serial_get_status = (a) => report(a, "idle", 1);
    await machineConnection.pollStatus();
    expect(ledger.idleProven()).toBe(false);
  });
});

// ── commanded output ────────────────────────────────────────────────────────

describe("commanded output through the real modules", () => {
  it("is on after a connect, until an M5 is acknowledged", async () => {
    expect(ledger.outputMayBeOn()).toBe(true);
    await laserOff();
  });

  async function fire(m5: () => unknown): Promise<void> {
    await send("M3 S10");
    await send("G4 P0.5");
    const usual = handlers.serial_send;
    handlers.serial_send = m5;
    await send("M5");
    handlers.serial_send = usual;
  }

  it("Fire answered ok three times ends off", async () => {
    await fire(() => ok({ conn }));
    expect(ledger.outputMayBeOn()).toBe(false);
  });

  it.each<[string, () => unknown]>([
    ["error:9", () => ok({ conn }, ["error:9"])],
    ["a rejection", () => Promise.reject("disconnected: gone")],
  ])("Fire whose M5 gets %s stays on", async (_name, m5) => {
    await fire(m5);
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("Fire's M5 overlapped by a console line stays on", async () => {
    await send("M3 S10");
    const m5 = deferred();
    const usual = handlers.serial_send;
    handlers.serial_send = () => m5.promise;
    const off = send("M5");
    handlers.serial_send = usual;
    await send("$G");
    m5.resolve(ok({ conn }));
    await off;
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("a disguised M3 after an M5 is on", async () => {
    await send("G1 S100");
    await laserOff();
    await send("M(x)3");
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("homing runs the startup blocks, so output is on until the next clean M5", async () => {
    await laserOff();
    handlers.serial_send = (a) => ok(a, a.command === "$H" ? [">M3S100:ok", "ok"] : ["ok"]);
    await send("$H");
    expect(ledger.outputMayBeOn()).toBe(true);
    await laserOff();
  });

  it("disconnect sends the stop reset first while output may be on", async () => {
    await send("M3 S100");
    mockInvoke.mockClear();
    await machineConnection.disconnect();
    expect(posted()).toEqual(["serial_stop", "serial_disconnect"]);
    // The reset went out, so native is not asked for a second one.
    expect(mockInvoke.mock.calls[1][1]).toEqual({ jobActive: false });
    expect(texts()).toContain("Emergency stop initiated");
    expect(ledger.outputMayBeOn()).toBe(true);
    await connect();
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("disconnect with output off and the machine idle sends no stop", async () => {
    await laserOff();
    mockInvoke.mockClear();
    await machineConnection.disconnect();
    expect(posted()).toEqual(["serial_disconnect"]);
    expect(mockInvoke.mock.calls[0][1]).toEqual({ jobActive: false });
  });

  it.each<[string, () => unknown, boolean]>([
    ["confirmed", () => confirmed(), false],
    [
      "sent but unconfirmed",
      () => ({ outcome: "submittedUnconfirmed", epoch: 1, messages: [] }),
      false,
    ],
    [
      "not sent",
      () => ({ outcome: "submissionFailed", epoch: 1, error: "no port", messages: [] }),
      true,
    ],
    ["rejected", () => Promise.reject("ipc closed"), true],
  ])("native runs its own stop only if ours did not go out: %s", async (_name, reply, native) => {
    handlers.serial_stop = reply;
    mockInvoke.mockClear();
    await machineConnection.disconnect();
    expect(posted()).toEqual(["serial_stop", "serial_disconnect"]);
    expect(mockInvoke.mock.calls[1][1]).toEqual({ jobActive: native });
  });

  it.each<[string, () => unknown, boolean]>([
    ["confirmed", () => confirmed(), false],
    [
      "not sent",
      () => ({ outcome: "submissionFailed", epoch: 1, error: "no port", messages: [] }),
      true,
    ],
    ["rejected", () => Promise.reject("ipc closed"), true],
  ])("mid-job too, one reset goes out: ours %s", async (_name, reply, native) => {
    useStore.setState({ jobRunning: true });
    handlers.serial_stop = reply;
    mockInvoke.mockClear();
    await machineConnection.disconnect();
    expect(posted()).toEqual(["serial_stop", "serial_disconnect"]);
    expect(mockInvoke.mock.calls[1][1]).toEqual({ jobActive: native });
  });

  it("a second disconnect has no connection to stop", async () => {
    await machineConnection.disconnect();
    mockInvoke.mockClear();
    await machineConnection.disconnect();
    expect(posted()).toEqual(["serial_disconnect"]);
  });

  it("a confirmed stop on its own leaves output on", async () => {
    await laserOff();
    handlers.serial_stop = () => confirmed();
    await machineConnection.emergencyStop();
    expect(useStore.getState().stopOutcome?.phase).toBe("confirmed");
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  const PROGRAM = "M4 S0\nG1 X1 F1000 S100\nG1 X2 S100\nM5";

  it("a per-line job whose footer M5 is acknowledged ends off", async () => {
    const session = (await beginJobSession("Job"))!;
    useStore.setState({ jobRunning: true });
    const run = streamJob(PROGRAM, { label: "Job", session });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await run).endState).toBe("complete");
    expect(ledger.outputMayBeOn()).toBe(false);
  });

  it("the same job stopped mid-stream stays on until a console M5", async () => {
    const session = (await beginJobSession("Job"))!;
    useStore.setState({ jobRunning: true });
    const line = deferred();
    const usual = handlers.serial_send;
    handlers.serial_send = (a) => (a.command === "G1 X2 S100" ? line.promise : usual(a));
    const run = streamJob(PROGRAM, { label: "Job", session });
    await flush();
    useStore.setState({ jobRunning: false });
    await machineConnection.emergencyStop();
    line.resolve({ responses: [], drained: [], connId: conn });
    await vi.advanceTimersByTimeAsync(1000);
    await run;
    expect(ledger.outputMayBeOn()).toBe(true);
    await laserOff();
  });
});

describe("the last send failure", () => {
  it("is readable as soon as send answers error:disconnected", async () => {
    handlers.serial_send = () => Promise.reject("disconnected: port closed");
    expect(await send("$G")).toEqual(["error:disconnected"]);
    expect(getLastSendFailure()).toBe("Send failed: disconnected: port closed");
  });
});

// ── old work never touches a newer connection ───────────────────────────────

/** Every later call of `cmd` waits for the test. */
function hold(cmd: string) {
  const held: ReturnType<typeof deferred>[] = [];
  handlers[cmd] = () => {
    const d = deferred();
    held.push(d);
    return d.promise;
  };
  return held;
}

const count = (cmd: string) => posted().filter((c) => c === cmd).length;
const connected = () => useStore.getState().machineConnected;
const opened = (connId: number) => ({ banner: BANNER, connId });

function expectLink(connId: number): void {
  expect(_testConnId()).toBe(connId);
  expect(connected()).toBe(true);
}

describe("an old disconnect never resets or closes a newer connection", () => {
  it("waiting on a silent controller, with the new connect finished", async () => {
    const stops = hold("serial_stop");
    const old = machineConnection.disconnect();
    await connect();
    mockInvoke.mockClear();
    stops[0].resolve({ outcome: "submittedUnconfirmed", epoch: 1, messages: [] });
    await old;
    expect(posted()).toEqual([]);
    expectLink(2);
    await vi.advanceTimersByTimeAsync(250);
    expect(posted()).toContain("serial_get_status");
  });

  it("waiting on a silent controller, with the new connect still unanswered", async () => {
    const stops = hold("serial_stop");
    const opens = hold("serial_connect");
    const old = machineConnection.disconnect();
    const next = connect();
    expect(count("serial_connect")).toBe(1);
    mockInvoke.mockClear();
    stops[0].resolve({ outcome: "submittedUnconfirmed", epoch: 1, messages: [] });
    await old;
    expect(posted()).toEqual([]);
    opens[0].resolve(opened(2));
    await next;
    expectLink(2);
    expect(count("serial_disconnect")).toBe(0);
    expect(count("serial_stop")).toBe(0);
  });

  it("a connect that replaces a live one does not keep its confirmed bed", async () => {
    useStore.getState().setWorkspaceVerified(true);
    await connect();
    expect(useStore.getState().workspaceVerified).toBe(false);
  });

  it("pressed twice, it closes once", async () => {
    const stops = hold("serial_stop");
    mockInvoke.mockClear();
    const first = machineConnection.disconnect();
    const second = machineConnection.disconnect();
    stops[0].resolve(confirmed());
    stops[1].resolve(confirmed());
    await Promise.all([first, second]);
    expect(count("serial_disconnect")).toBe(1);
    expect(connected()).toBe(false);
  });

  it("a connect waits for the lost link's close, which stops nothing", async () => {
    handlers.serial_get_status = () => Promise.reject("gone");
    const closes = hold("serial_disconnect");
    mockInvoke.mockClear();
    for (let i = 0; i < 3; i++) await machineConnection.pollStatus();
    expect(connected()).toBe(false);
    expect(count("serial_disconnect")).toBe(1);
    expect(mockInvoke.mock.calls[3][1]).toEqual({ jobActive: false });

    handlers.serial_get_status = (a) => report(a);
    const next = connect();
    await flush();
    expect(count("serial_connect")).toBe(0);
    closes[0].resolve(undefined);
    await next;
    expectLink(2);
    expect(count("serial_stop")).toBe(0);
    expect(count("serial_disconnect")).toBe(1);
  });

  it("poll failures left over from before a new connect do not close it", async () => {
    const polls = hold("serial_get_status");
    for (let i = 0; i < 3; i++) void machineConnection.pollStatus();
    const opens = hold("serial_connect");
    const next = connect();
    mockInvoke.mockClear();
    for (const poll of polls) poll.reject("gone");
    await flush();
    expect(count("serial_disconnect")).toBe(0);
    expect(connected()).toBe(true);
    handlers.serial_get_status = (a) => report(a);
    opens[0].resolve(opened(2));
    await next;
    expectLink(2);
  });

  it.each(["perLine", "buffered"])(
    "a %s job that lost its port stops once and closes plainly",
    async (mode) => {
      const run = await loseThePort(mode);
      run.stops[0].resolve({ outcome: "submissionFailed", epoch: 1, messages: [] });
      await run.done;
      expect(count("serial_stop")).toBe(1);
      expect(count("serial_disconnect")).toBe(1);
      const close = mockInvoke.mock.calls.find((c) => c[0] === "serial_disconnect");
      expect(close?.[1]).toEqual({ jobActive: false });
    }
  );

  it.each(["perLine", "buffered"])(
    "a %s job's clean-up leaves a connection made while its stop waited",
    async (mode) => {
      const run = await loseThePort(mode);
      await connect();
      mockInvoke.mockClear();
      run.stops[0].resolve({ outcome: "submittedUnconfirmed", epoch: 1, messages: [] });
      await run.done;
      expect(count("serial_stop")).toBe(0);
      expect(count("serial_disconnect")).toBe(0);
      expectLink(2);
    }
  );

  it.each(["perLine", "buffered"])(
    "a %s job's lost port, then a reconnect that fails: nothing old is left",
    async (mode) => {
      const run = await loseThePort(mode);
      useStore.getState().setGrblLaserMode(true);
      useStore.getState().setWorkspaceVerified(true);
      handlers.serial_connect = () => Promise.reject("port busy");
      await expect(connect()).rejects.toMatchObject({ message: "Port is busy or in use" });
      const s = useStore.getState();
      expect([s.machineConnected, s.machineState, s.grblLaserMode, s.workspaceVerified]).toEqual([
        false,
        "disconnected",
        false,
        false,
      ]);
      expect(_testConnId()).toBe(0);
      run.stops[0].resolve({ outcome: "submittedUnconfirmed", epoch: 1, messages: [] });
      await run.done;
      expect(count("serial_disconnect")).toBe(0);
    }
  );

  /** A job whose port fails, left waiting on the stop it sends for that. */
  async function loseThePort(mode: string) {
    localStorage.setItem("streamingMode", mode);
    const session = (await beginJobSession("Job"))!;
    useStore.setState({ jobRunning: true });
    const usual = handlers.serial_send;
    handlers.serial_send = (a) =>
      a.jobEpoch != null ? Promise.reject("disconnected: gone") : usual(a);
    handlers.serial_stream_job = () => "disconnected: gone";
    const stops = hold("serial_stop");
    mockInvoke.mockClear();
    const done = streamJob("G1 X1 F100 S0", { label: "Job", session });
    await flush();
    expect(count("serial_stop")).toBe(1);
    return { done, stops };
  }
});

describe("a connect overtaken by a Disconnect", () => {
  beforeEach(async () => {
    await machineConnection.disconnect();
  });

  it("while the port is opening: closes what it opened and goes no further", async () => {
    const opens = hold("serial_connect");
    mockInvoke.mockClear();
    const first = connect();
    await machineConnection.disconnect();
    opens[0].resolve(opened(2));
    await first;
    expect(posted()).toEqual(["serial_connect", "serial_disconnect", "serial_disconnect"]);
    expect(connected()).toBe(false);
    expect(_testConnId()).toBe(0);
  });

  it("a second Connect does not join it, and waits for its close", async () => {
    const opens = hold("serial_connect");
    mockInvoke.mockClear();
    const first = connect();
    await machineConnection.disconnect();
    const second = connect();
    expect(count("serial_connect")).toBe(1);
    opens[0].resolve(opened(2));
    await first;
    await flush();
    expect(posted()).toEqual([
      "serial_connect",
      "serial_disconnect",
      "serial_disconnect",
      "serial_connect",
    ]);
    // The first one ending does not let a third race the second.
    const third = connect();
    expect(count("serial_connect")).toBe(2);
    opens[1].resolve(opened(3));
    await Promise.all([second, third]);
    expectLink(3);
  });

  it("while it waits for an old close: never opens", async () => {
    await connect();
    const closes = hold("serial_disconnect");
    const closing = machineConnection.disconnect();
    await flush();
    mockInvoke.mockClear();
    const next = connect();
    const again = machineConnection.disconnect();
    for (const close of closes) close.resolve(undefined);
    await Promise.all([closing, again, next]);
    expect(count("serial_connect")).toBe(0);
    expect(connected()).toBe(false);
  });

  it("while it reads the settings: asks and says nothing more", async () => {
    const usual = handlers.serial_send;
    const reads: ReturnType<typeof deferred>[] = [];
    handlers.serial_send = (a) => {
      if (a.command !== "$$") return usual(a);
      const d = deferred();
      reads.push(d);
      return d.promise;
    };
    const first = connect();
    await flush();
    expect(connected()).toBe(true);
    await machineConnection.disconnect();
    mockInvoke.mockClear();
    reads[0].resolve(ok({ conn }, ["ok"]));
    await first;
    expect(posted()).toEqual([]);
    expect(texts().some((t) => t.startsWith("Machine settings unverified"))).toBe(false);
  });

  it("while it asks for the state: says nothing more", async () => {
    const polls = hold("serial_get_status");
    const first = connect();
    await flush();
    await machineConnection.disconnect();
    mockInvoke.mockClear();
    polls[0].reject("gone");
    await first;
    expect(posted()).toEqual([]);
    expect(texts().some((t) => t.startsWith("GRBL laser mode ($32) is disabled"))).toBe(false);
  });
});

// ── calls that never answer, or answer late ─────────────────────────────────

const WAITING = "Waiting for the last connection to close.";
const STUCK =
  "The laser didn't let go of the last connection. Unplug its USB cable, plug it back in, then press Connect.";
const notice = () => getLinkNotice()?.message ?? null;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Everything but the status polls, which go on while a link is up. */
const sent = () => posted().filter((c) => c !== "serial_get_status");

/** A lost link whose close is not answered: what Connect then meets. */
async function lostWithItsCloseHeld() {
  handlers.serial_get_status = () => Promise.reject("gone");
  const closes = hold("serial_disconnect");
  for (let i = 0; i < 3; i++) await machineConnection.pollStatus();
  handlers.serial_get_status = (a) => report(a);
  mockInvoke.mockClear();
  return closes;
}

describe("reconnect behind a close that does not answer", () => {
  it("says it is waiting, gives up at the limit, posts nothing, and starts afresh", async () => {
    const closes = await lostWithItsCloseHeld();
    const press = connect().catch((e: unknown) => e);
    expect(notice()).toBe(WAITING);
    expect(texts()).toContain(WAITING);
    await wait(LINK_LIMIT_MS - 1);
    expect(notice()).toBe(WAITING);
    await wait(1);
    expect(await press).toEqual({ message: STUCK, suggestions: [] });
    expect(texts()).toContain(STUCK);
    expect(notice()).toBeNull();
    await wait(600_000);
    expect(posted()).toEqual([]);

    const again = connect().catch((e: unknown) => e);
    expect(notice()).toBe(WAITING);
    await wait(LINK_LIMIT_MS);
    expect(await again).toEqual({ message: STUCK, suggestions: [] });
    expect(posted()).toEqual([]);
    closes[0].resolve(undefined);
  });

  it("a late answer opens nothing, resets nothing and changes nothing", async () => {
    const closes = await lostWithItsCloseHeld();
    const press = connect().catch((e: unknown) => e);
    await wait(LINK_LIMIT_MS);
    await press;
    const state = () => {
      const s = useStore.getState();
      return [s.machineConnected, s.machineState, s.jobRunning, s.grblLaserMode, _testConnId()];
    };
    const before = state();
    closes[0].resolve(undefined);
    await flush();
    expect(posted()).toEqual([]);
    expect(state()).toEqual(before);

    await connect();
    expectLink(2);
  });

  it("an answer inside the limit lets the same press connect", async () => {
    const closes = await lostWithItsCloseHeld();
    const press = connect();
    await wait(LINK_LIMIT_MS - 1000);
    closes[0].resolve(undefined);
    await press;
    expectLink(2);
    expect(notice()).toBeNull();
  });

  it("behind an overtaken open, the waiting press gives up and never opens", async () => {
    await machineConnection.disconnect();
    const opens = hold("serial_connect");
    mockInvoke.mockClear();
    const first = connect();
    await machineConnection.disconnect();
    const second = connect().catch((e: unknown) => e);
    await wait(LINK_LIMIT_MS);
    expect(await second).toEqual({ message: STUCK, suggestions: [] });
    opens[0].resolve(opened(2));
    await first;
    await flush();
    expect(count("serial_connect")).toBe(1);
    expect(connected()).toBe(false);
  });

  it("shows both sentences in the panel's connection-error place", async () => {
    const closes = await lostWithItsCloseHeld();
    localStorage.clear(); // no auto-connect on mount
    const panel = render(createElement(MachinePanel));
    await act(async () => {});
    await act(async () => {
      fireEvent.click(panel.getByText("Connect"));
    });
    expect(panel.getByText(WAITING)).toBeTruthy();
    await act(async () => {
      await wait(LINK_LIMIT_MS);
    });
    expect(panel.getByText(STUCK)).toBeTruthy();
    expect(panel.queryByText(WAITING)).toBeNull();
    closes[0].resolve(undefined);
  });

  it("the clean-up's own close says nothing until Connect is pressed", async () => {
    const closes = await lostWithItsCloseHeld();
    await wait(600_000);
    expect(notice()).toBeNull();
    closes[0].resolve(undefined);
  });
});

describe("a connect that does not answer", () => {
  it("says so at the limit, is not cancelled, and still connects when it answers", async () => {
    await machineConnection.disconnect();
    const opens = hold("serial_connect");
    mockInvoke.mockClear();
    const press = connect();
    await wait(LINK_LIMIT_MS - 1);
    expect(notice()).toBeNull();
    await wait(1);
    expect(notice()).toBe(STUCK);
    expect(texts()).toContain(STUCK);
    await wait(600_000);
    const again = connect();
    expect(posted()).toEqual(["serial_connect"]);

    opens[0].resolve(opened(2));
    await Promise.all([press, again]);
    expectLink(2);
    expect(notice()).toBeNull();
  });
});

describe("the operator's Disconnect that does not answer", () => {
  it("says so at the limit, cancels nothing, and finishes when the close answers", async () => {
    await laserOff();
    const closes = hold("serial_disconnect");
    mockInvoke.mockClear();
    const done = machineConnection.disconnect();
    await wait(LINK_LIMIT_MS - 1);
    expect(notice()).toBeNull();
    await wait(1);
    expect(notice()).toBe(STUCK);
    await wait(600_000);
    expect(sent()).toEqual(["serial_disconnect"]);
    expect(connected()).toBe(true);

    closes[0].resolve(undefined);
    await done;
    expect(connected()).toBe(false);
    expect(notice()).toBeNull();
  });

  it("says so when its stop is what never answers, and goes on when it does", async () => {
    const stops = hold("serial_stop");
    mockInvoke.mockClear();
    const done = machineConnection.disconnect();
    await wait(LINK_LIMIT_MS);
    expect(notice()).toBe(STUCK);
    await wait(600_000);
    expect(sent()).toEqual(["serial_stop"]);

    stops[0].resolve(confirmed());
    await done;
    expect(sent()).toEqual(["serial_stop", "serial_disconnect"]);
    expect(connected()).toBe(false);
    expect(notice()).toBeNull();
  });
});

// ── a buffered program is not read ahead of its post ────────────────────────

describe("a 200,000-line buffered program", () => {
  /** How many lines were read before the post: every reading upper-cases. */
  async function readBeforePost(gcode: string): Promise<number> {
    const upper = String.prototype.toUpperCase;
    let calls = 0;
    let atPost = -1;
    handlers.serial_stream_job = () => {
      atPost = calls;
      return "complete";
    };
    String.prototype.toUpperCase = function (this: string) {
      calls++;
      return upper.call(this);
    };
    try {
      await ledger.invokeMachine("serial_stream_job", { gcode, jobEpoch: 7 });
    } finally {
      String.prototype.toUpperCase = upper;
    }
    return atPost;
  }

  const body = "G1 X1 Y1 S100\n".repeat(200_000);

  it("ending in M5 is read at its end only, and clears when it completes", async () => {
    await laserOff();
    const read = await readBeforePost(`M4 S0\n${body}M5\nG0 X0 Y0\n`);
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(10);
    expect(ledger.outputMayBeOn()).toBe(false);
  });

  it("with no spindle word near its end stops looking, and stays on", async () => {
    await laserOff();
    const read = await readBeforePost(`M5\n${body}`);
    expect(read).toBeLessThanOrEqual(PROGRAM_TAIL_LINES);
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("counts as maybe on from the post, whatever it says", async () => {
    await laserOff();
    const stream = deferred<string>();
    handlers.serial_stream_job = () => stream.promise;
    const run = ledger.invokeMachine("serial_stream_job", { gcode: "G0 X0", jobEpoch: 7 });
    expect(ledger.outputMayBeOn()).toBe(true);
    stream.resolve("cancelled");
    await run;
  });
});

// ── the installed bridge ────────────────────────────────────────────────────

const FIXTURE = readFileSync(
  join(process.cwd(), "src/lib/machine/__tests__/fixtures/tauri-ipc-2.10.2.js"),
  "utf8"
);

/** The two scripts in their own window, whose `fetch` is the ledger's wrapper
 *  around `net.transport` and whose `postMessage` answers with `reply`. */
function bridge(reply: (cmd: string, payload: Args) => unknown) {
  let id = 0;
  const posts: string[] = [];
  const sandbox: Record<string, any> = {
    console: { warn: () => {}, log: () => {}, error: () => {} },
    Headers,
    setTimeout,
    crypto: {
      getRandomValues: (out: Uint32Array) => {
        out[0] = ++id;
        return out;
      },
    },
    fetch: (url: string, init: RequestInit) => window.fetch(url, init),
  };
  sandbox.window = sandbox;
  const internals: Record<string, any> = {};
  sandbox.__TAURI_INTERNALS__ = internals;
  // ipc.js, for the brownfield pattern: straight to postMessage.
  internals.ipc = (message: unknown) => internals.postMessage(message);
  sandbox.ipc = {
    postMessage: (data: string) => {
      const message = JSON.parse(data);
      posts.push(message.cmd);
      void Promise.resolve(reply(message.cmd, message.payload)).then((value) =>
        internals.runCallback(message.callback, value)
      );
    },
  };
  runInNewContext(FIXTURE, sandbox);
  return {
    posts,
    invoke: (cmd: string, args?: Args) => internals.invoke(cmd, args) as Promise<unknown>,
  };
}

function response(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    headers: { "Tauri-Response": "ok", "content-type": "application/json" },
  });
}

const cmdOf = (url: string) => decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));

describe("the installed bridge (tauri 2.10.2)", () => {
  // Reading a response body needs the real event loop.
  beforeEach(() => {
    vi.useRealTimers();
  });

  const answer = (cmd: string) => (cmd === "serial_stop" ? confirmed() : ok({ conn }, ["ok"]));

  /** `firstExecution` is native still running the first copy: the bridge only
   *  learns that its fetch or its body failed, then sends the command again. */
  async function acrossAFallback(firstExecution: () => Promise<Response>): Promise<void> {
    const link = bridge(answer);
    const fetched: string[] = [];
    net.transport = (url) => {
      fetched.push(cmdOf(url));
      return firstExecution();
    };
    mockInvoke.mockImplementation(link.invoke);

    expect(await send("M3 S100")).toEqual(["ok"]);
    // One command, two sends: the promise settled on the second.
    expect(fetched).toEqual(["serial_send"]);
    expect(link.posts).toEqual(["serial_send"]);
    expect(ledger.bridgeFallbackSeen()).toBe(true);

    await send("M5");
    expect(ledger.outputMayBeOn()).toBe(true);
    await machineConnection.emergencyStop();
    expect(useStore.getState().stopOutcome?.phase).toBe("uncertain");
    expect(ledger.tryBeginBlocking(() => !stop.stopBlocksDialogs())).toBe(false);
  }

  it("a fetch that rejects after the command reached native", async () => {
    await acrossAFallback(() => Promise.reject(new TypeError("Load failed")));
  });

  it("a response body that rejects", async () => {
    await acrossAFallback(() => {
      const broken = response({});
      Object.defineProperty(broken, "json", {
        configurable: true,
        writable: true,
        value: () => Promise.reject(new TypeError("body lost")),
      });
      return Promise.resolve(broken);
    });
  });

  it("control: with no fallback, M3 then a clean M5 ends off", async () => {
    const link = bridge(answer);
    net.transport = (url) => Promise.resolve(response(answer(cmdOf(url))));
    mockInvoke.mockImplementation(link.invoke);
    await send("M3 S100");
    expect(ledger.outputMayBeOn()).toBe(true);
    await send("M5");
    expect(ledger.outputMayBeOn()).toBe(false);
    expect(ledger.bridgeFallbackSeen()).toBe(false);
    expect(link.posts).toEqual([]);
  });

  it("is the version this was read against; a Tauri upgrade reopens it", () => {
    const lock = readFileSync(join(process.cwd(), "src-tauri/Cargo.lock"), "utf8");
    expect(lock).toMatch(/name = "tauri"\nversion = "2\.10\.2"\n/);
    const api = readFileSync(
      join(process.cwd(), "node_modules/@tauri-apps/api/package.json"),
      "utf8"
    );
    expect(JSON.parse(api).version).toBe("2.10.1");

    const sources = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "registry/src");
    if (!existsSync(sources)) return;
    const scripts = readdirSync(sources)
      .map((index) => join(sources, index, "tauri-2.10.2/scripts"))
      .find(existsSync);
    if (!scripts) return;

    const read = (name: string) => readFileSync(join(scripts, name), "utf8");
    const json = (value: string) => `JSON.parse('${JSON.stringify(value)}')`;
    const fill = (name: string, values: Record<string, string>) =>
      Object.entries(values).reduce(
        (text, [slot, value]) => text.split(slot).join(value),
        read(name)
      );
    expect(FIXTURE).toContain(
      fill("core.js", {
        __TEMPLATE_os_name__: json("linux"),
        __TEMPLATE_protocol_scheme__: json("http"),
      })
    );
    expect(FIXTURE).toContain(
      fill("ipc-protocol.js", {
        __TEMPLATE_invoke_key__: json("kerf-test-invoke-key"),
        __RAW_process_ipc_message_fn__: read("process-ipc-message-fn.js"),
        __TEMPLATE_os_name__: json("linux"),
        __TEMPLATE_fetch_channel_data_command__: json("plugin:__TAURI_CHANNEL__|fetch"),
      })
    );
  });
});
