/**
 * The strip that asks before Kerf closes on a running job. The stop, the connection, the ledger
 * and the stop outcome are real; only the bridge is mocked, and each `serial_stop` answers when the
 * test says.
 *
 * jsdom has no layout. `elementFromPoint` is given one here, enough to tell a strip that can be
 * pressed from one with something over it. That the strip really clears STOP on screen, and really
 * shows above a dialog, needs a browser.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const h = vi.hoisted(() => ({ closeRequested: null as (() => void) | null }));

vi.mock("@tauri-apps/api/core", () => {
  class MockChannel {
    onmessage: ((event: unknown) => void) | null = null;
  }
  return { invoke: vi.fn(), Channel: MockChannel };
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_name: string, handler: () => void) => {
    h.closeRequested = handler;
    return Promise.resolve(() => {});
  }),
}));

import { invoke } from "@tauri-apps/api/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { AppErrorBoundary } from "../../../app/AppErrorBoundary";
import { useStore } from "../../../app/store";
import { _testResetCloseGuard, installCloseGuard } from "../../../lib/closeGuard";
import * as ledger from "../../../lib/machine/activityLedger";
import { machineConnection } from "../../../lib/machine/connection";
import { _testResetJobSession } from "../../../lib/machine/jobSession";
import { resetStatusConsumer } from "../../../lib/machine/machineStatus";
import { STOP_LAYER_Z } from "../../../lib/machine/stopFailsafe";
import * as stopOutcome from "../../../lib/machine/stopOutcome";
import { installStopKey } from "../../../lib/stopKey";
import { JobActionBar } from "../../panels/JobActionBar";
import { CloseQuestion } from "../CloseQuestion";

type Args = Record<string, unknown>;
const mockInvoke = invoke as ReturnType<typeof vi.fn>;
let handlers: Record<string, (args: Args) => unknown>;
let held: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
let snapshots = 0;

const ASK = "A job is running. Stop it and close Kerf?";
const UNSAVED = "Changes from the last minute may be lost.";
const UNCONFIRMED =
  "Kerf couldn't confirm the stop. Press the machine's emergency stop, then close.";

/** The page has seen epoch 1, so only a later one is this stop's own. */
const confirmed = (epochAfter: number) => ({
  outcome: "confirmed",
  epochBefore: epochAfter - 1,
  epochAfter,
  messages: ["STOP: reset confirmed"],
});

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
        seq: ++snapshots,
        state: "idle",
        positionKind: "MPos",
        position: [0, 0, 0],
        wco: null,
        feed: 0,
        spindle: 0,
        accessory: "Unknown",
        units: "Unknown",
        // The frame it was read from, whole: START takes no other for an answer.
        raw: "<Idle|MPos:0.000,0.000,0.000|FS:0,0>",
        unknownFields: [],
        // This machine does not home. START refuses one that never said.
        homing: "off",
        motionPending: false,
      },
    }),
    serial_stop: () => new Promise((resolve, reject) => held.push({ resolve, reject })),
  };
}

const count = (cmd: string) => mockInvoke.mock.calls.filter(([name]) => name === cmd).length;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const flush = () => wait(0);

const strip = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const text = () => strip()?.querySelector("span")?.textContent;
const labels = () => [...(strip()?.querySelectorAll("button") ?? [])].map((b) => b.textContent);

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].filter((b) => b.textContent === label);
  expect(found, label).toHaveLength(1);
  return found[0];
}

async function press(label: string): Promise<void> {
  fireEvent.click(button(label));
  await flush();
}

/** Native held a close. The strip is up, and not yet painted. */
async function pressClose(): Promise<void> {
  await act(async () => h.closeRequested!());
}

/** The same, with the strip painted. */
async function openStrip(): Promise<void> {
  await pressClose();
  await wait(100);
}

/** What lies over the whole window, if anything does. */
let cover: Element | null = null;

/** Every element gets a place of its own, so a point names one element. */
function installLayout(): void {
  const all = () => [...document.querySelectorAll("*")];
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const left = all().indexOf(this);
    return { left, top: 0, width: 0, height: 0, x: left, y: 0, right: left, bottom: 0 } as DOMRect;
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number) => cover ?? all()[x] ?? null,
  });
}

let uninstallStopKey: () => void;

