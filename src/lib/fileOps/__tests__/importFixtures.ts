/**
 * Invented import fixtures. They copy the structure of real exports only: paint
 * on the group, named groups, an empty group, a stated page in millimetres.
 * Every name and coordinate here is made up.
 */

export function svgPage(width: number, height: number, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">
<title>Invented fixture</title>
${body}
</svg>`;
}

/** Three red inside shapes and one blue page-sized outline. Both group names
 *  only CONTAIN "cut". */
export const CARD_SVG = svgPage(
  120,
  80,
  `<g id="3-cut-holes-early" fill="none" stroke="#ff0000" stroke-width="0.1">
<path d="M10 10H30V30H10Z"/>
<path d="M40 10L60 10L50 30Z"/>
<path d="M75 20L80 14L85 20L80 26Z"/>
</g>
<g id="9-cut-rim-late" fill="none" stroke="#0000ff" stroke-width="0.1">
<path d="M0 0H120V80H0Z"/>
</g>`
);

/** One filled engraving, three open score lines, and a part with two holes. */
export const SHEET_SVG = svgPage(
  300,
  200,
  `<g id="engrave" fill="#000000" stroke="#000000" stroke-width="0.1" stroke-linejoin="round">
<path d="M20 20H60V40H20Z"/>
</g>
<g id="score" fill="none" stroke="#0000ff" stroke-width="0.1" stroke-linejoin="round">
<path d="M20 60L90 60"/>
<path d="M20 70L90 70"/>
<path d="M20 80L60 90L90 80"/>
</g>
<g id="cut" fill="none" stroke="#ff0000" stroke-width="0.1" stroke-linejoin="round">
<path d="M110 40H250V160H110Z"/>
<path d="M130 60H160V90H130Z"/>
<path d="M190 100H220V130H190Z"/>
</g>
<g id="marks" fill="none" stroke="#000000" stroke-width="0.1"></g>`
);

/** A white page rectangle behind two black filled shapes. No groups. */
export const LOGO_SVG = svgPage(
  100,
  50,
  `<rect x="0" y="0" width="100" height="50" fill="#ffffff"/>
<path d="M10 10H40V40H10Z" fill="#000000"/>
<path d="M60 10L90 10L75 40Z" fill="#000000"/>`
);

/** Group code and value pairs, one per line. */
export const pairs = (...list: Array<[number, string | number]>): string =>
  list.map(([code, value]) => `${code}\n${value}`).join("\n");

type Vertex = [x: number, y: number, bulge?: number];

interface EntityOptions {
  closed?: boolean;
  /** Extra codes on the entity itself, such as 62 or 230. */
  codes?: Array<[number, string | number]>;
}

/** An R12 POLYLINE, with the placeholder point, its VERTEX list and SEQEND. */
export function polyline(layer: string, points: Vertex[], options: EntityOptions = {}): string {
  const { closed = true, codes = [] } = options;
  return [
    pairs([0, "POLYLINE"], [8, layer], [66, 1], [10, 0], [20, 0], [30, 0], [70, closed ? 1 : 0]),
    ...(codes.length ? [pairs(...codes)] : []),
    ...points.map(([x, y, bulge]) => {
      const vertex = pairs([0, "VERTEX"], [8, layer], [10, x], [20, y]);
      return bulge === undefined ? vertex : `${vertex}\n${pairs([42, bulge])}`;
    }),
    pairs([0, "SEQEND"], [8, layer]),
  ].join("\n");
}

interface DxfParts {
  /** `$INSUNITS`, 4 for millimetres. */
  units?: number;
  /** `$EXTMIN` and `$EXTMAX`: min x, min y, max x, max y. */
  page?: [number, number, number, number];
  /** LAYER table records: name, colour, flags. */
  layers?: Array<[string, number, number?]>;
}

export function dxfFile(entities: string[], { units, page, layers }: DxfParts = {}): string {
  const out: string[] = [];
  if (units !== undefined || page) {
    out.push(pairs([0, "SECTION"], [2, "HEADER"]));
    if (units !== undefined) out.push(pairs([9, "$INSUNITS"], [70, units]));
    if (page) {
      out.push(pairs([9, "$EXTMIN"], [10, page[0]], [20, page[1]]));
      out.push(pairs([9, "$EXTMAX"], [10, page[2]], [20, page[3]]));
    }
    out.push(pairs([0, "ENDSEC"]));
  }
  if (layers) {
    out.push(pairs([0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"], [70, layers.length]));
    for (const [name, colour, flags = 0] of layers) {
      out.push(pairs([0, "LAYER"], [2, name], [70, flags], [62, colour], [6, "CONTINUOUS"]));
    }
    out.push(pairs([0, "ENDTAB"], [0, "ENDSEC"]));
  }
  out.push(pairs([0, "SECTION"], [2, "ENTITIES"]), ...entities, pairs([0, "ENDSEC"], [0, "EOF"]));
  return out.join("\n") + "\n";
}

/** Points given as the SVG states them, turned Y-up on a page `height` tall. */
const up = (height: number, points: Array<[number, number]>): Vertex[] =>
  points.map(([x, y]) => [x, height - y]);

const box = (x1: number, y1: number, x2: number, y2: number): Array<[number, number]> => [
  [x1, y1],
  [x2, y1],
  [x2, y2],
  [x1, y2],
];

const cardInside: Array<Array<[number, number]>> = [
  box(10, 10, 30, 30),
  [
    [40, 10],
    [60, 10],
    [50, 30],
  ],
  [
    [75, 20],
    [80, 14],
    [85, 20],
    [80, 26],
  ],
];

const scoreLines: Array<Array<[number, number]>> = [
  [
    [20, 60],
    [90, 60],
  ],
  [
    [20, 70],
    [90, 70],
  ],
  [
    [20, 80],
    [60, 90],
    [90, 80],
  ],
];

/** CARD_SVG's twin: no header page, no table, a colour on each shape, and its
 *  own layer names. */
export const CARD_DXF = dxfFile(
  [
    ...cardInside.map((shape) => polyline("inside-pass", up(80, shape), { codes: [[62, 1]] })),
    polyline("rim-pass", up(80, box(0, 0, 120, 80)), { codes: [[62, 5]] }),
  ],
  { units: 4 }
);

const sheetShapes = {
  engrave: [polyline("engrave", up(200, box(20, 20, 60, 40)))],
  score: scoreLines.map((shape) => polyline("score", up(200, shape), { closed: false })),
  cut: [box(110, 40, 250, 160), box(130, 60, 160, 90), box(190, 100, 220, 130)].map((shape) =>
    polyline("cut", up(200, shape))
  ),
};

const sheetDxf = (entities: string[]): string =>
  dxfFile(entities, {
    units: 4,
    page: [0, 0, 300, 200],
    layers: [
      ["engrave", 7],
      ["score", 5],
      ["cut", 1],
    ],
  });

/** SHEET_SVG's twin: an R12 header with the page, and a LAYER table. */
export const SHEET_DXF = sheetDxf([
  ...sheetShapes.engrave,
  ...sheetShapes.score,
  ...sheetShapes.cut,
]);

/** The same shapes with the last two rows the other way round. */
export const SHEET_DXF_SWAPPED = sheetDxf([
  ...sheetShapes.engrave,
  ...sheetShapes.cut,
  ...sheetShapes.score,
]);
