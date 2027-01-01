import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { machineConnection, _testResetPollFailures } from "../connection";
import { resetStatusConsumer } from "../machineStatus";
import { originLine } from "../workOrigin";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

const PORT = "/dev/ttyUSB0";
const BANNER = "Grbl 1.1h ['$' for help]";
const CONFIRMED = { outcome: "confirmed", messages: [], epochBefore: 1, epochAfter: 2 };

type Offset = [number, number];
const SET: Offset = [200, 100];
const STORED: Offset = [5, 5];
const ZERO: Offset = [0, 0];

interface Facts {
  homed?: boolean;
  homing?: "on" | "off" | "unread";
  mm?: boolean;
}

let seq = 0;
let connections = 0;
/** Native's trust epoch. It never goes back, and a banner is one of the things that
 *  advance it: native does not hand the banner itself over. */
let trustEpoch = 0;
const restartsItself = () => {
  trustEpoch++;
};
/** The next status answers; the port is busy when there are none. */
let answers: Array<() => unknown>;
let answerLine: (command: string) => unknown;
let answerStop: () => unknown;

/** A whole report, as native returns it. A null offset is a report without one. */
function reportOf(offset: Offset | null, facts: Facts = {}) {
  const wco = offset ? `|WCO:${offset[0].toFixed(3)},${offset[1].toFixed(3)},0.000` : "";
  const raw = `<Idle|MPos:200.000,100.000,0.000|FS:0,0${wco}>`;
  return {
    status: raw,
    events: [],
    kind: "report",
    snapshot: {
      epoch: 1,
      seq: ++seq,
      state: "idle",
      positionKind: "MPos",
      position: [200, 100, 0],
      wco: offset ? [offset[0], offset[1], 0] : null,
      feed: 0,
      spindle: 0,
      accessory: "Unknown",
      units: "Unknown",
      raw,
      unknownFields: [],
      homed: facts.homed ?? true,
      unitsMm: facts.mm ?? true,
      trustEpoch,
      motionPending: false,
      ...(facts.homing === undefined ? {} : { homing: facts.homing }),
    },
  };
}

async function report(offset: Offset | null, facts: Facts = {}) {
  answers.push(() => reportOf(offset, { homing: "on", ...facts }));
  await machineConnection.pollStatus();
}

function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function connect(port = PORT) {
  const done = machineConnection.connect(port, 115200);
  await vi.advanceTimersByTimeAsync(0);
  await done;
}

/** G92 at the homed head, and the report that shows it. */
async function setHomedOrigin() {
  await report(ZERO);
  await machineConnection.setOrigin();
  await report(SET);
}

const question = () => useStore.getState().originQuestion;
const memory = () => useStore.getState().originMemory;
const offset = () => useStore.getState().workCoordOffset;
const offsetUnknown = () => Number.isNaN(offset().x) && Number.isNaN(offset().y);
const sends = () =>
  mockInvoke.mock.calls
    .filter((c) => c[0] === "serial_send")
    .map((c) => (c[1] as { command: string }).command);

beforeEach(async () => {
  vi.useFakeTimers(); // no 250 ms poller
  _testResetPollFailures();
  resetStatusConsumer();
  localStorage.clear();
  answers = [];
  answerLine = () => ({ responses: ["ok"], drained: [] });
  answerStop = () => CONFIRMED;
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args?: { command?: string }) => {
    // What native advances its trust epoch for, before the answer.
    if (/^serial_(connect|disconnect|stop|send_byte)$/.test(cmd)) trustEpoch++;
    if (/^\$(H|13=|RST=)/.test(args?.command ?? "")) trustEpoch++;
    if (cmd === "serial_connect") return { banner: BANNER, connId: ++connections };
    if (cmd === "serial_send") return answerLine(args?.command ?? "");
    if (cmd === "serial_stop") return answerStop();
    if (cmd === "serial_get_status") {
      const next = answers.shift();
      return next ? next() : { status: "", events: [], kind: "busy", snapshot: null };
    }
    return undefined;
  });
  useStore.setState({
    consoleLines: [],
    machineConnected: false,
    machineState: "disconnected",
    jobRunning: false,
    trustHomed: false,
    originMemory: null,
    originQuestion: null,
  });
  await connect();
  mockInvoke.mockClear();
});

afterEach(async () => {
  answerStop = () => CONFIRMED;
  await machineConnection.disconnect();
  vi.useRealTimers();
});

