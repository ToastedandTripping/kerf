/** The main button of each window is the one blue, dark enough for its white words. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { cleanup, render, screen } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { ProjectNotesDialog } from "../ProjectNotesDialog";
import { SettingsDialog } from "../SettingsDialog";
import { VariableTextDialog } from "../VariableTextDialog";

const start = useStore.getState();
const fill = (name: string) => screen.getByRole("button", { name }).style.background;

beforeEach(() => {
  useStore.setState({
    objects: [
      {
        id: "t",
        type: "text",
        name: "t",
        transform: { x: 0, y: 0, width: 20, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
        layerIndex: 0,
        visible: true,
        locked: false,
        fill: null,
        stroke: "#000",
        strokeWidth: 0,
        opacity: 1,
        text: "No. {serial}",
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  useStore.setState(start, true);
});

describe("white words sit on the dark blue, never on tan", () => {
  it.each([
    ["Preferences", SettingsDialog, "Save"],
    ["Project Notes", ProjectNotesDialog, "Save"],
    ["Variable Text", VariableTextDialog, "Generate"],
  ])("%s", (_name, Dialog, main) => {
    render(<Dialog open onClose={() => {}} />);
    expect(fill(main)).toBe("var(--accent-strong)");
    expect(document.body.innerHTML).not.toContain("--accent-warm");
  });

  it("the chosen data source in Variable Text", () => {
    render(<VariableTextDialog open onClose={() => {}} />);
    expect(fill("Serial Numbers")).toBe("var(--accent-strong)");
    expect(fill("CSV Data")).toBe("transparent");
  });
});
