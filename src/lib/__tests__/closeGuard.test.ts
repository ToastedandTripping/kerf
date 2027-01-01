/**
 * What the page tells native about closing, and what it does with a held close. The strip itself is
 * closeQuestion.test.tsx; the decision and the exit's stop are tested in window_close.rs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const h = vi.hoisted(() => ({
  heard: new Map<string, () => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, handler: () => void) => {
    h.heard.set(name, handler);
    return Promise.resolve(() => {});
  }),
}));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../../app/store";
import {
  _testResetCloseGuard,
  closeReason,
  getCloseView,
  installCloseGuard,
  JOB_ENDED_TEXT,
} from "../closeGuard";
import { _testResetLedger, stopReserve } from "../machine/activityLedger";
import { endJobOnAlarm } from "../machine/machineStatus";

const mockInvoke = vi.mocked(invoke);
const calls = (cmd: string) => mockInvoke.mock.calls.filter(([name]) => name === cmd);
/** What native was told, in order. */
const told = () =>
  calls("close_guard_set").map(([, args]) => args as { armed: boolean; seq: number });
const words = () => told().map(({ armed }) => armed);
const task = () => new Promise<void>((done) => setTimeout(done, 0));
/** Two tasks: the second comes after any the guard set in the first turn. */
async function settle(): Promise<void> {
  await task();
  await task();
}

async function job(running: boolean): Promise<void> {
  useStore.getState().setJobRunning(running);
  await settle();
}

/** Native held a close and says so. */
async function pressClose(): Promise<void> {
  h.heard.get("kerf-close-requested")!();
  await settle();
}

beforeEach(async () => {
  _testResetCloseGuard();
  _testResetLedger();
  h.heard.clear();
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue(undefined);
  vi.mocked(listen).mockClear();
  useStore.setState({
    jobRunning: false,
    machineConnected: true,
    machineState: "idle",
    statusMessage: null,
  });
  installCloseGuard();
  await settle();
});

afterEach(() => {
  _testResetCloseGuard();
  vi.restoreAllMocks();
});

describe("the reason to ask", () => {
  it("is a running job, and nothing else", () => {
    expect(closeReason({ jobRunning: true })).toBe("job");
    expect(closeReason({ jobRunning: false })).toBeNull();
  });
});

