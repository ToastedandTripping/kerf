import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

// The arithmetic is tested in window_fit.rs. This holds the lines that need a real window.
const rust = (file: string) =>
  readFileSync(resolve(process.cwd(), "src-tauri/src", file), "utf8").replace(/\/\/.*$/gm, "");
const lib = rust("lib.rs");

it("fits the window to the screen at launch", () => {
  expect(lib.match(/\bwindow_fit::fit_window\(app\)/g) ?? []).toHaveLength(1);
});

it("has one setup, because Tauri silently drops every one but the last", () => {
  expect(lib.match(/\.setup\(/g) ?? []).toHaveLength(1);
});

it("saves the size GTK would be given back on Linux, so the window does not grow each launch", () => {
  const fit = rust("window_fit.rs");
  const body = (start: string) => {
    const from = fit.indexOf(start);
    expect(from, start).toBeGreaterThan(-1);
    return fit.slice(from, fit.indexOf("\n}\n", from));
  };
  const saved = body("fn current_place(");
  expect(saved).toContain("settable_size(window)");
  expect(saved).not.toContain("inner_size");

  const linux = body('#[cfg(target_os = "linux")]\nfn settable_size(');
  expect(linux).toMatch(/\.gtk_window\(\)\.map\(\|(\w+)\| \1\.size\(\)\)/);
  expect(linux).not.toContain("inner_size");
});
