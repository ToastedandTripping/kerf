/**
 * B9a: the sound when a job ends. Every ending goes through the real job stream and
 * session; only the IPC and the audio are stand-ins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((event: unknown) => void) | null = null;
  }
  return { invoke: vi.fn(), Channel: MockChannel };
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../app/store";
import { stopAndClose } from "../closeGuard";
import { playEndTone, readEndSound, saveEndSound } from "../endSound";
import { _testResetLedger } from "../machine/activityLedger";
import { machineConnection } from "../machine/connection";
import { _testResetHoming } from "../machine/homeBeforeJob";
import { _testResetJobSession, beginJobSession } from "../machine/jobSession";
import { pauseJob, streamJob, type StreamJobResult } from "../machine/jobStream";
import { _testResetJobEvidence } from "../machine/lastSentLine";
import { resetStatusConsumer } from "../machine/machineStatus";
import { operatorStop } from "../machine/operatorStop";
import { installStopKey } from "../stopKey";
import { _testResetStopOutcome } from "../machine/stopOutcome";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;
const KEY = "kerf-end-sound";
const BANNER = "Grbl 1.1h ['$' for help]";
const FINISHED = [660, 880];
const NEEDS_YOU = [330, 330, 330];
const MODES = ["perLine", "buffered"];

// ---- The audio ----

type Fault = "build" | "resume throws" | "resume rejects" | "note" | "suspend" | null;
let fault: Fault;
/** Set to keep `resume` waiting, as a page that may not play yet does. */
let held: Promise<void> | null;
let made: FakeAudio[] = [];
let heard: number[];
/** When each note begins, in seconds of the audio clock. */
let begins: number[];
/** The notes that would sound if the audio ran on. */
let connected: number;
/** The audio clock has stopped, so no note ends. */
let frozen: boolean;
/** What was already true when the audio was first asked to play. */
let atSound: { jobRunning: boolean; posted: string[] }[];
let posted: string[];

class FakeAudio extends EventTarget {
  state = "suspended";
  currentTime = 0;
  destination = {};
  constructor() {
    super();
    if (fault === "build") throw new Error("no sound card");
    made.push(this);
  }
  resume(): Promise<void> {
    atSound.push({ jobRunning: useStore.getState().jobRunning, posted: [...posted] });
    if (fault === "resume throws") throw new Error("no sound card");
    if (fault === "resume rejects") return Promise.reject(new Error("not allowed"));
    this.state = "running";
    return held ?? Promise.resolve();
  }
  suspend(): Promise<void> {
    this.state = "suspended";
    return fault === "suspend" ? Promise.reject(new Error("no")) : Promise.resolve();
  }
  /** The system takes the audio away. */
  interrupt(): void {
    frozen = true;
    this.state = "interrupted";
    this.dispatchEvent(new Event("statechange"));
  }
  createGain() {
    const gain = { setValueAtTime: () => {}, linearRampToValueAtTime: () => {} };
    const connect = () => {
      connected++;
    };
    const disconnect = () => {
      connected--;
    };
    return { gain, connect, disconnect };
  }
  createOscillator() {
    if (fault === "note") throw new Error("no sound card");
    const note = {
      frequency: { value: 0 },
      onended: null as (() => void) | null,
      connect: () => {},
      start: (at: number) => {
        begins.push(at);
        heard.push(note.frequency.value);
      },
      stop: (at: number) => {
        setTimeout(() => frozen || note.onended?.(), at * 1000);
      },
    };
    return note;
  }
}

const settle = () => vi.advanceTimersByTimeAsync(0);

// ---- The machine ----

let homed: boolean;
let homeReply: string[];
let lineReply: string[];
let pumpResult: string;
/** What came in beside a job line's reply, and beside a status report. */
let drained: string[];
let events: string[];
/** Runs while the program, or `$H`, waits for its reply. */
let duringLine: () => void;
let duringHome: () => void;
/** The machine's state word, asked at each status poll. */
let state: () => string;
/** A status frame loses its end. */
let cutOff: boolean;
let seq = 0;

