import {
  useCallback,
  useState,
  useMemo,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { useStore } from "../../app/store";
import { DEFAULT_LAYERS, type Layer } from "../../app/types";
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
  rowTitle,
  shapeCount,
  sizeText,
  startRow,
  totalsText,
  type ImportRead,
  type RowChoice,
  type RowFacts,
} from "../../lib/fileOps/importLayers";
import {
  boxAround,
  centreBed,
  centreOffset,
  pastBed,
  startPlace,
  type Place,
} from "../../lib/fileOps/placement";
import { getLastKnownBed, subscribeBedSource } from "../../lib/machine/connection";
import { useEscapeClose } from "../../lib/hooks/useEscapeClose";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";
import { droppedName, forgetDropped, useImportGate } from "../../lib/fileDrop";
import { skipRest, useImportQueue } from "../../lib/importQueue";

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

/** Text, so that an unchanged bed is an unchanged snapshot. */
const lastBedText = (): string => JSON.stringify(getLastKnownBed());

/** The place Kerf chooses, from the beds as they are now. */
function startPlaceNow(read: ImportRead) {
  const { workspaceWidth, workspaceHeight, workspaceVerified, machineConnected } =
    useStore.getState();
  const bed = { width: workspaceWidth, height: workspaceHeight };
  const last = getLastKnownBed();
  const known = last && { width: last.w, height: last.h };
  return {
    ...startPlace(read, bed, known),
    centre: centreBed(bed, known, machineConnected && workspaceVerified),
  };
}

const PLACES: ReadonlyArray<readonly [Place, string]> = [
  ["drawn", "As drawn"],
  ["centre", "Centre of the bed"],
];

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

/** The way out of a whole drop, at the right end of the title line. Put it last
 *  in the window, so that opening never lands focus on it. */
export function SkipRest() {
  const filesWaiting = useImportQueue((s) => s.waiting);
  if (filesWaiting === 0) return null;
  return (
    <button
      type="button"
      onClick={skipRest}
      style={{
        position: "absolute",
        top: "16px",
        right: "20px",
        minHeight: "24px",
        padding: 0,
        background: "none",
        border: "none",
        color: "var(--accent-text)",
        cursor: "pointer",
        fontSize: "13px",
      }}
    >
      Skip the rest
    </button>
  );
}

const mm = (value: number): number => Math.round(value * 10) / 10;

const isEngrave = (layer: Layer): boolean => layer.name.trim().toLowerCase() === "engrave";

/** Why these rows wait, naming only layers that one of them would start on. With
 *  Kerf's own layers every row has a start, which tells the two kinds apart. The
 *  kind no row needs is asked about with Kerf's own layers too, so it has no fault. */
function whyWaiting(rows: readonly RowFacts[], layers: readonly Layer[]): string | null {
  const fills = rows.filter((row) => {
    const { choice } = startRow(row, DEFAULT_LAYERS);
    return DEFAULT_LAYERS.some((l) => l.index === choice && isEngrave(l));
  });
  const forLines = fills.length < rows.length ? layers : DEFAULT_LAYERS;
  const forFills = fills.length > 0 ? layers : DEFAULT_LAYERS;
  return noGuessWhy([...forLines.filter((l) => !isEngrave(l)), ...forFills.filter(isEngrave)]);
}

// A DXF starts with a group code, and an SVG with a tag.
const readDrawing = (text: string): ImportRead =>
  /^\s*\d/.test(text) ? readDxf(text) : readSvg(text);

