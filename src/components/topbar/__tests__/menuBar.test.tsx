/**
 * The menu bar in use: a long menu scrolls, moving from one menu to the next never shuts
 * the one just opened, a row that cannot act says why, and Help leads to the palette.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { ShortcutOverlay } from "../../panels/ShortcutOverlay";
import { CommandPalette } from "../CommandPalette";
import { MenuBar } from "../MenuBar";

// No getByRole: when it fails it prints every role, and jsdom throws cloning the menu
// buttons' var() backgrounds, which would hide the real assertion.
const title = (name: string) =>
  screen.getAllByText(name).find((el) => el.getAttribute("aria-haspopup") === "menu")!;
/** The box a title and its menu share. The pointer enters and leaves this. */
const box = (name: string) => title(name).parentElement!;
const isOpen = (name: string) => title(name).getAttribute("aria-expanded") === "true";
const later = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    undoStack: [],
    openDialogs: new Set(),
    statusMessage: null,
    consoleLines: [],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a menu taller than the window", () => {
  it("is held to the window's height and scrolls", () => {
    render(<MenuBar />);
    fireEvent.click(title("Arrange"));
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.style.overflowY).toBe("auto");
    expect(menu.style.maxHeight).toContain("100vh");
  });

  it.each(["Arrange", "Tools"])("every %s row keeps to one line and starts at the left", (name) => {
    render(<MenuBar />);
    fireEvent.click(title(name));
    const rows = document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]');
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows) {
      expect([row.textContent, row.style.whiteSpace, row.style.textAlign]).toEqual([
        row.textContent,
        "nowrap",
        "left",
      ]);
    }
  });
});

describe("File > Open Unsaved Copy", () => {
  it("is in the menu, and says so when there is no copy", () => {
    render(<MenuBar />);
    fireEvent.click(title("File"));
    fireEvent.click(screen.getByText("Open Unsaved Copy..."));
    expect(useStore.getState().statusMessage).toBe("There is no unsaved copy to open.");
    expect(isOpen("File")).toBe(false);
  });
});

describe("Escape on a row", () => {
  it("closes the menu and gives focus back to its title", () => {
    render(<MenuBar />);
    fireEvent.click(title("Arrange"));
    const row = screen.getByText("Unlock All").closest("button")!;
    act(() => row.focus());
    expect(document.activeElement).toBe(row);
    fireEvent.keyDown(row, { key: "Escape" });
    expect(isOpen("Arrange")).toBe(false);
    expect(document.activeElement).toBe(title("Arrange"));
  });
});

describe("a command that needs more shapes than are selected", () => {
  const row = (label: string) => screen.getByText(label).closest("button")!;
  const dimmed = (label: string) => row(label).getAttribute("aria-disabled") === "true";
  const select = (...ids: string[]) => act(() => useStore.getState().setSelectedIds(ids));

  it.each([
    ["Edit", "Delete", 1, "Select a shape"],
    ["Arrange", "Group", 2, "Select 2 shapes"],
    ["Arrange", "Align Left", 2, "Select 2 shapes"],
    ["Arrange", "Distribute H", 3, "Select 3 shapes"],
    ["Arrange", "Bring Forward", 1, "Select a shape"],
    ["Arrange", "Send Backward", 1, "Select a shape"],
    ["Arrange", "Bring to Front", 1, "Select a shape"],
    ["Arrange", "Send to Back", 1, "Select a shape"],
    ["Tools", "Boolean Union", 2, "Select 2 shapes"],
  ])("%s > %s is dimmed below %i and says why", (menu, label, needs, words) => {
    render(<MenuBar />);
    fireEvent.click(title(menu));
    const ids = ["a", "b", "c"].slice(0, needs);

    select(...ids.slice(1));
    expect(dimmed(label)).toBe(true);
    expect(row(label).textContent).toBe(label + words);

    select(...ids);
    expect(dimmed(label)).toBe(false);
    expect(row(label).textContent).not.toContain(words);
  });

  it("Ungroup is dimmed until a group is among the selected shapes", () => {
    const shape = (id: string, extra: Partial<DesignObject> = {}): DesignObject => ({
      id,
      type: "rectangle",
      name: id,
      transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: 0,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#000",
      strokeWidth: 1,
      opacity: 1,
      ...extra,
    });
    const objects = [shape("plain"), shape("g", { type: "group", children: [shape("inside")] })];
    useStore.setState({ objects, objectsById: new Map(objects.map((o) => [o.id, o])) });
    render(<MenuBar />);
    fireEvent.click(title("Arrange"));
    for (const ids of [[], ["plain"]]) {
      select(...ids);
      expect(dimmed("Ungroup")).toBe(true);
      expect(row("Ungroup").textContent).toBe("UngroupSelect a group");
    }
    select("plain", "g");
    expect(dimmed("Ungroup")).toBe(false);
  });

  it("choosing a dimmed row runs nothing and leaves the menu open", () => {
    render(<MenuBar />);
    fireEvent.click(title("Arrange"));
    fireEvent.click(row("Lock Selected"));
    expect(useStore.getState().undoStack).toHaveLength(0);
    expect(isOpen("Arrange")).toBe(true);
  });

  it("Trace Image with no picture selected says so in the status line", () => {
    render(<MenuBar />);
    fireEvent.click(title("Tools"));
    fireEvent.click(row("Trace Image..."));
    expect(useStore.getState().statusMessage).toBe(
      "Select one picture first, then choose Trace Image."
    );
    expect(useStore.getState().openDialogs.has("trace")).toBe(false);
  });
});

