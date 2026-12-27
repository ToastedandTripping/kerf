/**
 * The crash screen replaces the job bar while the job loop keeps running outside React, so it
 * carries its own STOP, and the module-level Stop keys keep working behind it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { render, cleanup, fireEvent, act, screen } from "@testing-library/react";
import { useStore } from "../store";
import { AppErrorBoundary } from "../AppErrorBoundary";
import { installStopKey } from "../../lib/stopKey";

const INSTRUCTION = "Press STOP, then press the machine's emergency stop button.";
const LINE =
  "If a job was running, it may still be running. STOP sends a controller reset (keyboard: Ctrl+., ⌘. or Shift+Esc). This screen can't show whether the stop was confirmed.";
const PRESSED = "STOP pressed. Now press the machine's emergency stop button.";
const DISCONNECTED =
  "Kerf isn't connected to the machine, so STOP can't act. Press the machine's emergency stop button.";

const invokeMock = vi.mocked(invoke);
const serialStops = () => invokeMock.mock.calls.filter(([cmd]) => cmd === "serial_stop").length;

function Boom(): never {
  throw new Error("boom from a child");
}

function crash() {
  render(
    <AppErrorBoundary>
      <Boom />
    </AppErrorBoundary>
  );
}

const stopButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "STOP" });

let uninstall: () => void;

beforeEach(() => {
  cleanup();
  // React and the boundary both report the deliberate crash
  vi.spyOn(console, "error").mockImplementation(() => {});
  invokeMock.mockImplementation((() =>
    Promise.resolve({ outcome: "submittedUnconfirmed", messages: [] })) as typeof invoke);
  useStore.setState({ machineConnected: true, machineState: "run", jobRunning: true });
  invokeMock.mockClear();
  uninstall = installStopKey();
});

afterEach(() => {
  uninstall();
  vi.restoreAllMocks();
});

describe("crash screen STOP", () => {
  it("shows STOP and its line beside the existing message and Retry", () => {
    crash();
    expect(stopButton().disabled).toBe(false);
    // The instruction comes first and largest, then the rest.
    const instruction = screen.getByText(INSTRUCTION);
    const rest = screen.getByText(LINE);
    expect(
      instruction.compareDocumentPosition(rest) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect([instruction.style.fontSize, instruction.style.fontWeight]).toEqual(["18px", "600"]);
    expect(rest.style.fontSize).toBe("13px");
    expect(screen.queryByText(DISCONNECTED)).toBeNull();
    expect(screen.getByText("Kerf crashed")).toBeTruthy();
    expect(screen.getByText(/boom from a child/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(serialStops()).toBe(0);
  });

  it("a click runs the operator stop", async () => {
    crash();
    fireEvent.click(stopButton());
    expect(serialStops()).toBe(1);
    expect(useStore.getState().jobRunning).toBe(false);
    await act(async () => {});
  });

  it("is the size of the page's one job, with an edge and a pressed look to hang on", () => {
    crash();
    const { style } = stopButton();
    expect([style.width, style.height, style.fontSize, style.fontWeight]).toEqual([
      "320px",
      "72px",
      "24px",
      "700",
    ]);
    // index.css draws the press on this attribute and on the job bar's STOP.
    expect(stopButton().hasAttribute("data-crash-stop")).toBe(true);
    const css = readFileSync(path.resolve(__dirname, "../../index.css"), "utf8");
    expect(css.replace(/\s+/g, " ")).toContain(
      "[data-stop-variant]:active:not(:disabled), [data-crash-stop]:active:not(:disabled) { box-shadow: inset 0 0 0 3px #fff; }"
    );
  });

  it("says a press was made, once it was, and claims nothing about the stop", async () => {
    crash();
    const said = screen.getByTestId("crash-stop-pressed");
    expect(said.getAttribute("role")).toBe("status");
    expect(said.textContent).toBe("");
    fireEvent.click(stopButton());
    expect(serialStops()).toBe(1);
    await act(async () => {});
    // The same node, so it is announced, and it holds its height empty or full.
    expect(screen.getByTestId("crash-stop-pressed")).toBe(said);
    expect(said.textContent).toBe(PRESSED);
    expect(said.style.minHeight).toBe("26px");
    expect(said.textContent).not.toMatch(/stopped|confirmed|\boff\b|safe/i);
  });

  it("a Stop key alone does not say the button was pressed", async () => {
    crash();
    fireEvent.keyDown(document.body, { key: ".", ctrlKey: true });
    expect(serialStops()).toBe(1);
    await act(async () => {});
    expect(screen.getByTestId("crash-stop-pressed").textContent).toBe("");
  });

  it("is disabled when disconnected, and follows the connection", () => {
    useStore.setState({ machineConnected: false, machineState: "disconnected" });
    crash();
    expect(stopButton().disabled).toBe(true);
    fireEvent.click(stopButton());
    expect(serialStops()).toBe(0);
    // A dimmed STOP says why, in the instruction's place, and no press is reported.
    const why = screen.getByText(DISCONNECTED);
    expect(screen.queryByText(INSTRUCTION)).toBeNull();
    expect(screen.getByTestId("crash-stop-pressed").textContent).toBe("");

    act(() => useStore.setState({ machineConnected: true }));
    expect(stopButton().disabled).toBe(false);
    expect(why.textContent).toBe(INSTRUCTION);
    expect(why.style.minHeight).toBe("52px");
  });

  it.each([
    ["Ctrl+.", { key: ".", ctrlKey: true }],
    ["Shift+Esc", { key: "Escape", shiftKey: true }],
  ])("%s still stops while the crash screen shows", async (_name, chord) => {
    crash();
    fireEvent.keyDown(document.body, chord);
    expect(serialStops()).toBe(1);
    expect(useStore.getState().jobRunning).toBe(false);
    await act(async () => {});
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "plain words"],
  ])("a thrown %s still shows the crash screen and a STOP that stops", async (_name, thrown) => {
    function Thrower(): never {
      throw thrown;
    }
    render(
      <AppErrorBoundary>
        <Thrower />
      </AppErrorBoundary>
    );
    // What the trace box reads is not held here: React's development build hands the boundary
    // an Error of its own for a thrown null, and a production build passes the null through.
    expect(screen.getByText("Kerf crashed")).toBeTruthy();
    expect(screen.getByText(INSTRUCTION)).toBeTruthy();
    expect(stopButton().disabled).toBe(false);
    fireEvent.click(stopButton());
    expect(serialStops()).toBe(1);
    await act(async () => {});
    expect(screen.getByTestId("crash-stop-pressed").textContent).toBe(PRESSED);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
  ])("handed a bare %s, the boundary still crashes and names what was thrown", (name, thrown) => {
    // As a production build hands it over: the thrown value itself.
    const state = AppErrorBoundary.getDerivedStateFromError(thrown);
    expect(state).toEqual({ crashed: true, error: thrown });
    const boundary = new AppErrorBoundary({ children: <p>fine</p> });
    boundary.state = state;
    render(<>{boundary.render()}</>);
    expect(screen.getByText("Kerf crashed")).toBeTruthy();
    expect(screen.getByText(new RegExp(`^\\s*Thrown: ${name}\\s*$`))).toBeTruthy();
    expect(screen.queryByText("fine")).toBeNull();
    expect(stopButton().disabled).toBe(false);
    fireEvent.click(stopButton());
    expect(serialStops()).toBe(1);
  });

  it("Retry leaves the crash screen", () => {
    let broken = true;
    function Sometimes() {
      if (broken) throw null;
      return <p>mended</p>;
    }
    render(
      <AppErrorBoundary>
        <Sometimes />
      </AppErrorBoundary>
    );
    expect(screen.getByText("Kerf crashed")).toBeTruthy();
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("mended")).toBeTruthy();
    expect(screen.queryByText("Kerf crashed")).toBeNull();
  });

  it("renders its children, and no STOP of its own, when nothing has crashed", () => {
    render(
      <AppErrorBoundary>
        <p>fine</p>
      </AppErrorBoundary>
    );
    expect(screen.getByText("fine")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "STOP" })).toBeNull();
  });
});
