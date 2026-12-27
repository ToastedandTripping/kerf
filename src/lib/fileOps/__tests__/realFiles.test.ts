/**
 * Opt-in check on real drawings, which are not committed. The comparison of
 * twins is also checked on invented fixtures, which always runs.
 *
 *   KERF_REAL_FILES=<folder>[:<folder>...] npx vitest run src/lib/fileOps/__tests__/realFiles.test.ts
 *
 * It reports folder numbers, file numbers and counts, never names, titles or
 * coordinates.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { delimiter, join } from "node:path";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { DEFAULT_LAYERS } from "../../../app/types";
import { readSvg } from "../svgDocument";
import { readDxf } from "../dxfImport";
import { startRow, type ImportRead, type RowChoice } from "../importLayers";
import { CARD_DXF, CARD_SVG, SHEET_DXF, SHEET_DXF_SWAPPED, SHEET_SVG } from "./importFixtures";

const folders = (process.env.KERF_REAL_FILES ?? "").split(delimiter).filter(Boolean);

interface Drawing {
  svg: string;
  dxf: string | null;
}

/** Each SVG with its DXF twin, if any. Errors name the folder by number: its
 *  path is private. */
function drawings(folder: string, index: number): Drawing[] {
  let names: string[];
  try {
    names = readdirSync(folder).sort();
  } catch {
    names = [];
  }
  const svgs = names.filter((f) => f.toLowerCase().endsWith(".svg"));
  if (svgs.length === 0) throw new Error(`folder ${index} is missing or holds no SVG`);
  const text = (name: string) => readFileSync(join(folder, name), "utf8");
  return svgs.map((name) => {
    const twin = name.replace(/\.svg$/i, ".dxf");
    return { svg: text(name), dxf: names.includes(twin) ? text(twin) : null };
  });
}

const polylines = (text: string): number => {
  const lines = text.split("\n").map((l) => l.trim());
  return lines.filter((l, i) => l === "POLYLINE" && lines[i - 1] === "0").length;
};

/** One row's shapes, as points. */
function rowShapes(read: ImportRead, index: number) {
  const only = new Map<string, RowChoice>(
    read.rows.map((r, i): [string, RowChoice] => [r.key, i === index ? 0 : "skip"])
  );
  return read.build(only).map((obj) => {
    const { x, y, width, height } = obj.transform;
    const corners = [
      { x, y },
      { x: x + width, y: y + height },
    ];
    return { closed: !!obj.closed, points: obj.points ?? corners };
  });
}

/** What differs between an SVG and its DXF twin. Empty means the same shapes,
 *  in the same place and order, starting on the same layers, except that a DXF
 *  cannot say an engraving is filled. Messages hold row numbers only. */
function twinDiff(svg: ImportRead, dxf: ImportRead): string[] {
  const out: string[] = [];
  if (svg.rows.length !== dxf.rows.length) return ["row count"];
  const names = (read: ImportRead) => JSON.stringify(read.rows.map((r) => r.name).sort());
  const sameNames = names(svg) === names(dxf);
  for (const [i, row] of svg.rows.entries()) {
    const other = dxf.rows[i];
    if (row.count !== other.count) out.push(`row ${i}: count`);
    if (sameNames && row.name !== other.name) out.push(`row ${i}: name`);
    const start = startRow(row, DEFAULT_LAYERS).choice;
    const twinStart = startRow(other, DEFAULT_LAYERS).choice;
    const score = DEFAULT_LAYERS.find((l) => l.name === "Score")!.index;
    const engraving = row.name?.trim().toLowerCase() === "engrave";
    if (engraving ? twinStart !== score : twinStart !== start) out.push(`row ${i}: layer`);
    const a = rowShapes(svg, i);
    const b = rowShapes(dxf, i);
    const same = (p: { x: number; y: number }, q: { x: number; y: number }) =>
      Math.abs(p.x - q.x) <= 0.002 && Math.abs(p.y - q.y) <= 0.002;
    const match =
      a.length === b.length &&
      a.every(
        (shape, s) =>
          shape.closed === b[s].closed &&
          shape.points.length === b[s].points.length &&
          shape.points.every((p, k) => same(p, b[s].points[k]))
      );
    if (!match) out.push(`row ${i}: shapes`);
  }
  return out;
}

