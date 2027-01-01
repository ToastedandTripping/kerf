import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import QRCode from "qrcode";
import { useStore, generateId } from "../../app/store";
import type { DesignObject, Layer } from "../../app/types";
import { describeLayer } from "../../lib/fileOps/importLayers";
import { PREVIEW_PAPER } from "../../lib/fileOps/importPreview";
import { buildGroupObject } from "../../lib/geometry";
import { useEscapeClose } from "../../lib/hooks/useEscapeClose";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";
import { NumberField } from "../ui/NumberField";
import { releaseStartHold, takeStartHold } from "../ui/startHold";

interface Props {
  open: boolean;
  onClose: () => void;
}

type QrMode = "text" | "url" | "wifi";

/** These characters end or split a field of a Wi-Fi code unless a backslash precedes them. */
const escapeWifi = (field: string) => field.replace(/[\\;,:"]/g, "\\$&");

/** Why a code on this layer would not burn as squares, or null. The generator
 *  skips a layer that is hidden or has its output off, whatever its mode. */
function layerWarning(layer: Layer): string | null {
  if (layer.output === false)
    return `${layer.name} has its output off, so the code won't burn. Turn its output on first.`;
  if (!layer.visible) return `${layer.name} is hidden, so the code won't burn. Show it first.`;
  if (layer.mode === "line")
    return `${layer.name} only draws outlines, so the squares won't be filled in. Choose a fill layer first.`;
  return null;
}

const warningBox: React.CSSProperties = {
  margin: "8px 0 16px",
  padding: "8px 10px",
  background: "var(--warning-bg)",
  border: "1px solid var(--warning-border)",
  borderRadius: "var(--radius-sm)",
  fontSize: "var(--text-xs)",
  color: "var(--text-primary)",
  overflowWrap: "anywhere",
};

export function QrCodeDialog({ open, onClose }: Props) {
  const [mode, setMode] = useState<QrMode>("text");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("https://");
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPass, setWifiPass] = useState("");
  const [wifiEncryption, setWifiEncryption] = useState<"WPA" | "WEP" | "nopass">("WPA");
  const [size, setSize] = useState(30); // mm
  const [errorLevel, setErrorLevel] = useState<"L" | "M" | "Q" | "H">("M");
  // The code goes on the active layer, so its mode and numbers decide what burns.
  const layers = useStore((s) => s.layers);
  const activeLayerIndex = useStore((s) => s.activeLayerIndex);
  const layer = layers.find((l) => l.index === activeLayerIndex);
  const warning = layer ? layerWarning(layer) : null;
  const previewRef = useRef<HTMLCanvasElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const edited = useRef(false);

  useEscapeClose(open, onClose);
  useFocusTrap(dialogRef, open);

  // A hold made by the Size box goes with the window, or it would stop START.
  // With nothing edited in here, a hold still pending belongs to a box outside.
  useLayoutEffect(() => {
    if (!open) return;
    edited.current = false;
    return () => {
      if (edited.current) releaseStartHold();
    };
  }, [open]);

  const content =
    mode === "text"
      ? text
      : mode === "url"
        ? url
        : `WIFI:T:${wifiEncryption};S:${escapeWifi(wifiSsid)};P:${escapeWifi(wifiPass)};;`;

  // Null when there is nothing to encode, or more than a code can hold at this error level.
  const qr = useMemo(() => {
    if (!open || !content) return null;
    try {
      return QRCode.create(content, { errorCorrectionLevel: errorLevel });
    } catch {
      return null;
    }
  }, [open, content, errorLevel]);
  const tooLong = content !== "" && qr === null;

  useEffect(() => {
    if (!previewRef.current || !qr) return;
    QRCode.toCanvas(previewRef.current, content, {
      width: 150,
      margin: 1,
      errorCorrectionLevel: errorLevel,
      color: { dark: "#000000", light: PREVIEW_PAPER },
    }).catch(() => {});
  }, [qr, content, errorLevel]);

  if (!open) return null;

  function handleGenerate(e: React.MouseEvent) {
    // A Size entry thrown away on this press holds it back once. The window
    // stays open and the reason shows beside the box.
    if (takeStartHold(e.detail, "Generate")) return;
    if (!qr) return;

    const modules = qr.modules;
    const moduleCount = modules.size;
    const moduleSize = size / moduleCount; // mm per module

    const store = useStore.getState();

    // One rectangle for each filled module run (run-length encoding for efficiency), all in one
    // group so that a drag moves the whole code.
    store.withUndo("qr-code", () => {
      const runs: DesignObject[] = [];
      for (let row = 0; row < moduleCount; row++) {
        let colStart = -1;
        for (let col = 0; col <= moduleCount; col++) {
          const filled = col < moduleCount && modules.get(row, col);
          if (filled && colStart === -1) {
            colStart = col;
          } else if (!filled && colStart !== -1) {
            // Create rect for this run
            const x = colStart * moduleSize;
            const y = row * moduleSize;
            const w = (col - colStart) * moduleSize;
            const h = moduleSize;

            runs.push({
              id: generateId(),
              type: "rectangle",
              name: `QR module`,
              transform: {
                x: 10 + x,
                y: 10 + y,
                width: w,
                height: h,
                rotation: 0,
                scaleX: 1,
                scaleY: 1,
              },
              layerIndex: store.activeLayerIndex,
              visible: true,
              locked: false,
              fill: null,
              stroke: store.layers[store.activeLayerIndex].color,
              strokeWidth: 0.1,
              opacity: 1,
            });
            colStart = -1;
          }
        }
      }
      const group = buildGroupObject(runs, generateId(), "QR code", store.activeLayerIndex);
      store.addObject(group);
      store.setSelectedIds([group.id]);
    });

    onClose();
  }

  const inputStyle: React.CSSProperties = {
    width: "100%",
    background: "var(--bg-input)",
    border: "1px solid var(--border)",
    color: "var(--text-primary)",
    padding: "6px 10px",
    borderRadius: "var(--radius-sm)",
    fontSize: "13px",
  };

  const chipStyle = (active: boolean): React.CSSProperties => ({
    background: active ? "var(--accent-strong)" : "var(--bg-input)",
    border: "1px solid " + (active ? "var(--accent-strong)" : "var(--border)"),
    color: active ? "#fff" : "var(--text-secondary)",
    padding: "4px 12px",
    borderRadius: "var(--radius-sm)",
    cursor: "pointer",
    fontSize: "12px",
  });

  return (
    <>
      <div
        onClick={onClose}
        style={{
          position: "fixed",
          inset: 0,
          background: "rgba(0,0,0,0.5)",
          zIndex: 9999,
        }}
      />
      <div
        ref={dialogRef}
        onChange={() => {
          edited.current = true;
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-code-dialog-title"
        style={{
          position: "fixed",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          width: "420px",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-lg)",
          boxShadow: "var(--shadow-modal)",
          zIndex: 10000,
          padding: "20px",
        }}
      >
        <div
          id="qr-code-dialog-title"
          style={{
            fontSize: "14px",
            fontWeight: 600,
            color: "var(--text-primary)",
            marginBottom: "16px",
          }}
        >
          Generate QR Code
        </div>

        {/* Mode selector */}
        <div style={{ display: "flex", gap: "6px", marginBottom: "12px" }}>
          <button
            aria-pressed={mode === "text"}
            style={chipStyle(mode === "text")}
            onClick={() => setMode("text")}
          >
            Text
          </button>
          <button
            aria-pressed={mode === "url"}
            style={chipStyle(mode === "url")}
            onClick={() => setMode("url")}
          >
            URL
          </button>
          <button
            aria-pressed={mode === "wifi"}
            style={chipStyle(mode === "wifi")}
            onClick={() => setMode("wifi")}
          >
            WiFi
          </button>
        </div>

        {/* Content inputs */}
        {mode === "text" && (
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Enter text..."
            style={inputStyle}
          />
        )}
        {mode === "url" && (
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com"
            style={inputStyle}
          />
        )}
        {mode === "wifi" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <input
              value={wifiSsid}
              onChange={(e) => setWifiSsid(e.target.value)}
              placeholder="Network name (SSID)"
              style={inputStyle}
            />
            <input
              value={wifiPass}
              onChange={(e) => setWifiPass(e.target.value)}
              placeholder="Password"
              type="password"
              style={inputStyle}
            />
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                aria-pressed={wifiEncryption === "WPA"}
                style={chipStyle(wifiEncryption === "WPA")}
                onClick={() => setWifiEncryption("WPA")}
              >
                WPA
              </button>
              <button
                aria-pressed={wifiEncryption === "WEP"}
                style={chipStyle(wifiEncryption === "WEP")}
                onClick={() => setWifiEncryption("WEP")}
              >
                WEP
              </button>
              <button
                aria-pressed={wifiEncryption === "nopass"}
                style={chipStyle(wifiEncryption === "nopass")}
                onClick={() => setWifiEncryption("nopass")}
              >
                None
              </button>
            </div>
          </div>
        )}

        {/* Settings row */}
        <div
          style={{
            display: "flex",
            // The two together come within a few pixels of the window's width.
            flexWrap: "wrap",
            gap: "8px 16px",
            marginTop: "12px",
            alignItems: "center",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Size:</span>
            <NumberField
              label="Size in mm"
              value={size}
              refuse={(n) => n <= 0}
              onCommit={setSize}
              width={50}
              sends
            />
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>mm</span>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              Damage it can survive:
            </span>
            <select
              value={errorLevel}
              onChange={(e) => setErrorLevel(e.target.value as "L" | "M" | "Q" | "H")}
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border)",
                color: "var(--text-primary)",
                padding: "4px 8px",
                borderRadius: "var(--radius-sm)",
                fontSize: "12px",
              }}
            >
              <option value="L">Low (7%)</option>
              <option value="M">Medium (15%)</option>
              <option value="Q">Quartile (25%)</option>
              <option value="H">High (30%)</option>
            </select>
          </label>
        </div>

        {/* Preview */}
        <div style={{ display: "flex", justifyContent: "center", margin: "16px 0 8px" }}>
          <canvas
            ref={previewRef}
            style={{ borderRadius: "var(--radius-sm)", visibility: qr ? "visible" : "hidden" }}
          />
        </div>
        {/* Always present, so that screen readers hear it arrive. */}
        <div role="status" style={{ fontSize: "var(--text-sm)", color: "var(--danger-text)" }}>
          {tooLong &&
            (errorLevel === "L"
              ? "This is too long for a QR code. Shorten it."
              : 'This is too long for a QR code. Shorten it or pick a lower "Damage it can survive".')}
        </div>
        {layer &&
          (warning ? (
            <div role="status" style={warningBox}>
              {warning}
            </div>
          ) : (
            <div
              style={{
                fontSize: "var(--text-xs)",
                color: "var(--text-secondary)",
                margin: "8px 0 16px",
                overflowWrap: "anywhere",
              }}
            >
              This burns on {describeLayer(layer)}. Use a light material that marks dark, and leave
              clear space around the code.
            </div>
          ))}

        {/* Buttons */}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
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
            Cancel
          </button>
          {/* data-start-job: a number box holds back a press on this button too. */}
          <button
            data-start-job
            onClick={handleGenerate}
            disabled={!qr}
            style={{
              background: qr ? "var(--accent-strong)" : "var(--bg-input)",
              border: "none",
              color: qr ? "#fff" : "var(--text-muted)",
              padding: "6px 16px",
              borderRadius: "var(--radius-sm)",
              cursor: qr ? "pointer" : "default",
              fontSize: "13px",
            }}
          >
            Generate
          </button>
        </div>
      </div>
    </>
  );
}
