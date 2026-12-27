import { describe, it, expect, beforeEach } from "vitest";
import { useStore } from "../../../app/store";

// The existing cases go through importDxfRows, which puts them on the active layer.
import { importDxfRows, readDxf } from "../dxfImport";
import { leftOutText, rowTitle, startRow } from "../importLayers";
import { DEFAULT_LAYERS, type DesignObject } from "../../../app/types";
import { dxfFile, pairs, polyline } from "./importFixtures";

const MINIMAL_DXF_LINE = `0
SECTION
2
ENTITIES
0
LINE
10
0.0
20
0.0
11
50.0
21
30.0
0
ENDSEC
0
EOF`;

const MINIMAL_DXF_CIRCLE = `0
SECTION
2
ENTITIES
0
CIRCLE
10
25.0
20
25.0
40
10.0
0
ENDSEC
0
EOF`;

const MINIMAL_DXF_LWPOLYLINE = `0
SECTION
2
ENTITIES
0
LWPOLYLINE
70
1
10
0.0
20
0.0
10
10.0
20
0.0
10
10.0
20
10.0
10
0.0
20
10.0
0
ENDSEC
0
EOF`;

describe("DXF Import", () => {
  beforeEach(() => {
    useStore.setState({
      objects: [],
      selectedIds: [],
      undoStack: [],
      redoStack: [],
    });
  });

  it("imports a LINE entity", () => {
    importDxfRows(MINIMAL_DXF_LINE, null);
    const objects = useStore.getState().objects;
    expect(objects).toHaveLength(1);
    expect(objects[0].type).toBe("line");
    expect(objects[0].points).toBeDefined();
    expect(objects[0].points!.length).toBe(2);
    // DXF Y-up is flipped to screen Y-down (F23).
    // Source: (0,0)→(50,30) in Y-up. After flip (maxY=30): y' = 30 - y.
    // (0,0) → (0,30), (50,30) → (50,0).
    expect(objects[0].points![0]).toEqual({ x: 0, y: 30 });
    expect(objects[0].points![1]).toEqual({ x: 50, y: 0 });
  });

  it("imports a CIRCLE entity as ellipse", () => {
    importDxfRows(MINIMAL_DXF_CIRCLE, null);
    const objects = useStore.getState().objects;
    expect(objects).toHaveLength(1);
    expect(objects[0].type).toBe("ellipse");
    expect(objects[0].transform.width).toBe(20); // radius * 2
    expect(objects[0].transform.height).toBe(20);
    expect(objects[0].transform.x).toBe(15); // cx - r
    expect(objects[0].transform.y).toBe(15);
  });

  it("imports a closed LWPOLYLINE as path", () => {
    importDxfRows(MINIMAL_DXF_LWPOLYLINE, null);
    const objects = useStore.getState().objects;
    expect(objects).toHaveLength(1);
    expect(objects[0].type).toBe("path");
    expect(objects[0].closed).toBe(true);
    expect(objects[0].points!.length).toBe(4);
  });

  it("reports error to console for empty DXF", () => {
    importDxfRows("0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF", null);
    const objects = useStore.getState().objects;
    expect(objects).toHaveLength(0);
    const consoleLines = useStore.getState().consoleLines;
    expect(consoleLines.some((l) => l.type === "error")).toBe(true);
  });
});

