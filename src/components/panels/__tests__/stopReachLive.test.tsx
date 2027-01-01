/**
 * The outcome line, end to end: a click on the real STOP beside a surface, the real operatorStop,
 * connection, ledger and outcome modules, with only `invoke` mocked and each `serial_stop` answering
 * when the test says.
 *
 * jsdom has no layout and no hit-testing, so this proves dispatch and strings, not that a pointer
 * reaches STOP over a backdrop: scripts/ui-audit/stop-reach.js is that evidence.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const h = vi.hoisted(() => ({ Null: () => null }));

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((event: unknown) => void) | null = null;
  }
  return { invoke: vi.fn(), Channel: MockChannel };
});
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: new Promise(() => {}), destroy: () => Promise.resolve() }),
}));

// App's heavy children, for the recovery-prompt entry. JobActionBar stays real.
vi.mock("../../../lib/autoSave", () => ({
  startAutoSave: vi.fn(),
  checkRecoveryFile: vi.fn(() =>
    Promise.resolve({ project: { version: 1, objects: [], layers: [] }, timestamp: 1 })
  ),
  clearRecoveryFile: vi.fn(),
}));
vi.mock("../../topbar/MenuBar", () => ({ MenuBar: h.Null }));
vi.mock("../../toolbar/Toolbar", () => ({ Toolbar: h.Null }));
vi.mock("../../viewport/Viewport", () => ({ Viewport: h.Null }));
vi.mock("../../viewport/Rulers", () => ({ Rulers: h.Null }));
vi.mock("../LayerPanel", () => ({ LayerPanel: h.Null }));
vi.mock("../MaterialLibrary", () => ({ MaterialLibrary: h.Null }));
vi.mock("../PropertiesPanel", () => ({ PropertiesPanel: h.Null }));
vi.mock("../MachinePanel", () => ({ MachinePanel: h.Null }));
vi.mock("../../bottom/StatusBar", () => ({ StatusBar: h.Null }));
vi.mock("../../bottom/JobPreview", () => ({ JobPreview: h.Null }));
vi.mock("../OnboardingOverlay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../OnboardingOverlay")>()),
  shouldShowOnboarding: () => false,
}));

import { invoke } from "@tauri-apps/api/core";
import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import * as ledger from "../../../lib/machine/activityLedger";
import * as stopOutcome from "../../../lib/machine/stopOutcome";
import { machineConnection } from "../../../lib/machine/connection";
import { resetStatusConsumer } from "../../../lib/machine/machineStatus";
import { _testResetJobSession } from "../../../lib/machine/jobSession";
import { SURFACES } from "../../../lib/__tests__/modalRegistry";
import { JobActionBar } from "../JobActionBar";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

type Args = Record<string, unknown>;
let handlers: Record<string, (args: Args) => unknown>;
let held: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
let seq = 0;

// As the job bar draws each answer: the headline, a space, then the rest.
const PENDING =
  "Stopping If the laser is still running, press the machine's emergency stop button.";
const UNCERTAIN = "Press the machine's emergency stop now. Kerf couldn't confirm the stop.";
const CONFIRMED =
  "Stopped. Check the laser. The controller was reset. Kerf can't see the laser itself.";

const confirmed = (epochAfter: number) => ({
  outcome: "confirmed",
  epochBefore: epochAfter - 1,
  epochAfter,
  messages: ["STOP: reset confirmed"],
});

const ANSWERS: [string, unknown][] = [
  ["unconfirmed", { outcome: "submittedUnconfirmed", epoch: 1, messages: ["STOP: unconfirmed"] }],
  ["not sent", { outcome: "submissionFailed", epoch: 1, messages: ["STOP failed."] }],
];

function defaultHandlers(): void {
  handlers = {
    serial_connect: () => ({ banner: "Grbl 1.1h ['$' for help]", connId: 1 }),
    serial_send: (a) => ({
      responses: a.command === "$$" ? ["$30=1000", "$32=1", "ok"] : ["ok"],
      drained: [],
      connId: a.conn,
    }),
    serial_get_status: (a) => ({
      status: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
      events: [],
      kind: "report",
      connId: a.conn,
      snapshot: {
        epoch: 1,
        seq: ++seq,
        state: "idle",
        positionKind: "MPos",
        position: [0, 0, 0],
        wco: null,
        feed: 0,
        spindle: 0,
        accessory: "Unknown",
        units: "Unknown",
        raw: "<Idle>",
        unknownFields: [],
        motionPending: false,
      },
    }),
    serial_stop: () => new Promise((resolve, reject) => held.push({ resolve, reject })),
  };
}

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const serialStops = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "serial_stop").length;
const line = () => document.querySelector<HTMLElement>('[data-testid="stop-outcome"]')!;
const stopButton = () => document.querySelector<HTMLButtonElement>("[data-stop-variant]")!;

function expectRegion(text: string, label: string): void {
  const region = line();
  expect(region.getAttribute("role"), label).toBe("status");
  expect(region.getAttribute("aria-live"), label).toBe("assertive");
  expect(region.getAttribute("aria-atomic"), label).toBe("true");
  expect(region.textContent, label).toBe(text);
}

/** One click: one `serial_stop`, and the pending line before any microtask runs. */
function clickStop(label: string) {
  const before = serialStops();
  fireEvent.click(stopButton());
  expect(serialStops() - before, label).toBe(1);
  expectRegion(PENDING, label);
  return held[held.length - 1];
}

