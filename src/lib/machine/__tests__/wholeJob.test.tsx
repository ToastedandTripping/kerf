/**
 * T1-1: one job, followed from the file to the lines sent.
 *
 * A drawing goes through the real import window and a picture is put above it.
 * The machine panel generates, the job bar sends, and FRAME traces. The engine
 * is the one stand-in: it answers from replies recorded from the real engine,
 * and refuses a request it has no recording for. The Rust tests named
 * `whole_job_*` in src-tauri/src/commands/gcode.rs hold the other half: the
 * replies are the engine's, and the program is safe to send.
 *
 * To record (it never writes over a recording):
 *
 *   sh src-tauri/tests/whole_job/record.sh
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import { JobActionBar } from "../../../components/panels/JobActionBar";
import { MachinePanel } from "../../../components/panels/MachinePanel";
import { SvgImportDialog } from "../../../components/panels/SvgImportDialog";
import { SHEET_SVG } from "../../fileOps/__tests__/importFixtures";
import type { GcodeResult } from "../gcodeGen";
import { SerialTraceRecorder } from "./serialTraceHarness";

const FOLDER = resolve(__dirname, "../../../../src-tauri/tests/whole_job");
const PHASE = process.env.RECORD_WHOLE_JOB;
const HOW = "no recording: sh src-tauri/tests/whole_job/record.sh";

type Call = { cmd: string; args: unknown };

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

function recorded(name: string): string {
  expect(existsSync(resolve(FOLDER, name)), `${name}: ${HOW}`).toBe(true);
  return readFileSync(resolve(FOLDER, name), "utf8");
}

/** Fails if the file is already there. */
function record(name: string, text: string): void {
  writeFileSync(resolve(FOLDER, name), text, { flag: "wx" });
}

// ── the design ──────────────────────────────────────────────────────────────

/** 12 x 8 pixels, black on white: the three left columns, and the bottom two rows out to the
 *  ninth column. No way of turning it round gives the same picture. */
const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAAAAADoj0EtAAAAFUlEQVR42mNgYGD4DwMM1OBAADoHAIuTO8WIHq/PAAAAAElFTkSuQmCC";

function openDesign(): void {
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    // Half a millimetre between rows keeps the recording short, and is the picture's pixel.
    layers: DEFAULT_LAYERS.map((l) => (l.index === 0 ? { ...l, interval: 0.5 } : { ...l })),
    activeLayerIndex: 0,
    workspaceWidth: 400,
    workspaceHeight: 300,
    originTop: true,
    startCorner: "bottomLeft",
    workspaceVerified: true,
    workCoordOffset: { x: 0, y: 0 },
    machineConnected: true,
    machineState: "idle",
    machinePosition: { x: 0, y: 0, z: 0 },
    statusStale: false,
    jobRunning: false,
    jobProgress: 0,
    gcodeResult: null,
    gcodeStale: false,
    grblSValueMax: 1000,
    grblLaserMode: true,
    grblAccelX: 500,
    grblAccelY: 500,
    grblMaxFeedRateX: 6000,
    grblMaxFeedRateY: 6000,
    // Homing read as off, as the reports below say: START refuses while it is unread.
    homingSetting: "off",
    trustHomed: false,
  });

  render(<SvgImportDialog open svgContent={SHEET_SVG} onClose={() => {}} />);
  // The recording is of a sheet left where it was drawn. Its page is smaller than this bed.
  fireEvent.click(screen.getByRole("radio", { name: "As drawn" }));
  fireEvent.click(screen.getByRole("button", { name: "Import with Layers" }));
  cleanup();

  useStore.getState().addObject({
    id: "picture",
    type: "image",
    name: "picture",
    transform: { x: 150, y: 10, width: 6, height: 4, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#ffffff",
    strokeWidth: 0,
    opacity: 1,
    imageData: PICTURE,
  });
}

// ── the stand-in engine and controller ──────────────────────────────────────

/** Ids are clock-based, so they are renamed by first appearance. Numbers are rounded well
 *  below the 3 decimals the engine writes. */
function normaliser(): (call: Call) => Call {
  const ids = new Map<string, string>();
  const rename = (raw: string) => {
    if (!ids.has(raw)) ids.set(raw, `id${ids.size + 1}`);
    return ids.get(raw);
  };
  return (call) =>
    JSON.parse(
      JSON.stringify(call, (key, value) => {
        if ((key === "id" || key === "groupId") && typeof value === "string") return rename(value);
        if (typeof value === "number") return Math.round(value * 1e6) / 1e6;
        return value;
      })
    );
}

