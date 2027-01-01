/**
 * Design values of the Properties panel and the toolbar: spoken names, the
 * label column, group spacing, the aspect lock, hit areas and the active tool.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { Toolbar } from "../../toolbar/Toolbar";
import { PropertiesPanel } from "../PropertiesPanel";

function makeObject(type: DesignObject["type"]): DesignObject {
  return {
    id: "a",
    type,
    name: "Object a",
    transform: { x: 10, y: 10, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex: 0,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#4a90e2",
    strokeWidth: 1,
    opacity: 1,
    imageAdjustments:
      type === "image"
        ? { brightness: 0, contrast: 0, gamma: 1, invert: false, removeBackground: true }
        : undefined,
  };
}

/** The panel with one object selected and Appearance open, so every field shows. */
function renderPanel(type: DesignObject["type"]) {
  useStore.getState().addObject(makeObject(type));
  useStore.getState().setSelectedIds(["a"]);
  const view = render(<PropertiesPanel />);
  fireEvent.click(screen.getByRole("button", { name: /Appearance/ }));
  return view;
}

const label = (text: string) => screen.getByText(text, { selector: "span" });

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

describe("Properties field names", () => {
  const geometry = ["Name", "X position", "Y position", "Width", "Height", "Angle"];
  const laser = ["Layer", "Power Scale"];
  const appearance = ["Stroke", "Stroke width", "Opacity"];
  const names = {
    rectangle: [...geometry, "Radius", ...laser, ...appearance],
    text: [...geometry, ...laser, "Content", "Size", "Font", ...appearance],
    image: [
      ...geometry,
      ...laser,
      ...["Brightness", "Contrast", "Gamma", "Invert", "Remove Bg", "Tolerance"],
      ...appearance,
    ],
  };

  for (const type of ["rectangle", "text", "image"] as const) {
    it(`names every field of a ${type}`, () => {
      const { container } = renderPanel(type);
      const found = Array.from(container.querySelectorAll("input, select, textarea")).map((el) =>
        el.getAttribute("aria-label")
      );
      expect(found).toEqual(names[type]);
    });
  }
});

describe("Properties layout values", () => {
  it("has one 72px label column, so Stroke width stays on one line", () => {
    renderPanel("rectangle");
    for (const text of ["Name", "Angle", "Layer", "Stroke", "Stroke width", "Opacity"]) {
      expect(label(text).getAttribute("style"), text).toContain("72px");
    }
  });

  it("ends the Name row and the Angle row with the same 8px gap", () => {
    renderPanel("rectangle");
    expect(label("Name").parentElement!.style.marginBottom).toBe("8px");
    expect(label("Angle").parentElement!.parentElement!.style.marginBottom).toBe("8px");
  });

  it("draws the aspect lock as a link, joined only while locked, with one spoken name", () => {
    renderPanel("rectangle");
    const lock = screen.getByRole("button", { name: "Keep proportions" });
    expect(lock.style.width).toBe("28px");
    expect(lock.textContent).toBe("");
    expect(lock.getAttribute("aria-pressed")).toBe("false");
    expect(lock.querySelectorAll("path")).toHaveLength(1);

    fireEvent.click(lock);
    expect(screen.getByRole("button", { name: "Keep proportions" })).toBe(lock);
    expect(lock.getAttribute("aria-pressed")).toBe("true");
    expect(lock.querySelectorAll("path")).toHaveLength(2);
  });

  it("says in the lock's tooltip what a press will do, in the words of its name", () => {
    renderPanel("rectangle");
    const lock = screen.getByRole("button", { name: "Keep proportions" });
    expect(lock.title).toBe("Keep proportions");
    fireEvent.click(lock);
    expect(lock.title).toBe("Stop keeping proportions");
  });

  it("names the align buttons aloud, each still showing its letter", () => {
    renderPanel("text");
    for (const [name, letter] of [
      ["Align text left", "L"],
      ["Align text centre", "C"],
      ["Align text right", "R"],
    ]) {
      expect(screen.getByRole("button", { name }).textContent).toBe(letter);
    }
  });

  it("gives the align buttons and the stroke swatch 24px targets", () => {
    renderPanel("text");
    for (const name of ["Align text left", "Align text centre", "Align text right"]) {
      const button = screen.getByRole("button", { name });
      expect(button.style.minWidth).toBe("24px");
      expect(button.style.minHeight).toBe("24px");
      expect(button.getAttribute("aria-pressed")).toBe(String(name === "Align text left"));
      // the three share the row beside the label
      expect(button.parentElement!.getAttribute("style")).toMatch(/flex: 1|flex-grow: 1/);
    }
    expect((screen.getByLabelText("Stroke") as HTMLElement).style.height).toBe("24px");
    expect(screen.getByTitle(/^Switch to/).style.minHeight).toBe("24px");
  });

  it("toggles Invert and Remove Bg from their words", () => {
    renderPanel("image");
    const adjustments = () => useStore.getState().objects[0].imageAdjustments!;
    fireEvent.click(label("Invert"));
    expect(adjustments().invert).toBe(true);
    fireEvent.click(label("Remove Bg"));
    expect(adjustments().removeBackground).toBe(false);
  });
});

