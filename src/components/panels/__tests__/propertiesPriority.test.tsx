/**
 * B9a: the Priority box is gone, because nothing Kerf sends ever followed it. A number
 * saved by an earlier version still survives opening, saving and generating.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { invoke } from "@tauri-apps/api/core";
import { cleanup, render, screen } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { loadProjectWithMigrations, parseAndValidateProject } from "../../../lib/fileOps";
import { generateGcode } from "../../../lib/machine/gcodeGen";
import { PropertiesPanel } from "../PropertiesPanel";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

const shape: DesignObject = {
  id: "a",
  type: "rectangle",
  name: "Shape",
  transform: { x: 10, y: 10, width: 20, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
  priority: 7,
};

const start = useStore.getState();
const savedFile = () => JSON.stringify(useStore.getState().toProject());

/** Open a saved file that holds the shape, as Open does after reading it. */
function open() {
  const file = JSON.stringify({ ...useStore.getState().toProject(), objects: [shape] });
  expect(loadProjectWithMigrations(parseAndValidateProject(file, "test.kerf")!)).toBe(true);
}

beforeEach(() => {
  mockInvoke.mockClear();
  open();
});

afterEach(() => {
  cleanup();
  useStore.setState(start, true);
});

describe("S1: a saved Priority", () => {
  it("has no box in Properties", () => {
    useStore.getState().setSelectedIds(["a"]);
    render(<PropertiesPanel />);
    expect(screen.getByText("Radius")).toBeTruthy();
    expect(screen.queryByText("Priority")).toBeNull();
    expect(screen.queryByText("Cut Order")).toBeNull();
    expect(screen.queryByText(/Higher cuts first/)).toBeNull();
  });

  it("is still in the file after open and save", () => {
    expect(useStore.getState().objects[0].priority).toBe(7);
    expect(JSON.parse(savedFile()).objects[0].priority).toBe(7);
  });

  it("is still in what the engine is asked for", async () => {
    // The stand-in engine refuses; only the request matters here.
    await Promise.resolve(generateGcode(undefined, () => {})).catch(() => {});
    const asked = mockInvoke.mock.calls.filter(([cmd]) => cmd === "generate_gcode");
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(asked[0][1])).toContain('"priority":7');
  });
});
