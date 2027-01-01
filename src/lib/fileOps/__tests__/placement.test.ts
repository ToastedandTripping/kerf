/**
 * Where an imported SVG or DXF lands. A page the size of the bed stays as drawn
 * to the last digit, and anything else is centred by one move of the whole.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../geometry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../geometry")>();
  return { ...actual, movePartial: vi.fn(actual.movePartial) };
});

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject } from "../../../app/types";
import { movePartial } from "../../geometry";
import { canStartJob } from "../../machine/canStartJob";
import {
  _testResetJogAndBedState,
  getLastKnownBed,
  machineConnection,
} from "../../machine/connection";
import { readDxf } from "../dxfImport";
import { importRead, type ImportRead } from "../importLayers";
import { centreBed, isBedSized, startPlace, type Size } from "../placement";
import { readSvg } from "../svgDocument";
import { CARD_DXF, dxfFile, polyline, svgPage } from "./importFixtures";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;
const mockMove = vi.mocked(movePartial);
const s = () => useStore.getState();

const size = (width: number, height: number): Size => ({ width, height });
const BED = size(400, 415);
const DEFAULT_BED = size(500, 300);
/** A page that starts at the bed's corner, with the shapes on it. */
const onIt = (page: Size) => ({ page, frame: { x: 0, y: 0, ...page } });

/** Every number in a value, in order. */
const numbers = (value: unknown): number[] =>
  typeof value === "number"
    ? [value]
    : value !== null && typeof value === "object"
      ? Object.values(value).flatMap(numbers)
      : [];
/** Every coordinate of a shape and of what is inside it. */
const coords = (obj: DesignObject): number[] => [
  ...numbers(obj.transform),
  ...numbers(obj.points),
  ...(obj.children ?? []).flatMap(coords),
];

/** Imports on its own into an empty project and returns what landed. */
function land(read: ImportRead, centreOn: Size | null): DesignObject[] {
  useStore.setState({ objects: [], objectsById: new Map() });
  importRead(read, null, null, centreOn);
  return s().objects;
}

beforeEach(() => {
  mockInvoke.mockReset();
  mockMove.mockClear();
  localStorage.clear();
  _testResetJogAndBedState();
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    consoleLines: [],
    layers: DEFAULT_LAYERS.map((l) => ({ ...l })),
    activeLayerIndex: 1,
    workspaceWidth: 400,
    workspaceHeight: 415,
    workspaceVerified: false,
    originUnchecked: false,
    machineConnected: false,
  });
});

afterEach(() => {
  useStore.setState({ machineConnected: false, workspaceVerified: false, gcodeResult: null });
});

describe("which pages are the size of the bed", () => {
  it("takes one as drawn by the bed in use, by the machine's bed, and turned", () => {
    expect(startPlace(onIt(BED), BED, null)).toEqual({
      place: "drawn",
      reason: "The page is the size of the bed.",
      unsure: false,
    });
    expect(startPlace(onIt(BED), DEFAULT_BED, BED)).toEqual({
      place: "drawn",
      reason: "The page is the size of your machine's bed.",
      unsure: false,
    });
    expect(startPlace(onIt(size(415, 400)), BED, null).place).toBe("drawn");
    expect(startPlace(onIt(size(415, 400)), DEFAULT_BED, BED).place).toBe("drawn");
  });

  it.each([
    [398, 413, true],
    [402, 417, true],
    [413, 398, true],
    [397.9, 415, false],
    [400, 417.1, false],
  ])("allows 2 mm a side: %s × %s is %s", (width, height, fits) => {
    expect(isBedSized(size(width, height), [BED])).toBe(fits);
  });

  it.each([
    ["A4", 210, 297],
    ["A3", 297, 420],
    ["a strip as wide as the bed", 400, 50],
    ["a sheet as wide as the bed", 400, 298],
    ["a page larger than the bed", 600, 500],
  ])("centres %s, whichever bed is in use", (_name, width, height) => {
    const page = size(width, height);
    expect(startPlace(onIt(page), BED, null).place).toBe("centre");
    expect(startPlace(onIt(page), BED, BED).place).toBe("centre");
    expect(startPlace(onIt(page), DEFAULT_BED, BED)).toEqual({
      place: "centre",
      reason: "The page isn't the size of the bed.",
      unsure: false,
    });
  });

  it("says what it compared with while no machine bed is known", () => {
    expect(startPlace(onIt(BED), DEFAULT_BED, null)).toEqual({
      place: "centre",
      reason:
        "The page isn't the size of the bed. Compared with the 500 × 300 mm bed shown, because Kerf hasn't read your machine's bed yet.",
      unsure: false,
    });
  });

  it("centres a file with no page size Kerf can read", () => {
    expect(startPlace({ page: null, frame: null }, BED, BED)).toEqual({
      place: "centre",
      reason: "Kerf found no page size in this file.",
      unsure: false,
    });
  });
});

