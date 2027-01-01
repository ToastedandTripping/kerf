/**
 * Homing as the first act of a job (B1a). Every test drives the real job stream,
 * session, connection and status consumer; only the IPC is a rig. The rig answers
 * as native does: a busy status carries the last snapshot, a lost port rejects.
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
import { _testResetLedger } from "../activityLedger";
import { canStartJob, type JobGate } from "../canStartJob";
import { machineConnection } from "../connection";
import {
  _testResetHoming,
  getHomingNotice,
  getLastHoming,
  homeBeforeJob,
  homingNeed,
  subscribeHomingNotice,
  type HomeOutcome,
} from "../homeBeforeJob";
import { _testResetJobSession, beginJobSession, jobSessionBusy } from "../jobSession";
import { pauseJob, streamJob, type StreamJobResult } from "../jobStream";
import { _testResetJobEvidence } from "../lastSentLine";
import { resetStatusConsumer, type GrblSnapshot } from "../machineStatus";
import { operatorStop } from "../operatorStop";
import { _testResetStopOutcome } from "../stopOutcome";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

/** No line here is one that homing sends. */
const PROGRAM = ["G21", "G0 X5 Y5", "G1 X9 S100"];
const HOMING = ["M5", "$H"];
const MODES = ["perLine", "buffered"];
const JOB_ID = 7;
const BANNER = "Grbl 1.1h ['$' for help]";
const LOST = "disconnected: device gone";
const NOT_ADMITTED = "refused: not-admitted: session not active (phase=unknown)";
const JOB_LOCKED = "refused: job-locked: the machine is locked";

type Args = Record<string, unknown>;
type Reply = string[] | { responses: string[]; drained: string[] };

let calls: { cmd: string; args: Args }[];
/** What the machine answers to a line that is not simply "ok". */
let answers: Map<string, () => Reply | Promise<Reply>>;
let machine: { state: unknown; homed: boolean; homing?: string; homeWorks: boolean };
/** Replaces the status answer. */
let onStatus: (() => unknown) | null;
let runningAtStop: boolean[];
let seq = 0;
let cleanups: (() => void)[];

function report(state: unknown, trust: Args = {}) {
  seq++;
  const word = String(state);
  const raw = `<${word[0].toUpperCase()}${word.slice(1)}|MPos:0.000,0.000,0.000|FS:0,0>`;
  return {
    status: raw,
    events: [] as string[],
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
      units: "Mm",
      raw,
      unknownFields: [],
      unitsMm: true,
      motionPending: false,
      ...trust,
    },
  };
}

/** Native answers a busy poll with the last snapshot it holds. */
const busyWithHomed = () => ({
  ...report("idle", { homed: true, homing: "on" }),
  status: "",
  kind: "busy",
});
const noAnswer = () => ({ status: "", events: [], kind: "noResponse", snapshot: null });
/** Native calls a frame that lost its end a report, and attaches the last snapshot. */
const cutOffWithHomed = () => ({
  ...report("idle", { homed: true, homing: "on" }),
  status: "<Idle|MPos:0.000,0.0",
});

/** Every line that reached the wire, in order, in either mode. */
const wire = () =>
  calls.flatMap(({ cmd, args }) => {
    if (cmd === "serial_send") return [String(args.command)];
    if (cmd === "serial_stream_job") return String(args.gcode).split("\n");
    return [];
  });
const count = (cmd: string) => calls.filter((c) => c.cmd === cmd).length;
const texts = () => useStore.getState().consoleLines.map((l) => l.text);
const tick = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
const throws = (raw: string) => () => {
  throw raw;
};
const gateOk = (): JobGate => ({ ok: true });

/** Hold the answer to `line` until the returned function is called. */
function hold(line: string): (reply: Reply) => void {
  let release!: (reply: Reply) => void;
  const held = new Promise<Reply>((resolve) => {
    release = resolve;
  });
  answers.set(line, () => held);
  return release;
}

/** Keep the store saying "homed", whatever the reports say. */
function storeSaysHomed(): void {
  useStore.setState({ trustHomed: true });
  cleanups.push(
    useStore.subscribe((s) => {
      if (!s.trustHomed) useStore.setState({ trustHomed: true });
    })
  );
}