// F23: Y-flip, $INSUNITS, bulge, unsupported entity surfacing
describe("DXF Import — F23 fixes", () => {
  beforeEach(() => {
    useStore.setState({ objects: [], selectedIds: [], undoStack: [], redoStack: [] });
  });

  it("F23 Y-flip: Y coordinates are inverted (DXF Y-up → screen Y-down)", () => {
    // LINE from (0,0) to (0,100) in DXF Y-up.
    // After flip: (0,100) → y=0, (0,0) → y=100.
    const dxf = `0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0.0\n20\n0.0\n11\n0.0\n21\n100.0\n0\nENDSEC\n0\nEOF`;
    importDxfRows(dxf, null);
    const objects = useStore.getState().objects;
    expect(objects).toHaveLength(1);
    const pts = objects[0].points!;
    // (0,0) in DXF Y-up becomes y=100 in screen Y-down
    expect(pts[0].y).toBeCloseTo(100, 5);
    // (0,100) in DXF Y-up becomes y=0 in screen Y-down
    expect(pts[1].y).toBeCloseTo(0, 5);
  });

  it("F23 $INSUNITS=1 (inches): coordinates scaled ×25.4", () => {
    // 1 inch LINE should become 25.4mm
    const dxf = `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0.0\n20\n0.0\n11\n1.0\n21\n0.0\n0\nENDSEC\n0\nEOF`;
    importDxfRows(dxf, null);
    const objects = useStore.getState().objects;
    expect(objects).toHaveLength(1);
    const pts = objects[0].points!;
    // x2 = 1 inch × 25.4 = 25.4mm
    expect(pts[1].x).toBeCloseTo(25.4, 3);
  });

  it("F23 LWPOLYLINE bulge: non-zero bulge produces arc points (more than 2)", () => {
    // Square with bulge=1 on all sides (full circles effectively).
    // We just need to verify that bulge generates extra arc points.
    const dxf = `0\nSECTION\n2\nENTITIES\n0\nLWPOLYLINE\n70\n0\n10\n0.0\n20\n0.0\n42\n0.5\n10\n10.0\n20\n0.0\n0\nENDSEC\n0\nEOF`;
    importDxfRows(dxf, null);
    const objects = useStore.getState().objects;
    expect(objects).toHaveLength(1);
    // With bulge=0.5 between the two vertices, we expect arc points > 2
    expect(objects[0].points!.length).toBeGreaterThan(2);
  });

  it("F23 unsupported entity: console message emitted (not silent drop)", () => {
    const dxf = `0\nSECTION\n2\nENTITIES\n0\nSPLINE\n10\n0.0\n20\n0.0\n0\nLINE\n10\n0.0\n20\n0.0\n11\n10.0\n21\n10.0\n0\nENDSEC\n0\nEOF`;
    importDxfRows(dxf, null);
    const objects = useStore.getState().objects;
    // LINE is imported, SPLINE is skipped
    expect(objects).toHaveLength(1);
    // Console should have a line mentioning the skipped entity
    const consoleLines = useStore.getState().consoleLines;
    const hasWarning = consoleLines.some(
      (l) => l.text.includes("SPLINE") || l.text.includes("skipped")
    );
    expect(hasWarning).toBe(true);
  });
});

// Adding 0 turns -0 into 0, which toEqual tells apart.
const round = (v: number) => Math.round(v * 1000) / 1000 + 0;
const points = (obj: DesignObject) => obj.points!.map((p) => [round(p.x), round(p.y)]);
const build = (text: string) => {
  useStore.setState({ layers: DEFAULT_LAYERS.map((l) => ({ ...l })), activeLayerIndex: 0 });
  return readDxf(text).build(null);
};
const line = (layer: string, y1: number, y2: number, extra: Array<[number, number]> = []) =>
  pairs([0, "LINE"], [8, layer], ...extra, [10, 0], [20, y1], [11, 10], [21, y2]);

describe("DXF mirror", () => {
  const SQUARE: Array<[number, number]> = [
    [10, 10],
    [20, 10],
    [20, 30],
    [10, 30],
  ];
  const ABOUT_SHAPES = [
    [10, 30],
    [20, 30],
    [20, 10],
    [10, 10],
  ];
  const square = (page?: [number, number, number, number]) =>
    points(build(dxfFile([polyline("a", SQUARE)], { page }))[0]);

  it("uses the stated page when it is larger than the shapes", () => {
    expect(square([0, 0, 100, 50])).toEqual([
      [10, 40],
      [20, 40],
      [20, 20],
      [10, 20],
    ]);
  });

  it("scales the page with the shapes", () => {
    const inches: Array<[number, number]> = [
      [1, 0.5],
      [2, 0.5],
      [2, 1],
      [1, 1],
    ];
    const text = dxfFile([polyline("a", inches)], { units: 1, page: [0, 0, 4, 2] });
    expect(points(build(text)[0])).toEqual([
      [25.4, 38.1],
      [50.8, 38.1],
      [50.8, 25.4],
      [25.4, 25.4],
    ]);
  });

  it.each([
    ["no header", undefined],
    ["an empty drawing's page", [1e20, 1e20, -1e20, -1e20] as const],
    ["an endless page", [-1e20, -1e20, 1e20, 1e20] as const],
    ["a page that misses a shape", [0, 0, 100, 25] as const],
  ])("mirrors about the shapes with %s", (_what, page) => {
    const stated = page ? ([...page] as [number, number, number, number]) : undefined;
    expect(square(stated)).toEqual(ABOUT_SHAPES);
  });

  it("leaves a file without POLYLINE where it always landed", () => {
    const light = pairs(
      [0, "LWPOLYLINE"],
      [70, 1],
      ...SQUARE.flatMap(
        ([x, y]): Array<[number, number]> => [
          [10, x],
          [20, y],
        ]
      )
    );
    expect(points(build(dxfFile([light], { page: [0, 0, 500, 500] }))[0])).toEqual(ABOUT_SHAPES);
  });

  it.each([
    ["switched off", { layers: [["gone", -1] as [string, number]] }, []],
    ["marked invisible", {}, [[60, 1] as [number, number]]],
  ])("does not move when a shape that is %s is left out", (_what, parts, extra) => {
    useStore.setState({ layers: DEFAULT_LAYERS.map((l) => ({ ...l })) });
    const read = readDxf(dxfFile([line("a", 0, 10), line("gone", 100, 100, extra)], parts));
    const choices = new Map(read.rows.map((r) => [r.key, startRow(r, DEFAULT_LAYERS).choice]));
    const built = read.build(choices);
    expect(built).toHaveLength(1);
    expect(points(built[0])).toEqual([
      [0, 100],
      [10, 90],
    ]);
  });
});

