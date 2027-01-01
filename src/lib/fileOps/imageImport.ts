import { useStore, generateId } from "../../app/store";
import type { DesignObject } from "../../app/types";
import { MM_PER_INCH } from "../constants";
import { getLastKnownBed } from "../machine/connection";
import {
  centreBed,
  centreOffset,
  pastBed,
  startPlace,
  tenthMm,
  type Place,
  type Size,
} from "./placement";

/** Where a whole page lands by itself, and why, from the beds as they are now. A
 *  picture is its own page. `centre` is the move from the bed's corner to its middle,
 *  and `past` says for each place when the page goes past the bed. */
export function pageLanding(page: Size, what: "page" | "picture" = "page") {
  const { workspaceWidth, workspaceHeight, workspaceVerified, machineConnected } =
    useStore.getState();
  const bed = { width: workspaceWidth, height: workspaceHeight };
  const last = getLastKnownBed();
  const known = last && { width: last.w, height: last.h };
  const frame = { x: 0, y: 0, width: page.width, height: page.height };
  const { place, reason } = startPlace({ page, frame }, bed, known, what);
  const { on, note } = centreBed(bed, known, machineConnected && workspaceVerified);
  const whole = { minX: 0, minY: 0, maxX: page.width, maxY: page.height };
  const centre = centreOffset(frame, whole, on);
  // By the tenths the words show: a picture made to fit is often part of a pixel over.
  const past = (dx: number, dy: number) =>
    pastBed(
      {
        minX: tenthMm(dx),
        minY: tenthMm(dy),
        maxX: tenthMm(page.width + dx),
        maxY: tenthMm(page.height + dy),
      },
      on,
      note !== null,
      what
    );
  return {
    place,
    reason,
    note,
    centre,
    past: { drawn: past(0, 0), centre: past(centre.dx, centre.dy) },
  };
}

/** The move for the place that was pressed, or else the page's own. Null leaves the
 *  page's corner at the bed's. The page alone decides, never what is drawn on it, so
 *  a PDF page as lines and as a picture cover the same place. */
export function pageMove(page: Size, pressed: Place | null = null) {
  const { place, centre } = pageLanding(page);
  return (pressed ?? place) === "centre" ? centre : null;
}

/** The one embedded-DPI detector shared by File > Import Image and drag-drop:
 *  PNG pHYs only (JPEG density is not read on either path). */
export function detectImageDpi(data: Uint8Array, ext: string): number | null {
  return ext === "png" ? parsePngPhysDpi(data) : null;
}

/**
 * Parse PNG pHYs chunk to extract embedded DPI metadata.
 * pHYs chunk: 4 bytes X-ppu, 4 bytes Y-ppu, 1 byte unit (1 = meter).
 * Returns DPI or null if absent / unit is not meter.
 */
export function parsePngPhysDpi(data: Uint8Array): number | null {
  // PNG signature: 8 bytes. Then chunks: 4-byte length, 4-byte type, data, 4-byte CRC.
  if (data.length < 8) return null;
  // Check PNG signature
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let s = 0; s < 8; s++) {
    if (data[s] !== sig[s]) return null;
  }
  let offset = 8;
  while (offset + 12 <= data.length) {
    const chunkLen =
      ((data[offset] << 24) |
        (data[offset + 1] << 16) |
        (data[offset + 2] << 8) |
        data[offset + 3]) >>>
      0;
    // Guard against corrupt chunk lengths that would freeze the parser
    if (chunkLen > data.length - offset - 12) break;
    const type = String.fromCharCode(
      data[offset + 4],
      data[offset + 5],
      data[offset + 6],
      data[offset + 7]
    );
    if (type === "pHYs" && chunkLen === 9 && offset + 12 + 9 <= data.length) {
      const d = offset + 8;
      const xppu = ((data[d] << 24) | (data[d + 1] << 16) | (data[d + 2] << 8) | data[d + 3]) >>> 0;
      const unit = data[d + 8];
      if (unit === 1 && xppu > 0) {
        const dpi = xppu / 39.3701; // pixels per meter → DPI
        return dpi;
      }
      return null;
    }
    if (type === "IDAT" || type === "IEND") break; // pHYs must come before IDAT
    offset += 12 + chunkLen;
  }
  return null;
}

export function importImageData(data: Uint8Array, ext: string) {
  const store = useStore.getState();
  const mimeMap: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    bmp: "image/bmp",
    gif: "image/gif",
    webp: "image/webp",
  };
  const mime = mimeMap[ext] || "image/png";

  // For PNG files, attempt to read embedded DPI from pHYs chunk before decoding.
  const detectedDpi = detectImageDpi(data, ext);

  let binary = "";
  for (let i = 0; i < data.length; i++) {
    binary += String.fromCharCode(data[i]);
  }
  const base64 = `data:${mime};base64,${btoa(binary)}`;

  const img = new Image();
  img.onerror = () => {
    store.setStatusMessage("Image import failed — file may be corrupted");
    store.addConsoleLine(
      `Image import failed: could not decode ${ext.toUpperCase()} data`,
      "error"
    );
  };
  img.onload = () => {
    const dpi = detectedDpi ?? 300;
    const widthMm = (img.width / dpi) * MM_PER_INCH;
    const heightMm = (img.height / dpi) * MM_PER_INCH;
    // No window here, so the place is the one Kerf chooses.
    const { place, note, centre } = pageLanding({ width: widthMm, height: heightMm });
    const { dx, dy } = place === "centre" ? centre : { dx: 0, dy: 0 };

    const obj: DesignObject = {
      id: generateId(),
      type: "image",
      name: `Image ${store.objects.length + 1}`,
      transform: {
        x: dx,
        y: dy,
        width: widthMm,
        height: heightMm,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
      },
      layerIndex: store.activeLayerIndex,
      visible: true,
      locked: false,
      fill: null,
      stroke: "#999999",
      strokeWidth: 0,
      opacity: 1,
      imageData: base64,
    };

    store.withUndo("image-import", () => {
      store.addObject(obj);
      store.setSelectedIds([obj.id]);
    });
    const dpiNote = detectedDpi ? ` at ${detectedDpi.toFixed(0)} DPI` : " (300 DPI assumed)";
    const landed =
      place === "centre" ? (note ?? "Centred on the bed.") : "Placed at the corner of the bed.";
    store.addConsoleLine(
      `Image imported: ${img.width}x${img.height}px → ${widthMm.toFixed(0)}x${heightMm.toFixed(0)}mm${dpiNote}. ${landed}`,
      "info"
    );
  };
  img.src = base64;
}