describe("which lines change the origin", () => {
  it.each([
    ["G92 X0 Y0", "set"],
    ["g92x0y0 ; here", "set"],
    ["G10 L20 P1 X0 Y0", "set"],
    ["G10 L20 P0 X0 Y0", "set"],
    ["G92 X0", "part"],
    ["G10 L2 P1 X5 Y5", "part"],
    ["G10 L20 P2 X0 Y0", "part"],
    ["G92.1", "clear"],
    ["$RST=#", "clear"],
    ["G54", "other"],
    ["G059", "other"],
    ["G92 Z0", "other"],
    ["G0 X92 Y54", null],
    ["G53 G0 X0", null],
    ["G1 X10 F92.1", null],
    ["(G92 X0 Y0)", null],
    ["$H", null],
    ["$$", null],
    ["M5", null],
  ])("%s: %s", (command, kind) => {
    expect(originLine(command)).toBe(kind);
  });
});

describe("the origin a reset took (cleared)", () => {
  it("O1: set at 200, 100, then STOP, then a report of zero: asked", async () => {
    await setHomedOrigin();
    expect(memory()).toMatchObject({ x: 200, y: 100, unit: "mm", setUnhomed: false });
    expect(question()).toBeNull();
    await machineConnection.emergencyStop();
    expect(question()).toBeNull();
    await report(ZERO);
    expect(question()).toBe("cleared");
    // It stays until it is answered.
    await report(ZERO);
    await report(SET);
    expect(question()).toBe("cleared");
  });

  it("O1: the controller restarted by itself: asked", async () => {
    await setHomedOrigin();
    restartsItself();
    await report(ZERO, { homed: false });
    expect(question()).toBe("cleared");
    expect(offset()).toEqual({ x: 0, y: 0 });
  });

  it.each([
    ["the first report", [ZERO], "on"],
    ["a report without an offset first", [null, ZERO], "on"],
    ["a machine that does not home", [ZERO], "off"],
  ] as Array<[string, Array<Offset | null>, "on" | "off"]>)(
    "W1: a restart by itself before the value was known, %s: asked",
    async (_n, offsets, homing) => {
      const facts: Facts = { homed: false, homing };
      await report(ZERO, { homing });
      await machineConnection.setOrigin();
      restartsItself();
      for (const at of offsets) {
        await report(at, facts);
        expect(question()).toBe("cleared");
        // Never the place the origin was set at.
        expect(at === null ? offsetUnknown() : offset().x === 0).toBe(true);
      }
    }
  );

  it("W1: the same after setting it again leaves the open question open", async () => {
    await setHomedOrigin();
    await machineConnection.emergencyStop();
    await report(ZERO);
    await machineConnection.setOrigin();
    restartsItself();
    await report(ZERO, { homed: false });
    expect(question()).toBe("cleared");
  });

  it("W1: a restart after Clear offset asks nothing", async () => {
    await setHomedOrigin();
    await machineConnection.send("G92.1");
    restartsItself();
    await report(ZERO, { homed: false });
    expect(question()).toBeNull();
    expect(memory()).toBeNull();
  });

  it("W1: nor does a stored origin that was there all along", async () => {
    await setHomedOrigin();
    await machineConnection.send("G92.1");
    restartsItself();
    await report(STORED, { homed: false });
    expect(question()).toBeNull();
    expect(memory()).toMatchObject({ x: 5, y: 5, setUnhomed: false });
  });

  it("a banner in another line's answer is a restart too", async () => {
    await report(ZERO);
    await machineConnection.setOrigin();
    answerLine = () => ({ responses: [BANNER], drained: [] });
    await machineConnection.send("M5");
    expect(question()).toBe("cleared");
    expect(offsetUnknown()).toBe(true);
  });

  it("O2: the same through a disconnect and a reconnect on the same port", async () => {
    await setHomedOrigin();
    await machineConnection.disconnect();
    expect(memory()).toMatchObject({ x: 200, y: 100 });
    await connect();
    await report(ZERO, { homed: false });
    expect(question()).toBe("cleared");
  });

  it("N3: a replug under another port name does not lose the origin", async () => {
    await setHomedOrigin();
    await machineConnection.disconnect();
    await connect("/dev/ttyUSB7");
    expect(memory()).toMatchObject({ x: 200, y: 100 });
    await report(SET, { homed: false });
    expect(question()).toBeNull();
    await report(ZERO, { homed: false });
    expect(question()).toBe("cleared");
  });

  it("O3: a controller that kept the origin is not asked about", async () => {
    await setHomedOrigin();
    await machineConnection.emergencyStop();
    await report([200.005, 100]);
    expect(question()).toBeNull();
    // Control: past a hundredth of a millimetre, on either axis, it is another origin.
    await report([200, 100.02]);
    expect(question()).toBe("cleared");
  });

  it("O4: Clear offset, then zero: no question, and none after a later STOP", async () => {
    await setHomedOrigin();
    await machineConnection.send("G92.1");
    await report(null);
    expect(question()).toBeNull();
    await report(ZERO);
    expect(memory()).toBeNull();
    await machineConnection.emergencyStop();
    await report(ZERO);
    expect(question()).toBeNull();
  });

  it("O4: a STOP between Clear offset and its report asks nothing", async () => {
    await setHomedOrigin();
    await machineConnection.send("G92.1");
    await machineConnection.emergencyStop();
    await report(ZERO);
    expect(question()).toBeNull();
    expect(memory()).toBeNull();
  });

  it("O5: a stored origin that shows after the reset is not the one that was set", async () => {
    await report(STORED);
    await machineConnection.setOrigin();
    await report(SET);
    await machineConnection.emergencyStop();
    await report(STORED);
    expect(question()).toBe("cleared");
  });

  it.each<[string, () => Promise<unknown>]>([
    ["STOP", () => machineConnection.emergencyStop()],
    ["a soft reset", () => machineConnection.softReset()],
    ["a reconnect", () => machineConnection.disconnect().then(() => connect())],
  ])("O6: %s before the first report: asked, whatever comes next", async (_n, reset) => {
    await report(ZERO);
    await machineConnection.setOrigin();
    await report(null);
    await reset();
    expect(question()).toBe("cleared");
    await report(ZERO);
    expect(question()).toBe("cleared");
  });

  it("O6: a report read while the STOP is unanswered does not pass for the origin", async () => {
    await report(ZERO);
    await machineConnection.setOrigin();
    const stop = held<typeof CONFIRMED>();
    answerStop = () => stop.promise;
    const stopping = machineConnection.emergencyStop();
    await report(ZERO);
    expect(question()).toBe("cleared");
    stop.resolve(CONFIRMED);
    await stopping;
    expect(question()).toBe("cleared");
  });

  it("O6: a STOP while the G92 is on its way, answered first: asked, offset unknown", async () => {
    await report(ZERO);
    const line = held<unknown>();
    answerLine = () => line.promise;
    const setting = machineConnection.setOrigin();
    await machineConnection.emergencyStop();
    line.resolve({ responses: ["ok"], drained: [] });
    await setting;
    expect(question()).toBe("cleared");
    expect(offsetUnknown()).toBe(true);
  });

  it("a restart a report already showed does not count against a later line", async () => {
    const facts: Facts = { homed: false, homing: "off" };
    await report(ZERO, facts);
    restartsItself();
    await report(ZERO, facts);
    await machineConnection.setOrigin();
    await report(SET, facts);
    expect(question()).toBeNull();
    expect(memory()).toMatchObject({ x: 200, y: 100 });
  });

  it("setting it again closes the question once the machine has reported it", async () => {
    await setHomedOrigin();
    await machineConnection.emergencyStop();
    await report(ZERO);
    await machineConnection.setOrigin();
    await report(null);
    expect(question()).toBe("cleared");
    await report(SET);
    expect(question()).toBeNull();
    expect(memory()).toMatchObject({ x: 200, y: 100, waiting: false });
  });

  it.each([[["error:9"]], [[]], [[BANNER, "ok"]]])(
    "a G92 answered %j changes nothing",
    async (responses) => {
      await setHomedOrigin();
      const before = memory();
      answerLine = () => ({ responses, drained: [] });
      await machineConnection.setOrigin();
      expect(memory()).toBe(before);
      expect(question()).toBeNull();
    }
  );
});

