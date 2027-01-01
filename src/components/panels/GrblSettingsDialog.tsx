import { useState, useEffect, useRef } from "react";
import {
  isGrblSettingsWrite,
  linkToken,
  machineConnection,
  PERMIT_REFUSED_PREFIX,
} from "../../lib/machine/connection";
import { inFlightEmpty } from "../../lib/machine/activityLedger";
import { isStatusEligible } from "../../lib/machine/machineStatus";
import { useStore } from "../../app/store";
import { useEscapeClose } from "../../lib/hooks/useEscapeClose";
import { useFocusTrap } from "../../lib/hooks/useFocusTrap";

// Standard GRBL setting descriptions
const GRBL_SETTINGS: Record<number, { label: string; unit: string }> = {
  0: { label: "Step pulse time", unit: "microseconds" },
  1: { label: "Step idle delay", unit: "milliseconds" },
  2: { label: "Step port invert mask", unit: "" },
  3: { label: "Direction port invert mask", unit: "" },
  4: { label: "Step enable invert", unit: "boolean" },
  5: { label: "Limit pins invert", unit: "boolean" },
  6: { label: "Probe pin invert", unit: "boolean" },
  10: { label: "Status report mask", unit: "" },
  11: { label: "Junction deviation", unit: "mm" },
  12: { label: "Arc tolerance", unit: "mm" },
  13: { label: "Report inches", unit: "boolean" },
  20: { label: "Soft limits", unit: "boolean" },
  21: { label: "Hard limits", unit: "boolean" },
  22: { label: "Homing cycle", unit: "boolean" },
  23: { label: "Homing direction invert mask", unit: "" },
  24: { label: "Homing feed rate", unit: "mm/min" },
  25: { label: "Homing seek rate", unit: "mm/min" },
  26: { label: "Homing debounce", unit: "milliseconds" },
  27: { label: "Homing pull-off", unit: "mm" },
  30: { label: "Max laser power (S-value max)", unit: "" },
  31: { label: "Min spindle speed", unit: "RPM" },
  32: { label: "Laser mode", unit: "boolean" },
  100: { label: "X steps/mm", unit: "steps/mm" },
  101: { label: "Y steps/mm", unit: "steps/mm" },
  102: { label: "Z steps/mm", unit: "steps/mm" },
  110: { label: "X max rate", unit: "mm/min" },
  111: { label: "Y max rate", unit: "mm/min" },
  112: { label: "Z max rate", unit: "mm/min" },
  120: { label: "X acceleration", unit: "mm/sec²" },
  121: { label: "Y acceleration", unit: "mm/sec²" },
  122: { label: "Z acceleration", unit: "mm/sec²" },
  130: { label: "X max travel", unit: "mm" },
  131: { label: "Y max travel", unit: "mm" },
  132: { label: "Z max travel", unit: "mm" },
};

interface GrblSetting {
  key: number;
  value: string;
  label: string;
  unit: string;
}

/** A value being typed. It stays until it is saved, put back, or the window is opened again. */
interface Draft {
  text: string;
  /** Focus has left the box: a list that comes back must not pull it in again. */
  left: boolean;
  sending: boolean;
  error: string | null;
}

const SETTING_VALUE = /^\d+(\.\d+)?$/;
const NOT_A_NUMBER = "Value must be a number (digits and decimal point only)";
const QUIET_JOB = "Settings can't be read or changed while a job runs.";
const QUIET_STOPPING = "Settings can't be read or changed until the machine has stopped.";
const NOT_REPORTING =
  "The machine hasn't reported Ready. If that doesn't change, disconnect and connect again.";
const PRESS_REFRESH = "Press Refresh to read the settings.";
const LAST_READ = "Last read values. Press Refresh to read them again.";
/** How long the window waits for a report before it says that none comes. */
const NO_REPORT_MS = 10_000;

/** Why a write was not taken, from the reply `send` gave for it. */
function refusalText(reply: string[]): string {
  const refused = reply.find((l) => l.startsWith(PERMIT_REFUSED_PREFIX));
  if (refused)
    return `Not saved. Kerf did not send it: ${refused.replace(/^refused:[^:]*: */, "")}`;
  const error = reply.find((l) => /^(error:\d|ALARM)/.test(l));
  if (error) return `Not saved. The machine refused it (${error.trim()}).`;
  return "No answer from the machine. Press Refresh to see what it holds.";
}