describe("finding the command palette", () => {
  it("Help > Find a Command opens it with an empty search, whatever was typed last", () => {
    render(
      <>
        <MenuBar />
        <CommandPalette />
      </>
    );
    const search = () => screen.queryByPlaceholderText(/command/i) as HTMLInputElement | null;
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.change(search()!, { target: { value: "delete" } });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(search()).toBeNull();

    fireEvent.click(title("Help"));
    const item = screen.queryByText("Find a Command...");
    expect(item).not.toBeNull();
    fireEvent.click(item!);
    expect(search()?.value).toBe("");
    expect(isOpen("Help")).toBe(false);
  });

  it("the shortcut sheet lists its key", () => {
    useStore.setState({ openDialogs: new Set(["shortcuts"]) });
    render(<ShortcutOverlay />);
    expect(screen.queryByText("Find a command")?.parentElement?.textContent).toBe(
      "Find a commandCtrl+K"
    );
  });
});

describe("moving between menus", () => {
  it("a quick click on the next menu leaves it open", () => {
    render(<MenuBar />);
    fireEvent.click(title("File"));
    fireEvent.mouseLeave(box("File"));
    fireEvent.click(title("Edit"));
    later(150);
    expect(isOpen("Edit")).toBe(true);
  });

  it("the open menu follows the pointer, and a click then keeps it open", () => {
    render(<MenuBar />);
    fireEvent.click(title("File"));
    fireEvent.mouseLeave(box("File"));
    fireEvent.mouseEnter(box("Edit"));
    expect(isOpen("Edit")).toBe(true);
    expect(isOpen("File")).toBe(false);

    fireEvent.click(title("Edit"));
    later(150);
    expect(isOpen("Edit")).toBe(true);

    fireEvent.click(title("Edit"));
    expect(isOpen("Edit")).toBe(false);
  });

  it("the pointer alone opens nothing while every menu is shut", () => {
    render(<MenuBar />);
    fireEvent.mouseEnter(box("Edit"));
    expect(isOpen("Edit")).toBe(false);
  });

  it("the pointer leaving the open menu still closes it", () => {
    render(<MenuBar />);
    fireEvent.click(title("File"));
    fireEvent.mouseLeave(box("File"));
    later(150);
    expect(isOpen("File")).toBe(false);
  });

  it("a menu opened by keyboard closes on a press outside, not on one inside", () => {
    render(
      <>
        <MenuBar />
        <div data-testid="canvas" onPointerDown={(e) => e.stopPropagation()} />
      </>
    );
    fireEvent.keyDown(title("File"), { key: "Enter" });
    fireEvent.pointerDown(screen.getByText("Save"));
    expect(isOpen("File")).toBe(true);
    fireEvent.pointerDown(screen.getByTestId("canvas"));
    expect(isOpen("File")).toBe(false);
  });
});