/** Start a job as a door does. `end` stays null while it is going. */
async function start(mode: string, regate: (() => JobGate) | null = gateOk) {
  localStorage.setItem("streamingMode", mode);
  const session = (await beginJobSession("Job"))!;
  useStore.setState({ jobRunning: true });
  const job: { end: StreamJobResult | null } = { end: null };
  void streamJob(PROGRAM.join("\n"), {
    label: "Job",
    session,
    ...(regate ? { homeFirst: { regate } } : {}),
  }).then((r) => {
    job.end = r;
  });
  await tick();
  return job;
}

/** The homing alone, for its outcome. */
async function decide(regate: () => JobGate = gateOk) {
  const session = (await beginJobSession("Job"))!;
  useStore.setState({ jobRunning: true });
  const got: { outcome: HomeOutcome | null } = { outcome: null };
  void homeBeforeJob(session, regate).then((o) => {
    got.outcome = o;
  });
  await tick();
  return got;
}

/** Nothing of the program went out, and the job is over. */
function expectNothingStarted(): void {
  expect(count("serial_stream_job")).toBe(0);
  expect(wire().filter((line) => PROGRAM.includes(line))).toEqual([]);
  expect(calls.filter((c) => c.cmd === "serial_job_end").map((c) => c.args)).toEqual([
    { jobId: JOB_ID },
  ]);
  expect(jobSessionBusy()).toBe(false);
  expect(useStore.getState().jobRunning).toBe(false);
  expect(getHomingNotice()).toBeNull();
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  _testResetJobSession();
  _testResetLedger();
  _testResetStopOutcome();
  _testResetJobEvidence();
  _testResetHoming();
  resetStatusConsumer();
  calls = [];
  answers = new Map();
  machine = { state: "idle", homed: false, homing: "on", homeWorks: true };
  onStatus = null;
  runningAtStop = [];
  seq = 0;
  cleanups = [];
  useStore.setState({
    consoleLines: [],
    machineConnected: true,
    machineState: "idle",
    statusStale: false,
    jobRunning: false,
    jobProgress: 0,
    grblLaserMode: true,
    powerScaleUnread: false,
    workspaceVerified: true,
    workspaceWidth: 400,
    workspaceHeight: 400,
    originTop: false,
    workCoordOffset: { x: 0, y: 0 },
    trustHomed: false,
    trustUnitsMm: true,
    motionPending: false,
    gcodeResult: { moves: [{ x: 5, y: 5 }] } as never,
    gcodeStale: false,
  });
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args: Args = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "serial_job_begin":
        return JOB_ID;
      case "serial_send": {
        const line = String(args.command);
        const reply = (await answers.get(line)?.()) ?? ["ok"];
        const outcome = Array.isArray(reply) ? { responses: reply, drained: [] } : reply;
        if (line === "$H" && machine.homeWorks && outcome.responses.includes("ok")) {
          machine.homed = true;
          machine.state = "idle";
        }
        return outcome;
      }
      case "serial_stream_job":
        return "complete";
      case "serial_get_status":
        if (onStatus) return onStatus();
        return report(machine.state, { homed: machine.homed, homing: machine.homing });
      case "serial_stop":
        runningAtStop.push(useStore.getState().jobRunning);
        return { outcome: "confirmed", epochBefore: 1, epochAfter: 2, messages: [] };
      case "serial_connect":
        return { banner: BANNER, connId: 2 };
      default:
        return undefined;
    }
  });
});

afterEach(async () => {
  for (const clean of cleanups) clean();
  // Ends the poll of a connection that a test opened.
  await machineConnection.disconnect();
  vi.useRealTimers();
});

describe("homingNeed", () => {
  const need = (trust: Args) => homingNeed(report("idle", trust).snapshot as never as GrblSnapshot);

  it.each<[Args, string]>([
    [{ homed: true, homing: "on" }, "none"],
    [{ homed: true }, "none"],
    [{ homed: false, homing: "off" }, "none"],
    [{ homed: false, homing: "on" }, "home"],
    [{ homing: "on" }, "home"],
    [{ homed: false, homing: "unread" }, "unread"],
    [{ homed: false }, "unread"],
    [{}, "unread"],
  ])("%j gives %s", (trust, expected) => {
    expect(need(trust)).toBe(expected);
  });

  it("does not look at the store", () => {
    storeSaysHomed();
    expect(need({ homed: false, homing: "on" })).toBe("home");
  });
});

