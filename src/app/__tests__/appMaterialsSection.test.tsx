/**
 * App's own Materials section keeps its library once opened, so closing it does
 * not throw away an import question that is waiting for an answer. The section
 * and the library are real; the other panels are not needed.
 */
import { describe, it, expect, afterEach, vi } from "vitest";

const h = vi.hoisted(() => ({ read: vi.fn(), Null: () => null }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("Rust backend not available")),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => "/tmp/presets.json"),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readTextFile: vi.fn(async () => {
    h.read();
    // Slow enough to be a file in mm/s, so the library asks before it adds.
    return JSON.stringify([
      {
        id: "custom_1",
        name: "My birch",
        material: "Birch",
        thickness: "3mm",
        mode: "line",
        power: 90,
        powerMin: 0,
        speed: 10,
        passes: 1,
        airAssist: true,
        interval: 0.1,
      },
    ]);
  }),
}));
vi.mock("../../lib/autoSave", () => ({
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
vi.mock("../../components/panels/PropertiesPanel", () => ({ PropertiesPanel: h.Null }));
vi.mock("../../components/panels/MachinePanel", () => ({ MachinePanel: h.Null }));
vi.mock("../../components/panels/JobActionBar", () => ({ JobActionBar: h.Null }));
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

import { render, cleanup, act, fireEvent, screen } from "@testing-library/react";
import App from "../App";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const header = () => screen.getByRole("button", { name: "Materials" });
const answer = () => screen.queryByRole("button", { name: "Cancel import" });

describe("App's Materials section", () => {
  it("keeps a waiting import question while it is closed", async () => {
    render(<App />);
    fireEvent.click(header());
    await act(async () => {
      fireEvent.click(screen.getByTitle("Import materials from JSON"));
      await vi.waitFor(() => expect(h.read).toHaveBeenCalled());
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(answer()).not.toBeNull();
    const notice = answer()!.parentElement!.parentElement;

    fireEvent.click(header());
    expect(answer()).toBeNull();

    // jsdom has no layout: a column 273px tall, and a question that starts near its foot.
    const column = header().closest<HTMLElement>('[style*="overflow"][style*="min-height"]')!;
    // It also reads `overflow: auto; overflow-x: hidden` as not scrolling down, which browsers do.
    column.style.overflowY = "auto";
    Object.defineProperties(column, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 273 },
      scrollTop: { value: 0, writable: true },
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element
    ) {
      const edges = this === notice ? { top: 340, bottom: 674 } : { top: 100, bottom: 373 };
      return edges as DOMRect;
    });
    fireEvent.click(header());
    expect(answer()).not.toBeNull();
    // Opened again, the question is brought into view: its title, not only its answers.
    expect(column.scrollTop).toBe(232);
  });
});