function report() {
  const word = state();
  const raw = `<${word}|MPos:0.000,0.000,${cutOff ? "0.0" : "0.000|FS:0,0>"}`;
  return {
    status: raw,
    events: events.splice(0),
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
      homed,
      homing: "on",
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("AudioContext", FakeAudio);
  localStorage.clear();
  _testResetJobSession();
  _testResetLedger();
  _testResetStopOutcome();
  _testResetJobEvidence();
  _testResetHoming();
  resetStatusConsumer();
  fault = null;
  held = null;
  heard = [];
  begins = [];
  connected = 0;
  frozen = false;
  cutOff = false;
  atSound = [];
  posted = [];
  homed = true;
  homeReply = ["ok"];
  lineReply = ["ok"];
  pumpResult = "complete";
  drained = [];
  events = [];
  duringLine = () => {};
  duringHome = () => {};
  state = () => "Idle";
  useStore.setState({
    consoleLines: [],
    machineConnected: true,
    machineState: "idle",
    jobRunning: false,
    jobProgress: 0,
    grblLaserMode: true,
  });
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
    posted.push(cmd);
    if (cmd === "serial_job_begin") return 7;
    if (cmd === "serial_send") {
      const line = String(args.command);
      if (line === "M5") return { responses: ["ok"], drained: [] };
      if (line === "$H") {
        duringHome();
        return { responses: homeReply, drained: [] };
      }
      duringLine();
      return { responses: lineReply, drained };
    }
    if (cmd === "serial_stream_job") {
      duringLine();
      return pumpResult;
    }
    if (cmd === "serial_get_status") return report();
    if (cmd === "serial_stop") {
      return { outcome: "confirmed", epochBefore: 1, epochAfter: 2, messages: [] };
    }
    return undefined;
  });
});

