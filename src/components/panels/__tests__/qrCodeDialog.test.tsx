/**
 * The QR window: one selected group, a Size box that keeps what is typed, Wi-Fi
 * fields that survive punctuation, and words when the text does not fit.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import QRCode from "qrcode";
import { render, fireEvent, cleanup, screen, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import type { CutMode, Layer } from "../../../app/types";
import { toCutObjectsForTest } from "../../../lib/machine/gcodeGen";
import { holdStart, releaseStartHold, takeStartHold } from "../../ui/startHold";
import { QrCodeDialog } from "../QrCodeDialog";

const drawn = vi.fn();

beforeEach(() => {
  drawn.mockReset();
  // jsdom has no canvas to draw on.
  vi.spyOn(QRCode, "toCanvas").mockImplementation(((...args: unknown[]) => {
    drawn(...args);
    return Promise.resolve();
  }) as never);
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    layers: DEFAULT_LAYERS.map((l) => ({ ...l })),
    activeLayerIndex: 0,
  });
});
afterEach(() => {
  cleanup();
  releaseStartHold();
  vi.restoreAllMocks();
});

const open = () => render(<QrCodeDialog open onClose={() => {}} />);
const fill = (placeholder: string, value: string) =>
  fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
const generateButton = () => screen.getByRole("button", { name: "Generate" }) as HTMLButtonElement;

function pressGenerate() {
  fireEvent.pointerDown(generateButton());
  fireEvent.click(generateButton());
}

/** Found by the number it opens on, so the box needs no particular name. */
const sizeBox = () => screen.getByDisplayValue("30") as HTMLInputElement;

/** Empties the box, then adds one key at a time to whatever the box shows by then. */
function retype(box: HTMLInputElement, keys: string) {
  fireEvent.change(box, { target: { value: "" } });
  for (const key of keys) fireEvent.change(box, { target: { value: box.value + key } });
}

describe("Generate", () => {
  it("adds one selected group named QR code, at the size asked for", () => {
    open();
    fill("Enter text...", "hello");
    pressGenerate();

    const { objects, selectedIds } = useStore.getState();
    expect(objects).toHaveLength(1);
    const [group] = objects;
    expect(group.type).toBe("group");
    expect(group.name).toBe("QR code");
    expect(selectedIds).toEqual([group.id]);
    expect(group.transform.x).toBeCloseTo(10, 6);
    expect(group.transform.y).toBeCloseTo(10, 6);
    expect(group.transform.width).toBeCloseTo(30, 6);
    expect(group.transform.height).toBeCloseTo(30, 6);
  });

  // A guard on the fix, not on the old fault: the group must not change what burns.
  it.each<CutMode>(["line", "fill", "fillLine", "offsetFill"])(
    "burns the same grouped as loose on a %s layer",
    (mode) => {
      const layers = DEFAULT_LAYERS.map((l) => ({ ...l, mode }));
      useStore.setState({ layers });
      open();
      fill("Enter text...", "hello");
      pressGenerate();

      const cuts = () =>
        toCutObjectsForTest(useStore.getState().objects, layers, null).objects.map((cut) =>
          JSON.parse(
            JSON.stringify({ ...cut, groupId: undefined }, (_key, v) =>
              typeof v === "number" ? Number(v.toFixed(6)) : v
            )
          )
        );
      const grouped = cuts();
      useStore.getState().ungroupSelected();
      expect(useStore.getState().objects.length).toBeGreaterThan(50);
      expect(grouped.length).toBeGreaterThan(50);
      expect(grouped).toEqual(cuts());
    }
  );
});

describe("Size", () => {
  it("cleared and then typed as 40 is 40", () => {
    open();
    fill("Enter text...", "hello");
    const box = sizeBox();
    retype(box, "40");
    expect(box.value).toBe("40");

    pressGenerate();
    expect(useStore.getState().objects[0].transform.width).toBeCloseTo(40, 6);
  });

  it("refuses a size that is not above zero and says so", () => {
    open();
    const box = sizeBox();
    retype(box, "-5");
    fireEvent.blur(box);
    expect(box.value).toBe("30");
    expect(screen.getByText("-5 is too small here, so Kerf kept 30.")).toBeTruthy();
  });

  it.each(["40mm", "0", "-5", ""])(
    "a press on Generate that throws away %j makes no code, says so, and the next press goes ahead",
    (typed) => {
      const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
      const onClose = vi.fn();
      render(<QrCodeDialog open onClose={onClose} />);
      fill("Enter text...", "hello");
      fireEvent.change(sizeBox(), { target: { value: typed } });

      pressGenerate();
      expect(useStore.getState().objects).toHaveLength(0);
      expect(onClose).not.toHaveBeenCalled();
      expect(
        screen.getByText("Size in mm now says 30. Check it, then press Generate again.")
      ).toBeTruthy();

      // Later than a double click could be.
      now.mockReturnValue(1_002_000);
      pressGenerate();
      expect(useStore.getState().objects).toHaveLength(1);
      expect(useStore.getState().objects[0].transform.width).toBeCloseTo(30, 6);
      expect(onClose).toHaveBeenCalledTimes(1);
    }
  );

  it("holds Generate when the box was left by keyboard with an entry it cannot read", () => {
    open();
    fill("Enter text...", "hello");
    const box = sizeBox();
    fireEvent.change(box, { target: { value: "40mm" } });
    fireEvent.blur(box);
    fireEvent.keyDown(generateButton(), { key: "Enter" });
    fireEvent.click(generateButton());
    expect(useStore.getState().objects).toHaveLength(0);
    expect(screen.getByText(/^Size in mm now says 30\./)).toBeTruthy();
  });
});