describe("H1: laser-off, home, then the program", () => {
  it.each(MODES)("unhomed: M5, $H and the program, in that order (%s)", async (mode) => {
    const job = await start(mode);
    expect(wire()).toEqual([...HOMING, ...PROGRAM]);
    expect(job.end).toEqual({ endState: "complete", portDisconnected: false });
    expect(count("serial_stop")).toBe(0);
  });

  it.each(MODES)("M5 and $H carry the job's number (%s)", async (mode) => {
    await start(mode);
    const homing = calls.filter((c) => HOMING.includes(String(c.args.command)));
    expect(homing.map((c) => c.args)).toEqual([
      { command: "M5", conn: 0, jobEpoch: JOB_ID },
      { command: "$H", conn: 0, jobEpoch: JOB_ID },
    ]);
  });

  it.each(MODES)("each step waits for the one before it (%s)", async (mode) => {
    const answerOff = hold("M5");
    const answerHome = hold("$H");
    machine.homeWorks = false;
    await start(mode);
    expect(wire()).toEqual(["M5"]);
    answerOff(["ok"]);
    await tick();
    expect(wire()).toEqual(HOMING);
    // The ok alone starts nothing: a report has to say homed.
    answerHome(["ok"]);
    await tick();
    expect(wire()).toEqual(HOMING);
    machine.homed = true;
    await tick();
    expect(wire()).toEqual([...HOMING, ...PROGRAM]);
  });

  it.each(
    MODES.flatMap((mode) => [
      [mode, "homed", { homed: true, homing: "on" }] as const,
      [mode, "homing off", { homed: false, homing: "off" }] as const,
    ])
  )("%s, %s: the program alone, same bytes as with no homeFirst", async (mode, _name, state) => {
    const writes = () =>
      calls
        .filter((c) => c.cmd === "serial_send" || c.cmd === "serial_stream_job")
        .map(({ cmd, args }) => ({ cmd, args: { ...args, channel: null } }));
    Object.assign(machine, state);
    await start(mode, null);
    const plain = writes();
    calls = [];
    const job = await start(mode);
    expect(writes()).toEqual(plain);
    expect(wire()).toEqual(PROGRAM);
    expect(job.end?.endState).toBe("complete");
  });
});

const lost = throws(LOST);
type Case = [
  name: string,
  answer: () => Reply,
  outcome: HomeOutcome,
  endState: StreamJobResult["endState"],
];

/** H2 for `$H`, and H10 for `M5` while the machine reports Idle. */
const BAD_ANSWERS: Case[] = [
  ["ALARM:8", () => ["ALARM:8"], "alarm", "alarm"],
  ["error:5", () => ["error:5"], "refused", "error"],
  ["error:9", () => ["error:9"], "refused", "error"],
  ["nothing", () => [], "stopped", "cancelled"],
  ["a banner", () => [BANNER], "stopped", "cancelled"],
  ["a lost port", lost, "noAnswer", "error"],
  ["a refusal", throws(NOT_ADMITTED), "stopped", "cancelled"],
  ["a lock native will not home out of", throws(JOB_LOCKED), "locked", "alarm"],
  ["a line that is no answer", () => ["[MSG:Homing]"], "notReady", "error"],
];

describe.each([
  ["H2", "$H", HOMING],
  ["H10", "M5", ["M5"]],
])("%s: a bad answer to %s", (_name, line, sent) => {
  it.each(BAD_ANSWERS)("%s has its own outcome", async (_n, answer, outcome) => {
    answers.set(line, answer);
    expect((await decide()).outcome).toBe(outcome);
    expect(wire()).toEqual(sent);
  });

  it.each(MODES.flatMap((mode) => BAD_ANSWERS.map((c) => [mode, ...c] as const)))(
    "%s, %s: no program line, and the job is over",
    async (mode, _n, answer, outcome, endState) => {
      answers.set(line, answer);
      const job = await start(mode);
      expect(job.end).toEqual({ endState, portDisconnected: outcome === "noAnswer" });
      expect(wire()).toEqual(sent);
      expectNothingStarted();
      // The doors say why. The stream adds no words of its own.
      expect(texts().filter((t) => t.startsWith("Job"))).toEqual([]);
    }
  );
});

