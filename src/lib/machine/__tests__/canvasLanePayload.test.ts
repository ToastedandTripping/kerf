/**
 * Canvas lane baseline: what the engine is asked to cut.
 *
 * Each fixture project goes through the real loader and the real generateGcode.
 * Only Tauri's `invoke` and the network half of font loading are replaced. The
 * requests are compared with a recording made before any canvas product change.
 *
 * No canvas batch may re-record it. A change that alters requests on purpose
 * re-records in its own commit and states each changed field: delete
 * fixtures/canvasLane.requests.json, then run
 *
 *   RECORD_CANVAS_BASELINE=1 npx vitest run src/lib/machine/__tests__/canvasLanePayload.test.ts
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

// Real font parsing. Only the network load is replaced, by a read from
// public/fonts. The module is mocked rather than spied on because the ES build
// of opentype.js exports a frozen object.
vi.mock("opentype.js", async (importOriginal) => {
  const { readFileSync } = await import("node:fs");
  const { basename, resolve } = await import("node:path");
  type Lib = typeof import("opentype.js");
  const mod = await importOriginal<Lib & { default?: Lib }>();
  const real = mod.default ?? mod;
  const load = async (url: string) => {
    const b = readFileSync(resolve(__dirname, "../../../../public/fonts", basename(url)));
    return real.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  };
  return { default: { load } };
});

import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../../app/store";
import type { DesignObject, KerfProject } from "../../../app/types";
import { loadProjectWithMigrations } from "../../fileOps";
import { generateGcode } from "../gcodeGen";

const PROJECTS = resolve(__dirname, "fixtures/canvasLane.projects.json");
const REQUESTS = resolve(__dirname, "fixtures/canvasLane.requests.json");

type Which = "current" | "legacy";
type Outcome = "cut" | "excluded";
type Call = { cmd: string; args: unknown };

/** Every case the fixture must hold, by object name. */
const SHAPES = [
  "sharp rectangle",
  "rounded rectangle",
  "ellipse",
  "closed curve path",
  "open path",
  "line object",
  "letter with a hole",
];
const LAYER_KINDS = ["line", "kerf", "fill", "fill and line", "offset fill"];
const CUT_CASES = [
  ...LAYER_KINDS.flatMap((kind) => SHAPES.map((shape) => `${kind}: ${shape}`)),
  "rotated path",
  "rotated group",
  "two-level group",
  "group with a rotated path",
  "group with flip flags",
  "rectangle with flip flags",
  "part under 1 mm",
  "locked part",
  "text: sans-serif",
  "text: serif",
  "text: monospace",
  "text: display",
  "text: left",
  "text: centre",
  "text: right",
  "text: blank line in the middle",
  "text: rotated",
  "text: flipped horizontally",
  "text: flipped vertically",
  "text: flipped both ways and rotated",
  "text: inside a rotated group",
  "text: saved box does not match",
  "text: saved box does not match, rotated",
  "text: no font, size or alignment",
  "text: template",
  "image: plain",
  "image: rotated",
  "image: flipped horizontally",
  "image: flipped vertically",
  "image: flipped both ways and rotated",
  "image: inside a group",
];
const EXCLUDED_CASES = ["part on a hidden layer", "part on an output-off layer"];
const LEGACY_CASES = [
  "legacy: flipped path",
  "legacy: flipped rectangle",
  "legacy: group with page coordinates",
  "legacy: rotated path out of step",
  "legacy: part on a sub-layer layer",
  "legacy: part on a fill and line layer",
];

const CASES: Array<[Which, string, Outcome]> = [
  ...CUT_CASES.map((name): [Which, string, Outcome] => ["current", name, "cut"]),
  ...EXCLUDED_CASES.map((name): [Which, string, Outcome] => ["current", name, "excluded"]),
  ...LEGACY_CASES.map((name): [Which, string, Outcome] => ["legacy", name, "cut"]),
];

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

/** A fresh parse each time: the loader migrates its argument in place. */
function project(which: Which): KerfProject {
  return (JSON.parse(readFileSync(PROJECTS, "utf8")) as Record<Which, KerfProject>)[which];
}

/** Ids are clock-based, so `id` and `groupId` are renamed by first appearance.
 *  Numbers are rounded well below the 3 decimals the engine writes. */
