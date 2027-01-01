/**
 * The Material Test window: what is sent is what was typed, FRAME traces what
 * will burn, and a test that was called off while it was prepared is not sent.
 *
 * The real window, generator, gate, job session and ledger run. Substituted:
 * the IPC, the streaming of the finished program (captured whole, comments
 * included), the font file, and a hold on the label text so that a slow font
 * can be played out. Boxes are found by their order, not by name.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  /** Label text waits for this, when set. */
  wait: null as Promise<void> | null,
  stream: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

vi.mock("../../../lib/machine/jobStream", async (original) => ({
  ...(await original<typeof import("../../../lib/machine/jobStream")>()),
  streamJob: h.stream,
}));

vi.mock("../../../lib/machine/textGcode", async (original) => {
  const real = await original<typeof import("../../../lib/machine/textGcode")>();
  return {
    ...real,
    textToGcode: async (...args: Parameters<typeof real.textToGcode>) => {
      if (h.wait) await h.wait;
      return real.textToGcode(...args);
    },
  };
});

// A 500x700-unit square for every character (as in materialTestGcode.test.ts).
vi.mock("opentype.js", () => {
  const font = {
    unitsPerEm: 1000,
    getAdvanceWidth: (text: string, fontSize: number) => text.length * 500 * (fontSize / 1000),
    stringToGlyphs: (text: string) =>
      text.split("").map(() => ({
        advanceWidth: 500,
        getPath: () => ({
          commands: [
            { type: "M", x: 0, y: 0 },
            { type: "L", x: 500, y: 0 },
            { type: "L", x: 500, y: -700 },
            { type: "L", x: 0, y: -700 },
            { type: "Z" },
          ],
        }),
      })),
  };
  return { default: { load: vi.fn(() => Promise.resolve(font)) } };
});

import { useState } from "react";
import { render, fireEvent, waitFor, cleanup, act } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { useStore, type AppState } from "../../../app/store";
import { DEFAULT_LAYERS, type DesignObject, type Layer } from "../../../app/types";
import { selectGenerationInputs } from "../../../app/store/generationInputs";
import { generateGcode } from "../../../lib/machine/gcodeGen";
import { MaterialTestDialog } from "../MaterialTestDialog";
import { releaseStartHold, takeStartHold } from "../../ui/startHold";
import { _testResetJobSession } from "../../../lib/machine/jobSession";
import { operatorStop } from "../../../lib/machine/operatorStop";

const mockInvoke = invoke as ReturnType<typeof vi.fn>;

/** A machine every gate accepts. */
function seedReady() {
  useStore.setState({
    consoleLines: [],
    layers: DEFAULT_LAYERS,
    activeLayerIndex: 0,
    machineConnected: true,
    machineState: "idle",
    jobRunning: false,
    jobProgress: 0,
    gcodeResult: null,
    gcodeStale: false,
    workspaceWidth: 500,
    workspaceHeight: 300,
    grblSValueMax: 1000,
    grblMaxFeedRateX: 30000,
    grblMaxFeedRateY: 30000,
    originTop: false,
    workspaceVerified: true,
    grblLaserMode: true,
    powerScaleUnread: false,
    workCoordOffset: { x: 0, y: 0 },
    statusStale: false,
    originMemory: null,
    originQuestion: null,
    // Homing read as off: nothing about homing is said or done.
    homingSetting: "off",
    trustHomed: false,
    motionPending: false,
    resetLock: false,
  });
}

const copied = vi.fn();
Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: { writeText: copied },
});

beforeEach(() => {
  cleanup();
  copied.mockReset();
  copied.mockResolvedValue(undefined);
  h.wait = null;
  h.stream.mockReset();
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "serial_job_begin") return 7;
    if (cmd === "serial_stop") {
      return { outcome: "confirmed", epochBefore: 1, epochAfter: 2, messages: [] };
    }
    return undefined;
  });
  _testResetJobSession();
  localStorage.clear();
  seedReady();
});

afterEach(() => {
  cleanup();
  releaseStartHold();
});

const begins = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "serial_job_begin").length;

/** Long enough for anything wrongly let through to reach the wire. */
const settle = (ms = 30) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

const BOX = {
  powerMin: 0,
  powerMax: 1,
  powerSteps: 2,
  speedMin: 3,
  speedMax: 4,
  speedSteps: 5,
  cellWidth: 6,
  cellHeight: 7,
  cellGap: 8,
};

/** The window as the app mounts it: closing hides it, and it stays mounted. */
function open() {
  let setShown: (shown: boolean) => void = () => {};
  function Harness() {
    const [shown, set] = useState(true);
    setShown = set;
    return <MaterialTestDialog open={shown} onClose={() => set(false)} />;
  }
  const view = render(<Harness />);
  const box = (name: keyof typeof BOX) =>
    view.getAllByRole("spinbutton")[BOX[name]] as HTMLInputElement;
  return {
    view,
    box,
    reopen: () => act(() => setShown(true)),
    untick: (name: string) => fireEvent.click(view.getByLabelText(name)),
    /** Empties the box, then presses one key at a time. */
    typeOver: (name: keyof typeof BOX, text: string) => {
      fireEvent.change(box(name), { target: { value: "" } });
      for (const key of text) {
        fireEvent.change(box(name), { target: { value: box(name).value + key } });
      }
    },
    press: (name: string) => {
      const button = view.getByRole("button", { name });
      fireEvent.pointerDown(button);
      fireEvent.mouseDown(button);
      fireEvent.click(button, { detail: 1 });
    },
  };
}

/** The whole program that reached the stream, once one has. */
async function streamed(): Promise<string> {
  await waitFor(() => expect(h.stream).toHaveBeenCalledTimes(1));
  return h.stream.mock.calls[0][0] as string;
}

const cells = (program: string) =>
  [...program.matchAll(/^; Cell P(\d+)% S(\d+)mm\/min$/gm)].map((m) => ({
    power: Number(m[1]),
    speed: Number(m[2]),
  }));

