/** Canonical display map for GRBL machine states — superset used by StatusBar and MachinePanel. */
export const MACHINE_STATE_COLORS: Record<string, string> = {
  idle: "var(--success)",
  run: "var(--accent)",
  hold: "var(--warning)",
  alarm: "var(--danger-text)",
  check: "var(--accent)",
  door: "var(--warning)",
  home: "var(--accent)",
  sleep: "var(--text-muted)",
  disconnected: "var(--text-muted)",
  stale: "var(--text-secondary)",
  // Not controller states: what Kerf itself is doing (KERF_STATES).
  job: "var(--accent-text)",
  frame: "var(--accent-text)",
  materialTest: "var(--accent-text)",
  homingFirst: "var(--accent-text)",
  awaited: "var(--text-secondary)",
};

export const MACHINE_STATE_LABELS: Record<string, string> = {
  idle: "Ready",
  run: "Running",
  hold: "Paused",
  alarm: "Alarm",
  check: "Check Mode",
  door: "Door Open",
  home: "Homing",
  sleep: "Sleep",
  disconnected: "Disconnected",
  stale: "Stale",
  job: "Job running",
  frame: "Framing",
  materialTest: "Material test running",
  homingFirst: "Homing first",
  awaited: "Checking status",
};

/** The display words that are Kerf's own and not a controller state. */
export const KERF_STATES: ReadonlySet<string> = new Set([
  "job",
  "frame",
  "materialTest",
  "homingFirst",
  "awaited",
]);

/** Job session label to display word; any other label reads "job". */
const SESSION_STATES: Record<string, string> = {
  Frame: "frame",
  "Material test": "materialTest",
};

/** What the status bar and the Machine header show. First match wins:
 *
 *  1. Not connected: "disconnected", whatever is stored.
 *  2. A stale status: "stale" (S3, design C3), never the last state.
 *  3. A stored alarm, door or hold, or any word other than idle and run: itself.
 *  4. A job has ended and no report has been accepted since, so the stored idle
 *     or run is from before it: "awaited". If the job flag is still up (an
 *     unknown ending) nothing is polling, so "stale".
 *  5. A job under way: "homingFirst" while it homes the machine (`jobHoming`, from the
 *     homing notice), else "frame", "materialTest" or "job", by the session's label.
 *  6. Otherwise the stored idle or run.
 *
 *  Rule 3 covers only what is stored. Status polling is off during a job, so a
 *  door or alarm the controller raises mid-job is not stored and the display
 *  keeps saying "Job running" (s07-1 part b).
 *
 *  Rule 5 says only what Kerf has under way. It is not a controller report and
 *  says nothing about the beam. */
export function displayMachineState(
  machineState: string,
  machineConnected: boolean,
  statusStale: boolean,
  jobRunning: boolean,
  statusAwaited: boolean,
  jobLabel?: string,
  jobHoming = false
): string {
  if (!machineConnected) return "disconnected";
  if (statusStale) return "stale";
  if (machineState !== "idle" && machineState !== "run") return machineState;
  if (statusAwaited) return jobRunning ? "stale" : "awaited";
  if (!jobRunning) return machineState;
  if (jobHoming) return "homingFirst";
  return SESSION_STATES[jobLabel ?? ""] ?? "job";
}
