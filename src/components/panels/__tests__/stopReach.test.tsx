/**
 * STOP beside every modal surface, in every state: a pointer sequence on the button and both Stop
 * keys reach the one operator stop, which is mocked here, so this file proves dispatch and never
 * what the stop says afterwards.
 *
 * jsdom has no layout and no hit-testing. These tests prove the handler, the focus guard and the
 * stacking styles. They cannot prove that a pointer reaches STOP over a backdrop, and would pass
 * without the raise for that reason: scripts/ui-audit/stop-reach.js is that evidence.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const h = vi.hoisted(() => ({ Null: () => null }));

// Whatever a mounted dialog asks for never answers.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: new Promise(() => {}), destroy: () => Promise.resolve() }),
}));
vi.mock("../../../lib/machine/operatorStop", () => ({
  operatorStop: vi.fn(() => Promise.resolve()),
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

import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { AppState } from "../../../app/store/storeTypes";
import { operatorStop } from "../../../lib/machine/operatorStop";
import { installStopKey } from "../../../lib/stopKey";
import { SURFACES, machineBusy } from "../../../lib/__tests__/modalRegistry";
import { JobActionBar } from "../JobActionBar";
import { STOP_LAYER_Z } from "../jobBarPresentation";

const stops = vi.mocked(operatorStop);

const BASE: Partial<AppState> = {
  machineConnected: true,
  machineState: "idle",
  statusStale: false,
  motionPending: false,
  jobRunning: false,
  stopOutcome: null,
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

let uninstall: () => void;

beforeEach(() => {
  cleanup();
  useStore.setState({
    ...BASE,
    consoleLines: [],
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    openDialogs: new Set(),
  });
  stops.mockClear();
  uninstall = installStopKey();
});

afterEach(() => uninstall());

function stopButton(): HTMLButtonElement {
  const found = document.querySelectorAll<HTMLButtonElement>("[data-stop-variant]");
  expect(found).toHaveLength(1);
  return found[0];
}

const outcomeLine = () => document.querySelector<HTMLElement>('[data-testid="stop-outcome"]')!;

/** True if the mousedown's default was prevented, so focus stays where it was. */
function pointer(target: Element): boolean {
  fireEvent.pointerDown(target);
  const notPrevented = fireEvent.mouseDown(target);
  fireEvent.pointerUp(target);
  fireEvent.mouseUp(target);
  fireEvent.click(target);
  return !notPrevented;
}

const cases = [
  { name: "no modal", surface: null },
  ...SURFACES.map((surface) => ({ name: surface.name, surface })),
];