const BLANK: GcodeResult = {
  gcode: "G21\nG90\nM5\nM2",
  moves: [],
  totalDistance: 0,
  cutDistance: 0,
  travelDistance: 0,
  estimatedTimeSecs: 0,
  lineCount: 4,
};

/** Wires the stand-ins and returns the list that fills with every engine request. */
function connect(serial: SerialTraceRecorder, answer: (call: Call) => GcodeResult): Call[] {
  const normalise = normaliser();
  const requests: Call[] = [];
  let seq = 0;
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "generate_gcode" || cmd === "generate_image_gcode") {
      const call = normalise({ cmd, args });
      requests.push(call);
      return answer(call);
    }
    if (cmd === "serial_get_status") {
      const raw = "<Idle|MPos:0.000,0.000,0.000|FS:0,0>";
      seq++;
      return {
        status: raw,
        events: [],
        kind: "report",
        snapshot: {
          epoch: 1,
          seq,
          state: "idle",
          positionKind: "MPos",
          position: [0, 0, 0],
          wco: null,
          feed: 0,
          spindle: 0,
          accessory: "Unknown",
          units: "Unknown",
          raw,
          unknownFields: [],
          homing: "off",
          motionPending: false,
        },
      };
    }
    return serial.handler(cmd, args);
  });
  return requests;
}

function fromRecording(): (call: Call) => GcodeResult {
  const requests = JSON.parse(recorded("requests.json")) as Call[];
  const replies = JSON.parse(recorded("replies.json")) as GcodeResult[];
  return (call) => {
    const i = requests.findIndex((r) => isDeepStrictEqual(r, call));
    if (i < 0) throw new Error(`${call.cmd}: this request is not in requests.json`);
    return replies[i];
  };
}

const lastWords = () =>
  useStore
    .getState()
    .consoleLines.slice(-5)
    .map((l) => l.text)
    .join("\n");

async function pressGenerate(): Promise<void> {
  render(
    <>
      <MachinePanel />
      <JobActionBar />
    </>
  );
  fireEvent.click(screen.getByText("Generate G-code"));
  await waitFor(() => expect(useStore.getState().gcodeResult, lastWords()).not.toBeNull());
}

/** Presses START or FRAME, waits for the end, and gives the lines sent. */
async function press(serial: SerialTraceRecorder, button: string, label: string) {
  const before = serial.sentCommands().length;
  const control = screen.getByText(button) as HTMLButtonElement;
  await waitFor(() => expect(control.disabled, `${button}: ${control.title}`).toBe(false));
  fireEvent.click(control);
  await waitFor(
    () => {
      const texts = useStore.getState().consoleLines.map((l) => l.text);
      expect(texts, lastWords()).toContain(`${label} complete`);
      expect(useStore.getState().jobRunning).toBe(false);
    },
    { timeout: 30_000 }
  );
  return serial.sentCommands().slice(before);
}

// ── reading a program ───────────────────────────────────────────────────────

type Pt = { x: number; y: number };
type Burn = { from: Pt; to: Pt; s: number; f: number };
type Box = [minX: number, minY: number, maxX: number, maxY: number];

/** Every G1 with power, with where it starts and ends. X, Y, F and S hold until changed. */
function burnsOf(lines: string[]): Burn[] {
  const now = { X: 0, Y: 0, F: 0, S: 0 };
  const burns: Burn[] = [];
  for (const line of lines) {
    const words = [...line.split(";")[0].matchAll(/([A-Z])(-?\d*\.?\d+)/g)];
    const from = { x: now.X, y: now.Y };
    for (const [, letter, number] of words) {
      if (letter in now) now[letter as keyof typeof now] = Number(number);
    }
    const isG1 = words.some(([, letter, number]) => letter === "G" && Number(number) === 1);
    if (isG1 && now.S > 0) {
      burns.push({ from, to: { x: now.X, y: now.Y }, s: now.S, f: now.F });
    }
  }
  return burns;
}

