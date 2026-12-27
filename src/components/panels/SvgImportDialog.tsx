import { useCallback, useState, useMemo, useRef, type CSSProperties } from "react";
import { useStore } from "../../app/store";
import { importSvgWithLayers, readSvg } from "../../lib/fileOps/svgDocument";
import { readDxf } from "../../lib/fileOps/dxfImport";
import {
  clippedText,
  DAMAGED_TEXT,
  describeLayer,
  importRead,
  leftOutText,
  noGuessWhy,
  orderWarning,
  otherFilesText,
  rowTitle,
  shapeCount,
  sizeText,
  startRow,
  totalsText,
  type ImportRead,
  type RowChoice,
} from "../../lib/fileOps/importLayers";
import { useEscapeClose } from "../../lib/hooks/useEscapeClose";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";
import { droppedName, droppedOthers, forgetDropped, useImportGate } from "../../lib/fileDrop";

interface Props {
  open: boolean;
  svgContent: string | null;
  onClose: () => void;
}

/** What the user picked, for one read of one file. */
interface Picks {
  read: ImportRead | null;
  byRow: ReadonlyMap<string, RowChoice>;
}

const bodyText: CSSProperties = {
  fontSize: "var(--text-xs)",
  color: "var(--text-secondary)",
  marginBottom: "8px",
};

const warningBox: CSSProperties = {
  marginBottom: "8px",
  padding: "8px 10px",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  borderRadius: "var(--radius-sm)",
  fontSize: "var(--text-xs)",
  color: "var(--text-primary)",
  overflowWrap: "anywhere",
};

const button: CSSProperties = {
  padding: "6px 16px",
  minHeight: "24px",
  borderRadius: "var(--radius-sm)",
  cursor: "pointer",
  fontSize: "13px",
};

const mm = (value: number): number => Math.round(value * 10) / 10;

// A DXF starts with a group code, and an SVG with a tag.
const readDrawing = (text: string): ImportRead =>
  /^\s*\d/.test(text) ? readDxf(text) : readSvg(text);

