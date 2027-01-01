/**
 * Ruling D4 (2026-10-02): while the machine is busy the whole status bar takes
 * the state's colour. `shownState` is what displayMachineState returned, so a
 * stale, awaited or idle reading is never tinted. "job", "frame", "materialTest"
 * and "homingFirst" are what Kerf itself has under way and take the run colour.
 */
const TONES: Record<string, string> = {
  job: "var(--statusbar-tint-run)",
  frame: "var(--statusbar-tint-run)",
  materialTest: "var(--statusbar-tint-run)",
  homingFirst: "var(--statusbar-tint-run)",
  run: "var(--statusbar-tint-run)",
  hold: "var(--statusbar-tint-warning)",
  door: "var(--statusbar-tint-warning)",
  alarm: "var(--statusbar-tint-danger)",
};

/** The bar's tint token, or null to leave the bar its usual panel colour. */
export function statusBarTone(shownState: string, machineConnected: boolean): string | null {
  return machineConnected ? (TONES[shownState] ?? null) : null;
}
