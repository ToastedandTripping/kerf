/**
 * Importing a preset file. Kerf counted speed in mm/s until v0.8.6, and a file
 * exported then holds 10 where Kerf now means 600: a 90% cut at 10 mm/min can
 * start a fire. Nothing doubtful may reach the library before the person answers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  content: "" as string | Promise<string>,
  written: "",
  read: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => "/tmp/presets.json"),
  save: vi.fn(async () => "/tmp/presets.json"),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readTextFile: vi.fn(async () => {
    h.read();
    return h.content;
  }),
  writeTextFile: vi.fn(async (_path: string, text: string) => {
    h.written = text;
  }),
}));

import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_MATERIALS } from "../../../lib/materials";
import type { MaterialPreset } from "../../../app/types";
import { CollapsibleSection } from "../CollapsibleSection";
import { MaterialLibrary } from "../MaterialLibrary";

const own = (speed: number, id = "custom_1", name = "My birch"): MaterialPreset => ({
  id,
  name,
  material: "Birch",
  thickness: "3mm",
  mode: "line",
  power: 90,
  powerMin: 0,
  speed,
  passes: 1,
  airAssist: true,
  interval: 0.1,
});

/** Kerf's own presets as a file with every speed off by `times` holds them. */
const builtIns = (times: number) =>
  DEFAULT_MATERIALS.map((m) => ({ ...m, speed: m.speed * times }));

/** The speeds in the library that did not come with Kerf, by id. */
function added(): Record<string, number> {
  const shipped = new Set(DEFAULT_MATERIALS.map((m) => m.id));
  return Object.fromEntries(
    useStore
      .getState()
      .materials.filter((m) => !shipped.has(m.id))
      .map((m) => [m.id, m.speed])
  );
}

function mount() {
  render(<MaterialLibrary />);
}

/** Import `file` and wait until the panel has done all it does unasked. */
async function importFile(file: unknown) {
  h.content = typeof file === "string" ? file : JSON.stringify(file);
  h.read.mockClear();
  await act(async () => {
    fireEvent.click(screen.getByTitle("Import materials from JSON"));
    await vi.waitFor(() => expect(h.read).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 0));
  });
}

const setLibrary = (materials: MaterialPreset[]) => act(() => useStore.setState({ materials }));
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const said = () => screen.queryByRole("status")?.textContent ?? "";

beforeEach(() => {
  useStore.setState({ materials: DEFAULT_MATERIALS, consoleLines: [] });
  mount();
});
afterEach(cleanup);

describe("a preset file in mm/s", () => {
  it("PF1: adds nothing until asked, then adds 10 as 600", async () => {
    await importFile([...builtIns(1 / 60), own(10)]);
    expect(added()).toEqual({});
    expect(said()).toContain("These speeds look 60 times too low. Correct them?");
    expect(said()).toContain("My birch: 10 becomes 600 mm/min.");

    press("Correct and import");
    expect(added()).toEqual({ custom_1: 600 });
    expect(said()).toBe("Imported 1 preset.");
    expect(document.activeElement).toBe(screen.getByTitle("Import materials from JSON"));
  });

  it("PF2: asks about a speed that would pass for normal on its own", async () => {
    await importFile([...builtIns(1 / 60), own(200)]);
    expect(added()).toEqual({});
    press("Correct and import");
    expect(added()).toEqual({ custom_1: 12000 });
  });

  it("PF3: Cancel adds nothing", async () => {
    await importFile([...builtIns(1 / 60), own(10)]);
    expect(added()).toEqual({});
    press("Cancel import");
    expect(added()).toEqual({});
    expect(said()).toBe("Import cancelled. Nothing was added.");
  });

  it("PF4: keeps the file's own numbers only when the person says so", async () => {
    await importFile([...builtIns(1 / 60), own(10)]);
    expect(added()).toEqual({});
    press("Import without correcting");
    expect(added()).toEqual({ custom_1: 10 });
  });

  it("PF5: corrects Kerf's own presets too, where the library lacks them", async () => {
    setLibrary([]);
    await importFile([...builtIns(1 / 60), own(10)]);
    expect(useStore.getState().materials).toEqual([]);
    press("Correct and import");
    expect(useStore.getState().materials).toEqual([...DEFAULT_MATERIALS, own(600)]);
  });
});