describe("H10: M5 in an alarm lock", () => {
  it.each(MODES)("error:9 while the report said Alarm: $H goes out (%s)", async (mode) => {
    machine.state = "alarm";
    answers.set("M5", () => ["error:9"]);
    const job = await start(mode);
    expect(wire()).toEqual([...HOMING, ...PROGRAM]);
    expect(job.end?.endState).toBe("complete");
  });

  it("any other error in the lock still ends it", async () => {
    machine.state = "alarm";
    answers.set("M5", () => ["error:5"]);
    expect((await decide()).outcome).toBe("refused");
    expect(wire()).toEqual(["M5"]);
  });

  it("error:9 to $H is never accepted", async () => {
    machine.state = "alarm";
    answers.set("$H", () => ["error:9"]);
    expect((await decide()).outcome).toBe("refused");
  });

  it.each(MODES)("STOP while M5 waits: stopped, and no $H (%s)", async (mode) => {
    const answer = hold("M5");
    const job = await start(mode);
    void operatorStop();
    await tick();
    answer(["ok"]);
    await tick();
    expect(job.end?.endState).toBe("cancelled");
    expect(wire()).toEqual(["M5"]);
    expect(count("serial_stop")).toBe(1);
    expectNothingStarted();
  });
});

describe("H3: STOP while $H waits", () => {
  const AFTER_STOP: [string, string[]][] = [
    ["a banner", [BANNER]],
    ["ALARM:6", ["ALARM:6"]],
    ["a plain ok", ["ok"]],
  ];

  it.each(MODES.flatMap((mode) => AFTER_STOP.map((c) => [mode, ...c] as const)))(
    "%s, answered by %s: one stop, and no status read after it",
    async (mode, _n, reply) => {
      const answer = hold("$H");
      const job = await start(mode);
      expect(wire()).toEqual(HOMING);
      void operatorStop();
      await tick();
      const reads = count("serial_get_status");
      answer(reply);
      await tick(6000);
      expect(job.end).toEqual({ endState: "cancelled", portDisconnected: false });
      expect(count("serial_get_status")).toBe(reads);
      expect(count("serial_stop")).toBe(1);
      expect(wire()).toEqual(HOMING);
      expectNothingStarted();
    }
  );

  it.each(AFTER_STOP)("answered by %s: the outcome is stopped", async (_n, reply) => {
    const answer = hold("$H");
    const got = await decide();
    void operatorStop();
    await tick();
    answer(reply);
    await tick(6000);
    expect(got.outcome).toBe("stopped");
  });

  it("a stop that left the job flag up counts too", async () => {
    const answer = hold("$H");
    const got = await decide();
    void machineConnection.emergencyStop();
    await tick();
    expect(useStore.getState().jobRunning).toBe(true);
    const reads = count("serial_get_status");
    answer(["ok"]);
    await tick();
    expect(got.outcome).toBe("stopped");
    expect(count("serial_get_status")).toBe(reads);
  });

  it("STOP between two reports ends the wait with no further read", async () => {
    machine.homeWorks = false;
    const job = await start("perLine");
    void operatorStop();
    const reads = count("serial_get_status");
    await tick();
    expect(job.end?.endState).toBe("cancelled");
    expect(count("serial_get_status")).toBe(reads);
    expectNothingStarted();
  });

  it("an alarm that came in with a good answer ends the job as an alarm", async () => {
    answers.set("M5", () => ({ responses: ["ok"], drained: ["ALARM:1"] }));
    const job = await start("perLine");
    expect(job.end?.endState).toBe("alarm");
    expect(wire()).toEqual(["M5"]);
    expect(count("serial_stop")).toBe(0);
    expectNothingStarted();
  });

  // The alarm that locks the machine waits in the port when `$H` is tried, so native
  // hands it over beside its refusal.
  const lockedByAlarm = { responses: [JOB_LOCKED], drained: ["ALARM:1"] };

  it.each(MODES)("an alarm that came with job-locked: still locked (%s)", async (mode) => {
    answers.set("$H", () => lockedByAlarm);
    const job = await start(mode);
    expect(getLastHoming()).toEqual({ label: "Job", outcome: "locked", stoppedBy: null });
    expect(job.end).toEqual({ endState: "alarm", portDisconnected: false });
    expect(wire()).toEqual(HOMING);
    expect(count("serial_stop")).toBe(0);
    expect(texts()).toContain("ALARM:1");
    // The reason is said once, by the job.
    expect(texts().filter((t) => t.startsWith("The job was not started: "))).toHaveLength(1);
    expect(texts().filter((t) => t.startsWith("Not sent: "))).toEqual([]);
    expectNothingStarted();
  });

  it("the same answer after STOP is the person's stop, with one reset", async () => {
    const answer = hold("$H");
    await start("perLine");
    void operatorStop();
    await tick();
    answer(lockedByAlarm);
    await tick();
    expect(getLastHoming()).toEqual({ label: "Job", outcome: "stopped", stoppedBy: "person" });
    expect(count("serial_stop")).toBe(1);
    expectNothingStarted();
  });
});