function boxOf(points: Pt[]): Box {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const ends = (burns: Burn[]): Pt[] => burns.flatMap((b) => [b.from, b.to]);

function expectBox(name: string, actual: Box, expected: Box, tolerance: number): void {
  actual.forEach((value, i) => {
    expect(
      Math.abs(value - expected[i]),
      `${name} burns ${actual}, expected ${expected}`
    ).toBeLessThanOrEqual(tolerance);
  });
}

const SEAM = "M5 ; laser off at layer seam";

// ── recording ───────────────────────────────────────────────────────────────

describe.runIf(PHASE)("recording the whole job", { timeout: 60_000 }, () => {
  it.runIf(PHASE === "requests")("writes requests.json", async () => {
    const requests = connect(new SerialTraceRecorder(), () => BLANK);
    openDesign();
    await pressGenerate();
    expect(requests.length).toBeGreaterThan(0);
    record("requests.json", `[\n${requests.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
  });

  it.runIf(PHASE === "job")("writes job.gcode", async () => {
    connect(new SerialTraceRecorder(), fromRecording());
    openDesign();
    await pressGenerate();
    record("job.gcode", `${useStore.getState().gcodeResult!.gcode}\n`);
  });
});

// ── the job ─────────────────────────────────────────────────────────────────

describe.skipIf(PHASE)("one job, from file to sent lines (T1-1)", { timeout: 60_000 }, () => {
  const serial = new SerialTraceRecorder(() => ({ responses: ["ok"], drained: [] }));
  let requests: Call[] = [];
  let sent: string[] = [];

  beforeAll(async () => {
    requests = connect(serial, fromRecording());
    openDesign();
    await pressGenerate();
    sent = await press(serial, "START", "Job");
  }, 60_000);

  it("(a) asks the engine for exactly what was recorded", () => {
    expect(requests).toEqual(JSON.parse(recorded("requests.json")));
  });

  it("(b) sends the program line for line, without blank lines and comments", () => {
    const lines = recorded("job.gcode")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith(";"));
    expect(lines.length).toBeGreaterThan(100);
    expect(sent).toEqual(lines);
  });

  // FRAME leaves the laser-off run-up of a filled row out of its rectangle (F5-3).
  it("(c) FRAME traces the box of the moves that burn", async () => {
    const [minX, minY, maxX, maxY] = boxOf(ends(burnsOf(sent)));
    cleanup();
    render(<JobActionBar />);
    const frame = await press(serial, "FRAME", "Frame");
    const corners = frame
      .filter((l) => l.startsWith("G0"))
      .map((l) => l.match(/^G0 X(-?[\d.]+) Y(-?[\d.]+)$/)!)
      .map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
    expectBox("FRAME", boxOf(corners), [minX, minY, maxX, maxY], 0.002);
  });

  it("(d) burns the picture, the engraving, the score and the cut, in that order", () => {
    const parts: string[][] = [[]];
    for (const line of sent) {
      if (line === SEAM) parts.push([]);
      else parts[parts.length - 1].push(line);
    }
    // Written by hand from the design. With the origin at the top, down the sheet is minus Y.
    const expected: Array<[name: string, box: Box, s: number, f: number, tolerance: number]> = [
      ["picture", [150, -14, 154.5, -10], 500, 6000, 0.75],
      ["engrave", [20, -40, 60, -20], 500, 6000, 0.75],
      ["score", [20, -90, 90, -60], 300, 3000, 0.002],
      ["cut", [110, -160, 250, -40], 1000, 1200, 0.002],
    ];
    expect(parts).toHaveLength(expected.length);
    expected.forEach(([name, box, s, f, tolerance], i) => {
      const burns = burnsOf(parts[i]);
      expect(burns.length, name).toBeGreaterThan(0);
      expect(new Set(burns.map((b) => `S${b.s} F${b.f}`)), name).toEqual(new Set([`S${s} F${f}`]));
      expectBox(name, boxOf(ends(burns)), box, tolerance);
    });

    // The picture's wide rows are its bottom two, 3 to 4 mm down.
    const picture = burnsOf(parts[0]);
    const narrow = picture.filter((b) => b.to.y > -13);
    const wide = picture.filter((b) => b.to.y < -13);
    expect(boxOf(ends(narrow))[2]).toBeCloseTo(151.5, 2);
    expect(boxOf(ends(wide))[2]).toBeCloseTo(154.5, 2);

    expect(sent.filter((l) => /^M2\b/.test(l))).toHaveLength(1);
    expect(sent[sent.length - 1]).toMatch(/^M2\b/);
  });

  it("(e) cuts the 140 by 120 outline where it was drawn", () => {
    const isCorner = (p: Pt) => (p.x === 110 || p.x === 250) && (p.y === -160 || p.y === -40);
    const sides = burnsOf(sent).filter((b) => isCorner(b.from) && isCorner(b.to));
    expect(sides).toHaveLength(4);
    expect(new Set(sides.map((b) => `${b.to.x} ${b.to.y}`)).size).toBe(4);
    for (const side of sides) {
      const [dx, dy] = [Math.abs(side.to.x - side.from.x), Math.abs(side.to.y - side.from.y)];
      expect([
        [140, 0],
        [0, 120],
      ]).toContainEqual([dx, dy]);
      expect(side).toMatchObject({ s: 1000, f: 1200 });
    }
  });
});