describe("Toolbar active tool", () => {
  it("has the light blue glyph and a ring, and no idle tool has either", () => {
    useStore.setState({ activeTool: "text" });
    render(<Toolbar />);
    const active = screen.getByRole("button", { name: "Text", pressed: true });
    expect(active.style.color).toBe("var(--accent-text)");
    expect(active.style.boxShadow).toBe("inset 0 0 0 1px var(--accent)");
    const idle = screen.getAllByRole("button", { pressed: false });
    expect(idle).toHaveLength(8);
    for (const button of idle) {
      expect(button.style.color).toBe("var(--text-secondary)");
      expect(button.style.boxShadow).toBe("none");
    }
  });
});

describe("Typing in a Properties box", () => {
  const box = (name: string) => screen.getByRole<HTMLInputElement>("spinbutton", { name });
  const type = (name: string, text: string) =>
    fireEvent.change(box(name), { target: { value: text } });
  const brightness = () => useStore.getState().objectsById.get("a")!.imageAdjustments!.brightness;

  it("keeps a minus until the rest of the number comes", () => {
    renderPanel("image");
    type("Brightness", "30");
    // A number box that holds only "-" gives its text as "".
    type("Brightness", "");
    expect(box("Brightness").value).toBe("");
    expect(brightness()).toBe(30);
    type("Brightness", "-20");
    expect(box("Brightness").value).toBe("-20");
    expect(brightness()).toBe(-20);
  });

  it("shows the stored number again when the box is left unfinished", () => {
    renderPanel("image");
    type("Brightness", "30");
    type("Brightness", "");
    fireEvent.blur(box("Brightness"));
    expect(box("Brightness").value).toBe("30");
  });

  it("does the same from 0, which React treats as a special case", () => {
    renderPanel("image");
    type("Brightness", "");
    expect(box("Brightness").value).toBe("");
    fireEvent.blur(box("Brightness"));
    expect(box("Brightness").value).toBe("0");
  });

  it("shows a change made elsewhere, unfinished or not", () => {
    renderPanel("rectangle");
    type("X position", "");
    expect(box("X position").value).toBe("");
    const { transform } = useStore.getState().objectsById.get("a")!;
    act(() => useStore.getState().updateObject("a", { transform: { ...transform, x: 44 } }));
    expect(box("X position").value).toBe("44");
  });

  it("is one step of undo from the first key to leaving the box", () => {
    renderPanel("rectangle");
    const steps = useStore.getState().undoStack.length;
    fireEvent.focus(box("X position"));
    type("X position", "");
    type("X position", "-2");
    type("X position", "-20");
    fireEvent.blur(box("X position"));
    expect(useStore.getState().undoStack).toHaveLength(steps + 1);
    act(() => useStore.getState().undo());
    expect(useStore.getState().objectsById.get("a")!.transform.x).toBe(10);
  });
});
