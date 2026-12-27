import { useRef, useLayoutEffect, useState } from "react";
import { useStore } from "../../app/store";
import { machineConnection } from "../../lib/machine/connection";
import { isModalOpen } from "../../lib/openModal";

/** The app blocks text selection under #root and the log turns it back on.
 *  WebKit only reads the prefixed property. */
export const CONSOLE_TEXT_SELECT = { userSelect: "text", WebkitUserSelect: "text" } as const;

const LINE_PREFIXES: Record<string, string> = {
  sent: ">>> ",
  received: "<<< ",
  info: "[i] ",
  error: "[!] ",
  warning: "[!] ",
};

// Rows are keyed by line object. At the store's cap every line changes position
// on each new one, and keys by position would rewrite the text under a selection.
const lineKeys = new WeakMap<object, number>();
let nextLineKey = 0;
function lineKey(line: object): number {
  let key = lineKeys.get(line);
  if (key === undefined) {
    key = nextLineKey++;
    lineKeys.set(line, key);
  }
  return key;
}

/** The keys the app still gets from inside the log: both Stop chords, the
 *  command palette, Save and the shortcut sheet. */
function reachesApp(e: React.KeyboardEvent): boolean {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && (key === "." || key === "k" || key === "s")) return true;
  if (e.shiftKey && key === "escape") return true;
  return key === "?" || (e.shiftKey && key === "/");
}