describe("PAUSE and Disconnect during homing", () => {
  const ENDINGS: [string, () => Promise<void>, number][] = [
    ["PAUSE", () => pauseJob(), 0],
    ["Disconnect", () => machineConnection.disconnect(), 1],
  ];

  it.each(
    MODES.flatMap((mode) =>
      ENDINGS.flatMap((c) => HOMING.map((line) => [mode, c[0], line, c[1], c[2]] as const))
    )
  )("%s, %s while %s waits: one stop, and nothing more is sent", async (mode, ...rest) => {
    const [, line, end, disconnects] = rest;
    const answer = hold(line);
    const job = await start(mode);
    const sent = wire();
    expect(sent.slice(-1)[0]).toBe(line);
    void end();
    await tick();
    const reads = count("serial_get_status");
    answer(["ok"]);
    await tick(6000);
    expect(job.end).toEqual({ endState: "cancelled", portDisconnected: false });
    expect(getLastHoming()?.stoppedBy).toBe("person");
    expect(wire()).toEqual(sent);
    expect(count("serial_get_status")).toBe(reads);
    expect(count("serial_stop")).toBe(1);
    expect(count("serial_disconnect")).toBe(disconnects);
    expectNothingStarted();
  });
});

describe("the last homing: why the job was not started", () => {
  const last = (outcome: string, stoppedBy: string | null = null) => ({
    label: "Job",
    outcome,
    stoppedBy,
  });

  it.each(
    HOMING.flatMap((line) => BAD_ANSWERS.map(([name, ...c]) => [line, name, c[0], c[1]] as const))
  )("%s answered by %s", async (line, name, answer, outcome) => {
    answers.set(line, answer);
    await start("perLine");
    const cause = name === "a refusal" ? "other" : "restart";
    expect(getLastHoming()).toEqual(last(outcome, outcome === "stopped" ? cause : null));
  });

  it("a banner after STOP is the person's stop, not a restart", async () => {
    const answer = hold("$H");
    await start("perLine");
    void operatorStop();
    await tick();
    answer([BANNER]);
    await tick();
    expect(getLastHoming()).toEqual(last("stopped", "person"));
  });

  it("an alarm event is neither a person nor a restart", async () => {
    answers.set("M5", () => ({ responses: ["ok"], drained: ["ALARM:1"] }));
    await start("perLine");
    expect(getLastHoming()).toEqual(last("stopped", "other"));
  });

  it("is told to the subscribers, and goes when the next job starts", async () => {
    const seen: unknown[] = [];
    await start("perLine", () => ({ ok: false }));
    const first = getLastHoming();
    expect(first).toEqual(last("gate"));
    expect(getLastHoming()).toBe(first);
    cleanups.push(subscribeHomingNotice(() => seen.push(getLastHoming())));
    machine.homed = true;
    await start("perLine");
    expect(wire()).toEqual(PROGRAM);
    expect(getLastHoming()).toBeNull();
    expect(seen).toEqual([null]);
  });
});