/** Range of the G1 moves, with Y as a distance from home. */
function g1Range(program: string) {
  const at = (letter: string) =>
    program
      .split("\n")
      .filter((line) => line.startsWith("G1"))
      .map((line) => Math.abs(Number(new RegExp(`${letter}(-?[\\d.]+)`).exec(line)![1])));
  const xs = at("X");
  const ys = at("Y");
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

describe("FRAME traces the outside of what will burn", () => {
  const cases: Array<[boolean, boolean, boolean]> = [];
  for (const border of [true, false]) {
    for (const labels of [true, false]) {
      for (const originTop of [false, true]) cases.push([border, labels, originTop]);
    }
  }

  async function program(button: string, border: boolean, labels: boolean, originTop: boolean) {
    h.stream.mockReset();
    _testResetJobSession();
    seedReady();
    useStore.setState({ originTop });
    const t = open();
    if (!border) t.untick("Cut border");
    if (!labels) t.untick("Labels");
    t.press(button);
    const text = await streamed();
    cleanup();
    return text;
  }

  it.each(cases)("border=%s, labels=%s, originTop=%s", async (border, labels, originTop) => {
    const frame = g1Range(await program("Frame", border, labels, originTop));
    const burn = g1Range(await program("Send to Machine", border, labels, originTop));
    expect(frame.maxX).toBeCloseTo(burn.maxX, 3);
    expect(frame.maxY).toBeCloseTo(burn.maxY, 3);
    if (border || !labels) {
      expect(frame.minX).toBeCloseTo(burn.minX, 3);
      expect(frame.minY).toBeCloseTo(burn.minY, 3);
    } else {
      // The labels are the near edge, with a little empty room around them.
      expect(frame.minX).toBeLessThanOrEqual(burn.minX);
      expect(frame.minY).toBeLessThanOrEqual(burn.minY);
      expect(burn.minX - frame.minX).toBeLessThan(5);
      expect(burn.minY - frame.minY).toBeLessThan(5);
    }
  });
});

describe("the numbers sent are the numbers typed", () => {
  it("Power max emptied and typed as 50 burns at 50, not 100", async () => {
    const t = open();
    t.untick("Labels");
    t.typeOver("powerMax", "50");
    t.press("Send to Machine");
    expect(Math.max(...cells(await streamed()).map((c) => c.power))).toBe(50);
  });

  it("Speed min emptied and typed as 600 runs at 600, not 1600", async () => {
    const t = open();
    t.untick("Labels");
    t.typeOver("speedMin", "600");
    t.press("Send to Machine");
    expect(Math.min(...cells(await streamed()).map((c) => c.speed))).toBe(600);
  });

  it("every other box keeps what was typed too", () => {
    const t = open();
    const typed = {
      powerMin: "20",
      powerSteps: "6",
      speedMax: "900",
      speedSteps: "7",
      cellWidth: "15",
      cellHeight: "25",
      cellGap: "1.5",
    } as const;
    for (const [name, text] of Object.entries(typed)) {
      t.typeOver(name as keyof typeof typed, text);
      fireEvent.blur(t.box(name as keyof typeof typed));
    }
    for (const [name, text] of Object.entries(typed)) {
      expect(t.box(name as keyof typeof typed).value).toBe(text);
    }
  });

  it("a preset's speeds stop at the machine's limit", async () => {
    useStore.setState({ grblMaxFeedRateX: 6000, grblMaxFeedRateY: 6000 });
    const t = open();
    t.press("Full Engrave");
    t.untick("Labels");
    t.press("Send to Machine");
    expect(Math.max(...cells(await streamed()).map((c) => c.speed))).toBe(6000);
  });
});

describe("an entry thrown away on the way to Send holds that press", () => {
  it("an unreadable Power max sends nothing and says why in the window", async () => {
    const t = open();
    t.untick("Labels");
    fireEvent.change(t.box("powerMax"), { target: { value: "5o" } });
    t.press("Send to Machine");
    await settle();
    expect(begins()).toBe(0);
    expect(t.view.getByRole("alert").textContent).toBe(
      "Power max now says 100. Check it, then press Send again."
    );
  });

  // New with these boxes: the limit is applied by the very press that sends, so
  // the limited number would burn before anyone had seen it.
  it("a Power max limited by the press is shown first, and the next press sends it", async () => {
    const t = open();
    t.untick("Labels");
    t.typeOver("powerMax", "50");
    fireEvent.blur(t.box("powerMax"));
    fireEvent.change(t.box("powerMax"), { target: { value: "500" } });
    t.press("Send to Machine");
    await settle();
    expect(begins()).toBe(0);
    expect(t.view.getByRole("alert").textContent).toBe(
      "Power max now says 100. Check it, then press Send again."
    );
    await settle(450); // past a double click
    t.press("Send to Machine");
    expect(Math.max(...cells(await streamed()).map((c) => c.power))).toBe(100);
  });
});

describe("Copy G-code and Frame take the same hold as Send", () => {
  it.each([
    ["500", "limited"],
    ["5o", "unreadable"],
  ])("Copy G-code after %s (%s) copies nothing until it is pressed again", async (text) => {
    const t = open();
    t.untick("Labels");
    fireEvent.change(t.box("powerMax"), { target: { value: text } });
    t.press("Copy G-code");
    await settle();
    expect(copied).not.toHaveBeenCalled();
    expect(t.view.getByRole("alert").textContent).toBe(
      "Power max now says 100. Check it, then press Copy G-code again."
    );
    await settle(450); // past a double click
    t.press("Copy G-code");
    await waitFor(() => expect(copied).toHaveBeenCalledTimes(1));
    expect(Math.max(...cells(copied.mock.calls[0][0] as string).map((c) => c.power))).toBe(100);
    await waitFor(() => expect(t.view.queryByRole("dialog")).toBeNull());
  });

  it("Frame after an unreadable Cell width traces nothing and says why", async () => {
    const t = open();
    fireEvent.change(t.box("cellWidth"), { target: { value: "1o" } });
    t.press("Frame");
    await settle();
    expect(begins()).toBe(0);
    expect(t.view.getByRole("alert").textContent).toBe(
      "Cell width now says 10. Check it, then press Frame again."
    );
  });

  it("a hold ends with the window, so START is not stopped by it", () => {
    const t = open();
    fireEvent.change(t.box("powerMax"), { target: { value: "5o" } });
    fireEvent.blur(t.box("powerMax"));
    // By key: a press on Cancel would end the hold by itself.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(t.view.queryByRole("dialog")).toBeNull();
    expect(takeStartHold()).toBeNull();
  });
});

/** Holds the label text until the returned function runs. */
function holdFont() {
  let release: () => void = () => {};
  h.wait = new Promise((resolve) => {
    release = resolve;
  });
  return async () => {
    release();
    await settle();
  };
}

// A press on a button can store a number, and so take a message away before the
// button is released. There is no layout here, so what is checked is the
// structure: only boxes of a set height share the window with the button row.
describe("no message moves the button row", () => {
  /** Fails unless nothing around the row can change size; returns what sets the sizes. */
  function frame(t: ReturnType<typeof open>) {
    const dialog = t.view.getByRole("dialog");
    const row = t.view.getByRole("button", { name: "Cancel" }).parentElement!;
    expect(row.parentElement).toBe(dialog);
    const [body, slot, burns, ...rest] = [...dialog.children] as HTMLElement[];
    expect(rest).toEqual([row]);

    // What will burn is out of the scrolling part, at its own set height.
    expect(burns).toBe(t.view.getByTestId("material-test-burns"));
    expect(burns.style.height).toMatch(/^[\d.]+em$/);
    expect(burns.style.flexShrink).toBe("0");
    expect(burns.style.overflowY).toBe("auto");

    // The window is one height, and the scrolling part takes what is left of it.
    expect(dialog.style.height).toMatch(/^\d+vh$/);
    expect(dialog.style.display).toBe("flex");
    expect(dialog.style.flexDirection).toBe("column");
    expect(body.style.flexGrow).toBe("1");
    expect(body.style.minHeight).toMatch(/^0/);
    expect(body.style.overflow).toBe("auto");
    expect(body.contains(t.box("powerMax"))).toBe(true);

    // The message area has its own set height and scrolls inside it.
    expect(slot.style.height).toMatch(/^\d+px$/);
    expect(slot.style.flexShrink).toBe("0");
    expect(slot.style.overflowY).toBe("auto");
    const alert = t.view.queryByRole("alert");
    if (alert) expect(slot.contains(alert)).toBe(true);
    const standing = t.view.queryByTestId("material-test-standing");
    if (standing) expect(slot.contains(standing)).toBe(true);
    expect(slot.childElementCount).toBe(alert || standing ? 1 : 0);

    return {
      nodes: [dialog, body, slot, burns, row],
      styles: [dialog, body, slot, burns, row].map((el) => el.getAttribute("style")),
    };
  }

  it("a held press, a correction and a gate refusal leave every size as it was", async () => {
    const t = open();
    t.untick("Labels");
    const empty = frame(t);
    const same = () => {
      const now = frame(t);
      now.nodes.forEach((node, i) => expect(node).toBe(empty.nodes[i]));
      expect(now.styles).toEqual(empty.styles);
    };

    fireEvent.change(t.box("powerMax"), { target: { value: "5o" } });
    t.press("Send to Machine");
    expect(t.view.getByRole("alert").textContent).toContain("press Send again");
    same();

    // The press stores 50, which takes the message away before the release.
    t.typeOver("powerMax", "50");
    const send = t.view.getByRole("button", { name: "Send to Machine" });
    fireEvent.pointerDown(send);
    expect(t.view.queryByRole("alert")).toBeNull();
    same();

    // The machine goes into alarm between the press and the gate.
    const release = holdFont();
    t.untick("Labels");
    t.press("Send to Machine");
    act(() => useStore.setState({ machineState: "alarm" }));
    await release();
    expect(t.view.getByRole("alert").textContent).toContain("The machine is locked.");
    same();
  });

  it("the words about what will burn do not either, whatever they say", () => {
    const t = open();
    const empty = frame(t);
    const said = new Set([empty.nodes[3].textContent]);
    const same = () => {
      expect(frame(t).styles).toEqual(empty.styles);
      said.add(frame(t).nodes[3].textContent);
    };
    t.press("Constant (M3)");
    same();
    t.press("fill");
    same();
    act(() => useStore.setState({ layers: [] }));
    same();
    expect(said.size).toBe(4);
  });

  it("a test called off, a standing reason and Preparing... do not either", async () => {
    const release = holdFont();
    const t = open();
    const empty = frame(t);
    const send = t.view.getByRole("button", { name: "Send to Machine" });
    const width = send.style.flexBasis;
    expect(width).toMatch(/^\d+px$/); // not its words

    t.press("Send to Machine");
    expect(send.textContent).toBe("Preparing...");
    expect(send.style.flexBasis).toBe(width);
    expect(frame(t).styles).toEqual(empty.styles);

    t.typeOver("powerMax", "50");
    expect(t.view.getByRole("alert").textContent).toContain("The test was changed");
    expect(frame(t).styles).toEqual(empty.styles);

    act(() => useStore.setState({ grblLaserMode: false }));
    const [body, slot] = frame(t).nodes.slice(1);
    expect(slot.textContent).toContain("Laser mode is off");
    expect(body.textContent).not.toContain("Laser mode");
    expect(frame(t).styles).toEqual(empty.styles);
    await release();
  });

  it.each([
    ["no machine", { machineConnected: false }],
    ["laser mode off", { grblLaserMode: false, powerScaleUnread: false }],
    ["no power scale", { grblLaserMode: false, powerScaleUnread: true }],
    ["an unknown work origin", { workCoordOffset: { x: NaN, y: NaN } }],
    ["a work origin in doubt", { originQuestion: "beforeHome" as const }],
    ["a bed that is too small", { workspaceWidth: 40 }],
    ["homing unread", { homingSetting: "unread" as const }],
  ])("%s, coming and going, leaves every size as it was", (_name, patch) => {
    const before = useStore.getState();
    const t = open();
    const empty = frame(t);
    act(() => useStore.setState(patch));
    const now = frame(t);
    expect(t.view.getByTestId("material-test-standing").textContent).not.toBe("");
    now.nodes.forEach((node, i) => expect(node).toBe(empty.nodes[i]));
    expect(now.styles).toEqual(empty.styles);
    act(() => useStore.setState(before));
    expect(frame(t).styles).toEqual(empty.styles);
  });

  it("D9: the line that says it homes first does not either", () => {
    const t = open();
    const dialog = t.view.getByRole("dialog");
    const styles = () => [dialog, ...dialog.children].map((el) => el.getAttribute("style"));
    const empty = styles();
    act(() => useStore.setState({ homingSetting: "on" }));
    const line = t.view.getByTestId("material-test-homes-first");
    expect(styles()).toEqual(empty);
    // Inside the message area, whose height is set and which scrolls.
    const slot = dialog.children[1] as HTMLElement;
    expect(line.parentElement).toBe(slot);
    expect(slot.childElementCount).toBe(1);
    expect(slot.style.height).toMatch(/^\d+px$/);
    expect(slot.style.overflowY).toBe("auto");
  });
});

describe("Send and Frame home the machine first, and say so (B1b)", () => {
  const LINE = "Send and Frame home the machine first. The head goes to its corner.";
  const DOORS = [
    ["Send to Machine", "Send"],
    ["Frame", "Frame"],
  ] as const;
  type Regate = () => { ok: boolean; reason?: string; homesFirst?: boolean };
  const line = (t: ReturnType<typeof open>) => t.view.queryByTestId("material-test-homes-first");

  /** The second look the door handed to the job. */
  async function regateOf(button: string, seed: Partial<AppState> = {}): Promise<Regate> {
    useStore.setState(seed);
    const t = open();
    t.untick("Labels");
    t.press(button);
    await streamed();
    return (h.stream.mock.calls[0][1] as { homeFirst: { regate: Regate } }).homeFirst.regate;
  }

  it("says it in the message area and on both buttons before the press", () => {
    useStore.setState({ homingSetting: "on" });
    const t = open();
    expect(line(t)!.textContent).toBe(LINE);
    for (const [name] of DOORS) {
      const button = t.view.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      expect(button.title).toBe(LINE);
    }
  });

  it.each([
    ["homed", { homingSetting: "on" as const, trustHomed: true }],
    ["homing off", { homingSetting: "off" as const }],
  ])("D7: %s: no words", (_n, patch) => {
    useStore.setState(patch);
    const t = open();
    expect(line(t)).toBeNull();
    expect(t.view.getByRole("dialog").textContent).not.toMatch(/hom(e|ing)/i);
  });

  it("a standing reason takes its place, because then no press homes", () => {
    useStore.setState({ homingSetting: "on", workspaceWidth: 40 });
    const t = open();
    expect(line(t)).toBeNull();
    expect(t.view.getByTestId("material-test-standing").textContent).not.toContain("home");
  });

  it("an answer to a held press keeps it in view, since the next press homes", () => {
    useStore.setState({ homingSetting: "on" });
    const t = open();
    t.untick("Labels");
    fireEvent.change(t.box("powerMax"), { target: { value: "5o" } });
    t.press("Send to Machine");
    expect(t.view.getByRole("alert").textContent).toBe(
      "Power max now says 100. Check it, then press Send again. Send and Frame home first."
    );
  });

  it.each(DOORS)("%s: the second look takes the job as not running", async (button) => {
    const regate = await regateOf(button, { homingSetting: "on" });
    expect(useStore.getState().jobRunning).toBe(true);
    expect(regate()).toEqual({ ok: true, homesFirst: true });
    act(() => useStore.setState({ trustHomed: true }));
    expect(regate()).toEqual({ ok: true });
  });

  it.each(
    DOORS.flatMap(([button, name]) => [
      [button, "$30", name, { grblSValueMax: 255 }] as const,
      [button, "Origin", name, { originTop: true }] as const,
    ])
  )("D11: %s: %s changed since it was built: refused, by name", async (button, _w, name, patch) => {
    const regate = await regateOf(button);
    act(() => useStore.setState(patch));
    expect(regate()).toEqual({
      ok: false,
      changed: true,
      reason: `The job changed before it could start, so nothing was sent. Press ${name} again.`,
    });
  });

  it.each(DOORS)("%s: the second look judges the test's own size, on the bed", async (button) => {
    // With no design G-code, only the program's own extents can be judged.
    const regate = await regateOf(button, { gcodeResult: null, gcodeStale: true });
    expect(regate()).toEqual({ ok: true });
    act(() => useStore.setState({ workspaceWidth: 40 }));
    expect(regate().reason).toContain("Grid extends outside the bed.");
  });
});

describe("a work origin in doubt", () => {
  const GONE =
    "Your work origin may be gone. In the Machine panel, set it again or use the bed corner.";

  it("Q1: Send refuses when the question opens while the test is prepared", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    act(() => useStore.setState({ originQuestion: "cleared" }));
    await release();
    expect(begins()).toBe(0);
    expect(h.stream).not.toHaveBeenCalled();
    expect(t.view.getByRole("alert").textContent).toBe(GONE);
    // Q4: pressed again, it still refuses.
    t.press("Send to Machine");
    await settle();
    expect(begins()).toBe(0);
    expect(useStore.getState().originQuestion).toBe("cleared");
  });

  it("Q1: Frame refuses when the question opens just before the press", async () => {
    const t = open();
    const frame = t.view.getByRole("button", { name: "Frame" });
    // Not in act: the click lands before the button has been drawn disabled.
    useStore.setState({ originQuestion: "cleared" });
    fireEvent.click(frame, { detail: 1 });
    await settle();
    expect(begins()).toBe(0);
    expect(h.stream).not.toHaveBeenCalled();
    expect(t.view.getByRole("alert").textContent).toBe(GONE);
    fireEvent.click(frame, { detail: 1 });
    await settle();
    expect(begins()).toBe(0);
    expect(useStore.getState().originQuestion).toBe("cleared");
  });
});

