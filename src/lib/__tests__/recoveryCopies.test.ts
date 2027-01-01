/**
 * Don't Save keeps a copy for a week and ends the offer at the next launch. A crash is
 * still offered. The real autosave, file operations and store run here over a small disk
 * in memory, and a restart loads every module afresh with the disk and localStorage kept.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const RECOVERY = "/app/recovery.kerf";
const LIST_KEY = "kerf-unsaved-copies";
const DAY = 24 * 60 * 60 * 1000;
const START = new Date("2026-03-01T10:00:00Z").getTime();

const world = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  /** When each file was last written. A file put there by a test has none, and says 0. */
  times: new Map<string, number>(),
  /** Writes to a path this matches leave half a file and fail, as a full disk does. */
  full: null as RegExp | null,
  /** Writes to a path this matches wait here with half the file written. */
  held: null as { path: RegExp; until: Promise<void> } | null,
  answer: "Don't Save",
  picked: null as string | null,
  saveAs: null as string | null,
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));
vi.mock("@tauri-apps/api/path", () => ({
  appDataDir: async () => "/app",
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  message: async () => world.answer,
  open: async () => world.picked,
  save: async () => world.saveAs,
}));
vi.mock("@tauri-apps/plugin-fs", () => {
  const { disk, times } = world;
  const write = (path: string, text: string, at = Date.now()) => {
    disk.set(path, text);
    times.set(path, at);
  };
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
      return { mtime: new Date(times.get(path) ?? 0) };
    },
    readTextFile: async (path: string) => read(path),
    readFile: async () => new Uint8Array(),
    // Nothing in Kerf lists the folder. Here so that code which does can be caught.
    readDir: async () => [...disk.keys()].map((path) => ({ name: path.replace("/app/", "") })),
    writeTextFile: async (path: string, text: string) => {
      const half = text.slice(0, text.length / 2);
      if (world.full?.test(path)) {
        write(path, half);
        throw new Error("No space left on device");
      }
      if (world.held?.path.test(path)) {
        write(path, half);
        await world.held.until;
      }
      write(path, text);
    },
    rename: async (from: string, to: string) => {
      const text = read(from);
      disk.delete(from);
      write(to, text, times.get(from));
    },
    remove: async (path: string) => {
      read(path);
      disk.delete(path);
    },
  };
});

async function launch() {
  // Clearing the timers also puts the pretend clock back to the day the test is run.
  const now = Date.now();
  vi.clearAllTimers();
  vi.setSystemTime(now);
  vi.resetModules();
  const { useStore } = await import("../../app/store");
  const { fileOperations } = await import("../fileOps");
  const autoSave = await import("../autoSave");
  await autoSave.startAutoSave(60000);
  return { useStore, fileOperations, ...autoSave };
}
type Kerf = Awaited<ReturnType<typeof launch>>;