describe("a preset file multiplied by 60", () => {
  it("PF6: divides what was multiplied and leaves a normal speed alone", async () => {
    await importFile([...builtIns(60), own(36000), own(600, "custom_2", "My walnut")]);
    expect(added()).toEqual({});
    expect(said()).toContain("These speeds look 60 times too high. Correct them?");
    expect(said()).toContain("My birch: 36000 becomes 600 mm/min.");
    expect(said()).toContain("My walnut: stays at 600 mm/min. Check it before you burn.");

    press("Correct and import");
    expect(added()).toEqual({ custom_1: 600, custom_2: 600 });
  });
});

describe("a preset file with nothing to compare, or built-ins that disagree", () => {
  it("PF7: names a speed outside 60 to 36000 and adds nothing until told to", async () => {
    await importFile([
      own(59),
      own(60, "b", "Low"),
      own(36000, "c", "High"),
      own(36001, "d", "Far"),
    ]);
    expect(added()).toEqual({});
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "My birch: 59 mm/min",
      "Far: 36001 mm/min",
    ]);
    expect(screen.queryByRole("button", { name: "Correct and import" })).toBeNull();

    press("Import anyway");
    expect(added()).toEqual({ custom_1: 59, b: 60, c: 36000, d: 36001 });
  });

  it("PF8: names a slow preset beside built-ins that are right", async () => {
    await importFile([...builtIns(1), own(10)]);
    expect(added()).toEqual({});
    expect(said()).toContain("My birch: 10 mm/min");
  });

  it("PF9: asks about every preset when only some built-ins are off", async () => {
    const [first, ...rest] = builtIns(1 / 60);
    await importFile([{ ...first, speed: first.speed * 60 }, ...rest, own(200)]);
    expect(added()).toEqual({});
    expect(said()).toContain("My birch: 200 mm/min");
  });

  const SLOW_WORDS = "Under 60 mm/min the material can catch fire.";
  const FAST_WORDS = "Over 36000 mm/min is faster than any preset Kerf comes with.";

  it("PF16: explains only the slow limit when every named speed is slow", async () => {
    await importFile([own(10)]);
    expect(said()).toContain(SLOW_WORDS);
    expect(said()).not.toContain(FAST_WORDS);
  });

  it("PF17: explains only the fast limit when every named speed is fast", async () => {
    await importFile([own(40000)]);
    expect(said()).toContain(FAST_WORDS);
    expect(said()).not.toContain(SLOW_WORDS);
  });

  it("PF18: explains both limits when the file is past both", async () => {
    await importFile([own(10), own(40000, "b", "Far")]);
    expect(said()).toContain(SLOW_WORDS);
    expect(said()).toContain(FAST_WORDS);
  });

  it("PF26: says how many presets wait, since the list can run on out of sight", async () => {
    // Only the slow one is listed; three would go in.
    await importFile([own(10), own(600, "b", "Oak"), own(700, "c", "Ash")]);
    expect(said()).toContain("None of the 3 presets has been added yet.");
    press("Cancel import");
    await importFile([...builtIns(1 / 60), own(10), own(20, "b", "Oak")]);
    expect(said()).toContain("None of the 2 presets has been added yet.");
    press("Cancel import");
    await importFile([own(10)]);
    expect(said()).toContain("Nothing has been added yet.");
  });
});