beforeEach(() => {
  cleanup();
  held = [];
  seq = 0;
  mockInvoke.mockReset();
  defaultHandlers();
  mockInvoke.mockImplementation((cmd: string, args: Args) =>
    Promise.resolve(handlers[cmd]?.(args))
  );
  localStorage.clear();
  ledger._testResetLedger();
  stopOutcome._testResetStopOutcome();
  resetStatusConsumer();
  _testResetJobSession();
  useStore.setState({
    consoleLines: [],
    machineConnected: false,
    machineState: "disconnected",
    jobRunning: false,
    grblLaserMode: false,
    openDialogs: new Set(),
  });
});

afterEach(async () => {
  defaultHandlers();
  handlers.serial_stop = () => confirmed(1000);
  await act(() => machineConnection.disconnect());
  vi.useRealTimers();
});

const cases = [
  { name: "no modal", surface: null },
  ...["Preferences", "Onboarding", "Recovery prompt"].map((name) => ({
    name,
    surface: SURFACES.find((s) => s.name === name)!,
  })),
];

describe("the outcome line through the real stop", () => {
  it.each(cases)("$name", async ({ name, surface }) => {
    // The recovery prompt is App itself, which carries its own job bar.
    if (surface?.name !== "Recovery prompt") render(<JobActionBar />);
    // Mounted on real timers: the recovery entry waits on one.
    const mounted = surface ? await surface.mount() : null;
    vi.useFakeTimers();
    await act(() => machineConnection.connect("/dev/ttyUSB0", 115200));
    await flush();
    expectRegion("", `${name} / before any stop`);

    // Confirmed, then cleared by the next command.
    let answer = clickStop(`${name} / confirmed`);
    answer.resolve(confirmed(2));
    await flush();
    expectRegion(CONFIRMED, `${name} / confirmed`);
    await act(async () => {
      await machineConnection.send("$$");
    });
    await flush();
    expectRegion("", `${name} / cleared by a send`);

    for (const [answerName, reply] of ANSWERS) {
      answer = clickStop(`${name} / ${answerName}`);
      answer.resolve(reply);
      await flush();
      expectRegion(UNCERTAIN, `${name} / ${answerName}`);
    }

    answer = clickStop(`${name} / rejected`);
    answer.reject("ipc closed");
    await flush();
    expectRegion(UNCERTAIN, `${name} / rejected`);

    // Overdue, then a late confirmation of the same stop.
    answer = clickStop(`${name} / overdue`);
    await act(() => vi.advanceTimersByTimeAsync(6999));
    expectRegion(PENDING, `${name} / 6999 ms`);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expectRegion(UNCERTAIN, `${name} / 7000 ms`);
    expect(stopButton().getAttribute("data-stop-variant")).toBe("solid");
    answer.resolve(confirmed(3));
    await flush();
    expectRegion(CONFIRMED, `${name} / late`);

    if (mounted) {
      expect(mounted.dialog(), name).not.toBeNull();
      expect(mounted.escapeClosed(), name).toBe(false);
    }
  });
});