export function SvgImportDialog({ open, svgContent, onClose: closeWindow }: Props) {
  // Every way out forgets the drop, so its name is shown once.
  const onClose = useCallback(() => {
    forgetDropped(svgContent);
    closeWindow();
  }, [svgContent, closeWindow]);
  const layers = useStore((s) => s.layers);
  const activeLayerIndex = useStore((s) => s.activeLayerIndex);
  const queueLabel = useImportQueue((s) => s.label);
  const filesWaiting = useImportQueue((s) => s.waiting);
  const [picks, setPicks] = useState<Picks>({ read: null, byRow: new Map() });
  // For one read of one file, as the rows are.
  const [placed, setPlaced] = useState<{ read: ImportRead; place: Place } | null>(null);
  // A machine that connects behind the window can change where this file lands.
  useSyncExternalStore(subscribeBedSource, lastBedText);
  useStore((s) => s.machineConnected && s.workspaceVerified);
  useStore((s) => s.workspaceWidth);
  useStore((s) => s.workspaceHeight);

  // False while the machine is busy: the window then never paints over STOP.
  const shown = useImportGate(open, droppedName(svgContent) ?? "the file", onClose);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeClose(shown, onClose);
  useFocusTrap(dialogRef, shown);

  // One read per file: the rows count exactly what the import will make. An
  // empty file is read too: a window that is open but draws nothing cannot be
  // closed, and holds up every file waiting behind it.
  const read = useMemo(
    () => (shown && svgContent !== null ? readDrawing(svgContent) : null),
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
  const noGuess = whyWaiting(
    waiting.map((r) => r.row),
    layers
  );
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
  // What will come in, or the whole file while every row is set aside.
  const size = sizeText((kept.length > 0 ? kept : rows).map((r) => r.row));
  const landing = startPlaceNow(read);
  // One bed for the size line, the centring and the off-bed warning.
  const { on: bed, note: centredOn } = landing.centre;
  const sizes = [
    size && !read.unitless ? `The drawing is ${size}.` : null,
    read.page ? `Page ${mm(read.page.width)} × ${mm(read.page.height)} mm.` : null,
    `${centredOn ? "Your machine's" : "The"} bed is ${bed.width} × ${bed.height} mm.`,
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

  const pressedPlace = placed?.read === read ? placed.place : null;
  const place = pressedPlace ?? landing.place;
  const shapes = boxAround(kept.map((r) => r.row.bounds));
  const { dx, dy } =
    shapes && place === "centre" ? centreOffset(read.frame, shapes, bed) : { dx: 0, dy: 0 };
  // Centring does not need the file's page to say where the drawing sits.
  const unsure = landing.unsure && place === "drawn";
  const placeWhy = [
    landing.unsure && !unsure ? null : landing.reason,
    place === "centre" ? centredOn : null,
  ]
    .filter(Boolean)
    .join(" ");
  const landed = shapes && {
    minX: shapes.minX + dx,
    minY: shapes.minY + dy,
    maxX: shapes.maxX + dx,
    maxY: shapes.maxY + dy,
  };
  const offBed = landed && pastBed(landed, bed, centredOn !== null, "shapes");

  function pick(key: string, choice: RowChoice) {
    setPicks({ read, byRow: new Map(picked).set(key, choice) });
  }

  function finish(withChoices: ReadonlyMap<string, RowChoice>) {
    if (!read) return;
    // The beds are read at the press, not when the window opened.
    const now = startPlaceNow(read);
    const centre = (pressedPlace ?? now.place) === "centre";
    importRead(read, withChoices, droppedName(svgContent), centre ? now.centre.on : null);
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
          // One height for a file with rows, kept inside the screen by the class. The
          // buttons sit at its bottom, so no message or choice can move them.
          height: rows.length > 0 ? "640px" : undefined,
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
            // Clear of "Skip the rest".
            padding: `16px ${filesWaiting > 0 ? 120 : 20}px 10px 20px`,
            overflowWrap: "anywhere",
          }}
        >
          Import {queueLabel ? `${read.format}, ${queueLabel}` : (fileName ?? read.format)}
        </div>

        {/* The body scrolls, so the buttons stay reachable in a small window. It keeps
            the height of two rows: below that, the notes under it scroll instead. */}
        <div
          style={{
            flex: rows.length > 0 ? "1 1 0px" : "1 1 auto",
            minHeight: rows.length > 0 ? "96px" : 0,
            overflowY: "auto",
            padding: "0 20px 12px",
          }}
        >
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
          {offBed && (
            <div role="status" style={warningBox}>
              {offBed}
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

        {/* Outside the scrolling part. The place and the buttons always show. */}
        <div
          style={{
            flex: "0 1 auto",
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            padding: "10px 20px 14px",
            borderTop: "1px solid var(--border)",
          }}
        >
          <div id="svg-import-notes" style={{ minHeight: 0, overflowY: "auto" }}>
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
          </div>
          {!read.damaged && rows.length > 0 && (
            <div
              role="radiogroup"
              aria-labelledby="svg-import-lands"
              aria-describedby="svg-import-lands-why"
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "0 12px",
                flexShrink: 0,
                marginBottom: "8px",
                fontSize: "var(--text-sm)",
                color: "var(--text-primary)",
              }}
            >
              <span id="svg-import-lands">Lands:</span>
              {PLACES.map(([value, words]) => (
                <label
                  key={value}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    minHeight: "24px",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="radio"
                    name="svg-import-place"
                    value={value}
                    checked={place === value}
                    onChange={() => setPlaced({ read, place: value })}
                    // Pressing the one already on is a choice too, and is no change.
                    onClick={() => setPlaced({ read, place: value })}
                  />
                  {words}
                </label>
              ))}
              <span
                id="svg-import-lands-why"
                role="status"
                style={
                  unsure
                    ? { ...warningBox, margin: "4px 0 0" }
                    : { fontSize: "var(--text-xs)", color: "var(--text-secondary)" }
                }
              >
                {placeWhy}
              </span>
            </div>
          )}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              flexShrink: 0,
              gap: "8px",
            }}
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
              {queueLabel ? "Skip file" : "Cancel"}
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
        <SkipRest />
      </div>
    </>
  );
}

// Test-only export — exercises the production SVG import pipeline (parse →
// walk → create objects in the store) without driving the dialog UI.
export { importSvgWithLayers as _testImportSvgWithLayers };
