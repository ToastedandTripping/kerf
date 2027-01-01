/**
 * After a nest the parts have moved, so no button may offer to cancel it. A
 * Spacing entry that was thrown away must not move them at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { DesignObject, NestConfig } from "../../../app/types";
import { holdStart, releaseStartHold, takeStartHold } from "../../ui/startHold";
import { NestingDialog } from "../NestingDialog";

const realNest = useStore.getState().nestObjects;

const part = (id: string, x: number): DesignObject => ({
  id,
  type: "rectangle",
  name: id,
  transform: { x, y: 50, width: 20, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
  layerIndex: 0,
  visible: true,
  locked: false,
  fill: null,
  stroke: "#ffffff",
  strokeWidth: 0.1,
  opacity: 1,
});

beforeEach(() => {
  const objects = [part("a", 100), part("b", 150)];
  useStore.setState({
    objects,
    objectsById: new Map(objects.map((o) => [o.id, o])),
    selectedIds: [],
    selectedSet: new Set(),
  });
});
afterEach(() => {
  cleanup();
  releaseStartHold();
  useStore.setState({ nestObjects: realNest });
  vi.restoreAllMocks();
});

const button = (name: string) => screen.queryByRole("button", { name });

describe("Auto-Nest buttons", () => {
  it("read Cancel and Nest before, then Close and Nest again", async () => {
    render(<NestingDialog open onClose={() => {}} />);
    expect(button("Cancel")).not.toBeNull();

    fireEvent.click(button("Nest") as HTMLElement);
    await screen.findByText(/^Placed 2\/2/);
    expect(useStore.getState().objects[0].transform.x).not.toBe(100);

    expect(button("Cancel")).toBeNull();
    expect(button("Close")).not.toBeNull();
    expect(button("Nest again")).not.toBeNull();
  });

  it("read Cancel and Nest again when the window is opened a second time", async () => {
    const { rerender } = render(<NestingDialog open onClose={() => {}} />);
    fireEvent.click(button("Nest") as HTMLElement);
    await screen.findByText(/^Placed 2\/2/);
    expect(button("Close")).not.toBeNull();

    rerender(<NestingDialog open={false} onClose={() => {}} />);
    rerender(<NestingDialog open onClose={() => {}} />);
    expect(button("Cancel")).not.toBeNull();
    expect(button("Nest")).not.toBeNull();
  });

  it("the main button and the chosen rotation have the blue that white reads on", () => {
    render(<NestingDialog open onClose={() => {}} />);
    expect(button("Nest")!.style.background).toBe("var(--accent-strong)");
    expect(button("Best Fit")!.style.background).toBe("var(--accent-strong)");
    expect(button("Best Fit")!.getAttribute("aria-pressed")).toBe("true");
    expect(button("None")!.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("with nothing to arrange", () => {
  it("says so, and Nest is off", () => {
    useStore.setState({ objects: [], objectsById: new Map() });
    render(<NestingDialog open onClose={() => {}} />);
    expect(screen.queryByText("There is nothing to arrange yet.")).not.toBeNull();
    expect(screen.queryByText(/^Nesting 0/)).toBeNull();
    expect((button("Nest") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("a START hold when the window closes", () => {
  const spacing = () =>
    document.querySelector<HTMLInputElement>('input[aria-label="Spacing in mm"]')!;

  it.each(["closed", "unmounted"])("made by the Spacing box, goes with it: %s", (how) => {
    const { rerender, unmount } = render(<NestingDialog open onClose={() => {}} />);
    fireEvent.change(spacing(), { target: { value: "" } });
    fireEvent.blur(spacing());
    if (how === "closed") rerender(<NestingDialog open={false} onClose={() => {}} />);
    else unmount();
    expect(takeStartHold()).toBeNull();
  });

  // The palette can open the window by keyboard while a layer box's hold waits.
  it("made by a box outside, stays", () => {
    holdStart(() => "Score speed");
    const { rerender } = render(<NestingDialog open onClose={() => {}} />);
    rerender(<NestingDialog open={false} onClose={() => {}} />);
    expect(takeStartHold()).toBe("Score speed");
  });
});

describe("Spacing", () => {
  function setup() {
    const nest = vi.fn((_config: NestConfig) =>
      Promise.resolve({ placed: [], unplaced: [], efficiency: 0 })
    );
    useStore.setState({ nestObjects: nest });
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { container } = render(<NestingDialog open onClose={() => {}} />);
    // Not by type or name, so that any kind of number box is found.
    const box = container.querySelector<HTMLInputElement>('input:not([type="range"])')!;
    return {
      nest,
      box,
      type: (text: string) => fireEvent.change(box, { target: { value: text } }),
      press: () => {
        fireEvent.pointerDown(button("Nest")!);
        fireEvent.click(button("Nest")!, { detail: 1 });
      },
      /** Longer than a double click could take. */
      later: () => {
        now += 2_000;
      },
    };
  }

  it.each(["", "-5", "2mm", "50"])(
    "a press on Nest that does not take %j as typed moves nothing, and the next one goes ahead",
    async (typed) => {
      const { nest, box, type, press, later } = setup();
      const now = typed === "50" ? 20 : 2;
      type(typed);
      press();
      expect(nest).not.toHaveBeenCalled();
      expect(box.value).toBe(String(now));
      expect(
        screen.queryByText(`Spacing in mm now says ${now}. Check it, then press Nest again.`)
      ).not.toBeNull();

      later();
      press();
      await screen.findByText(/^Placed/);
      expect(nest).toHaveBeenCalledTimes(1);
      expect(nest.mock.calls[0][0].spacing).toBe(now);
    }
  );

  it("cleared and left, the box keeps the spacing it had", () => {
    const { box, type } = setup();
    type("");
    fireEvent.blur(box);
    expect(box.value).toBe("2");
  });

  it.each([
    ["3.5", 3.5],
    ["0", 0],
  ])("%s typed is what the first press uses", async (typed, spacing) => {
    const { nest, type, press } = setup();
    type(typed);
    press();
    await screen.findByText(/^Placed/);
    expect(nest.mock.calls[0][0].spacing).toBe(spacing);
  });
});