describe("a fault inside Kerf never leaves the job open", () => {
  beforeEach(() => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => logged.mockRestore());
  });

  it.each(MODES)("a listener that throws stops no other, nor the job (%s)", async (mode) => {
    const seen: unknown[] = [];
    cleanups.push(subscribeHomingNotice(throws("listener")));
    cleanups.push(subscribeHomingNotice(() => seen.push(getHomingNotice())));
    const job = await start(mode);
    expect(seen).toEqual([{ label: "Job" }, null]);
    expect(wire()).toEqual([...HOMING, ...PROGRAM]);
    expect(job.end?.endState).toBe("complete");
  });

  const nothing = (() => undefined) as unknown as () => JobGate;
  /** Yes at the first look, `then` at the second. */
  const second = (then: () => JobGate) => {
    let n = 0;
    return () => (++n === 1 ? { ok: true } : then());
  };
  const BROKEN: [string, () => () => JobGate, string[]][] = [
    ["the first gate returns nothing", () => nothing, []],
    ["the first gate throws", () => throws("gate"), []],
    ["the second gate returns nothing", () => second(nothing), HOMING],
    ["the second gate throws", () => second(throws("gate")), HOMING],
  ];

  it.each(MODES.flatMap((mode) => BROKEN.map((c) => [mode, ...c] as const)))(
    "%s, %s: not started, no stop",
    async (mode, _n, gate, sent) => {
      const job = await start(mode, gate());
      expect(job.end).toEqual({ endState: "error", portDisconnected: false });
      expect(getLastHoming()?.outcome).toBe("gate");
      expect(texts()).toContain(
        "The job was not started: Kerf couldn't check the job, so nothing was started."
      );
      expect(wire()).toEqual(sent);
      expect(count("serial_stop")).toBe(0);
      expectNothingStarted();
    }
  );

  it.each(MODES)("anything else that throws: not started, no stop (%s)", async (mode) => {
    const send = vi.spyOn(machineConnection, "send").mockRejectedValue(new Error("fault"));
    cleanups.push(() => send.mockRestore());
    const job = await start(mode);
    expect(job.end).toEqual({ endState: "error", portDisconnected: false });
    expect(getLastHoming()?.outcome).toBe("notReady");
    expect(count("serial_stop")).toBe(0);
    expectNothingStarted();
  });

  it("a store listener that throws on a lost port costs neither the stop nor the end", async () => {
    let thrown = false;
    cleanups.push(
      useStore.subscribe((s) => {
        if (s.machineConnected || thrown) return;
        thrown = true;
        throw new Error("listener");
      })
    );
    answers.set("$H", lost);
    const job = await start("perLine");
    expect(thrown).toBe(true);
    expect(job.end).toEqual({ endState: "error", portDisconnected: true });
    expect(runningAtStop).toEqual([true]);
    expect(count("serial_disconnect")).toBe(1);
    expectNothingStarted();
  });
});

describe("H4: STOP inside the gate", () => {
  /** A gate that says yes, and is stopped in the middle of call `at`. */
  function stoppedAt(at: number): () => JobGate {
    let n = 0;
    return () => {
      n++;
      if (n === at) void operatorStop();
      return { ok: true };
    };
  }

  it("inside the second gate: stopped", async () => {
    expect((await decide(stoppedAt(2))).outcome).toBe("stopped");
  });

  it.each(MODES)("inside the second gate: the program is never posted (%s)", async (mode) => {
    const job = await start(mode, stoppedAt(2));
    expect(job.end?.endState).toBe("cancelled");
    expect(wire()).toEqual(HOMING);
    expect(texts()).not.toContain("Job cancelled");
    expectNothingStarted();
  });

  it.each(MODES)("the same on a machine that was homed already (%s)", async (mode) => {
    machine.homed = true;
    await start(mode, stoppedAt(2));
    expect(wire()).toEqual([]);
    expectNothingStarted();
  });

  it("inside the first gate: not even M5", async () => {
    expect((await decide(stoppedAt(1))).outcome).toBe("stopped");
    expect(wire()).toEqual([]);
  });
});

describe("H5: $H answered ok, and no report says homed and still", () => {
  const NEVER_READY: [string, () => unknown][] = [
    ["only busy answers, holding an old homed report", busyWithHomed],
    ["only cut-off frames, holding an old homed report", cutOffWithHomed],
    ["no answer", noAnswer],
    ["a report that says unhomed", () => report("idle", { homed: false, homing: "on" })],
    ["a report with no homed field", () => report("idle", { homing: "on" })],
    ["Alarm", () => report("alarm", { homed: true, homing: "on" })],
    ["still moving", () => report("run", { homed: true, homing: "on" })],
    ["a motion pending", () => report("idle", { homed: true, homing: "on", motionPending: true })],
    [
      "a motion field that is missing",
      () => report("idle", { homed: true, homing: "on", motionPending: undefined }),
    ],
  ];

  it.each(MODES.flatMap((mode) => NEVER_READY.map((c) => [mode, ...c] as const)))(
    "%s, %s: nothing is started, whatever the store says",
    async (mode, _n, status) => {
      storeSaysHomed();
      const answer = hold("$H");
      const job = await start(mode);
      onStatus = status;
      answer(["ok"]);
      await tick(4000);
      expect(job.end).toBeNull();
      await tick(2000);
      expect(job.end).toEqual({ endState: "error", portDisconnected: false });
      expect(wire()).toEqual(HOMING);
      expect(count("serial_stop")).toBe(0);
      expectNothingStarted();
    }
  );

  it.each(NEVER_READY)("%s: the outcome is notReady", async (_n, status) => {
    storeSaysHomed();
    const answer = hold("$H");
    const got = await decide();
    onStatus = status;
    answer(["ok"]);
    await tick(6000);
    expect(got.outcome).toBe("notReady");
  });
});