describe("a bed-sized page the shapes were not placed by", () => {
  it.each([
    ["the shapes were not placed by it", null],
    ["it starts to the right", { x: 1000, y: 0, ...BED }],
    ["it starts lower down", { x: 0, y: 2000, ...BED }],
  ])("stays as drawn but says to check, when %s", (_why, frame) => {
    const reason =
      "Kerf couldn't use this file's page to place the drawing. Check its place before you burn.";
    expect(startPlace({ page: BED, frame }, BED, null)).toEqual({
      place: "drawn",
      reason,
      unsure: true,
    });
    expect(startPlace({ page: BED, frame }, DEFAULT_BED, BED)).toEqual({
      place: "drawn",
      reason,
      unsure: true,
    });
  });
});

describe("which bed to centre on", () => {
  const NOTE = "Centred on your machine's 400 × 415 mm bed.";

  it("is the one in use only when it is the connected machine's", () => {
    expect(centreBed(DEFAULT_BED, BED, true)).toEqual({ on: DEFAULT_BED, note: null });
    expect(centreBed(DEFAULT_BED, BED, false)).toEqual({ on: BED, note: NOTE });
    expect(centreBed(DEFAULT_BED, null, false)).toEqual({ on: DEFAULT_BED, note: null });
  });
});

describe("as drawn", () => {
  it("puts in the very shapes the reader made, minus zero and all", () => {
    const made: DesignObject = {
      id: "p",
      type: "path",
      name: "p",
      transform: { x: -0, y: 0.1, width: 7, height: 0.2, rotation: 0, scaleX: 1, scaleY: 1 },
      points: [
        { x: -0, y: 0.1, handleOut: { x: -0, y: 0.30000000000000004 } },
        { x: 7, y: 0.30000000000000004 },
      ],
      closed: false,
      layerIndex: 1,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#ff0000",
      strokeWidth: 1,
      opacity: 1,
    };
    const read: ImportRead = {
      ...readSvg(svgPage(400, 415, "")),
      build: () => [made],
    };
    const [landed] = land(read, null);
    expect(Object.is(landed.transform.x, -0)).toBe(true);
    expect(Object.is(landed.points![0].x, -0)).toBe(true);
    expect(landed).toBe(made);
    expect(mockMove).not.toHaveBeenCalled();
  });
});