describe("STOP beside every surface", () => {
  it.each(cases)(
    "$name: pointer and both keys reach the one stop in every state",
    async ({ name, surface }) => {
      // The recovery prompt is App itself, which carries its own job bar.
      /** The job bar and the surface, open, with the place a keystroke lands in it. */
      const open = async () => {
        if (surface?.name !== "Recovery prompt") render(<JobActionBar />);
        const mounted = surface ? await surface.mount() : null;
        let target: HTMLElement = document.body;
        if (mounted) {
          const dialog = mounted.dialog();
          expect(dialog, name).not.toBeNull();
          const field = dialog!.querySelector<HTMLElement>(TEXT_FIELDS);
          target = field ?? dialog!;
          if (!field) target.setAttribute("tabindex", "-1");
        }
        return { mounted, target };
      };
      let { mounted, target } = await open();

      for (const [stateName, state] of STATES) {
        const label = `${name} / ${stateName}`;
        if (surface?.closesWhenBusy) {
          // An import window closes itself and stays closed: each state gets one freshly
          // opened with the machine idle, focus inside it.
          act(() => useStore.setState(BASE));
          cleanup();
          ({ mounted, target } = await open());
          act(() => target.focus());
        }
        const opened = target;
        act(() => useStore.setState({ ...BASE, ...state }));
        const gone = Boolean(surface?.closesWhenBusy) && machineBusy();
        if (gone) {
          // The window is gone, and the keys go to where focus really is now.
          expect(mounted!.dialog(), label).toBeNull();
          expect(mounted!.escapeClosed(), label).toBe(true);
          expect(opened.isConnected, label).toBe(false);
          target = (document.activeElement as HTMLElement | null) ?? document.body;
          expect(target, label).not.toBe(opened);
          expect(target.isConnected, label).toBe(true);
        }
        const connected = stateName !== "disconnected";
        const stop = stopButton();
        expect(stop.disabled, label).toBe(!connected);

        stops.mockClear();
        const prevented = pointer(stop);
        expect(stops.mock.calls.length, `${label} / pointer`).toBe(connected ? 1 : 0);
        if (connected) expect(prevented, `${label} / mousedown`).toBe(true);

        for (const [chordName, chord] of CHORDS) {
          stops.mockClear();
          act(() => {
            if (target !== document.body) target.focus();
          });
          act(() => {
            target.dispatchEvent(
              new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...chord })
            );
          });
          expect(stops.mock.calls.length, `${label} / ${chordName}`).toBe(connected ? 1 : 0);
        }

        if (gone) {
          expect(mounted!.dialog(), label).toBeNull();
        } else if (mounted) {
          expect(mounted.dialog(), label).not.toBeNull();
          expect(mounted.escapeClosed(), label).toBe(false);
        }

        for (const raised of [stop, outcomeLine()]) {
          expect(raised.style.position, label).toBe("relative");
          expect(raised.style.zIndex, label).toBe(String(STOP_LAYER_Z));
        }
      }
    },
    30_000
  );

  const closing = SURFACES.filter((s) => s.closesWhenBusy);
  const busyStates = STATES.filter(([name]) =>
    ["run", "hold", "door", "motionPending", "jobRunning"].includes(name)
  );
  const moments = closing.flatMap((surface) =>
    busyStates.map(([stateName, state]) => ({ name: surface.name, stateName, surface, state }))
  );

  // jsdom sends a click wherever it is told to, so what this holds is what a browser needs for
  // the click to arrive: STOP is the same enabled node, still in the page, on both sides of the
  // close. The real pointer is the walk's (b3-stop-reach.mjs).
  it.each(moments)(
    "$name closes itself as the machine enters $stateName with a STOP press under way: one stop",
    async ({ surface, state }) => {
      expect(moments).toHaveLength(15);
      render(<JobActionBar />);
      const mounted = await surface.mount();
      const dialog = mounted.dialog()!;
      const field = dialog.querySelector<HTMLElement>(TEXT_FIELDS) ?? dialog;
      if (field === dialog) dialog.setAttribute("tabindex", "-1");
      act(() => field.focus());
      expect(document.activeElement).toBe(field);

      // The press begins with the window open and the machine idle.
      const stop = stopButton();
      fireEvent.pointerDown(stop);
      expect(fireEvent.mouseDown(stop)).toBe(false);
      expect(mounted.dialog()).not.toBeNull();
      expect(stops).not.toHaveBeenCalled();

      // The machine becomes busy: the window closes itself, and that alone stops nothing.
      act(() => useStore.setState({ ...BASE, ...state }));
      expect(machineBusy()).toBe(true);
      expect(mounted.dialog()).toBeNull();
      expect(mounted.escapeClosed()).toBe(true);
      expect(field.isConnected).toBe(false);
      expect(stops).not.toHaveBeenCalled();

      // The press ends on the same STOP.
      expect(stopButton()).toBe(stop);
      expect([stop.isConnected, stop.disabled]).toEqual([true, false]);
      fireEvent.pointerUp(stop);
      fireEvent.mouseUp(stop);
      fireEvent.click(stop);
      expect(stops).toHaveBeenCalledTimes(1);

      // Focus fell out of the closed window; both keys still stop from wherever it is.
      const focus = (document.activeElement as HTMLElement | null) ?? document.body;
      expect(focus.isConnected).toBe(true);
      for (const [chordName, chord] of CHORDS) {
        stops.mockClear();
        const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...chord });
        act(() => {
          focus.dispatchEvent(event);
        });
        expect(stops.mock.calls.length, chordName).toBe(1);
        expect(event.defaultPrevented, chordName).toBe(true);
      }
      expect(mounted.dialog()).toBeNull();
    }
  );

  it.each(cases)("$name: nothing else is drawn as high as STOP", async ({ surface }) => {
    if (surface?.name !== "Recovery prompt") render(<JobActionBar />);
    if (surface) await surface.mount();
    const raised = [stopButton(), outcomeLine()] as Element[];
    const layered = Array.from(document.body.querySelectorAll<HTMLElement>("*")).filter(
      (el) => !raised.includes(el) && el.style.zIndex !== ""
    );
    // The check is not vacuous: every modal surface layers itself.
    if (surface) expect(layered.length).toBeGreaterThan(0);
    for (const el of layered) expect(Number(el.style.zIndex)).toBeLessThan(STOP_LAYER_Z);
  });
});