describe("the message area gives the reason that is true now", () => {
  const standing = (t: ReturnType<typeof open>) => t.view.queryByTestId("material-test-standing");

  it("a refused press is explained only while the gate still refuses", async () => {
    const t = open();
    const frame = t.view.getByRole("button", { name: "Frame" }) as HTMLButtonElement;
    // Not in act: the click lands before the button has been drawn disabled.
    useStore.setState({ machineState: "run" });
    fireEvent.click(frame, { detail: 1 });
    await settle();
    expect(begins()).toBe(0);
    expect(t.view.getByRole("alert").textContent).toBe("Machine is running — wait for Ready");
    act(() => useStore.setState({ machineState: "idle" }));
    expect(frame.disabled).toBe(false);
    expect(t.view.queryByRole("alert")).toBeNull();
    expect(standing(t)).toBeNull();
  });

  it("no machine: says so, and names no button that is not drawn", () => {
    useStore.setState({ machineConnected: false, grblLaserMode: false });
    const t = open();
    expect(standing(t)!.textContent).toBe("Machine not connected");
    expect(standing(t)!.getAttribute("role")).toBe("status");
    expect(t.view.getByRole("dialog").textContent).not.toContain("Enable Laser Mode");
  });

  it("laser mode off: one message, with no claim that M4 won't fire", () => {
    useStore.setState({ grblLaserMode: false, powerScaleUnread: false });
    const t = open();
    expect(standing(t)!.textContent).toBe(
      "Laser mode is off ($32=0). Press Enable Laser Mode in the Machine panel."
    );
    const words = t.view.getByRole("dialog").textContent!;
    expect(words.match(/laser mode is off/gi)).toHaveLength(1);
    expect(words).not.toMatch(/won't fire/i);
  });

  it("a grid that fits the bed but not its margin says what to change", () => {
    const t = open();
    const size = /, (\d+) x \d+ mm/.exec(t.view.getByRole("dialog").textContent!)!;
    act(() => useStore.setState({ workspaceWidth: Number(size[1]) + 9 }));
    expect(standing(t)!.textContent).toBe(
      "The grid is too big for the bed. Use fewer steps or smaller cells."
    );
  });

  it("never says to press Send again while Send is off", async () => {
    const t = open();
    fireEvent.change(t.box("powerMax"), { target: { value: "5o" } });
    t.press("Send to Machine");
    expect(t.view.getByRole("alert").textContent).toContain("press Send again");
    act(() => useStore.setState({ machineConnected: false }));
    expect(t.view.queryByRole("alert")).toBeNull();
    expect(standing(t)!.textContent).toBe("Machine not connected");
  });

  // Copy works with no machine, so a held Copy is explained over the standing reason.
  it("a held Copy is explained even while Send is off", async () => {
    useStore.setState({ machineConnected: false });
    const t = open();
    fireEvent.change(t.box("powerMax"), { target: { value: "5o" } });
    t.press("Copy G-code");
    await settle();
    expect(copied).not.toHaveBeenCalled();
    expect(t.view.getByRole("alert").textContent).toBe(
      "Power max now says 100. Check it, then press Copy G-code again."
    );
    // Correcting the box brings the standing reason back.
    t.typeOver("powerMax", "50");
    fireEvent.blur(t.box("powerMax"));
    expect(t.view.queryByRole("alert")).toBeNull();
    expect(standing(t)!.textContent).toBe("Machine not connected");
  });
});

describe("a held Copy's words give way when the standing reason changes", () => {
  const standing = (t: ReturnType<typeof open>) => t.view.queryByTestId("material-test-standing");
  function holdCopy(t: ReturnType<typeof open>) {
    fireEvent.change(t.box("powerMax"), { target: { value: "5o" } });
    t.press("Copy G-code");
    expect(t.view.getByRole("alert").textContent).toContain("press Copy G-code again");
  }

  it.each([
    ["none before", {}],
    ["another before", { workspaceVerified: false }],
  ])("ALARM shows over them: %s", (_name, before) => {
    useStore.setState(before);
    const t = open();
    holdCopy(t);
    act(() => useStore.setState({ machineState: "alarm" }));
    expect(t.view.queryByRole("alert")).toBeNull();
    expect(standing(t)!.textContent).toContain("The machine is locked.");
  });

  it("a new held Copy during the alarm is explained again", () => {
    const t = open();
    holdCopy(t);
    act(() => useStore.setState({ machineState: "alarm" }));
    expect(t.view.queryByRole("alert")).toBeNull();
    holdCopy(t);
  });
});

describe("the test cuts like the Cut layer (B5)", () => {
  const CUT = DEFAULT_LAYERS.find((l) => l.name === "Cut")!;
  const BORDER = "; --- Cut border (reusable test card) ---";
  /** Every number of it unlike a default, and a kerf that must not show. */
  const ODD: Partial<Layer> = {
    power: 80,
    speed: 900,
    passes: 2,
    powerMode: "constant",
    kerfOffset: 0.1,
  };
  /** The default layers, with Cut changed, or without it. The others stay: four are line layers. */
  const layersWith = (cut: Partial<Layer> | null): Layer[] =>
    DEFAULT_LAYERS.flatMap((l) => (l !== CUT ? [l] : cut ? [{ ...l, ...cut }] : []));
  const words = (t: ReturnType<typeof open>) =>
    t.view.getByTestId("material-test-burns").textContent;
  const modes = (part: string) => new Set(part.match(/^M[34] .*$/gm));
  const borderBox = (t: ReturnType<typeof open>) =>
    t.view.getByLabelText("Cut border") as HTMLInputElement;

  /** Opens the window over `layers`, presses `steps`, then `button`. Labels are off. */
  async function run(layers: Layer[], steps: string[] = [], button = "Send to Machine") {
    h.stream.mockReset();
    _testResetJobSession();
    seedReady();
    useStore.setState({ layers });
    const t = open();
    for (const step of steps) t.press(step);
    t.untick("Labels");
    t.press(button);
    const text = await streamed();
    cleanup();
    return text;
  }

  it("M1: Quick Cut with the default Cut layer has no constant-power line", async () => {
    const program = await run(DEFAULT_LAYERS, ["Quick Cut"]);
    expect(cells(program)).toHaveLength(16);
    expect(modes(program)).toEqual(new Set(["M4 S0"]));
    expect(program).toContain("F1200 S1000");
    expect(program).not.toMatch(/F200\b/);
  });

  it("M2: the border is all of Cut, whatever mode is pressed and layer is active", async () => {
    useStore.setState({ layers: layersWith(ODD), activeLayerIndex: 1 });
    const t = open();
    t.untick("Labels");
    t.press("Variable (M4)");
    t.press("Send to Machine");
    const [grid, border] = (await streamed()).split(`${BORDER}\n`);
    const round = [
      "G1 X71.000 Y7.000 F900 S800",
      "G1 X71.000 Y71.000 F900 S800",
      "G1 X7.000 Y71.000 F900 S800",
      "G1 X7.000 Y7.000 F900 S800",
    ];
    expect(border.split("\n").slice(0, 11)).toEqual([
      "G0 X7.000 Y7.000",
      "M3 S0",
      ...round,
      ...round,
      "M5",
    ]);
    // The cells keep the grid's own steps, in the mode pressed, twice round each.
    expect(modes(grid)).toEqual(new Set(["M4 S0"]));
    expect(cells(grid)).toHaveLength(25);
    expect(new Set(cells(grid).map((c) => c.speed)).size).toBe(5);
    expect(grid.match(/^G1 /gm)).toHaveLength(25 * 8);
    expect(grid.match(/^M5$/gm)).toHaveLength(25);
    expect(grid).toContain("G1 X20.000 Y10.000 F300 S100");
  });

  it("M2: left alone, the cells take Cut's mode, and a cut preset brings it back", async () => {
    const layers = layersWith(ODD);
    expect(modes(await run(layers))).toEqual(new Set(["M3 S0"]));
    const back = await run(layers, ["Variable (M4)", "Quick Cut"]);
    expect(modes(back)).toEqual(new Set(["M3 S0"]));
  });

  it("the window starts on Cut's mode again each time it opens", () => {
    const t = open();
    expect(words(t)).toContain("Variable (M4)");
    fireEvent.keyDown(window, { key: "Escape" });
    act(() => useStore.setState({ layers: layersWith({ powerMode: "constant" }) }));
    t.reopen();
    expect(words(t)).toBe(
      "Cells use Cut's mode and passes: Constant (M3), 1 pass. The border uses all of Cut: 100%, 1200 mm/min."
    );
  });

  describe("each kind of cell has its own power mode", () => {
    const gridModes = async (layers: Layer[], steps: string[]) =>
      modes((await run(layers, steps)).split(BORDER)[0]);
    const CONSTANT = new Set(["M3 S0"]);
    const VARIABLE = new Set(["M4 S0"]);

    it("a constant Cut layer never reaches filled cells", async () => {
      expect(await gridModes(layersWith(ODD), ["fill"])).toEqual(VARIABLE);
    });

    it("nor does a mode pressed for cut cells", async () => {
      expect(await gridModes(DEFAULT_LAYERS, ["Constant (M3)", "fill"])).toEqual(VARIABLE);
    });

    it("back on cut, the cells take Cut's again", async () => {
      expect(await gridModes(layersWith(ODD), ["Quick Engrave", "cut"])).toEqual(CONSTANT);
      const pressed = ["fill", "Constant (M3)", "cut"];
      expect(await gridModes(DEFAULT_LAYERS, pressed)).toEqual(VARIABLE);
    });

    it("what the person pressed for a kind is still there when they come back to it", async () => {
      expect(await gridModes(DEFAULT_LAYERS, ["fill", "Constant (M3)"])).toEqual(CONSTANT);
      const there = ["Constant (M3)", "fill", "cut"];
      expect(await gridModes(DEFAULT_LAYERS, there)).toEqual(CONSTANT);
    });
  });

  it.each<[string, Partial<Layer> | null, string]>([
    ["no Cut layer", null, "No line layer is named Cut"],
    ["a name that only contains cut", { ...ODD, name: "Cut out" }, "No line layer is named Cut"],
    ["Cut as fill", { ...ODD, mode: "fill" }, "Your Cut layer is set to fill"],
    ["Cut as fill and line", { ...ODD, mode: "fillLine" }, "Your Cut layer is set to fill+line"],
    ["Cut at power 0", { ...ODD, power: 0 }, "Your Cut layer's power is 0"],
    ["Cut at speed 0", { ...ODD, speed: 0 }, "Your Cut layer's speed is 0"],
    ["Cut at 0 passes", { ...ODD, passes: 0 }, "Your Cut layer's passes are 0"],
    ["two of them 0", { ...ODD, power: 0, speed: 0 }, "Your Cut layer's power and speed are 0"],
    ["a speed sent as F0", { ...ODD, speed: 0.4 }, "Your Cut layer's speed is not usable"],
    ["endless passes", { ...ODD, passes: Infinity }, "Your Cut layer's passes are not usable"],
  ])("M3: %s: no border, FRAME traces the grid, and it says why", async (_name, cut, why) => {
    const layers = layersWith(cut);
    const program = await run(layers, ["Quick Cut"]);
    expect(program).not.toContain("Cut border");
    expect(modes(program)).toEqual(new Set(["M4 S0"]));
    expect(program.match(/^G1 /gm)).toHaveLength(16 * 4);
    const grid = g1Range(program);
    expect(grid).toEqual({ minX: 10, maxX: 51, minY: 10, maxY: 51 });
    expect(g1Range(await run(layers, ["Quick Cut"], "Frame"))).toEqual(grid);

    useStore.setState({ layers });
    const t = open();
    expect(borderBox(t).checked).toBe(false);
    expect(borderBox(t).disabled).toBe(true);
    expect(words(t)).toBe(`Cells use Variable (M4), 1 pass. ${why}, so the border is left out.`);
    // The box comes back as it was when there is a Cut layer again.
    act(() => useStore.setState({ layers: DEFAULT_LAYERS }));
    expect(borderBox(t).checked).toBe(true);
    expect(borderBox(t).disabled).toBe(false);
  });

  it("M4: engrave cells do not change with the Cut layer, and the border does", async () => {
    const [plain, odd] = [
      await run(DEFAULT_LAYERS, ["Quick Engrave"]),
      await run(layersWith(ODD), ["Quick Engrave"]),
    ].map((program) => program.split(`${BORDER}\n`));
    expect(cells(plain[0])).toHaveLength(16);
    expect(odd[0]).toBe(plain[0]);
    expect(modes(odd[0])).toEqual(new Set(["M4 S0"]));
    expect(modes(odd[1])).toEqual(new Set(["M3 S0"]));
    expect(odd[1].match(/^G1 .* F900 S800$/gm)).toHaveLength(8);
  });

  it.each<[string, Partial<Layer>]>([
    ["cut", { name: "cut" }],
    ["CUT", { name: "CUT" }],
    ["output off", { output: false }],
    ["hidden", { visible: false }],
  ])("M5: %s is still the Cut layer", async (_name, patch) => {
    const program = await run(layersWith({ ...ODD, ...patch }));
    expect(program.split(BORDER)[1].match(/^G1 .* F900 S800$/gm)).toHaveLength(8);
  });

  describe("the numbers are in the window before Send", () => {
    it("with the default Cut layer", () => {
      expect(words(open())).toBe(
        "Cells use Cut's mode and passes: Variable (M4), 1 pass. The border uses all of Cut: 100%, 1200 mm/min."
      );
    });

    it("with another mode pressed, it says the test won't match, and what the border does", () => {
      useStore.setState({ layers: layersWith({ passes: 2 }) });
      const t = open();
      t.press("Constant (M3)");
      expect(words(t)).toBe(
        "Cells use Constant (M3), 2 passes. Your Cut layer uses Variable (M4), so this test won't match it. The border uses all of Cut: 100%, 1200 mm/min, 2 passes, Variable (M4)."
      );
      t.press("Variable (M4)");
      expect(words(t)).not.toContain("won't match");
    });

    it("for an engrave test, all four of the border's", () => {
      useStore.setState({ layers: layersWith(ODD) });
      const t = open();
      t.press("Quick Engrave");
      expect(words(t)).toBe(
        "Cells use Variable (M4), 1 pass. The border uses all of Cut: 80%, 900 mm/min, 2 passes, Constant (M3)."
      );
    });

    it("no word about a border that is not cut", () => {
      const t = open();
      t.untick("Cut border");
      expect(words(t)).toBe("Cells use Cut's mode and passes: Variable (M4), 1 pass.");
    });

    it("they are outside the part that scrolls, right above the buttons", () => {
      const t = open();
      const box = t.view.getByTestId("material-test-burns");
      expect(t.view.getByRole("dialog").firstElementChild!.contains(box)).toBe(false);
      const send = t.view.getByRole("button", { name: "Send to Machine" });
      expect(box.nextElementSibling).toBe(send.parentElement);
    });

    it.each([
      ["over the limit", 9000, 6000, "100%, 9000 mm/min (machine limit 6000)."],
      ["at the limit", 6000, 6000, "100%, 6000 mm/min."],
      ["over a limit not read yet", 40000, 0, "100%, 40000 mm/min."],
    ])("the speed as it is sent: %s", (_name, speed, limit, ending) => {
      useStore.setState({
        layers: layersWith({ speed }),
        grblMaxFeedRateX: limit,
        grblMaxFeedRateY: limit && limit + 2000,
      });
      expect(words(open())).toBe(
        `Cells use Cut's mode and passes: Variable (M4), 1 pass. The border uses all of Cut: ${ending}`
      );
    });
  });

  // The engine itself is Rust and does not run here. It writes S as power / 100 x $30, rounded,
  // and F as the speed with no decimals (gcode_gen.rs), so both are worked out from its request.
  it.each<[string, Partial<Layer>, string]>([
    ["under the machine's limit", { power: 80, speed: 900 }, "F900 S800"],
    ["over it", { power: 100, speed: 9000 }, "F9000 S1000"],
    ["over it at constant power", { power: 70, speed: 9000, powerMode: "constant" }, "F9000 S700"],
    ["power over 100", { power: 160, speed: 900 }, "F900 S1600"],
    ["parts of a number", { power: 33.36, speed: 900.5 }, "F900 S334"],
  ])("the border burns as a real Cut job does: %s", async (_name, patch, burning) => {
    const layers = layersWith(patch);
    useStore.setState({ layers, grblMaxFeedRateX: 6000, grblMaxFeedRateY: 6000 });
    const part: DesignObject = {
      id: "part",
      type: "rectangle",
      name: "part",
      transform: { x: 20, y: 20, width: 30, height: 20, rotation: 0, scaleX: 1, scaleY: 1 },
      layerIndex: CUT.index,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#4a90e2",
      strokeWidth: 1,
      opacity: 1,
    };
    const requests: Array<{ sValueMax: number; objects: Array<{ layer: Layer }> }> = [];
    const answer = mockInvoke.getMockImplementation() as (
      c: string,
      a?: unknown
    ) => Promise<unknown>;
    mockInvoke.mockImplementation(async (cmd: string, args: unknown) => {
      if (cmd !== "generate_gcode") return answer(cmd, args);
      requests.push(args as (typeof requests)[number]);
      const none = { totalDistance: 0, cutDistance: 0, travelDistance: 0, estimatedTimeSecs: 0 };
      return { gcode: "G21\nG90\nM5\nM2", moves: [], lineCount: 4, ...none };
    });
    await generateGcode(
      { ...selectGenerationInputs(useStore.getState()), objects: [part] },
      () => {}
    );
    expect(requests).toHaveLength(1);
    const { sValueMax, objects } = requests[0];
    const real = objects[0].layer;

    const t = open();
    t.untick("Labels");
    t.press("Send to Machine");
    const border = (await streamed()).split(BORDER)[1];
    const sides = [...border.matchAll(/^G1 .* (F(\d+) S(\d+))$/gm)];
    expect(sides).toHaveLength(4 * real.passes);
    for (const [, both, f, s] of sides) {
      expect(both).toBe(burning);
      expect(Math.abs(Number(f) - real.speed)).toBeLessThanOrEqual(0.5);
      expect(Number(s)).toBe(Math.round((real.power / 100) * sValueMax));
    }
    expect(modes(border)).toEqual(new Set([real.powerMode === "variable" ? "M4 S0" : "M3 S0"]));
  });

  describe("two layers named Cut", () => {
    const first = { ...CUT, ...ODD };
    const second: Layer = { ...CUT, index: 6, name: "cut", power: 70, speed: 1000 };
    const others = layersWith(null);
    const FIRST = "80%, 900 mm/min";
    const SECOND = "70%, 1000 mm/min";
    const says = (...cuts: Layer[]) => {
      useStore.setState({ layers: [...others, ...cuts] });
      return words(open());
    };

    it("the first that is switched on wins", () => {
      expect(says({ ...first, output: false }, second)).toContain(SECOND);
      cleanup();
      expect(says({ ...first, visible: false }, second)).toContain(SECOND);
      cleanup();
      expect(says(first, second)).toContain(FIRST);
    });

    it("with none switched on, the first", () => {
      expect(says({ ...first, output: false }, { ...second, output: false })).toContain(FIRST);
    });

    it("one that is on at 0 is not passed over for one that is off", () => {
      expect(says({ ...first, output: false }, { ...second, power: 0 })).toContain(
        "Your Cut layer's power is 0"
      );
    });
  });

  describe("Cut changed while the machine homes", () => {
    type Regate = () => { ok: boolean; reason?: string; changed?: boolean };

    /** Sends a test after `steps`, and returns the second look it handed to the job. */
    async function regateAfter(...steps: Array<(t: ReturnType<typeof open>) => void>) {
      useStore.setState({ homingSetting: "on" });
      const t = open();
      t.untick("Labels");
      for (const step of steps) step(t);
      t.press("Send to Machine");
      await streamed();
      return (h.stream.mock.calls[0][1] as { homeFirst: { regate: Regate } }).homeFirst.regate;
    }
    const change = (patch: Partial<Layer>, index = CUT.index) =>
      act(() => useStore.getState().updateLayer(index, patch));

    it.each<[string, Partial<Layer>]>([
      ["power", { power: 50 }],
      ["speed", { speed: 700 }],
      ["passes", { passes: 3 }],
      ["mode", { powerMode: "constant" }],
      ["name", { name: "Outline" }],
    ])("its %s: refused as a changed job", async (_name, patch) => {
      const regate = await regateAfter();
      expect(regate().ok).toBe(true);
      change(patch);
      expect(regate()).toEqual({
        ok: false,
        changed: true,
        reason: "The job changed before it could start, so nothing was sent. Press Send again.",
      });
    });

    it("what the program does not use does not refuse it", async () => {
      const regate = await regateAfter();
      change({ kerfOffset: 0.2, color: "#123456" });
      change({ power: 50 }, 1);
      expect(regate().ok).toBe(true);
    });

    it("an engrave test without a border uses nothing of Cut", async () => {
      const regate = await regateAfter(
        (t) => t.press("fill"),
        (t) => t.untick("Cut border")
      );
      change({ power: 50, speed: 700, passes: 3, powerMode: "constant" });
      expect(regate().ok).toBe(true);
    });
  });

  it.each<[string, Partial<Layer>]>([
    ["power", { power: 60 }],
    ["speed", { speed: 700 }],
    ["passes", { passes: 3 }],
    ["mode", { powerMode: "constant" }],
    ["name", { name: "Outline" }],
  ])("a change to Cut's %s while a test is prepared calls it off", async (_name, patch) => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    act(() => useStore.getState().updateLayer(CUT.index, patch));
    expect(t.view.getByRole("alert").textContent).toBe(
      "The test was changed while it was being prepared, so it was not sent."
    );
    await release();
    expect(begins()).toBe(0);
    expect(h.stream).not.toHaveBeenCalled();
  });

  it("control: a change to another layer does not", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    act(() => useStore.getState().updateLayer(1, { power: 60 }));
    await release();
    expect(begins()).toBe(1);
  });
});

