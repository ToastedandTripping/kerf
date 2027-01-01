/**
 * Presets by id. The expected numbers and words are written out, so a change to
 * what a preset writes or to what the menu says has to be made here as well.
 */
import { describe, it, expect } from "vitest";
import type { MaterialPreset } from "../../app/types";
import { activePresetOf, editsPresetSettings, presetLabel, presetPatch } from "../presets";

const base: MaterialPreset = {
  id: "walnut",
  name: "Cut",
  material: "Walnut veneer",
  thickness: "0.6mm",
  mode: "line",
  power: 22,
  powerMin: 5,
  speed: 1700,
  passes: 1,
  airAssist: false,
  interval: 0.2,
};
const birch: MaterialPreset = {
  ...base,
  id: "birch",
  material: "Birch ply",
  thickness: "3mm",
  power: 90,
  powerMin: 0,
  speed: 600,
  passes: 2,
  airAssist: true,
  interval: 0.1,
};
const alone: MaterialPreset = { ...base, id: "alone", name: "Cherry score" };
const all = [birch, base, alone];

describe("presetPatch", () => {
  it("writes the seven settings, the name and the id, and nothing else", () => {
    expect(presetPatch(base)).toStrictEqual({
      mode: "line",
      power: 22,
      powerMin: 5,
      speed: 1700,
      passes: 1,
      airAssist: false,
      interval: 0.2,
      activePreset: "Cut",
      activePresetId: "walnut",
    });
  });
});

/** A layer holding one preset's settings, under whatever name and id. */
function holding(
  p: MaterialPreset,
  named: { activePreset?: string; activePresetId?: string }
): Parameters<typeof activePresetOf>[0] {
  const { mode, power, powerMin, speed, passes, airAssist, interval } = p;
  return { mode, power, powerMin, speed, passes, airAssist, interval, ...named };
}

describe("activePresetOf", () => {
  it("P1: takes the preset with the id, not the first with the name", () => {
    const layer = holding(base, { activePreset: "Cut", activePresetId: "walnut" });
    expect(activePresetOf(layer, all)).toBe(base);
  });

  it("P3: a name from an old file counts when one preset has it", () => {
    expect(activePresetOf(holding(alone, { activePreset: "Cherry score" }), all)).toBe(alone);
  });

  it("P3: a name from an old file that two presets share is Custom", () => {
    // It holds the first one's settings, which is still not enough to name it.
    expect(activePresetOf(holding(birch, { activePreset: "Cut" }), all)).toBeUndefined();
  });

  it("P3b: an id with no name is Custom", () => {
    expect(activePresetOf(holding(base, { activePresetId: "walnut" }), all)).toBeUndefined();
  });

  it("P3b: an id beside another preset's name gives way to the name", () => {
    const named = holding(alone, { activePreset: "Cherry score", activePresetId: "walnut" });
    expect(activePresetOf(named, all)).toBe(alone);
    const shared = holding(base, { activePreset: "Cut", activePresetId: "alone" });
    expect(activePresetOf(shared, all)).toBeUndefined();
  });

  it("a preset that is gone is Custom", () => {
    const layer = holding(base, { activePreset: "Oak", activePresetId: "oak" });
    expect(activePresetOf(layer, all)).toBeUndefined();
  });

  it.each([
    { mode: "fill" as const },
    { power: 23 },
    { powerMin: 4 },
    { speed: 1701 },
    { passes: 2 },
    { airAssist: true },
    { interval: 0.3 },
  ])("W1: a layer that no longer holds the preset is Custom: %o", (changed) => {
    const layer = holding(base, { activePreset: "Cut", activePresetId: "walnut" });
    expect(activePresetOf({ ...layer, ...changed }, all)).toBeUndefined();
  });

  it("W1: v0.8.32 applying the other Cut leaves the old id, which is not believed", () => {
    const layer = holding(birch, { activePreset: "Cut", activePresetId: "walnut" });
    expect(activePresetOf(layer, all)).toBeUndefined();
  });

  it("W1: the one other preset of a gone preset's name is not put in its place", () => {
    const layer = holding(birch, { activePreset: "Cut", activePresetId: "gone" });
    expect(activePresetOf(layer, [base, alone])).toBeUndefined();
  });

  it("compares Min Pwr as the store wrote it, never above Power", () => {
    const low = { ...base, id: "low", name: "Low", power: 10, powerMin: 60 };
    const layer = { ...holding(low, { activePreset: "Low" }), powerMin: 10 };
    expect(activePresetOf(layer, [low])).toBe(low);
  });
});

describe("editsPresetSettings", () => {
  it("is true for each setting a preset writes, and only those", () => {
    const { activePreset, activePresetId, ...settings } = presetPatch(base);
    expect([activePreset, activePresetId]).toEqual(["Cut", "walnut"]);
    for (const [key, value] of Object.entries(settings)) {
      expect([key, editsPresetSettings({ [key]: value })]).toEqual([key, true]);
    }
    expect(editsPresetSettings({ tabSpacing: 20 })).toBe(false);
    expect(editsPresetSettings({ kerfOffset: 0.1 })).toBe(false);
    expect(editsPresetSettings({ locked: true })).toBe(false);
  });
});

describe("presetLabel", () => {
  it("is the name alone when no other preset has it", () => {
    expect(presetLabel(alone, all)).toBe("Cherry score");
  });

  it("adds material and thickness when those tell two apart", () => {
    expect(presetLabel(base, all)).toBe("Cut (Walnut veneer 0.6mm)");
    expect(presetLabel(birch, all)).toBe("Cut (Birch ply 3mm)");
  });

  it("adds the numbers when name, material and thickness are all shared", () => {
    const slow = { ...base, id: "slow", speed: 900, passes: 2 };
    expect(presetLabel(base, [base, slow])).toBe(
      "Cut (Walnut veneer 0.6mm, 22% power at 1700 mm/min, 1 pass)"
    );
    expect(presetLabel(slow, [base, slow])).toBe(
      "Cut (Walnut veneer 0.6mm, 22% power at 900 mm/min, 2 passes)"
    );
  });

  it("uses the numbers for a preset with no material or thickness", () => {
    const bare = { ...base, id: "bare", material: "", thickness: "" };
    expect(presetLabel(bare, [bare, base])).toBe("Cut (22% power at 1700 mm/min, 1 pass)");
  });

  it("goes on to the other settings when the numbers match too", () => {
    const wide = { ...base, id: "wide", interval: 0.4 };
    const a = presetLabel(base, [base, wide]);
    const b = presetLabel(wide, [base, wide]);
    expect(a).toContain("interval 0.2 mm");
    expect(b).toContain("interval 0.4 mm");
  });

  it("still differs for two that are alike in every setting", () => {
    const copy = { ...base, id: "copy" };
    expect(presetLabel(base, [base, copy])).not.toBe(presetLabel(copy, [base, copy]));
  });
});
