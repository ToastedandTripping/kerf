import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

/** The "original" fetch the bridge watch wraps at module load. */
const net = vi.hoisted(() => {
  const fetch = vi.fn();
  window.fetch = fetch as unknown as typeof window.fetch;
  return { fetch };
});

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import * as ledger from "../activityLedger";
import * as stop from "../stopOutcome";
import { classifyProgram, isClearingLine, isEnergizingLine, normalizeGrblLine } from "../grblLine";
import { PERMIT_REFUSED_PREFIX } from "../connection";
import { consumeStatusOutcome, resetStatusConsumer } from "../machineStatus";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

const BANNER = "Grbl 1.1h ['$' for help]";
const OK = { responses: ["ok"], drained: [], connId: 1 };

const BRIDGE_TEXT =
  "Kerf's link to its machine engine switched to a fallback path, so it can no longer tell which commands have finished. Until you restart Kerf, STOP results show as unconfirmed, and you shouldn't open or save files while connected. Stop the machine first, then restart.";

type Args = Record<string, unknown>;

function defaultInvoke(cmd: string): Promise<unknown> {
  if (cmd === "serial_connect") return Promise.resolve({ banner: BANNER, connId: 1 });
  if (cmd === "serial_stream_job") return Promise.resolve("complete");
  return Promise.resolve(OK);
}

const connect = () => ledger.invokeMachine("serial_connect", { portName: "p", baudRate: 115200 });

const send = (command: string, reply: unknown = OK) => {
  mockInvoke.mockImplementationOnce(() => Promise.resolve(reply));
  return ledger.invokeMachine("serial_send", { command, conn: 1 });
};

const stream = (gcode: string, result = "complete") => {
  mockInvoke.mockImplementationOnce(() => Promise.resolve(result));
  return ledger.invokeMachine("serial_stream_job", { gcode, jobEpoch: 7 });
};

const sendByte = (byte: number) => ledger.invokeMachine("serial_send_byte", { conn: 1, byte });

function held() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function holdSend(command: string) {
  const reply = held();
  mockInvoke.mockImplementationOnce(() => reply.promise);
  const done = ledger.invokeMachine("serial_send", { command, conn: 1 });
  return {
    async settle(value: unknown = OK): Promise<void> {
      reply.resolve(value);
      await done;
    },
  };
}

function stopAndRelease(): void {
  ledger.stopReserve();
  ledger.stopRelease(0);
}

/** A connected ledger whose commanded output is off. */
async function laserOff(): Promise<void> {
  await connect();
  await send("M5");
  expect(ledger.outputMayBeOn()).toBe(false);
}