export function SvgImportDialog({ open, svgContent, onClose: closeWindow }: Props) {
  // Every way out forgets the drop, so its name and left-out files are shown once.
  const onClose = useCallback(() => {
    forgetDropped(svgContent);
    closeWindow();
  }, [svgContent, closeWindow]);
  const layers = useStore((s) => s.layers);
  const activeLayerIndex = useStore((s) => s.activeLayerIndex);
  const bedWidth = useStore((s) => s.workspaceWidth);
  const bedHeight = useStore((s) => s.workspaceHeight);
  const [picks, setPicks] = useState<Picks>({ read: null, byRow: new Map() });

  // False while the machine is busy: the window then never paints over STOP.
  const shown = useImportGate(open, "the file", onClose);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeClose(shown, onClose);
  useFocusTrap(dialogRef, shown);

  // One read per file: the rows count exactly what the import will make.
  const read = useMemo(
    () => (shown && svgContent ? readDrawing(svgContent) : null),
    [shown, svgContent]
  );

  const previewUrl = useMemo(
    () =>
      read?.preview ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(read.preview)}` : null,
    [read]
  );

  if (!read) return null;

  const picked = picks.read === read ? picks.byRow : new Map<string, RowChoice>();
  const rows = read.rows.map((row) => {
    const start = startRow(row, layers);
    const choice = picked.has(row.key) ? picked.get(row.key)! : start.choice;
    return { row, reason: start.reason, choice };
  });
  const choices = new Map(rows.map((r) => [r.row.key, r.choice]));
  const waiting = rows.filter((r) => r.choice === null);
  const noGuess = waiting.length > 0 ? noGuessWhy(layers) : null;
  const incoming = rows.filter((r) => typeof r.choice === "number");
  const kept = rows.filter((r) => r.choice !== "skip");
  const activeLayer = layers.find((l) => l.index === activeLayerIndex);
  const canImport = !read.damaged && waiting.length === 0 && incoming.length > 0;
  // One press must not fill outlines. A row the file shows filled and closed is
  // not an outline, and each row's own list still allows a deliberate fill.
  const fillsOutlines =
    !!activeLayer &&
    activeLayer.mode !== "line" &&
    kept.some((r) => r.row.fill !== "paint" || !r.row.closed);
  const canImportAll = !read.damaged && !!activeLayer && kept.length > 0 && !fillsOutlines;
  const clips = clippedText(read.clipped);
  const warning = orderWarning(Array.from(choices.values()), layers);
  const leftOut = leftOutText(read.leftOut);
  const fileName = droppedName(svgContent);
  const otherFiles = otherFilesText(droppedOthers(svgContent));
  // What will come in, or the whole file while every row is set aside.
  const size = sizeText((kept.length > 0 ? kept : rows).map((r) => r.row));
  const sizes = [
    size && !read.unitless ? `The drawing is ${size}.` : null,
    read.page ? `Page ${mm(read.page.width)} × ${mm(read.page.height)} mm.` : null,
    `The bed is ${bedWidth} × ${bedHeight} mm.`,
  ].filter(Boolean);
  const totals = read.damaged
    ? null
    : totalsText(
        rows.map((r) => ({
          count: r.row.count,
          choice: r.choice,
          closed: r.row.closed,
          flat: r.row.flat,
        })),
        layers
      );
  const describedBy = [
    totals ? "svg-import-totals" : null,
    waiting.length > 0 ? "svg-import-waiting" : null,
  ].filter(Boolean);

  const reachX = Math.max(0, ...kept.map((r) => r.row.bounds.maxX));
  const reachY = Math.max(0, ...kept.map((r) => r.row.bounds.maxY));
  const offBed = [
    reachX > bedWidth + 0.01
      ? `These shapes reach ${mm(reachX)} mm across, past the ${bedWidth} mm bed.`
      : null,
    reachY > bedHeight + 0.01
      ? `These shapes reach ${mm(reachY)} mm top to bottom, past the ${bedHeight} mm bed.`
      : null,
    kept.some((r) => r.row.bounds.minX < -0.01 || r.row.bounds.minY < -0.01)
      ? "Some shapes sit off the edge of the bed."
      : null,
  ].filter(Boolean);

  function pick(key: string, choice: RowChoice) {
    setPicks({ read, byRow: new Map(picked).set(key, choice) });
  }

  function finish(withChoices: ReadonlyMap<string, RowChoice>) {
    if (!read) return;
    importRead(read, withChoices, droppedName(svgContent));
    onClose();
  }

  // "Import all" puts every row on the active layer, except the ones set aside.
  function handleImportAll() {
    if (!canImportAll) return;
    finish(
      new Map(
        rows.map((r) => [r.row.key, r.choice === "skip" ? "skip" : activeLayerIndex] as const)
      )
    );
  }

  return (
    <>
      <div
        onClick={onClose}
        style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 9999 }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="svg-import-dialog-title"
        className="k-import-window"
        style={{
          position: "fixed",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          display: "flex",
          flexDirection: "column",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-lg)",
          boxShadow: "var(--shadow-modal)",
          zIndex: 10000,
        }}
      >
        <div
          id="svg-import-dialog-title"
          style={{
            fontSize: "14px",
            fontWeight: 600,
            color: "var(--text-primary)",
            padding: "16px 20px 10px",
            overflowWrap: "anywhere",
          }}
        >
          Import {fileName ?? read.format}
        </div>

        {/* The body scrolls, so the buttons stay reachable in a small window. */}
        <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: "0 20px 12px" }}>
          {/* Preview: paper, and no taller than a small window can spare. A file
              with nothing to show gets no empty sheet above its message. */}
          {previewUrl && rows.length > 0 && (
            <div
              className="k-import-preview"
              style={{
                borderRadius: "var(--radius-sm)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                marginBottom: "8px",
                overflow: "hidden",
              }}
            >
              <img
                src={previewUrl}
                style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
                alt={`${read.format} preview`}
              />
            </div>
          )}

          {read.damaged && (
            <div role="alert" style={warningBox}>
              {DAMAGED_TEXT}
            </div>
          )}

          {otherFiles && (
            <div role="status" style={warningBox}>
              {otherFiles}
            </div>
          )}

          {/* SVG text warning */}
          {read.fonts.length > 0 && (
            <div
              style={{
                marginBottom: "12px",
                padding: "8px 10px",
                background: "rgba(226,200,74,0.1)",
                border: "1px solid rgba(226,200,74,0.3)",
                borderRadius: "var(--radius-sm)",
                fontSize: "11px",
                color: "rgba(226,200,74,0.9)",
              }}
            >
              This SVG contains text using: <strong>{read.fonts.join(", ")}</strong>. Text may
              render differently without the original fonts. Convert text to paths before exporting
              for exact results.
            </div>
          )}

          {(size || read.page) && <div style={bodyText}>{sizes.join(" ")}</div>}
          {read.unitless && (
            <div role="status" style={warningBox}>
              This file doesn't state its units. Kerf reads it as millimetres
              {size ? `, which makes the drawing ${size}` : ""}.
            </div>
          )}
          {offBed.length > 0 && (
            <div role="status" style={warningBox}>
              {offBed.join(" ")} They come in at full size.
            </div>
          )}
          {leftOut && (
            <div role="status" style={warningBox}>
              {leftOut}
            </div>
          )}
          {clips && (
            <div role="status" style={warningBox}>
              {clips}
            </div>
          )}
          {!read.damaged && rows.length === 0 && (
            <div role="alert" style={warningBox}>
              There is nothing in this file Kerf can read.
            </div>
          )}

          {rows.length > 0 && (
            <>
              <div
                style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "4px" }}
              >
                Where each group goes. Check each row before you import.
              </div>
              <ul style={{ listStyle: "none", margin: "0 0 8px", padding: 0 }}>
                {rows.map(({ row, reason, choice }, i) => (
                  <li
                    key={row.key}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: "8px",
                      padding: "6px 0",
                      borderBottom: "1px solid var(--border)",
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: "16px",
                        height: "16px",
                        borderRadius: "3px",
                        background: row.swatch ?? "transparent",
                        border: "1px solid rgba(255,255,255,0.4)",
                        flexShrink: 0,
                      }}
                    />
                    <div style={{ flex: "1 1 180px", minWidth: 0, overflowWrap: "anywhere" }}>
                      <div style={{ fontSize: "12px", color: "var(--text-primary)" }}>
                        {rowTitle(row)}
                      </div>
                      {reason && (
                        <div
                          id={`svg-import-why-${i}`}
                          style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}
                        >
                          {reason}
                        </div>
                      )}
                    </div>
                    <select
                      className="k-select"
                      aria-label={`Layer for ${[row.name, row.label, shapeCount(row.count)]
                        .filter(Boolean)
                        .join(", ")}`}
                      aria-describedby={reason ? `svg-import-why-${i}` : undefined}
                      value={choice === null ? "" : String(choice)}
                      onChange={(e) =>
                        pick(row.key, e.target.value === "skip" ? "skip" : Number(e.target.value))
                      }
                      style={{
                        minHeight: "24px",
                        maxWidth: "100%",
                        // Amber while it waits. Its own words say "Choose a layer".
                        ...(choice === null ? { borderColor: "var(--warning)" } : null),
                      }}
                    >
                      {choice === null && (
                        <option value="" disabled>
                          Choose a layer
                        </option>
                      )}
                      <option value="skip">Don't import</option>
                      {layers.map((l) => (
                        <option key={l.index} value={l.index}>
                          {describeLayer(l)}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {/* Outside the scrolling part, so the totals and the buttons always show. */}
        <div style={{ padding: "10px 20px 14px", borderTop: "1px solid var(--border)" }}>
          {totals && (
            <div
              id="svg-import-totals"
              role="status"
              style={{
                fontSize: "var(--text-sm)",
                color: "var(--text-primary)",
                marginBottom: "8px",
                overflowWrap: "anywhere",
              }}
            >
              Import with Layers: {totals}
            </div>
          )}
          {warning && (
            <div role="status" style={warningBox}>
              {warning}
            </div>
          )}
          {!read.damaged && waiting.length > 0 && (
            <div id="svg-import-waiting" role="status" style={bodyText}>
              Choose a layer for{" "}
              {[waiting[0].row.name, waiting[0].row.label].filter(Boolean).join(", ")}
              {waiting.length > 1 ? ` and ${waiting.length - 1} more` : ""}.{" "}
              {noGuess
                ? `${noGuess}, so Kerf can't choose for you.`
                : "Kerf only guesses a light line layer named Score or a fill layer named Engrave."}
            </div>
          )}
          {!read.damaged && rows.length > 0 && kept.length === 0 && (
            <div role="status" style={bodyText}>
              Every row is set to Don't import.
            </div>
          )}
          {fillsOutlines && (
            <div id="svg-import-all-off" role="status" style={bodyText}>
              Import all is off: {activeLayer.name} fills shapes, and some of these are outlines.
            </div>
          )}
          <div
            style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: "8px" }}
          >
            <button
              type="button"
              onClick={onClose}
              style={{
                ...button,
                background: "none",
                border: "1px solid var(--border-control)",
                color: "var(--text-secondary)",
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImportAll}
              disabled={!canImportAll}
              aria-describedby={fillsOutlines ? "svg-import-all-off" : undefined}
              style={{
                ...button,
                // Off, it carries no blue: a tint would make it look half on.
                background: canImportAll ? "rgba(74,144,226,0.08)" : "none",
                border: canImportAll
                  ? "1px solid rgba(74,144,226,0.25)"
                  : "1px solid var(--border)",
                color: canImportAll ? "var(--accent-text)" : "var(--text-muted)",
                cursor: canImportAll ? "pointer" : "default",
              }}
            >
              Import all to {activeLayer ? describeLayer(activeLayer) : "the active layer"}
            </button>
            <button
              type="button"
              onClick={() => canImport && finish(choices)}
              disabled={!canImport}
              aria-describedby={describedBy.length > 0 ? describedBy.join(" ") : undefined}
              style={{
                ...button,
                background: canImport ? "var(--accent-strong)" : "var(--bg-input)",
                border: "none",
                color: canImport ? "#fff" : "var(--text-muted)",
                cursor: canImport ? "pointer" : "default",
                fontWeight: 600,
              }}
            >
              Import with Layers
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

// Test-only export — exercises the production SVG import pipeline (parse →
// walk → create objects in the store) without driving the dialog UI.
export { importSvgWithLayers as _testImportSvgWithLayers };
