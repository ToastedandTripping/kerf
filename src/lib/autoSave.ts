import { useStore } from "../app/store";
import { appFolderPath, keepOtherWork, makeAppFolder, removeOldCopies } from "./recoveryCopies";

let autoSaveInterval: ReturnType<typeof setInterval> | null = null;

const RECOVERY_FILENAME = "recovery.kerf";

async function getRecoveryPath(): Promise<string | null> {
  try {
    return await appFolderPath(RECOVERY_FILENAME);
  } catch {
    return null;
  }
}

/**
 * Everything that writes or removes recovery.kerf takes its turn here, so an autosave
 * already under way cannot put back a file that was removed after it began.
 */
let lastTurn: Promise<void> = Promise.resolve();
function inTurn(job: () => Promise<void>): Promise<void> {
  const done = lastTurn.then(job);
  lastTurn = done.catch(() => {});
  return done;
}

/**
 * Which project recovery.kerf holds, by projectEpoch. Null when that is not known: a file
 * from an earlier run that nobody restored. It is not taken to be the open project's then.
 */
let holds: number | null = null;

/** The open project has just been restored from recovery.kerf, so the file is its own. */
export function claimRecoveryFile(): void {
  holds = useStore.getState().projectEpoch;
}

export async function startAutoSave(intervalMs: number = 60000): Promise<void> {
  stopAutoSave();
  void removeOldCopies();
  autoSaveInterval = setInterval(() => void inTurn(writeRecoveryFile), intervalMs);
}

async function writeRecoveryFile(): Promise<void> {
  if (!useStore.getState().isDirty) return;
  try {
    const recoveryPath = await getRecoveryPath();
    if (!recoveryPath) return;
    const fs = await import("@tauri-apps/plugin-fs");
    await makeAppFolder();
    // Asked again: the project may have been saved or replaced since the line above.
    const store = useStore.getState();
    if (!store.isDirty) return;
    const epoch = store.projectEpoch;
    const project = store.toProject();
    const json = JSON.stringify(project, null, 2);
    // Atomic write: write to .tmp then rename, so a crash mid-write
    // does not destroy the existing recovery file.
    const tmpPath = `${recoveryPath}.tmp`;
    await fs.writeTextFile(tmpPath, json);
    if (holds !== epoch) await keepOtherWork(recoveryPath);
    try {
      await fs.rename(tmpPath, recoveryPath);
    } catch {
      // rename may fail in appdata scope — fall back to direct write
      await fs.writeTextFile(recoveryPath, json);
      await fs.remove(tmpPath).catch(() => {});
    }
    holds = epoch;
  } catch (e) {
    // Do not toast every 60s — log once so it's diagnosable without pestering the user
    console.error("[Kerf] Auto-save recovery write failed:", e);
  }
  // The interval must stay alive on error — a transient failure must not
  // disable the recovery safety net for the rest of the session.
}

function stopAutoSave(): void {
  if (autoSaveInterval) {
    clearInterval(autoSaveInterval);
    autoSaveInterval = null;
  }
}

export async function checkRecoveryFile(): Promise<{
  project: ReturnType<typeof useStore.getState>["toProject"] extends () => infer R ? R : never;
  timestamp: number;
} | null> {
  try {
    const recoveryPath = await getRecoveryPath();
    if (!recoveryPath) return null;
    const fs = await import("@tauri-apps/plugin-fs");
    const stat = await fs.stat(recoveryPath);
    if (!stat || !stat.mtime) return null;
    // F26: no 24h expiry — recovery files persist until the user explicitly
    // dismisses them. An overnight crash should still offer recovery the next day.
    const content = await fs.readTextFile(recoveryPath);
    const project = JSON.parse(content);
    return { project, timestamp: new Date(stat.mtime).getTime() };
  } catch {
    return null;
  }
}

/**
 * Remove recovery.kerf. Given a project's epoch, only when the file holds that project;
 * without one, whatever it holds, which is what Discard asks for.
 */
export function clearRecoveryFile(epoch?: number): Promise<void> {
  return inTurn(async () => {
    if (epoch === undefined || holds === epoch) await removeRecoveryFile();
  });
}

async function removeRecoveryFile(): Promise<void> {
  try {
    const recoveryPath = await getRecoveryPath();
    if (!recoveryPath) return;
    const fs = await import("@tauri-apps/plugin-fs");
    await fs.remove(recoveryPath);
    holds = null;
  } catch {
    // Best-effort cleanup — recovery file may already be gone, non-critical, ignore
  }
}
