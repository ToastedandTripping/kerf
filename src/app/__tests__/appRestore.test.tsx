/**
 * Work restored after a crash is unsaved work. recovery.kerf is its only copy, so Kerf asks
 * before replacing it and the file stays until the work is safe elsewhere. The app, autosave,
 * file operations and store are real, over a small disk in memory; the panels are not needed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const world = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  /** Writes to a path this matches fail. */
  full: null as RegExp | null,
  ask: vi.fn(),
  saveAs: null as string | null,
}));
const h = vi.hoisted(() => ({ Null: () => null }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: async () => "/app",
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  message: world.ask,
  open: async () => null,
  save: async () => world.saveAs,
}));
vi.mock("@tauri-apps/plugin-fs", () => {
  const { disk } = world;
  const read = (path: string) => {
    const text = disk.get(path);
    if (text === undefined) throw new Error(`No such file: ${path}`);
    return text;
  };
  return {
    mkdir: async () => {},
    exists: async (path: string) => disk.has(path),
    stat: async (path: string) => {
      read(path);
      return { mtime: new Date(1000) };
    },
    readTextFile: async (path: string) => read(path),
    writeTextFile: async (path: string, text: string) => {
      if (world.full?.test(path)) throw new Error("No space left on device");
      disk.set(path, text);
    },
    rename: async (from: string, to: string) => {
      const text = read(from);
      disk.delete(from);
      disk.set(to, text);
    },
    remove: async (path: string) => {
      read(path);
      disk.delete(path);
    },
  };
});
vi.mock("../../components/panels/PdfImportDialog", () => ({ PdfImportDialog: h.Null }));
vi.mock("../../components/topbar/MenuBar", () => ({ MenuBar: h.Null }));
vi.mock("../../components/toolbar/Toolbar", () => ({ Toolbar: h.Null }));
vi.mock("../../components/viewport/Viewport", () => ({ Viewport: h.Null }));
vi.mock("../../components/viewport/Rulers", () => ({ Rulers: h.Null }));
vi.mock("../../components/panels/LayerPanel", () => ({ LayerPanel: h.Null }));
vi.mock("../../components/panels/MaterialLibrary", () => ({ MaterialLibrary: h.Null }));
vi.mock("../../components/panels/PropertiesPanel", () => ({ PropertiesPanel: h.Null }));
vi.mock("../../components/panels/MachinePanel", () => ({ MachinePanel: h.Null }));
vi.mock("../../components/panels/JobActionBar", () => ({ JobActionBar: h.Null }));
vi.mock("../../components/bottom/StatusBar", () => ({ StatusBar: h.Null }));
vi.mock("../../components/bottom/Console", () => ({ Console: h.Null }));
vi.mock("../../components/bottom/JobPreview", () => ({ JobPreview: h.Null }));
vi.mock("../../components/panels/GrblSettingsDialog", () => ({ GrblSettingsDialog: h.Null }));
vi.mock("../../components/panels/MaterialTestDialog", () => ({ MaterialTestDialog: h.Null }));
vi.mock("../../components/panels/ImageTraceDialog", () => ({ ImageTraceDialog: h.Null }));
vi.mock("../../components/panels/DitherPreviewDialog", () => ({ DitherPreviewDialog: h.Null }));
vi.mock("../../components/panels/NestingDialog", () => ({ NestingDialog: h.Null }));
vi.mock("../../components/panels/OnboardingOverlay", () => ({
  OnboardingOverlay: h.Null,
  shouldShowOnboarding: () => false,
}));

import { render, cleanup, act, fireEvent } from "@testing-library/react";
import { useStore } from "../store";
import type { DesignObject } from "../types";
import { fileOperations } from "../../lib/fileOps";
import App from "../App";

const RECOVERY = "/app/recovery.kerf";

const shape = (id: string): DesignObject => ({
  id,
  type: "rectangle",
  name: id,
  transform: { x: 10, y: 10, width: 40, height: 30, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#000",
  strokeWidth: 1,
  opacity: 1,
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const drawn = () => useStore.getState().objects.map((o) => o.id);
const isDirty = () => useStore.getState().isDirty;
const idsIn = (path: string): string[] =>
  JSON.parse(world.disk.get(path)!).objects.map((o: { id: string }) => o.id);
const copies = () => [...world.disk.keys()].filter((path) => path.startsWith("/app/unsaved-"));

const pause = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));
async function until(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i++) await pause();
  expect(check()).toBe(true);
}
async function settle() {
  for (let i = 0; i < 10; i++) await pause();
}