describe("centred", () => {
  const CARD = svgPage(
    127,
    178,
    `<g fill="none" stroke="#ff0000"><path d="M10 20H40V60H10Z"/><path d="M90 150L120 150L110 170Z"/></g>`
  );

  it("puts the page's middle on the bed's middle, not the shapes' middle", () => {
    const [box] = land(readSvg(CARD), BED);
    expect(box.transform.x).toBeCloseTo(146.5, 9);
    expect(box.transform.y).toBeCloseTo(138.5, 9);
  });

  it("uses the shapes' own box when the file states no page", () => {
    const read = readDxf(CARD_DXF);
    expect(read.frame).toBeNull();
    const landed = land(read, BED);
    // 120 × 80 mm.
    const left = Math.min(...landed.map((o) => o.transform.x));
    const top = Math.min(...landed.map((o) => o.transform.y));
    expect(left).toBeCloseTo(140, 9);
    expect(top).toBeCloseTo(167.5, 9);
  });

  it("uses the shapes' own box when one of them is off the page", () => {
    const [box] = land(
      readSvg(svgPage(100, 100, '<path d="M50 10H130V30H50Z" stroke="#ff0000" fill="none"/>')),
      BED
    );
    expect(box.transform.x).toBeCloseTo(160, 9);
    expect(box.transform.y).toBeCloseTo(197.5, 9);
  });

  it("gives a DXF no page to centre by when its shapes were not placed by it", () => {
    const off = dxfFile(
      [
        polyline("cut", [
          [0, 0],
          [150, 0],
          [150, 20],
        ]),
      ],
      { units: 4, page: [0, 0, 100, 100] }
    );
    const read = readDxf(off);
    expect(read.page).toEqual(size(100, 100));
    expect(read.frame).toBeNull();
    const [shape] = land(read, BED);
    expect(shape.transform.x).toBeCloseTo(125, 9);
    expect(shape.transform.y).toBeCloseTo(197.5, 9);
  });

  it("moves groups, turned shapes and curve handles as one, and changes nothing else", () => {
    const read = readSvg(
      svgPage(
        150,
        100,
        `<g fill="none" stroke="#ff0000">
<path d="M10 10H60V50H10ZM20 20H40V40H20Z"/>
<rect x="80" y="20" width="30.3" height="11.7" transform="rotate(17 90 30)"/>
<path d="M10.1 70.3C30.7 55.9 50.2 90.1 70.9 70.3"/>
<circle cx="120" cy="70" r="12.35"/>
<line x1="5" y1="5" x2="25" y2="8"/>
</g>`
      )
    );
    const before = read.build(null);
    const after = land(read, BED);
    expect(after.map((o) => o.type)).toEqual(["group", "path", "path", "ellipse", "line"]);
    const [dx, dy] = [125, 157.5];
    after.forEach((obj, i) => {
      const was = before[i];
      expect(obj.layerIndex).toBe(was.layerIndex);
      expect(obj.transform.x - was.transform.x).toBeCloseTo(dx, 9);
      expect(obj.transform.y - was.transform.y).toBeCloseTo(dy, 9);
      expect(obj.transform.width).toBeCloseTo(was.transform.width, 9);
      expect(obj.transform.height).toBeCloseTo(was.transform.height, 9);
      expect(obj.transform.rotation).toBe(was.transform.rotation);
      // Local to the group, so they do not change at all.
      expect((obj.children ?? []).map(coords)).toEqual((was.children ?? []).map(coords));
      obj.points?.forEach((p, j) => {
        const q = was.points![j];
        expect(p.x - q.x).toBeCloseTo(dx, 9);
        expect(p.y - q.y).toBeCloseTo(dy, 9);
        for (const side of ["handleIn", "handleOut"] as const) {
          expect(!!p[side]).toBe(!!q[side]);
          if (!p[side]) continue;
          expect(p[side]!.x - q[side]!.x).toBeCloseTo(dx, 9);
          expect(p[side]!.y - q[side]!.y).toBeCloseTo(dy, 9);
        }
      });
    });
    expect(after[2].points!.some((p) => p.handleOut)).toBe(true);
    expect(after[0].children).toHaveLength(2);
  });

  it("lands a DXF and its SVG twin in the same place", () => {
    const twin = dxfFile(
      [
        polyline("a", [
          [10, 158],
          [40, 158],
          [40, 118],
          [10, 118],
        ]),
        polyline("a", [
          [90, 28],
          [120, 28],
          [110, 8],
        ]),
      ],
      { units: 4, page: [0, 0, 127, 178] }
    );
    const svg = land(readSvg(CARD), BED);
    const dxf = land(readDxf(twin), BED);
    expect(dxf).toHaveLength(2);
    svg.forEach((obj, i) => {
      for (const side of ["x", "y", "width", "height"] as const) {
        expect(Math.abs(obj.transform[side] - dxf[i].transform[side])).toBeLessThan(0.001);
      }
    });
  });

  it("keeps two files on one small page lined up", () => {
    const onPage = (d: string) =>
      readSvg(svgPage(100, 80, `<path d="${d}" stroke="#ff0000" fill="none"/>`));
    const [first] = land(onPage("M10 10H20V20H10Z"), BED);
    const [second] = land(onPage("M60 45H75V50H60Z"), BED);
    expect(second.transform.x - first.transform.x).toBeCloseTo(50, 9);
    expect(second.transform.y - first.transform.y).toBeCloseTo(35, 9);
  });
});

