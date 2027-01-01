import { useSyncExternalStore } from "react";
import type { CSSProperties } from "react";
import { useStore } from "../../app/store";
import { subscribeCursorPosition, getCursorPosition } from "../../app/store";
import {
  MACHINE_STATE_COLORS,
  MACHINE_STATE_LABELS,
  displayMachineState,
} from "../../lib/machine/machineStateDisplay";
import { getActiveSession } from "../../lib/machine/jobSession";
import { getHomingNotice, subscribeHomingNotice } from "../../lib/machine/homeBeforeJob";
import { statusBarTone } from "./statusBarTone";

const BUTTON_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "4px",
  minWidth: "24px",
  minHeight: "24px",
  padding: "0 6px",
  // Opaque, so text and edges keep their contrast on a tinted bar.
  backgroundColor: "var(--bg-panel)",
  border: "1px solid var(--border-control)",
  borderRadius: "var(--radius-sm)",
  color: "var(--text-secondary)",
  fontSize: "var(--text-xs)",
  fontWeight: 600,
  whiteSpace: "nowrap",
  cursor: "pointer",
};

export function StatusBar() {
  // P4: Cursor position via useSyncExternalStore (removed from Zustand)
  const cursorPosition = useSyncExternalStore(subscribeCursorPosition, getCursorPosition);
  const camera = useStore((s) => s.camera);
  const objectCount = useStore((s) => s.objects.length);
  const selectedCount = useStore((s) => s.selectedIds.length);
  const gridVisible = useStore((s) => s.gridVisible);
  const snapToGrid = useStore((s) => s.snapToGrid);
  const machineState = useStore((s) => s.machineState);
  const machineConnected = useStore((s) => s.machineConnected);
  const statusStale = useStore((s) => s.statusStale);
  const jobRunning = useStore((s) => s.jobRunning);
  const statusAwaited = useStore((s) => s.statusAwaited);
  const statusMessage = useStore((s) => s.statusMessage);
  const showConsole = useStore((s) => s.showConsole);
  const setShowConsole = useStore((s) => s.setShowConsole);
  const homingNotice = useSyncExternalStore(subscribeHomingNotice, getHomingNotice);
  // S3 (Jen C3): a stale status never shows a green "Ready".
  const shownState = displayMachineState(
    machineState,
    machineConnected,
    statusStale,
    jobRunning,
    statusAwaited,
    // Every door takes its session before it raises jobRunning.
    getActiveSession()?.label,
    homingNotice !== null
  );

  return (
    <div
      style={{
        height: "var(--statusbar-height)",
        display: "flex",
        alignItems: "center",
        backgroundColor: statusBarTone(shownState, machineConnected) ?? "var(--bg-panel)",
        borderTop: "1px solid var(--border)",
        padding: "0 12px",
        fontSize: "var(--text-xs)",
        color: "var(--text-secondary)",
        whiteSpace: "nowrap",
        gap: "12px",
      }}
    >
      <div style={{ display: "flex", flexShrink: 0, gap: "12px", alignItems: "center" }}>
        {/* Machine status — aria-live so screen readers announce state transitions */}
        <span
          aria-live="polite"
          aria-atomic="true"
          style={{ display: "flex", alignItems: "center", gap: "4px" }}
        >
          <span
            style={{
              width: "6px",
              height: "6px",
              borderRadius: "50%",
              background: MACHINE_STATE_COLORS[shownState] ?? "var(--text-muted)",
              opacity: shownState === "stale" ? 0.4 : 1,
            }}
            aria-hidden="true"
          />
          <span
            style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--text-primary)" }}
          >
            {MACHINE_STATE_LABELS[shownState] ?? shownState}
          </span>
        </span>

        <Divider />

        <span>
          {objectCount} obj{objectCount !== 1 ? "s" : ""}
          {selectedCount > 0 && ` / ${selectedCount} sel`}
        </span>
        <DotToggle
          label="Grid"
          on={gridVisible}
          onClick={() => useStore.getState().setGridVisible(!gridVisible)}
        />
        <DotToggle
          label="Snap"
          on={snapToGrid}
          onClick={() => useStore.getState().setSnapToGrid(!snapToGrid)}
        />

        {/* Console toggle */}
        <button
          onClick={() => setShowConsole(!showConsole)}
          aria-pressed={showConsole}
          style={{
            ...BUTTON_STYLE,
            ...(showConsole && {
              backgroundImage: "linear-gradient(var(--accent-bg), var(--accent-bg))",
              border: "1px solid var(--accent-border)",
              boxShadow: "inset 0 0 0 1px var(--accent)",
              color: "var(--accent-text)",
            }),
          }}
        >
          Console
        </button>
      </div>

      {/* Transient status message. The live region is always in the page, so a
          screen reader hears text that arrives in it. It is as wide as its text,
          or whatever room is free when empty. */}
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        style={{ flex: "1 1 auto", minWidth: 0 }}
      >
        {statusMessage && (
          <span
            title={statusMessage}
            style={{
              display: "block",
              color: "var(--text-primary)",
              fontWeight: 500,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {statusMessage}
          </span>
        )}
      </span>

      {/* Short of room, the readouts give way before the message does: this
          group takes all but a rounding's worth of the shortfall, down to its two
          buttons, which come first. The padding leaves room for focus rings. */}
      <div
        style={{
          display: "flex",
          flex: "0 100000 auto",
          minWidth: "78px",
          overflow: "hidden",
          padding: "4px",
          margin: "0 -4px",
          gap: "8px",
          alignItems: "center",
        }}
      >
        <ZoomButton
          label="Fit"
          name="Fit drawing to window"
          onClick={() => useStore.getState().zoomToFitAll()}
        />
        <ZoomButton
          label="1:1"
          name="1:1 zoom"
          onClick={() => useStore.getState().setCamera({ zoom: 1 })}
        />
        <span style={{ minWidth: "44px", textAlign: "right" }}>
          {Math.round(camera.zoom * 100)}%
        </span>
        <Divider />
        <span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--text-xs)" }}>
          X: {cursorPosition.x.toFixed(1)} &nbsp; Y: {cursorPosition.y.toFixed(1)} mm
        </span>
        <Divider />
        <span>? shortcuts</span>
      </div>
    </div>
  );
}

/** A drawn rule rather than a "|" character, which a screen reader would read. */
function Divider() {
  return (
    <span
      aria-hidden="true"
      style={{ width: "1px", height: "14px", flexShrink: 0, background: "var(--border)" }}
    />
  );
}

function ZoomButton(props: { label: string; name: string; onClick: () => void }) {
  const { label, name, onClick } = props;
  return (
    <button
      onClick={onClick}
      aria-label={name}
      title={name}
      style={{ ...BUTTON_STYLE, flexShrink: 0 }}
    >
      {label}
    </button>
  );
}

/** On is a filled dot and off is a ring, so the two differ by shape. */
function DotToggle({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-pressed={on} style={BUTTON_STYLE}>
      <span
        aria-hidden="true"
        style={{
          width: "6px",
          height: "6px",
          borderRadius: "50%",
          background: on ? "var(--text-secondary)" : "transparent",
          border: on ? "none" : "1px solid var(--text-secondary)",
        }}
      />
      {label}
    </button>
  );
}