afterEach(async () => {
  // Let the last notes end.
  await vi.advanceTimersByTimeAsync(1000);
  // The page keeps one audio context. A closed one is replaced.
  for (const audio of made) audio.state = "closed";
  made = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

/** Run a job to its end, as a door does. */
async function run(
  mode: string,
  label = "Job",
  homeFirst = false,
  waitForIdle = true
): Promise<StreamJobResult["endState"] | null> {
  localStorage.setItem("streamingMode", mode);
  const session = (await beginJobSession(label))!;
  useStore.setState({ jobRunning: true });
  let end: StreamJobResult["endState"] | null = null;
  void streamJob("G1 X1 S100", {
    label,
    session,
    waitForIdle,
    ...(homeFirst ? { homeFirst: { regate: () => ({ ok: true }) } } : {}),
  }).then((r) => {
    end = r.endState;
  });
  // Past the 30 s that a job waits for the machine to come to rest.
  await vi.advanceTimersByTimeAsync(35_000);
  return end;
}

/** Make the next job end this way. */
const ENDINGS: Record<StreamJobResult["endState"], () => void> = {
  complete: () => {},
  alarm: () => {
    lineReply = ["ALARM:1"];
    pumpResult = "alarm: ALARM:1";
  },
  error: () => {
    lineReply = ["error:9"];
    pumpResult = "error: error:9";
  },
  aborted: () => {
    lineReply = [BANNER];
    pumpResult = "aborted";
  },
  unknown: () => {
    state = () => "Run";
  },
  cancelled: () => {
    state = () => {
      if (useStore.getState().jobRunning) void pauseJob();
      return "Idle";
    };
  },
};

describe("S2: each ending has its sound, once", () => {
  const CASES = MODES.flatMap((mode) =>
    (["complete", "alarm", "error", "aborted", "unknown", "cancelled"] as const).map(
      (end) => [end, mode] as const
    )
  );

  it.each(CASES)("%s (%s)", async (end, mode) => {
    ENDINGS[end]();
    expect(await run(mode)).toBe(end);
    const wanted = end === "complete" ? FINISHED : end === "cancelled" ? [] : NEEDS_YOU;
    expect(heard).toEqual(wanted);
    expect(atSound).toHaveLength(wanted.length > 0 ? 1 : 0);
  });

  it.each(MODES)("a material test sounds as a job does (%s)", async (mode) => {
    expect(await run(mode, "Material test")).toBe("complete");
    expect(heard).toEqual(FINISHED);
  });

  it.each(CASES)("FRAME is silent: %s (%s)", async (end, mode) => {
    ENDINGS[end]();
    expect(await run(mode, "Frame")).toBe(end);
    expect(heard).toEqual([]);
  });

  it.each([
    ["error:5", "error"],
    ["ALARM:8", "alarm"],
  ])("a homing answered %s needs you", async (reply, end) => {
    homed = false;
    homeReply = [reply];
    expect(await run("perLine", "Job", true)).toBe(end);
    expect(posted.filter((c) => c === "serial_send")).toHaveLength(2); // M5 and $H
    expect(heard).toEqual(NEEDS_YOU);
  });

  it("the two that are played differ in rhythm, not only in pitch", async () => {
    /** The time from the first note to each one, in hundredths of a second. */
    const rhythm = async (end: "complete" | "error") => {
      begins = [];
      ENDINGS[end]();
      expect(await run("perLine")).toBe(end);
      return begins.map((at) => Math.round((at - begins[0]) * 100));
    };
    const finished = await rhythm("complete");
    const needsYou = await rhythm("error");
    expect(finished.length).toBeGreaterThan(1);
    expect(needsYou.length).toBeGreaterThan(1);
    expect(needsYou.length).not.toBe(finished.length);
  });
});

describe("W1: finished needs the machine's own word that it is idle", () => {
  it.each(MODES)("a door that stops waiting after 5 s of Run (%s)", async (mode) => {
    state = () => "Run";
    expect(await run(mode, "Material test", false, false)).toBe("complete");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it.each(MODES)("a door that stops waiting when the link is gone (%s)", async (mode) => {
    state = () => {
      throw "disconnected: device gone";
    };
    expect(await run(mode, "Material test", false, false)).toBe("complete");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it("an Idle that lost its end is not that word", async () => {
    cutOff = true;
    expect(await run("perLine")).toBe("complete");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it("the same door hears finished once Idle is seen", async () => {
    expect(await run("perLine", "Material test", false, false)).toBe("complete");
    expect(heard).toEqual(FINISHED);
  });
});

/** Every way a person ends a job. */
const PEOPLE: [string, () => void][] = [
  ["STOP", () => void operatorStop()],
  ["PAUSE", () => void pauseJob()],
  ["Disconnect", () => void machineConnection.disconnect()],
  ["closing Kerf", () => void stopAndClose()],
];
const BY_PERSON = PEOPLE.flatMap(([name, end]) => MODES.map((mode) => [name, mode, end] as const));

/** The program is answered with this, in either mode. */
function answer(reply: string, outcome = reply) {
  lineReply = [reply];
  pumpResult = outcome;
}

const MALFORMED =
  "refused: malformed: control byte (0x09). Nothing was sent. Retype the command without them.";
const NOT_ADMITTED = "refused: not-admitted: session not active (phase=stopping)";
const NOT_HOMED =
  "refused: job-not-homed: the machine is not homed, so this job line was not sent.";

describe("silent when a person ended the job", () => {
  it.each(BY_PERSON)("%s while a line waits, answered by the reset (%s)", async (_n, mode, end) => {
    duringLine = end;
    answer(BANNER, "aborted");
    expect(await run(mode)).toBe("aborted");
    expect(heard).toEqual([]);
  });

  it.each(BY_PERSON)(
    "%s while the head moves: ALARM:3 is the reset's (%s)",
    async (_n, mode, end) => {
      duringLine = end;
      answer("ALARM:3", "alarm: ALARM:3");
      expect(await run(mode)).toBe("alarm");
      expect(heard).toEqual([]);
    }
  );

  it.each(PEOPLE)("%s while homing: ALARM:6 is the reset's", async (_n, end) => {
    homed = false;
    duringHome = end;
    homeReply = ["ALARM:6"];
    expect(await run("perLine", "Job", true)).toBe("cancelled");
    expect(heard).toEqual([]);
  });

  it("an alarm in the console from before the job counts for nothing", async () => {
    useStore.getState().addConsoleLine("ALARM:1", "error");
    duringLine = () => void operatorStop();
    answer(BANNER);
    await run("perLine");
    expect(heard).toEqual([]);
  });
});

describe("needs you when nobody ended the job", () => {
  it("the controller restarts while homing", async () => {
    homed = false;
    homeReply = [BANNER];
    expect(await run("perLine", "Job", true)).toBe("cancelled");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it.each(MODES)("Kerf refuses a line as malformed (%s)", async (mode) => {
    answer(MALFORMED);
    expect(await run(mode)).toBe("cancelled");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it.each(MODES)("native no longer admits the job (%s)", async (mode) => {
    answer(NOT_ADMITTED);
    expect(await run(mode)).toBe("cancelled");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it("the link is lost and the status poll ends the job", async () => {
    duringLine = () => useStore.setState({ machineConnected: false, jobRunning: false });
    expect(await run("perLine")).toBe("cancelled");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it.each(MODES)("the link is lost under a line (%s)", async (mode) => {
    answer("error:disconnected", "disconnected: device gone");
    expect(await run(mode)).toBe("error");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it.each(MODES)("the machine loses its home (%s)", async (mode) => {
    answer(NOT_HOMED);
    expect(await run(mode)).toBe("aborted");
    expect(heard).toEqual(NEEDS_YOU);
  });
});

describe("two causes at once: needs you", () => {
  it("STOP, and an alarm beside the line's reply", async () => {
    duringLine = () => void operatorStop();
    drained = ["ALARM:1"];
    expect(await run("perLine")).toBe("cancelled");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it.each(MODES)("PAUSE, and an alarm beside the last report (%s)", async (mode) => {
    state = () => {
      if (useStore.getState().jobRunning) {
        void pauseJob();
        events = ["ALARM:1"];
      }
      return "Idle";
    };
    expect(await run(mode)).toBe("cancelled");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it("STOP while homing, and an alarm that is not the reset's", async () => {
    homed = false;
    duringHome = () => void operatorStop();
    homeReply = ["ALARM:9"];
    expect(await run("perLine", "Job", true)).toBe("cancelled");
    expect(heard).toEqual(NEEDS_YOU);
  });

  it.each([
    ["an alarm", "ALARM:1", "alarm: ALARM:1", "alarm"],
    ["an error", "error:9", "error: error:9", "error"],
    ["a lost home", NOT_HOMED, NOT_HOMED, "aborted"],
  ])("STOP, and %s as the answer", async (_name, reply, outcome, end) => {
    for (const mode of MODES) {
      heard = [];
      duringLine = () => void operatorStop();
      answer(reply, outcome);
      expect(await run(mode)).toBe(end);
      expect(heard).toEqual(NEEDS_YOU);
    }
  });
});

describe("S5: the machine comes first", () => {
  it.each(MODES)(
    "the stop has gone out and the job is over before any sound (%s)",
    async (mode) => {
      ENDINGS.error();
      await run(mode);
      expect(atSound).toHaveLength(1);
      expect(atSound[0].jobRunning).toBe(false);
      expect(atSound[0].posted.slice(-2)).toEqual(["serial_stop", "serial_job_end"]);
    }
  );

  it("a homing that failed: the job is over before the sound", async () => {
    homed = false;
    homeReply = ["ALARM:8"];
    await run("perLine", "Job", true);
    expect(atSound).toHaveLength(1);
    expect(atSound[0].jobRunning).toBe(false);
    expect(atSound[0].posted).toContain("serial_job_end");
  });
});

describe("S3: no sound is not a fault", () => {
  const FAULTS: Fault[] = ["build", "resume throws", "resume rejects", "note", "suspend"];

  it.each(FAULTS)("%s: both endings and their requests stay the same", async (broken) => {
    const requests: string[][] = [];
    for (const now of [null, broken]) {
      for (const audio of made) audio.state = "closed";
      fault = now;
      posted = [];
      ENDINGS.complete();
      lineReply = ["ok"];
      expect(await run("perLine")).toBe("complete");
      ENDINGS.aborted();
      expect(await run("perLine")).toBe("aborted");
      requests.push(posted);
    }
    expect(requests[1]).toEqual(requests[0]);
    expect(useStore.getState().jobRunning).toBe(false);
  });

  it("a machine without audio is silent", async () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(await run("perLine")).toBe("complete");
    expect(heard).toEqual([]);
  });

  it("audio that never answers does not hold the job, and is not played late", async () => {
    let release!: () => void;
    held = new Promise((resolve) => {
      release = resolve;
    });
    expect(await run("perLine")).toBe("complete");
    expect(atSound).toHaveLength(1);
    release();
    await settle();
    expect(heard).toEqual([]);
  });
});

describe("S4: the setting", () => {
  it("off is silent", async () => {
    saveEndSound(false);
    expect(localStorage.getItem(KEY)).toBe("off");
    expect(await run("perLine")).toBe("complete");
    expect(atSound).toEqual([]);
  });

  it("missing is on", async () => {
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(await run("perLine")).toBe("complete");
    expect(heard).toEqual(FINISHED);
  });

  it.each(["", "OFF", "false", "null", "0"])("a damaged value %o is on", (raw) => {
    localStorage.setItem(KEY, raw);
    expect(readEndSound()).toBe(true);
  });

  it("on again after off", () => {
    saveEndSound(false);
    saveEndSound(true);
    expect(readEndSound()).toBe(true);
  });

  it("storage that cannot be used is no error, and is on", () => {
    const broken = () => {
      throw new Error("storage is off");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(broken);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(broken);
    expect(() => saveEndSound(false)).not.toThrow();
    expect(readEndSound()).toBe(true);
  });
});

/** An event on the page, as a press makes one. */
function press(type: string, key?: KeyboardEventInit): void {
  const init = { bubbles: true, cancelable: true, ...key };
  document.body.dispatchEvent(key ? new KeyboardEvent(type, init) : new Event(type, init));
}

describe("the sound device", () => {
  it("is let go after the last note", async () => {
    playEndTone("finished");
    await settle();
    expect(made[0].state).toBe("running");
    await vi.advanceTimersByTimeAsync(1000);
    expect(made[0].state).toBe("suspended");
  });

  it("a sound that is interrupted is dropped, and never heard with a later one", async () => {
    playEndTone("needsYou");
    await vi.advanceTimersByTimeAsync(50);
    expect(connected).toBe(3);
    made[0].interrupt();
    await settle();
    expect(connected).toBe(0);
    expect(made[0].state).toBe("suspended");
    frozen = false;
    playEndTone("finished");
    await settle();
    expect(connected).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(connected).toBe(0);
    expect(made[0].state).toBe("suspended");
  });

  it("a sound that never ends, with no word from the system, is dropped too", async () => {
    frozen = true;
    playEndTone("finished");
    await settle();
    expect(connected).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(connected).toBe(0);
    expect(made[0].state).toBe("suspended");
  });

  // Audio that fails keeps the page listening, so this may come before the test below.
  it.each([
    ["the Stop key", () => void press("keydown", { key: ".", ctrlKey: true })],
    ["the STOP button", () => void press("click")],
  ])("%s stops the machine before the audio is touched", async (_name, stop) => {
    fault = "resume rejects";
    const uninstall = installStopKey();
    const button = () => void operatorStop();
    document.addEventListener("click", button);
    try {
      stop();
      expect(posted).toContain("serial_stop");
      expect(atSound).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(atSound).toHaveLength(1);
    } finally {
      document.removeEventListener("click", button);
      uninstall();
    }
  });

  it("is not readied by a press during a job: that press may be the start of a click on STOP", async () => {
    useStore.setState({ jobRunning: true });
    press("pointerdown");
    await vi.advanceTimersByTimeAsync(50);
    press("click");
    await vi.advanceTimersByTimeAsync(50);
    expect(atSound).toEqual([]);
    useStore.setState({ jobRunning: false });
  });

  // The page listens once for its life, so this is one test and the only one that presses.
  it("is readied by a press, again until that works, and makes no sound", async () => {
    const touch = async () => {
      press("pointerdown");
      await vi.advanceTimersByTimeAsync(1);
    };
    fault = "resume rejects";
    await touch();
    expect(atSound).toHaveLength(1);
    fault = null;
    await touch();
    expect(atSound).toHaveLength(2);
    expect(made[0].state).toBe("suspended");
    await touch();
    expect(atSound).toHaveLength(2);
    expect(heard).toEqual([]);
  });
});