describe("comparing twins", () => {
  it.each([
    ["sheet", SHEET_SVG, SHEET_DXF],
    ["card", CARD_SVG, CARD_DXF],
  ])("finds no difference in the %s pair", (_what, svg, dxf) => {
    expect(twinDiff(readSvg(svg), readDxf(dxf))).toEqual([]);
  });

  it("sees two rows swapped, although the totals match", () => {
    const svg = readSvg(SHEET_SVG);
    const dxf = readDxf(SHEET_DXF_SWAPPED);
    const total = (read: ImportRead) => read.rows.reduce((sum, row) => sum + row.count, 0);
    expect(total(dxf)).toBe(total(svg));
    expect(twinDiff(svg, dxf)).not.toEqual([]);
  });
});

/** A plain count of drawing elements in the text, apart from definitions. */
function drawingElements(text: string): number {
  const drawn = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(defs|clipPath|mask|symbol|marker|pattern)\b[^>]*[^/]>[\s\S]*?<\/\1>/g, "");
  const tags =
    drawn.match(
      /<(rect|circle|ellipse|line|polyline|polygon|path|text|use|image|switch|foreignObject|flowRoot)(?=[\s/>])/g
    ) ?? [];
  return tags.length;
}

const accounted = (read: ImportRead): number =>
  read.rows.reduce((sum, row) => sum + row.count, 0) +
  Array.from(read.leftOut.values()).reduce((sum, count) => sum + count, 0);

/** Rows that break a rule, on the default layers. */
function ruleBreaks(read: ImportRead): Record<string, number> {
  const breaks = { noColour: 0, outlineFilled: 0, cutWithoutName: 0, noLayer: 0 };
  for (const row of read.rows) {
    const { choice } = startRow(row, DEFAULT_LAYERS);
    if (choice === "skip") continue;
    const layer = DEFAULT_LAYERS.find((l) => l.index === choice);
    if (!layer) {
      breaks.noLayer++;
      continue;
    }
    if (!row.swatch) breaks.noColour++;
    if (row.fill !== "paint" && layer.mode !== "line") breaks.outlineFilled++;
    const namedCut = row.name?.trim().toLowerCase() === "cut";
    if (layer.name === "Cut" && !(namedCut && row.stroked && row.fill !== "paint")) {
      breaks.cutWithoutName++;
    }
  }
  return breaks;
}

describe.skipIf(folders.length === 0)("real files", () => {
  it.each(folders.map((folder, i) => [i, folder] as const))(
    "folder %i: nothing lost and every rule kept",
    (index, folder) => {
      const total = { files: 0, elements: 0, rows: 0, leftOut: 0, twins: 0, polylines: 0 };
      const layerShapes: Record<string, number> = {};
      for (const [file, { svg: text, dxf }] of drawings(folder, index).entries()) {
        const read = readSvg(text);
        const at = `folder ${index} file ${file}`;
        expect(read.damaged, at).toBe(false);
        expect(accounted(read), at).toBe(drawingElements(text));
        expect(ruleBreaks(read), at).toEqual({
          noColour: 0,
          outlineFilled: 0,
          cutWithoutName: 0,
          noLayer: 0,
        });
        if (dxf !== null) {
          const twin = readDxf(dxf);
          expect(twin.damaged, at).toBe(false);
          expect(accounted(twin), at).toBe(polylines(dxf));
          expect(ruleBreaks(twin), at).toEqual({
            noColour: 0,
            outlineFilled: 0,
            cutWithoutName: 0,
            noLayer: 0,
          });
          expect(twinDiff(read, twin), at).toEqual([]);
          total.twins++;
          total.polylines += polylines(dxf);
        }
        total.files++;
        total.elements += drawingElements(text);
        total.rows += read.rows.length;
        total.leftOut += accounted(read) - read.rows.reduce((sum, row) => sum + row.count, 0);
        for (const row of read.rows) {
          const { choice } = startRow(row, DEFAULT_LAYERS);
          const where =
            choice === "skip"
              ? "left"
              : (DEFAULT_LAYERS.find((l) => l.index === choice)?.name ?? "waiting");
          layerShapes[where] = (layerShapes[where] ?? 0) + row.count;
        }
      }
      console.log(`folder ${index}: ${JSON.stringify({ ...total, shapesByLayer: layerShapes })}`);
    },
    120_000
  );
});
