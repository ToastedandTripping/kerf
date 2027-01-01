/**
 * Tab order in the Properties panel, with the real global shortcut handler
 * mounted. Fields come first in the DOM and the panel's buttons after them, so
 * the next number is typed in the next field. From a button in the panel Tab
 * goes on to the next control, so none of them is left to the mouse.
 *
 * jsdom does not move focus on Tab, so pressTab() does what the browser does:
 * dispatch the key and, unless a handler prevented it, focus the next control
 * in DOM order. That order is the browser's only while no element carries a
 * tabindex, which one test asserts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { useKeyboardShortcuts } from "../../../lib/shortcuts";
import { PropertiesPanel } from "../PropertiesPanel";

function makeObject(id: string, type: DesignObject["type"]): DesignObject {
  return {
    id,
    type,
    name: `Object ${id}`,
    transform: { x: 10, y: 10, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
  };
}

const get = (id: string) => useStore.getState().objects.find((o) => o.id === id)!;

function Harness() {
  useKeyboardShortcuts();
  return <PropertiesPanel />;
}

function renderSelected(type: DesignObject["type"]) {
  useStore.getState().addObject(makeObject("a", type));
  useStore.getState().addObject(makeObject("b", type));
  useStore.getState().setSelectedIds(["a"]);
  return render(<Harness />);
}

/** The control beside a row's text label. */
function field(label: string): HTMLElement {
  const next = screen.getByText(label, { selector: "span" }).nextElementSibling as HTMLElement;
  // The Layer row wraps its swatch and select in one box.
  return next.matches("input, select") ? next : next.querySelector<HTMLElement>("select")!;
}

function focus(el: HTMLElement) {
  act(() => el.focus());
}

function pressTab({ shift = false } = {}) {
  const from = document.activeElement as HTMLElement;
  if (!fireEvent.keyDown(from, { key: "Tab", shiftKey: shift })) return;
  const stops = Array.from(
    document.querySelectorAll<HTMLElement>("input, select, textarea, button")
  ).filter((el) => !el.hasAttribute("disabled"));
  const next = stops[stops.indexOf(from) + (shift ? -1 : 1)];
  if (next) focus(next);
}

/** Type into whatever has focus: each key reaches the global handler first. */
function typeText(text: string) {
  const el = document.activeElement as HTMLElement;
  for (const key of text) fireEvent.keyDown(el, { key });
  if (el instanceof HTMLInputElement) fireEvent.change(el, { target: { value: text } });
}

beforeEach(() => {
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    redoStack: [],
    _propertyEditSnapshot: null,
  });
});

afterEach(cleanup);

describe("Properties panel Tab order", () => {
  it("Tab from W lands on H, and digits typed there leave the layer alone", () => {
    renderSelected("rectangle");
    focus(field("W"));
    pressTab();
    expect(document.activeElement).toBe(field("H"));

    typeText("30");
    expect(get("a").transform.height).toBe(30);
    expect(get("a").layerIndex).toBe(0);
    expect(useStore.getState().selectedIds).toEqual(["a"]);
  });

  it("Tab from Name lands on X", () => {
    renderSelected("rectangle");
    focus(field("Name"));
    pressTab();
    expect(document.activeElement).toBe(field("X"));
  });

  it("walks every field of a rectangle without stopping on a button", () => {
    renderSelected("rectangle");
    fireEvent.click(screen.getByRole("button", { name: /Appearance/ }));
    const chain = [
      "Name",
      "X",
      "Y",
      "W",
      "H",
      "Angle",
      "Radius",
      "Layer",
      "Power Scale",
      "Stroke",
      "Stroke width",
      "Opacity",
    ];
    focus(field(chain[0]));
    for (const label of chain.slice(1)) {
      pressTab();
      expect(document.activeElement, `Tab should reach ${label}`).toBe(field(label));
    }
    expect(useStore.getState().selectedIds).toEqual(["a"]);
  });

  for (const type of ["rectangle", "text", "image"] as const) {
    it(`${type}: the lock, unit and Appearance buttons follow every field`, () => {
      const { container } = renderSelected(type);
      fireEvent.click(screen.getByRole("button", { name: /Appearance/ }));
      const fields = Array.from(container.querySelectorAll("input, select, textarea"));
      const buttons = [
        screen.getByTitle(/proportions$/),
        screen.getByTitle(/^Switch to/),
        screen.getByRole("button", { name: /Appearance/ }),
      ];
      for (const button of buttons) {
        for (const el of fields) {
          expect(
            el.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
          ).toBeTruthy();
        }
      }
      expect(container.querySelector("[tabindex]")).toBeNull();
    });
  }

  const byName = (name: string | RegExp) => screen.getByRole("button", { name });
  const unitButton = () => screen.getByTitle(/^Switch to/);
  const lockButton = () => screen.getByTitle(/proportions$/);

  /** From `from`, each Tab reaches the next of `then` and the selection stays. */
  function tabsThrough(from: HTMLElement, then: (() => HTMLElement)[]) {
    focus(from);
    for (const next of then) {
      pressTab();
      expect(document.activeElement).toBe(next());
    }
    expect(useStore.getState().selectedIds).toEqual(["a"]);
  }

  it("text: Tab goes on past the align buttons, to every button there is", () => {
    renderSelected("text");
    tabsThrough(field("Size"), [
      () => byName("Align text left"),
      () => byName("Align text centre"),
      () => byName("Align text right"),
      () => screen.getByRole("combobox", { name: "Font" }),
      () => byName(/Appearance/),
      unitButton,
      lockButton,
    ]);
  });

  it("image: Tab goes on past Preview Dither", () => {
    renderSelected("image");
    tabsThrough(byName("Preview Dither"), [() => byName(/Appearance/), unitButton, lockButton]);
  });

  it("Shift+Tab goes back from button to button", () => {
    renderSelected("rectangle");
    focus(lockButton());
    pressTab({ shift: true });
    expect(document.activeElement).toBe(unitButton());
    pressTab({ shift: true });
    expect(document.activeElement).toBe(byName(/Appearance/));
    expect(useStore.getState().selectedIds).toEqual(["a"]);
  });

  it("from the panel's last button Tab does what it did: it steps the shape", () => {
    renderSelected("rectangle");
    focus(lockButton());
    pressTab();
    expect(useStore.getState().selectedIds).toEqual(["b"]);
  });

  it("the lock and unit buttons still work from their new place", () => {
    renderSelected("rectangle");
    const lock = screen.getByTitle(/proportions$/);
    const pressed = lock.getAttribute("aria-pressed");
    fireEvent.click(lock);
    expect(lock.getAttribute("aria-pressed")).not.toBe(pressed);
    fireEvent.click(lock);

    const unit = screen.getByTitle(/^Switch to/);
    const title = unit.getAttribute("title");
    fireEvent.click(unit);
    expect(unit.getAttribute("title")).not.toBe(title);
    fireEvent.click(unit);
  });
});