/** Launch after a crash that left this work behind, and answer the prompt. */
async function relaunch(answer: "Restore" | "Discard", formatVersion?: number) {
  const project = { ...useStore.getState().toProject(), objects: [shape("crashed")] };
  if (formatVersion) project.formatVersion = formatVersion;
  world.disk.set(RECOVERY, JSON.stringify(project));
  render(<App />);
  await until(() => !!button(answer));
  fireEvent.click(button(answer)!);
  await until(() => !button(answer));
}

beforeEach(async () => {
  // setTimeout stays real, for pause.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  localStorage.clear();
  world.disk.clear();
  world.full = null;
  world.saveAs = null;
  world.ask.mockReset();
  world.ask.mockResolvedValue("Don't Save");
  useStore.setState({ openDialogs: new Set(), isDirty: false, statusMessage: null });
  await fileOperations.newProject();
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("Restore after a crash", () => {
  it("is unsaved work: New asks, and Don't Save keeps a copy and ends the offer", async () => {
    await relaunch("Restore");
    expect(drawn()).toEqual(["crashed"]);
    expect(isDirty()).toBe(true);

    await fileOperations.newProject();

    expect(world.ask).toHaveBeenCalledTimes(1);
    expect(drawn()).toEqual([]);
    expect(copies().map(idsIn)).toEqual([["crashed"]]);
    expect(world.disk.has(RECOVERY)).toBe(false);
  });

  it("Open Unsaved Copy asks before it replaces the restored work", async () => {
    useStore.getState().addObject(shape("last week"));
    await fileOperations.newProject();
    world.ask.mockClear();
    world.ask.mockResolvedValue("Cancel");
    await relaunch("Restore");

    await fileOperations.openUnsavedCopy();

    expect(world.ask).toHaveBeenCalledTimes(1);
    expect(drawn()).toEqual(["crashed"]);
    expect(idsIn(RECOVERY)).toEqual(["crashed"]);
  });

  it("stays unsaved, with its file, through a failed autosave and a failed save", async () => {
    await relaunch("Restore");
    const left = world.disk.get(RECOVERY);
    world.full = /./;
    world.saveAs = "/home/user/a.kerf";

    vi.advanceTimersByTime(60000);
    await settle();
    expect(await fileOperations.saveProject()).toBe(false);
    await settle();
    expect(isDirty()).toBe(true);
    expect(world.disk.get(RECOVERY)).toBe(left);

    world.full = null;
    expect(await fileOperations.saveProject()).toBe(true);
    expect(isDirty()).toBe(false);
    await until(() => !world.disk.has(RECOVERY));
    expect(idsIn("/home/user/a.kerf")).toEqual(["crashed"]);
  });

  it("a later autosave of the same work takes the file's place and makes no copy", async () => {
    await relaunch("Restore");
    act(() => useStore.getState().addObject(shape("added")));
    vi.advanceTimersByTime(60000);
    await until(() => idsIn(RECOVERY).length === 2);
    expect(copies()).toEqual([]);
  });

  it("a file this Kerf cannot read outlives the project drawn instead", async () => {
    await relaunch("Restore", 999);
    expect(drawn()).toEqual([]);
    expect(isDirty()).toBe(false);

    act(() => useStore.getState().addObject(shape("drawn instead")));
    await fileOperations.newProject();
    expect(idsIn(RECOVERY)).toEqual(["crashed"]);

    act(() => useStore.getState().addObject(shape("next")));
    vi.advanceTimersByTime(60000);
    await until(() => idsIn(RECOVERY)[0] === "next");
    expect(copies().map(idsIn)).toContainEqual(["crashed"]);
  });
});

describe("Discard", () => {
  it("removes the file and opens nothing", async () => {
    await relaunch("Discard");
    await until(() => !world.disk.has(RECOVERY));
    expect(drawn()).toEqual([]);
    expect(isDirty()).toBe(false);
    expect(copies()).toEqual([]);
  });
});