describe("the last bed this computer knew", () => {
  /** A full settings read, as every connect does. */
  async function readSettings(...lines: string[]) {
    useStore.setState({ machineConnected: true, jobRunning: false });
    mockInvoke.mockResolvedValueOnce({ responses: [...lines, "ok"], drained: [] });
    expect(await machineConnection.queryGrblSettings()).toBe(true);
  }

  /** Kerf opened again, with no machine. */
  function openAgain() {
    _testResetJogAndBedState();
    useStore.setState({
      machineConnected: false,
      workspaceVerified: false,
      workspaceWidth: 500,
      workspaceHeight: 300,
    });
  }

  it("is known the next day, and confirms nothing", async () => {
    const CONFIRMED = JSON.stringify([{ key: "another machine", w: 300, h: 200 }]);
    localStorage.setItem("kerf-bed-confirmations", CONFIRMED);
    await readSettings("$30=1000", "$32=1", "$130=400", "$131=415");
    openAgain();

    expect(getLastKnownBed()).toEqual({ w: 400, h: 415 });
    expect([s().workspaceWidth, s().workspaceHeight]).toEqual([500, 300]);
    expect(s().workspaceVerified).toBe(false);
    expect(localStorage.getItem("kerf-bed-confirmations")).toBe(CONFIRMED);
  });

  it("does not open START, even with the bed set to the same size", async () => {
    await readSettings("$30=1000", "$32=1", "$130=400", "$131=415");
    expect(localStorage.getItem("kerf-bed-confirmations")).toBeNull();
    openAgain();
    expect(getLastKnownBed()).toEqual({ w: 400, h: 415 });
    useStore.setState({
      machineConnected: true,
      machineState: "idle",
      jobRunning: false,
      statusStale: false,
      grblLaserMode: true,
      workCoordOffset: { x: 0, y: 0 },
      homingSetting: "off",
      trustHomed: false,
      workspaceWidth: 400,
      workspaceHeight: 415,
      originTop: true,
      gcodeResult: {
        gcode: "G21",
        moves: [
          { x: 10, y: 20, moveType: "cut", power: 500, speed: 600 },
          { x: 50, y: 80, moveType: "cut", power: 500, speed: 600 },
        ],
        totalDistance: 0,
        cutDistance: 0,
        travelDistance: 0,
        estimatedTimeSecs: 0,
        lineCount: 1,
      },
      gcodeStale: false,
    });
    expect(canStartJob(s())).toEqual({
      ok: false,
      reason: "Confirm bed size first — Machine panel, Set bed size",
    });
  });

  it("is also the size a person confirms", () => {
    expect(machineConnection.confirmBedSize(300, 200)).toBe(true);
    openAgain();
    expect(getLastKnownBed()).toEqual({ w: 300, h: 200 });
  });

  it("falls back to the newest confirmation from before it was kept", () => {
    localStorage.setItem(
      "kerf-bed-confirmations",
      JSON.stringify([
        { key: "new", w: 400, h: 415 },
        { key: "old", w: 300, h: 200 },
      ])
    );
    expect(getLastKnownBed()).toEqual({ w: 400, h: 415 });
  });

  it.each(["{not json", "null", "[]", '{"w":0,"h":415}', '{"w":"400","h":415}'])(
    "is null with nothing kept, or with damage: %s",
    (kept) => {
      expect(getLastKnownBed()).toBeNull();
      localStorage.setItem("kerf-last-bed", kept);
      expect(getLastKnownBed()).toBeNull();
    }
  );
});
