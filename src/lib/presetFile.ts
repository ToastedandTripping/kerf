/**
 * Preset files: what Export writes and what Import may add.
 *
 * Kerf counted speed in mm/s until v0.8.6 and in mm/min since, and its export
 * was a bare list that did not say which. Read as mm/min, an old file runs 60
 * times too slow, and a 90% cut at 10 mm/min can start a fire. A later fault
 * could multiply speeds by 60 the other way. So a file is judged before any of
 * it is added, and the person answers for whatever looks wrong.
 */
import type { MaterialPreset } from "../app/types";
import { DEFAULT_MATERIALS } from "./materials";
import { presetLabel } from "./presets";

const PRESET_FILE_VERSION = 1;

/** In mm/min. Speeds outside these are named before they are added. */
const SLOWEST_USUAL = 60;
const FASTEST_USUAL = 36000;

export interface ImportQuestion {
  title: string;
  body: string;
  /** One line for each preset the person should look at. */
  lines: string[];
  /** What to add if the person says yes to a correction. Null: none is offered. */
  corrected: MaterialPreset[] | null;
}

export type PresetFileRead =
  | { ok: false; error: string }
  | {
      ok: true;
      /** Presets the library does not have yet, as the file holds them. */
      fresh: MaterialPreset[];
      /** How many entries the library already has. */
      present: number;
      /** How many entries are not presets. */
      skipped: number;
      /** Must be answered before anything is added. Null: nothing looks wrong. */
      question: ImportQuestion | null;
    };

/** Whether a value has every field of a preset, each of the right type. */
function isValidPreset(obj: unknown): obj is MaterialPreset {
  if (typeof obj !== "object" || obj === null) return false;
  const p = obj as Record<string, unknown>;
  return (
    typeof p.id === "string" &&
    p.id.length > 0 &&
    typeof p.name === "string" &&
    p.name.length > 0 &&
    typeof p.material === "string" &&
    typeof p.thickness === "string" &&
    typeof p.mode === "string" &&
    typeof p.power === "number" &&
    Number.isFinite(p.power) &&
    typeof p.speed === "number" &&
    Number.isFinite(p.speed) &&
    typeof p.passes === "number" &&
    Number.isFinite(p.passes) &&
    typeof p.powerMin === "number" &&
    Number.isFinite(p.powerMin) &&
    typeof p.airAssist === "boolean" &&
    typeof p.interval === "number" &&
    Number.isFinite(p.interval)
  );
}

export function writePresetFile(materials: readonly MaterialPreset[]): string {
  return JSON.stringify(
    { kerfPresetFile: PRESET_FILE_VERSION, speedUnit: "mm/min", presets: materials },
    null,
    2
  );
}

type Verdict = "slow" | "fast" | "right" | "mixed" | "unknown";

/** Which kind of file this is, told from Kerf's own presets in it: their ids
 *  are fixed and nothing in Kerf edits them. If a built-in speed is ever
 *  changed, files from before that read as mixed, which asks. */
function judge(entries: readonly MaterialPreset[]): Verdict {
  const today = new Map(DEFAULT_MATERIALS.map((m) => [m.id, m.speed]));
  const ratios = entries.flatMap((e) => {
    const speed = today.get(e.id);
    return speed === undefined ? [] : [e.speed / speed];
  });
  if (ratios.length === 0) return "unknown";
  const all = (ratio: number) => ratios.every((r) => Math.abs(r / ratio - 1) < 0.001);
  if (all(1)) return "right";
  if (all(1 / 60)) return "slow";
  if (all(60)) return "fast";
  return "mixed";
}

const isUsual = (speed: number) => speed >= SLOWEST_USUAL && speed <= FASTEST_USUAL;

/** Rounded, so 0.1 mm/s reads 6 and not 6.000000000000001. */
const tidy = (speed: number) => Math.round(speed * 1000) / 1000;

function correct(entry: MaterialPreset, verdict: "slow" | "fast"): MaterialPreset {
  if (verdict === "slow") return { ...entry, speed: tidy(entry.speed * 60) };
  // Only the built-ins are sure to have been multiplied. The person may have
  // saved their own at a normal speed, and dividing that could start a fire.
  const multiplied =
    entry.speed >= FASTEST_USUAL || DEFAULT_MATERIALS.some((m) => m.id === entry.id);
  return multiplied ? { ...entry, speed: tidy(entry.speed / 60) } : entry;
}