describe("the origin set before homing (beforeHome)", () => {
  const LINES = ["G92 X0 Y0", "G10 L20 P1 X0 Y0"];

  it.each(
    LINES.flatMap((line) => (["on", "unread"] as const).map((homing) => [line, homing] as const))
  )("O8: %s while unhomed, homing %s: asked until it is set again", async (line, homing) => {
    const facts = { homed: false, homing };
    await report(ZERO, facts);
    await machineConnection.send(line);
    await report(null, facts);
    expect(question()).toBe("beforeHome");
    await report(SET, facts);
    expect(question()).toBe("beforeHome");

    await machineConnection.home();
    await report(SET, { homed: true, homing });
    expect(question()).toBe("beforeHome");

    await machineConnection.send(line);
    await report(null, { homed: true, homing });
    expect(question()).toBe("beforeHome");
    await report(SET, { homed: true, homing });
    expect(question()).toBeNull();
    expect(memory()).toMatchObject({ x: 200, y: 100, setUnhomed: false });
  });

  it.each(LINES)("O8: %s on a machine that does not home: no question", async (line) => {
    const facts: Facts = { homed: false, homing: "off" };
    await report(ZERO, facts);
    await machineConnection.send(line);
    await report(null, facts);
    await report(SET, facts);
    expect(question()).toBeNull();
    expect(memory()).toMatchObject({ x: 200, y: 100, setUnhomed: true });
  });

  it("O8: homing not in the report counts as unread, not off", async () => {
    answers.push(() => reportOf(ZERO, { homed: false }));
    await machineConnection.pollStatus();
    await machineConnection.setOrigin();
    answers.push(() => reportOf(SET, { homed: false }));
    await machineConnection.pollStatus();
    expect(question()).toBe("beforeHome");
  });

  it("O10: the store says homed, the next report does not: asked, and kept as unhomed", async () => {
    await report(ZERO, { homed: true });
    // Native takes "homed" back only by advancing its epoch.
    trustEpoch++;
    await machineConnection.send("G10 L20 P1 X0 Y0");
    expect(question()).toBeNull();
    await report(null, { homed: false });
    expect(question()).toBe("cleared");
    expect(memory()).toMatchObject({ setUnhomed: true });
    // Taking the G92 away leaves the stored one, which was set before homing.
    await machineConnection.useBedCorner();
    await report(STORED, { homed: false });
    expect(question()).toBe("beforeHome");
  });

  it("a homed G10 L2 does not answer it: a G92 can still be on top", async () => {
    await report(ZERO, { homed: false });
    await machineConnection.setOrigin();
    await report(SET, { homed: false });
    await machineConnection.home();
    await report(SET);
    await machineConnection.send("G10 L2 P1 X5 Y5");
    await report([205, 105]);
    expect(question()).toBe("beforeHome");
  });

  describe.each<[string, () => Promise<unknown>]>([
    ["Use the Bed Corner", () => machineConnection.useBedCorner()],
    ["Clear offset", () => machineConnection.send("G92.1")],
  ])("O12: %s with an origin stored before homing", (_n, clear) => {
    beforeEach(async () => {
      await report(ZERO, { homed: false });
      await machineConnection.send("G10 L20 P1 X0 Y0");
      await report(STORED, { homed: false });
      expect(question()).toBe("beforeHome");
      await clear();
      await report(null, { homed: false });
      expect(question()).toBe("beforeHome");
    });

    it("still shown: the question stays, also after a Home", async () => {
      await report(STORED, { homed: false });
      expect(question()).toBe("beforeHome");
      expect(memory()).toMatchObject({ x: 5, y: 5, setUnhomed: true, line: "clear" });
      await machineConnection.home();
      await report(STORED, { homed: true });
      expect(question()).toBe("beforeHome");
    });

    it("gone: a report of zero closes it", async () => {
      await report(ZERO, { homed: false });
      expect(question()).toBeNull();
      expect(memory()).toBeNull();
    });
  });
});