describe("what native is told", () => {
  it("hears each change once, each word newer than the last", async () => {
    expect(words()).toEqual([false]);
    await job(true);
    useStore.getState().setJobProgress(40);
    await settle();
    expect(words()).toEqual([false, true]);
    await job(false);
    expect(words()).toEqual([false, true, false]);
    const seqs = told().map(({ seq }) => seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(3);
  });

  it("C10: a second job arms again", async () => {
    await job(true);
    await job(false);
    await job(true);
    expect(words()).toEqual([false, true, false, true]);
    await pressClose();
    expect(getCloseView()?.phase).toBe("ask");
  });

  it("is installed once, however often it is asked for", async () => {
    installCloseGuard();
    installCloseGuard();
    await job(true);
    expect(words()).toEqual([false, true]);
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it("starts from a number that a page before a reload cannot have passed", () => {
    // Counted from the clock: one word a millisecond could not keep up with it.
    expect(told()[0].seq).toBeGreaterThan(Date.now() - 60_000);
  });

  it("nothing is posted ahead of what cleared the flag", async () => {
    await job(true);
    mockInvoke.mockClear();
    useStore.getState().setJobRunning(false);
    // Still in the turn a stop is dispatched in.
    expect(mockInvoke).not.toHaveBeenCalled();
    await settle();
    expect(words()).toEqual([false]);
  });
});

describe("a held close", () => {
  it("with the job over by then: closes at once, with no question", async () => {
    await pressClose();
    expect(getCloseView()).toBeNull();
    expect(calls("close_window_now")).toHaveLength(1);
    expect(calls("serial_stop")).toHaveLength(0);
  });

  it("with a job running: a question, and nothing sent", async () => {
    await job(true);
    mockInvoke.mockClear();
    await pressClose();
    expect(getCloseView()).toEqual({ phase: "ask", request: 1 });
    await pressClose();
    expect(getCloseView()).toEqual({ phase: "ask", request: 2 });
    // The reply is the strip's to give, and no strip is mounted here.
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});

describe("the job ends while the question is up", () => {
  beforeEach(async () => {
    await job(true);
    await pressClose();
  });

  it("by itself: the question goes and the status line says why Kerf is still open", async () => {
    await job(false);
    expect(getCloseView()).toBeNull();
    expect(JOB_ENDED_TEXT).toBe("The job ended, so Kerf stayed open.");
    expect(useStore.getState().statusMessage).toBe(JOB_ENDED_TEXT);
    expect(calls("close_window_now")).toHaveLength(0);
  });

  it("with words of its own, set after the flag drops: they stay, and Kerf's follow", async () => {
    useStore.getState().setJobRunning(false);
    await Promise.resolve();
    await Promise.resolve();
    useStore.getState().setStatusMessage("Job complete -- 12:03");
    await settle();
    expect(useStore.getState().statusMessage).toBe("Job complete -- 12:03. Kerf stayed open.");
  });

  it("an older message is not taken for the job's own", async () => {
    useStore.getState().setStatusMessage("Imported card.svg -- 4 shapes");
    await job(false);
    expect(useStore.getState().statusMessage).toBe(JOB_ENDED_TEXT);
  });

  it("by an alarm: nothing is said over it", async () => {
    endJobOnAlarm();
    await settle();
    expect(getCloseView()).toBeNull();
    expect(useStore.getState().statusMessage).toBeNull();
  });

  it("and another job starts at once: nothing is said about the first", async () => {
    useStore.getState().setJobRunning(false);
    await Promise.resolve();
    await Promise.resolve();
    useStore.getState().setJobRunning(true);
    await settle();
    expect(useStore.getState().statusMessage).toBeNull();
  });

  it("by a stop: the question goes, and the stop's own line speaks", async () => {
    useStore.getState().setJobRunning(false);
    stopReserve(); // as every stop does, in the same turn
    await settle();
    expect(getCloseView()).toBeNull();
    expect(useStore.getState().statusMessage).toBeNull();
  });

  it("by a lost cable: Kerf does not say that the job ended", async () => {
    useStore.getState().setMachineConnected(false);
    await job(false);
    expect(getCloseView()).toBeNull();
    expect(useStore.getState().statusMessage).toBeNull();
  });
});

describe("when the page cannot reach native", () => {
  it("nothing throws, and the guard keeps working", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockInvoke.mockRejectedValue(new Error("no bridge"));
    await job(true);
    await pressClose();
    expect(getCloseView()?.phase).toBe("ask");
    expect(warned).toHaveBeenCalled();
  });
});

/** The joins no unit test can run: native's builder and the page's root. */
describe("the wiring, read from the source", () => {
  const ROOT = path.resolve(__dirname, "../../..");
  const read = (file: string) =>
    fs
      .readFileSync(path.join(ROOT, file), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");

  it("native: the handler, the state, the three commands and the exit", () => {
    const lib = read("src-tauri/src/lib.rs");
    for (const text of [
      ".manage(CloseGuard::default())",
      ".on_window_event(window_close::on_window_event)",
      "commands::window_close::close_guard_set,",
      "commands::window_close::close_question_shown,",
      "commands::window_close::close_window_now,",
      ".build(tauri::generate_context!())",
      "app.run(|app, event| window_close::on_run_event(app, &event));",
    ]) {
      expect(lib.split(text).length - 1, text).toBe(1);
    }
    expect(read("src-tauri/src/commands/window_close.rs")).toContain('"kerf-close-requested"');
  });

  it("the page: the guard is installed, and the strip is under the menu bar", () => {
    const app = read("src/app/App.tsx");
    expect(app).toContain("useEffect(installCloseGuard, []);");
    expect(app).toMatch(/<MenuBar \/>\s*<CloseQuestion \/>/);
  });
});