/** Says how many, because the list under it can be longer than what shows. */
const nothingYet = (n: number) =>
  n === 1 ? "Nothing has been added yet." : `None of the ${n} presets has been added yet.`;

function ask(fresh: MaterialPreset[], verdict: Verdict): ImportQuestion | null {
  const label = (p: MaterialPreset) => presetLabel(p, fresh);

  if (verdict === "slow" || verdict === "fast") {
    const corrected = fresh.map((p) => correct(p, verdict));
    if (corrected.some((p, i) => p.speed !== fresh[i].speed)) {
      return {
        title: `These speeds look 60 times too ${verdict === "slow" ? "low" : "high"}. Correct them?`,
        body:
          (verdict === "slow"
            ? "Older versions of Kerf counted speed per second. Kerf now counts it per minute. " +
              "Used as they are, these presets move so slowly that the material can catch fire. "
            : "Older versions of Kerf could multiply speeds by 60. " +
              "If you raised power or passes to make up for it, lower them again after the import. ") +
          nothingYet(fresh.length),
        lines: corrected.map((p, i) => {
          const was = fresh[i].speed;
          const same = p.speed === was;
          const words = same ? `stays at ${was} mm/min.` : `${was} becomes ${p.speed} mm/min.`;
          const check = same || !isUsual(p.speed) ? " Check it before you burn." : "";
          return `${label(fresh[i])}: ${words}${check}`;
        }),
        corrected,
      };
    }
  }

  // A file whose built-ins are wrong says nothing good about the rest of it.
  const trusted = verdict === "right" || verdict === "unknown";
  const doubtful = trusted ? fresh.filter((p) => !isUsual(p.speed)) : fresh;
  if (doubtful.length === 0) return null;
  return {
    title: "Check these speeds before you import",
    body:
      (trusted
        ? // Only the limit that a listed preset is past is explained.
          (doubtful.some((p) => p.speed < SLOWEST_USUAL)
            ? `Under ${SLOWEST_USUAL} mm/min the material can catch fire. `
            : "") +
          (doubtful.some((p) => p.speed > FASTEST_USUAL)
            ? `Over ${FASTEST_USUAL} mm/min is faster than any preset Kerf comes with. `
            : "")
        : "Kerf's own presets in this file have the wrong speeds, so these may be wrong too. " +
          "If a speed is too low, the material can catch fire. ") + nothingYet(fresh.length),
    lines: doubtful.map((p) => `${label(p)}: ${p.speed} mm/min`),
    corrected: null,
  };
}

/** Reads a preset file against the library it would be added to. Adds nothing.
 *  Throws if the content is not JSON. */
export function readPresetFile(
  content: string,
  library: readonly MaterialPreset[]
): PresetFileRead {
  const parsed: unknown = JSON.parse(content);
  let list: unknown = parsed;
  if (typeof parsed === "object" && parsed !== null && "kerfPresetFile" in parsed) {
    if (parsed.kerfPresetFile !== PRESET_FILE_VERSION) {
      return {
        ok: false,
        error:
          "This preset file was saved by a newer version of Kerf. Nothing was added. " +
          "Update Kerf to import it.",
      };
    }
    list = "presets" in parsed ? parsed.presets : undefined;
  }
  if (!Array.isArray(list)) {
    return { ok: false, error: "This is not a Kerf preset file. Nothing was added." };
  }

  const entries = list.filter(isValidPreset);
  const known = new Set(library.map((m) => m.id));
  const fresh: MaterialPreset[] = [];
  for (const entry of entries) {
    if (known.has(entry.id)) continue;
    known.add(entry.id);
    fresh.push(entry);
  }
  return {
    ok: true,
    fresh,
    present: entries.length - fresh.length,
    skipped: list.length - entries.length,
    // The stamp does not vouch for the speeds: the library that was exported
    // may hold an old file imported before Kerf looked. So every file is judged.
    question: ask(fresh, judge(entries)),
  };
}