describe("Use the Bed Corner", () => {
  it.each<[string, () => unknown]>([
    ["error:9", () => ({ responses: ["error:9"], drained: [] })],
    ["a refusal", () => Promise.reject("refused: not-admitted: no job")],
    ["nothing", () => ({ responses: [], drained: [] })],
    ["a restart", () => ({ responses: [BANNER], drained: [] })],
    ["a lost port", () => Promise.reject(new Error("port gone"))],
  ])("O9: answered by %s: question and memory stay", async (_n, answer) => {
    await report(ZERO, { homed: false });
    await machineConnection.setOrigin();
    await report(SET, { homed: false });
    const before = memory();
    answerLine = answer;
    expect(await machineConnection.useBedCorner()).toBe(false);
    expect(memory()).toBe(before);
    expect(question()).toBe("beforeHome");
  });

  it("after ok the offset is unknown and the question open until the report", async () => {
    await setHomedOrigin();
    await machineConnection.emergencyStop();
    await report(STORED);
    expect(await machineConnection.useBedCorner()).toBe(true);
    expect(sends()).toEqual(["G92 X0 Y0", "G92.1"]);
    expect(offsetUnknown()).toBe(true);
    expect(question()).toBe("cleared");
    await report(STORED);
    // The stored origin was not set before homing, as far as Kerf saw.
    expect(question()).toBeNull();
    expect(offset()).toEqual({ x: 5, y: 5 });
  });

  it("a report that already says zero answers it, and nothing is sent", async () => {
    await setHomedOrigin();
    await machineConnection.emergencyStop();
    await report(ZERO);
    expect(await machineConnection.useBedCorner()).toBe(true);
    expect(sends()).toEqual(["G92 X0 Y0"]);
    expect(question()).toBeNull();
    expect(memory()).toBeNull();
  });

  it.each<[string, () => Promise<unknown>]>([
    ["old", async () => useStore.setState({ statusStale: true })],
    ["from before an origin line", () => machineConnection.send("G92 X0 Y0")],
  ])("a zero that is %s does not count: G92.1 is sent", async (_n, spoil) => {
    await setHomedOrigin();
    await machineConnection.emergencyStop();
    await report(ZERO);
    await spoil();
    expect(await machineConnection.useBedCorner()).toBe(true);
    expect(sends().slice(-1)).toEqual(["G92.1"]);
  });
});

