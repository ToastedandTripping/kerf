/**
 * The picture window: a typed DPI belongs to one picture and stays in range,
 * and the buttons stay in view in a small window.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import path from "path";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useStore } from "../../../app/store";
import { DEFAULT_LAYERS } from "../../../app/types";
import { ImageImportDialog } from "../ImageImportDialog";

const picture = (name: string | null) => (
  <ImageImportDialog
    open={name !== null}
    imageData={name && `data:image/png;base64,${name}`}
    fileName={name ? `${name}.png` : ""}
    imageWidth={600}
    imageHeight={300}
    onClose={() => {}}
    onImported={() => {}}
  />
);

const box = () => screen.getByRole("spinbutton") as HTMLInputElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const importButton = () => screen.getByRole("button", { name: "Import" }) as HTMLButtonElement;
const widths = () => useStore.getState().objects.map((o) => o.transform.width);
const page = () => document.body.textContent ?? "";

beforeEach(() => {
  localStorage.clear();
  useStore.setState({
    objects: [],
    objectsById: new Map(),
    selectedIds: [],
    selectedSet: new Set(),
    consoleLines: [],
    layers: DEFAULT_LAYERS.map((l) => ({ ...l })),
    jobRunning: false,
    motionPending: false,
    machineState: "idle",
  });
});

afterEach(cleanup);

describe("a typed DPI", () => {
  it.each([
    ["another picture", "BBBB"],
    ["the same picture again", "AAAA"],
  ])("is gone for %s", (_what, next) => {
    const view = render(picture("AAAA"));
    type("600");
    fireEvent.click(importButton());
    view.rerender(picture(null));
    view.rerender(picture(next));
    expect(box().value).toBe("");
    fireEvent.click(importButton());
    expect(widths()[0]).toBeCloseTo(25.4, 6);
    expect(widths()[1]).toBeCloseTo(50.8, 6);
  });

  it.each(["-300", "0", "35", "1201"])("of %s imports nothing, and says why", (value) => {
    render(picture("AAAA"));
    type(value);
    fireEvent.click(importButton());
    expect(widths()).toEqual([]);
    expect(importButton().disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe(
      "Type a DPI from 36 to 1200, or clear the box."
    );
    type("");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(importButton());
    expect(widths()[0]).toBeCloseTo(50.8, 6);
  });

  it.each([
    ["36", (600 / 36) * 25.4],
    ["1200", 12.7],
  ])("of %s is taken", (value, width) => {
    render(picture("AAAA"));
    type(value);
    fireEvent.click(importButton());
    expect(widths()[0]).toBeCloseTo(width, 6);
  });
});

describe("what the window says", () => {
  const layer = (name: RegExp) => screen.getByRole("button", { name });
  const WARNING =
    "Kerf burns the whole picture at this layer's power. Engrave is the usual choice.";

  it("gives each layer's power and speed, and no mode word", () => {
    render(picture("AAAA"));
    expect(layer(/^Cut/).textContent).toBe("Cut100%, 1200 mm/min");
    expect(layer(/^Engrave/).textContent).toBe("Engrave50%, 6000 mm/min");
  });

  it("warns on a line layer only, and keeps the warning's room", () => {
    render(picture("AAAA"));
    expect(screen.queryByRole("status")).toBeNull();
    const kept = screen.getByText(WARNING);
    fireEvent.click(layer(/^Cut/));
    expect(screen.getByRole("status")).toBe(kept);
    expect(layer(/^Cut/).getAttribute("aria-pressed")).toBe("true");
    // The tip shares the place, and is for fill layers.
    expect(screen.queryByRole("button", { name: "Dismiss tip" })).toBeNull();
    fireEvent.click(layer(/^Engrave/));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss tip" })).toBeTruthy();
  });

  it.each([
    ["switched off", { output: false }],
    ["hidden", { visible: false }],
  ])("says that nothing burns on a layer that is %s", (_what, off) => {
    useStore.setState({ layers: DEFAULT_LAYERS.map((l) => ({ ...l, ...off })) });
    render(picture("AAAA"));
    for (const name of [/^Engrave/, /^Cut/]) {
      fireEvent.click(layer(name));
      expect(screen.getByRole("status").textContent).toBe(
        "This layer is switched off, so the picture won't burn."
      );
    }
    expect(screen.queryByRole("button", { name: "Dismiss tip" })).toBeNull();
  });

  it("leads with the size, and gives a wrong DPI the same place", () => {
    render(picture("AAAA"));
    const size = screen.getByText("This will be 51 x 25 mm");
    type("5");
    expect(screen.getByRole("alert")).toBe(size);
    type("600");
    expect(size.textContent).toBe("This will be 25 x 13 mm");
  });

  it("fills Import with the one blue, and gives the tip a full-size close mark", () => {
    render(picture("AAAA"));
    expect(importButton().style.background).toBe("var(--accent-strong)");
    const close = screen.getByRole("button", { name: "Dismiss tip" });
    expect([close.style.width, close.style.height]).toEqual(["24px", "24px"]);
  });
});

describe("the layer a picture starts on", () => {
  const chosen = () =>
    screen
      .getAllByRole("button", { pressed: true })
      .map((b) => b.querySelector("span")!.textContent);
  const choose = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
  const status = () => screen.queryByRole("status")?.textContent;
  const [engrave, score, cut, ...rest] = DEFAULT_LAYERS;

  it.each([
    ["another picture", "BBBB"],
    ["the same picture again", "AAAA"],
  ])("is Engrave again for %s, after Cut was picked", (_what, next) => {
    const view = render(picture("AAAA"));
    expect(chosen()).toEqual(["Engrave"]);
    choose(/^Cut/);
    view.rerender(picture("AAAA"));
    expect(chosen()).toEqual(["Cut"]);
    fireEvent.click(importButton());
    view.rerender(picture(null));
    view.rerender(picture(next));
    expect(chosen()).toEqual(["Engrave"]);
    fireEvent.click(importButton());
    expect(useStore.getState().objects.map((o) => o.layerIndex)).toEqual([cut.index, 0]);
  });

  it.each([
    ["switched off", { output: false }],
    ["hidden", { visible: false }],
    ["set to line", { mode: "line" as const }],
  ])("is the next fill layer when Engrave is %s", (_what, change) => {
    const second = { ...rest[0], mode: "offsetFill" as const };
    useStore.setState({ layers: [{ ...engrave, ...change }, score, cut, second] });
    render(picture("AAAA"));
    expect(chosen()).toEqual([second.name]);
    fireEvent.click(importButton());
    expect(useStore.getState().objects[0].layerIndex).toBe(second.index);
  });

  it("is the first layer, with the warning, when no fill layer is on", () => {
    useStore.setState({ layers: [{ ...engrave, output: false }, score, cut] });
    render(picture("AAAA"));
    expect(chosen()).toEqual(["Engrave"]);
    expect(status()).toBe("This layer is switched off, so the picture won't burn.");
  });

  it("is judged by the layer itself when the list has been reordered", () => {
    useStore.setState({ layers: [cut, score, engrave] });
    render(picture("AAAA"));
    expect(chosen()).toEqual(["Engrave"]);
    expect(status()).toBeUndefined();
    fireEvent.click(importButton());
    const [object] = useStore.getState().objects;
    expect([object.layerIndex, object.stroke]).toEqual([engrave.index, engrave.color]);
    choose(/^Cut/);
    expect(status()).toContain("Kerf burns the whole picture");
  });
});

describe("a small window", () => {
  it("keeps the warning with the buttons, out of the part that scrolls", () => {
    render(picture("AAAA"));
    fireEvent.click(screen.getByRole("button", { name: /^Cut/ }));
    const [, body, footer] = Array.from(screen.getByRole("dialog").children) as HTMLElement[];
    expect(body.contains(screen.getByRole("status"))).toBe(false);
    expect(footer.contains(screen.getByRole("status"))).toBe(true);
  });

  it("is no taller than the screen, and scrolls everything but the buttons", () => {
    render(picture("AAAA"));
    const dialog = screen.getByRole("dialog", { name: "Import AAAA.png" });
    expect(dialog.className).toBe("k-import-window");
    const css = readFileSync(path.resolve(__dirname, "../../../index.css"), "utf8");
    const at = css.indexOf(".k-import-window {");
    expect(css.slice(at, css.indexOf("}", at))).toContain("max-height: calc(100vh - 48px);");

    const [, body, footer] = Array.from(dialog.children) as HTMLElement[];
    expect(body.getAttribute("style")).toContain("overflow-y: auto");
    expect(body.contains(box())).toBe(true);
    expect(body.contains(importButton())).toBe(false);
    expect(footer.contains(importButton())).toBe(true);
    expect(footer.contains(screen.getByRole("button", { name: "Cancel" }))).toBe(true);
  });

  const traceBox = () =>
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Open trace dialog after import" });

  // That it is in view at a given window height takes a photo: there is no layout here.
  it("keeps the trace box out of the part that scrolls, just above the tip that names it", () => {
    render(picture("AAAA"));
    const [, body, footer] = Array.from(screen.getByRole("dialog").children) as HTMLElement[];
    expect(body.contains(traceBox())).toBe(false);
    expect(footer.contains(traceBox())).toBe(true);
    const row = traceBox().closest("label")!.parentElement!;
    expect(row.parentElement).toBe(footer);
    expect(row.previousElementSibling!.contains(screen.getByRole("radiogroup"))).toBe(true);
    expect(row.nextElementSibling!.textContent).toContain("untick the trace box above");
  });

  it("starts with the trace box ticked, and Import passes on what it says", () => {
    const onImported = vi.fn();
    render(
      <ImageImportDialog
        open
        imageData="data:image/png;base64,AAAA"
        fileName="AAAA.png"
        imageWidth={600}
        imageHeight={300}
        onClose={() => {}}
        onImported={onImported}
      />
    );
    expect(traceBox().checked).toBe(true);
    fireEvent.click(importButton());
    fireEvent.click(traceBox());
    fireEvent.click(importButton());
    expect(onImported.mock.calls).toEqual([[true], [false]]);
  });

  it("carries no advice about what comes after a trace", () => {
    render(picture("AAAA"));
    expect(page()).not.toContain("After tracing");
  });
});
