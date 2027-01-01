/**
 * A group's Power Scale reaches the power that is sent for every shape in it.
 * Read from the engine requests, the last thing the frontend decides.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import { selectGenerationInputs } from "../../../app/store/generationInputs";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { DesignObject, Layer } from "../../../app/types";
import { generateGcode } from "../gcodeGen";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

/** Layer 0 fills, 1 cuts lines, 2 is Fill + Line. All at 100% with a 20% minimum. */
const LAYERS: Layer[] = [
  { ...DEFAULT_LAYERS[0], index: 0, mode: "fill", power: 100, powerMin: 20 },
  { ...DEFAULT_LAYERS[2], index: 1, mode: "line", power: 100, powerMin: 20 },
  {
    ...DEFAULT_LAYERS[0],
    index: 2,
    mode: "fillLine",
    power: 100,
    powerMin: 20,
    lineOverlay: { power: 80, powerMin: 10, speed: 1200, passes: 1, powerMode: "variable" },
  },
];

function shape(
  id: string,
  type: DesignObject["type"],
  layerIndex: number,
  extra: Partial<DesignObject> = {}
): DesignObject {
  return {
    id,
    type,
    name: id,
    transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#000000",
    strokeWidth: 1,
    opacity: 1,
    ...extra,
  };
}

const square = (id: string, layerIndex: number, extra: Partial<DesignObject> = {}) =>
  shape(id, "path", layerIndex, {
    points: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ],
    closed: true,
    ...extra,
  });

const group = (id: string, children: DesignObject[], powerScale?: number) =>
  shape(id, "group", 0, { children, ...(powerScale !== undefined && { powerScale }) });

type Sent = { id: string; layer: { mode: string; power: number; powerMin: number } };

async function generate(objects: DesignObject[]) {
  const lines: Array<{ msg: string; level: string }> = [];
  await generateGcode(
    { ...selectGenerationInputs(useStore.getState()), objects, layers: LAYERS },
    (msg, level) => lines.push({ msg, level })
  );
  const args = (cmd: string) => mockInvoke.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a);
  return {
    sent: args("generate_gcode").flatMap((a) => a.objects as Sent[]),
    images: args("generate_image_gcode").map((a) => a.request as Sent["layer"]),
    mixed: lines.filter((l) => l.level === "warning" && l.msg.includes("Power Scale")),
  };
}

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue({
    gcode: "",
    moves: [],
    totalDistance: 0,
    cutDistance: 0,
    travelDistance: 0,
    estimatedTimeSecs: 0,
    lineCount: 1,
  });
});

describe("Power Scale on a group", () => {
  it("a line path in a group at 50% is sent at half power", async () => {
    const { sent } = await generate([group("g", [square("p", 1)], 0.5)]);
    expect(sent).toHaveLength(1);
    expect(sent[0].layer.power).toBeCloseTo(50, 9);
    expect(sent[0].layer.powerMin).toBeCloseTo(10, 9);
  });

  it("scales multiply down nested groups and into the shape's own", async () => {
    const { sent } = await generate([
      group("outer", [group("inner", [square("p", 1, { powerScale: 0.8 })], 0.5)], 0.5),
    ]);
    expect(sent[0].layer.power).toBeCloseTo(20, 9);
  });

  it("an outer group's scale reaches through a group that has none", async () => {
    const { sent } = await generate([group("outer", [group("inner", [square("p", 1)])], 0.5)]);
    expect(sent[0].layer.power).toBeCloseTo(50, 9);
  });

  it("a filled group at 50% is sent at half power, as one shape, with no warning", async () => {
    const { sent, mixed } = await generate([group("g", [square("a", 0), square("hole", 0)], 0.5)]);
    expect(sent).toHaveLength(1);
    expect(sent[0].layer.mode).toBe("maskFill");
    expect(sent[0].layer.power).toBeCloseTo(50, 9);
    expect(mixed).toHaveLength(0);
  });

  it("Fill + Line in a group at 50% halves the fill and the outline", async () => {
    const { sent } = await generate([group("g", [square("a", 2)], 0.5)]);
    expect(sent.map((o) => o.layer.mode)).toEqual(["maskFill", "line"]);
    expect(sent[0].layer.power).toBeCloseTo(50, 9);
    expect(sent[1].layer.power).toBeCloseTo(40, 9);
    expect(sent[1].layer.powerMin).toBeCloseTo(5, 9);
  });

  it("a picture in a group at 50% is sent at half power", async () => {
    const { images } = await generate([
      group("g", [shape("pic", "image", 0, { imageData: "data:image/png;base64,AA==" })], 0.5),
    ]);
    expect(images).toHaveLength(1);
    expect(images[0].power).toBeCloseTo(50, 9);
    expect(images[0].powerMin).toBeCloseTo(10, 9);
  });

  it("a group never raises power, whatever a file says", async () => {
    const { sent } = await generate([group("g", [square("p", 1, { powerScale: 0.5 })], 3)]);
    expect(sent[0].layer.power).toBeCloseTo(50, 9);
  });

  it("a damaged inner group does not undo the outer group's scale", async () => {
    const { sent } = await generate([group("outer", [group("inner", [square("p", 1)], 3)], 0.5)]);
    expect(sent[0].layer.power).toBeCloseTo(50, 9);
  });

  it("a filled group with different scales stays one shape and warns once", async () => {
    const { sent, mixed } = await generate([
      group("g", [
        square("a", 0, { powerScale: 0.5 }),
        square("b", 0),
        square("c", 0, { powerScale: 0.2 }),
      ]),
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0].layer.power).toBeCloseTo(50, 9);
    expect(mixed).toHaveLength(1);
  });

  it("different scales in a group of cut lines each keep their own, with no warning", async () => {
    const { sent, mixed } = await generate([
      group("g", [square("a", 1, { powerScale: 0.5 }), square("b", 1)]),
    ]);
    expect(sent.map((o) => o.layer.power)).toEqual([50, 100]);
    expect(mixed).toHaveLength(0);
  });
});

describe("Ungroup keeps the power that is sent", () => {
  const powers = async (objects: DesignObject[]) => {
    mockInvoke.mockClear();
    return (await generate(objects)).sent.map((o) => [o.layer.power, o.layer.powerMin]);
  };

  it.each([
    ["a group at 50%", () => group("g", [square("p", 1)], 0.5)],
    [
      "a shape with its own scale",
      () => group("g", [square("p", 1, { powerScale: 0.8 }), square("q", 1)], 0.5),
    ],
    [
      "a damaged inner group",
      () => group("outer", [group("inner", [square("p", 1)], 3), square("q", 1)], 0.5),
    ],
    ["a damaged outer group", () => group("g", [square("p", 1, { powerScale: 0.5 })], 3)],
  ])("%s", async (_name, make) => {
    const before = await powers([make()]);
    useStore.setState({ objects: [make()], undoStack: [], redoStack: [] });
    // Twice, so a group inside the group is taken apart as well.
    for (let i = 0; i < 2; i++) {
      const groups = useStore.getState().objects.filter((o) => o.type === "group");
      useStore.getState().setSelectedIds(groups.map((o) => o.id));
      useStore.getState().ungroupSelected();
      const after = await powers(useStore.getState().objects);
      expect(after).toHaveLength(before.length);
      after.flat().forEach((n, k) => expect(n).toBeCloseTo(before.flat()[k], 9));
    }
    expect(useStore.getState().objects.some((o) => o.type === "group")).toBe(false);
  });
});