describe("Wi-Fi", () => {
  it("puts a backslash before the characters that would split a field", () => {
    const create = vi.spyOn(QRCode, "create");
    open();
    fireEvent.click(screen.getByRole("button", { name: "WiFi" }));
    fill("Network name (SSID)", 'my:net,"1"');
    fill("Password", "a;b\\c");
    pressGenerate();
    expect(create.mock.lastCall?.[0]).toBe('WIFI:T:WPA;S:my\\:net\\,\\"1\\";P:a\\;b\\\\c;;');
  });
});

describe("text that does not fit", () => {
  it("says so, turns Generate off, and comes back at a lower error level", () => {
    open();
    fill("Enter text...", "a".repeat(2500));
    expect(
      screen.getByText(
        'This is too long for a QR code. Shorten it or pick a lower "Damage it can survive".'
      )
    ).toBeTruthy();
    // The message names the menu by the words beside it.
    expect(screen.getByLabelText("Damage it can survive:")).toBe(screen.getByRole("combobox"));
    expect(generateButton().disabled).toBe(true);

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "L" } });
    expect(screen.queryByText(/too long/)).toBeNull();
    expect(generateButton().disabled).toBe(false);

    fill("Enter text...", "a".repeat(3000));
    expect(screen.getByText("This is too long for a QR code. Shorten it.")).toBeTruthy();
  });

  it("does not leave the last code that fitted on show", () => {
    const { container } = open();
    const canvas = container.querySelector("canvas") as HTMLCanvasElement;
    fill("Enter text...", "hello");
    expect(canvas.style.visibility).not.toBe("hidden");
    fill("Enter text...", "a".repeat(3000));
    expect(canvas.style.visibility).toBe("hidden");
  });
});

describe("preview", () => {
  it("draws dark squares on a light ground, as the code will burn", () => {
    open();
    fill("Enter text...", "hello");
    expect(drawn.mock.lastCall?.[2].color).toEqual({ dark: "#000000", light: "#f4f1ea" });
    expect(screen.getByText(/leave clear space around the code/)).toBeTruthy();
  });
});

describe("the layer the code lands on", () => {
  const words = () => screen.getByRole("dialog").textContent;
  const setMode = (mode: CutMode) =>
    useStore.setState({ layers: DEFAULT_LAYERS.map((l) => (l.index === 0 ? { ...l, mode } : l)) });

  it("a fill layer is named with the numbers it burns at", () => {
    open();
    expect(words()).toContain(
      "This burns on Engrave (fill, 50%, 6000 mm/min). Use a light material that marks dark, " +
        "and leave clear space around the code."
    );
    expect(words()).not.toContain("only draws outlines");
  });

  it.each<CutMode>(["fillLine", "offsetFill"])("a %s layer fills the squares too", (mode) => {
    setMode(mode);
    open();
    expect(words()).toContain("This burns on Engrave (");
    expect(words()).not.toContain("only draws outlines");
  });

  it.each([
    [1, "Score"],
    [2, "Cut"],
  ])("line layer %i warns that %s leaves the squares empty", (activeLayerIndex, name) => {
    useStore.setState({ activeLayerIndex });
    open();
    expect(words()).toContain(
      `${name} only draws outlines, so the squares won't be filled in. Choose a fill layer first.`
    );
    expect(words()).not.toContain("This burns on");
    expect(words()).not.toContain("dark squares are what burns");
  });
});

describe("a layer that will not burn", () => {
  const words = () => screen.getByRole("dialog").textContent;
  const patch = (partial: Partial<Layer>) => act(() => useStore.getState().updateLayer(0, partial));
  const OFF = "Engrave has its output off, so the code won't burn. Turn its output on first.";
  const HIDDEN = "Engrave is hidden, so the code won't burn. Show it first.";

  it.each<[string, Partial<Layer>, string]>([
    ["output off", { output: false }, OFF],
    ["hidden", { visible: false }, HIDDEN],
    ["output off, on a line layer", { output: false, mode: "line" }, OFF],
  ])("%s: the window says so", (_name, partial, warning) => {
    patch(partial);
    open();
    expect(words()).toContain(warning);
    expect(words()).not.toContain("This burns on");
    expect(words()).not.toContain("only draws outlines");
  });

  it("the words follow the layer while the window is open", () => {
    open();
    expect(words()).toContain("This burns on Engrave");
    patch({ visible: false });
    expect(words()).toContain(HIDDEN);
    patch({ visible: true });
    expect(words()).toContain("This burns on Engrave");
  });
});

describe("a START hold when the window closes", () => {
  it.each(["closed", "unmounted"])("made by the Size box, goes with it: %s", (how) => {
    const { rerender, unmount } = open();
    fireEvent.change(sizeBox(), { target: { value: "40mm" } });
    fireEvent.blur(screen.getByRole("spinbutton"));
    if (how === "closed") rerender(<QrCodeDialog open={false} onClose={() => {}} />);
    else unmount();
    expect(takeStartHold()).toBeNull();
  });

  // The palette can open the window by keyboard while a layer box's hold waits.
  it("made by a box outside, stays", () => {
    holdStart(() => "Score speed");
    const { rerender } = open();
    rerender(<QrCodeDialog open={false} onClose={() => {}} />);
    expect(takeStartHold()).toBe("Score speed");
  });
});

describe("the buttons", () => {
  it("Generate and the chosen kind have the blue that white reads on", () => {
    open();
    fill("Enter text...", "hello");
    const kind = (name: string) => screen.getByRole("button", { name });
    expect(generateButton().style.background).toBe("var(--accent-strong)");
    expect(kind("Text").style.background).toBe("var(--accent-strong)");
    expect(kind("Text").getAttribute("aria-pressed")).toBe("true");
    expect(kind("URL").getAttribute("aria-pressed")).toBe("false");
  });
});