describe("H6: the gate is asked again after the homing", () => {
  const realGate = () => canStartJob({ ...useStore.getState(), jobRunning: false });
  const CHANGES: [string, () => void][] = [
    ["$30 is unread", () => useStore.setState({ grblLaserMode: false, powerScaleUnread: true })],
    ["the bed is unconfirmed", () => useStore.setState({ workspaceVerified: false })],
    ["the G-code is stale", () => useStore.setState({ gcodeStale: true })],
  ];

  it("control: with no change the real gate lets the job through", async () => {
    await start("perLine", realGate);
    expect(wire()).toEqual([...HOMING, ...PROGRAM]);
  });

  it.each(MODES.flatMap((mode) => CHANGES.map((c) => [mode, ...c] as const)))(
    "%s, %s during homing: no program line",
    async (mode, _n, change) => {
      const answer = hold("$H");
      const job = await start(mode, realGate);
      change();
      answer(["ok"]);
      await tick();
      expect(job.end?.endState).toBe("error");
      expect(wire()).toEqual(HOMING);
      expectNothingStarted();
    }
  );

  it.each(CHANGES)("%s during homing: the outcome is gate", async (_n, change) => {
    const answer = hold("$H");
    const got = await decide(realGate);
    change();
    answer(["ok"]);
    await tick();
    expect(got.outcome).toBe("gate");
  });

  it("a gate that refuses at the start: nothing moves", async () => {
    useStore.setState({ workspaceVerified: false });
    expect((await decide(realGate)).outcome).toBe("gate");
    expect(wire()).toEqual([]);
  });

  it("a second gate that would still home first: notReady", async () => {
    const stillHomes = () => ({ ok: true, homesFirst: true });
    expect((await decide(stillHomes)).outcome).toBe("notReady");
    expect(wire()).toEqual(HOMING);
  });

  it("a gate that throws refuses", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => logged.mockRestore());
    const broken = throws("broken") as () => JobGate;
    expect((await decide(broken)).outcome).toBe("gate");
    expect(wire()).toEqual([]);
  });
});

describe("H7: a new connection during homing", () => {
  async function reconnect(): Promise<void> {
    const connected = machineConnection.connect("/dev/ttyUSB1");
    await tick(0);
    await connected;
  }
  /** What this job put on the new link. Connecting reads the settings itself. */
  const onNewLink = () =>
    calls
      .filter((c) => c.args.conn === 2 && c.cmd !== "serial_get_status")
      .map((c) => c.args.command)
      .filter((command) => command !== "$$");

  it.each(MODES)("while $H waits: nothing is sent on the new link (%s)", async (mode) => {
    const answer = hold("$H");
    const job = await start(mode);
    await reconnect();
    machine.homed = true;
    answer(["ok"]);
    await tick(6000);
    expect(job.end).toEqual({ endState: "cancelled", portDisconnected: false });
    expect(onNewLink()).toEqual([]);
    expect(count("serial_stop")).toBe(0);
    expect(count("serial_disconnect")).toBe(0);
    // The old line's reply is dropped, which alone would read as a restart.
    expect(getLastHoming()?.stoppedBy).toBe("other");
    expectNothingStarted();
  });

  it.each(MODES)("while a report is awaited: its homed report is not ours (%s)", async (mode) => {
    machine.homeWorks = false;
    const job = await start(mode);
    expect(wire()).toEqual(HOMING);
    machine.homed = true;
    await reconnect();
    await tick(6000);
    expect(job.end?.endState).toBe("cancelled");
    expect(onNewLink()).toEqual([]);
    expect(count("serial_stop")).toBe(0);
    expectNothingStarted();
  });
});