describe("the window can be read", () => {
  it("is wide enough for one row of buttons, and shows where the boxes are cut off", () => {
    const t = open();
    const dialog = t.view.getByRole("dialog");
    expect(dialog.style.width).toBe("420px");
    expect((dialog.firstElementChild as HTMLElement).style.borderBottom).toContain("1px solid");
  });

  it("names the power modes as the layer panel does, in a blue that is for words", () => {
    const t = open();
    const variable = t.view.getByRole("button", { name: "Variable (M4)" });
    t.view.getByRole("button", { name: "Constant (M3)" });
    expect(variable.style.color).toBe("var(--accent-text)");
    expect(variable.style.textTransform).toBe("");
    expect(t.view.getByRole("button", { name: "cut" }).style.color).toBe("var(--accent-text)");
  });

  it("the refusal uses the red that is for words", () => {
    const t = open();
    fireEvent.change(t.box("powerMax"), { target: { value: "5o" } });
    t.press("Send to Machine");
    expect(t.view.getByRole("alert").style.color).toBe("var(--danger-text)");
  });
});

describe("a test called off while it is prepared is not sent", () => {
  it("control: left alone, it is sent once the font arrives", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    await settle();
    expect(begins()).toBe(0);
    await release();
    expect(begins()).toBe(1);
    expect(h.stream).toHaveBeenCalledTimes(1);
  });

  it("Escape calls it off", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(t.view.queryByRole("dialog")).toBeNull();
    await release();
    expect(begins()).toBe(0);
  });

  it("Escape calls it off even when the window is open again by then", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    fireEvent.keyDown(window, { key: "Escape" });
    t.reopen();
    await release();
    expect(begins()).toBe(0);
    const send = t.view.getByRole("button", { name: "Send to Machine" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  });

  it("STOP calls it off, and the window says so", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    await act(() => operatorStop());
    act(seedReady); // the reset is confirmed and the machine reads idle again
    await release();
    expect(begins()).toBe(0);
    expect(t.view.getByRole("alert").textContent).toBe(
      "STOP was pressed while the test was being prepared, so it was not sent."
    );
    expect(t.view.getByRole("button", { name: "Send to Machine" })).toBeTruthy();
  });

  const CHANGED = "The test was changed while it was being prepared, so it was not sent.";
  type Opened = ReturnType<typeof open>;
  const edits: Array<[string, (t: Opened) => void]> = [
    ["a number typed and not yet stored", (t) => t.typeOver("powerMax", "50")],
    [
      "an arrow key in a box",
      (t) => fireEvent.keyDown(t.box("powerMax"), { key: "ArrowDown", shiftKey: true }),
    ],
    ["a preset", (t) => t.press("Quick Engrave")],
    ["Cut or Fill", (t) => t.press("fill")],
    ["M3 or M4", (t) => t.press("Constant (M3)")],
    ["Labels", (t) => t.untick("Labels")],
    ["Cut border", (t) => t.untick("Cut border")],
  ];

  it.each(edits)("%s calls it off, and the window says so", async (_name, edit) => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    edit(t);
    expect(t.view.getByRole("alert").textContent).toBe(CHANGED);
    const send = t.view.getByRole("button", { name: "Send to Machine" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await release();
    expect(begins()).toBe(0);
    expect(h.stream).not.toHaveBeenCalled();
  });

  it("the next Send after a change burns the new number", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    t.typeOver("powerMax", "50");
    t.press("Send to Machine");
    await release();
    expect(Math.max(...cells(await streamed()).map((c) => c.power))).toBe(50);
  });

  it.each(["Send to Machine", "Copy G-code"])(
    "the last message goes as soon as %s starts again",
    async (name) => {
      const release = holdFont();
      const t = open();
      const button = t.view.getByRole("button", { name }) as HTMLButtonElement;
      t.press(name);
      t.press("Quick Engrave");
      expect(t.view.getByRole("alert").textContent).toContain("The test was changed");
      t.press(name);
      expect(button.disabled).toBe(true); // being prepared
      expect(t.view.queryByRole("alert")).toBeNull();
      await release();
    }
  );

  it("a change calls off a copy too", async () => {
    const release = holdFont();
    const t = open();
    t.press("Copy G-code");
    t.typeOver("powerMax", "50");
    await release();
    expect(copied).not.toHaveBeenCalled();
    expect(t.view.getByRole("alert").textContent).toBe(CHANGED.replace("sent", "copied"));
  });

  it("a new power scale from the machine calls it off", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    act(() => useStore.setState({ grblSValueMax: 255 }));
    await release();
    expect(begins()).toBe(0);
    expect(t.view.getByRole("alert").textContent).toBe(
      "The machine's power scale ($30) changed while the test was being prepared, so it was not sent."
    );
  });

  it("a change while the job is being opened sends nothing and gives the job back", async () => {
    let admit: (id: number) => void = () => {};
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "serial_job_begin"
        ? new Promise((resolve) => {
            admit = resolve;
          })
        : Promise.resolve(undefined)
    );
    const t = open();
    t.untick("Labels");
    t.press("Send to Machine");
    await waitFor(() => expect(begins()).toBe(1));
    t.typeOver("powerMax", "50");
    admit(7);
    await settle();
    expect(h.stream).not.toHaveBeenCalled();
    expect(mockInvoke).toHaveBeenCalledWith("serial_job_end", { jobId: 7 });
    expect(t.view.getByRole("alert").textContent).toBe(CHANGED);
  });

  it("Send is off and reads Preparing... meanwhile", async () => {
    const release = holdFont();
    const t = open();
    t.press("Send to Machine");
    const send = t.view.getByRole("button", { name: "Preparing..." }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await release();
  });
});
