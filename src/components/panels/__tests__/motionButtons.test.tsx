/**
 * Leaving the window never leaves a button that moves the head focused (access AX1, KS-17),
 * checked on the real JobActionBar and MachinePanel.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { useKeyboardShortcuts } from "../../../lib/shortcuts";
import { JobActionBar } from "../JobActionBar";
import { MachinePanel } from "../MachinePanel";

function App() {
  useKeyboardShortcuts();
  return (
    <>
      <MachinePanel />
      <JobActionBar />
    </>
  );
}

const buttons = () => Array.from(document.querySelectorAll("button"));

function button(text: string) {
  const found = buttons().filter((b) => b.textContent!.trim() === text);
  if (found.length !== 1) throw new Error(`${found.length} buttons read "${text}"`);
  return found[0];
}

/** Every button that moves the head or fires, plus PAUSE, which turns into RESUME. */
const MOTION = [
  "START",
  "FRAME",
  "PAUSE",
  "Fire",
  "Home",
  "Home ($H)",
  "\u25B2",
  "\u25C0",
  "\u2302",
  "\u25B6",
  "\u25BC",
];

/** What got pressed. Held here, so no press reaches a handler that would move anything. */
const clicks: string[] = [];
function record(e: Event) {
  clicks.push((e.target as Element).textContent!.trim());
  e.stopPropagation();
}

/** A key as the browser treats a focused button: Enter clicks on the way down, Space on the way up. */
function key(name: "Enter" | " ") {
  const target = document.activeElement as HTMLElement;
  const init = { key: name, code: name === " " ? "Space" : "Enter" };
  const down = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(down);
  });
  if (name === " ") fireEvent.keyUp(target, init);
  if (!down.defaultPrevented && target.tagName === "BUTTON") act(() => target.click());
  return down;
}

beforeEach(() => {
  clicks.length = 0;
  useStore.setState({
    machineConnected: true,
    machineState: "alarm",
    statusStale: false,
    jobRunning: false,
  });
  render(<App />);
  // The jog keys sit in a section that starts closed.
  fireEvent.click(buttons().find((b) => b.textContent!.startsWith("Positioning"))!);
  window.addEventListener("click", record, true);
});

afterEach(() => {
  window.removeEventListener("click", record, true);
  cleanup();
});

describe("KS-17 the motion buttons", () => {
  it("are exactly the ones marked", () => {
    const marked = buttons()
      .filter((b) => b.hasAttribute("data-motion"))
      .map((b) => b.textContent!.trim());
    expect(marked.sort()).toEqual([...MOTION].sort());
  });

  it.each(MOTION)("%s: back in the window, Space and Enter do nothing at all", (label) => {
    const el = button(label);
    // Which of them are enabled depends on the machine; the hand-off does not.
    el.removeAttribute("disabled");
    act(() => el.focus());
    // Positive control: with focus on the button, Enter and Space do press it.
    key("Enter");
    key(" ");
    expect(clicks).toEqual([label, label]);
    clicks.length = 0;

    fireEvent.blur(window);
    const panel = document.activeElement as HTMLElement;
    expect(panel).toBe(el.closest("[data-motion-panel]"));
    expect(panel.getAttribute("tabindex")).toBe("-1");
    expect(panel.getAttribute("role")).toBe("group");
    expect(panel.getAttribute("aria-label")).toMatch(/controls$/);

    const before = useStore.getState();
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    key("Enter");
    expect(key(" ").defaultPrevented).toBe(true);
    window.removeEventListener("keydown", heard);
    expect(clicks).toEqual([]);
    // Enter gets to window, where nothing acts on it. Space does not.
    expect(heard.mock.calls.map(([e]) => (e as KeyboardEvent).key)).toEqual(["Enter"]);
    expect(useStore.getState()).toBe(before);
    expect(document.activeElement).toBe(panel);
  });

  it("STOP keeps focus", () => {
    const stop = button("STOP");
    act(() => stop.focus());
    fireEvent.blur(window);
    expect(document.activeElement).toBe(stop);
  });
});
