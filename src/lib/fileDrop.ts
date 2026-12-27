import { useEffect, useState } from "react";
import { useStore } from "../app/store";
import { detectImageDpi } from "./fileOps/imageImport";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "bmp", "gif", "webp"]);
const OTHER_EXTENSIONS = new Set(["svg", "dxf", "pdf"]);

/** True while the machine may be moving, so nothing may come between the
 *  operator and STOP. */
const isBusy = (s: ReturnType<typeof useStore.getState>): boolean =>
  s.jobRunning ||
  s.motionPending ||
  s.machineState === "run" ||
  s.machineState === "hold" ||
  s.machineState === "door";

const machineBusy = (): boolean => isBusy(useStore.getState());

/** The status line clears itself, so the console keeps the sentence. */
function warn(message: string): void {
  const store = useStore.getState();
  store.addConsoleLine(message, "warning");
  store.setStatusMessage(message);
}

function refuseImport(name: string): void {
  warn(`Kerf can't import while the machine is running. Drop ${name} again when it stops.`);
}

/**
 * For an import window: true while it may be on screen. It is false while the
 * machine is busy, whether the window is only opening or already open, so it
 * never sits over STOP. A window refused or closed this way also closes itself
 * in the store, so it cannot turn up later.
 */
export function useImportGate(open: boolean, name: string, onClose: () => void): boolean {
  const busy = useStore(isBusy);
  // Whether this opening has been on screen, which decides the words used.
  const [wasShown, setWasShown] = useState(false);
  if (open && !busy && !wasShown) setWasShown(true);
  if (!open && wasShown) setWasShown(false);

  useEffect(() => {
    if (!open || !busy) return;
    const file = name || "the file";
    if (wasShown) {
      warn(
        `Kerf closed the import window because the machine is running. Drop ${file} again when it stops.`
      );
    } else refuseImport(file);
    onClose();
  }, [open, busy, wasShown, name, onClose]);

  return open && !busy;
}

const extensionOf = (file: File): string => file.name.split(".").pop()?.toLowerCase() || "";

const canImport = (file: File): boolean =>
  IMAGE_EXTENSIONS.has(extensionOf(file)) || OTHER_EXTENSIONS.has(extensionOf(file));

// The window is handed only a drawing's text, so the drop keeps its name, and
// the names of the files dropped with it.
let lastDrawing: { text: string; name: string; others: readonly string[] } | null = null;

const NO_FILES: readonly string[] = [];

export const droppedName = (text: string | null): string | null =>
  lastDrawing && lastDrawing.text === text ? lastDrawing.name : null;

/** Called as the window closes, so the same drawing opened later by another
 *  road shows no name and no left-out files from an old drop. */
export function forgetDropped(text: string | null): void {
  if (lastDrawing && lastDrawing.text === text) lastDrawing = null;
}

/** The files left out of the drop that brought this drawing. */
export const droppedOthers = (text: string | null): readonly string[] =>
  lastDrawing && lastDrawing.text === text ? lastDrawing.others : NO_FILES;

export function handleFileDrop(files: FileList) {
  if (files.length === 0) return;
  const dropped = Array.from(files);
  if (machineBusy()) {
    for (const file of dropped) refuseImport(file.name);
    return;
  }

  // Each import window holds one file, so a second would replace the first.
  const file = dropped.find(canImport);
  if (!file) {
    warn(
      dropped.length === 1
        ? `Unsupported file type: .${extensionOf(dropped[0])}`
        : `Nothing was imported. Kerf can't read ${dropped.map((f) => f.name).join(", ")}.`
    );
    return;
  }
  const others = dropped.filter((f) => f !== file).map((f) => f.name);
  const ext = extensionOf(file);
  if (IMAGE_EXTENSIONS.has(ext)) {
    void importDroppedImage(file, ext);
  } else if (ext === "pdf") {
    importDroppedPdf(file);
  } else {
    importDroppedDrawing(file, others);
  }

  if (others.length > 0) {
    const left = `${others.length} ${others.length === 1 ? "file was" : "files were"} left out`;
    warn(
      `${left} (${others.join(", ")}): Kerf imports one at a time. Only ${file.name} was taken.`
    );
  }
}

async function importDroppedImage(file: File, ext: string) {
  // F3: read embedded DPI like File > Import Image. Detection can never cancel
  // the import — only this metadata read is guarded.
  let dpi: number | undefined;
  try {
    dpi = detectImageDpi(new Uint8Array(await file.arrayBuffer()), ext) ?? undefined;
  } catch {
    dpi = undefined; // metadata is best-effort; the dialog falls back to "300 (assumed)"
  }
  const reader = new FileReader();
  reader.onload = () => {
    const base64 = reader.result as string;
    const img = new Image();
    img.onload = () => {
      import("../app/App")
        .then(({ openImageImport }) => {
          openImageImport(base64, file.name, img.width, img.height, undefined, undefined, dpi);
        })
        .catch(console.error);
    };
    img.src = base64;
  };
  reader.readAsDataURL(file);
}

/** SVG and DXF share one window, which tells them apart from the text. */
function importDroppedDrawing(file: File, others: readonly string[]) {
  const reader = new FileReader();
  reader.onload = () => {
    const svgContent = reader.result as string;
    lastDrawing = { text: svgContent, name: file.name, others };
    import("../app/App")
      .then(({ openSvgImport }) => {
        openSvgImport(svgContent);
      })
      .catch(console.error);
  };
  reader.readAsText(file);
}

function importDroppedPdf(file: File) {
  const reader = new FileReader();
  reader.onload = () => {
    const arrayBuffer = reader.result as ArrayBuffer;
    import("../app/App")
      .then(({ openPdfImport }) => {
        openPdfImport(arrayBuffer, file.name);
      })
      .catch(console.error);
  };
  reader.readAsArrayBuffer(file);
}