describe("a preset file with nothing wrong", () => {
  it("PF10: a bare list from a later Kerf goes in without a question", async () => {
    await importFile([...builtIns(1), own(600)]);
    expect(added()).toEqual({ custom_1: 600 });
    expect(screen.queryByRole("button", { name: "Cancel import" })).toBeNull();
  });

  it("PF11: says so when every preset is already there", async () => {
    await importFile(builtIns(1));
    expect(useStore.getState().consoleLines.map((l) => l.text)).toEqual([
      "Every preset in this file is already in your library. Nothing was added.",
    ]);
    expect(said()).toBe("Every preset in this file is already in your library. Nothing was added.");
  });
});

describe("a stamped preset file", () => {
  async function exported() {
    h.written = "";
    await act(async () => {
      fireEvent.click(screen.getByTitle("Export materials to JSON"));
      await vi.waitFor(() => expect(h.written).not.toBe(""));
    });
    return JSON.parse(h.written);
  }

  it("PF12: export says its version and unit, and import reads it back", async () => {
    setLibrary([...DEFAULT_MATERIALS, own(600)]);
    const file = await exported();
    expect(file).toEqual({
      kerfPresetFile: 1,
      speedUnit: "mm/min",
      presets: [...DEFAULT_MATERIALS, own(600)],
    });

    setLibrary(DEFAULT_MATERIALS);
    await importFile(file);
    expect(added()).toEqual({ custom_1: 600 });
  });

  it("PF13: the stamp does not vouch for a slow speed", async () => {
    await importFile({ kerfPresetFile: 1, speedUnit: "mm/min", presets: [own(10)] });
    expect(said()).toContain("My birch: 10 mm/min");
    expect(added()).toEqual({});
  });

  it("PF14: a file from a newer Kerf is refused in plain words", async () => {
    await importFile({ kerfPresetFile: 2, presets: [own(600)] });
    expect(said()).toContain("saved by a newer version of Kerf");
    expect(added()).toEqual({});
  });
});

describe("in the Materials section", () => {
  function Section() {
    const [open, setOpen] = useState(false);
    return (
      <CollapsibleSection title="Materials" open={open} onToggle={() => setOpen(!open)} keepMounted>
        <MaterialLibrary />
      </CollapsibleSection>
    );
  }

  it("PF15: closing the section keeps the question and its answers", async () => {
    cleanup();
    render(<Section />);
    expect(screen.queryByTitle("Import materials from JSON")).toBeNull();
    press("Materials");
    await importFile([...builtIns(1 / 60), own(10)]);

    press("Materials");
    expect(screen.queryByRole("button", { name: "Correct and import" })).toBeNull();
    press("Materials");

    press("Correct and import");
    expect(added()).toEqual({ custom_1: 600 });
  });
});

/** jsdom has no layout, so the column and the notice get made-up rectangles:
 *  a column 273px tall, from 100 down to 373, as the sidebar is in a small window. */
