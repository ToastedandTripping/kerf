/**
 * Layers lane baseline: what is sent to the generators.
 *
 * Invented projects go through the real loader and the real generateGcode. Only
 * Tauri's `invoke` is replaced. Every generate request is compared with a
 * recording made before any product change in this lane.
 *
 * Two passes are held to the same recording. The first loads and generates. The
 * second loads, shows the layer panel, the active layer strip and the material
 * library, opens everything, visits every field without typing, and generates.
 * A panel that writes merely by being shown or visited fails the second pass.
 *
 * No batch may re-record it by accident. A change that alters requests on
 * purpose re-records in its own commit and states each changed field: delete
 * fixtures/layersLane.requests.json, then run
 *
 *   RECORD_LAYERS_BASELINE=1 npx vitest run src/lib/machine/__tests__/layersLanePayload.test.tsx
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { render, fireEvent, cleanup, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { KerfProject } from "../../../app/types";
import { LayerPanel } from "../../../components/panels/LayerPanel";
import { ActiveLayerStrip } from "../../../components/panels/ActiveLayerStrip";
import { MaterialLibrary } from "../../../components/panels/MaterialLibrary";
import { loadProjectWithMigrations } from "../../fileOps";
import { generateGcode } from "../gcodeGen";

const PROJECTS = resolve(__dirname, "fixtures/layersLane.projects.json");
const REQUESTS = resolve(__dirname, "fixtures/layersLane.requests.json");

type Which = "current" | "legacy";
type Call = { cmd: string; args: unknown };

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

/** Stands in for both engines. Only what they were asked is compared. */
async function fakeEngine() {
  return {
    gcode: "G21\nG90\nM5\nM2",
    moves: [],
    totalDistance: 0,
    cutDistance: 0,
    travelDistance: 0,
    estimatedTimeSecs: 0,
    lineCount: 4,
  };
}

function load(which: Which): void {
  expect(loadProjectWithMigrations(project(which))).toBe(true);
  // Machine settings are not part of a project; pin them.
  useStore.setState({
    grblSValueMax: 1000,
    grblLaserMode: true,
    grblAccelX: 500,
    grblAccelY: 500,
    grblMaxFeedRateX: 6000,
    grblMaxFeedRateY: 6000,
    activeLayerIndex: 0,
  });
}

async function generate(): Promise<Call[]> {
  mockInvoke.mockClear();
  await generateGcode(undefined, () => {});
  return normalise(
    mockInvoke.mock.calls
      .filter(([cmd]) => cmd === "generate_gcode" || cmd === "generate_image_gcode")
      .map(([cmd, args]) => ({ cmd, args }))
  );
}

/** Shows the three panels, opens every section, and visits every field for
 *  every active layer without typing anything. Returns how many boxes there
 *  were, so a selector that finds nothing cannot pass quietly. */
function visitPanels(): number {
  const { container } = render(
    <>
      <ActiveLayerStrip />
      <LayerPanel />
      <MaterialLibrary />
    </>
  );
  for (const el of container.querySelectorAll<HTMLElement>('[aria-expanded="false"]')) {
    fireEvent.click(el);
  }
  for (const el of Array.from(container.querySelectorAll("button"))) {
    if (el.textContent?.includes("Advanced")) fireEvent.click(el);
  }

  let boxes = 0;
  for (const layer of useStore.getState().layers) {
    act(() => useStore.getState().setActiveLayerIndex(layer.index));
    const fields = container.querySelectorAll<HTMLElement>("input, select, textarea");
    boxes = 0;
    for (const field of Array.from(fields)) {
      const isBox = field instanceof HTMLInputElement && field.type !== "range";
      if (isBox) boxes++;
      act(() => field.focus());
      if (isBox) {
        fireEvent.keyDown(field, { key: "Enter" });
        fireEvent.keyDown(field, { key: "Escape" });
      }
      fireEvent.pointerDown(document.body);
      act(() => field.blur());
      act(() => field.focus());
      act(() => field.blur());
    }
  }
  act(() => useStore.getState().setActiveLayerIndex(0));
  cleanup();
  return boxes;
}

/** One cut object per line, so a re-record reads as a diff. */
function format(v: unknown, depth = 0): string {
  if (v === null || typeof v !== "object" || depth >= 6) return JSON.stringify(v);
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

describe("layers lane baseline", { timeout: 60_000 }, () => {
  const plain = {} as Record<Which, Call[]>;
  const visited = {} as Record<Which, Call[]>;
  const after = {} as Record<
    Which,
    { sameLayers: boolean; isDirty: boolean; boxes: number; layerCount: number }
  >;

  beforeAll(async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockInvoke.mockImplementation(fakeEngine);
    for (const which of ["current", "legacy"] as const) {
      load(which);
      plain[which] = await generate();

      load(which);
      const layers = useStore.getState().layers;
      const boxes = visitPanels();
      after[which] = {
        sameLayers: useStore.getState().layers === layers,
        isDirty: useStore.getState().isDirty,
        boxes,
        layerCount: layers.length,
      };
      visited[which] = await generate();
    }
  }, 60_000);

  it("the fixture reaches both engines", () => {
    const commands = new Set(plain.current.map((c) => c.cmd));
    expect([...commands].sort()).toEqual(["generate_gcode", "generate_image_gcode"]);
    expect(plain.legacy.length).toBeGreaterThan(0);
  });

  it.each(["current", "legacy"] as const)(
    "%s: showing and visiting the panels writes nothing",
    (which) => {
      expect(after[which].boxes).toBeGreaterThan(after[which].layerCount * 4);
      expect(after[which].isDirty).toBe(false);
      expect(after[which].sameLayers).toBe(true);
    }
  );

  it.each(["current", "legacy"] as const)(
    "%s: with the panels shown, asks the same as without",
    (which) => {
      expect(visited[which]).toEqual(plain[which]);
    }
  );

  it("sends exactly what was recorded", () => {
    if (process.env.RECORD_LAYERS_BASELINE === "1" && !existsSync(REQUESTS)) {
      writeFileSync(REQUESTS, `${format(plain)}\n`);
    }
    expect(existsSync(REQUESTS), "no recording: see the note at the top of this file").toBe(true);
    const recorded = JSON.parse(readFileSync(REQUESTS, "utf8")) as Record<Which, Call[]>;
    expect(plain).toEqual(recorded);
    expect(visited).toEqual(recorded);
  });
});
