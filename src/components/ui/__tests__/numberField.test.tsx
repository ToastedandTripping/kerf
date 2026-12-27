/**
 * NumberField on its own: when a number is stored, when it is not, and what the
 * box says. The panels' own limits are covered in layerPanelNumbers.test.tsx.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRef, useState } from "react";
import { render, fireEvent, cleanup, act } from "@testing-library/react";
import { NumberField } from "../NumberField";
import { releaseStartHold, takeStartHold } from "../startHold";
import { useEscapeClose } from "../../../lib/hooks/useEscapeClose";

afterEach(() => {
  cleanup();
  releaseStartHold();
});

const WHOLE = "Speed";

type Extra = Partial<Omit<React.ComponentProps<typeof NumberField>, "label" | "value">>;

function setup(start: number, extra: Extra = {}) {
  const stored = { value: start };
  const onCommit = vi.fn((n: number) => {
    stored.value = n;
  });
  const onStart = vi.fn(() => stored.value);
  const ref = createRef<HTMLInputElement>();
  let setOutside: (n: number) => void = () => {};
  function Harness() {
    const [value, setValue] = useState(start);
    setOutside = setValue;
    return (
      <>
        <NumberField
          ref={ref}
          label="Speed"
          value={value}
          onCommit={(n) => {
            onCommit(n);
            setValue(n);
          }}
          {...extra}
        />
        <button onClick={() => onStart()}>START</button>
      </>
    );
  }
  const view = render(<Harness />);
  const box = view.getByRole("spinbutton", { name: "Speed" }) as HTMLInputElement;
  const line = () => view.getByRole("status").textContent;
  const type = (text: string) => fireEvent.change(box, { target: { value: text } });
  const enter = (text: string) => {
    type(text);
    fireEvent.keyDown(box, { key: "Enter" });
  };
  const moveElsewhere = (n: number) => act(() => setOutside(n));
  return { view, box, line, type, enter, onCommit, onStart, ref, moveElsewhere };
}

describe("when a number is stored", () => {
  it("typing stores nothing; Enter stores once, and leaving after does not", () => {
    const t = setup(3000);
    act(() => t.box.focus());
    for (const text of ["", "9", "90", "900"]) t.type(text);
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.box.value).toBe("900");
    fireEvent.keyDown(t.box, { key: "Enter" });
    act(() => t.box.blur());
    expect(t.onCommit.mock.calls).toEqual([[900]]);
  });

  it("leaving the box stores it", () => {
    const t = setup(3000);
    act(() => t.box.focus());
    t.type("900");
    act(() => t.box.blur());
    expect(t.onCommit.mock.calls).toEqual([[900]]);
  });

  it("a press elsewhere stores it once, and a press in the box does not", () => {
    const t = setup(3000);
    t.type("900");
    fireEvent.pointerDown(t.box);
    fireEvent.click(t.box);
    expect(t.onCommit).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(t.onCommit.mock.calls).toEqual([[900]]);
  });

  // VoiceOver and other assistive tools activate a button with a click and no
  // pointer press, and focus stays where it was.
  it("a button activated with no pointer press sees the typed number", () => {
    const t = setup(3000);
    act(() => t.box.focus());
    t.type("900");
    fireEvent.click(t.view.getByRole("button", { name: "START" }));
    expect(t.onStart).toHaveReturnedWith(900);
    expect(t.onCommit.mock.calls).toEqual([[900]]);
    expect(document.activeElement).toBe(t.box);
  });

  it("an emptied box keeps the old number and says so", () => {
    const t = setup(3000);
    t.enter("");
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.box.value).toBe("3000");
    expect(t.line()).toBe("The box was empty, so it kept 3000.");
  });
});

describe("Escape and the stop keys", () => {
  function Dialog({ onClose }: { onClose: () => void }) {
    useEscapeClose(true, onClose);
    return <NumberField label="Speed" value={3000} onCommit={() => {}} />;
  }

  it("Escape drops the draft and a dialog stays open; a second Escape closes it", () => {
    const onClose = vi.fn();
    const view = render(<Dialog onClose={onClose} />);
    const box = view.getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "900" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box.value).toBe("3000");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Shift+Escape", { key: "Escape", shiftKey: true }],
    ["Ctrl+.", { key: ".", ctrlKey: true }],
    ["Cmd+.", { key: ".", metaKey: true }],
  ])("%s with a draft open reaches the window untouched", (_name, init) => {
    const t = setup(3000);
    t.type("900");
    const heard = vi.fn((e: Event) => e.defaultPrevented);
    window.addEventListener("keydown", heard);
    fireEvent.keyDown(t.box, init);
    window.removeEventListener("keydown", heard);
    expect(heard).toHaveReturnedWith(false);
    expect(t.box.value).toBe("900");
    expect(t.onCommit).not.toHaveBeenCalled();
  });
});

describe("arrow keys", () => {
  it("step by one step, or ten with Shift, and store each time", () => {
    const t = setup(100);
    fireEvent.keyDown(t.box, { key: "ArrowUp" });
    fireEvent.keyDown(t.box, { key: "ArrowDown", shiftKey: true });
    expect(t.onCommit.mock.calls).toEqual([[101], [91]]);
  });

  it("do not leave binary noise, and start from the draft", () => {
    const t = setup(0.1, { step: 0.01 });
    fireEvent.keyDown(t.box, { key: "ArrowUp" });
    expect(t.box.value).toBe("0.11");
    t.type("0.5");
    fireEvent.keyDown(t.box, { key: "ArrowUp" });
    expect(t.box.value).toBe("0.51");
  });

  it("stop at the limit", () => {
    const t = setup(1, {
      whole: WHOLE,
      limit: (n) => Math.max(1, n),
      refuse: (n) => n < 1,
    });
    fireEvent.keyDown(t.box, { key: "ArrowDown" });
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.box.value).toBe("1");
  });

  it("refuse a draft that typing would refuse, and say so", () => {
    const t = setup(3000, { whole: WHOLE, refuse: (n) => n < 1 });
    t.type("0");
    fireEvent.keyDown(t.box, { key: "ArrowUp" });
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.box.value).toBe("3000");
    expect(t.line()).toBe("0 is too small here, so Kerf kept 3000.");
  });

  it("refuse a step onto a number that typing would refuse", () => {
    const t = setup(10, { whole: WHOLE, limit: (n) => Math.max(1, n), refuse: (n) => n < 1 });
    fireEvent.keyDown(t.box, { key: "ArrowDown", shiftKey: true });
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.line()).toBe("0 is too small here, so Kerf kept 10.");
  });
});

describe("rounding for display", () => {
  it("shows fewer places and never rewrites the stored number", () => {
    const t = setup(0.123456, { places: 2 });
    expect(t.box.value).toBe("0.12");
    act(() => t.box.focus());
    act(() => t.box.blur());
    t.enter("0.12");
    fireEvent.pointerDown(document.body);
    expect(t.onCommit).not.toHaveBeenCalled();
  });

  it("stores what is typed in full, and steps from the stored number", () => {
    const t = setup(0.123456, { places: 2, step: 0.01 });
    fireEvent.keyDown(t.box, { key: "ArrowUp" });
    expect(t.onCommit).toHaveBeenLastCalledWith(0.133456);
    t.enter("0.4567");
    expect(t.onCommit).toHaveBeenLastCalledWith(0.4567);
    expect(t.box.value).toBe("0.46");
  });
});

describe("the line under the box", () => {
  const limited: Extra = { limit: (n) => Math.min(6000, n) };

  it("says what a limit did", () => {
    const t = setup(3000, limited);
    t.enter("99999");
    expect(t.line()).toBe("Limited to 6000.");
    expect(t.box.value).toBe("6000");
  });

  it("says so even when the limited number is the one already there", () => {
    const t = setup(6000, limited);
    t.enter("99999");
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.line()).toBe("Limited to 6000.");
  });

  it("says what could not be read", () => {
    const t = setup(3000, { whole: WHOLE });
    t.enter("1,20");
    expect(t.line()).toBe("Kerf couldn't read 1,20, so it kept 3000.");
    expect(t.onCommit).not.toHaveBeenCalled();
  });

  it.each(["1e3", "12mm", "1 200", "1,2,3", "0x10", "--3"])("refuses %s", (text) => {
    const t = setup(3000);
    t.enter(text);
    expect(t.onCommit).not.toHaveBeenCalled();
    expect(t.line()).toBe(`Kerf couldn't read ${text}, so it kept 3000.`);
  });

  it("reads a typographic minus as minus", () => {
    const t = setup(0, { step: 0.01 });
    t.enter("\u22120,08");
    expect(t.onCommit).toHaveBeenLastCalledWith(-0.08);
  });

  it("sits level with its box, takes no space and ignores the pointer", () => {
    const t = setup(3000, limited);
    t.enter("99999");
    const line = t.view.getByRole("status");
    expect(line.style.position).toBe("absolute");
    expect(line.style.top).toBe("50%");
    expect(line.style.pointerEvents).toBe("none");
    expect((line.parentElement as HTMLElement).style.position).toBe("relative");
  });

  it("goes when another control is pressed or keyed, and not before", () => {
    const t = setup(3000, limited);
    t.enter("99999");
    fireEvent.keyDown(t.box, { key: "Tab" });
    fireEvent.pointerDown(t.box);
    expect(t.line()).toBe("Limited to 6000.");
    fireEvent.pointerDown(document.body);
    expect(t.line()).toBe("");
    t.enter("99999");
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(t.line()).toBe("");
  });

  it("is not cleared by the press that raised it", () => {
    const t = setup(3000, limited);
    t.type("99999");
    fireEvent.pointerDown(document.body);
    expect(t.line()).toBe("Limited to 6000.");
  });

  it("tells a screen reader what the box shows, and ties the line to it", () => {
    const t = setup(3000);
    t.type("900x");
    expect(t.box.getAttribute("aria-valuetext")).toBe("900x");
    fireEvent.keyDown(t.box, { key: "Enter" });
    expect(t.box.getAttribute("aria-valuetext")).toBe("3000");
    expect(t.box.getAttribute("aria-invalid")).toBe("true");
    expect(t.box.getAttribute("aria-describedby")).toBe(t.view.getByRole("status").id);
  });

  it("goes when the number is changed by another control", () => {
    const t = setup(3000, limited);
    t.enter("99999");
    t.moveElsewhere(450);
    expect(t.line()).toBe("");
  });
});

describe("when START is held for a box", () => {
  it("brings the box into view in its column", () => {
    const view = render(
      <div style={{ overflowY: "auto" }}>
        <NumberField label="Speed" value={3000} onCommit={() => {}} />
      </div>
    );
    const box = view.getByRole("spinbutton") as HTMLInputElement;
    const column = view.container.firstElementChild as HTMLElement;
    let scrolled = 200;
    Object.defineProperties(column, {
      scrollHeight: { value: 900 },
      clientHeight: { value: 300 },
      scrollTop: { get: () => scrolled, set: (v: number) => (scrolled = v) },
    });
    column.getBoundingClientRect = () => ({ top: 100, bottom: 400 }) as DOMRect;
    box.getBoundingClientRect = () => ({ top: 20, bottom: 44 }) as DOMRect;
    act(() => box.focus());
    fireEvent.change(box, { target: { value: "abc" } });
    act(() => box.blur());
    let words: string | null = null;
    act(() => {
      words = takeStartHold();
    });
    expect(words).toBe("Speed still says 3000. Check it, then press START again.");
    expect(scrolled).toBe(104);
  });
});

describe("the ref", () => {
  it("is the box, so a caller can focus it", () => {
    const t = setup(3000);
    act(() => t.ref.current?.focus());
    expect(document.activeElement).toBe(t.box);
  });
});

describe("U8: the undo key", () => {
  /** Whether the press got past the box, for the panel to act on, and whether
   *  the box cancelled it. */
  function press(box: HTMLInputElement, keys: KeyboardEventInit) {
    const past = vi.fn();
    window.addEventListener("keydown", past);
    const prevented = !fireEvent.keyDown(box, keys);
    window.removeEventListener("keydown", past);
    return { past: past.mock.calls.length, prevented };
  }

  it.each([
    { key: "z", metaKey: true },
    { key: "z", ctrlKey: true },
    { key: "Z", metaKey: true, shiftKey: true },
  ])("with a draft, gives the box its own number back and goes no further: %o", (keys) => {
    const t = setup(3000);
    act(() => t.box.focus());
    t.type("900");
    expect(press(t.box, keys)).toEqual({ past: 0, prevented: true });
    expect(t.box.value).toBe("3000");
    act(() => t.box.blur());
    expect(t.onCommit).not.toHaveBeenCalled();
  });

  it("with no draft, is left for the history", () => {
    const t = setup(3000);
    act(() => t.box.focus());
    expect(press(t.box, { key: "z", metaKey: true })).toEqual({ past: 1, prevented: false });
  });
});