describe("H8: the first report", () => {
  const NO_REPORT: [string, () => unknown][] = [
    ["no answer", noAnswer],
    ["only busy answers, holding an old homed report", busyWithHomed],
    ["only cut-off frames, holding an old homed report", cutOffWithHomed],
    ["a read that fails", throws("Write error: gone")],
  ];

  it.each(MODES.flatMap((mode) => NO_REPORT.map((c) => [mode, ...c] as const)))(
    "%s, %s, with the store saying homed: nothing is sent",
    async (mode, _n, status) => {
      storeSaysHomed();
      onStatus = status;
      const job = await start(mode);
      expect(job.end).toBeNull();
      await tick(1500);
      expect(job.end).toEqual({ endState: "error", portDisconnected: false });
      expect(wire()).toEqual([]);
      expectNothingStarted();
    }
  );

  it.each(NO_REPORT)("%s: the outcome is notReady", async (_n, status) => {
    storeSaysHomed();
    onStatus = status;
    const got = await decide();
    await tick(1500);
    expect(got.outcome).toBe("notReady");
  });

  it("a report that comes late is waited for", async () => {
    let n = 0;
    onStatus = () => (++n < 4 ? noAnswer() : report("idle", { homed: true }));
    await start("perLine");
    expect(wire()).toEqual(PROGRAM);
  });

  it.each(
    MODES.flatMap((mode) => [
      [mode, "missing", undefined] as const,
      [mode, "unread", "unread"] as const,
    ])
  )("%s, homing %s: unread, and nothing is sent", async (mode, _n, homing) => {
    storeSaysHomed();
    machine.homing = homing;
    const job = await start(mode);
    expect(job.end?.endState).toBe("error");
    expect(wire()).toEqual([]);
    expectNothingStarted();
    expect((await decide()).outcome).toBe("unread");
    expect(wire()).toEqual([]);
  });
});

describe("H9: who sends a stop", () => {
  it.each(MODES.flatMap((mode) => HOMING.map((line) => [mode, line] as const)))(
    "%s, no answer to %s: one stop while the job is still Kerf's, then one disconnect",
    async (mode, line) => {
      answers.set(line, lost);
      const job = await start(mode);
      expect(job.end).toEqual({ endState: "error", portDisconnected: true });
      expect(runningAtStop).toEqual([true]);
      expect(count("serial_disconnect")).toBe(1);
      const order = calls.map((c) => c.cmd);
      expect(order.indexOf("serial_stop")).toBeLessThan(order.indexOf("serial_disconnect"));
      expect(useStore.getState().machineConnected).toBe(false);
      expectNothingStarted();
    }
  );

  it.each(
    MODES.flatMap((mode) =>
      BAD_ANSWERS.filter(([, , outcome]) => outcome !== "noAnswer").flatMap((c) =>
        HOMING.map((line) => [mode, line, c[0], c[1]] as const)
      )
    )
  )("%s, %s answered by %s: no stop and no disconnect", async (mode, line, _n, answer) => {
    answers.set(line, answer);
    await start(mode);
    expect(count("serial_stop")).toBe(0);
    expect(count("serial_disconnect")).toBe(0);
    expect(useStore.getState().machineConnected).toBe(true);
  });

  it.each(MODES)("no first report, unread, or a gate that refuses: no stop (%s)", async (mode) => {
    onStatus = noAnswer;
    await start(mode);
    await tick(1500);
    onStatus = null;
    machine.homing = "unread";
    await start(mode);
    machine.homing = "on";
    await start(mode, () => ({ ok: false, reason: "no" }));
    expect(count("serial_job_end")).toBe(3);
    expect(count("serial_stop")).toBe(0);
    expect(count("serial_disconnect")).toBe(0);
    expect(wire()).toEqual([]);
  });
});

describe("the homing notice", () => {
  it("is up before M5 goes out, stays one object, and is gone when homing ends", async () => {
    let atOff: unknown = null;
    answers.set("M5", () => {
      atOff = getHomingNotice();
      return ["ok"];
    });
    const seen: unknown[] = [];
    cleanups.push(subscribeHomingNotice(() => seen.push(getHomingNotice())));
    const answer = hold("$H");
    await start("perLine");
    expect(atOff).toEqual({ label: "Job" });
    expect(getHomingNotice()).toBe(atOff);
    answer(["ok"]);
    await tick();
    expect(getHomingNotice()).toBeNull();
    expect(seen).toEqual([atOff, null]);
  });

  it("is never up when nothing has to home", async () => {
    const seen: unknown[] = [];
    cleanups.push(subscribeHomingNotice(() => seen.push(getHomingNotice())));
    machine.homed = true;
    await start("perLine");
    expect(seen).toEqual([]);
  });
});