function acceptSnapshot(): void {
  consumeStatusOutcome({
    status: "<Idle>",
    events: [],
    kind: "report",
    snapshot: {
      epoch: 1,
      seq: 1,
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

const CONFIRMED: stop.StopResultWire = {
  outcome: "confirmed",
  epochBefore: 1,
  epochAfter: 2,
  messages: ["STOP: reset confirmed"],
};

/** `emergencyStop` as the plan wires it in B1b. B1a leaves `connection.ts`
 *  untouched, so this stands in for it. */
async function wiredStop(): Promise<void> {
  const reply = invoke<stop.StopResultWire>("serial_stop");
  ledger.stopReserve();
  const attempt = stop.beginStopAttempt(1);
  try {
    stop.settleStopAttempt(attempt, 1, 1, await reply);
  } finally {
    ledger.stopRelease(attempt);
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(defaultInvoke);
  useStore.setState({ consoleLines: [] });
  ledger._testResetLedger();
  resetStatusConsumer();
  stop._testResetStopOutcome();
});

describe("state at load", () => {
  it("counts output as on", async () => {
    const saved = window.fetch;
    vi.resetModules();
    const fresh = await import("../activityLedger");
    expect(fresh.outputMayBeOn()).toBe(true);
    expect(fresh.bridgeFallbackSeen()).toBe(false);
    window.fetch = saved;
  });

  it("fails closed when there is no fetch to watch", async () => {
    const saved = window.fetch;
    window.fetch = undefined as unknown as typeof window.fetch;
    vi.resetModules();
    const fresh = await import("../activityLedger");
    expect(fresh.bridgeFallbackSeen()).toBe(true);
    window.fetch = saved;
  });
});

describe("the set", () => {
  it("posts in the same task as the call", async () => {
    const done = ledger.invokeMachine("serial_send", { command: "G0 X0", conn: 1 });
    expect(mockInvoke).toHaveBeenCalledWith("serial_send", { command: "G0 X0", conn: 1 });
    await done;
  });

  it("passes no argument object when the command has none", async () => {
    await ledger.invokeMachine("serial_job_begin");
    expect(mockInvoke.mock.calls).toEqual([["serial_job_begin"]]);
  });

  it("holds a record from reservation until the reply", async () => {
    const before = ledger.activityGeneration();
    const line = holdSend("G0 X0");
    expect(ledger.inFlightEmpty()).toBe(false);
    expect(ledger.activityGeneration()).toBe(before + 1);
    await line.settle();
    expect(ledger.inFlightEmpty()).toBe(true);
    expect(ledger.activityGeneration()).toBe(before + 2);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("ipc"))],
    [
      "throws",
      () => {
        throw new Error("ipc");
      },
    ],
  ])("releases the record when the invoke %s", async (_name, impl) => {
    mockInvoke.mockImplementationOnce(impl);
    const before = ledger.activityGeneration();
    await expect(
      ledger.invokeMachine("serial_send", { command: "G0 X0", conn: 1 })
    ).rejects.toThrow("ipc");
    expect(ledger.inFlightEmpty()).toBe(true);
    expect(ledger.activityGeneration()).toBe(before + 2);
  });

  it("releases one stop record per release, whatever the attempt id", () => {
    ledger.stopReserve();
    ledger.stopReserve();
    ledger.stopRelease(0);
    expect(ledger.inFlightEmpty()).toBe(false);
    ledger.stopRelease(0);
    expect(ledger.inFlightEmpty()).toBe(true);
  });

  it.each<[string, ledger.LedgerCommand, Args | undefined, number]>([
    ["a job line", "serial_send", { command: "G1 X1", conn: 1, jobEpoch: 7 }, 0],
    ["a jog", "serial_send", { command: "$j=G91 X1 F100", conn: 1 }, 0],
    ["a job begin", "serial_job_begin", undefined, 0],
    ["a console line", "serial_send", { command: "G0 X0", conn: 1 }, 1],
    ["a byte", "serial_send_byte", { conn: 1, byte: 0x21 }, 1],
    ["a stream", "serial_stream_job", { gcode: "G0 X0", jobEpoch: 7 }, 1],
    ["a connect", "serial_connect", { portName: "p", baudRate: 115200 }, 1],
    ["a disconnect", "serial_disconnect", { jobActive: false }, 1],
    ["an abort", "serial_abort_job", undefined, 1],
  ])("counts %s as fenced or not", async (_name, cmd, args, unfenced) => {
    const done = ledger.invokeMachine(cmd, args);
    expect(ledger.unfencedInFlight()).toBe(unfenced);
    await done;
  });
});

describe("idle evidence", () => {
  it("needs an idle report", () => {
    expect(ledger.idleProven()).toBe(false);
    ledger.noteStatusReport(ledger.activityGeneration(), false);
    expect(ledger.idleProven()).toBe(false);
    ledger.noteStatusReport(ledger.activityGeneration(), true);
    expect(ledger.idleProven()).toBe(true);
  });

  it("is lost at the next reservation", async () => {
    ledger.noteStatusReport(ledger.activityGeneration(), true);
    const line = holdSend("G0 X0");
    expect(ledger.idleProven()).toBe(false);
    await line.settle();
    expect(ledger.idleProven()).toBe(false);
  });

  it("is not given by a report dispatched before the last settlement", async () => {
    const line = holdSend("G0 X0");
    const genAtDispatch = ledger.activityGeneration();
    ledger.noteStatusReport(genAtDispatch, true);
    expect(ledger.idleProven()).toBe(false);
    await line.settle();
    ledger.noteStatusReport(genAtDispatch, true);
    expect(ledger.idleProven()).toBe(false);
  });
});

describe("blocking surfaces", () => {
  const open = () => expect(ledger.tryBeginBlocking(() => true)).toBe(true);

  it("refuses to begin with a request in the set", async () => {
    const line = holdSend("G0 X0");
    expect(ledger.tryBeginBlocking(() => true)).toBe(false);
    await line.settle();
    open();
  });

  it("refuses when the predicate is false or throws", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(ledger.tryBeginBlocking(() => false)).toBe(false);
    expect(
      ledger.tryBeginBlocking(() => {
        throw new Error("unknown");
      })
    ).toBe(false);
    expect(ledger.blockingOpen()).toBe(false);
    logged.mockRestore();
  });

  it("allows only one at a time", () => {
    open();
    expect(ledger.tryBeginBlocking(() => true)).toBe(false);
    ledger.blockingEnd();
    open();
  });

  it.each<[string, ledger.LedgerCommand, Args | undefined]>([
    ["a connect", "serial_connect", { portName: "p", baudRate: 115200 }],
    ["an abort", "serial_abort_job", undefined],
    ["a job begin", "serial_job_begin", undefined],
    ["a stream", "serial_stream_job", { gcode: "G0 X0", jobEpoch: 7 }],
    ["a soft reset", "serial_send_byte", { conn: 1, byte: 0x18 }],
    ["a resume", "serial_send_byte", { conn: 1, byte: 0x7e }],
    ["$H", "serial_send", { command: "$H", conn: 1 }],
    ["$C", "serial_send", { command: "$C", conn: 1 }],
    ["$RST=$", "serial_send", { command: "$RST=$", conn: 1 }],
    ["$N0=G0", "serial_send", { command: "$N0=G0", conn: 1 }],
    ["$SLP", "serial_send", { command: "$SLP", conn: 1 }],
    ["a move", "serial_send", { command: "G0 X0", conn: 1 }],
  ])("refuses %s while one is open, posting nothing", async (_name, cmd, args) => {
    open();
    const before = ledger.reservationCount();
    const refusal = await ledger.invokeMachine(cmd, args).catch((e: unknown) => e);
    expect(refusal).toBe(
      "refused: blocking-dialog: A file dialog is open. Close it before starting a job, moving the machine or connecting."
    );
    expect(String(refusal).startsWith(PERMIT_REFUSED_PREFIX)).toBe(true);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(ledger.reservationCount()).toBe(before);
  });

  it.each([0x85, 0x21, 0x3f])("lets byte %i through", async (byte) => {
    open();
    await sendByte(byte);
    expect(mockInvoke).toHaveBeenCalledWith("serial_send_byte", { conn: 1, byte });
  });

  it("lets disconnect and STOP through", async () => {
    open();
    await ledger.invokeMachine("serial_disconnect", { jobActive: false });
    expect(mockInvoke).toHaveBeenCalledWith("serial_disconnect", { jobActive: false });
    ledger.stopReserve();
    expect(ledger.inFlightEmpty()).toBe(false);
  });
});

describe("the clean M5", () => {
  it("clears after an M3 that had settled", async () => {
    await connect();
    await send("M3 S100");
    expect(ledger.outputMayBeOn()).toBe(true);
    await send("M5");
    expect(ledger.outputMayBeOn()).toBe(false);
  });

  it.each([
    ["the M5 first", true],
    ["the M3 first", false],
  ])("does not clear an M5 overlapping an M3 (%s settles)", async (_name, m5First) => {
    await laserOff();
    const m3 = holdSend("M3 S100");
    const m5 = holdSend("M5");
    if (m5First) {
      await m5.settle();
      await m3.settle();
    } else {
      await m3.settle();
      await m5.settle();
    }
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("is dropped by any later reservation", async () => {
    await connect();
    const m5 = holdSend("M5");
    await send("G0 X0");
    await m5.settle();
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("is not reached by a STOP pressed with an M3 pending", async () => {
    await laserOff();
    const m3 = holdSend("M3 S100");
    stopAndRelease();
    await m3.settle();
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("a confirmed reset never clears", async () => {
    await laserOff();
    acceptSnapshot();
    await wiredStopWith(CONFIRMED);
    expect(useStore.getState().stopOutcome?.phase).toBe("confirmed");
    expect(ledger.outputMayBeOn()).toBe(true);
    await send("M5");
    expect(ledger.outputMayBeOn()).toBe(false);
  });

  async function wiredStopWith(reply: stop.StopResultWire): Promise<void> {
    mockInvoke.mockImplementationOnce(() => Promise.resolve(reply));
    await wiredStop();
  }

  it.each<[string, unknown]>([
    ["error:9", { ...OK, responses: ["error:9"] }],
    ["no ok at all", { ...OK, responses: [] }],
    ["an error beside the ok", { ...OK, responses: ["error:9", "ok"] }],
    ["an ALARM beside the ok", { ...OK, responses: ["ALARM:1", "ok"] }],
    ["a drained ALARM", { ...OK, drained: ["ALARM:1"] }],
    ["a refusal", { ...OK, responses: ["refused: not-admitted: stopped"] }],
    ["error:disconnected", { ...OK, responses: ["error:disconnected"] }],
    ["another connection's ok", { ...OK, connId: 2 }],
    ["a malformed reply", undefined],
  ])("does not clear on %s", async (_name, reply) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await connect();
    mockInvoke.mockImplementationOnce(() => Promise.resolve(reply));
    await ledger.invokeMachine("serial_send", { command: "M5", conn: 1 });
    expect(ledger.outputMayBeOn()).toBe(true);
    logged.mockRestore();
  });

  it("does not clear on a rejection", async () => {
    await connect();
    mockInvoke.mockImplementationOnce(() => Promise.reject(new Error("timeout")));
    await expect(ledger.invokeMachine("serial_send", { command: "M5", conn: 1 })).rejects.toThrow(
      "timeout"
    );
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("does not clear with no connection known", async () => {
    await send("M5");
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("a connect never clears, with or without a banner", async () => {
    await laserOff();
    await connect();
    expect(ledger.outputMayBeOn()).toBe(true);
    await send("M5");
    mockInvoke.mockImplementationOnce(() => Promise.resolve({ banner: "", connId: 1 }));
    await connect();
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("a stream ending M5 clears only when it completes", async () => {
    await connect();
    await stream("M3 S100\nG1 X1\nM5", "cancelled");
    expect(ledger.outputMayBeOn()).toBe(true);
    await stream("M3 S100\nG1 X1\nM5");
    expect(ledger.outputMayBeOn()).toBe(false);
  });

  it.each([
    ["with a $H line", "$H\nM3 S100\nM5"],
    ["ending M3", "M5\nM3 S100"],
  ])("a stream %s does not clear", async (_name, gcode) => {
    await connect();
    await stream(gcode);
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("an abort turns output on, because it resets the controller", async () => {
    await laserOff();
    await ledger.invokeMachine("serial_abort_job");
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("a disconnect never clears", async () => {
    await connect();
    await ledger.invokeMachine("serial_disconnect", { jobActive: false });
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("a disconnect drops a pending M5", async () => {
    await connect();
    const m5 = holdSend("M5");
    await ledger.invokeMachine("serial_disconnect", { jobActive: false });
    await m5.settle();
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it.each([["M(x)3"], ["M/3"], ["M ( x ) 3"], ["m/3"], ["M(note)4"], ["M+3"], ["M+4"]])(
    "reads the disguised %s as on",
    async (disguised) => {
      await laserOff();
      await send("G1 S100");
      expect(ledger.outputMayBeOn()).toBe(true);
      await send("M5");
      await send(disguised);
      expect(ledger.outputMayBeOn()).toBe(true);
    }
  );

  it.each(["$H", "$h", "$C", "$RST=$", "$N0=M3S100", "$N0=G0", "$N1=G1S50", "$SLP"])(
    "%s is a startup or reset trigger",
    async (line) => {
      await laserOff();
      await send(line);
      expect(ledger.outputMayBeOn()).toBe(true);
    }
  );

  it.each(["$X", "$N", "$$", "$I", "$J=G21G90X1F100"])("%s leaves output off", async (line) => {
    await laserOff();
    await send(line);
    expect(ledger.outputMayBeOn()).toBe(false);
  });

  it.each([
    [0x18, true],
    [0x7e, true],
    [0x9e, true],
    [0x85, false],
    [0x21, false],
    [0x3f, false],
  ])("byte %i turns output on: %s", async (byte, on) => {
    await laserOff();
    await sendByte(byte);
    expect(ledger.outputMayBeOn()).toBe(on);
  });
});

describe("check mode: after `$C` an ok proves nothing", () => {
  /** `$C`, then an M5 the controller acknowledges. */
  async function m5IsIgnored(): Promise<void> {
    await send("M5");
    expect(ledger.outputMayBeOn()).toBe(true);
  }

  async function m5Clears(): Promise<void> {
    expect(ledger.outputMayBeOn()).toBe(true);
    await send("M5");
    expect(ledger.outputMayBeOn()).toBe(false);
  }

  async function enterCheckMode(): Promise<void> {
    await laserOff();
    await send("M3 S100");
    await send("$C");
  }

  async function stopAnswering(reply: unknown): Promise<void> {
    acceptSnapshot();
    mockInvoke.mockImplementationOnce(() => Promise.resolve(reply));
    await wiredStop();
  }

  it("no M5 clears, and a second `$C` does not lift the block", async () => {
    await enterCheckMode();
    await m5IsIgnored();
    await send("$C");
    await m5IsIgnored();
  });

  it.each([
    ["refused by the controller", () => Promise.resolve({ ...OK, responses: ["error:8"] })],
    ["never answered", () => Promise.reject(new Error("timeout"))],
  ])("a `$C` %s blocks too", async (_name, reply) => {
    await laserOff();
    mockInvoke.mockImplementationOnce(reply);
    await ledger.invokeMachine("serial_send", { command: "$C", conn: 1 }).catch(() => {});
    await m5IsIgnored();
  });

  it("a stream with a `$C` line blocks too", async () => {
    await laserOff();
    await stream("$C\nG0 X1");
    await m5IsIgnored();
  });

  it("a completed stream does not clear either", async () => {
    await enterCheckMode();
    await stream("M3 S100\nM5");
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("a soft reset lifts the block", async () => {
    await enterCheckMode();
    await sendByte(0x18);
    await m5Clears();
  });

  it("a soft reset that was not written does not", async () => {
    await enterCheckMode();
    mockInvoke.mockImplementationOnce(() => Promise.reject(new Error("write")));
    await expect(sendByte(0x18)).rejects.toThrow("write");
    await m5IsIgnored();
  });

  it("a soft reset sent with the `$C` unanswered does not", async () => {
    await laserOff();
    const check = holdSend("$C");
    await sendByte(0x18);
    await check.settle();
    await m5IsIgnored();
  });

  it("a `$C` sent with the soft reset unanswered keeps the block", async () => {
    await enterCheckMode();
    const reset = held();
    mockInvoke.mockImplementationOnce(() => reset.promise);
    const done = sendByte(0x18);
    await send("$C");
    reset.resolve(undefined);
    await done;
    await m5IsIgnored();
  });

  it("a new connection lifts the block", async () => {
    await enterCheckMode();
    await connect();
    await m5Clears();
  });

  it("a confirmed STOP lifts the block", async () => {
    await enterCheckMode();
    await stopAnswering(CONFIRMED);
    await m5Clears();
  });

  it.each([
    ["unconfirmed", { outcome: "submittedUnconfirmed", epoch: 1, messages: [] }],
    ["failed", { outcome: "submissionFailed", epoch: 1, error: "x", messages: [] }],
  ])("an %s STOP does not", async (_name, reply) => {
    await enterCheckMode();
    await stopAnswering(reply);
    await m5IsIgnored();
  });

  it("a STOP joined by a second one does not, since either may report an older reset", async () => {
    await enterCheckMode();
    acceptSnapshot();
    const first = held();
    mockInvoke.mockImplementationOnce(() => first.promise);
    const a = wiredStop();
    await stopAnswering(CONFIRMED);
    first.resolve(CONFIRMED);
    await a;
    await m5IsIgnored();
  });
});

describe("STOP during an admission", () => {
  it("refuses the line, so the stop is the only post", async () => {
    await connect();
    acceptSnapshot();
    mockInvoke.mockClear();
    const reply = held();
    mockInvoke.mockImplementationOnce(() => reply.promise);
    let stopped!: Promise<void>;
    ledger._testBetweenReserveAndPost(() => {
      ledger._testBetweenReserveAndPost(null);
      stopped = wiredStop();
    });

    await expect(
      ledger.invokeMachine("serial_send", { command: "G1 M3 S100", conn: 1 })
    ).rejects.toBe(
      "refused: stopped: STOP was pressed while Kerf was sending this, so it was not sent."
    );
    expect(mockInvoke.mock.calls.map((c) => c[0])).toEqual(["serial_stop"]);
    expect(ledger.tryBeginBlocking(() => true)).toBe(false);

    reply.resolve(CONFIRMED);
    await stopped;
    expect(ledger.inFlightEmpty()).toBe(true);
    expect(useStore.getState().stopOutcome?.phase).toBe("uncertain");
    expect(ledger.outputMayBeOn()).toBe(true);
    expect(ledger.tryBeginBlocking(() => !stop.stopBlocksDialogs())).toBe(false);
  });

  it("a STOP from the display notice runs after the command was posted", async () => {
    await connect();
    acceptSnapshot();
    mockInvoke.mockImplementationOnce(() => Promise.resolve(CONFIRMED));
    await wiredStop();
    expect(useStore.getState().stopOutcome?.phase).toBe("confirmed");

    mockInvoke.mockClear();
    const line = held();
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "serial_stop" ? Promise.resolve({ ...CONFIRMED, epochAfter: 3 }) : line.promise
    );
    let stopped: Promise<void> | undefined;
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (prev.stopOutcome && !s.stopOutcome) stopped = wiredStop();
    });
    const sent = ledger.invokeMachine("serial_send", { command: "G0 X0", conn: 1 });
    await flush();
    unsubscribe();
    expect(mockInvoke.mock.calls.map((c) => c[0])).toEqual(["serial_send", "serial_stop"]);

    line.resolve(OK);
    await sent;
    await stopped;
    expect(useStore.getState().stopOutcome?.phase).toBe("uncertain");
  });
});

describe("the bridge watch", () => {
  const banner = () => document.getElementById("kerf-stop-failsafe");

  async function fallBack(url = "ipc://localhost/serial_send"): Promise<void> {
    net.fetch.mockImplementationOnce(() => Promise.reject(new Error("fetch failed")));
    await expect(window.fetch(url)).rejects.toThrow("fetch failed");
  }

  it.each([
    "ipc://localhost/serial_send",
    "http://ipc.localhost/serial_send",
    "https://ipc.localhost/serial_send",
  ])("sees a rejected fetch to %s", async (url) => {
    await fallBack(url);
    expect(ledger.bridgeFallbackSeen()).toBe(true);
  });

  it("does not throw where fetch itself would only reject", async () => {
    net.fetch.mockImplementationOnce(() => Promise.reject(new TypeError("bad input")));
    await expect(window.fetch(undefined as unknown as string)).rejects.toThrow("bad input");
  });

  it("ignores a rejected fetch elsewhere", async () => {
    await fallBack("https://example.com/ipc://localhost/");
    expect(ledger.bridgeFallbackSeen()).toBe(false);
  });

  it.each(["json", "text", "arrayBuffer"] as const)(
    "sees a response whose %s() rejects, and re-throws",
    async (name) => {
      const body = () => Promise.reject(new Error("body failed"));
      const response = { json: body, text: body, arrayBuffer: body } as unknown as Response;
      net.fetch.mockImplementationOnce(() => Promise.resolve(response));
      const got = await window.fetch("ipc://localhost/serial_send");
      expect(ledger.bridgeFallbackSeen()).toBe(false);
      await expect(got[name]()).rejects.toThrow("body failed");
      expect(ledger.bridgeFallbackSeen()).toBe(true);
    }
  );

  it("leaves a readable response alone", async () => {
    const response = { json: () => Promise.resolve(1) } as unknown as Response;
    net.fetch.mockImplementationOnce(() => Promise.resolve(response));
    const got = await window.fetch("ipc://localhost/serial_send");
    await expect(got.json()).resolves.toBe(1);
    expect(ledger.bridgeFallbackSeen()).toBe(false);
  });

  it("after a fallback nothing clears, confirms or opens a dialog", async () => {
    await connect();
    acceptSnapshot();
    await fallBack();
    expect(banner()?.textContent).toBe(BRIDGE_TEXT);
    expect(useStore.getState().consoleLines.map((l) => l.text)).toContain(BRIDGE_TEXT);

    await send("M5");
    expect(ledger.outputMayBeOn()).toBe(true);
    mockInvoke.mockImplementationOnce(() => Promise.resolve(CONFIRMED));
    await wiredStop();
    expect(useStore.getState().stopOutcome?.phase).toBe("uncertain");
    expect(stop.stopBlocksDialogs()).toBe(true);

    stop.stopConnectionStarted(2);
    expect(banner()?.textContent).toBe(BRIDGE_TEXT);
    expect(stop.stopBlocksDialogs()).toBe(true);
  });

  it("a fallback while an M5 is pending keeps output on", async () => {
    await connect();
    const m5 = holdSend("M5");
    await fallBack();
    await m5.settle();
    expect(ledger.outputMayBeOn()).toBe(true);
  });

  it("a fallback takes back a Stopped line already shown", async () => {
    await connect();
    acceptSnapshot();
    mockInvoke.mockImplementationOnce(() => Promise.resolve(CONFIRMED));
    await wiredStop();
    expect(useStore.getState().stopOutcome?.phase).toBe("confirmed");
    await fallBack();
    expect(useStore.getState().stopOutcome?.phase).toBe("uncertain");
  });
});

describe("one grammar, the controller's", () => {
  it.each([
    ["g1 x10 f100", "G1X10F100"],
    ["M3 (comment) S100", "M3S100"],
    ["M(x)3", "M3"],
    ["M5 (unclosed M3", "M5"],
    ["M5 ; M3", "M5"],
    ["(a;b) M5", "M5"],
    ["M/3", "M3"],
    ["\tm\u0000 5\r\n", "M5"],
    ["(a(b)c)M5", "C)M5"],
    ["$n0=g0", "$N0=G0"],
  ])("normalizes %j", (line, expected) => {
    expect(normalizeGrblLine(line)).toBe(expected);
  });

  it("matches the copy connection.ts still holds", () => {
    const read = (name: string) =>
      readFileSync(join(process.cwd(), "src/lib/machine", name), "utf8");
    const fn = /function normalizeGrblLine\(cmd: string\): string \{[\s\S]*?\n\}/;
    const connection = read("connection.ts");
    const copy = read("grblLine.ts").match(fn)?.[0];
    expect(copy).toBeDefined();
    const original = connection.match(fn)?.[0];
    // Once connection.ts imports it (B1b), there is no second copy to compare.
    if (original === undefined) expect(connection).toContain('from "./grblLine"');
    else expect(original).toBe(copy);
  });

  it.each([
    "M3 S100",
    "m 3 s 50",
    "M03",
    "M4",
    "G1 X10 S200",
    "S300",
    "(M3)",
    "G1 X1 SNaN",
    "M(x)3",
    "M/3",
    "M+3",
    "M+4",
    "m + 03",
    "(M+3)",
  ])("%j is on", (line) => {
    expect(isEnergizingLine(line)).toBe(true);
  });

  it.each(["M30", "$J=G21 G90 X1 F100", "G0 X0", "M5", "S0", "M5 ; laser off at layer seam"])(
    "%j is not on",
    (line) => {
      expect(isEnergizingLine(line)).toBe(false);
    }
  );

  it.each(["M5", "M05", "N10 M5", "m 5 ; laser off", "M5 (off)", "M/5"])("%j clears", (line) => {
    expect(isClearingLine(line)).toBe(true);
  });

  it.each(["M5 S0", "M5 M3", "G1 M5", "M5 (M3)", "M+5", "M+05"])("%j does not clear", (line) => {
    expect(isClearingLine(line)).toBe(false);
  });

  it.each<[string, boolean, boolean]>([
    ["G0 X0\r\nG1 X1", false, false],
    ["M4 S10\rM5\nG0 X0", true, false],
    ["M4 S10\r\nM5\r\n", true, false],
    ["M5\n$H", false, false],
    ["$H\nM3 S1\nM5", false, false],
    ["M5\nM+3", false, false],
    ["M3 S10\nM+5", false, false],
    ["M3 M5", true, false],
    ["M5 M3", false, false],
    ["$C\nM5", false, true],
    ["M5 ; costs $5", true, false],
  ])("reads the program %j", (text, clears, check) => {
    expect(classifyProgram(text)).toEqual({ clears, check });
  });
});