export function Console() {
  const consoleLines = useStore((s) => s.consoleLines);
  const clearConsole = useStore((s) => s.clearConsole);
  const showConsole = useStore((s) => s.showConsole);
  const consoleReveal = useStore((s) => s.consoleReveal);
  const machineConnected = useStore((s) => s.machineConnected);
  const jobRunning = useStore((s) => s.jobRunning);

  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [copyNote, setCopyNote] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);

  // A log that was just opened, or that was asked to be read, starts at the newest line.
  useLayoutEffect(() => {
    atBottomRef.current = true;
  }, [showConsole, consoleReveal]);

  // Follow new lines, but leave a reader who scrolled up where they are. This is
  // a layout effect so no scroll event can see new rows that are not yet followed.
  // An emptied log follows again: clearing it from the top moves nothing, so no
  // scroll event would say so.
  useLayoutEffect(() => {
    if (consoleLines.length === 0) atBottomRef.current = true;
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [consoleLines, showConsole, consoleReveal]);

  if (!showConsole) return null;

  async function handleSend() {
    const cmd = input.trim();
    if (!cmd) return;

    setHistory((h) => [...h, cmd]);
    setHistoryIndex(-1);
    setInput("");

    if (machineConnected) {
      // Send via real serial connection
      await machineConnection.send(cmd);
    } else {
      // Offline mode: log the command but note no connection
      useStore.getState().addConsoleLine(cmd, "sent");
      useStore.getState().addConsoleLine("Not connected to machine", "error");
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!jobRunning) handleSend();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length > 0) {
        const newIndex = historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(newIndex);
        setInput(history[newIndex]);
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIndex >= 0) {
        const newIndex = historyIndex + 1;
        if (newIndex >= history.length) {
          setHistoryIndex(-1);
          setInput("");
        } else {
          setHistoryIndex(newIndex);
          setInput(history[newIndex]);
        }
      }
    }
  }

  function selectLog() {
    if (scrollRef.current) window.getSelection()?.selectAllChildren(scrollRef.current);
  }

  // A key pressed in the log never reaches the artwork. The browser's own action
  // is left alone, so arrows scroll, Tab moves on and Ctrl+C copies.
  function handleLogKeyDown(e: React.KeyboardEvent) {
    if (reachesApp(e)) return;
    // An open dialog owns the keyboard even while focus is still here: the app's
    // handler keeps Tab inside it and leaves the artwork alone.
    if (isModalOpen()) return;
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      selectLog();
    }
  }

  async function handleCopyAll() {
    setCopyNote("");
    const text = consoleLines.map((line) => LINE_PREFIXES[line.type] + line.text).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopyNote("Copied");
    } catch {
      // Focus the log first: Ctrl+C on the button would copy shapes, not text.
      scrollRef.current?.focus();
      selectLog();
      const mac = /Mac/.test(navigator.platform);
      setCopyNote(`Press ${mac ? "Cmd" : "Ctrl"}+C to copy`);
    }
  }

  const lineColors: Record<string, string> = {
    sent: "var(--accent)",
    received: "var(--success)",
    info: "var(--text-secondary)",
    error: "var(--danger)",
    warning: "var(--accent-warm)",
  };

  return (
    <div
      style={{
        height: "180px",
        borderTop: "1px solid var(--border)",
        background: "var(--bg-panel)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 8px",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <span
          style={{
            fontSize: "10px",
            fontWeight: 600,
            color: "var(--text-secondary)",
            textTransform: "uppercase",
          }}
        >
          G-code Console
        </span>
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          <span
            style={{
              fontSize: "9px",
              color: machineConnected ? "var(--success)" : "var(--text-muted)",
            }}
          >
            {machineConnected ? "LIVE" : "OFFLINE"}
          </span>
          <span
            role="status"
            style={{ fontSize: "var(--text-xs)", color: "var(--text-secondary)" }}
          >
            {copyNote}
          </span>
          <button
            onClick={handleCopyAll}
            disabled={consoleLines.length === 0}
            style={{
              minWidth: "24px",
              minHeight: "24px",
              background: "none",
              border: "none",
              color: consoleLines.length === 0 ? "var(--text-disabled)" : "var(--text-secondary)",
              fontSize: "var(--text-xs)",
              cursor: consoleLines.length === 0 ? "default" : "pointer",
            }}
          >
            Copy all
          </button>
          <button
            onClick={() => {
              clearConsole();
              setCopyNote("");
            }}
            style={{
              background: "none",
              border: "none",
              color: "var(--text-muted)",
              fontSize: "10px",
              cursor: "pointer",
            }}
          >
            Clear
          </button>
        </div>
      </div>

      {/* Output */}
      <div
        ref={scrollRef}
        role="log"
        aria-label="Console messages"
        tabIndex={0}
        onKeyDown={handleLogKeyDown}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
        }}
        style={{
          ...CONSOLE_TEXT_SELECT,
          outlineOffset: "-2px",
          flex: 1,
          overflow: "auto",
          padding: "4px 8px",
          fontFamily: "var(--font-mono)",
          fontSize: "11px",
          lineHeight: "1.5",
        }}
      >
        {consoleLines.length === 0 && (
          <div style={{ color: "var(--text-muted)", fontStyle: "italic" }}>
            Type G-code commands or use machine controls above...
          </div>
        )}
        {consoleLines.map((line) => (
          <div key={lineKey(line)} style={{ color: lineColors[line.type] }}>
            <span style={{ opacity: 0.5 }}>{LINE_PREFIXES[line.type]}</span>
            {line.text}
          </div>
        ))}
      </div>

      {/* Input */}
      <div
        style={{
          display: "flex",
          borderTop: "1px solid var(--border)",
        }}
      >
        <span
          style={{
            padding: "4px 6px",
            color: "var(--accent)",
            fontFamily: "var(--font-mono)",
            fontSize: "12px",
            fontWeight: 600,
          }}
        >
          &gt;
        </span>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value.toUpperCase())}
          onKeyDown={handleKeyDown}
          placeholder={jobRunning ? "Cannot send during active job" : "Enter G-code command..."}
          disabled={jobRunning}
          style={{
            flex: 1,
            background: "transparent",
            border: "none",
            color: jobRunning ? "var(--text-muted)" : "var(--text-primary)",
            fontFamily: "var(--font-mono)",
            fontSize: "12px",
            padding: "4px 0",
          }}
        />
        <button
          onClick={handleSend}
          disabled={jobRunning || !input.trim()}
          title={jobRunning ? "Cannot send during active job" : "Send command"}
          style={{
            padding: "2px 8px",
            background: "none",
            border: "none",
            color: jobRunning ? "var(--text-muted)" : "var(--accent)",
            fontSize: "10px",
            cursor: jobRunning || !input.trim() ? "not-allowed" : "pointer",
            opacity: jobRunning || !input.trim() ? 0.4 : 1,
            fontWeight: 600,
          }}
        >
          Send
        </button>
      </div>
    </div>
  );
}
