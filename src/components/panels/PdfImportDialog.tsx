import { useState, useEffect, useRef, type CSSProperties } from "react";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";
import { useImportGate } from "../../lib/fileDrop";
import { useImportQueue } from "../../lib/importQueue";
import pdfjsWorkerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import type { DesignObject } from "../../app/types";
import { useStore } from "../../app/store";
import { describeLayer, isOn, noLineGuessWhy, pickLineLayer } from "../../lib/fileOps/importLayers";
import { pageMove } from "../../lib/fileOps/imageImport";
import { extractVectorPaths } from "../../lib/fileOps/pdfImport";
import type { Place, Size } from "../../lib/fileOps/placement";
import { MM_PER_INCH, PT_PER_INCH } from "../../lib/constants";
import { movePartial } from "../../lib/geometry";
import { PastBed, PlaceChoice, usePageLanding } from "./ImageImportDialog";
import { SkipRest } from "./SvgImportDialog";

interface PdfImportDialogProps {
  open: boolean;
  pdfData: ArrayBuffer | null;
  fileName: string;
  onClose: () => void;
  /** Called with raster imageData and TRUE mm dimensions (not pixel dimensions). */
  onImport: (imageData: string, widthMm: number, heightMm: number) => void;
  onImportVector?: (objects: DesignObject[]) => void;
  generateId?: () => string;
}

interface PageInfo {
  pageNum: number;
  thumbnail: string | null;
  /** Page width in PDF points (1 pt = 1/72 inch), at scale 1.0 */
  widthPt: number;
  /** Page height in PDF points (1 pt = 1/72 inch), at scale 1.0 */
  heightPt: number;
}

type ImportMode = "raster" | "vector";

/** A page's size in mm, from its size in points at scale 1. */
const pageMm = (widthPt: number, heightPt: number): Size => ({
  width: (widthPt * MM_PER_INCH) / PT_PER_INCH,
  height: (heightPt * MM_PER_INCH) / PT_PER_INCH,
});

const DPI_MIN = 72;
const DPI_MAX = 600;

const noteText: CSSProperties = {
  fontSize: "var(--text-xs)",
  lineHeight: "15px",
  color: "var(--text-muted)",
};

