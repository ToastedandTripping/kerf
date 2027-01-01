/**
 * STOP sits above every overlay. These could undo that without touching the job bar: another
 * element drawn as high, a surface in the browser's top layer (above every z-index), an ancestor
 * that starts a stacking context and so caps STOP inside it, or one that leaves STOP drawn but
 * dead to the pointer. The first two are read from the source, where a stacking order must be
 * written out or be STOP's own constant, so that none can hide in a name. The others are read from
 * the rendered App.
 *
 * jsdom resolves no stylesheet, so the ancestor walk sees inline styles only. The computed-style
 * walk in scripts/ui-audit/stop-reach.js covers stylesheet and class rules.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const h = vi.hoisted(() => ({ Null: () => null }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: new Promise(() => {}), destroy: () => Promise.resolve() }),
}));
// As appRecoveryFocus.test.tsx, but the job bar is real.
vi.mock("../autoSave", () => ({
  startAutoSave: vi.fn(),
  checkRecoveryFile: vi.fn(() => Promise.resolve(null)),
  clearRecoveryFile: vi.fn(),
}));
vi.mock("../../components/panels/PdfImportDialog", () => ({ PdfImportDialog: h.Null }));
vi.mock("../../components/topbar/MenuBar", () => ({ MenuBar: h.Null }));
vi.mock("../../components/toolbar/Toolbar", () => ({ Toolbar: h.Null }));
vi.mock("../../components/viewport/Viewport", () => ({ Viewport: h.Null }));
vi.mock("../../components/viewport/Rulers", () => ({ Rulers: h.Null }));
vi.mock("../../components/panels/LayerPanel", () => ({ LayerPanel: h.Null }));
vi.mock("../../components/panels/MaterialLibrary", () => ({ MaterialLibrary: h.Null }));
vi.mock("../../components/panels/PropertiesPanel", () => ({ PropertiesPanel: h.Null }));
vi.mock("../../components/panels/MachinePanel", () => ({ MachinePanel: h.Null }));
vi.mock("../../components/bottom/StatusBar", () => ({ StatusBar: h.Null }));
vi.mock("../../components/bottom/Console", () => ({ Console: h.Null }));
vi.mock("../../components/bottom/JobPreview", () => ({ JobPreview: h.Null }));
vi.mock("../../components/panels/GrblSettingsDialog", () => ({ GrblSettingsDialog: h.Null }));
vi.mock("../../components/panels/MaterialTestDialog", () => ({ MaterialTestDialog: h.Null }));
vi.mock("../../components/panels/ImageTraceDialog", () => ({ ImageTraceDialog: h.Null }));
vi.mock("../../components/panels/DitherPreviewDialog", () => ({ DitherPreviewDialog: h.Null }));
vi.mock("../../components/panels/NestingDialog", () => ({ NestingDialog: h.Null }));
vi.mock("../../components/panels/OnboardingOverlay", () => ({
  OnboardingOverlay: h.Null,
  shouldShowOnboarding: () => false,
}));

import { createElement } from "react";
import { render, act } from "@testing-library/react";
import App from "../../app/App";
import { useStore } from "../../app/store";
import { STOP_LAYER_Z } from "../machine/stopFailsafe";

const SRC = path.resolve(__dirname, "../..");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === "__tests__" ? [] : walk(p);
    return /\.(ts|tsx|css)$/.test(d.name) ? [p] : [];
  });
}

const SOURCES = [...walk(SRC), path.resolve(SRC, "../index.html")].map((file) => ({
  file: path.relative(SRC, file).split(path.sep).join("/"),
  text: fs.readFileSync(file, "utf8"),
}));

/** Where a stacking order is written; the captured text is the whole value expression. */
const Z_SITES = [
  /\b[A-Za-z]*[zZ]Index\s*:\s*([^,;\n}]+)/g, // style objects
  /\b[A-Za-z]*[zZ]Index\s*=\s*\{?\s*([^\n;}>]+)/g, // props, defaults, element.style
  /\bz-index\s*:\s*([^;\n"'}]+)/g, // CSS and style strings
  /\bz-\[(\d[\d_]*)\]/g, // an arbitrary utility class
  /setProperty\(\s*["']z-?[iI]ndex["']\s*,\s*([^,)\n]+)/g,
];

/** The value expression at every place a stacking order is written. */
function zExpressions(text: string): string[] {
  return Z_SITES.flatMap((site) => Array.from(text.matchAll(site), (m) => m[1].trim()));
}

/** A number, "auto", a type annotation, or STOP's own constant. */
const WRITTEN_OUT = /^(-?\d[\d_]*|auto|number|(\$\{)?STOP_LAYER_Z\}?)$/;

/** Stacking values held somewhere else, where the scan cannot read them. */
function held(text: string): string[] {
  return zExpressions(text).filter((expression) => {
    // In a conditional only the two branches are values; `??` is not a conditional.
    const ternary = /^[^?]*\?(?!\?)([^?:]*):([^?:]*)$/.exec(expression);
    const values = ternary ? [ternary[1], ternary[2]] : [expression];
    return values.some(
      (value) =>
        !WRITTEN_OUT.test(
          value
            .replace(/!important/, "")
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
        )
    );
  });
}

/** Every number in every stacking value, so a conditional cannot hide one. */
function zValues(text: string): number[] {
  return zExpressions(text).flatMap((expression) =>
    (expression.match(/(?<![A-Za-z_$])\d[\d_]*(?:\.\d+)?(?:e\d+)?/g) ?? []).map((n) =>
      Number(n.replace(/_/g, ""))
    )
  );
}

/** Ways into the browser's top layer, or over the whole window. */
const TOP_LAYER = [
  /\bshowModal\(/,
  /\bshowPopover\(/,
  /\bpopover=/,
  /\.popover\s*=(?!=)/,
  /\brequestFullscreen\(/,
];

describe("the source scan", () => {
  it("can see each way a stacking order is written", () => {
    const fixture = [
      "style={{ zIndex: 2000001 }}",
      "backdropZIndex={2_000_002}",
      "const panelZIndex = 2000003;",
      "z-index: 2000004;",
      "zIndex: open ? 2000005 : 1,",
      'className="z-[2000006]"',
      'el.style.zIndex = "2000007";',
    ].join("\n");
    expect(zValues(fixture).filter((n) => n > STOP_LAYER_Z)).toEqual(
      expect.arrayContaining([2000001, 2000002, 2000003, 2000004, 2000005, 2000006, 2000007])
    );
    for (const line of [
      "d.showModal()",
      "d.showPopover()",
      '<div popover="auto">',
      'd.popover = "auto"',
      "el.requestFullscreen()",
    ]) {
      expect(
        TOP_LAYER.some((p) => p.test(line)),
        line
      ).toBe(true);
    }
  });

  it("finds no stacking order as high as STOP", () => {
    const found = SOURCES.flatMap(({ file, text }) =>
      zValues(text).map((value) => ({ file, value }))
    );
    // Not vacuous: 46 values when this was written, these two among them.
    expect(found.length).toBeGreaterThanOrEqual(40);
    expect(found).toContainEqual({ file: "app/App.tsx", value: 99999 });
    expect(found).toContainEqual({ file: "components/panels/MaterialTestDialog.tsx", value: 2000 });
    expect(found.filter(({ value }) => value >= STOP_LAYER_Z)).toEqual([]);
  });

  it("can see a stacking order held in a name", () => {
    for (const line of [
      "const LAYER = 5;\nstyle={{ zIndex: LAYER }}",
      "zIndex={layer}",
      "zIndex: theme.layers.top,",
      "zIndex: open ? LAYER : 1,",
      "zIndex: layer ?? 10,",
      "z-index: var(--top);",
      'el.style.setProperty("z-index", top)',
    ]) {
      expect(held(line).length, line).toBeGreaterThan(0);
    }
    for (const line of [
      "zIndex: 10,",
      "zIndex: STOP_LAYER_Z,",
      "zIndex: previewOpen ? 100 : 99,",
      'zIndex: "auto",',
      "z-index: ${STOP_LAYER_Z}",
      "z-index: 9 !important;",
      "backdropZIndex={9999}",
    ]) {
      expect(held(line), line).toEqual([]);
    }
  });

  it("finds no stacking order held in a name", () => {
    expect(
      SOURCES.flatMap(({ file, text }) => held(text).map((value) => `${file}: ${value}`))
    ).toEqual([]);
  });

  it("finds STOP's layer used by STOP and the failsafe banner only", () => {
    expect(
      SOURCES.filter(({ text }) => text.includes("STOP_LAYER_Z"))
        .map(({ file }) => file)
        .sort()
    ).toEqual([
      "components/panels/JobActionBar.tsx",
      "components/panels/jobBarPresentation.ts",
      "lib/machine/stopFailsafe.ts",
    ]);
  });

  it("finds nothing that uses the browser's top layer", () => {
    const hits = SOURCES.filter(({ text }) => TOP_LAYER.some((p) => p.test(text)));
    expect(hits.map(({ file }) => file)).toEqual([]);
  });
});

/** Inline styles that start a stacking context, or trap a fixed or raised child. */
function stackingTriggers(read: (name: string) => string): string[] {
  const set = (name: string, ...harmless: string[]) => {
    const value = read(name);
    return value !== "" && !harmless.includes(value);
  };
  const found: string[] = [];
  if (set("zIndex", "auto")) found.push("zIndex");
  if (["fixed", "sticky"].includes(read("position"))) found.push("position");
  for (const name of [
    "transform",
    "WebkitTransform",
    "translate",
    "rotate",
    "scale",
    "perspective",
    "filter",
    "WebkitFilter",
    "backdropFilter",
    "WebkitBackdropFilter",
    "clipPath",
    "WebkitClipPath",
    "mask",
    "maskImage",
    "WebkitMaskImage",
    "maskBorder",
  ]) {
    if (set(name, "none")) found.push(name);
  }
  if (set("mixBlendMode", "normal")) found.push("mixBlendMode");
  if (read("isolation") === "isolate") found.push("isolation");
  if (
    /transform|translate|rotate|scale|perspective|filter|blend|clip|mask|isolation|opacity|z-index|position|contain/.test(
      read("willChange")
    )
  ) {
    found.push("willChange");
  }
  if (/layout|paint|strict|content/.test(read("contain"))) found.push("contain");
  if (set("containerType", "normal")) found.push("containerType");
  if (read("opacity") !== "" && Number(read("opacity")) < 1) found.push("opacity");
  return found;
}

const inline = (el: HTMLElement) => (name: string) =>
  (el.style as unknown as Record<string, string | undefined>)[name] ?? "";

/** What leaves an element, or all under it, drawn or not but dead to the pointer. */
function deadens(el: HTMLElement): string[] {
  const found: string[] = [];
  if (el.hasAttribute("inert")) found.push("inert");
  if (el.style.pointerEvents === "none") found.push("pointerEvents");
  if (el.style.visibility === "hidden") found.push("visibility");
  if (el.style.display === "none") found.push("display");
  return found;
}

describe("STOP's ancestors", () => {
  it("the walk reports every trigger", () => {
    const triggers: [string, string][] = [
      ["zIndex", "0"],
      ["position", "fixed"],
      ["position", "sticky"],
      ["transform", "scale(1)"],
      ["translate", "1px"],
      ["rotate", "1deg"],
      ["scale", "2"],
      ["perspective", "1px"],
      ["filter", "blur(1px)"],
      ["backdropFilter", "blur(1px)"],
      ["mixBlendMode", "multiply"],
      ["clipPath", "inset(0)"],
      ["mask", "url(a.png)"],
      ["maskImage", "url(a.png)"],
      ["maskBorder", "url(a.png) 30"],
      ["isolation", "isolate"],
      ["willChange", "opacity"],
      ["contain", "paint"],
      ["containerType", "size"],
      ["opacity", "0.9"],
    ];
    for (const [name, value] of triggers) {
      const styles: Record<string, string> = { [name]: value };
      expect(
        stackingTriggers((n) => styles[n] ?? ""),
        `${name}: ${value}`
      ).toEqual([name]);
    }
    const harmless: Record<string, string> = {
      zIndex: "auto",
      position: "relative",
      transform: "none",
      opacity: "1",
      containerType: "normal",
    };
    expect(stackingTriggers((n) => harmless[n] ?? "")).toEqual([]);
  });

  it("jsdom keeps the inline styles the walk reads", () => {
    const el = document.createElement("div");
    el.style.zIndex = "0";
    el.style.position = "sticky";
    el.style.backdropFilter = "blur(1px)";
    el.style.opacity = "0.5";
    expect(stackingTriggers(inline(el))).toEqual([
      "zIndex",
      "position",
      "backdropFilter",
      "opacity",
    ]);
  });

  it("the walk reports whatever would leave STOP dead", () => {
    for (const [name, deaden] of [
      ["inert", (el: HTMLElement) => el.setAttribute("inert", "")],
      ["pointerEvents", (el: HTMLElement) => (el.style.pointerEvents = "none")],
      ["visibility", (el: HTMLElement) => (el.style.visibility = "hidden")],
      ["display", (el: HTMLElement) => (el.style.display = "none")],
    ] as const) {
      const el = document.createElement("div");
      expect(deadens(el)).toEqual([]);
      deaden(el);
      expect(deadens(el)).toEqual([name]);
    }
  });

  it("none caps or deadens STOP, in the App as rendered", async () => {
    useStore.setState({
      machineConnected: true,
      machineState: "run",
      jobRunning: false,
      openDialogs: new Set(),
      stopOutcome: {
        episode: 1,
        connId: 1,
        phase: "pending",
        overdue: false,
        fault: false,
        underDialog: false,
      },
    });
    const root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);
    render(createElement(App), { container: root });
    await act(async () => {});

    const raised = [
      document.querySelector<HTMLElement>("[data-stop-variant]")!,
      document.querySelector<HTMLElement>('[data-testid="stop-outcome"]')!,
    ];
    for (const start of raised) {
      const walked: HTMLElement[] = [];
      for (let el = start.parentElement; el; el = el.parentElement) walked.push(el);
      // Not vacuous: the job bar, the sidebar, the main row, the App root, then #root.
      expect(walked.length).toBeGreaterThanOrEqual(4);
      expect(walked).toContain(root);
      expect(
        walked.flatMap((el) =>
          stackingTriggers(inline(el)).map(
            (trigger) => `${trigger} on ${el.outerHTML.slice(0, 120)}`
          )
        )
      ).toEqual([]);
    }
    // STOP itself and everything above it. The outcome line's empty slot takes no
    // click by design, so it is not held to this.
    const dead: string[] = [];
    for (let el: HTMLElement | null = raised[0]; el; el = el.parentElement) {
      dead.push(...deadens(el).map((why) => `${why} on ${el!.outerHTML.slice(0, 120)}`));
    }
    expect(dead).toEqual([]);
  });
});
