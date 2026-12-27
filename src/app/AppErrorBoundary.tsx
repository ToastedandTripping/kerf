import { Component, useState } from "react";
import type { ReactNode, ErrorInfo } from "react";
import { useStore } from "./store";
import { operatorStop } from "../lib/machine/operatorStop";

const CRASH_STOP_INSTRUCTION = "Press STOP, then press the machine's emergency stop button.";
const CRASH_STOP_DISCONNECTED =
  "Kerf isn't connected to the machine, so STOP can't act. Press the machine's emergency stop button.";
const CRASH_STOP_LINE =
  "If a job was running, it may still be running. STOP sends a controller reset (keyboard: Ctrl+., ⌘. or Shift+Esc). This screen can't show whether the stop was confirmed.";
/** Says the button was pressed, and nothing about what the press achieved. */
const CRASH_STOP_PRESSED = "STOP pressed. Now press the machine's emergency stop button.";

/**
 * The crash screen replaces the whole tree, job bar included, while the job loop keeps running
 * outside React. This is the STOP that stays on screen then. It leans on nothing but the store,
 * the shared stop and literal colours, so what crashed the app cannot take it down too.
 */
function CrashScreenStop() {
  const machineConnected = useStore((s) => s.machineConnected);
  const [pressed, setPressed] = useState(false);
  return (
    <div style={{ margin: "0 0 32px" }}>
      <button
        type="button"
        data-crash-stop
        data-stop-control
        onClick={() => {
          void operatorStop();
          setPressed(true);
        }}
        disabled={!machineConnected}
        style={{
          display: "block",
          width: "320px",
          height: "72px",
          padding: 0,
          fontSize: "24px",
          fontWeight: 700,
          background: "var(--danger-strong, #c62828)",
          border: "1px solid #f26b6b",
          borderRadius: "4px",
          color: "#fff",
          cursor: machineConnected ? "pointer" : "not-allowed",
          opacity: machineConnected ? 1 : 0.4,
        }}
      >
        STOP
      </button>
      {/* Two lines tall with either sentence, so a change of connection moves nothing. */}
      <p
        style={{
          color: "#e8e8e8",
          margin: "16px 0 0",
          maxWidth: "560px",
          minHeight: "52px",
          fontSize: "18px",
          fontWeight: 600,
          lineHeight: "26px",
        }}
      >
        {machineConnected ? CRASH_STOP_INSTRUCTION : CRASH_STOP_DISCONNECTED}
      </p>
      <p
        style={{
          color: "#bdbdbd",
          margin: "8px 0 0",
          maxWidth: "560px",
          fontSize: "13px",
          lineHeight: "20px",
        }}
      >
        {CRASH_STOP_LINE}
      </p>
      {/* Always mounted, so the press is announced and nothing below it moves. */}
      <p
        role="status"
        data-testid="crash-stop-pressed"
        style={{
          color: "#e8e8e8",
          margin: "8px 0 0",
          minHeight: "26px",
          fontSize: "18px",
          fontWeight: 600,
          lineHeight: "26px",
        }}
      >
        {pressed ? CRASH_STOP_PRESSED : ""}
      </p>
    </div>
  );
}

/** `crashed` is its own flag: anything can be thrown, null and undefined included, and the
 *  crash screen and its STOP must show for all of it. */
interface CrashState {
  crashed: boolean;
  error: unknown;
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, CrashState> {
  state: CrashState = { crashed: false, error: null };
  static getDerivedStateFromError(error: unknown): CrashState {
    return { crashed: true, error };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("App crashed:", error, info);
  }
  render() {
    if (this.state.crashed) {
      const { error } = this.state;
      const message = error instanceof Error ? error.message : `Thrown: ${String(error)}`;
      const stack = error instanceof Error ? error.stack : "";
      return (
        <div
          style={{
            padding: "40px",
            fontFamily: "system-ui",
            background: "#1a1a1a",
            color: "#e8e8e8",
            height: "100vh",
            overflow: "auto",
          }}
        >
          <CrashScreenStop />
          <h2 style={{ color: "#e8e8e8", margin: "0 0 12px", fontSize: "14px", fontWeight: 600 }}>
            Kerf crashed
          </h2>
          <p style={{ color: "#aaa", margin: "0 0 16px" }}>
            The error below will help diagnose the issue. Press Cmd+Option+I for the full console.
          </p>
          <pre
            style={{
              background: "#111",
              padding: "16px",
              borderRadius: "8px",
              fontSize: "13px",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              // Grey: STOP is the only red on this screen.
              color: "#bdbdbd",
              maxHeight: "300px",
              overflow: "auto",
            }}
          >
            {message}
            {"\n\n"}
            {stack}
          </pre>
          <button
            onClick={() => this.setState({ crashed: false, error: null })}
            style={{
              marginTop: "16px",
              padding: "8px 20px",
              fontSize: "13px",
              background: "#2b6cb0",
              border: "none",
              borderRadius: "4px",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
