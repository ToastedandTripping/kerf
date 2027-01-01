import { useStore } from "../app/store";
import { KERF_FORMAT_VERSION, type KerfProject } from "../app/types";
import { getRecentFiles } from "./recentFiles";

/**
 * What somebody chose not to save, kept for a week in the app's own folder.
 *
 * Every copy is listed in localStorage before its file exists. Only a listed file is ever
 * deleted, and only while it is still as Kerf wrote it. The launch prompt never looks here:
 * it reads recovery.kerf alone, so a crash is offered and a refusal is not.
 */

const LIST_KEY = "kerf-unsaved-copies";
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** A plain file name of the kind written here. A damaged list must not reach other folders. */
const COPY_NAME = /^unsaved-[\w-]+\.kerf$/;

interface UnsavedCopy {
  name: string;
  /** When it was refused, in ms. */
  at: number;
  /** True once the whole file is written, if it can be read as a project. Only then is it opened. */
  whole: boolean;
  /** The file's own time of writing. Another time on disk means somebody has saved into it. */
  written?: number | null;
}

let appFolder: string | null = null;

/** The full path of a file in the app's folder. Throws outside the desktop app. */
export async function appFolderPath(name: string): Promise<string> {
  const pathMod = await import("@tauri-apps/api/path");
  if (!appFolder) appFolder = await pathMod.appDataDir();
  // path.join, so nothing relies on a trailing separator from appDataDir
  return pathMod.join(appFolder, name);
}

/** The folder may not exist before the first write, and a write into nothing fails. */
export async function makeAppFolder(): Promise<void> {
  if (!appFolder) return;
  const fs = await import("@tauri-apps/plugin-fs");
  try {
    await fs.mkdir(appFolder, { recursive: true });
  } catch {
    // "already exists" throws on some platforms. A real fault shows in the write that follows.
  }
}

function readList(): UnsavedCopy[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(LIST_KEY) ?? "[]");
    if (!Array.isArray(list)) return [];
    return (list as (UnsavedCopy | null)[]).filter(
      (c): c is UnsavedCopy =>
        typeof c?.name === "string" && COPY_NAME.test(c.name) && Number.isFinite(c.at)
    );
  } catch {
    return [];
  }
}

function writeList(list: UnsavedCopy[]): void {
  localStorage.setItem(LIST_KEY, JSON.stringify(list));
}

/** The bare file name, in one case, since a disk may not tell capitals apart. */
const fileName = (path: string) => path.split(/[\\/]/).pop()!.toLowerCase();

/**
 * The person is saving into this file, so it is theirs and no longer a copy to clean up.
 * Goes by the name alone: the same folder can be spelt in more than one way.
 */
export function unlistCopy(path: string): void {
  try {
    const list = readList();
    const rest = list.filter((c) => fileName(c.name) !== fileName(path));
    if (rest.length < list.length) writeList(rest);
  } catch (e) {
    // Still listed, but its time of writing no longer matches, so the clean-up keeps it.
    console.error("[Kerf] The list of unsaved copies could not be written:", e);
  }
}

/** When the file was last written, or null when that cannot be told. */
async function writtenAt(path: string): Promise<number | null> {
  try {
    const fs = await import("@tauri-apps/plugin-fs");
    const { mtime } = await fs.stat(path);
    return mtime ? new Date(mtime).getTime() : null;
  } catch {
    return null;
  }
}

/** Delete one listed copy, then unlist it. A file that will not go stays listed. */
async function removeCopy(name: string): Promise<void> {
  try {
    const fs = await import("@tauri-apps/plugin-fs");
    const path = await appFolderPath(name);
    try {
      await fs.remove(path);
    } catch {
      if (await fs.exists(path)) return;
    }
    unlistCopy(name);
  } catch (e) {
    console.error("[Kerf] An unsaved copy could not be removed:", e);
  }
}

/** Whether Open Unsaved Copy would take this text: the same tests a file has to pass there. */
function isProject(json: string): boolean {
  try {
    const project = JSON.parse(json) as Partial<KerfProject> | null;
    return (
      Array.isArray(project?.objects) &&
      Array.isArray(project?.layers) &&
      !((project?.formatVersion ?? 0) > KERF_FORMAT_VERSION)
    );
  } catch {
    return false;
  }
}

/**
 * Write one project to a new file of its own. Returns only when all of it is on disk and
 * listed, with its path. `readable` false keeps it out of Open Unsaved Copy.
 */