/** What a row says under its box, or null when there is nothing to say. An unsent
 *  value says so from the first key, not on leaving the box: a line that appeared
 *  under the pointer would push the next row away from the click. */
function draftNote(setting: GrblSetting, draft: Draft, locked: boolean): string | null {
  if (draft.sending) return "Sending...";
  if (draft.error) return draft.error;
  if (draft.text === setting.value) return null;
  if (!SETTING_VALUE.test(draft.text)) return `Not sent. ${NOT_A_NUMBER}`;
  if (locked) return "Not sent.";
  return `Not sent. Press Enter to send $${setting.key} = ${draft.text}.`;
}

interface Props {
  open: boolean;
  onClose: () => void;
}

export function GrblSettingsDialog({ open, onClose }: Props) {
  // The list belongs to the connection it was read on: on another one it is empty.
  const [list, setList] = useState<{ link: number; rows: GrblSetting[] }>({ link: 0, rows: [] });
  const link = linkToken();
  const settings = list.link === link ? list.rows : [];
  // Whether the rows are known to be what the machine holds. `changes` counts whatever could have
  // made them old, and `readAt` is that count when the read behind the rows was sent.
  const [fresh, setFresh] = useState(false);
  const age = useRef({ changes: 0, readAt: -1, link: -1 });
  /** The console line up to which settings writes have been looked for. */
  const lastLine = useRef<object | null>(null);
  /** Settings Kerf keeps a copy of, written here and not read back yet. */
  const owedToStore = useRef(new Set<number>());
  const [loading, setLoading] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [refocusKey, setRefocusKey] = useState<number | null>(null);
  const [firmware, setFirmware] = useState("");
  const machineConnected = useStore((s) => s.machineConnected);
  const jobRunning = useStore((s) => s.jobRunning);
  // During a job nothing writes a setting, and its lines would redraw the window each time.
  const consoleLines = useStore((s) => (open && !s.jobRunning ? s.consoleLines : null));
  const stopPending = useStore((s) => s.stopOutcome?.phase === "pending");
  // Every accepted status report stores a new object here, even when the head has not moved.
  const reportedPosition = useStore((s) => s.machinePosition);
  // From the start of a job or a STOP until the machine reports that it is still. A send checks
  // the ref: a reply can come back to a function from an older render.
  const [awaitingReport, setAwaitingReport] = useState(false);
  const awaitingReportRef = useRef(false);
  const quiet = jobRunning || stopPending || (awaitingReport && machineConnected);
  // Nothing has been read since that job or STOP. Kerf does not read by itself then: any line
  // sent takes "Stopped" off the job bar, and this window cannot tell how a job ended.
  const [notReadSince, setNotReadSince] = useState(false);
  const askForRefresh = notReadSince && machineConnected && !quiet;
  const waiting = awaitingReport && machineConnected && !jobRunning;
  const [noReport, setNoReport] = useState(false);
  const locked = quiet || !fresh;
  const dialogRef = useRef<HTMLDivElement>(null);

  useEscapeClose(open, onClose);
  useFocusTrap(dialogRef, open);

  function markOld() {
    age.current.changes++;
    setFresh(false);
  }

  /** Every settings write, from anywhere in Kerf, puts its line in the console first. */
  function noteWrites() {
    const lines = useStore.getState().consoleLines;
    let wrote = false;
    for (let i = lines.length - 1; i >= 0 && lines[i] !== lastLine.current; i--) {
      if (lines[i].type === "sent" && isGrblSettingsWrite(lines[i].text)) wrote = true;
    }
    lastLine.current = lines[lines.length - 1] ?? null;
    if (wrote) markOld();
  }

  /** Asked when a value is about to be sent, not as last drawn. */
  function listIsFresh(): boolean {
    noteWrites();
    return age.current.readAt === age.current.changes && age.current.link === linkToken();
  }

  function awaitReport(wait: boolean) {
    awaitingReportRef.current = wait;
    setAwaitingReport(wait);
    if (!wait) return;
    setNotReadSince(true);
    markOld();
  }

  /** Asked at the moment of each send, on the store as it is then: a line sent now would land
   *  between two job lines, or make a clean stop read as unconfirmed. */
  function mustBeQuiet(): boolean {
    const s = useStore.getState();
    return (
      s.jobRunning ||
      s.stopOutcome?.phase === "pending" ||
      (awaitingReportRef.current && s.machineConnected)
    );
  }

  useEffect(() => {
    if (jobRunning || stopPending) awaitReport(true);
  }, [jobRunning, stopPending]);

  // Another connection may be another machine: nothing read or typed before it carries over.
  useEffect(() => {
    markOld();
    owedToStore.current.clear();
    setDrafts({});
    setFirmware("");
    setNotReadSince(true);
  }, [link]);

  useEffect(() => {
    if (!machineConnected) markOld();
  }, [machineConnected]);

  useEffect(() => {
    if (consoleLines !== null) noteWrites();
  }, [consoleLines]);

  // Words only: nothing is sent when the time is up.
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setNoReport(true), NO_REPORT_MS);
    return () => {
      clearTimeout(timer);
      setNoReport(false);
    };
  }, [waiting, stopPending]);

  // The controls come back; nothing is sent. The end of a job is not enough: STOP clears
  // `jobRunning` before it is answered. This waits for a report of Idle or Alarm with nothing,
  // a stop included, unanswered.
  useEffect(() => {
    if (!awaitingReportRef.current) return;
    const s = useStore.getState();
    const still = s.machineState === "idle" || s.machineState === "alarm";
    // A buffered job draws its position too, and that is not an accepted report.
    if (s.jobRunning || !still || !isStatusEligible() || !inFlightEmpty()) return;
    awaitReport(false);
  }, [reportedPosition]);

  // A box that ends while it has focus gives focus back to its value.
  useEffect(() => {
    if (refocusKey === null) return;
    dialogRef.current
      ?.querySelector<HTMLElement>(`button[data-setting-key="${refocusKey}"]`)
      ?.focus();
    setRefocusKey(null);
  }, [refocusKey]);

  /** Change a draft that is still there. */
  function patchDraft(key: number, change: Partial<Draft>) {
    setDrafts((all) => (all[key] ? { ...all, [key]: { ...all[key], ...change } } : all));
  }

  /** End an edit. `when` can keep a draft that has changed hands since. */
  function endDraft(key: number, when: (draft: Draft) => boolean = () => true) {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.dataset.settingKey === String(key)) {
      setRefocusKey(key);
    }
    setDrafts((all) => {
      if (!all[key] || !when(all[key])) return all;
      const rest = { ...all };
      delete rest[key];
      return rest;
    });
  }

  /** C4: the settings Kerf uses itself, so G-code stays consistent. A save that a STOP cut off
   *  from its read-back is settled by the next read. */
  function copyToStore(held: Map<number, string>) {
    for (const key of owedToStore.current) {
      const read = held.get(key);
      if (read === undefined) continue;
      owedToStore.current.delete(key);
      const value = Number(read);
      const store = useStore.getState();
      if (key === 120) store.setGrblAccel(value, store.grblAccelY);
      else if (key === 121) store.setGrblAccel(store.grblAccelX, value);
      else if (key === 110) store.setGrblMaxFeedRate(value, store.grblMaxFeedRateY);
      else if (key === 111) store.setGrblMaxFeedRate(store.grblMaxFeedRateX, value);
    }
  }

  /** Read `$$` into the list. Returns what the machine sent, by setting number. During a job
   *  or an unanswered STOP nothing is sent, and the window asks for Refresh afterwards. */
  async function loadSettings(): Promise<Map<number, string>> {
    const held = new Map<number, string>();
    if (mustBeQuiet()) {
      awaitReport(true);
      return held;
    }
    noteWrites();
    const readAt = age.current.changes;
    const readOn = linkToken();
    setNotReadSince(false);
    setLoading(true);
    try {
      // Query GRBL settings
      const responses = await machineConnection.send("$$");
      const parsed: GrblSetting[] = [];
      for (const line of responses) {
        const match = line.match(/^\$(\d+)=([\d.]+)/);
        if (match) {
          const key = parseInt(match[1]);
          const info = GRBL_SETTINGS[key] || { label: `Setting $${key}`, unit: "" };
          parsed.push({ key, value: match[2], label: info.label, unit: info.unit });
          held.set(key, match[2]);
        }
        // Capture firmware version
        if (line.startsWith("Grbl") || line.startsWith("[VER:")) {
          setFirmware(line);
        }
      }
      // Also query version if not already captured
      if (!firmware && !mustBeQuiet()) {
        const verResp = await machineConnection.send("$I");
        for (const line of verResp) {
          if (line.startsWith("[VER:") || line.startsWith("Grbl")) {
            setFirmware(line);
          }
        }
      }
      // The connection changed meanwhile: this is not the machine that is there now.
      if (readOn === linkToken()) {
        parsed.sort((a, b) => a.key - b.key);
        setList({ link: readOn, rows: parsed });
        copyToStore(held);
        noteWrites();
        age.current.readAt = readAt;
        age.current.link = readOn;
        // A reply cut off before its ok may not be the whole list.
        const whole = responses.some((l) => l.trim() === "ok");
        if (!whole) markOld();
        setFresh(age.current.changes === readAt);
      }
    } catch (e) {
      console.error("Failed to load GRBL settings:", e);
    }
    setLoading(false);
    return held;
  }

  // What may happen while the window is closed is not followed, so closing makes the list old.
  useEffect(() => {
    if (open) {
      setDrafts({});
      loadSettings();
    } else {
      markOld();
    }
  }, [open]);

  async function saveSetting(key: number, value: string) {
    if (!SETTING_VALUE.test(value)) {
      patchDraft(key, { error: NOT_A_NUMBER });
      return;
    }
    if (mustBeQuiet() || !listIsFresh()) return;
    owedToStore.current.add(key);
    patchDraft(key, { sending: true, error: null });
    const reply = await machineConnection.send(`$${key}=${value}`);
    // Kerf believes what the machine reads back, never what was typed. The
    // power scale ($30) is taken from this same reply inside `send`.
    const read = (await loadSettings()).get(key);
    const held = read === undefined ? null : Number(read);
    const ok = reply.some((l) => l.trim() === "ok");
    if (held === null ? ok : held === Number(value)) {
      endDraft(key, (draft) => draft.sending);
      return;
    }
    const error = ok ? `Not saved as typed. The machine holds ${read}.` : refusalText(reply);
    // Only the draft this answers: the window may have been opened again since.
    setDrafts((all) =>
      all[key]?.sending ? { ...all, [key]: { ...all[key], sending: false, error } } : all
    );
  }

  if (!open) return null;

  const notices: string[] = [];
  if (jobRunning) notices.push(QUIET_JOB);
  else if (quiet) notices.push(noReport ? NOT_REPORTING : QUIET_STOPPING);
  // The row of a value on its way says so itself.
  const saving = Object.values(drafts).some((draft) => draft.sending);
  if (settings.length > 0 && !fresh && !saving) notices.push(LAST_READ);
  else if (settings.length === 0 && askForRefresh) notices.push(PRESS_REFRESH);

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
        role="dialog"
        aria-modal="true"
        aria-labelledby="grbl-settings-dialog-title"
        style={{
          position: "fixed",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
          width: "560px",
          maxHeight: "70vh",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-lg)",
          boxShadow: "var(--shadow-modal)",
          zIndex: 10000,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid var(--border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div>
            <span
              id="grbl-settings-dialog-title"
              style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)" }}
            >
              GRBL Machine Settings
            </span>
            {firmware && (
              <span style={{ fontSize: "11px", color: "var(--text-muted)", marginLeft: "12px" }}>
                {firmware}
              </span>
            )}
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              onClick={loadSettings}
              disabled={quiet}
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border)",
                color: quiet ? "var(--text-muted)" : "var(--text-secondary)",
                padding: "4px 10px",
                borderRadius: "var(--radius-sm)",
                cursor: quiet ? "not-allowed" : "pointer",
                fontSize: "12px",
              }}
            >
              Refresh
            </button>
            <button
              onClick={onClose}
              style={{
                background: "none",
                border: "none",
                color: "var(--text-muted)",
                cursor: "pointer",
                fontSize: "16px",
              }}
            >
              x
            </button>
          </div>
        </div>

        {notices.length > 0 && (
          <div
            role="status"
            style={{
              padding: "8px 16px",
              borderBottom: "1px solid var(--border)",
              color: "var(--text-primary)",
              fontSize: "13px",
            }}
          >
            {notices.map((words) => (
              <div key={words}>{words}</div>
            ))}
          </div>
        )}

        {/* Settings list */}
        <div style={{ overflow: "auto", flex: 1, padding: "8px 0" }}>
          {loading && (
            <div
              style={{
                padding: "16px",
                textAlign: "center",
                color: "var(--text-muted)",
                fontSize: "13px",
              }}
            >
              Loading settings...
            </div>
          )}
          {!loading && settings.length === 0 && (
            <div
              style={{
                padding: "16px",
                textAlign: "center",
                color: "var(--text-muted)",
                fontSize: "13px",
              }}
            >
              {!quiet &&
                !askForRefresh &&
                (machineConnected
                  ? "The machine didn't send its settings. Try Refresh when it is idle."
                  : "No settings received. Is the machine connected?")}
              {/* With no rows to stand beside, a refusal is said here. */}
              {Object.entries(drafts).map(([key, draft]) =>
                draft.error ? (
                  <div
                    key={key}
                    role="alert"
                    style={{ marginTop: "8px", color: "var(--danger-text)" }}
                  >
                    ${key} = {draft.text}: {draft.error}
                  </div>
                ) : null
              )}
            </div>
          )}
          {settings.map((s) => {
            const draft = drafts[s.key];
            const note = draft ? draftNote(s, draft, locked) : null;
            return (
              <div
                key={s.key}
                style={{
                  display: "flex",
                  alignItems: "center",
                  padding: "4px 16px",
                  fontSize: "13px",
                  gap: "8px",
                }}
              >
                <span
                  style={{
                    width: "40px",
                    color: "var(--text-muted)",
                    fontFamily: "var(--font-mono)",
                    fontSize: "11px",
                  }}
                >
                  ${s.key}
                </span>
                <span style={{ flex: 1, color: "var(--text-primary)" }}>{s.label}</span>
                {draft ? (
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
                    <input
                      autoFocus={!draft.left}
                      data-setting-key={s.key}
                      aria-label={`$${s.key} ${s.label}`}
                      aria-describedby={note ? `grbl-setting-note-${s.key}` : undefined}
                      value={draft.text}
                      readOnly={draft.sending || locked}
                      onChange={(e) => patchDraft(s.key, { text: e.target.value, error: null })}
                      onKeyDown={(e) => {
                        // Enter is the only thing that writes. The Enter that opened
                        // the box, still held down, does not.
                        if (e.key === "Enter" && !e.repeat && !draft.sending) {
                          saveSetting(s.key, draft.text);
                        }
                        // Escape ends the edit only; the window stays open. With
                        // Shift it is STOP and is left alone.
                        if (e.key === "Escape" && !e.shiftKey) {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!draft.sending) endDraft(s.key);
                        }
                      }}
                      onFocus={() => patchDraft(s.key, { left: false })}
                      onBlur={() => {
                        if (draft.text === s.value && !draft.error && !draft.sending) {
                          endDraft(s.key);
                        } else {
                          patchDraft(s.key, { left: true });
                        }
                      }}
                      style={{
                        width: "80px",
                        background: "var(--bg-input)",
                        border: `1px solid ${draft.error ? "var(--danger)" : "var(--accent-warm)"}`,
                        color: "var(--text-primary)",
                        padding: "2px 6px",
                        borderRadius: "3px",
                        fontSize: "12px",
                        fontFamily: "var(--font-mono)",
                        textAlign: "right",
                      }}
                    />
                    {note && (
                      <span
                        id={`grbl-setting-note-${s.key}`}
                        role={draft.error ? "alert" : undefined}
                        style={{
                          fontSize: "11px",
                          color: draft.error ? "var(--danger-text)" : "var(--text-secondary)",
                          marginTop: "2px",
                          maxWidth: "240px",
                          textAlign: "right",
                        }}
                      >
                        {note}
                      </span>
                    )}
                  </div>
                ) : (
                  <button
                    data-setting-key={s.key}
                    aria-label={`Edit $${s.key} ${s.label}, ${s.value}`}
                    disabled={locked}
                    onClick={() =>
                      setDrafts((all) => ({
                        ...all,
                        [s.key]: { text: s.value, left: false, sending: false, error: null },
                      }))
                    }
                    style={{
                      width: "80px",
                      textAlign: "right",
                      cursor: locked ? "not-allowed" : "pointer",
                      color: "var(--text-primary)",
                      fontFamily: "var(--font-mono)",
                      fontSize: "12px",
                      padding: "2px 6px",
                      border: "none",
                      borderRadius: "3px",
                      background: "var(--bg-input)",
                    }}
                    title={locked ? undefined : "Click to edit"}
                  >
                    {s.value}
                  </button>
                )}
                {s.unit && (
                  <span style={{ width: "70px", color: "var(--text-muted)", fontSize: "11px" }}>
                    {s.unit}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