describe("DXF POLYLINE", () => {
  it("ignores the placeholder point on the entity", () => {
    const text = dxfFile([
      polyline("a", [
        [10, 10],
        [20, 10],
        [20, 30],
      ]),
    ]);
    const [obj] = build(text);
    expect(points(obj)).toHaveLength(3);
    expect(obj.closed).toBe(true);
    expect(obj.transform.x).toBe(10);
  });

  it("reads open and closed from flag 70", () => {
    const shape: Array<[number, number]> = [
      [0, 0],
      [10, 0],
      [10, 10],
    ];
    const built = build(
      dxfFile([polyline("a", shape, { closed: false }), polyline("a", shape, { closed: true })])
    );
    expect(built.map((o) => o.closed)).toEqual([false, true]);
  });

  it("bulges like its LWPOLYLINE twin", () => {
    const heavy = build(
      dxfFile([
        polyline("a", [
          [0, 0, 0.5],
          [10, 0],
          [10, 10],
        ]),
      ])
    );
    const light = build(
      dxfFile([
        pairs(
          [0, "LWPOLYLINE"],
          [70, 1],
          [10, 0],
          [20, 0],
          [42, 0.5],
          [10, 10],
          [20, 0],
          [10, 10],
          [20, 10]
        ),
      ])
    );
    expect(points(heavy[0])).toEqual(points(light[0]));
    expect(points(heavy[0]).length).toBeGreaterThan(3);
  });

  it("stops at the first entity that is not a VERTEX when SEQEND is missing", () => {
    const open = pairs(
      [0, "POLYLINE"],
      [70, 0],
      [0, "VERTEX"],
      [10, 0],
      [20, 0],
      [0, "VERTEX"],
      [10, 10],
      [20, 0]
    );
    const built = build(dxfFile([open, line("a", 0, 10)]));
    expect(built.map((o) => [o.type, o.points!.length])).toEqual([
      ["path", 2],
      ["line", 2],
    ]);
  });

  it("leaves out meshes by name", () => {
    const mesh = (flag: number) =>
      polyline(
        "a",
        [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        { codes: [[70, flag]] }
      );
    const read = readDxf(dxfFile([mesh(16), mesh(64)]));
    expect(read.rows).toEqual([]);
    expect(leftOutText(read.leftOut)).toBe("Left out: 2 meshes.");
  });

  it("skips a spline's frame point", () => {
    const text = dxfFile([
      pairs(
        [0, "POLYLINE"],
        [70, 0],
        [0, "VERTEX"],
        [10, 0],
        [20, 0],
        [0, "VERTEX"],
        [10, 500],
        [20, 500],
        [70, 16],
        [0, "VERTEX"],
        [10, 10],
        [20, 0],
        [0, "SEQEND"]
      ),
    ]);
    expect(points(build(text)[0])).toEqual([
      [0, 0],
      [10, 0],
    ]);
  });
});

describe("DXF colour and name", () => {
  const SHAPE: Array<[number, number]> = [
    [0, 0],
    [10, 0],
    [10, 10],
  ];
  const on = (layer: string, ...codes: Array<[number, number]>) =>
    polyline(layer, SHAPE, { codes });
  const layers: Array<[string, number, number?]> = [
    ["r", 1],
    ["hidden-layer", -1],
    ["frozen-layer", 5, 1],
  ];

  it("takes the layer's colour for 256, 0 or nothing, else its own", () => {
    const read = readDxf(
      dxfFile([on("r", [62, 256]), on("r", [62, 0]), on("r"), on("r", [62, 5])], { layers })
    );
    expect(read.rows.map(rowTitle)).toEqual([
      "r · red outline · 3 shapes",
      "r · blue outline · 1 shape",
    ]);
  });

  it("writes only #rrggbb, and the layer's colour where it has no name for one", () => {
    const built = build(dxfFile([on("r"), on("nowhere"), on("r", [62, 30])], { layers }));
    expect(built.map((o) => o.stroke)).toEqual([
      "#ff0000",
      DEFAULT_LAYERS[0].color,
      DEFAULT_LAYERS[0].color,
    ]);
    expect(built.map((o) => o.fill)).toEqual([null, null, null]);
  });

  it("names what has no colour, another number, and layer 0", () => {
    const read = readDxf(dxfFile([on("nowhere"), on("r", [62, 30]), on("0")], { layers }));
    expect(read.rows.map(rowTitle)).toEqual([
      "nowhere · no colour outline · 1 shape",
      "r · AutoCAD colour 30 outline · 1 shape",
      "no colour outline · 1 shape",
    ]);
    expect(read.rows[2].name).toBeNull();
  });

  it("says a layer is off in the file, and does not start it on a layer", () => {
    const read = readDxf(dxfFile([on("hidden-layer"), on("frozen-layer")], { layers }));
    expect(read.rows.map(rowTitle)).toEqual([
      "hidden-layer · red outline, off in the file · 1 shape",
      "frozen-layer · blue outline, off in the file · 1 shape",
    ]);
    for (const row of read.rows) {
      expect(startRow(row, DEFAULT_LAYERS)).toEqual({
        choice: "skip",
        reason: "This layer is switched off in the file.",
      });
    }
  });

  it("starts a layer named cut on Cut, unless it is switched off", () => {
    const starts = (name: string, colour: number) => {
      const read = readDxf(dxfFile([on(name)], { layers: [[name, colour]] }));
      return startRow(read.rows[0], DEFAULT_LAYERS).choice;
    };
    expect(starts("cut", 1)).toBe(2);
    expect(starts("CUT", 1)).toBe(2);
    expect(starts("cutout", 1)).toBe(1);
    expect(starts("cut", -1)).toBe("skip");
    expect(starts("engrave", 7)).toBe(1);
  });
});

describe("DXF shapes facing down", () => {
  const DOWN: Array<[number, number]> = [
    [210, 0],
    [220, 0],
    [230, -1],
  ];
  const corner: Array<[number, number]> = [
    [10, 0],
    [20, 0],
    [20, 5],
  ];
  const mirrored = [
    [-10, 5],
    [-20, 5],
    [-20, 0],
  ];

  it("mirrors a circle's centre left to right", () => {
    const [obj] = build(dxfFile([pairs([0, "CIRCLE"], [10, 30], [20, 10], [40, 5], ...DOWN)]));
    expect(obj.transform).toMatchObject({ x: -35, y: 5, width: 10, height: 10 });
  });

  it("mirrors an arc", () => {
    const [obj] = build(
      dxfFile([pairs([0, "ARC"], [10, 0], [20, 0], [40, 10], [50, 0], [51, 90], ...DOWN)])
    );
    const pts = points(obj);
    expect(pts[0]).toEqual([-10, 10]);
    expect(pts[pts.length - 1]).toEqual([0, 0]);
  });

  it("mirrors an LWPOLYLINE", () => {
    const light = pairs(
      [0, "LWPOLYLINE"],
      [70, 0],
      ...corner.flatMap(
        ([x, y]): Array<[number, number]> => [
          [10, x],
          [20, y],
        ]
      ),
      ...DOWN
    );
    expect(points(build(dxfFile([light]))[0])).toEqual(mirrored);
  });

  it("mirrors a POLYLINE, but not a 3D one, which states world coordinates", () => {
    const [flat] = build(dxfFile([polyline("a", corner, { closed: false, codes: DOWN })]));
    expect(points(flat)).toEqual(mirrored);
    const [solid] = build(
      dxfFile([polyline("a", corner, { closed: false, codes: [[70, 8], ...DOWN] })])
    );
    expect(points(solid)[0]).toEqual([10, 5]);
  });

  it("leaves a tilted shape out and says so, but not a tilted LINE", () => {
    const tilted: Array<[number, number]> = [
      [220, 0.866],
      [230, 0.5],
    ];
    const read = readDxf(
      dxfFile([
        pairs([0, "CIRCLE"], [10, 0], [20, 0], [40, 5], ...tilted),
        line("a", 0, 10, tilted),
        pairs([0, "SPLINE"]),
        pairs([0, "SPLINE"]),
        pairs([0, "SPLINE"]),
      ])
    );
    expect(leftOutText(read.leftOut)).toBe("Left out: 3 SPLINE, 1 tilted shape.");
    expect(read.build(null)).toHaveLength(1);
  });
});

describe("DXF damage", () => {
  const whole = dxfFile([line("a", 0, 10), line("a", 0, 20)]);

  it.each([
    ["cut off inside ENTITIES", whole.slice(0, whole.indexOf("ENDSEC") - 12)],
    ["no ENTITIES", pairs([0, "SECTION"], [2, "HEADER"], [0, "ENDSEC"], [0, "EOF"])],
    ["not a DXF", "1 2 3"],
  ])("calls a file damaged: %s", (_what, text) => {
    const read = readDxf(text);
    expect(read.damaged).toBe(true);
    expect(read.build(null)).toEqual([]);
  });

  it("accepts EOF as the end of ENTITIES", () => {
    const read = readDxf(whole.replace("0\nENDSEC\n0\nEOF", "0\nEOF"));
    expect(read.damaged).toBe(false);
    expect(read.build(null)).toHaveLength(2);
  });

  it("counts shapes it can't read", () => {
    const read = readDxf(
      dxfFile([
        pairs([0, "LINE"], [10, "abc"], [20, 0], [11, 1], [21, 1]),
        pairs([0, "CIRCLE"], [10, 0], [20, 0], [40, 0]),
        pairs([0, "ARC"], [10, 0], [20, 0], [40, 5], [50, 90], [51, 90]),
        polyline("a", [[1, 1]]),
      ])
    );
    expect(read.rows).toEqual([]);
    expect(leftOutText(read.leftOut)).toBe("Left out: 4 shapes Kerf couldn't read.");
  });
});

describe("DXF last fixes", () => {
  const corner: Array<[number, number]> = [
    [10, 0],
    [20, 0],
    [20, 5],
  ];
  const facingBy = (codes: Array<[number, number]>) =>
    readDxf(dxfFile([polyline("a", corner, { closed: false, codes })]));

  it.each([
    [
      "up",
      [
        [210, 1e-16],
        [230, 0.9999999999],
      ],
      [
        [10, 5],
        [20, 5],
        [20, 0],
      ],
    ],
    [
      "down",
      [
        [210, 1e-16],
        [220, -1e-16],
        [230, -0.9999999999],
      ],
      [
        [-10, 5],
        [-20, 5],
        [-20, 0],
      ],
    ],
  ])("reads a direction with rounding noise as %s", (_way, codes, expected) => {
    const [obj] = facingBy(codes as Array<[number, number]>).build(null);
    expect(points(obj)).toEqual(expected);
  });

  it("still calls a real lean tilted", () => {
    expect(leftOutText(facingBy([[210, 0.001]]).leftOut)).toBe("Left out: 1 tilted shape.");
  });

  it.each([
    ["CUT", "cut"],
    ["cut", "Cut"],
  ])("finds the switched-off layer %s from a shape on %s", (inTable, onShape) => {
    const read = readDxf(dxfFile([polyline(onShape, corner)], { layers: [[inTable, -1]] }));
    expect(startRow(read.rows[0], DEFAULT_LAYERS).choice).toBe("skip");
  });

  it.each([
    ["no header", undefined, true],
    ["unitless", 0, true],
    ["millimetres", 4, false],
    ["inches", 1, false],
  ])("knows whether the units are stated: %s", (_what, units, unitless) => {
    const read = readDxf(dxfFile([polyline("a", corner)], { units }));
    expect(read.unitless).toBe(unitless);
  });

  it("says why an engrave layer starts on Score", () => {
    const read = readDxf(dxfFile([polyline("engrave", corner)]));
    expect(startRow(read.rows[0], DEFAULT_LAYERS)).toEqual({
      choice: 1,
      reason: "Named engrave. DXF outlines fill separately, so holes would burn solid.",
    });
  });
});