async function writeCopy(json: string, readable = true): Promise<string> {
  const fs = await import("@tauri-apps/plugin-fs");
  const at = Date.now();
  const stamp = new Date(at).toISOString().replace(/[:.]/g, "-");
  let name = `unsaved-${stamp}.kerf`;
  let path = await appFolderPath(name);
  // Never write over a file that is already there, listed or not.
  for (let n = 2; await fs.exists(path); n++) {
    name = `unsaved-${stamp}-${n}.kerf`;
    path = await appFolderPath(name);
  }
  await makeAppFolder();
  writeList([...readList(), { name, at, whole: false, written: null }]);
  try {
    await fs.writeTextFile(path, json);
    const written = await writtenAt(path);
    writeList(readList().map((c) => (c.name === name ? { ...c, whole: readable, written } : c)));
    return path;
  } catch (e) {
    // Half a copy on a full disk would take the room the next autosave needs.
    await removeCopy(name);
    throw e;
  }
}

let toldThisRun = false;

/** Keep the open project. The caller may end the offer at the next launch only when this is true. */
export async function keepUnsavedCopy(): Promise<boolean> {
  try {
    await writeCopy(JSON.stringify(useStore.getState().toProject(), null, 2));
  } catch (e) {
    useStore
      .getState()
      .addConsoleLine(`Kerf couldn't keep a copy of what you didn't save: ${e}`, "error");
    return false;
  }
  if (!toldThisRun) {
    toldThisRun = true;
    useStore
      .getState()
      .addConsoleLine(
        "Kerf keeps what you didn't save for a week. File > Open Unsaved Copy opens the most " +
          `recent one. Older ones are the unsaved files in ${appFolder}, and File > Open can open them.`,
        "info"
      );
  }
  return true;
}

/** recovery.kerf holds other work than the open project, and is about to be written over. */
export async function keepOtherWork(recoveryPath: string): Promise<void> {
  try {
    const fs = await import("@tauri-apps/plugin-fs");
    if (!(await fs.exists(recoveryPath))) return;
    const json = await fs.readTextFile(recoveryPath);
    const readable = isProject(json);
    const path = await writeCopy(json, readable);
    const store = useStore.getState();
    if (readable) {
      const kept = "Kerf kept your earlier unsaved work. File > Open Unsaved Copy.";
      // The status line clears itself, so the console keeps the sentence.
      store.addConsoleLine(kept, "info");
      store.setStatusMessage(kept);
    } else {
      store.addConsoleLine(
        `Kerf can't read an earlier recovery file as a project. It is kept for a week as ${path}.`,
        "warning"
      );
    }
  } catch (e) {
    // The open project needs its autosave all the same.
    console.error("[Kerf] Earlier unsaved work could not be kept:", e);
  }
}

/** The name of the newest whole copy, or null when there is none. */
export function newestUnsavedCopy(): string | null {
  let newest: UnsavedCopy | null = null;
  for (const copy of readList()) {
    if (copy.whole && (!newest || copy.at >= newest.at)) newest = copy;
  }
  return newest?.name ?? null;
}

export async function readUnsavedCopy(name: string): Promise<string> {
  const fs = await import("@tauri-apps/plugin-fs");
  return fs.readTextFile(await appFolderPath(name));
}

/** A file the person has open, or has opened or saved lately, is theirs. */
function inUse(name: string): boolean {
  const { projectPath } = useStore.getState();
  return [projectPath ?? "", ...getRecentFiles()].some((path) => fileName(path) === fileName(name));
}

/**
 * At launch: listed copies older than a week go. Only a file still exactly as Kerf wrote it
 * is deleted. With any doubt it is kept, and nothing else in the folder is looked at.
 */
export async function removeOldCopies(): Promise<void> {
  try {
    for (const { name, at, written } of readList()) {
      if (Date.now() - at <= KEEP_MS) continue;
      const path = await appFolderPath(name);
      const fs = await import("@tauri-apps/plugin-fs");
      const now = await writtenAt(path);
      if (typeof written !== "number" || now !== written) {
        // Written to since, or never finished, or gone. An unreadable one is asked again.
        if (now !== null || !(await fs.exists(path))) unlistCopy(name);
        continue;
      }
      // Asked last, so a Save made during the lines above counts.
      if (inUse(name) || !readList().some((c) => c.name === name)) continue;
      await removeCopy(name);
    }
  } catch (e) {
    console.error("[Kerf] Old unsaved copies could not be cleaned up:", e);
  }
}