beforeEach(async () => {
  cleanup();
  _testResetCloseGuard();
  held = [];
  snapshots = 0;
  cover = null;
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
    isDirty: false,
    statusMessage: null,
    openDialogs: new Set(),
  });
  installLayout();
  uninstallStopKey = installStopKey();
  vi.useFakeTimers();
  installCloseGuard();
  await act(() => machineConnection.connect("/dev/ttyUSB0", 115200));
  await flush();
  act(() => useStore.setState({ jobRunning: true }));
  await flush();
  mockInvoke.mockClear();
});

afterEach(async () => {
  cleanup();
  _testResetCloseGuard();
  uninstallStopKey();
  defaultHandlers();
  handlers.serial_stop = () => confirmed(1000);
  await act(() => machineConnection.disconnect());
  Reflect.deleteProperty(document, "elementFromPoint");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("C2: a close with a job running", () => {
  it("shows the question and sends nothing to the machine", async () => {
    render(<CloseQuestion />);
    expect(strip()).toBeNull();
    await openStrip();
    expect(text()).toBe(ASK);
    expect(labels()).toEqual(["Stop and Close", "Keep Running"]);
    expect(document.activeElement).toBe(button("Keep Running"));
    expect(mockInvoke.mock.calls.map(([cmd]) => cmd)).toEqual(["close_question_shown"]);
  });

  it("says that recent changes may be lost only when there are some", async () => {
    render(<CloseQuestion />);
    await openStrip();
    expect(text()).not.toContain(UNSAVED);
    act(() => useStore.setState({ isDirty: true }));
    expect(text()).toBe(`${ASK} ${UNSAVED}`);
  });

  it("is named by its words, and is neither modal nor a backdrop", async () => {
    render(<CloseQuestion />);
    await openStrip();
    const el = strip()!;
    expect(document.getElementById(el.getAttribute("aria-labelledby")!)?.textContent).toBe(ASK);
    expect(el.hasAttribute("aria-modal")).toBe(false);
    expect(el.style.position).toBe("relative");
  });

  it("a second press brings focus back and is answered too", async () => {
    render(<CloseQuestion />);
    await openStrip();
    act(() => button("Stop and Close").focus());
    await openStrip();
    expect(document.activeElement).toBe(button("Keep Running"));
    expect(count("close_question_shown")).toBe(2);
  });
});

describe("C3: Stop and Close", () => {
  it("stops once, and closes only after the stop is confirmed", async () => {
    render(<CloseQuestion />);
    await openStrip();
    fireEvent.click(button("Stop and Close"));
    // Before any wait.
    expect(count("serial_stop")).toBe(1);
    await wait(4000);
    expect(count("close_window_now")).toBe(0);
    expect(text()).toBe("Stopping. Kerf closes when the machine confirms the stop.");
    expect(labels()).toEqual([]);
    held[0].resolve(confirmed(2));
    await flush();
    expect(count("close_window_now")).toBe(1);
    expect(count("serial_stop")).toBe(1);
  });

  it("the stop goes out ahead of everything else the press posts", async () => {
    render(<CloseQuestion />);
    await openStrip();
    mockInvoke.mockClear();
    await press("Stop and Close");
    expect(mockInvoke.mock.calls.map(([cmd]) => cmd)).toEqual(["serial_stop", "close_guard_set"]);
  });

  it("the job it ended is not reported as one that ended by itself", async () => {
    render(<CloseQuestion />);
    await openStrip();
    await press("Stop and Close");
    expect(useStore.getState().jobRunning).toBe(false);
    expect(strip()).not.toBeNull();
    expect(useStore.getState().statusMessage).toBeNull();
  });
});

describe("C4: a stop that is not confirmed", () => {
  const ANSWERS: [string, () => void][] = [
    [
      "unconfirmed",
      () => held[0].resolve({ outcome: "submittedUnconfirmed", epoch: 1, messages: ["STOP"] }),
    ],
    [
      "not sent",
      () => held[0].resolve({ outcome: "submissionFailed", epoch: 1, messages: ["STOP failed."] }),
    ],
    ["rejected", () => held[0].reject("ipc closed")],
    // What a press that joined another stop can be handed.
    ["an earlier stop's confirmed", () => held[0].resolve(confirmed(1))],
  ];

  it.each(ANSWERS)("%s: Kerf stays open until Close Anyway", async (_name, answer) => {
    render(<CloseQuestion />);
    await openStrip();
    await press("Stop and Close");
    answer();
    await flush();
    expect(text()).toBe(UNCONFIRMED);
    expect(labels()).toEqual(["Close Anyway", "Stay"]);
    expect(document.activeElement).toBe(button("Stay"));
    expect(count("close_window_now")).toBe(0);
    await press("Close Anyway");
    expect(count("close_window_now")).toBe(1);
    expect(count("serial_stop")).toBe(1);
  });

  it("Stay puts the strip away and sends nothing", async () => {
    render(<CloseQuestion />);
    await openStrip();
    await press("Stop and Close");
    ANSWERS[0][1]();
    await flush();
    mockInvoke.mockClear();
    await press("Stay");
    expect(strip()).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("Close Anyway can be pressed again when closing failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    handlers.close_window_now = () => Promise.reject(new Error("no window"));
    render(<CloseQuestion />);
    await openStrip();
    await press("Stop and Close");
    ANSWERS[0][1]();
    await flush();
    await press("Close Anyway");
    await press("Close Anyway");
    expect(count("close_window_now")).toBe(2);
    expect(count("serial_stop")).toBe(1);
  });
});

describe("C5: a stop that is never answered", () => {
  it("offers Close Anyway at 5 s, and an answer at 6 s changes nothing", async () => {
    render(<CloseQuestion />);
    await openStrip();
    await press("Stop and Close");
    await wait(4999);
    expect(labels()).toEqual([]);
    await wait(1);
    expect(text()).toBe(UNCONFIRMED);
    expect(labels()).toEqual(["Close Anyway", "Stay"]);
    await wait(1000);
    held[0].resolve(confirmed(2));
    await flush();
    expect(text()).toBe(UNCONFIRMED);
    expect(count("close_window_now")).toBe(0);
    await press("Close Anyway");
    expect(count("close_window_now")).toBe(1);
    expect(count("serial_stop")).toBe(1);
  });

  it("a new job takes down what the last one left, and its late answer closes nothing", async () => {
    render(<CloseQuestion />);
    await openStrip();
    await press("Stop and Close");
    act(() => useStore.setState({ jobRunning: true }));
    await flush();
    expect(strip()).toBeNull();
    held[0].resolve(confirmed(2));
    await flush();
    expect(count("close_window_now")).toBe(0);
  });
});

describe("C6: Keep Running", () => {
  it.each([
    ["the button", () => fireEvent.click(button("Keep Running"))],
    ["Escape", () => fireEvent.keyDown(document.activeElement!, { key: "Escape" })],
  ])("%s: no command at all, and the job goes on", async (_name, answer) => {
    render(<CloseQuestion />);
    await openStrip();
    mockInvoke.mockClear();
    answer();
    await wait(10_000);
    expect(strip()).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(useStore.getState().jobRunning).toBe(true);
  });

  it("answered before the reply went out: the answer is the reply", async () => {
    render(<CloseQuestion />);
    await pressClose();
    expect(count("close_question_shown")).toBe(0);
    await press("Keep Running");
    await wait(1000);
    expect(count("close_question_shown")).toBe(1);
  });

  it("gives focus back to where it was, but never to a button that moves the head", async () => {
    render(
      <>
        <input aria-label="name" />
        <button data-motion="">Home</button>
        <CloseQuestion />
      </>
    );
    const field = document.querySelector("input")!;
    act(() => field.focus());
    await openStrip();
    await press("Keep Running");
    expect(document.activeElement).toBe(field);

    act(() => button("Home").focus());
    await openStrip();
    await press("Keep Running");
    expect(document.activeElement).toBe(document.body);
  });
});

describe("a job from START that ends while the strip is up", () => {
  it("keeps its own message, and says that Kerf stayed open", async () => {
    act(() =>
      useStore.setState({
        jobRunning: false,
        machineState: "idle",
        statusStale: false,
        grblLaserMode: true,
        workspaceVerified: true,
        workspaceWidth: 500,
        workspaceHeight: 300,
        originTop: false,
        workCoordOffset: { x: 0, y: 0 },
        trustUnitsMm: true,
        homingSetting: "off",
        trustHomed: false,
        gcodeStale: false,
        gcodeResult: {
          gcode: "G1 X10 Y20",
          moves: [
            { x: 10, y: 20, moveType: "cut", speed: 100, power: 50 },
            { x: 50, y: 80, moveType: "cut", speed: 100, power: 50 },
          ],
          totalDistance: 100,
          cutDistance: 100,
          travelDistance: 0,
          estimatedTimeSecs: 10,
          lineCount: 1,
        },
      })
    );
    // The job's one line is answered when the test says.
    const answers: (() => void)[] = [];
    handlers.serial_job_begin = () => 1;
    handlers.serial_send = (a) =>
      new Promise((resolve) =>
        answers.push(() => resolve({ responses: ["ok"], drained: [], connId: a.conn }))
      );
    render(
      <>
        <CloseQuestion />
        <JobActionBar />
      </>
    );
    await press("START");
    expect(answers).toHaveLength(1);
    await openStrip();
    expect(text()).toContain(ASK);

    answers[0]();
    // The drain asks for the machine's state every 200 ms.
    await wait(1000);
    expect(useStore.getState().jobRunning).toBe(false);
    expect(strip()).toBeNull();
    expect(useStore.getState().statusMessage).toMatch(/^Job complete -- .+\. Kerf stayed open\.$/);
    expect(count("close_window_now")).toBe(0);
  });
});

describe("C7: the crash screen", () => {
  it("shows no question and sends no reply, so a second press closes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    function Fragile({ broken }: { broken: boolean }) {
      if (broken) throw new Error("boom");
      return null;
    }
    const app = (broken: boolean) => (
      <AppErrorBoundary>
        <Fragile broken={broken} />
        <CloseQuestion />
      </AppErrorBoundary>
    );
    const { rerender } = render(app(false));
    rerender(app(true));
    expect(document.querySelector("[data-crash-stop]")).not.toBeNull();
    await openStrip();
    await wait(5000);
    expect(strip()).toBeNull();
    expect(count("close_question_shown")).toBe(0);
    expect(count("serial_stop")).toBe(0);
  });
});

describe("C8: STOP while the strip is up", () => {
  const stopButton = () => document.querySelector<HTMLButtonElement>("[data-stop-variant]")!;
  const chord = (init: KeyboardEventInit) =>
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
      );
    });

  const PRESSES: [string, () => void][] = [
    ["a click on STOP", () => void fireEvent.click(stopButton())],
    ["Ctrl+.", () => chord({ key: ".", code: "Period", ctrlKey: true })],
    ["Shift+Esc", () => chord({ key: "Escape", code: "Escape", shiftKey: true })],
  ];

  it.each(PRESSES)("%s stops at once, and Kerf stays open", async (_name, stop) => {
    render(
      <>
        <CloseQuestion />
        <JobActionBar />
      </>
    );
    await openStrip();
    expect(strip()!.contains(document.activeElement)).toBe(true);
    stop();
    expect(count("serial_stop")).toBe(1);
    await flush();
    expect(strip()).toBeNull();
    // The stop's own line speaks.
    expect(useStore.getState().statusMessage).toBeNull();
    held[0].resolve(confirmed(2));
    await flush();
    expect(count("close_window_now")).toBe(0);
  });

  it.each(PRESSES)("%s still stops after a stop that was not confirmed", async (_name, stop) => {
    render(
      <>
        <CloseQuestion />
        <JobActionBar />
      </>
    );
    await openStrip();
    await press("Stop and Close");
    held[0].resolve({ outcome: "submittedUnconfirmed", epoch: 1, messages: ["STOP"] });
    await flush();
    expect(text()).toBe(UNCONFIRMED);
    stop();
    expect(count("serial_stop")).toBe(2);
  });

  it("is drawn above every dialog and below STOP", async () => {
    render(<CloseQuestion />);
    await openStrip();
    const z = Number(strip()!.style.zIndex);
    expect(z).toBeGreaterThan(99_999);
    expect(z).toBeLessThan(STOP_LAYER_Z);
  });

  it("keeps Tab, Enter, Space and Escape to itself, and passes every other key", async () => {
    render(<CloseQuestion />);
    await openStrip();
    const heard: string[] = [];
    const listen = (e: KeyboardEvent) => void heard.push(e.key);
    window.addEventListener("keydown", listen);
    for (const key of ["Tab", "Enter", " ", "a", "z", "Escape"]) {
      fireEvent.keyDown(button("Keep Running"), { key });
    }
    window.removeEventListener("keydown", listen);
    expect(heard).toEqual(["a", "z"]);
  });
});

describe("C11: only a strip that can be pressed replies", () => {
  it("does not reply before it has been painted", async () => {
    render(<CloseQuestion />);
    await pressClose();
    expect(strip()).not.toBeNull();
    expect(count("close_question_shown")).toBe(0);
    await wait(100);
    expect(count("close_question_shown")).toBe(1);
  });

  it("does not reply from under something else", async () => {
    render(
      <>
        <CloseQuestion />
        <div data-testid="cover" />
      </>
    );
    cover = document.querySelector('[data-testid="cover"]');
    await openStrip();
    await wait(5000);
    expect(strip()).not.toBeNull();
    expect(count("close_question_shown")).toBe(0);
  });
});