describe("bringing the notice into view", () => {
  type Edges = { top: number; bottom: number };
  let notice: Edges;
  let rects: { mockRestore: () => void } | undefined;

  afterEach(() => rects?.mockRestore());

  /** Draw `children` in that column and give back the column. */
  function inColumn(children: React.ReactNode): HTMLElement {
    cleanup();
    const around = (inside: React.ReactNode) => (
      <div data-testid="column" style={{ overflowY: "auto" }}>
        {inside}
      </div>
    );
    // Empty first, so that the rectangles are there when the library is drawn.
    const { rerender } = render(around(null));
    const column = screen.getByTestId("column");
    Object.defineProperties(column, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 273 },
      scrollTop: { value: 0, writable: true },
    });
    rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element
    ) {
      return (this === column ? { top: 100, bottom: 373 } : notice) as DOMRect;
    });
    rerender(around(children));
    return column;
  }

  it("PF19: scrolls to a tall question, and not past its title", async () => {
    const column = inColumn(<MaterialLibrary />);
    const search = screen.getByRole("textbox", { name: "Search materials" });
    act(() => search.focus());
    // 334px, taller than the column: its title stops 8px under the column's top.
    notice = { top: 340, bottom: 674 };
    await importFile([own(10)]);
    expect(column.scrollTop).toBe(232);
    expect(document.activeElement).toBe(search);
  });

  it("PF20: leaves a tall question that is already at the top", async () => {
    const column = inColumn(<MaterialLibrary />);
    notice = { top: 104, bottom: 600 };
    await importFile([own(10)]);
    expect(column.scrollTop).toBe(0);
  });

  it("PF21: scrolls to a result line at the foot", async () => {
    const column = inColumn(<MaterialLibrary />);
    notice = { top: 360, bottom: 390 };
    await importFile([own(600)]);
    expect(said()).toBe("Imported 1 preset.");
    expect(column.scrollTop).toBe(33);
  });

  it("PF22: scrolls to an error, and again when the same one comes back", async () => {
    const column = inColumn(<MaterialLibrary />);
    notice = { top: 360, bottom: 390 };
    await importFile({});
    expect(said()).toBe("This is not a Kerf preset file. Nothing was added.");
    expect(column.scrollTop).toBe(33);

    column.scrollTop = 0;
    await importFile({});
    expect(column.scrollTop).toBe(33);
  });

  it("PF23: scrolls nothing when there is nothing to show", () => {
    notice = { top: 360, bottom: 390 };
    const column = inColumn(<MaterialLibrary />);
    expect(column.scrollTop).toBe(0);
  });

  /** Import `file` into a section that is closed before the file has been read. */
  async function importWhileClosed(file: unknown): Promise<HTMLElement> {
    function Section() {
      const [open, setOpen] = useState(true);
      return (
        <CollapsibleSection
          title="Materials"
          open={open}
          onToggle={() => setOpen(!open)}
          keepMounted
        >
          <MaterialLibrary shown={open} />
        </CollapsibleSection>
      );
    }
    const column = inColumn(<Section />);
    // A hidden box reads as all zeros, which is above the column's top.
    notice = { top: 0, bottom: 0 };
    let arrive = (_text: string) => {};
    h.content = new Promise<string>((done) => (arrive = done));
    h.read.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByTitle("Import materials from JSON"));
      await vi.waitFor(() => expect(h.read).toHaveBeenCalled());
    });
    press("Materials");
    await act(async () => {
      arrive(JSON.stringify(file));
      await new Promise((done) => setTimeout(done, 0));
    });
    return column;
  }

  it("PF24: shows a question that arrived in a closed section when it is opened", async () => {
    const column = await importWhileClosed([own(10)]);
    expect(screen.getByRole("status", { hidden: true }).textContent).toContain(
      "My birch: 10 mm/min"
    );
    expect(column.scrollTop).toBe(0);

    notice = { top: 340, bottom: 674 };
    press("Materials");
    expect(column.scrollTop).toBe(232);

    // And each time after, as long as it waits.
    press("Materials");
    column.scrollTop = 0;
    press("Materials");
    expect(column.scrollTop).toBe(232);

    // What came of it is not scrolled to again.
    press("Cancel import");
    press("Materials");
    column.scrollTop = 0;
    press("Materials");
    expect(column.scrollTop).toBe(0);
  });

  it("PF27: scrolls nothing for a result that arrives in a closed section", async () => {
    const column = await importWhileClosed([own(600)]);
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe("Imported 1 preset.");
    expect(column.scrollTop).toBe(0);
  });

  it("PF25: holds the answers at the foot of the column", async () => {
    await importFile([own(10)]);
    const row = screen.getByRole("button", { name: "Cancel import" }).parentElement!;
    expect(row.style.position).toBe("sticky");
    expect(parseFloat(row.style.bottom)).toBe(0);
    // The box gives up its foot padding, so the row reaches its edge.
    expect(parseFloat(row.parentElement!.style.paddingBottom)).toBe(0);
  });
});
