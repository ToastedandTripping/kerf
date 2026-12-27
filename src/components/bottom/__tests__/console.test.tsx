/**
 * The console log: its text can be selected and copied, keys pressed in it stay
 * out of the artwork, and reading older lines is not interrupted by new ones.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { useKeyboardShortcuts } from "../../../lib/shortcuts";
import type { DesignObject } from "../../../app/types";
import { Console, CONSOLE_TEXT_SELECT } from "../Console";

const RECT: DesignObject = {
  id: "r1",
  type: "rectangle",
  name: "Rect r1",
  transform: { x: 10, y: 10, width: 40, height: 30, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#4a90e2",
  strokeWidth: 1,
  opacity: 1,
};

/** The console beside the app's global shortcut handler, as in the app. */
function Harness() {
  useKeyboardShortcuts();
  return <Console />;
}

const log = () => screen.getByRole("log", { name: "Console messages" });
const addLine = (text: string) =>
  act(() => {
    useStore.getState().addConsoleLine(text, "info");
  });

/** Press a key on `el` and report what the window saw and whether the browser's
 *  own action was cancelled. */
function press(el: Element, init: KeyboardEventInit) {
  const seen = vi.fn();
  window.addEventListener("keydown", seen);
  const notPrevented = fireEvent.keyDown(el, init);
  window.removeEventListener("keydown", seen);
  return { reachedWindow: seen.mock.calls.length > 0, prevented: !notPrevented };
}

/** jsdom lays nothing out, so give the log a height and a scroll position. */
function fakeScroll(el: HTMLElement, scrollHeight: () => number, clientHeight: number) {
  let top = 0;
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(v, scrollHeight() - clientHeight));
    },
  });
}

function setClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

beforeEach(() => {
  useStore.setState({
    showConsole: true,
    consoleLines: [],
    machineConnected: false,
    jobRunning: false,
    objects: [RECT],
    objectsById: new Map([[RECT.id, RECT]]),
    selectedIds: [RECT.id],
    selectedSet: new Set([RECT.id]),
    undoStack: [],
    redoStack: [],
    clipboard: [],
    activeTool: "select",
    openDialogs: new Set(),
  });
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

describe("console log text", () => {
  it("C1: is selectable, with the property WebKit reads as well", () => {
    expect(CONSOLE_TEXT_SELECT).toEqual({ userSelect: "text", WebkitUserSelect: "text" });
    render(<Console />);
    expect(log().style.userSelect).toBe("text");
    expect((log().style as unknown as Record<string, string>).WebkitUserSelect).toBe("text");
    expect(log().tabIndex).toBe(0);
  });
});

describe("keys pressed in the console log", () => {
  it.each([
    ["Shift+Down", { key: "ArrowDown", shiftKey: true }],
    ["Page Up", { key: "PageUp" }],
    ["Delete", { key: "Delete" }],
    ["Backspace", { key: "Backspace" }],
    ["Tab", { key: "Tab" }],
    ["v", { key: "v" }],
    ["r", { key: "r" }],
    ["Ctrl+X", { key: "x", ctrlKey: true }],
  ])("C2: %s changes nothing and is not prevented", (_name, init) => {
    render(<Harness />);
    useStore.setState({ activeTool: "rectangle" });
    const before = useStore.getState();

    const result = press(log(), init);

    const after = useStore.getState();
    expect(after.objects).toBe(before.objects);
    expect(after.selectedIds).toBe(before.selectedIds);
    expect(after.activeTool).toBe("rectangle");
    expect(result).toEqual({ reachedWindow: false, prevented: false });
  });

  it.each([
    ["Ctrl+C", { key: "c", ctrlKey: true }],
    ["Cmd+C", { key: "c", metaKey: true }],
  ])("C3: %s is left to the browser", (_name, init) => {
    render(<Harness />);
    addLine("hello");
    window.getSelection()?.selectAllChildren(log());

    expect(press(log(), init)).toEqual({ reachedWindow: false, prevented: false });
    expect(useStore.getState().clipboard).toEqual([]);
  });

  it.each([
    ["Ctrl+.", { key: ".", ctrlKey: true }],
    ["Cmd+.", { key: ".", metaKey: true }],
    ["Shift+Esc", { key: "Escape", shiftKey: true }],
    ["Ctrl+K", { key: "k", ctrlKey: true }],
    ["Ctrl+S", { key: "s", ctrlKey: true }],
    ["?", { key: "?", shiftKey: true }],
  ])("C4: %s still reaches the window", (_name, init) => {
    render(<Console />);
    expect(press(log(), init).reachedWindow).toBe(true);
  });

  it("Tab goes to an open dialog, not to the input behind the log", () => {
    render(
      <>
        <Harness />
        <div role="dialog" aria-modal="true">
          <button>In the dialog</button>
        </div>
      </>
    );
    log().focus();

    const notPrevented = fireEvent.keyDown(log(), { key: "Tab" });

    expect(notPrevented).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "In the dialog" }));
  });

  it("Ctrl+A selects the log, not the shapes", () => {
    useStore.setState({ selectedIds: [], selectedSet: new Set() });
    render(<Harness />);
    addLine("first");
    addLine("second");

    const result = press(log(), { key: "a", ctrlKey: true });

    expect(result).toEqual({ reachedWindow: false, prevented: true });
    expect(window.getSelection()?.toString()).toContain("second");
    expect(window.getSelection()?.anchorNode).toBe(log());
    expect(useStore.getState().selectedIds).toEqual([]);
  });
});

