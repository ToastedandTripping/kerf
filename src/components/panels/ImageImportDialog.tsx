import { useId, useState, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { useStore, generateId } from "../../app/store";
import type { DesignObject } from "../../app/types";
import { useEscapeClose } from "../../lib/hooks/useEscapeClose";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";
import { useImportGate } from "../../lib/fileDrop";
import { isOn } from "../../lib/fileOps/importLayers";
import { pageLanding, pageMove } from "../../lib/fileOps/imageImport";
import type { Place, Size } from "../../lib/fileOps/placement";
import { useImportQueue } from "../../lib/importQueue";
import { getLastKnownBed, subscribeBedSource } from "../../lib/machine/connection";
import { SkipRest } from "./SvgImportDialog";

const TRACE_TIP_KEY = "kerf_image_trace_tip_dismissed";
/** What the DPI box takes. */
const MIN_DPI = 36;
const MAX_DPI = 1200;

const warningBox: CSSProperties = {
  padding: "8px 10px",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  borderRadius: "var(--radius-sm)",
  fontSize: "var(--text-xs)",
  color: "var(--text-primary)",
};

/** Text, so that an unchanged bed is an unchanged snapshot. */
const lastBedText = (): string => JSON.stringify(getLastKnownBed());

/** Where a page lands by itself, kept up with a machine that connects behind the window. */
export function usePageLanding(page: Size | null, what: "page" | "picture") {
  useStore((s) => s.workspaceWidth);
  useStore((s) => s.workspaceHeight);
  useStore((s) => s.machineConnected && s.workspaceVerified);
  useSyncExternalStore(subscribeBedSource, lastBedText);
  return page && pageLanding(page, what);
}

/** Says when the page goes past the bed in the place that is chosen. It comes and goes,
 *  so it stands above whatever must not move, in a window of one height. */
export function PastBed({
  landing,
  pressed,
}: {
  landing: ReturnType<typeof usePageLanding>;
  pressed: Place | null;
}) {
  const past = landing && landing.past[pressed ?? landing.place];
  if (!past) return null;
  return (
    <div role="status" style={{ ...warningBox, flex: "0 0 100%", marginBottom: "8px" }}>
      {past}
    </div>
  );
}

/** The choice of place in the picture and PDF windows. `cornerWords` names the page's
 *  corner on the bed's. `reasonHeight` is kept whatever is said, so no words move the
 *  buttons. */
export function PlaceChoice({
  cornerWords,
  landing,
  pressed,
  onPress,
  reasonHeight,
  silent = false,
  disabled = false,
}: {
  cornerWords: string;
  landing: ReturnType<typeof usePageLanding>;
  pressed: Place | null;
  onPress: (place: Place) => void;
  reasonHeight: string;
  /** The size is not known yet, so there is no reason to give. */
  silent?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const place = landing && (pressed ?? landing.place);
  const reason =
    landing && !silent
      ? [landing.reason, place === "centre" ? landing.note : null].filter(Boolean).join(" ")
      : "";
  const places: ReadonlyArray<readonly [Place, string]> = [
    ["drawn", cornerWords],
    ["centre", "Centre of the bed"],
  ];
  return (
    <div
      role="radiogroup"
      aria-labelledby={`${id}-lands`}
      aria-describedby={`${id}-why`}
      style={{ fontSize: "var(--text-sm)", color: "var(--text-primary)" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
        <span id={`${id}-lands`}>Lands:</span>
        {places.map(([value, words]) => (
          <label
            key={value}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              minHeight: "24px",
              cursor: disabled ? "default" : "pointer",
            }}
          >
            <input
              type="radio"
              name={`${id}-place`}
              value={value}
              checked={place === value}
              disabled={disabled}
              onChange={() => onPress(value)}
              // Pressing the one already on is a choice too, and is no change.
              onClick={() => onPress(value)}
            />
            {words}
          </label>
        ))}
      </div>
      <div
        id={`${id}-why`}
        aria-live="polite"
        style={{
          fontSize: "var(--text-xs)",
          lineHeight: "15px",
          minHeight: reasonHeight,
          color: "var(--text-secondary)",
        }}
      >
        {reason}
      </div>
    </div>
  );
}

interface Props {
  open: boolean;
  imageData: string | null;
  fileName: string;
  imageWidth: number;
  imageHeight: number;
  /** Optional: physical mm dimensions override (used when caller knows the true DPI, e.g. PDF). */
  widthMmOverride?: number;
  heightMmOverride?: number;
  detectedDpi?: number;
  onClose: () => void;
  onImported: (autoTrace: boolean) => void;
}

export function ImageImportDialog({
  open,
  imageData,
  fileName,
  imageWidth,
  imageHeight,
  widthMmOverride,
  heightMmOverride,
  detectedDpi,
  onClose,
  onImported,
}: Props) {
  const layers = useStore((s) => s.layers);
  const queueLabel = useImportQueue((s) => s.label);
  const filesWaiting = useImportQueue((s) => s.waiting);
  const [pickedLayer, setPickedLayer] = useState<number | null>(null);
  const [autoTrace, setAutoTrace] = useState(true);
  const [dpiOverride, setDpiOverride] = useState<string>("");
  const [pressedPlace, setPressedPlace] = useState<Place | null>(null);
  // The window stays mounted, and what is typed and picked belongs to one picture.
  const [choicesFor, setChoicesFor] = useState(imageData);
  if (choicesFor !== imageData) {
    setChoicesFor(imageData);
    setDpiOverride("");
    setPressedPlace(null);
    setPickedLayer(null);
  }
  // Until one is picked: the first fill layer that is on, or else the first in the list.
  const fillLayer = layers.find((l) => isOn(l) && (l.mode === "fill" || l.mode === "offsetFill"));
  const selectedLayer = pickedLayer ?? fillLayer?.index ?? 0;
  // By its index: a file's layer numbers need not match their order.
  const layer = layers.find((l) => l.index === selectedLayer);

  const [tipDismissed, setTipDismissed] = useState(
    () => localStorage.getItem(TRACE_TIP_KEY) === "1"
  );

  // False while the machine is busy: the window then never paints over STOP.
  const shown = useImportGate(open, fileName, onClose);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeClose(shown, onClose);
  useFocusTrap(dialogRef, shown);

  const selectedLayerMode = layer?.mode ?? "line";
  const layerOff = !!layer && !isOn(layer);
  const showTraceTip = !tipDismissed && !layerOff && selectedLayerMode === "fill";
  // The engine scans a picture whole, whatever the layer's mode.
  const onLineLayer = selectedLayerMode === "line";

  function dismissTip() {
    localStorage.setItem(TRACE_TIP_KEY, "1");
    setTipDismissed(true);
  }

  const typedDpi = !widthMmOverride && dpiOverride !== "" ? Number(dpiOverride) : null;
  const badDpi = typedDpi !== null && !(typedDpi >= MIN_DPI && typedDpi <= MAX_DPI);
  const effectiveDpi = typedDpi !== null && !badDpi ? typedDpi : (detectedDpi ?? 300);
  const effectiveWidthMm = widthMmOverride ?? (imageWidth / effectiveDpi) * 25.4;
  const effectiveHeightMm = heightMmOverride ?? (imageHeight / effectiveDpi) * 25.4;
  const size = { width: effectiveWidthMm, height: effectiveHeightMm };
  const landing = usePageLanding(shown && imageData ? size : null, "picture");

  if (!shown || !imageData) return null;

  function handleImport() {
    if (badDpi) return;
    const store = useStore.getState();
    const layerColor = layer?.color || "#4a90e2";
    // The beds are read at the press, not when the window opened.
    const move = pageMove(size, pressedPlace);

    const obj: DesignObject = {
      id: generateId(),
      type: "image",
      name: fileName,
      transform: {
        x: move?.dx ?? 0,
        y: move?.dy ?? 0,
        width: effectiveWidthMm,
        height: effectiveHeightMm,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
      },
      layerIndex: selectedLayer,
      visible: true,
      locked: false,
      fill: null,
      stroke: layerColor,
      strokeWidth: 0,
      opacity: 1,
      imageData: imageData || undefined,
    };

    store.withUndo("image-import", () => {
      store.addObject(obj);
      store.setSelectedIds([obj.id]);
    });
    const dpiNote = widthMmOverride ? "from source DPI" : `at ${effectiveDpi.toFixed(0)} dpi`;
    store.addConsoleLine(
      `Imported ${fileName} to ${layer?.name}${imageWidth > 0 ? ` (${imageWidth}x${imageHeight}px)` : ""} ${effectiveWidthMm.toFixed(0)}x${effectiveHeightMm.toFixed(0)}mm ${dpiNote}`,
      "info"
    );

    useStore
      .getState()
      .setStatusMessage(
        `Imported ${fileName}${imageWidth > 0 ? ` -- ${imageWidth}x${imageHeight}px` : ""} -- ${effectiveWidthMm.toFixed(0)}x${effectiveHeightMm.toFixed(0)}mm`
      );
    onImported(autoTrace);
    onClose();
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
        aria-labelledby="image-import-dialog-title"
        className="k-import-window"
        style={{
          position: "fixed",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          // Narrower than the drawing window: nothing here needs the room.
          maxWidth: "420px",
          // One height, kept inside the screen by the class. The buttons sit at its
          // bottom, so no message or choice can move them.
          height: "720px",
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
          id="image-import-dialog-title"
          style={{
            fontSize: "14px",
            fontWeight: 600,
            color: "var(--text-primary)",
            // Clear of "Skip the rest".
            padding: `16px ${filesWaiting > 0 ? 120 : 20}px 10px 20px`,
            overflowWrap: "anywhere",
          }}
        >
          Import {queueLabel ? `Image, ${queueLabel}` : fileName || "Image"}
        </div>

        {/* The body scrolls, so the buttons stay reachable in a small window. */}
        <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: "0 20px 12px" }}>
          {/* Preview */}
          <div
            className="k-import-preview"
            style={{
              borderRadius: "var(--radius-sm)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: "16px",
              overflow: "hidden",
            }}
          >
            <img
              src={imageData}
              style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
              alt="Preview"
            />
          </div>

          {/* The size, or why there is none. One place and one height for both,
              so a wrong DPI moves nothing. */}
          <div
            id={badDpi ? "image-import-dpi-error" : undefined}
            role={badDpi ? "alert" : undefined}
            style={{
              marginBottom: "8px",
              padding: badDpi ? "4px 8px" : "4px 0",
              border: `1px solid ${badDpi ? "var(--warning-border)" : "transparent"}`,
              borderRadius: "var(--radius-sm)",
              background: badDpi ? "var(--warning-bg)" : "none",
              fontSize: "var(--text-sm)",
              color: "var(--text-primary)",
            }}
          >
            {badDpi
              ? `Type a DPI from ${MIN_DPI} to ${MAX_DPI}, or clear the box.`
              : `This will be ${effectiveWidthMm.toFixed(0)} x ${effectiveHeightMm.toFixed(0)} mm`}
          </div>
          {!widthMmOverride && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "8px",
                marginBottom: "12px",
              }}
            >
              {imageWidth > 0 && (
                <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                  {imageWidth} x {imageHeight} px
                </span>
              )}
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                DPI: {detectedDpi ? `${detectedDpi.toFixed(0)} (from file)` : "300 (assumed)"}
              </span>
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>Override:</span>
              <input
                type="number"
                aria-label="Override DPI"
                aria-invalid={badDpi}
                aria-describedby={badDpi ? "image-import-dpi-error" : undefined}
                min={MIN_DPI}
                max={MAX_DPI}
                placeholder={String(detectedDpi?.toFixed(0) ?? "300")}
                value={dpiOverride}
                onChange={(e) => setDpiOverride(e.target.value)}
                style={{
                  width: "60px",
                  background: "var(--bg-input)",
                  border: "1px solid var(--border)",
                  color: "var(--text-primary)",
                  padding: "2px 6px",
                  borderRadius: "var(--radius-sm)",
                  fontSize: "11px",
                }}
              />
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>DPI</span>
            </div>
          )}

          {/* Layer selection */}
          <div>
            <div style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "6px" }}>
              Assign to layer
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
              {layers.map((l) => (
                <button
                  key={l.index}
                  type="button"
                  aria-pressed={selectedLayer === l.index}
                  onClick={() => setPickedLayer(l.index)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "6px 10px",
                    border: "none",
                    borderRadius: "var(--radius-sm)",
                    background: selectedLayer === l.index ? "var(--bg-active)" : "transparent",
                    cursor: "pointer",
                    width: "100%",
                    textAlign: "left",
                  }}
                >
                  <div
                    style={{
                      width: "12px",
                      height: "12px",
                      borderRadius: "2px",
                      background: l.color,
                      flexShrink: 0,
                      outline: selectedLayer === l.index ? "2px solid var(--accent)" : "none",
                      outlineOffset: "1px",
                    }}
                  />
                  <span style={{ fontSize: "12px", color: "var(--text-primary)", flex: 1 }}>
                    {l.name}
                  </span>
                  <span style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}>
                    {l.power}%, {l.speed} mm/min
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* The note and the buttons, outside the scrolling part so they always show */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            gap: "8px",
            padding: "10px 20px 14px",
            borderTop: "1px solid var(--border)",
          }}
        >
          {!badDpi && <PastBed landing={landing} pressed={pressedPlace} />}
          <div style={{ flex: "0 0 100%" }}>
            <PlaceChoice
              cornerWords="Corner of the bed"
              landing={landing}
              pressed={pressedPlace}
              onPress={setPressedPlace}
              silent={badDpi}
              // Two lines, which the longest reason takes. A third would push up what
              // is above it; the buttons are below and stay.
              reasonHeight="30px"
            />
          </div>
          {/* Outside the part that scrolls: every picture opens the trace window while
              this is ticked, and the tip below speaks of it. */}
          <div style={{ flex: "0 0 100%", display: "flex" }}>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                minHeight: "24px",
                cursor: "pointer",
                fontSize: "var(--text-sm)",
                color: "var(--text-secondary)",
              }}
            >
              <input
                type="checkbox"
                checked={autoTrace}
                onChange={(e) => setAutoTrace(e.target.checked)}
              />
              Open trace dialog after import
            </label>
          </div>
          {/* The warning is for line layers and the tip for fill layers. They
              share one place, so choosing a layer never moves the buttons. */}
          <div
            style={{
              // A row of its own above the buttons.
              flex: "0 0 100%",
              display: "grid",
              gridTemplateColumns: "minmax(0, 1fr)",
            }}
          >
            <div
              role="status"
              style={{
                ...warningBox,
                gridArea: "1 / 1",
                visibility: layerOff || onLineLayer ? "visible" : "hidden",
                // Two lines, whichever of the two messages it holds.
                lineHeight: "15px",
                minHeight: "48px",
              }}
            >
              {layerOff
                ? "This layer is switched off, so the picture won't burn."
                : "Kerf burns the whole picture at this layer's power. Engrave is the usual choice."}
            </div>
            <div
              style={{
                gridArea: "1 / 1",
                visibility: showTraceTip ? "visible" : "hidden",
                display: "flex",
                alignItems: "flex-start",
                gap: "8px",
                fontSize: "11px",
                color: "var(--text-secondary)",
                padding: "8px 10px",
                background: "var(--accent-bg)",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--accent-border)",
              }}
            >
              <span style={{ flex: 1 }}>
                Trace turns text and logos into lines. For a photo, untick the trace box above.
              </span>
              <button
                type="button"
                onClick={dismissTip}
                aria-label="Dismiss tip"
                style={{
                  flexShrink: 0,
                  background: "none",
                  border: "none",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  fontSize: "13px",
                  width: "24px",
                  height: "24px",
                  padding: 0,
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: "none",
              border: "1px solid var(--border)",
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
            onClick={handleImport}
            disabled={badDpi}
            style={{
              background: badDpi ? "var(--bg-input)" : "var(--accent-strong)",
              border: "none",
              color: badDpi ? "var(--text-muted)" : "#fff",
              padding: "6px 16px",
              borderRadius: "var(--radius-sm)",
              cursor: badDpi ? "default" : "pointer",
              fontSize: "13px",
            }}
          >
            Import
          </button>
        </div>
        <SkipRest />
      </div>
    </>
  );
}
