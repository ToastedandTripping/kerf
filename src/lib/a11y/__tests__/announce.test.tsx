/**
 * The one way to speak (access AX2, AN-01 to AN-13): what lands in which live region, how
 * often, and where the regions sit while a dialog is open.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { render, cleanup, screen, act } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { announce, _resetAnnounce } from "../announce";

const region = (politeness: "polite" | "assertive") =>
  document.querySelector<HTMLElement>(`[aria-live="${politeness}"]`);

const lines = (politeness: "polite" | "assertive") =>
  Array.from(region(politeness)?.children ?? []).map((c) => c.textContent);

let heard: { at: number; kind: string; text: string }[] = [];
let seen = new WeakSet<Element>();
let made: HTMLElement[] = [];

/** Note every line that has appeared since the last look. */
function listen() {
  for (const kind of ["polite", "assertive"] as const) {
    for (const line of Array.from(region(kind)?.children ?? [])) {
      if (seen.has(line)) continue;
      seen.add(line);
      heard.push({ at: Date.now(), kind, text: line.textContent! });
    }
  }
}

/** Advance the clock, looking often enough to see each line as it lands. */
function wait(ms: number) {
  listen();
  for (let t = 0; t < ms; t += 50) {
    vi.advanceTimersByTime(Math.min(50, ms - t));
    listen();
  }
}

const texts = () => heard.map((h) => h.text);

function dialog(parent: Element = document.body) {
  const el = document.createElement("div");
  el.setAttribute("aria-modal", "true");
  const button = document.createElement("button");
  el.appendChild(button);
  parent.appendChild(el);
  made.push(el);
  return { el, button };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  useStore.setState({ jobRunning: false });
  _resetAnnounce();
  heard = [];
  seen = new WeakSet();
});

