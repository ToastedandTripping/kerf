/**
 * The question asked when Kerf is closed while a job runs: a strip under the menu bar.
 *
 * It has no backdrop and is not modal, so STOP, the Stop keys and the canvas keep working. It is
 * drawn above every dialog and below STOP. Only this strip tells native that the question can be
 * answered, and only once it has been painted with nothing over its buttons.
 */
import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../app/store";
import { announce } from "../../lib/a11y/announce";
import {
  closeAnyway,
  dismissCloseQuestion,
  getCloseView,
  stopAndClose,
  subscribeCloseView,
} from "../../lib/closeGuard";
import type { CloseView } from "../../lib/closeGuard";

const ASK = "A job is running. Stop it and close Kerf?";
const UNSAVED = "Changes from the last minute may be lost.";
const STOPPING = "Stopping. Kerf closes when the machine confirms the stop.";
const UNCONFIRMED =
  "Kerf couldn't confirm the stop. Press the machine's emergency stop, then close.";

const BUTTON: CSSProperties = {
  minHeight: "28px",
  padding: "4px 12px",
  border: "1px solid var(--border-control)",
  borderRadius: "var(--radius-sm)",
  background: "var(--bg-panel)",
  color: "var(--text-primary)",
  fontFamily: "inherit",
  fontSize: "var(--text-sm)",
  fontWeight: 600,
  whiteSpace: "nowrap",
  cursor: "pointer",
};

/** The answer that stops nothing and closes nothing. */
const SAFE_BUTTON: CSSProperties = {
  ...BUTTON,
  background: "var(--accent-strong)",
  borderColor: "var(--accent-strong)",
  color: "#fff",
};

/** A press in the middle of each of the strip's buttons would reach that button. */
function reachable(strip: HTMLElement): boolean {
  const buttons = [...strip.querySelectorAll("button")];
  return (buttons.length > 0 ? buttons : [strip]).every((el) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && el.contains(hit);
  });
}

async function tellShown(): Promise<void> {
  try {
    await invoke("close_question_shown");
  } catch (e) {
    console.warn("[close] could not say that the question is showing:", e);
  }
}

export function CloseQuestion() {
  const view = useSyncExternalStore(subscribeCloseView, getCloseView);
  return view && <Strip view={view} />;
}

function Strip({ view }: { view: CloseView }) {
  const { phase, request } = view;
  const isDirty = useStore((s) => s.isDirty);
  const textId = useId();
  const stripRef = useRef<HTMLDivElement>(null);
  const safeRef = useRef<HTMLButtonElement>(null);
  /** The last request native has been told about. */
  const toldRef = useRef(0);

  // Before the focus effect below, so it sees where focus was.
  useEffect(() => {
    const before = document.activeElement;
    return () => {
      const active = document.activeElement;
      if (active !== null && active !== document.body) return;
      // Never onto a button that moves the head: Space or Enter there would press it.
      if (before instanceof HTMLElement && before.isConnected && !before.matches("[data-motion]")) {
        before.focus();
      }
    };
  }, []);

  useEffect(() => {
    (safeRef.current ?? stripRef.current)?.focus();
  }, [phase, request]);

  // The second frame starts after the first one has been painted. A hidden page gets neither.
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!stripRef.current || !reachable(stripRef.current)) return;
        toldRef.current = request;
        void tellShown();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [request]);

  // The question itself is read out as focus enters the strip. These two arrive inside it.
  useEffect(() => {
    if (phase === "stopping") announce(STOPPING, { now: true });
    if (phase === "unconfirmed") announce(UNCONFIRMED, { now: true });
  }, [phase]);

  /** Keep Running and Stay. An answer given before the reply went out is the reply: without it
   *  native would take the question for one nobody saw, and the next press would close. */
  function dismiss() {
    if (toldRef.current !== request) void tellShown();
    dismissCloseQuestion();
  }

  /**
   * These four stay out of the global shortcuts and of an open dialog's own keys, which listen on
   * the window. Every other key passes. The Stop keys are heard before this and are never touched.
   */
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (e.shiftKey) return;
      e.stopPropagation();
      if (phase !== "stopping") dismiss();
    } else if (e.key === "Tab" || e.key === "Enter" || e.key === " ") {
      e.stopPropagation();
    }
  }

  return (
    <div
      ref={stripRef}
      role="alertdialog"
      aria-labelledby={textId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      style={{
        position: "relative",
        zIndex: 100000,
        flexShrink: 0,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "8px 12px",
        minHeight: "44px",
        padding: "7px 12px",
        background: "var(--bg-elevated)",
        borderBottom: "2px solid var(--warning)",
        color: "var(--text-primary)",
        fontSize: "var(--text-md)",
        lineHeight: 1.4,
      }}
    >
      <span id={textId}>
        {phase === "ask" && (isDirty ? `${ASK} ${UNSAVED}` : ASK)}
        {phase === "stopping" && STOPPING}
        {phase === "unconfirmed" && UNCONFIRMED}
      </span>
      {/* Each phase has its own buttons, never the last one's with new words: the second click of a
          double click counts only on the button the first one was on. */}
      {phase === "ask" && (
        <span key="ask" style={{ display: "flex", gap: "8px" }}>
          <button type="button" style={BUTTON} onClick={() => void stopAndClose()}>
            Stop and Close
          </button>
          <button ref={safeRef} type="button" style={SAFE_BUTTON} onClick={dismiss}>
            Keep Running
          </button>
        </span>
      )}
      {phase === "unconfirmed" && (
        <span key="unconfirmed" style={{ display: "flex", gap: "8px" }}>
          <button type="button" style={BUTTON} onClick={() => void closeAnyway()}>
            Close Anyway
          </button>
          <button ref={safeRef} type="button" style={SAFE_BUTTON} onClick={dismiss}>
            Stay
          </button>
        </span>
      )}
    </div>
  );
}
