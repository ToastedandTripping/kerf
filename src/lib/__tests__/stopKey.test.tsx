/**
 * The keyboard STOP, driven by real KeyboardEvents through the DOM's dispatch, React and every
 * listener, with only `invoke` mocked. What this cannot show: that a browser, WebKitGTK or an
 * input method delivers a chord to the page at all.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const h = vi.hoisted(() => ({
  /** Invoke commands and store writes, in the order they happen. */
  log: [] as string[],
  Null: () => null,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: new Promise(() => {}), destroy: () => Promise.resolve() }),
}));

// App's heavy children, for the recovery-prompt entry. JobActionBar and Console stay real.
vi.mock("../../lib/autoSave", () => ({
  startAutoSave: vi.fn(),
  checkRecoveryFile: vi.fn(() =>
    Promise.resolve({ project: { version: 1, objects: [], layers: [] }, timestamp: 1 })
  ),
  clearRecoveryFile: vi.fn(),
}));
vi.mock("../../components/topbar/MenuBar", () => ({ MenuBar: h.Null }));
vi.mock("../../components/toolbar/Toolbar", () => ({ Toolbar: h.Null }));
vi.mock("../../components/viewport/Viewport", () => ({ Viewport: h.Null }));
vi.mock("../../components/viewport/Rulers", () => ({ Rulers: h.Null }));
vi.mock("../../components/panels/LayerPanel", () => ({ LayerPanel: h.Null }));
vi.mock("../../components/panels/MaterialLibrary", () => ({ MaterialLibrary: h.Null }));
vi.mock("../../components/panels/PropertiesPanel", () => ({ PropertiesPanel: h.Null }));
vi.mock("../../components/panels/MachinePanel", () => ({ MachinePanel: h.Null }));
vi.mock("../../components/bottom/StatusBar", () => ({ StatusBar: h.Null }));
vi.mock("../../components/bottom/JobPreview", () => ({ JobPreview: h.Null }));
vi.mock("../../components/panels/OnboardingOverlay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../components/panels/OnboardingOverlay")>()),
  shouldShowOnboarding: () => false,
}));

import { invoke } from "@tauri-apps/api/core";
import { render, cleanup, fireEvent, act, screen } from "@testing-library/react";
import { useStore } from "../../app/store";
import type { AppState } from "../../app/store/storeTypes";
import { Console } from "../../components/bottom/Console";
import { JobActionBar } from "../../components/panels/JobActionBar";
import { ShortcutOverlay } from "../../components/panels/ShortcutOverlay";
import { installKeepAwake } from "../machine/keepAwake";
import { beginJobSession, _testResetJobSession } from "../machine/jobSession";
import { installStopKey } from "../stopKey";
import { SURFACES, machineBusy, scanModalFiles, type Surface } from "./modalRegistry";

const invokeMock = vi.mocked(invoke);

function fakeInvoke(cmd: string): Promise<unknown> {
  h.log.push(`invoke:${cmd}`);
  switch (cmd) {
    case "serial_stop":
      return Promise.resolve({ outcome: "submittedUnconfirmed", messages: [] });
    case "serial_job_begin":
      return Promise.resolve(7);
    case "keep_awake_acquire":
    case "keep_awake_release":
      return Promise.resolve(undefined);
    default:
      // Whatever a mounted dialog asks for never answers.
      return new Promise(() => {});
  }
}

const serialStops = () => invokeMock.mock.calls.filter(([cmd]) => cmd === "serial_stop").length;

const BASE: Partial<AppState> = {
  machineConnected: true,
  machineState: "idle",
  statusStale: false,
  motionPending: false,
  jobRunning: false,
  trustHomed: true,
  trustObserved: true,
  showConsole: false,
};

/** The plan's state table (Design E), as the store holds each one. */
const STATES: [string, Partial<AppState>][] = [
  ["disconnected", { machineConnected: false, machineState: "disconnected", statusStale: true }],
  ["idle", {}],
  ["run", { machineState: "run" }],
  ["hold", { machineState: "hold" }],
  ["door", { machineState: "door" }],
  ["alarm", { machineState: "alarm" }],
  ["stale", { statusStale: true }],
  ["motionPending", { motionPending: true }],
  ["jobRunning", { jobRunning: true }],
];

