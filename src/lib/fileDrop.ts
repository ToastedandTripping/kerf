import { useEffect, useState } from "react";
import { useStore } from "../app/store";
import { detectImageDpi } from "./fileOps/imageImport";
import { isBusy, queueImports, warn } from "./importQueue";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "bmp", "gif", "webp"]);
const OTHER_EXTENSIONS = new Set(["svg", "dxf", "pdf"]);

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

// The window is handed only a drawing's text, so the drop keeps its name.
let lastDrawing: { text: string; name: string } | null = null;

export const droppedName = (text: string | null): string | null =>
  lastDrawing && lastDrawing.text === text ? lastDrawing.name : null;

/** Called as the window closes, so the same drawing opened later by another
 *  road shows no name from an old drop. */
export function forgetDropped(text: string | null): void {
  if (lastDrawing && lastDrawing.text === text) lastDrawing = null;
}

export function handleFileDrop(files: FileList) {
  if (files.length === 0) return;
  const dropped = Array.from(files);
  const readable = dropped.filter(canImport);
  const unknown = dropped.filter((f) => !canImport(f)).map((f) => f.name);
  if (readable.length === 0) {
    warn(
      dropped.length === 1
        ? `Unsupported file type: .${extensionOf(dropped[0])}`
        : `Nothing was imported. Kerf can't read ${unknown.join(", ")}.`
    );
    return;
  }
  if (unknown.length > 0) {
    warn(`Left out: ${unknown.join(", ")}. Kerf can't read that kind of file.`);
  }
  queueImports(readable, openDropped);
}

/** Opens the window for one file, or says that the file could not be read. */
async function openDropped(file: File): Promise<boolean> {
  const ext = extensionOf(file);
  const isImage = IMAGE_EXTENSIONS.has(ext);
  try {
    if (isImage) await importDroppedImage(file, ext);
    else if (ext === "pdf") await importDroppedPdf(file);
    else await importDroppedDrawing(file);
    return true;
  } catch (error) {
    console.error(error);
    warn(`Couldn't read ${file.name}. The ${isImage ? "image" : "file"} may be damaged.`);
    return false;
  }
}

function readFile<T>(start: (reader: FileReader) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as T);
    reader.onerror = () => reject(reader.error ?? new Error("the file could not be read"));
    start(reader);
  });
}

function decodeImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("the image could not be decoded"));
    img.src = src;
  });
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
  const base64 = await readFile<string>((reader) => reader.readAsDataURL(file));
  const img = await decodeImage(base64);
  const { openImageImport } = await import("../app/App");
  openImageImport(base64, file.name, img.width, img.height, undefined, undefined, dpi);
}

/** SVG and DXF share one window, which tells them apart from the text. */
async function importDroppedDrawing(file: File) {
  const svgContent = await readFile<string>((reader) => reader.readAsText(file));
  lastDrawing = { text: svgContent, name: file.name };
  const { openSvgImport } = await import("../app/App");
  openSvgImport(svgContent);
}

async function importDroppedPdf(file: File) {
  const data = await readFile<ArrayBuffer>((reader) => reader.readAsArrayBuffer(file));
  const { openPdfImport } = await import("../app/App");
  openPdfImport(data, file.name);
}