describe("what counts as a report about the origin", () => {
  it("one asked for before the line was answered does not", async () => {
    await report(ZERO);
    const read = held<unknown>();
    answers.push(() => read.promise);
    const polling = machineConnection.pollStatus();
    await machineConnection.setOrigin();
    read.resolve(reportOf(ZERO, { homing: "on" }));
    await polling;
    expect(memory()).toMatchObject({ waiting: true });
    expect(offsetUnknown()).toBe(true);
    await report(SET);
    expect(memory()).toMatchObject({ x: 200, y: 100, waiting: false });
  });

  it("a cut-off frame with an older snapshot does not", async () => {
    await report(ZERO);
    await machineConnection.setOrigin();
    answers.push(() => ({ ...reportOf(ZERO, { homing: "on" }), status: "<Idle|MPos:200.0" }));
    await machineConnection.pollStatus();
    expect(memory()).toMatchObject({ waiting: true });
  });

  it("the memory object is replaced only when it changes", async () => {
    await setHomedOrigin();
    const before = memory();
    await report(SET);
    await report(null);
    expect(memory()).toBe(before);
  });
});

describe("W2: the unit the origin was reported in", () => {
  const INCHES: Offset = [7.874, 3.937];
  const unread: Facts = { homed: false, mm: false };

  /** Kerf's own advice in the Machine panel. */
  async function changeToMm() {
    await machineConnection.send("$13=0");
    await machineConnection.send("$$");
  }

  it("following the $13=0 advice asks nothing", async () => {
    await report(ZERO, { mm: false });
    await machineConnection.setOrigin();
    await report(INCHES, { mm: false });
    expect(memory()).toMatchObject({ x: 7.874, y: 3.937, unit: "unknown" });
    await changeToMm();
    await report(null, { homed: false });
    await report(SET, { homed: false });
    expect(question()).toBeNull();
    expect(memory()).toMatchObject({ x: 200, y: 100, unit: "mm" });
    // Control: a real loss is still seen.
    await report(STORED, { homed: false });
    expect(question()).toBe("cleared");
  });

  it("nor before the first report of the origin", async () => {
    await report(ZERO, { mm: false });
    await machineConnection.setOrigin();
    await changeToMm();
    await report(SET, { homed: false });
    expect(question()).toBeNull();
    expect(memory()).toMatchObject({ x: 200, y: 100, unit: "mm", setUnhomed: false });
  });

  it("a restart beside the $13=0 is still asked about", async () => {
    await report(ZERO, { mm: false });
    await machineConnection.setOrigin();
    await changeToMm();
    restartsItself();
    await report(ZERO, { homed: false });
    expect(question()).toBe("cleared");
  });

  it("changing to inches asks nothing either", async () => {
    await setHomedOrigin();
    await machineConnection.send("$13=1");
    await report(INCHES, unread);
    expect(question()).toBeNull();
    expect(memory()).toMatchObject({ x: 200, y: 100, unit: "mm" });
  });

  it("another number in an unknown unit waits, and asks once the unit is read", async () => {
    await setHomedOrigin();
    await report(STORED, unread);
    expect(question()).toBeNull();
    await report(STORED, { homed: false });
    expect(question()).toBe("cleared");
  });

  it("zero is zero in any unit: asked at once", async () => {
    await setHomedOrigin();
    await report(ZERO, unread);
    expect(question()).toBe("cleared");
  });
});

describe("without an origin", () => {
  it("nothing is remembered, asked or sent, through a STOP and a reconnect", async () => {
    await report(ZERO, { homed: false });
    await machineConnection.emergencyStop();
    await report(ZERO, { homed: false });
    await machineConnection.disconnect();
    await connect();
    await report(ZERO, { homed: false });
    expect(memory()).toBeNull();
    expect(question()).toBeNull();
    expect(sends()).toEqual(["$$"]); // the connect's own
  });

  it("an origin Kerf never saw being set is not asked about", async () => {
    await report(STORED, { homed: false });
    await machineConnection.emergencyStop();
    await report(ZERO, { homed: false });
    expect(question()).toBeNull();
  });
});
