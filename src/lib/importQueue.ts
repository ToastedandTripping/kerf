import { create } from "zustand";
import { useStore } from "../app/store";
import type { DesignObject } from "../app/types";
import { computeAABB } from "./geometry";
import { isModalOpen } from "./openModal";

/** How long no window may have been open before the next file opens one. A
 *  picture opens Trace 100 ms after its own window closes. */
const GAP_MS = 250;
const CHECK_MS = 50;

/** True while the machine may be moving, so nothing may come between the
 *  operator and STOP. */
export const isBusy = (s: ReturnType<typeof useStore.getState>): boolean =>
  s.jobRunning ||
  s.motionPending ||
  s.machineState === "run" ||
  s.machineState === "hold" ||
  s.machineState === "door";

const machineBusy = (): boolean => isBusy(useStore.getState());
const windowOpen = (): boolean => useStore.getState().openDialogs.size > 0 || isModalOpen();

/** The status line clears itself, so the console keeps the sentence. */
export function warn(message: string): void {
  const store = useStore.getState();
  store.addConsoleLine(message, "warning");
  store.setStatusMessage(message);
}

/** Opens the file's window. False when the file could not be read, which the
 *  opener has already said. */
type Opener = (file: File) => Promise<boolean>;

/** What the import windows show of the queue. */
interface ImportQueueState {
  /** "file 2 of 3: middle.svg", or empty when the file came alone or from the menu. */
  label: string;
  /** Files still to come after the one on screen. */
  waiting: number;
}

export const useImportQueue = create<ImportQueueState>(() => ({ label: "", waiting: 0 }));

let waiting: { file: File; open: Opener }[] = [];
let current: string | null = null;
let turn = 0;
let running = false;
let toldBusy = false;
let done: Promise<void> = Promise.resolve();

function publish(): void {
  const total = turn + waiting.length;
  useImportQueue.setState({
    label: current !== null && total > 1 ? `file ${turn} of ${total}: ${current}` : "",
    waiting: current !== null ? waiting.length : 0,
  });
}

const waitingText = (what: string): string =>
  `${waiting.length} ${waiting.length === 1 ? "file is" : "files are"} waiting for ${what}.`;

/** Gives every file its own window, in order. A second drop joins the end. */
export function queueImports(files: readonly File[], open: Opener): void {
  waiting.push(...files.map((file) => ({ file, open })));
  if (machineBusy()) {
    warn(waitingText("the machine to stop"));
    toldBusy = true;
  } else if (windowOpen()) {
    warn(waitingText("the open window to close"));
  }
  publish();
  if (!running) done = run();
}

/** Drops the files still to come. The window on screen stays. */
export function skipRest(): void {
  waiting = [];
  publish();
}

/** Settles once the queue has nothing left to do. */
export const importsDone = (): Promise<void> => done;

/** Waits until the machine is still and no window has been open for GAP_MS. */
async function untilClear(needed: () => boolean): Promise<void> {
  let quiet = 0;
  while (quiet < GAP_MS && needed()) {
    await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
    const busy = machineBusy();
    // The console only: a window the machine just closed has the status line.
    if (busy && !toldBusy && waiting.length > 0) {
      useStore.getState().addConsoleLine(waitingText("the machine to stop"), "warning");
      toldBusy = true;
    }
    if (!busy) toldBusy = false;
    quiet = busy || windowOpen() ? 0 : quiet + CHECK_MS;
  }
}

async function run(): Promise<void> {
  running = true;
  turn = 0;
  const imported: Set<string>[] = [];
  const unread: string[] = [];
  try {
    if (machineBusy() || windowOpen()) await untilClear(() => waiting.length > 0);
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const before = new Set(useStore.getState().objects.map((o) => o.id));
      turn += 1;
      current = next.file.name;
      publish();
      if (!(await next.open(next.file))) unread.push(next.file.name);
      await untilClear(() => true);
      const added = useStore.getState().objects.filter((o) => !before.has(o.id));
      imported.push(new Set(added.map((o) => o.id)));
      current = null;
      publish();
    }
    report(imported, unread);
  } finally {
    running = false;
    current = null;
    publish();
  }
}

/** One sentence for the whole drop, once more than one file has come in. */
function report(imported: readonly Set<string>[], unread: readonly string[]): void {
  const { objects } = useStore.getState();
  const files = imported
    .map((ids) => objects.filter((o) => ids.has(o.id)))
    .filter((file) => file.length > 0);
  if (files.length < 2) return;
  const message = [
    `Imported ${files.length} files.`,
    anyOverlap(files)
      ? "Some of them lie on top of each other, so move them apart before you generate."
      : null,
    unread.length > 0 ? `Couldn't read ${unread.join(", ")}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
  warn(message);
}

/** True when a shape of one file reaches over a shape of another. */
function anyOverlap(files: readonly DesignObject[][]): boolean {
  // A straight line has no height, so it is given a hair of one.
  const boxes = files.map((file) =>
    file.map((obj) => {
      const { x, y, w, h } = computeAABB(obj);
      return { x, y, right: x + Math.max(w, 0.01), bottom: y + Math.max(h, 0.01) };
    })
  );
  return boxes.some((file, i) =>
    boxes
      .slice(i + 1)
      .some((other) =>
        file.some((a) =>
          other.some((b) => a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom)
        )
      )
  );
}