afterEach(() => {
  cleanup();
  for (const el of made) el.remove();
  made = [];
  _resetAnnounce();
  useStore.setState({ jobRunning: false });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("AN-01 two regions", () => {
  it("text lands in the polite region, and `now` lands in the assertive one", () => {
    announce("Saved.");
    wait(100);
    announce("Connection lost.", { now: true });
    wait(1100);
    expect(lines("polite")).toEqual(["Saved."]);
    expect(lines("assertive")).toEqual(["Connection lost."]);
    expect(region("polite")!.parentElement).toBe(document.body);
  });
});

describe("AN-02 a region made on the spot", () => {
  it("is in the page 100 ms before its text", () => {
    announce("Saved.");
    expect(region("polite")).not.toBeNull();
    expect(lines("polite")).toEqual([]);
    vi.advanceTimersByTime(99);
    expect(lines("polite")).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(lines("polite")).toEqual(["Saved."]);
  });

  it("is written at once when it has been there a while", () => {
    announce("One.");
    wait(2000);
    announce("Two.");
    expect(lines("polite")).toContain("Two.");
  });
});

describe("AN-03 an open dialog", () => {
  it("holds the text, and after it closes the body does", () => {
    const { el } = dialog();
    announce("Inside.");
    wait(300);
    expect(el.contains(region("polite"))).toBe(true);
    expect(lines("polite")).toEqual(["Inside."]);
    el.remove();
    wait(1000);
    announce("Outside.");
    wait(100);
    expect(region("polite")!.parentElement).toBe(document.body);
    expect(lines("polite")).toEqual(["Outside."]);
  });

  it("has the regions as soon as it takes focus, so the first message does not wait", () => {
    const { el, button } = dialog();
    button.focus();
    expect(el.contains(region("polite"))).toBe(true);
    expect(el.contains(region("assertive"))).toBe(true);
    vi.advanceTimersByTime(100);
    announce("Ready.");
    expect(lines("polite")).toEqual(["Ready."]);
  });
});

describe("AN-04 a dialog that closes during a wait", () => {
  it("the waiting text lands in the body", () => {
    const { el } = dialog();
    announce("First.");
    wait(300);
    announce("Second.");
    el.remove();
    wait(1100);
    expect(region("polite")!.parentElement).toBe(document.body);
    expect(lines("polite")).toEqual(["Second."]);
  });

  it("so does text that was settling when it closed", () => {
    const { el } = dialog();
    announce("First.");
    vi.advanceTimersByTime(50);
    el.remove();
    wait(200);
    expect(region("polite")!.parentElement).toBe(document.body);
    expect(texts()).toEqual(["First."]);
  });
});

describe("AN-05 repeated words", () => {
  it("are dropped within a second and spoken again after it", () => {
    announce("Saved.");
    wait(500);
    announce("Saved.");
    wait(2000);
    expect(texts()).toEqual(["Saved."]);
    announce("Saved.");
    wait(100);
    expect(texts()).toEqual(["Saved.", "Saved."]);
  });

  it("are not queued twice while waiting", () => {
    announce("One.");
    announce("Two.");
    wait(1500);
    announce("Three.");
    announce("Three.");
    wait(3000);
    expect(texts()).toEqual(["One.", "Two.", "Three."]);
  });
});

describe("AN-06 outside a job", () => {
  it("messages arrive in order, a second apart", () => {
    announce("One.");
    announce("Two.");
    announce("Three.");
    wait(4000);
    expect(texts()).toEqual(["One.", "Two.", "Three."]);
    expect(heard[1].at - heard[0].at).toBeGreaterThanOrEqual(1000);
    expect(heard[2].at - heard[1].at).toBeGreaterThanOrEqual(1000);
  });

  it("three wait behind the one spoken, and a fourth drops the oldest of them", () => {
    for (const t of ["One.", "Two.", "Three.", "Four.", "Five."]) announce(t);
    wait(6000);
    expect(texts()).toEqual(["One.", "Three.", "Four.", "Five."]);
  });
});

describe("AN-07 in a job", () => {
  it("200 messages over ten seconds give at most eleven lines, the last one last", () => {
    useStore.setState({ jobRunning: true });
    for (let i = 1; i <= 200; i++) {
      announce(`Line ${i}.`);
      wait(50);
    }
    wait(3000);
    expect(heard.length).toBeLessThanOrEqual(11);
    expect(heard.length).toBeGreaterThanOrEqual(9);
    expect(texts()[heard.length - 1]).toBe("Line 200.");
    for (let i = 1; i < heard.length; i++) {
      expect(heard[i].at - heard[i - 1].at).toBeGreaterThanOrEqual(1000);
    }
  });

  it("going back to what was just said leaves nothing out of date waiting", () => {
    useStore.setState({ jobRunning: true });
    announce("Paused.");
    wait(200);
    announce("Running.");
    announce("Paused.");
    wait(3000);
    expect(texts()).toEqual(["Paused."]);
  });
});

describe("AN-08 alarms go first", () => {
  it("is spoken next, and a later ordinary message does not displace it", () => {
    useStore.setState({ jobRunning: true });
    announce("One.");
    wait(100);
    announce("Two.");
    announce("Alarm.", { now: true });
    announce("Three.");
    wait(3000);
    expect(texts()).toEqual(["One.", "Alarm.", "Three."]);
    expect(heard[1].kind).toBe("assertive");
  });

  it("two different alarms are both heard, in order", () => {
    announce("One.");
    wait(100);
    announce("Stop failed.", { now: true });
    announce("Connection lost.", { now: true });
    wait(3000);
    expect(texts()).toEqual(["One.", "Stop failed.", "Connection lost."]);
  });

  it("holds three, dropping the oldest", () => {
    announce("One.");
    for (const t of ["A.", "B.", "C.", "D."]) announce(t, { now: true });
    wait(5000);
    expect(texts()).toEqual(["One.", "B.", "C.", "D."]);
  });

  it("takes over a message that was waiting as ordinary news", () => {
    announce("One.");
    announce("Two.");
    announce("Lost.");
    announce("Lost.", { now: true });
    wait(5000);
    expect(heard.map((h) => [h.kind, h.text])).toEqual([
      ["polite", "One."],
      ["assertive", "Lost."],
      ["polite", "Two."],
    ]);
  });
});

describe("AN-09 a job that starts with three waiting", () => {
  it("speaks only the latest", () => {
    for (const t of ["One.", "Two.", "Three.", "Four."]) announce(t);
    wait(100);
    useStore.setState({ jobRunning: true });
    wait(4000);
    expect(texts()).toEqual(["One.", "Four."]);
  });
});

describe("AN-10 one dialog over another", () => {
  it("puts the region in the one holding focus, wherever it is in the page", () => {
    const palette = dialog();
    const other = dialog();
    palette.button.focus();
    announce("Palette.");
    wait(200);
    expect(palette.el.contains(region("polite"))).toBe(true);
    expect(other.el.contains(region("polite"))).toBe(false);
  });
});

describe("AN-14 a line taken away before it could be read", () => {
  it("is written again when its dialog closes in the same turn", () => {
    const { el, button } = dialog();
    button.focus();
    wait(200);
    announce("Imported.");
    el.remove();
    wait(500);
    expect(region("polite")!.parentElement).toBe(document.body);
    expect(lines("polite")).toEqual(["Imported."]);
  });

  it("is written again when a dialog takes focus and empties its region", () => {
    announce("Alarm.", { now: true });
    wait(100);
    const { el, button } = dialog();
    button.focus();
    wait(500);
    expect(el.contains(region("assertive"))).toBe(true);
    expect(lines("assertive")).toEqual(["Alarm."]);
  });

  it("is left alone when it stayed", () => {
    announce("Saved.");
    wait(2000);
    expect(texts()).toEqual(["Saved."]);
    expect(lines("polite")).toEqual(["Saved."]);
  });
});

function Panel({ open, extra }: { open: boolean; extra: boolean }) {
  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label="Panel">
      <button>Done</button>
      {extra && <p>More</p>}
    </div>
  );
}

describe("AN-11 a React dialog with the region inside", () => {
  it("can re-render, gain a last child and unmount", () => {
    const errors = vi.spyOn(console, "error");
    const view = render(<Panel open extra={false} />);
    act(() => screen.getByRole("button").focus());
    announce("Inside.");
    wait(200);
    view.rerender(<Panel open extra />);
    expect(screen.getByText("More")).toBeTruthy();
    expect(screen.getByRole("dialog").contains(region("polite"))).toBe(true);
    expect(lines("polite")).toEqual(["Inside."]);
    // The dialog's own children are all still there.
    expect(screen.queryByRole("button", { name: "Done" })).not.toBeNull();
    view.rerender(<Panel open extra={false} />);
    view.rerender(<Panel open={false} extra={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("AN-12 the regions are quiet furniture", () => {
  it("add no status or alert role, and nothing to focus", () => {
    const before = document.activeElement;
    announce("Saved.");
    announce("Lost.", { now: true });
    wait(2000);
    expect(screen.queryAllByRole("status")).toEqual([]);
    expect(screen.queryAllByRole("alert")).toEqual([]);
    const focusable =
      "[data-announce][tabindex], [data-announce] [tabindex], [data-announce] button";
    expect(document.querySelector(focusable)).toBeNull();
    expect(document.activeElement).toBe(before);
  });
});

describe("AN-13 failure and housekeeping", () => {
  it("a failing page call does not reach the caller, and later messages still speak", () => {
    const spy = vi.spyOn(document, "createElement").mockImplementation(() => {
      throw new Error("no page");
    });
    expect(() => announce("Lost.")).not.toThrow();
    spy.mockRestore();
    wait(1100);
    announce("Back.");
    wait(100);
    expect(texts()).toEqual(["Back."]);
  });

  it("a failure when the waiting message comes due stays inside", () => {
    announce("One.");
    wait(100);
    announce("Two.");
    const spy = vi.spyOn(document, "createElement").mockImplementation(() => {
      throw new Error("no page");
    });
    expect(() => wait(2000)).not.toThrow();
    spy.mockRestore();
  });

  it("a failure once a new region has settled stays inside", () => {
    announce("One.");
    const spy = vi.spyOn(document, "createElement").mockImplementation(() => {
      throw new Error("no page");
    });
    expect(() => vi.advanceTimersByTime(100)).not.toThrow();
    spy.mockRestore();
  });

  it("leaves no timer running once nothing waits, and lines leave after ten seconds", () => {
    announce("One.");
    announce("Two.");
    wait(2000);
    wait(10_000);
    expect(lines("polite")).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("says nothing for empty text", () => {
    announce("");
    expect(region("polite")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