const CHORDS: [string, KeyboardEventInit][] = [
  ["Ctrl+.", { key: ".", code: "Period", ctrlKey: true }],
  ["Shift+Esc", { key: "Escape", code: "Escape", shiftKey: true }],
];

const TEXT_FIELDS =
  'input:not([type]), input[type="text"], input[type="number"], input[type="search"], input[type="password"], textarea';

function enterState(state: Partial<AppState>): void {
  act(() => useStore.setState({ ...BASE, consoleLines: [], ...state }));
  // keep-awake's own calls while the state was set up are not part of the press
  invokeMock.mockClear();
  h.log.length = 0;
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

const settle = () => act(async () => {});

function focusOn(target: HTMLElement): void {
  if (target === document.body) (document.activeElement as HTMLElement | null)?.blur();
  else target.focus();
}

/** Mount a surface and pick where the keystroke lands: its first text field, else its root. */
async function mountSurface(surface: Surface) {
  const mounted = await surface.mount();
  const dialog = mounted.dialog();
  expect(dialog, surface.name).not.toBeNull();
  const field = dialog!.querySelector<HTMLElement>(TEXT_FIELDS);
  const target = field ?? dialog!;
  if (!field) target.setAttribute("tabindex", "-1");
  return { mounted, target };
}

let uninstall: () => void;

beforeAll(() => installKeepAwake());

beforeEach(() => {
  cleanup();
  _testResetJobSession();
  invokeMock.mockImplementation(((cmd: string) => fakeInvoke(cmd)) as typeof invoke);
  useStore.setState({
    ...BASE,
    consoleLines: [],
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    openDialogs: new Set(),
  });
  invokeMock.mockClear();
  h.log.length = 0;
  uninstall = installStopKey();
});

afterEach(() => {
  uninstall();
  vi.restoreAllMocks();
});

describe("the modal registry", () => {
  it("has an entry for every file that renders aria-modal (the scan is not vacuous)", () => {
    const files = scanModalFiles();
    expect(files.length).toBeGreaterThanOrEqual(17);
    expect(files).toEqual(
      expect.arrayContaining([
        "components/panels/SettingsDialog.tsx",
        "components/panels/ShortcutOverlay.tsx",
        "app/App.tsx",
      ])
    );
    expect([...new Set(SURFACES.map((s) => s.file))].sort()).toEqual([...files].sort());
  });

  it("marks the three import windows, and no other surface, as closing when the machine is busy", () => {
    expect(SURFACES.filter((s) => s.closesWhenBusy).map((s) => s.name)).toEqual([
      "SVG import",
      "Image import",
      "PDF import",
    ]);
    // The marked files are the ones that use the gate, so a new import window cannot go unmarked.
    const gated = scanModalFiles().filter((file) =>
      /useImportGate\(/.test(fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8"))
    );
    expect(
      SURFACES.filter((s) => s.closesWhenBusy)
        .map((s) => s.file)
        .sort()
    ).toEqual(gated.sort());
    const busy = STATES.filter(([, state]) => {
      enterState(state);
      return machineBusy();
    }).map(([name]) => name);
    expect(busy).toEqual(["run", "hold", "door", "motionPending", "jobRunning"]);
  });

  it.each(SURFACES)("$name mounts an open aria-modal element", async (surface) => {
    const mounted = await surface.mount();
    expect(mounted.dialog()?.getAttribute("aria-modal")).toBe("true");
  });
});

describe("matrix: every surface x every state x both chords", () => {
  const cases = [
    { name: "no modal", surface: null },
    ...SURFACES.map((surface) => ({ name: surface.name, surface })),
  ];

  it.each(cases)(
    "$name",
    async ({ name, surface }) => {
      let { mounted, target } = surface
        ? await mountSurface(surface)
        : { mounted: null, target: document.body };
      const bubble = vi.fn();
      const laterCapture = vi.fn();
      window.addEventListener("keydown", bubble);
      window.addEventListener("keydown", laterCapture, true);
      try {
        for (const [stateName, state] of STATES) {
          for (const [chordName, chord] of CHORDS) {
            const label = `${name} / ${stateName} / ${chordName}`;
            if (surface?.closesWhenBusy) {
              // An import window closes itself and stays closed: each press gets one freshly
              // opened with the machine idle, which then enters the state.
              enterState({});
              cleanup();
              ({ mounted, target } = await mountSurface(surface));
              focusOn(target);
            }
            const opened = target;
            enterState(state);
            const gone = Boolean(surface?.closesWhenBusy) && machineBusy();
            if (gone) {
              // The window is gone, and the key goes to where focus really is now.
              expect(mounted!.dialog(), label).toBeNull();
              expect(mounted!.escapeClosed(), label).toBe(true);
              expect(opened.isConnected, label).toBe(false);
              target = (document.activeElement as HTMLElement | null) ?? document.body;
              expect(target, label).not.toBe(opened);
            } else {
              focusOn(target);
            }
            expect(document.activeElement, label).toBe(target);
            const value = (target as HTMLInputElement).value;

            const event = press(target, chord);

            expect(serialStops(), label).toBe(stateName === "disconnected" ? 0 : 1);
            expect(event.defaultPrevented, label).toBe(true);
            expect(bubble, label).not.toHaveBeenCalled();
            expect(laterCapture, label).not.toHaveBeenCalled();
            await settle();
            expect((target as HTMLInputElement).value, label).toBe(value);
            expect(target.isConnected, label).toBe(true);
            if (gone) {
              // The stop did not bring it back.
              expect(mounted!.dialog(), label).toBeNull();
            } else if (mounted) {
              expect(mounted.dialog(), label).not.toBeNull();
              expect(mounted.escapeClosed(), label).toBe(false);
            }
          }
        }
      } finally {
        window.removeEventListener("keydown", bubble);
        window.removeEventListener("keydown", laterCapture, true);
      }
    },
    30_000
  );
});

const STOP_KEYS: [string, KeyboardEventInit][] = [
  ["Ctrl+.", { key: ".", ctrlKey: true }],
  ["Meta+.", { key: ".", metaKey: true }],
  ["US Ctrl+Shift+.", { key: ">", code: "Period", ctrlKey: true, shiftKey: true }],
  ["AZERTY Ctrl+Shift+.", { key: ".", code: "Comma", ctrlKey: true, shiftKey: true }],
  ["Shift+Esc", { key: "Escape", shiftKey: true }],
  ["Ctrl+. while composing", { key: ".", ctrlKey: true, isComposing: true }],
  ["Shift+Esc while composing", { key: "Escape", shiftKey: true, isComposing: true }],
];

const OTHER_KEYS: [string, KeyboardEventInit][] = [
  ["plain .", { key: ".", code: "Period" }],
  ["Alt+.", { key: ".", code: "Period", altKey: true }],
  ["Dvorak Ctrl+V", { key: "v", code: "Period", ctrlKey: true }],
  ["plain Escape", { key: "Escape" }],
  ["Ctrl+Shift+Esc", { key: "Escape", ctrlKey: true, shiftKey: true }],
  ["Alt+Shift+Esc", { key: "Escape", altKey: true, shiftKey: true }],
  ["Meta+Shift+Esc", { key: "Escape", metaKey: true, shiftKey: true }],
  [
    "taken by the input method, Ctrl held",
    { key: "Process", code: "Period", keyCode: 229, ctrlKey: true, isComposing: true },
  ],
  [
    "taken by the input method, Shift held",
    { key: "Process", code: "Escape", keyCode: 229, shiftKey: true, isComposing: true },
  ],
];

function FocusTargets() {
  return (
    <div data-testid="focus-targets">
      <textarea data-testid="t-textarea" defaultValue="abc" />
      <select data-testid="t-select">
        <option>a</option>
      </select>
      <div data-testid="t-editable" contentEditable suppressContentEditableWarning tabIndex={0}>
        abc
      </div>
      {/* the canvas text editor's shape: it stops propagation (Viewport.tsx) */}
      <textarea data-testid="t-swallowing" onKeyDown={(e) => e.stopPropagation()} />
      <Console />
    </div>
  );
}

describe("focus and key variants", () => {
  const names = ["Preferences", "Command palette", "Material test", "Recovery prompt"];
  const cases = [
    { name: "no modal", surface: null },
    ...names.map((name) => ({ name, surface: SURFACES.find((s) => s.name === name)! })),
  ];

  it.each(cases)(
    "$name: stop keys stop from every kind of focus, other keys do not",
    async ({ name, surface }) => {
      if (surface) await surface.mount();
      act(() => useStore.setState({ showConsole: true }));
      const view = render(<FocusTargets />);
      const consoleInput = view
        .getByTestId("focus-targets")
        .querySelector<HTMLInputElement>('input[placeholder="Enter G-code command..."]');
      const targets: [string, HTMLElement][] = [
        ["body", document.body],
        ["textarea", view.getByTestId("t-textarea")],
        ["select", view.getByTestId("t-select")],
        ["contenteditable", view.getByTestId("t-editable")],
        ["textarea that stops propagation", view.getByTestId("t-swallowing")],
        ["console input", consoleInput!],
      ];

      for (const [targetName, target] of targets) {
        for (const [keyName, key] of STOP_KEYS) {
          const label = `${name} / ${targetName} / ${keyName}`;
          enterState({ showConsole: true });
          focusOn(target);
          expect(document.activeElement, label).toBe(target);
          const event = press(target, key);
          expect(serialStops(), label).toBe(1);
          expect(event.defaultPrevented, label).toBe(true);
          await settle();
        }
        for (const [keyName, key] of OTHER_KEYS) {
          const label = `${name} / ${targetName} / ${keyName}`;
          enterState({ showConsole: true });
          // plain Escape closes the palette; put it back for the next key
          if (name === "Command palette") {
            act(() => useStore.getState().openDialog("commandPalette"));
          }
          focusOn(target);
          const event = press(target, key);
          expect(serialStops(), label).toBe(0);
          expect(event.defaultPrevented, label).toBe(false);
          await settle();
        }
      }
    },
    30_000
  );

  it.each(SURFACES.filter((s) => s.closesOnEscape))(
    "$name still closes on plain Escape",
    async (surface) => {
      const { mounted, target } = await mountSurface(surface);
      expect(mounted.escapeClosed()).toBe(false);
      focusOn(target);
      press(target, { key: "Escape" });
      expect(mounted.escapeClosed()).toBe(true);
      expect(serialStops()).toBe(0);
    }
  );

  it.each(CHORDS)("%s stops inside a real composition sequence", async (_name, chord) => {
    const input = render(<input />).container.querySelector("input")!;
    input.focus();
    fireEvent.compositionStart(input);
    press(input, { ...chord, isComposing: true });
    fireEvent.compositionEnd(input);
    expect(serialStops()).toBe(1);
    await settle();
  });
});

function release(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keyup", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe("one hold, one stop", () => {
  /** Each chord as its parts: the key alone, the modifier, and the two together. */
  const HOLDS: [string, KeyboardEventInit, KeyboardEventInit, KeyboardEventInit][] = [
    [
      "Ctrl+.",
      { key: ".", code: "Period" },
      { key: "Control", code: "ControlLeft", ctrlKey: true },
      { key: ".", code: "Period", ctrlKey: true },
    ],
    [
      "Shift+Esc",
      { key: "Escape", code: "Escape" },
      { key: "Shift", code: "ShiftLeft", shiftKey: true },
      { key: "Escape", code: "Escape", shiftKey: true },
    ],
  ];

  const repeatsOf = (init: KeyboardEventInit, times: number) =>
    Array.from({ length: times }, () => press(document.body, { ...init, repeat: true }));

  it.each(HOLDS)(
    "%s: a hold that began before it was a chord stops, once",
    async (_name, key, modifier, chord) => {
      press(document.body, key);
      press(document.body, modifier);
      expect(serialStops()).toBe(0);

      const repeats = repeatsOf(chord, 5);
      expect(serialStops()).toBe(1);
      expect(repeats.every((event) => event.defaultPrevented)).toBe(true);
      await settle();
    }
  );

  it.each(CHORDS)("%s: a fresh chord held through many repeats stops once", async (_n, chord) => {
    press(document.body, chord);
    const repeats = repeatsOf(chord, 20);
    expect(serialStops()).toBe(1);
    expect(repeats.every((event) => event.defaultPrevented)).toBe(true);
    await settle();
  });

  it.each(CHORDS)("%s: release and press again stops again", async (_name, chord) => {
    press(document.body, chord);
    release(document.body, chord);
    press(document.body, chord);
    expect(serialStops()).toBe(2);
    await settle();
  });

  it.each(CHORDS)("%s: a fresh press stops with no keyup in between", async (_name, chord) => {
    press(document.body, chord);
    press(document.body, chord);
    expect(serialStops()).toBe(2);
    await settle();
  });

  it.each(CHORDS)("%s: a keyup ends the hold, and is left alone", async (_name, chord) => {
    const seen = vi.fn();
    window.addEventListener("keyup", seen);
    try {
      press(document.body, chord);
      const up = release(document.body, { key: "a" });
      expect(seen).toHaveBeenCalledTimes(1);
      expect(up.defaultPrevented).toBe(false);
      repeatsOf(chord, 3);
      expect(serialStops()).toBe(2);
    } finally {
      window.removeEventListener("keyup", seen);
    }
    await settle();
  });

  it.each(CHORDS)("%s: only a fresh other key ends the hold, not a repeat", async (_n, chord) => {
    press(document.body, chord);
    press(document.body, { key: "a", repeat: true });
    repeatsOf(chord, 3);
    expect(serialStops()).toBe(1);

    press(document.body, { key: "a" });
    repeatsOf(chord, 3);
    expect(serialStops()).toBe(2);
    await settle();
  });

  it.each(CHORDS)("%s: a press refused while disconnected does not count", async (_n, chord) => {
    enterState({ machineConnected: false, machineState: "disconnected" });
    press(document.body, chord);
    repeatsOf(chord, 3);
    expect(serialStops()).toBe(0);

    act(() => useStore.setState({ machineConnected: true, machineState: "idle" }));
    repeatsOf(chord, 3);
    expect(serialStops()).toBe(1);
    await settle();
  });

  it.each(CHORDS)("%s: uninstalling forgets the hold", async (_name, chord) => {
    press(document.body, chord);
    uninstall();
    uninstall = installStopKey();
    repeatsOf(chord, 3);
    expect(serialStops()).toBe(2);
    await settle();
  });

  it.each(CHORDS)("%s: the window losing focus ends the hold", async (_name, chord) => {
    press(document.body, chord);
    act(() => {
      window.dispatchEvent(new FocusEvent("blur"));
    });
    repeatsOf(chord, 1);
    expect(serialStops()).toBe(2);
    await settle();
  });

  it.each(CHORDS)("%s: an element's blur does not end the hold", async (_name, chord) => {
    const input = render(<input />).container.querySelector("input")!;
    const seen = vi.fn();
    window.addEventListener("blur", seen, true);
    try {
      input.focus();
      press(input, chord);
      act(() => input.blur());
      expect(seen).toHaveBeenCalled();
      repeatsOf(chord, 3);
      expect(serialStops()).toBe(1);
    } finally {
      window.removeEventListener("blur", seen, true);
    }
    await settle();
  });
});

/** Press STOP one way and return what happened, in order, up to the dispatch of serial_stop. */
async function pathToStop(
  state: Partial<AppState>,
  action: () => void,
  prepare?: () => Promise<void>
): Promise<string[]> {
  enterState(state);
  await prepare?.();
  invokeMock.mockClear();
  h.log.length = 0;
  const unsubscribe = useStore.subscribe((next, previous) => {
    const now = next as unknown as Record<string, unknown>;
    const was = previous as unknown as Record<string, unknown>;
    h.log.push(`write:${Object.keys(now).filter((k) => now[k] !== was[k])}`);
  });
  action();
  unsubscribe();
  const stopAt = h.log.indexOf("invoke:serial_stop");
  const path = h.log.slice(0, stopAt === -1 ? h.log.length : stopAt + 1);
  await settle();
  return path;
}

const invokesOf = (log: string[]) => log.filter((entry) => entry.startsWith("invoke:"));
const clickStop = () => fireEvent.click(screen.getByText("STOP"));

describe("the same path as the STOP button", () => {
  it.each(CHORDS)("%s: same IPC and store writes in every state", async (chordName, chord) => {
    render(<JobActionBar />);
    for (const [stateName, state] of STATES) {
      const label = `${stateName} / ${chordName}`;
      const byButton = await pathToStop(state, clickStop);
      const byKey = await pathToStop(state, () => press(document.body, chord));

      expect(byKey, label).toEqual(byButton);
      const expected =
        stateName === "disconnected"
          ? []
          : state.jobRunning
            ? ["invoke:keep_awake_release", "invoke:serial_stop"]
            : ["invoke:serial_stop"];
      expect(invokesOf(byKey), label).toEqual(expected);
      if (state.jobRunning) {
        expect(byKey, label).toContain("write:jobRunning");
      }
    }
  });

  it.each(CHORDS)("%s cancels the active session first, as the button does", async (_n, chord) => {
    const withSession = async () => {
      _testResetJobSession();
      const session = (await beginJobSession("Job"))!;
      const cancel = session.cancel.bind(session);
      session.cancel = () => {
        h.log.push("cancel");
        cancel();
      };
    };
    render(<JobActionBar />);
    const byButton = await pathToStop({ jobRunning: true }, clickStop, withSession);
    const byKey = await pathToStop(
      { jobRunning: true },
      () => press(document.body, chord),
      withSession
    );

    expect(byKey).toEqual(byButton);
    expect(byKey.filter((entry) => !entry.startsWith("write:"))).toEqual([
      "cancel",
      "invoke:keep_awake_release",
      "invoke:serial_stop",
    ]);
  });
});

describe("installing the Stop keys", () => {
  it("two installs are one capture listener, and one uninstall removes it", async () => {
    uninstall();
    const add = vi.spyOn(window, "addEventListener");
    installStopKey();
    const remove = installStopKey();
    expect(add.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
    expect(add).toHaveBeenCalledWith("keydown", expect.any(Function), { capture: true });
    expect(add.mock.calls.filter(([type]) => type === "keyup")).toHaveLength(1);
    expect(add).toHaveBeenCalledWith("keyup", expect.any(Function), { capture: true });

    press(document.body, CHORDS[0][1]);
    expect(serialStops()).toBe(1);
    await settle();

    remove();
    press(document.body, CHORDS[0][1]);
    expect(serialStops()).toBe(1);
  });

  it("main.tsx installs keep-awake, then the Stop keys, before React renders", () => {
    const main = fs.readFileSync(path.resolve(__dirname, "../../main.tsx"), "utf8");
    const keepAwake = main.indexOf("\ninstallKeepAwake();");
    const stopKeys = main.indexOf("\ninstallStopKey();");
    expect(keepAwake).toBeGreaterThan(-1);
    expect(stopKeys).toBeGreaterThan(keepAwake);
    expect(main.indexOf("ReactDOM.createRoot")).toBeGreaterThan(stopKeys);
  });
});

describe("the ? sheet", () => {
  it("lists both Stop keys under Machine", () => {
    useStore.getState().openDialog("shortcuts");
    render(<ShortcutOverlay />);
    expect(screen.getByText("Machine")).toBeTruthy();
    const row = screen.getByText("Ctrl+. / ⌘. / Shift+Esc").parentElement!;
    expect(row.textContent).toBe("STOP (sends a controller reset)Ctrl+. / ⌘. / Shift+Esc");
  });
});