function normalise(calls: Call[]): Call[] {
  const OVERLAY = "_line_overlay";
  const ids = new Map<string, string>();
  const rename = (raw: string) => {
    const suffix = raw.endsWith(OVERLAY) ? OVERLAY : "";
    const stem = raw.slice(0, raw.length - suffix.length);
    if (!ids.has(stem)) ids.set(stem, `id${ids.size + 1}`);
    return `${ids.get(stem)}${suffix}`;
  };
  return JSON.parse(
    JSON.stringify(calls, (key, value) => {
      if ((key === "id" || key === "groupId") && typeof value === "string") return rename(value);
      if (typeof value === "number") return Math.round(value * 1e6) / 1e6;
      return value;
    })
  );
}

async function requestsFor(p: KerfProject): Promise<Call[]> {
  expect(loadProjectWithMigrations(p)).toBe(true);
  // Machine settings are not part of a project; pin them.
  useStore.setState({
    grblSValueMax: 1000,
    grblLaserMode: true,
    grblAccelX: 500,
    grblAccelY: 500,
    grblMaxFeedRateX: 6000,
    grblMaxFeedRateY: 6000,
  });
  mockInvoke.mockClear();
  await generateGcode(undefined, () => {});
  return normalise(
    mockInvoke.mock.calls
      .filter(([cmd]) => cmd === "generate_gcode" || cmd === "generate_image_gcode")
      .map(([cmd, args]) => ({ cmd, args }))
  );
}

function countNamed(objects: DesignObject[], name: string): number {
  return objects.reduce(
    (n, o) => n + (o.name === name ? 1 : 0) + countNamed(o.children ?? [], name),
    0
  );
}

function without(objects: DesignObject[], name: string): DesignObject[] {
  return objects
    .filter((o) => o.name !== name)
    .map((o) => (o.children ? { ...o, children: without(o.children, name) } : o));
}

/** One cut object per line, so a re-record reads as a diff. */
function format(v: unknown, depth = 0): string {
  if (v === null || typeof v !== "object" || depth >= 5) return JSON.stringify(v);
  const pad = " ".repeat(depth + 1);
  const end = " ".repeat(depth);
  if (Array.isArray(v)) {
    return `[\n${v.map((e) => pad + format(e, depth + 1)).join(",\n")}\n${end}]`;
  }
  const rows = Object.entries(v).map(
    ([k, e]) => `${pad}${JSON.stringify(k)}: ${format(e, depth + 1)}`
  );
  return `{\n${rows.join(",\n")}\n${end}}`;
}

describe("canvas lane baseline", { timeout: 60_000 }, () => {
  const full = {} as Record<Which, Call[]>;

  beforeAll(async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    mockInvoke.mockImplementation(async () => ({
      gcode: "G21\nG90\nM5\nM2",
      moves: [],
      totalDistance: 0,
      cutDistance: 0,
      travelDistance: 0,
      estimatedTimeSecs: 0,
      lineCount: 4,
    }));
    full.current = await requestsFor(project("current"));
    full.legacy = await requestsFor(project("legacy"));
  }, 60_000);

  it("two runs in one process ask for the same thing", async () => {
    expect(await requestsFor(project("current"))).toEqual(full.current);
    expect(await requestsFor(project("legacy"))).toEqual(full.legacy);
  });

  it("asks the engine for exactly what was recorded", () => {
    if (process.env.RECORD_CANVAS_BASELINE === "1" && !existsSync(REQUESTS)) {
      writeFileSync(REQUESTS, `${format(full)}\n`);
    }
    expect(existsSync(REQUESTS), "no recording: see the note at the top of this file").toBe(true);
    const recorded = JSON.parse(readFileSync(REQUESTS, "utf8")) as Record<Which, Call[]>;
    expect(full.current).toEqual(recorded.current);
    expect(full.legacy).toEqual(recorded.legacy);
  });

  it.each(CASES)("%s case '%s' is in the fixture and is %s", async (which, name, outcome) => {
    const p = project(which);
    expect(countNamed(p.objects, name), "objects with this name").toBe(1);
    const reduced = await requestsFor({ ...p, objects: without(p.objects, name) });
    // A case that reaches the engine changes the requests when it is taken out.
    if (outcome === "cut") expect(reduced).not.toEqual(full[which]);
    else expect(reduced).toEqual(full[which]);
  });
});