describe("Copy all", () => {
  it("C5: writes every line with its prefix and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard(writeText);
    render(<Console />);
    act(() => {
      const s = useStore.getState();
      s.addConsoleLine("G0 X1", "sent");
      s.addConsoleLine("ok", "received");
      s.addConsoleLine("note", "info");
      s.addConsoleLine("bad", "error");
      s.addConsoleLine("careful", "warning");
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy all" }));
    });

    expect(writeText).toHaveBeenCalledWith(">>> G0 X1\n<<< ok\n[i] note\n[!] bad\n[!] careful");
    expect(screen.getByRole("status").textContent).toBe("Copied");
  });

  it("C5: a refused clipboard selects the log and says what to press", async () => {
    setClipboard(vi.fn().mockRejectedValue(new Error("NotAllowedError")));
    render(<Console />);
    addLine("only line");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy all" }));
    });

    expect(window.getSelection()?.toString()).toContain("only line");
    // Focus is in the log, so the copy keystroke does not copy shapes instead.
    expect(document.activeElement).toBe(log());
    expect(screen.getByRole("status").textContent).toMatch(/^Press (Ctrl|Cmd)\+C to copy$/);
  });
});

describe("following new lines", () => {
  it("C6: follows at the bottom and stays put when scrolled up", () => {
    render(<Console />);
    fakeScroll(log(), () => useStore.getState().consoleLines.length * 20, 40);
    for (let i = 0; i < 10; i++) addLine(`line ${i}`);
    expect(log().scrollTop).toBe(160);

    log().scrollTop = 30;
    fireEvent.scroll(log());
    addLine("while reading");
    expect(log().scrollTop).toBe(30);

    log().scrollTop = 180;
    fireEvent.scroll(log());
    addLine("back at the bottom");
    expect(log().scrollTop).toBe(200);
  });

  it("a log cleared while scrolled to the top follows new lines again", () => {
    render(<Console />);
    fakeScroll(log(), () => useStore.getState().consoleLines.length * 20, 40);
    for (let i = 0; i < 10; i++) addLine(`line ${i}`);
    log().scrollTop = 0;
    fireEvent.scroll(log());

    // No scroll event follows: the position was 0 and stays 0.
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    for (let i = 0; i < 5; i++) addLine(`new ${i}`);

    expect(log().scrollTop).toBe(60);
  });

  it("a console opened again follows from the newest line", () => {
    render(<Console />);
    fakeScroll(log(), () => useStore.getState().consoleLines.length * 20, 40);
    for (let i = 0; i < 10; i++) addLine(`line ${i}`);
    log().scrollTop = 0;
    fireEvent.scroll(log());

    act(() => useStore.setState({ showConsole: false }));
    act(() => useStore.setState({ showConsole: true }));
    fakeScroll(log(), () => useStore.getState().consoleLines.length * 20, 40);
    addLine("after reopening");

    expect(log().scrollTop).toBe(180);
  });

  it("a reveal brings an open, scrolled-up log to the newest line", () => {
    render(<Console />);
    fakeScroll(log(), () => useStore.getState().consoleLines.length * 20, 40);
    for (let i = 0; i < 10; i++) addLine(`line ${i}`);
    log().scrollTop = 0;
    fireEvent.scroll(log());
    addLine("something to read");
    expect(log().scrollTop).toBe(0);

    act(() => useStore.getState().revealConsole());

    expect(log().scrollTop).toBe(180);
  });

  it("C7: at the line cap a new line leaves a surviving row's node alone", () => {
    render(<Console />);
    act(() => {
      for (let i = 0; i < 501; i++) useStore.getState().addConsoleLine(`line ${i}`, "info");
    });
    const row = screen.getByText("line 250");

    addLine("one more");

    expect(useStore.getState().consoleLines).toHaveLength(501);
    expect(screen.getByText("line 250")).toBe(row);
    expect(row.textContent).toBe("[i] line 250");
  });
});
