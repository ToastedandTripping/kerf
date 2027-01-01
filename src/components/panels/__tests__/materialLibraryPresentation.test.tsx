/**
 * Materials library presentation: a unit is shown as typed (never uppercased),
 * and the save form's controls draw the control border, not the divider one.
 */
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_MATERIALS } from "../../../lib/materials";
import { MaterialLibrary } from "../MaterialLibrary";

afterEach(cleanup);

describe("MaterialLibrary presentation", () => {
  it("shows a preset of the person's own by its name, cut with an ellipsis", () => {
    const own = { ...DEFAULT_MATERIALS[0], id: "mine", name: "Birch plywood 3mm score" };
    useStore.setState({ materials: [DEFAULT_MATERIALS[0], own] });
    render(<MaterialLibrary />);
    const name = screen.getByText("Birch plywood 3mm score");
    expect(name.title).toBe("Birch plywood 3mm score (Cut)");
    expect(name.style.textOverflow).toBe("ellipsis");
    expect(name.style.whiteSpace).toBe("nowrap");
    expect(name.style.overflow).toBe("hidden");
    // Kerf's own preset beside it still says what it does.
    expect(screen.getAllByText("Cut")).toHaveLength(1);
    expect(screen.queryByText(DEFAULT_MATERIALS[0].name)).toBeNull();
  });

  it("shows a group heading's thickness as typed", () => {
    useStore.setState({
      materials: [
        {
          id: "m1",
          name: "Ply cut",
          material: "Plywood",
          thickness: "3mm",
          mode: "line",
          power: 80,
          powerMin: 0,
          speed: 300,
          passes: 1,
          airAssist: true,
          interval: 0.1,
        },
      ],
    });
    render(<MaterialLibrary />);
    const heading = screen.getByText("Plywood 3mm");
    expect(heading.style.textTransform).toBe("");
    // 10px is kept for uppercase section labels, so this one is 11px.
    expect(heading.style.fontSize).toBe("var(--text-xs)");
  });

  it("draws the save form's fields and buttons with the control border", () => {
    render(<MaterialLibrary />);
    fireEvent.click(screen.getByTitle("Save current layer settings as preset"));
    const save = screen.getAllByRole("button", { name: "Save" })[1];
    fireEvent.change(screen.getByRole("textbox", { name: "Preset name" }), {
      target: { value: "Ply" },
    });
    const controls = [
      screen.getByPlaceholderText(/^Preset name/),
      screen.getByPlaceholderText(/^Material \(/),
      screen.getByPlaceholderText(/^Thickness/),
      screen.getByRole("button", { name: "Cancel" }),
      save,
    ];
    for (const el of controls) {
      expect(el.getAttribute("style")).toContain("var(--border-control)");
    }
  });

  it("names the save form's fields and draws a disabled Save apart from Cancel", () => {
    render(<MaterialLibrary />);
    fireEvent.click(screen.getByTitle("Save current layer settings as preset"));
    for (const name of ["Preset name", "Material", "Thickness"]) {
      expect(screen.getByRole("textbox", { name })).toBeTruthy();
    }
    const save = screen.getAllByRole("button", { name: "Save" })[1];
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(save.getAttribute("style")).toContain("var(--border)");
    expect(save.style.color).toBe("var(--text-disabled)");
    for (const el of [save, screen.getByRole("button", { name: "Cancel" })]) {
      expect(el.style.minHeight).toBe("24px");
    }
  });

  it("gives a preset row, which applies settings on one click, a 24px target", () => {
    useStore.setState({
      materials: [
        {
          id: "m1",
          name: "Ply cut",
          material: "Plywood",
          thickness: "3mm",
          mode: "line",
          power: 80,
          powerMin: 0,
          speed: 300,
          passes: 1,
          airAssist: true,
          interval: 0.1,
        },
      ],
    });
    render(<MaterialLibrary />);
    const row = screen.getByText("80% 300mm/min x1").closest("button")!;
    expect(row.style.minHeight).toBe("24px");
  });
});