/** Draw one rectangle, named so that the projects can be told apart. */
function draw({ useStore }: Kerf, id: string) {
  useStore.getState().addObject({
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
}

const drawn = ({ useStore }: Kerf) => useStore.getState().objects.map((o) => o.id);
const asSaved = ({ useStore }: Kerf) => JSON.parse(JSON.stringify(useStore.getState().toProject()));
const consoleText = ({ useStore }: Kerf) =>
  useStore
    .getState()
    .consoleLines.map((l) => l.text)
    .join("\n");
const copies = () => [...world.disk.keys()].filter((path) => path.startsWith("/app/unsaved-"));
const idsIn = (path: string): string[] =>
  JSON.parse(world.disk.get(path)!).objects.map((o: { id: string }) => o.id);
const listed = (): { name: string }[] => JSON.parse(localStorage.getItem(LIST_KEY) ?? "[]");

/** Let everything that is not held finish. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
}

/** One autosave, all the way to the disk. */
async function autosave() {
  world.disk.delete(RECOVERY);
  vi.advanceTimersByTime(60000);
  await vi.waitFor(() => expect(world.disk.has(RECOVERY)).toBe(true));
}

beforeEach(() => {
  // setImmediate and the timers of waitFor stay real.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(START);
  localStorage.clear();
  world.disk.clear();
  world.times.clear();
  world.full = null;
  world.held = null;
  world.answer = "Don't Save";
  world.picked = null;
  world.saveAs = null;
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("Don't Save", () => {
  it("R1: is not offered at the next launch, and one copy equal to the project is kept", async () => {
    let kerf = await launch();
    draw(kerf, "a");
    await autosave();
    draw(kerf, "after the last autosave");
    const refused = asSaved(kerf);

    await kerf.fileOperations.newProject();
    expect(drawn(kerf)).toEqual([]);

    kerf = await launch();
    expect(await kerf.checkRecoveryFile()).toBeNull();
    expect(copies()).toHaveLength(1);
    expect(JSON.parse(world.disk.get(copies()[0])!)).toEqual(refused);
  });

  it("R1: the console says where the copy is, once", async () => {
    const kerf = await launch();
    for (const id of ["a", "b"]) {
      draw(kerf, id);
      await kerf.fileOperations.newProject();
    }
    const told = consoleText(kerf).split(
      "Kerf keeps what you didn't save for a week. File > Open Unsaved Copy opens the most " +
        "recent one. Older ones are the unsaved files in /app, and File > Open can open them."
    );
    expect(told).toHaveLength(2);
  });

  it("R2: an autosave already under way does not bring recovery.kerf back", async () => {
    const kerf = await launch();
    draw(kerf, "a");
    let release = () => {};
    world.held = { path: /recovery\.kerf\.tmp$/, until: new Promise((go) => (release = go)) };
    vi.advanceTimersByTime(60000);
    await vi.waitFor(() => expect(world.disk.has(`${RECOVERY}.tmp`)).toBe(true));

    const replaced = kerf.fileOperations.newProject();
    await vi.waitFor(() => expect(drawn(kerf)).toEqual([]));
    await settle();
    release();
    await replaced;
    await vi.waitFor(() => expect(world.disk.has(`${RECOVERY}.tmp`)).toBe(false));
    await settle();

    expect(world.disk.has(RECOVERY)).toBe(false);
  });

  it("R5: two refusals at the same moment keep both", async () => {
    const kerf = await launch();
    for (const id of ["a", "b"]) {
      draw(kerf, id);
      await kerf.fileOperations.newProject();
    }
    expect(copies().map(idsIn)).toEqual([["a"], ["b"]]);
    expect(listed()).toHaveLength(2);
  });

  it("R6: a copy that cannot be written keeps recovery.kerf, and New still goes ahead", async () => {
    let kerf = await launch();
    draw(kerf, "a");
    await autosave();
    world.full = /unsaved-/;

    await kerf.fileOperations.newProject();
    expect(drawn(kerf)).toEqual([]);
    expect(consoleText(kerf)).toContain("Kerf couldn't keep a copy of what you didn't save");
    // Half a copy would hold the room the next autosave needs.
    expect(copies()).toEqual([]);
    expect(listed()).toEqual([]);

    kerf = await launch();
    expect((await kerf.checkRecoveryFile())?.project.objects.map((o) => o.id)).toEqual(["a"]);
  });
});

describe("a crash", () => {
  it("R3: is offered at the next launch, also after an earlier refusal", async () => {
    let kerf = await launch();
    draw(kerf, "refused");
    await autosave();
    await kerf.fileOperations.newProject();
    draw(kerf, "lost");
    await autosave();

    kerf = await launch();
    expect((await kerf.checkRecoveryFile())?.project.objects.map((o) => o.id)).toEqual(["lost"]);
  });

  it("R3: is offered when Don't Save was pressed but the file picker was cancelled", async () => {
    const kerf = await launch();
    draw(kerf, "a");
    await autosave();

    await kerf.fileOperations.openProject();

    expect(drawn(kerf)).toEqual(["a"]);
    expect(world.disk.has(RECOVERY)).toBe(true);
    expect(copies()).toEqual([]);
  });

  it("R3: is offered when Don't Save was pressed but the chosen file was refused", async () => {
    const kerf = await launch();
    draw(kerf, "a");
    await autosave();
    world.picked = "/home/user/newer.kerf";
    world.disk.set(world.picked, JSON.stringify({ ...asSaved(kerf), formatVersion: 999 }));

    await kerf.fileOperations.openProject();

    expect(drawn(kerf)).toEqual(["a"]);
    expect(world.disk.has(RECOVERY)).toBe(true);
  });
});

describe("cleaning up at launch", () => {
  it("R4: day 6 is kept, day 8 is removed, and a file Kerf did not list is never touched", async () => {
    const unlisted = "/app/unsaved-2020-01-01T00-00-00-000Z.kerf";
    world.disk.set(unlisted, "somebody else's");
    const kerf = await launch();
    draw(kerf, "day 8");
    await kerf.fileOperations.newProject();
    vi.setSystemTime(START + 2 * DAY);
    draw(kerf, "day 6");
    await kerf.fileOperations.newProject();
    expect(copies()).toHaveLength(3);

    vi.setSystemTime(START + 8 * DAY);
    await launch();
    await vi.waitFor(() => expect(listed()).toHaveLength(1));
    await settle();

    expect(world.disk.get(unlisted)).toBe("somebody else's");
    const kept = copies().filter((path) => path !== unlisted);
    expect(kept.map(idsIn)).toEqual([["day 6"]]);
  });

  it("R4: a damaged list cannot reach a file outside the app's folder", async () => {
    const outside = "/app/../project.kerf";
    world.disk.set(outside, "a saved project");
    world.disk.set("/app/unsaved-old.kerf", "an old copy");
    localStorage.setItem(
      LIST_KEY,
      JSON.stringify([
        null,
        { name: "../project.kerf", at: 0, whole: true, written: 0 },
        { name: "unsaved-old.kerf", at: 0, whole: true, written: 0 },
      ])
    );
    await launch();
    // The good entry goes, so the cleaning did run.
    await vi.waitFor(() => expect(world.disk.has("/app/unsaved-old.kerf")).toBe(false));
    await settle();
    expect(world.disk.has(outside)).toBe(true);
  });
});

describe("recovery.kerf that holds other work than the open project", () => {
  /** A was refused, its copy could not be written, and B is open. */
  async function keptOnPurpose() {
    const kerf = await launch();
    draw(kerf, "A");
    await autosave();
    world.full = /unsaved-/;
    await kerf.fileOperations.newProject();
    world.full = null;
    draw(kerf, "B");
    return kerf;
  }

  it("stays when the open project is refused", async () => {
    const kerf = await keptOnPurpose();
    await kerf.fileOperations.newProject();
    expect(copies().map(idsIn)).toEqual([["B"]]);
    expect(idsIn(RECOVERY)).toEqual(["A"]);
  });

  it("stays when the open project is saved", async () => {
    const kerf = await keptOnPurpose();
    world.saveAs = "/home/user/b.kerf";
    expect(await kerf.fileOperations.saveProject()).toBe(true);
    await settle();
    expect(idsIn(RECOVERY)).toEqual(["A"]);
  });

  it("is kept as a copy before an autosave of the open project takes its place", async () => {
    await keptOnPurpose();
    vi.advanceTimersByTime(60000);
    await vi.waitFor(() => expect(idsIn(RECOVERY)).toEqual(["B"]));
    expect(copies().map(idsIn)).toEqual([["A"]]);
  });

  it("says so in the status line and in the console", async () => {
    const kerf = await keptOnPurpose();
    vi.advanceTimersByTime(60000);
    await vi.waitFor(() => expect(idsIn(RECOVERY)).toEqual(["B"]));
    const kept = "Kerf kept your earlier unsaved work. File > Open Unsaved Copy.";
    expect(kerf.useStore.getState().statusMessage).toBe(kept);
    expect(consoleText(kerf)).toContain(kept);
    await kerf.fileOperations.openUnsavedCopy();
    expect(drawn(kerf)).toEqual(["A"]);
  });

  it.each([
    ["cut short", (whole: string) => whole.slice(0, whole.length / 2)],
    ["not a project", () => "null"],
    ["without layers", (whole: string) => JSON.stringify({ ...JSON.parse(whole), layers: 1 })],
    [
      "from a newer Kerf",
      (whole: string) => JSON.stringify({ ...JSON.parse(whole), formatVersion: 999 }),
    ],
  ])("a file %s is kept, but never the one Open Unsaved Copy picks", async (_what, spoil) => {
    const kerf = await launch();
    draw(kerf, "good");
    await kerf.fileOperations.newProject();
    vi.setSystemTime(START + 1000);
    const spoilt = spoil(world.disk.get(copies()[0])!);
    world.disk.set(RECOVERY, spoilt);
    draw(kerf, "B");
    vi.advanceTimersByTime(60000);
    await vi.waitFor(() => expect(copies()).toHaveLength(2));
    await vi.waitFor(() => expect(idsIn(RECOVERY)).toEqual(["B"]));

    expect(world.disk.get(copies()[1])).toBe(spoilt);
    expect(consoleText(kerf)).toContain(
      `Kerf can't read an earlier recovery file as a project. It is kept for a week as ${copies()[1]}.`
    );
    expect(kerf.useStore.getState().statusMessage).toBeNull();
    await kerf.fileOperations.openUnsavedCopy();
    expect(drawn(kerf)).toEqual(["good"]);
  });

  it("the open project's own autosaves make no copies, and Save removes them", async () => {
    const kerf = await launch();
    draw(kerf, "a");
    await autosave();
    draw(kerf, "b");
    vi.advanceTimersByTime(60000);
    await vi.waitFor(() => expect(idsIn(RECOVERY)).toEqual(["a", "b"]));
    expect(copies()).toEqual([]);

    world.saveAs = "/home/user/b.kerf";
    await kerf.fileOperations.saveProject();
    await vi.waitFor(() => expect(world.disk.has(RECOVERY)).toBe(false));
  });
});

describe("a copy the person has made their own", () => {
  /** Two refusals. The second is never touched, and its going shows the clean-up ran. */
  async function twoCopies() {
    const kerf = await launch();
    for (const id of ["mine", "left alone"]) {
      draw(kerf, id);
      await kerf.fileOperations.newProject();
      vi.setSystemTime(Date.now() + 1000);
    }
    const [mine, other] = copies();
    return { kerf, mine, other };
  }

  async function dayEight(other: string) {
    vi.setSystemTime(START + 8 * DAY);
    const kerf = await launch();
    await vi.waitFor(() => expect(world.disk.has(other)).toBe(false));
    await settle();
    return kerf;
  }

  it("Save into it takes it off the list, and the saved work outlives the week", async () => {
    const { kerf, mine, other } = await twoCopies();
    world.picked = mine;
    await kerf.fileOperations.openProject();
    draw(kerf, "added");
    expect(await kerf.fileOperations.saveProject()).toBe(true);
    expect(listed().map((c) => `/app/${c.name}`)).toEqual([other]);

    await dayEight(other);
    expect(idsIn(mine)).toEqual(["mine", "added"]);
  });

  it("Save As over it does the same", async () => {
    const { kerf, mine, other } = await twoCopies();
    draw(kerf, "saved as");
    world.saveAs = mine;
    expect(await kerf.fileOperations.saveProjectAs()).toBe(true);
    expect(listed().map((c) => `/app/${c.name}`)).toEqual([other]);

    await dayEight(other);
    expect(idsIn(mine)).toEqual(["saved as"]);
  });

  it("is kept when the list could not be written and Recent Files has forgotten it", async () => {
    const { kerf, mine, other } = await twoCopies();
    draw(kerf, "saved as");
    world.saveAs = mine;
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const saved = await kerf.fileOperations.saveProjectAs();
    setItem.mockRestore();
    expect(saved).toBe(true);
    expect(listed()).toHaveLength(2);
    expect(localStorage.getItem("kerf-recent-files")).toBeNull();

    await dayEight(other);
    expect(idsIn(mine)).toEqual(["saved as"]);
  });

  it("is kept while it is in Recent Files, even if nothing was saved into it", async () => {
    const { kerf, mine, other } = await twoCopies();
    world.picked = mine;
    await kerf.fileOperations.openProject();

    await dayEight(other);
    expect(idsIn(mine)).toEqual(["mine"]);
  });

  it("is kept while it is the open project", async () => {
    const { kerf, mine, other } = await twoCopies();
    world.picked = mine;
    await kerf.fileOperations.openProject();
    localStorage.removeItem("kerf-recent-files");
    vi.setSystemTime(START + 8 * DAY);

    const { removeOldCopies } = await import("../recoveryCopies");
    await removeOldCopies();

    expect(world.disk.has(other)).toBe(false);
    expect(idsIn(mine)).toEqual(["mine"]);
  });
});

describe("File > Open Unsaved Copy", () => {
  it("opens the newest copy marked unsaved, with no file of its own, and keeps the copy", async () => {
    const kerf = await launch();
    for (const id of ["older", "newer"]) {
      draw(kerf, id);
      await kerf.fileOperations.newProject();
      vi.setSystemTime(Date.now() + 1000);
    }

    await kerf.fileOperations.openUnsavedCopy();

    expect(drawn(kerf)).toEqual(["newer"]);
    expect(kerf.useStore.getState().isDirty).toBe(true);
    expect(kerf.useStore.getState().projectPath).toBeNull();
    expect(copies()).toHaveLength(2);
  });

  it("with unsaved work open, Don't Save keeps that work and opens the earlier copy", async () => {
    const kerf = await launch();
    draw(kerf, "earlier");
    await kerf.fileOperations.newProject();
    vi.setSystemTime(START + 1000);
    draw(kerf, "open now");

    await kerf.fileOperations.openUnsavedCopy();

    expect(drawn(kerf)).toEqual(["earlier"]);
    expect(copies().map(idsIn)).toEqual([["earlier"], ["open now"]]);
  });

  it("Cancel leaves the open work alone", async () => {
    const kerf = await launch();
    draw(kerf, "earlier");
    await kerf.fileOperations.newProject();
    draw(kerf, "open now");
    world.answer = "Cancel";

    await kerf.fileOperations.openUnsavedCopy();

    expect(drawn(kerf)).toEqual(["open now"]);
    expect(copies()).toHaveLength(1);
  });

  it("never opens a copy that was cut off while it was being written", async () => {
    world.disk.set("/app/unsaved-half.kerf", '{"objects":[');
    localStorage.setItem(
      LIST_KEY,
      JSON.stringify([{ name: "unsaved-half.kerf", at: START, whole: false }])
    );
    const kerf = await launch();
    await kerf.fileOperations.openUnsavedCopy();
    expect(kerf.useStore.getState().statusMessage).toBe("There is no unsaved copy to open.");
  });

  it("a copy that has gone from the disk says so and leaves the open work alone", async () => {
    const kerf = await launch();
    draw(kerf, "a");
    await kerf.fileOperations.newProject();
    world.disk.delete(copies()[0]);
    draw(kerf, "open now");

    await kerf.fileOperations.openUnsavedCopy();

    expect(kerf.useStore.getState().statusMessage).toBe("The unsaved copy could not be opened.");
    expect(drawn(kerf)).toEqual(["open now"]);
    expect(copies()).toEqual([]);
  });
});