export function PdfImportDialog({
  open,
  pdfData,
  fileName,
  onClose,
  onImport,
  onImportVector,
  generateId,
}: PdfImportDialogProps) {
  const layers = useStore((s) => s.layers);
  const queueLabel = useImportQueue((s) => s.label);
  const filesWaiting = useImportQueue((s) => s.waiting);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [selectedPage, setSelectedPage] = useState<number>(1);
  const [dpi, setDpi] = useState(150);
  const [mode, setMode] = useState<ImportMode>("raster");
  // Kept with the file it was made for, so the next file starts on Score again.
  const [layerPick, setLayerPick] = useState<{ data: ArrayBuffer; index: number } | null>(null);
  const picked =
    layerPick?.data === pdfData ? layers.find((l) => l.index === layerPick?.index) : undefined;
  // Where lines go. A PDF names no layer, so the start is a guess, and every
  // guess is Score (2026-10-02). With no usable Score it waits, as SVG rows do.
  const lineLayer = picked ?? pickLineLayer(layers);
  const lineLayerIndex = lineLayer?.index ?? null;
  // Where lines land, kept with its file too. A picture's place is chosen in its own window.
  const [placePick, setPlacePick] = useState<{ data: ArrayBuffer; place: Place } | null>(null);
  const pressedPlace = placePick?.data === pdfData ? (placePick?.place ?? null) : null;
  const [preview, setPreview] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Apart from `loading`, which also covers drawing the thumbnails: pages can
  // be chosen during that, but not while one is on its way in.
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Apart from `error`, which is about the whole file: this one is about the
  // page on screen, and goes when another page is chosen or it is drawn again.
  const [pageError, setPageError] = useState<string | null>(null);
  // What is being typed in the DPI box, null when nobody is typing.
  const [dpiDraft, setDpiDraft] = useState<string | null>(null);
  // Kept with the bytes it was read from, so a new file never shows the last one's pages.
  const [loaded, setLoaded] = useState<{ data: ArrayBuffer; doc: PDFDocumentProxy } | null>(null);
  const doc = loaded && loaded.data === pdfData ? loaded.doc : null;
  // The open document, for an import that is still working when the window closes.
  const liveDocRef = useRef<PDFDocumentProxy | null>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  // False while the machine is busy: the window then never paints over STOP.
  const shown = useImportGate(open, fileName, onClose);
  const selectedPageInfo = pages.find((p) => p.pageNum === selectedPage);
  const landing = usePageLanding(
    shown && selectedPageInfo ? pageMm(selectedPageInfo.widthPt, selectedPageInfo.heightPt) : null,
    "page"
  );

  // Load PDF when data changes
  useEffect(() => {
    if (!shown || !pdfData) return;

    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;

    async function loadPdf() {
      setLoading(true);
      setImporting(false);
      setError(null);
      setPageError(null);
      setPages([]);
      setSelectedPage(1);
      setPreview(null);
      setDpiDraft(null);

      try {
        const pdfjsLib = await import("pdfjs-dist");
        // Closed already: reading would hand the bytes to a worker nobody ends.
        if (cancelled) return;
        // Set worker source - use Vite ?url import for reliable bundling in Tauri production builds
        pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

        loadingTask = pdfjsLib.getDocument({ data: pdfData! });
        const doc = await loadingTask.promise;

        if (cancelled) return;
        liveDocRef.current = doc;
        setLoaded({ data: pdfData!, doc });

        // Generate thumbnails for all pages
        const pageInfos: PageInfo[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          const viewport = page.getViewport({ scale: 1.0 }); // Scale 1.0 = dimensions in PDF points
          pageInfos.push({
            pageNum: i,
            thumbnail: null,
            widthPt: viewport.width,
            heightPt: viewport.height,
          });
        }

        if (cancelled) return;
        setPages(pageInfos);
        setSelectedPage(1);

        // Render thumbnails lazily
        for (let i = 0; i < Math.min(pageInfos.length, 20); i++) {
          if (cancelled) break;
          try {
            const page = await doc.getPage(i + 1);
            const viewport = page.getViewport({ scale: 0.3 });
            const canvas = document.createElement("canvas");
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) continue;
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;
            if (cancelled) break;
            // Outside the updater: a throw in there takes the whole app down.
            const thumbnail = canvas.toDataURL();
            setPages((prev) => prev.map((p) => (p.pageNum === i + 1 ? { ...p, thumbnail } : p)));
          } catch (e) {
            // The page keeps its number and can still be chosen. The large
            // preview says so if the page cannot be drawn at all.
            if (!cancelled) console.warn(`No thumbnail for page ${i + 1}:`, e);
          }
        }

        if (!cancelled) setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setError(`Failed to load PDF: ${e}`);
          setLoading(false);
        }
      }
    }

    loadPdf();
    return () => {
      cancelled = true;
      liveDocRef.current = null;
      setLoaded(null);
      // Ends the worker too. Nobody is left to tell if that fails.
      loadingTask?.destroy().catch(() => {});
    };
  }, [shown, pdfData]);

  // Render preview when the document, selection or DPI changes
  useEffect(() => {
    if (!shown || !doc || !selectedPage) return;

    let cancelled = false;

    async function renderPreview(doc: PDFDocumentProxy) {
      setPageError(null);
      try {
        const page = await doc.getPage(selectedPage);
        const pdfWidth = page.getViewport({ scale: 1 }).width;
        const scale = (dpi / PT_PER_INCH) * (pdfWidth > 0 ? 1 : 1);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport, canvas }).promise;
          if (!cancelled) {
            setPreview(canvas.toDataURL("image/png"));
          }
        }
      } catch (e) {
        if (!cancelled) {
          // What is on screen is the last page's picture, under this page's name.
          setPreview(null);
          setPageError(`Preview render failed: ${e}`);
        }
      }
    }

    renderPreview(doc);
    return () => {
      cancelled = true;
    };
  }, [shown, doc, selectedPage, dpi]);

  async function handleImport() {
    if (!doc || !selectedPage) return;
    if (mode === "vector" && lineLayerIndex === null) return;
    // Once the window closes or takes another file, this import brings in nothing.
    const closed = () => liveDocRef.current !== doc;

    setLoading(true);
    setImporting(true);
    try {
      const page = await doc.getPage(selectedPage);

      if (mode === "vector" && onImportVector && generateId && lineLayerIndex !== null) {
        // Vector extraction mode
        const viewport = page.getViewport({ scale: 1.0 });
        const vectorObjects = await extractVectorPaths(
          page,
          viewport.transform,
          generateId,
          lineLayerIndex
        );
        if (closed()) return;

        if (vectorObjects.length === 0) {
          // No vectors found (scanned PDF) -- fall back to raster
          const scale = dpi / PT_PER_INCH;
          const rasterViewport = page.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = rasterViewport.width;
          canvas.height = rasterViewport.height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            await page.render({ canvasContext: ctx, viewport: rasterViewport, canvas }).promise;
            if (closed()) return;
            const imageData = canvas.toDataURL("image/png");
            // Pass physical mm dimensions (from PDF points at scale 1.0)
            const baseViewport = page.getViewport({ scale: 1.0 });
            const mmW = (baseViewport.width * MM_PER_INCH) / PT_PER_INCH;
            const mmH = (baseViewport.height * MM_PER_INCH) / PT_PER_INCH;
            // The picture window opens next, and its layer list decides.
            useStore
              .getState()
              .setStatusMessage(
                "This page has no lines, so it comes in as a picture. Choose its layer and place."
              );
            onImport(imageData, mmW, mmH);
          }
        } else {
          // Read now, so a bed that changed during the import counts. As drawn, the
          // lines go in untouched. Children are local to their group.
          const move = pageMove(pageMm(viewport.width, viewport.height), pressedPlace);
          onImportVector(
            move
              ? vectorObjects.map((obj) => ({
                  ...obj,
                  ...movePartial(obj, obj.transform.x + move.dx, obj.transform.y + move.dy),
                }))
              : vectorObjects
          );
        }
      } else {
        // Raster mode: render at chosen DPI, but pass physical mm dimensions.
        const scale = dpi / PT_PER_INCH;
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport, canvas }).promise;
          if (closed()) return;
          const imageData = canvas.toDataURL("image/png");
          // Physical dimensions come from PDF points at scale 1.0, not from render DPI.
          const baseViewport = page.getViewport({ scale: 1.0 });
          const mmW = (baseViewport.width * MM_PER_INCH) / PT_PER_INCH;
          const mmH = (baseViewport.height * MM_PER_INCH) / PT_PER_INCH;
          onImport(imageData, mmW, mmH);
        }
      }
    } catch (e) {
      if (!closed()) setPageError(`Import failed: ${e}`);
    }
    if (!closed()) {
      setLoading(false);
      setImporting(false);
    }
  }

  // Typing is held as a draft, so "300" is not limited at its first digit.
  const typeDpi = (text: string) => {
    setDpiDraft(text);
    const typed = Number(text);
    if (typed >= DPI_MIN && typed <= DPI_MAX) setDpi(typed);
  };
  const settleDpi = () => {
    if (dpiDraft?.trim()) setDpi(Math.max(DPI_MIN, Math.min(DPI_MAX, Number(dpiDraft))));
    setDpiDraft(null);
  };

  // Handle Escape key
  useEffect(() => {
    if (!shown) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [shown, onClose]);

  // Every aria-modal root contains focus (F7 made Tab inert behind modals).
  const trapRef = useRef<HTMLDivElement>(null);
  useFocusTrap(trapRef, shown);

  if (!shown) return null;

  // Calculate pixel dimensions for the DPI readout
  // PageInfo stores dimensions in PDF points (1 pt = 1/72 inch) at scale 1.0
  const pxWidth = selectedPageInfo ? Math.round((selectedPageInfo.widthPt * dpi) / PT_PER_INCH) : 0;
  const pxHeight = selectedPageInfo
    ? Math.round((selectedPageInfo.heightPt * dpi) / PT_PER_INCH)
    : 0;
  const mmWidth = selectedPageInfo
    ? Math.round((selectedPageInfo.widthPt * MM_PER_INCH) / PT_PER_INCH)
    : 0;
  const mmHeight = selectedPageInfo
    ? Math.round((selectedPageInfo.heightPt * MM_PER_INCH) / PT_PER_INCH)
    : 0;

  const asLines = mode === "vector";
  const canImport =
    !!selectedPage && !loading && pages.length > 0 && (!asLines || lineLayer !== null);
  const layerNote = !lineLayer
    ? `Choose a layer. ${noLineGuessWhy(layers)}, so Kerf can't choose for you.`
    : !isOn(lineLayer)
      ? `${lineLayer.name} is switched off, so these lines won't burn.`
      : lineLayer.mode !== "line"
        ? `${lineLayer.name} fills shapes in, so an outline burns as a solid area.`
        : "";

  const titleId = "pdf-import-title";

  return (
    <>
      {/* Backdrop */}
      <div
        ref={backdropRef}
        onClick={(e) => {
          if (e.target === backdropRef.current) onClose();
        }}
        style={{
          position: "fixed",
          inset: 0,
          background: "rgba(0,0,0,0.5)",
          zIndex: 9999,
        }}
      />
      {/* Dialog */}
      <div
        ref={trapRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{
          position: "fixed",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          width: "min(600px, calc(100vw - 32px))",
          // One height, so that a warning takes its room from the preview and the
          // buttons at the bottom stay put.
          height: "640px",
          maxHeight: "85vh",
          overflow: "hidden",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-lg)",
          boxShadow: "var(--shadow-modal)",
          zIndex: 10000,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Title */}
        <div
          id={titleId}
          style={{
            fontSize: "14px",
            fontWeight: 600,
            color: "var(--text-primary)",
            padding: `16px ${filesWaiting > 0 ? 120 : 20}px 10px 20px`,
            overflowWrap: "anywhere",
          }}
        >
          Import {queueLabel ? `PDF, ${queueLabel}` : fileName || "PDF"}
        </div>

        {/* The body scrolls, so the layer and the buttons always show. */}
        <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: "0 20px 12px" }}>
          <div
            style={{
              fontSize: "var(--text-xs)",
              lineHeight: "16px",
              minHeight: "16px",
              color: "var(--text-secondary)",
              marginBottom: "8px",
            }}
          >
            {pages.length > 0 ? `${pages.length} page${pages.length !== 1 ? "s" : ""}` : ""}
          </div>

          {/* Thumbnail grid */}
          {pages.length > 1 && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(80px, 1fr))",
                gap: "8px",
                maxHeight: "200px",
                overflow: "auto",
                background: "var(--bg-input)",
                borderRadius: "var(--radius-sm)",
                padding: "8px",
                marginBottom: "16px",
                border: "1px solid var(--border)",
              }}
            >
              {pages.map((page) => {
                const chosen = selectedPage === page.pageNum;
                return (
                  <button
                    key={page.pageNum}
                    type="button"
                    aria-label={`Page ${page.pageNum}`}
                    aria-pressed={chosen}
                    disabled={importing}
                    onClick={() => setSelectedPage(page.pageNum)}
                    style={{
                      width: "100%",
                      aspectRatio: "210/297",
                      padding: 0,
                      background: "var(--bg-preview)",
                      borderRadius: "var(--radius-sm)",
                      overflow: "hidden",
                      cursor: importing ? "default" : "pointer",
                      border: `2px solid ${chosen ? "var(--accent)" : "transparent"}`,
                      position: "relative",
                      transition: "border-color 100ms ease",
                    }}
                    onMouseEnter={(e) => {
                      if (!chosen) e.currentTarget.style.borderColor = "var(--accent-border)";
                    }}
                    onMouseLeave={(e) => {
                      if (!chosen) e.currentTarget.style.borderColor = "transparent";
                    }}
                  >
                    {page.thumbnail && (
                      <img
                        src={page.thumbnail}
                        alt=""
                        style={{
                          display: "block",
                          width: "100%",
                          height: "100%",
                          objectFit: "contain",
                        }}
                      />
                    )}
                    <span
                      style={{
                        position: "absolute",
                        bottom: "2px",
                        right: "2px",
                        fontSize: "var(--text-xs)",
                        fontWeight: chosen ? 700 : 400,
                        color: "var(--text-primary)",
                        fontFamily: "var(--font-mono)",
                        background: chosen ? "var(--accent-strong)" : "var(--bg-panel)",
                        padding: "1px 4px",
                        borderRadius: "2px",
                      }}
                    >
                      {page.pageNum}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Page preview, on paper. An error lies over it, so nothing moves. */}
          <div
            className="k-pdf-preview"
            style={{
              position: "relative",
              background: "var(--bg-preview)",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--preview-border)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
            }}
          >
            {preview ? (
              <img
                src={preview}
                alt={`Page ${selectedPage} preview`}
                style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
              />
            ) : (
              // Dark on paper: the text tokens are made for dark panels.
              <span style={{ fontSize: "var(--text-sm)", color: "var(--bg-app)" }}>
                {loading ? "Rendering..." : "No preview"}
              </span>
            )}
            {(error ?? pageError) && (
              <div
                role="alert"
                style={{
                  position: "absolute",
                  left: "8px",
                  right: "8px",
                  bottom: "8px",
                  maxHeight: "calc(100% - 16px)",
                  overflow: "auto",
                  fontSize: "var(--text-sm)",
                  color: "var(--danger-text)",
                  padding: "8px",
                  background: "var(--bg-panel)",
                  border: "1px solid var(--danger)",
                  borderRadius: "var(--radius-sm)",
                  overflowWrap: "anywhere",
                }}
              >
                {error ?? pageError}
              </div>
            )}
          </div>
        </div>

        <div style={{ padding: "10px 20px 14px", borderTop: "1px solid var(--border)" }}>
          {/* A picture's place is the next window's, and so is its warning. */}
          {asLines && <PastBed landing={landing} pressed={pressedPlace} />}
          {/* Mode toggle */}
          <div style={{ display: "flex", gap: "4px", marginBottom: "8px" }}>
            {(
              [
                ["raster", "As a picture"],
                ["vector", "As lines"],
              ] as const
            ).map(([value, words]) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                disabled={importing}
                onClick={() => setMode(value)}
                style={{
                  padding: "4px 12px",
                  minHeight: "24px",
                  fontSize: "var(--text-xs)",
                  borderRadius: "var(--radius-sm)",
                  cursor: importing ? "default" : "pointer",
                  background: mode === value ? "var(--accent-bg)" : "var(--bg-input)",
                  border: `1px solid ${mode === value ? "var(--accent)" : "var(--border-control)"}`,
                  color: mode === value ? "var(--accent-text)" : "var(--text-secondary)",
                }}
              >
                {words}
              </button>
            ))}
          </div>

          {/* Both modes share one place, as tall as the taller of the two, so
              the buttons stay put when the mode changes. */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 1fr)",
              marginBottom: "8px",
            }}
          >
            <div style={{ gridArea: "1 / 1", visibility: asLines ? "hidden" : "visible" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    fontSize: "11px",
                    color: "var(--text-muted)",
                    minWidth: "28px",
                    textTransform: "uppercase",
                    letterSpacing: "0.3px",
                  }}
                >
                  DPI
                </span>
                <input
                  type="range"
                  aria-label="DPI slider"
                  min={DPI_MIN}
                  max={DPI_MAX}
                  step={12}
                  value={dpi}
                  onChange={(e) => {
                    setDpiDraft(null);
                    setDpi(Number(e.target.value));
                  }}
                  style={{ flex: 1, minWidth: 0, accentColor: "var(--accent)" }}
                />
                <input
                  type="number"
                  aria-label="DPI"
                  min={DPI_MIN}
                  max={DPI_MAX}
                  step={12}
                  value={dpiDraft ?? dpi}
                  onChange={(e) => typeDpi(e.target.value)}
                  onBlur={settleDpi}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") settleDpi();
                  }}
                  style={{
                    width: "50px",
                    textAlign: "right",
                    background: "var(--bg-input)",
                    border: "1px solid var(--border-control)",
                    borderRadius: "var(--radius-sm)",
                    color: "var(--text-primary)",
                    padding: "3px 6px",
                    fontSize: "11px",
                  }}
                />
              </div>
              <div
                style={{
                  ...noteText,
                  minHeight: "15px",
                  fontFamily: "var(--font-mono)",
                  marginTop: "3px",
                  paddingLeft: "36px",
                }}
              >
                {selectedPageInfo &&
                  `\u2192 ${pxWidth} x ${pxHeight} px (${mmWidth} x ${mmHeight} mm)`}
              </div>
              <div style={noteText}>
                You choose the picture's layer and place in the next window.
              </div>
            </div>

            <div style={{ gridArea: "1 / 1", visibility: asLines ? "visible" : "hidden" }}>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  fontSize: "var(--text-sm)",
                  color: "var(--text-primary)",
                }}
              >
                <span style={{ flexShrink: 0 }}>Lines go on</span>
                <select
                  className="k-select"
                  aria-label="Lines go on"
                  aria-describedby="pdf-import-layer-note"
                  value={lineLayer ? String(lineLayer.index) : ""}
                  // Held during an import, so it always names the layer in use.
                  disabled={loading}
                  onChange={(e) =>
                    pdfData && setLayerPick({ data: pdfData, index: Number(e.target.value) })
                  }
                  style={{
                    minHeight: "24px",
                    minWidth: 0,
                    // Amber while it waits. Its own words say "Choose a layer".
                    ...(lineLayer ? null : { borderColor: "var(--warning)" }),
                  }}
                >
                  {!lineLayer && (
                    <option value="" disabled>
                      Choose a layer
                    </option>
                  )}
                  {layers.map((l) => (
                    <option key={l.index} value={l.index}>
                      {describeLayer(l)}
                    </option>
                  ))}
                </select>
              </label>
              {/* Room for two lines, whether or not there is anything to say. */}
              <div
                id="pdf-import-layer-note"
                role="status"
                style={{
                  ...noteText,
                  minHeight: "30px",
                  margin: "4px 0",
                  color: "var(--text-primary)",
                }}
              >
                {asLines ? layerNote : ""}
              </div>
              <PlaceChoice
                cornerWords="As drawn"
                landing={landing}
                pressed={pressedPlace}
                onPress={(place) => pdfData && setPlacePick({ data: pdfData, place })}
                // Held during an import, so it always names the place the lines go.
                disabled={importing}
                reasonHeight="30px"
              />
              <div id="pdf-import-scan-note" style={noteText}>
                A scanned page comes in as a picture, and you choose its layer and place in the next
                window. Lines come in best from Illustrator and Inkscape PDFs.
              </div>
            </div>
          </div>

          {/* Action buttons */}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                background: "none",
                border: "1px solid var(--border-control)",
                color: "var(--text-secondary)",
                padding: "6px 16px",
                borderRadius: "var(--radius-sm)",
                cursor: "pointer",
                fontSize: "13px",
              }}
            >
              {queueLabel ? "Skip file" : "Cancel"}
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={!canImport}
              aria-describedby={asLines ? "pdf-import-layer-note pdf-import-scan-note" : undefined}
              style={{
                background: canImport ? "var(--accent-strong)" : "var(--bg-input)",
                border: "none",
                color: canImport ? "#fff" : "var(--text-muted)",
                padding: "6px 20px",
                borderRadius: "var(--radius-sm)",
                cursor: canImport ? "pointer" : "not-allowed",
                fontSize: "13px",
                fontWeight: 600,
              }}
            >
              Import
            </button>
          </div>
        </div>
        <SkipRest />
      </div>
    </>
  );
}
