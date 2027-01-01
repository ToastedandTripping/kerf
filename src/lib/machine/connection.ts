import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../app/store";
import { sortPortsByPriority } from "./knownDevices";
import { noteSpindleSample, resetSpindleDrop } from "./lastSentLine";
import {
  consumeStatusOutcome,
  endJobOnAlarm,
  resetStatusConsumer,
  machineStateToStore,
  isStatusEligible,
  type GrblSnapshot,
} from "./machineStatus";
import {
  JOG_REASON_AXIS,
  JOG_REASON_MOTION,
  JOG_REASON_TARGET,
  clipJog,
  isMotionCommand,
  jogBlockReason,
  targetInEnvelope,
} from "./jogBounds";
import {
  activityGeneration,
  invokeMachine,
  noteStatusReport,
  outputMayBeOn,
  stopRelease,
  stopReserve,
} from "./activityLedger";
import {
  beginStopAttempt,
  settleStopAttempt,
  stopConnectionEnded,
  stopConnectionStarted,
} from "./stopOutcome";
import { normalizeGrblLine } from "./grblLine";
import { POWER_SCALE_TEXT } from "./canStartJob";
import {
  answeredOk,
  forgetReportedZero,
  noteOriginBanner,
  noteOriginConnect,
  noteOriginLine,
  noteOriginReset,
  originClock,
  originMoment,
  originResets,
} from "./workOrigin";

interface PortInfo {
  name: string;
  portType: string;
  vid: number | null;
  pid: number | null;
  manufacturer: string | null;
  product: string | null;
}

/** Mirror of Rust `SendOutcome`: the command's own response lines plus
 * console-meaningful lines drained from the buffer BEFORE the command was
 * written (stale banner/ALARM debris — never attributed to this command). A line
 * refused after that drain has the refusal as its only response. */
interface SendOutcome {
  responses: string[];
  drained: string[];
  /** The connection the send ran on (B2+B3). */
  connId?: number;
}

/** Mirror of Rust `StatusOutcome` (B2a extended). `kind` and `snapshot` are
 * additive — `status` and `events` remain for backward compatibility.
 * `status` is `""` when the command lock was busy or the bounded read expired. */
interface StatusOutcome {
  status: string;
  events: string[];
  kind: "report" | "busy" | "noResponse" | "transportError";
  snapshot: GrblSnapshot | null;
  connId?: number;
}

// ---------------------------------------------------------------------------
// Connection identity (motion trust B2+B3). Native issues a `connId` at
// connect; every serial_send / serial_send_byte / serial_get_status names it
// as `conn`, and native refuses a stale one. On this side, a result or a
// rejection that belongs to another connection is discarded before any
// processing: it must not write the store, count toward the 3-strike
// disconnect, or settle a settings write for the new connection.
// ---------------------------------------------------------------------------

/** The current connection's id; 0 = none. */
let connId = 0;

/** True when a result from an invoke made under `atInvoke` must be dropped:
 *  the connection changed since, or native says it ran on another one. */
function staleResult(atInvoke: number, result?: { connId?: number } | null): boolean {
  if (atInvoke !== connId) return true;
  return typeof result?.connId === "number" && result.connId !== atInvoke;
}

/** True when the snapshot was read from this answer's own frame, and the frame came
 *  whole. Native says "report" for any line that begins with `<`; when it cannot
 *  parse one it attaches the last snapshot it holds. */
function carriesWholeReport({ kind, status, snapshot }: StatusOutcome): boolean {
  if (kind !== "report" || !snapshot) return false;
  if (snapshot.raw !== status) return false;
  // A second `<` is two frames run together.
  if (status.lastIndexOf("<") !== 0) return false;
  const { state, position } = snapshot;
  return position !== null && !(typeof state === "object" && "unknown" in state);
}

/** Test-only: the settings generation (T-C8). */
export function _testSettingsGeneration(): number {
  return settingsGeneration;
}

/** Test-only: the current connection id. */
export function _testConnId(): number {
  return connId;
}

/** Motion trust, TS side (display only): make the store MORE conservative at
 *  once; the next accepted native snapshot overwrites these. */
function provisionalMotion(): void {
  useStore.getState().setTrust({ motionPending: true, trustObserved: false });
}
function provisionalRevoke(): void {
  useStore.getState().setTrust({ trustHomed: false, trustObserved: false, resetLock: false });
}

/** Whether a machine homes, and what locked it, are read again on each connection. */
function forgetHomingFacts(): void {
  useStore.getState().setTrust({ homingSetting: "unread", resetLock: false });
}

/** The plain reason inside a native `refused: <code>: <reason>` string. */
function refusalReason(msg: string): string {
  const rest = msg.slice(PERMIT_REFUSED_PREFIX.length).trim();
  const i = rest.indexOf(": ");
  const reason = i >= 0 ? rest.slice(i + 2) : rest;
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}

/** Surface an unsolicited protocol line (drained debris or status junk-skip)
 * with honest styling: an idle-time hard-limit ALARM must reach the console
 * (and thus the alarm panel's code parser) — never silently vanish. */
function surfaceUnsolicited(line: string): void {
  const store = useStore.getState();
  if (line.startsWith("ALARM")) {
    store.addConsoleLine(line, "error");
    // Mid-job ALARM via drained/unsolicited path: end the job, so the job loop
    // (which checks before each send) or the drain exits and reports an alarm.
    // The job loop already surfaces the ALARM line it received directly; this
    // path handles ALARMs that arrived as debris.
    endJobOnAlarm();
  } else if (line.startsWith("[MSG:")) {
    store.addConsoleLine(line, "info");
  } else {
    store.addConsoleLine(line, "received");
  }
}

/** RF-15: stable prefix of a job-line refusal from the backend admission
 * fence (Rust `REFUSED_PREFIX`). Matched with `startsWith`, never `includes`:
 * Tauri rejects an `Err(String)` with the raw string, so `String(e)` is the
 * bare contract text. Only a job line (one sent with `jobEpoch`) can be
 * refused. */
export const PERMIT_REFUSED_PREFIX = "refused:";

/** The activity ledger refused: a file dialog is open, nothing was posted. */
const BLOCKED_BY_DIALOG = `${PERMIT_REFUSED_PREFIX} blocking-dialog:`;
const CONNECT_BLOCKED_TEXT = "Not connecting while a file dialog is open. Close it, then connect.";
const AUTO_CONNECT_SKIPPED_TEXT =
  "Auto-connect skipped: a file dialog was open. Press Connect when it is closed.";

const LAST_PORT_KEY = "kerf-last-port";
const LAST_BAUD_KEY = "kerf-last-baud";
let statusPollInterval: ReturnType<typeof setInterval> | null = null;
let jobPollingSuspended = false;
let unsubscribeJobRunning: (() => void) | null = null;
let consecutivePollFailures = 0;

/** A7: in-flight connect promise for re-entrancy coalescing. If a connect()
 *  is already running (StrictMode double-mount, rapid clicks), subsequent
 *  callers get the same promise instead of racing a second connection. */
let connectingPromise: Promise<string> | null = null;

/** How many connects have been started, and how many disconnects. Each side
 *  reads the other's count after a wait, to see that it has been overtaken. */
let connectSeq = 0;
let disconnectSeq = 0;

/** `serial_connect` and `serial_disconnect` calls not yet answered. Native does
 *  not order them, so a new connect is posted only once these are: an old
 *  disconnect can then never close the port a newer connect opened. */
const unsettledLinks = new Set<Promise<unknown>>();

function trackLink<T>(call: Promise<T>): Promise<T> {
  unsettledLinks.add(call);
  const done = () => {
    unsettledLinks.delete(call);
  };
  void call.then(done, done);
  return call;
}

/** Which connect a caller is living on; see `disconnect`. */
export function linkToken(): number {
  return connectSeq;
}

/** The longest a connect waits for the calls ahead of it, and how long a
 *  connect or the operator's Disconnect runs before Kerf says it is stuck. */
export const LINK_LIMIT_MS = 10_000;
const LINK_WAITING_TEXT = "Waiting for the last connection to close.";
const LINK_STUCK_TEXT =
  "The laser didn't let go of the last connection. Unplug its USB cable, plug it back in, then press Connect.";

/** What the panel shows in its connection-error place while a link call is
 *  slow. */
let linkNotice: ConnectionError | null = null;
const linkNoticeListeners = new Set<() => void>();

/** useSyncExternalStore subscribe for the link notice. */
export function subscribeLinkNotice(cb: () => void): () => void {
  linkNoticeListeners.add(cb);
  return () => {
    linkNoticeListeners.delete(cb);
  };
}

/** useSyncExternalStore snapshot. */
export function getLinkNotice(): ConnectionError | null {
  return linkNotice;
}

function setLinkNotice(next: ConnectionError | null): void {
  linkNotice = next;
  for (const cb of linkNoticeListeners) cb();
}

/** Words in the console and in the panel. Returns what takes them down again,
 *  which leaves a newer notice alone. */
function showLinkNotice(message: string): () => void {
  const mine: ConnectionError = { message, suggestions: [] };
  useStore.getState().addConsoleLine(message, "warning");
  setLinkNotice(mine);
  return () => {
    if (linkNotice === mine) setLinkNotice(null);
  };
}

/** Await `call`, and say so if it is still going at the limit. It is not
 *  cancelled: a late answer is handled as any other. */
async function saySlow<T>(call: Promise<T>): Promise<T> {
  let hide: (() => void) | undefined;
  const timer = setTimeout(() => {
    hide = showLinkNotice(LINK_STUCK_TEXT);
  }, LINK_LIMIT_MS);
  try {
    return await call;
  } finally {
    clearTimeout(timer);
    hide?.();
  }
}

/** Wait, up to the limit, for the calls a new connect must not overtake. False
 *  when they have not answered; nothing is posted or cancelled either way. */
async function linksAnswered(): Promise<boolean> {
  const hide = showLinkNotice(LINK_WAITING_TEXT);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), LINK_LIMIT_MS);
  });
  try {
    const answers = Promise.allSettled([...unsettledLinks]).then(() => true);
    return await Promise.race([answers, limit]);
  } finally {
    clearTimeout(timer);
    hide();
  }
}

/** Everything a connection leaves behind on this side: none of it survives. */
function forgetLink(): void {
  const store = useStore.getState();
  if (statusPollInterval) {
    clearInterval(statusPollInterval);
    statusPollInterval = null;
  }
  if (unsubscribeJobRunning) {
    unsubscribeJobRunning();
    unsubscribeJobRunning = null;
  }
  jobPollingSuspended = false;
  // S1 N3: a previous controller's laser-mode TRUE never survives, nor does
  // what it said about its power scale.
  store.setPowerScaleUnread(false);
  store.setGrblLaserMode(false);
  // S3: nor does its bed, its status freshness, or a jog in flight.
  store.setWorkspaceVerified(false);
  markStatusUnknown();
  forgetHomingFacts();
  connectedPort = null;
  forgetConnectionBed();
  markBed(null);
  // B2+B3: nothing from this connection is current any more; a settings
  // readback begun under it can never count.
  const endedConn = connId;
  connId = 0;
  stopConnectionEnded(endedConn);
  settingsGeneration++;
}

/** The store's last word on a connection that is gone. */
function markDisconnected(): void {
  const store = useStore.getState();
  store.setMachineConnected(false);
  // Tail clear: a job-running flag must never outlive the connection,
  // whatever set it while the teardown was in progress.
  store.setJobRunning(false);
  store.setMachineState("disconnected");
  resetStatusConsumer();
}

/** Post the connect. If a Disconnect was pressed while the port was opening,
 *  close what it opened before anything else may connect. */
async function openPort(portName: string, baudRate: number, overtaken: () => boolean) {
  const connected = await invokeMachine<{ banner: string; connId: number }>("serial_connect", {
    portName,
    baudRate,
  });
  if (overtaken()) {
    await invokeMachine("serial_disconnect", { jobActive: false }).catch((e) =>
      console.error("Disconnect error:", e)
    );
  }
  return connected;
}

/**
 * S1: settings generation. Bumped by every settings write; a readback only
 * counts when no write landed between its capture and its parse. Module-level,
 * not store state (no selector churn).
 */
let settingsGeneration = 0;

/** S1: true for commands that change a controller setting ($N=, $Nx=, $RST=).
 *  A startup block ($N0=...) runs after every reset, so it counts as a write. */
export function isGrblSettingsWrite(cmd: string): boolean {
  const c = normalizeGrblLine(cmd);
  return /^\$\d+=/.test(c) || /^\$N\d*=/.test(c) || /^\$RST=/.test(c);
}

/** S1: a settings write happened — laser mode is unknown until read back. */
function invalidateGrblSettings(): void {
  invalidateGrblSettingsSilently();
  useStore
    .getState()
    .addConsoleLine(
      "Settings changed -- laser mode must be re-verified (Enable Laser Mode, $$ in the console, or reconnect) before starting a job",
      "warning"
    );
}

/** S1 W1: second-side invalidate after a write settles (no warning). A readback
 *  that began before the write reached the wire must not count. */
function invalidateGrblSettingsSilently(): void {
  settingsGeneration++;
  const store = useStore.getState();
  store.setPowerScaleUnread(false);
  store.setGrblLaserMode(false);
}

/** The power scale (`$30`) in a `$$` reply, or null when it carries none above 0. */
function readPowerScale(responses: string[]): number | null {
  for (const line of responses) {
    const m = line.trim().match(/^\$30=([\d.]+)/);
    const value = m ? parseFloat(m[1]) : NaN;
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

/**
 * S1: the ONLY code that sets `grblLaserMode` true. True iff the readback
 * carried `$32=1` AND a usable `$30` AND no settings write landed since the
 * readback began. Every other outcome (no $32 line, $32=0, no $30 line,
 * rejected readback, stale generation) ends false.
 *
 * The power scale is taken from the same reply, and only from a fresh one: a
 * job scaled to a number this machine does not hold burns at the wrong power.
 */
function applyLaserModeReadback(responses: string[], genAtStart: number): void {
  const store = useStore.getState();
  const readOne = responses.some((l) => /^\$32=1(\.0+)?\s*$/.test(l.trim()));
  const fresh = genAtStart === settingsGeneration;
  const scale = readPowerScale(responses);
  if (fresh && scale !== null) {
    // C2: firmware always wins (safety); log when it differs from the persisted value
    const prev = store.grblSValueMax;
    if (scale !== prev) {
      store.addConsoleLine(`S-value max updated from machine: ${prev} → ${scale}`, "info");
    }
    store.setGrblSValueMax(scale);
    store.addConsoleLine(`$30=${scale} (S-value max)`, "info");
  }
  const powerScaleUnread = readOne && fresh && scale === null;
  // A reply with no settings in it says nothing new about the power scale.
  if (responses.some((l) => /^\$\d+=/.test(l.trim()))) store.setPowerScaleUnread(powerScaleUnread);
  store.setGrblLaserMode(readOne && fresh && scale !== null);
  const line32 = responses.find((l) => /^\$32=/.test(l.trim()));
  if (line32) {
    const m = line32.trim().match(/^\$32=([\d.]+)/);
    const value = m ? parseFloat(m[1]) : NaN;
    const verdict = powerScaleUnread
      ? "on, but no power scale ($30) above 0"
      : readOne && fresh
        ? "enabled"
        : readOne
          ? "readback stale -- a settings write overlapped it; re-verify"
          : "disabled";
    store.addConsoleLine(`$32=${value} (laser mode ${verdict})`, "info");
  }
  if (powerScaleUnread) {
    store.addConsoleLine(POWER_SCALE_TEXT, "warning");
  }
}

// ---------------------------------------------------------------------------
// S3: bed memory (kerf-f1 b). A bed size the operator confirmed is remembered
// per machine, keyed by the port plus the six settings that define the frame.
// ---------------------------------------------------------------------------

export type BedSource = "machine" | "remembered" | "confirmed" | "session" | null;

const BED_CONFIRMATIONS_KEY = "kerf-bed-confirmations";
const BED_CONFIRMATIONS_CAP = 8;
const BED_KEY_SETTINGS = [3, 23, 100, 101, 130, 131] as const;
const BED_WRITE_RE = /^\$(3|23|100|101|130|131)=|^\$N\d*=|^\$RST=/;

let connectedPort: string | null = null;
let bedKey: string | null = null;
let bedSource: BedSource = null;
const bedSourceListeners = new Set<() => void>();

function markBed(s: BedSource): void {
  bedSource = s;
  for (const cb of bedSourceListeners) cb();
}

/** useSyncExternalStore subscribe for the bed's source. */
export function subscribeBedSource(cb: () => void): () => void {
  bedSourceListeners.add(cb);
  return () => {
    bedSourceListeners.delete(cb);
  };
}

/** useSyncExternalStore snapshot: who set the current bed size. */
export function getBedSource(): BedSource {
  return bedSource;
}

function bedKeyFrom(port: string | null, geo: Map<number, number>): string | null {
  if (port === null || !geo.has(100) || !geo.has(101)) return null;
  const portPart = `port=${port}`;
  return [portPart, ...BED_KEY_SETTINGS.map((k) => `$${k}=${geo.get(k) ?? "-"}`)].join("|");
}

function touchesBedKey(cmd: string): boolean {
  return BED_WRITE_RE.test(normalizeGrblLine(cmd));
}

/** A key-setting write since the last full parse: a confirm is session-only until re-read. */
function forgetBedKeyAfterWrite(): void {
  bedKey = null;
}

/** Disconnect: nothing about this connection's bed survives it. */
function forgetConnectionBed(): void {
  bedKey = null;
}

interface BedEntry {
  key: string;
  w: number;
  h: number;
}

function validBedSize(w: unknown, h: unknown): boolean {
  return (
    typeof w === "number" &&
    typeof h === "number" &&
    Number.isFinite(w) &&
    Number.isFinite(h) &&
    w > 0 &&
    h > 0
  );
}

/** Read every call (never cached): malformed data reads as no entries. */
function readBedEntries(): BedEntry[] {
  try {
    const raw = localStorage.getItem(BED_CONFIRMATIONS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is BedEntry =>
        e !== null && typeof e === "object" && typeof e.key === "string" && validBedSize(e.w, e.h)
    );
  } catch {
    // Storage unavailable or corrupt JSON: treat as nothing remembered (fail-closed:
    // the operator is asked to confirm).
    return [];
  }
}

function readRememberedBed(key: string): { w: number; h: number } | null {
  const hit = readBedEntries().find((e) => e.key === key);
  return hit ? { w: hit.w, h: hit.h } : null;
}

const LAST_BED_KEY = "kerf-last-bed";
/** This session's copy, for when storage refuses the write. */
let lastBed: { w: number; h: number } | null = null;

/** Noted whenever a bed is learned, so an import can tell a bed-sized page with
 *  the machine off. It is not a confirmation. */
function noteLastBed(w: number, h: number): void {
  lastBed = { w, h };
  try {
    localStorage.setItem(LAST_BED_KEY, JSON.stringify(lastBed));
  } catch {
    // Storage unavailable: known for this session only.
  }
}

/**
 * The last bed this computer knew for the machine, or null. ONLY for comparing
 * an imported page with it. It never sets the bed, never marks it verified, and
 * no START, FRAME or jog check may read it.
 */
export function getLastKnownBed(): { w: number; h: number } | null {
  if (lastBed) return { ...lastBed };
  try {
    const kept = JSON.parse(localStorage.getItem(LAST_BED_KEY) ?? "null") as Partial<{
      w: number;
      h: number;
    }> | null;
    if (kept && validBedSize(kept.w, kept.h)) return { w: kept.w!, h: kept.h! };
  } catch {
    // Unavailable or damaged: the confirmations may still know one.
  }
  // The newest confirmation is kept first.
  const typed = readBedEntries()[0];
  return typed ? { w: typed.w, h: typed.h } : null;
}

/** Returns false when storage refused the write; the caller says so (N6). */
function writeRememberedBed(key: string, w: number, h: number): boolean {
  try {
    const rest = readBedEntries().filter((e) => e.key !== key);
    const next = [{ key, w, h }, ...rest].slice(0, BED_CONFIRMATIONS_CAP);
    localStorage.setItem(BED_CONFIRMATIONS_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/** S3 fold 3: a status Kerf has not yet seen is unknown, never fresh. Nor is the work origin
 *  zero, or the last machine's, before this one has reported it. */
function markStatusUnknown(): void {
  const st = useStore.getState();
  st.setStatusStale(true);
  st.setPositionKind(null);
  st.setWorkCoordOffset({ x: NaN, y: NaN });
}

// B2+B3: one jog in flight is native's rule now (motion ledger + barrier);
// the gate's MOTION reason reflects it. `jogBasis` names the observation the
// clip was computed from; native refuses the jog if anything moved since.
/** The text of the last "Send failed" line, so a jog can name its own failure. */
let lastSendFailure = "";

/** The last "Send failed: …" line, "" before any. Set before `send` returns
 *  `error:disconnected`, so a caller may read it straight after. */
export function getLastSendFailure(): string {
  return lastSendFailure;
}

async function sendJogLine(line: string, jogBasis: number): Promise<string[]> {
  return machineConnection.send(line, { jogBasis });
}

/** The operator line `send()` printed for a refused or failed send. */
function refusedLine(msg: string): string {
  return msg.startsWith(`${PERMIT_REFUSED_PREFIX} not-admitted:`)
    ? `Not sent: ${msg}`
    : `Not sent: ${refusalReason(msg)}`;
}

/** Refusals the job itself explains (`jobStream`, `homeBeforeJob`), in its own words. */
const TOLD_BY_THE_JOB = new RegExp(
  `^${PERMIT_REFUSED_PREFIX} job-(not-homed|homing-unread|locked):`
);

/** Say that native refused a line, once. Returns what `send` answers with. */
function answerRefusal(msg: string): string[] {
  if (!TOLD_BY_THE_JOB.test(msg)) {
    useStore.getState().addConsoleLine(refusedLine(msg), "error");
  }
  return [msg];
}

const ORIGIN_UNCHECKED_TEXT =
  "The project you opened changed Origin, and the machine's settings don't say which origin is right. " +
  "Check Origin and confirm the bed size in the Machine panel.";

/** Trust a bed size nobody typed just now. The settings carry no origin, so they
 *  never confirm a bed whose origin an opened file changed. */
function verifyBedFrom(source: "machine" | "remembered"): void {
  const store = useStore.getState();
  if (store.originUnchecked) {
    markBed(null);
    return;
  }
  store.setWorkspaceVerified(true);
  markBed(source);
}

/**
 * S1: parse a `$$` response set (parse-only; sends nothing). Applies
 * $20-22, $110/111, $120/121, $130/131 as the connect parse always has;
 * $30 and $32 are decided by applyLaserModeReadback. Returns true when at least one
 * `$N=V` line parsed.
 */
function parseSettingsResponses(responses: string[], gen: number): boolean {
  const store = useStore.getState();
  let parsedAny = false;
  let accelX = 0,
    accelY = 0;
  let maxFeedRateX = 0,
    maxFeedRateY = 0;
  let maxTravelX = 0,
    maxTravelY = 0;
  const geo = new Map<number, number>();
  for (const line of responses) {
    const match = line.match(/^\$(\d+)=([\d.]+)/);
    if (match) {
      parsedAny = true;
      const key = parseInt(match[1], 10);
      const value = parseFloat(match[2]);
      geo.set(key, value);
      if (key === 20) {
        store.setGrblSoftLimits(value === 1);
        store.addConsoleLine(
          `$20=${value} (soft limits ${value === 1 ? "enabled" : "disabled"})`,
          "info"
        );
      } else if (key === 21) {
        store.setGrblHardLimits(value === 1);
        store.addConsoleLine(
          `$21=${value} (hard limits ${value === 1 ? "enabled" : "disabled"})`,
          "info"
        );
      } else if (key === 22) {
        store.setGrblHoming(value === 1);
        store.addConsoleLine(
          `$22=${value} (homing cycle ${value === 1 ? "enabled" : "disabled"})`,
          "info"
        );
      } else if (key === 110) {
        maxFeedRateX = value;
      } else if (key === 111) {
        maxFeedRateY = value;
      } else if (key === 120) {
        accelX = value;
      } else if (key === 121) {
        accelY = value;
      } else if (key === 130) {
        maxTravelX = value;
      } else if (key === 131) {
        maxTravelY = value;
      }
    }
  }
  // $32: always decided here, so a readback with no $32 line clears the flag.
  applyLaserModeReadback(responses, gen);
  if (accelX > 0 || accelY > 0) {
    store.setGrblAccel(accelX || 500, accelY || 500);
    store.addConsoleLine(`Acceleration: X=${accelX} Y=${accelY} mm/s²`, "info");
  }
  if (maxFeedRateX > 0 && maxFeedRateY > 0) {
    store.setGrblMaxFeedRate(maxFeedRateX, maxFeedRateY);
    store.addConsoleLine(`Max feed rate: X=${maxFeedRateX} Y=${maxFeedRateY} mm/min`, "info");
  }
  bedKey = parsedAny ? bedKeyFrom(connectedPort, geo) : null;
  if (maxTravelX > 0 && maxTravelY > 0) {
    noteLastBed(maxTravelX, maxTravelY);
    store.setWorkspaceSize(maxTravelX, maxTravelY);
    verifyBedFrom("machine");
    store.addConsoleLine(
      `Workspace set to ${maxTravelX}×${maxTravelY}mm from machine settings`,
      "info"
    );
  } else if (bedKey) {
    const remembered = readRememberedBed(bedKey);
    if (remembered) {
      noteLastBed(remembered.w, remembered.h);
      store.setWorkspaceSize(remembered.w, remembered.h);
      verifyBedFrom("remembered");
      store.addConsoleLine(
        `Using the bed size you confirmed for this machine before: ${remembered.w} × ${remembered.h} mm. Change it in the Machine panel if that's wrong.`,
        "info"
      );
    }
  }
  if (parsedAny && store.originUnchecked) store.addConsoleLine(ORIGIN_UNCHECKED_TEXT, "warning");
  return parsedAny;
}

export const machineConnection = {
  async listPorts(): Promise<PortInfo[]> {
    try {
      const ports = await invoke<PortInfo[]>("list_serial_ports");
      return sortPortsByPriority(ports);
    } catch (e) {
      console.error("Failed to list ports:", e);
      return [];
    }
  },

  getLastPort(): { name: string; baudRate: number } | null {
    try {
      const name = localStorage.getItem(LAST_PORT_KEY);
      const baud = localStorage.getItem(LAST_BAUD_KEY);
      if (name) return { name, baudRate: baud ? parseInt(baud) : 115200 };
    } catch {
      // localStorage unavailable (private browsing, disabled storage) — non-critical, ignore
    }
    return null;
  },

  async autoConnect(): Promise<boolean> {
    const last = this.getLastPort();
    if (!last) return false;
    const ports = await this.listPorts();
    const exists = ports.find((p) => p.name === last.name);
    if (!exists) return false;
    try {
      await this.connect(last.name, last.baudRate);
      return true;
    } catch (e) {
      if ((e as Partial<ConnectionError>).message === CONNECT_BLOCKED_TEXT) {
        useStore.getState().addConsoleLine(AUTO_CONNECT_SKIPPED_TEXT, "warning");
      }
      return false;
    }
  },

  async connect(portName: string, baudRate: number = 115200): Promise<string> {
    // A7: re-entrancy guard — StrictMode double-mount or rapid button clicks
    // coalesce onto the existing in-flight connect instead of racing a second.
    if (connectingPromise) return connectingPromise;

    connectSeq++;
    const disconnects = disconnectSeq;
    // A Disconnect since this call: it owns the link, so this connect stops.
    const overtaken = () => disconnectSeq !== disconnects;

    const doConnect = async (): Promise<string> => {
      const store = useStore.getState();
      try {
        if (unsettledLinks.size > 0) {
          const answered = await linksAnswered();
          if (overtaken()) return "";
          // This press is over: the late answer opens nothing.
          if (!answered) throw { message: LINK_STUCK_TEXT, suggestions: [] };
        }
        const connected = await saySlow(trackLink(openPort(portName, baudRate, overtaken)));
        const response = connected.banner;
        if (overtaken()) return response;
        // Replacing a connection nobody disconnected: its bed does not carry over.
        if (connId !== 0) {
          store.setWorkspaceVerified(false);
          forgetConnectionBed();
          markBed(null);
          settingsGeneration++;
        }
        connId = connected.connId;
        stopConnectionStarted(connId);
        store.setMachineConnected(true);
        connectedPort = portName;
        markStatusUnknown();
        forgetHomingFacts();
        noteOriginConnect();
        // Reset spindle-drop diagnostic state so a stale value from a previous
        // connection doesn't produce a spurious warning on the first poll.
        resetSpindleDrop();
        // B2b: reset the snapshot consumer's epoch/seq watermark so stale
        // snapshots from a previous connection are not silently accepted.
        resetStatusConsumer();
        // NOTE: machineState is set below after a real status query (companion fix
        // for BUG 3). We set "idle" here as a safe initial value so the UI is never
        // left in "disconnected" while the status query is in-flight.
        store.setMachineState("idle");
        store.addConsoleLine(response, "received");
        // Whatever the console holds so far, the controller's first words included, is no part
        // of an alarm this connection is in.
        store.markConnection();

        try {
          localStorage.setItem(LAST_PORT_KEY, portName);
          localStorage.setItem(LAST_BAUD_KEY, String(baudRate));
        } catch {
          // localStorage unavailable (private browsing, disabled storage) — non-critical, ignore
        }

        // DTR hardware-reset + 0x18 soft-reset now happen in Rust during
        // serial_connect, before it returns. No TS-side reset needed.

        // A7: clear any leaked intervals/subscriptions from a prior connect
        // (e.g. reconnect after a 3-strike disconnect) BEFORE reassigning.
        if (statusPollInterval) {
          clearInterval(statusPollInterval);
          statusPollInterval = null;
        }
        if (unsubscribeJobRunning) {
          unsubscribeJobRunning();
          unsubscribeJobRunning = null;
        }

        // Start status polling
        statusPollInterval = setInterval(() => this.pollStatus(), 250);

        // Suspend polling automatically when a job is running to prevent
        // the status '?' query from interleaving with G-code commands on
        // the shared serial port mutex, which causes garbled responses.
        unsubscribeJobRunning = useStore.subscribe((state) => {
          jobPollingSuspended = state.jobRunning;
        });

        // F14: the post-connect settings sequence lives HERE so it is structurally
        // impossible to connect without it. autoConnect used to skip it entirely:
        // sValueMax stayed 1000 on a $30=255 machine (4x overpower), no laser-mode
        // warning, default workspace. Both entry paths now produce identical output.
        const settingsVerified = await this.queryGrblSettings();
        if (overtaken()) return response;

        // BUG 3 companion fix: query the real machine state immediately after
        // connect so the UI reflects ALARM (or any other state) before the first
        // 250ms poll fires. This closes the window where the UI shows "idle" while
        // the machine is actually locked.
        try {
          const c = connId;
          const askedAt = originClock();
          const initOutcome = await invoke<StatusOutcome>("serial_get_status", { conn: c });
          if (staleResult(c, initOutcome)) return response;
          // consumeStatusOutcome handles event surfacing — no separate loop
          // to avoid double surfacing.
          consumeStatusOutcome(initOutcome, askedAt);
          if (initOutcome.snapshot) {
            const storeState = machineStateToStore(initOutcome.snapshot.state);
            if (storeState === "alarm") {
              store.addConsoleLine(
                "Machine is in ALARM state — Home ($H) or Unlock ($X) before starting a job.",
                "warning"
              );
            }
          }
        } catch {
          // Non-fatal: pollStatus will correct the state within 250ms.
        }
        if (overtaken()) return response;

        if (settingsVerified) {
          // $32 warning ONLY on a successful $$ parse: grblLaserMode defaults
          // false, so warning off the default after a failed query would be a
          // spurious alarm. An unread $30 has already said so in its own words.
          const { grblLaserMode, powerScaleUnread } = useStore.getState();
          if (!grblLaserMode && !powerScaleUnread) {
            store.addConsoleLine(
              "GRBL laser mode ($32) is disabled. Laser will not auto-zero at speed changes. Run $32=1 in the console to enable.",
              "warning"
            );
          }
        } else {
          store.addConsoleLine(
            "Machine settings unverified -- using defaults. Run $$ in the console to retry.",
            "warning"
          );
        }

        return response;
      } catch (e) {
        // A reconnect that failed after a lost link: the clean-up of the old
        // connection gave way to it, so what that one left is cleared here.
        if (connId !== 0 && !useStore.getState().machineConnected) {
          forgetLink();
          markDisconnected();
        }
        if ((e as Partial<ConnectionError>).message === LINK_STUCK_TEXT) {
          store.addConsoleLine(LINK_STUCK_TEXT, "warning");
          throw e;
        }
        const msg = String(e);
        if (msg.startsWith(BLOCKED_BY_DIALOG)) {
          store.addConsoleLine(CONNECT_BLOCKED_TEXT, "warning");
          const refused: ConnectionError = { message: CONNECT_BLOCKED_TEXT, suggestions: [] };
          throw refused;
        }
        store.addConsoleLine(`Connection failed: ${msg}`, "error");
        throw categorizeConnectionError(msg);
      }
    }; // end doConnect

    // A7: set the coalescing promise; clear on settle (success or failure).
    const attempt: Promise<string> = doConnect().finally(() => {
      if (connectingPromise === attempt) connectingPromise = null;
    });
    connectingPromise = attempt;
    return attempt;
  },

  /** `link` is `linkToken()` from when the caller's connection was live. A
   *  clean-up after a lost link passes it: once a newer connect has started
   *  there is nothing left for it to close. The operator's Disconnect passes
   *  none. */
  async disconnect(link?: number): Promise<void> {
    if (link !== undefined && link !== connectSeq) return;
    const store = useStore.getState();
    // After every wait below, a newer connect or another disconnect may own the
    // link, and this one then touches nothing.
    const connects = connectSeq;
    const conn = connId;
    disconnectSeq++;
    connectingPromise = null; // a later Connect starts afresh

    // A2: disconnect beam-on safety — if a job is active or the machine is in
    // a motion state, fire emergencyStop BEFORE teardown so the laser is
    // de-energized. setJobRunning(false) first so the streaming loop exits
    // on its next iteration and skips its own safety volley (we handle it).
    // D2 (DECISIONS 2026-10-05): the operator's Disconnect on a live link also
    // resets first while Kerf's record says the laser may be on. The clean-up
    // after a lost link does not (`machineConnected` is already false there).
    const midJob =
      store.jobRunning || store.machineState === "run" || store.machineState === "hold";
    const needsEstop = midJob || (conn !== 0 && store.machineConnected && outputMayBeOn());
    // The operator's own Disconnect (the link was still up) says so if it is
    // never answered. Nothing is cancelled.
    const own = store.machineConnected;
    const slow = <T>(call: Promise<T>) => (own ? saySlow(call) : call);
    let resetSent = false;
    if (needsEstop) {
      store.setJobRunning(false);
      try {
        resetSent = await slow(this.emergencyStop());
      } catch {
        // E-stop failed (port already gone) — proceed with teardown.
        // emergencyStop already logged the failure to the console.
      }
      if (connectSeq !== connects || connId !== conn) return;
    }

    try {
      forgetLink();
      // One reset per Disconnect: native sends its own only if ours did not go
      // out. It still stops by itself for a running pump or an admitted job.
      const jobActive = needsEstop && !resetSent;
      await slow(trackLink(invokeMachine("serial_disconnect", { jobActive })));
      if (connId !== 0) return; // connected again while this waited
      markDisconnected();
      store.addConsoleLine("Disconnected", "info");
    } catch (e) {
      console.error("Disconnect error:", e);
      if (connId === 0 || connId === conn) store.setJobRunning(false);
    }
  },

  /**
   * Send one line and pump to its terminal. `opts.jobEpoch` marks a JOB line:
   * the backend admits it only while that job is admitted (RF-15). A job that
   * homes first sends its own `M5` and `$H` as job lines. Console, the Home
   * button, jog and settings writes omit it and are unchanged on the wire.
   * A refusal returns `[<refusal string>]` (never `error:disconnected`).
   */
  async send(command: string, opts?: { jobEpoch?: number; jogBasis?: number }): Promise<string[]> {
    const store = useStore.getState();
    // B2+B3: native refuses a payload with a line delimiter, tab or other
    // control character. Leading/trailing whitespace (a pasted `\n`, a
    // trailing tab) means nothing to GRBL, so it is trimmed here; anything
    // inside the line is refused natively with a plain reason.
    command = command.trim();
    const c = connId;
    try {
      store.addConsoleLine(command, "sent");
      if (opts?.jobEpoch !== undefined || isMotionCommand(command)) provisionalMotion();
      // S1: the one settings-write chokepoint — invalidate before the write.
      const isWrite = isGrblSettingsWrite(command);
      if (isWrite) invalidateGrblSettings();
      if (isWrite && touchesBedKey(command)) forgetBedKeyAfterWrite();
      // S1: a `$$` re-verifies; capture the generation BEFORE the invoke.
      const isReadback = command.trim() === "$$";
      const readbackGen = settingsGeneration;
      const args: Record<string, unknown> = { command, conn: c };
      if (opts?.jobEpoch !== undefined) args.jobEpoch = opts.jobEpoch;
      if (opts?.jogBasis !== undefined) args.jogBasis = opts.jogBasis;
      const sentAt = originMoment();
      let outcome: SendOutcome;
      try {
        outcome = await invokeMachine<SendOutcome>("serial_send", args);
      } finally {
        // S1 W1: invalidate again once the write has settled — only for the
        // connection it was made on (a late settle must not touch the next).
        if (isWrite && c === connId) invalidateGrblSettingsSilently();
      }
      // A reply for an earlier connection is dropped whole: that connection's
      // end was already reported, and nothing in it describes this machine.
      if (staleResult(c, outcome)) return [];
      const resetMeanwhile = originResets() !== sentAt.resets;
      for (const d of outcome.drained) surfaceUnsolicited(d);
      // Refused after native had read those lines, so it comes beside them and
      // not as a rejection. An alarm among them has ended the job by now.
      const refusal = outcome.responses[0];
      if (refusal?.startsWith(PERMIT_REFUSED_PREFIX)) {
        provisionalRevoke();
        return answerRefusal(refusal);
      }
      for (const r of outcome.responses) {
        noteOriginBanner(r);
        if (r.startsWith("<")) {
          // In-pump status reports: filter from console (a 60s segment would
          // flood it at ~1/sec). B2+B3: they never write position; native
          // publishes in-pump frames as snapshots and the DRO reads those.
          noteSpindleSample(r);
          continue;
        }
        // F17 Fix 2.2: ALARM lines are protocol errors, not "received" chatter.
        const type =
          r.startsWith("error:") || r.startsWith("ALARM")
            ? ("error" as const)
            : ("received" as const);
        store.addConsoleLine(r, type);
      }
      // S1 W3: a console/dialog `$$` applies the $32 and $30 readback only; the full
      // settings parse runs only via queryGrblSettings().
      if (isReadback) applyLaserModeReadback(outcome.responses, readbackGen);
      noteOriginLine(command, outcome.responses, sentAt, resetMeanwhile);
      return outcome.responses;
    } catch (e) {
      // A rejection for an earlier connection: dropped (see staleResult).
      if (c !== connId) return [];
      const msg = String(e);
      provisionalRevoke();
      if (msg.startsWith(PERMIT_REFUSED_PREFIX)) {
        // RF-15: an admission refusal is not a dead port. Not-admitted lines
        // were never written; B2+B3 refusals (jog admission, malformed,
        // stale-connection) carry a plain reason, shown as is. No retry.
        return answerRefusal(msg);
      }
      lastSendFailure = `Send failed: ${msg}`;
      store.addConsoleLine(lastSendFailure, "error");
      return ["error:disconnected"];
    }
  },

  async sendByte(byte: number): Promise<void> {
    try {
      await invokeMachine("serial_send_byte", { conn: connId, byte });
    } catch (e) {
      console.error("Send byte error:", e);
      // Re-throw so callers (e.g. feedHold, cycleResume) can detect failures
      // and surface an honest warning instead of degrading silently.
      throw e;
    }
  },

  /** One bounded status query. Returns the raw `<…>` report, or `""` when the
   * command lock was busy or the bounded read expired (Ok-typed sentinel from
   * Rust — never a thrown error, so it can never feed the 3-strike counter). */
  async getStatusReport(): Promise<string> {
    const c = connId;
    const outcome = await invoke<StatusOutcome>("serial_get_status", { conn: c });
    if (staleResult(c, outcome)) return "";
    for (const e of outcome.events) surfaceUnsolicited(e);
    if (outcome.status.startsWith("<")) noteSpindleSample(outcome.status);
    return outcome.status;
  },

  /** One status read for a job that is running, when the poll is off. Only a
   *  whole report on this connection that the consumer accepted is returned. A
   *  busy answer or a cut-off frame carries an older snapshot, so it is null and
   *  writes nothing; the events that came with it still count. A failure here is
   *  never a strike against the link. */
  async readStatusNow(): Promise<GrblSnapshot | null> {
    const c = connId;
    const askedAt = originClock();
    try {
      const outcome = await invoke<StatusOutcome>("serial_get_status", { conn: c });
      if (staleResult(c, outcome)) return null;
      const whole = carriesWholeReport(outcome);
      const accepted = consumeStatusOutcome(
        whole ? outcome : { ...outcome, kind: "noResponse" },
        askedAt
      );
      if (!whole || !accepted) return null;
      // The poll is what keeps this true, and it is off.
      useStore.getState().setStatusStale(!isStatusEligible());
      return outcome.snapshot;
    } catch {
      return null;
    }
  },

  async pollStatus(): Promise<void> {
    const store = useStore.getState();
    // F19: guard against stacking — if disconnected, clear the interval and bail.
    if (!store.machineConnected) {
      if (statusPollInterval) {
        clearInterval(statusPollInterval);
        statusPollInterval = null;
      }
      return;
    }
    if (jobPollingSuspended) return;

    const c = connId;
    const link = connectSeq;
    // Sampled before the post: a report proves idle only if nothing was
    // reserved or settled since.
    const generation = activityGeneration();
    const askedAt = originClock();
    try {
      const outcome = await invoke<StatusOutcome>("serial_get_status", { conn: c });
      // A late result for an earlier connection writes nothing.
      if (staleResult(c, outcome)) return;
      // Busy/none sentinel included: the strike counter RESETS on it — the
      // command lock being held (e.g. a 30s $H pump) proves the port path is
      // alive; a genuinely dead port surfaces as a write failure (rejection).
      consecutivePollFailures = 0;

      // B2b: delegate to the validated snapshot consumer. It handles:
      // - Monotonic epoch/seq rejection
      // - State/position/WCO/spindle/feed/accessory writes to the store
      // - Event surfacing (ALARM, MSG)
      // - Nonfinite value rejection
      const accepted = consumeStatusOutcome(outcome, askedAt);
      if (outcome.kind === "report") {
        noteStatusReport(generation, accepted && useStore.getState().machineState === "idle");
      }

      // B2b: update the statusStale store field from isStatusEligible().
      // This drives the canStartJob gate (3s eligibility rule).
      store.setStatusStale(!isStatusEligible());

      // Spindle-drop evidence (status only); fed here when no job is running.
      if (accepted && outcome.snapshot) {
        const snap = outcome.snapshot;
        noteSpindleSample({
          state: typeof snap.state === "string" ? snap.state : null,
          feed: snap.feed,
          spindle: snap.spindle,
        });
      }
    } catch {
      // A rejection of a poll made under an earlier connection, or before a
      // newer connect began, is not a strike against this one.
      if (c !== connId || link !== connectSeq) return;
      consecutivePollFailures++;
      if (consecutivePollFailures >= 3) {
        store.setMachineConnected(false);
        store.setMachineState("disconnected");
        store.addConsoleLine("Connection lost — check USB cable", "error");
        if (store.jobRunning) {
          store.setJobRunning(false);
          store.addConsoleLine("Job aborted due to disconnect", "error");
        }
        this.disconnect();
        consecutivePollFailures = 0;
      }
    }
  },

  async jog(axis: string, distance: number, feedRate: number = 1000): Promise<string | null> {
    const store = useStore.getState();
    const blocked = jogBlockReason(store, "by");
    if (blocked) {
      store.addConsoleLine(blocked, "warning");
      return blocked;
    }
    const ax = axis.toUpperCase();
    if (ax !== "X" && ax !== "Y") {
      store.addConsoleLine(JOG_REASON_AXIS, "warning");
      return JOG_REASON_AXIS;
    }
    // B2+B3: the clip reads the native observation's position only (the
    // basis native will verify), never the latest frame's.
    const basis = store.basisPosition;
    const basisSeq = store.basisSeq;
    if (basis === null || basisSeq === null) {
      store.addConsoleLine(JOG_REASON_MOTION, "warning");
      return JOG_REASON_MOTION;
    }
    const clip = clipJog({
      axis: ax,
      distance,
      position: ax === "X" ? basis.x : basis.y,
      bed: ax === "X" ? store.workspaceWidth : store.workspaceHeight,
      originTop: store.originTop,
    });
    if (clip.kind === "refuse") {
      store.addConsoleLine(clip.reason, "warning");
      return clip.reason;
    }
    // Stage 2.8 C1: the jog names its OWN outcome line, so a caller never
    // mistakes another producer's line (a STOP, a lost port) for this jog's.
    const r = await sendJogLine(
      `$J=G21 G91 ${ax}${clip.distance.toFixed(3)} F${feedRate}`,
      basisSeq
    );
    const first = r[0] ?? "";
    if (first.startsWith(PERMIT_REFUSED_PREFIX)) return refusedLine(first);
    if (first === "error:disconnected") return lastSendFailure;
    return r.find((l) => l.startsWith("error:") || l.startsWith("ALARM")) ?? null;
  },

  async jogTo(x: number, y: number, feedRate: number = 3000): Promise<void> {
    const store = useStore.getState();
    const blocked = jogBlockReason(store, "to");
    if (blocked) {
      store.addConsoleLine(blocked, "warning");
      return;
    }
    if (!targetInEnvelope(x, y, store.workspaceWidth, store.workspaceHeight, store.originTop)) {
      store.addConsoleLine(JOG_REASON_TARGET, "warning");
      return;
    }
    const basisSeq = store.basisSeq;
    if (basisSeq === null) {
      store.addConsoleLine(JOG_REASON_MOTION, "warning");
      return;
    }
    await sendJogLine(`$J=G21 G90 X${x.toFixed(3)} Y${y.toFixed(3)} F${feedRate}`, basisSeq);
  },

  /** Cooperative cancel for a buffered streaming job. Sets the Rust-side abort
   * flag which the pump checks on each iteration. This is NOT the e-stop path. */
  async abortJob(): Promise<void> {
    try {
      await invokeMachine("serial_abort_job");
    } catch (e) {
      console.error("Abort job error:", e);
    }
  },

  async home(): Promise<void> {
    // B2+B3: homed comes only from native snapshots (a clean `$H` at the
    // current trust epoch), never from this reply.
    await this.send("$H");
  },

  async setOrigin(): Promise<void> {
    const resets = originResets();
    const responses = await this.send("G92 X0 Y0");
    const store = useStore.getState();
    const { workCoordOffset } = store;
    const offsetKnown = Number.isFinite(workCoordOffset.x) && Number.isFinite(workCoordOffset.y);
    if (offsetKnown && (workCoordOffset.x !== 0 || workCoordOffset.y !== 0)) {
      store.addConsoleLine(
        `Work origin set. Previous offset was X${workCoordOffset.x.toFixed(3)} Y${workCoordOffset.y.toFixed(3)}. Run G92.1 to clear offset.`,
        "info"
      );
    }
    // No ok: the controller did not take the G92, so the known offset stands.
    if (!responses.includes("ok")) return;
    // N5: only a fresh machine-frame report gives the exact MPos. Otherwise the
    // offset is unknown (NaN, never 0) until the next WCO: field, so jogTo's
    // offset refusal applies instead of a zero it cannot vouch for.
    // The same when a reset went out while the line was on its way.
    const trusted =
      !store.statusStale && store.positionKind === "machine" && resets === originResets();
    if (!trusted) {
      store.setWorkCoordOffset({ x: NaN, y: NaN });
      return;
    }
    const mpos = store.machinePosition;
    store.setWorkCoordOffset({ x: mpos.x, y: mpos.y }); // S3: G92 X0 Y0 makes WCO equal to MPos
  },

  /** Go back to the bed corner as the work origin. True once the machine has
   *  confirmed it: its report already says zero, or it answered `ok` to `G92.1`.
   *  The offset is then unknown until the next report. False changes nothing: the
   *  origin may still be there, and so is any question about it. An origin stored
   *  in the controller with `G10` stays, and the next report shows it. */
  async useBedCorner(): Promise<boolean> {
    if (forgetReportedZero()) return true;
    const responses = await this.send("G92.1");
    if (!answeredOk(responses)) return false;
    useStore.getState().setWorkCoordOffset({ x: NaN, y: NaN });
    return true;
  },

  async softReset(): Promise<void> {
    provisionalRevoke();
    try {
      await this.sendByte(0x18); // Ctrl+X
    } catch {
      useStore.getState().addConsoleLine("Soft reset send failed", "error");
      return;
    }
    noteOriginReset();
    const store = useStore.getState();
    store.addConsoleLine("Soft reset sent", "info");
    await this.pollStatus();
  },

  async feedHold(): Promise<void> {
    try {
      await this.sendByte(0x21); // '!'
    } catch {
      useStore.getState().addConsoleLine("Feed hold send failed", "error");
      return;
    }
    useStore.getState().setMachineState("hold");
  },

  async cycleResume(): Promise<void> {
    try {
      await this.sendByte(0x7e); // '~'
    } catch {
      useStore.getState().addConsoleLine("Cycle resume send failed", "error");
      return;
    }
    useStore.getState().setMachineState("run");
  },

  /**
   * Emergency stop — invokes B1's native `serial_stop` (2026-09-20 DECISIONS ruling).
   *
   * `serial_stop` sends `0x18` immediately: no feed hold, no M5, no ack wait.
   * The Rust side handles single-flight coalescing, cooperative abort, session
   * bookkeeping, and banner observation. This TS wrapper surfaces the result
   * messages to the console and updates the store.
   *
   * The old sequence (`!` → settle → `0x18` → re-poll → conditional M5) is
   * deleted per the ruling: "Abort sends 0x18 immediately — no feed hold,
   * no M5, no ack wait."
   *
   * Resolves true when native says the reset went out (confirmed or not).
   */
  async emergencyStop(): Promise<boolean> {
    const store = useStore.getState();
    provisionalRevoke();
    store.addConsoleLine("Emergency stop initiated", "warning");
    // Bindings only: nothing runs ahead of the dispatch.
    let attempt = 0;
    let sentOn: number | null = null;

    try {
      const reply = invoke<{
        outcome: string;
        messages: string[];
        epochBefore?: number;
        epochAfter?: number;
        epoch?: number;
        error?: string;
      }>("serial_stop");
      // The connection the dispatch was made on. Nothing may come between it
      // and the line above.
      sentOn = connId;
      stopReserve();
      attempt = beginStopAttempt(sentOn);
      const result = await reply;

      // Surface every message from the native stop. All messages carry
      // "Beam state unqualified" per the Rust side — honest about what
      // the TS layer cannot know.
      for (const msg of result.messages) {
        const isError = result.outcome === "submissionFailed";
        store.addConsoleLine(msg, isError ? "error" : "warning");
      }

      settleStopAttempt(attempt, sentOn, connId, result);
      // A late failure from an earlier connection says nothing about this one.
      if (result.outcome === "submissionFailed" && sentOn === connId) {
        store.setMachineState("alarm");
      }
      const resetSent = result.outcome === "confirmed" || result.outcome === "submittedUnconfirmed";
      if (resetSent && sentOn === connId) noteOriginReset();
      return resetSent;
    } catch (e) {
      // invoke rejected — Tauri IPC failure, port already gone, etc.
      if (attempt) settleStopAttempt(attempt, sentOn, connId, { rejected: String(e) });
      if (sentOn === null || sentOn === connId) store.setMachineState("alarm");
      store.addConsoleLine(
        `E-stop send failed: ${String(e)}. Beam state unqualified — use the machine's physical stop.`,
        "error"
      );
      return false;
    } finally {
      if (sentOn !== null) stopRelease(attempt); // out of the ledger, exactly once
    }
  },

  /** Send $32=1 to enable GRBL laser mode, then read it back. The flag is
   * set only by the readback (applyLaserModeReadback). Returns the flag. */
  async enableLaserMode(): Promise<boolean> {
    const store = useStore.getState();
    try {
      // S1: this write bypasses send(), so invalidate explicitly.
      invalidateGrblSettings();
      store.addConsoleLine("$32=1", "sent");
      const c = connId;
      let outcome: SendOutcome;
      try {
        outcome = await invokeMachine<SendOutcome>("serial_send", { command: "$32=1", conn: c });
      } finally {
        // S1 W1: invalidate again once the write has settled (this
        // connection's write only).
        if (c === connId) invalidateGrblSettingsSilently();
      }
      if (staleResult(c, outcome)) return false;
      for (const d of outcome.drained) surfaceUnsolicited(d);
      await this.readbackGrblSettings({ laserModeOnly: true });
      const enabled = useStore.getState().grblLaserMode;
      if (enabled) {
        store.addConsoleLine("$32=1 — laser mode enabled", "info");
      } else if (!useStore.getState().powerScaleUnread) {
        store.addConsoleLine(
          `$32=1 may not have been accepted. Re-check with $$ in the console. Response: ${outcome.responses.join(", ")}; readback did not show $32=1`,
          "warning"
        );
      }
      return enabled;
    } catch (e) {
      store.addConsoleLine(`Failed to enable laser mode: ${e}`, "error");
      return false;
    }
  },

  /** S1: send `$$` and parse it. Does NOT reset homing. A readback that never
   * returned clears laser mode (fail-closed). Returns true when the response
   * parsed as settings. `laserModeOnly` (W3) applies $32 and $30 and nothing else. */
  async readbackGrblSettings(opts?: { laserModeOnly?: boolean }): Promise<boolean> {
    const store = useStore.getState();
    const gen = settingsGeneration;
    const c = connId;
    try {
      store.addConsoleLine("$$", "sent");
      const outcome = await invokeMachine<SendOutcome>("serial_send", { command: "$$", conn: c });
      if (staleResult(c, outcome)) return false;
      for (const d of outcome.drained) surfaceUnsolicited(d);
      if (opts?.laserModeOnly) {
        applyLaserModeReadback(outcome.responses, gen);
        return outcome.responses.some((l) => /^\$\d+=/.test(l));
      }
      return parseSettingsResponses(outcome.responses, gen);
    } catch (e) {
      if (c !== connId) return false;
      applyLaserModeReadback([], gen);
      store.addConsoleLine(`Failed to query GRBL settings: ${e}`, "error");
      return false;
    }
  },

  /** S3 kerf-f1 (b): the operator's bed confirmation, the only writer of the
   *  memory. Returns false (and says why) when the size is refused. */
  confirmBedSize(w: number, h: number): boolean {
    const store = useStore.getState();
    if (!validBedSize(w, h)) {
      store.addConsoleLine(
        "Bed size not set — enter a width and height in mm, both above 0.",
        "error"
      );
      return false;
    }
    noteLastBed(w, h);
    store.setWorkspaceSize(w, h);
    store.setOriginUnchecked(false);
    store.setWorkspaceVerified(true);
    if (bedKey && writeRememberedBed(bedKey, w, h)) {
      markBed("confirmed");
      store.addConsoleLine(
        `Bed size ${w} × ${h} mm confirmed. Kerf will remember it for this machine.`,
        "info"
      );
    } else if (bedKey) {
      markBed("session");
      store.addConsoleLine(
        `Bed size ${w} × ${h} mm confirmed for this session. Kerf couldn't save it for next time, so it will ask again next time you connect.`,
        "warning"
      );
    } else {
      markBed("session");
      store.addConsoleLine(
        `Bed size ${w} × ${h} mm confirmed for this session. Kerf couldn't read this machine's settings, so it will ask again next time you connect.`,
        "info"
      );
    }
    return true;
  },

  /** Query $$ and apply $30/$32/$120-131. Returns true when the response
   * parsed as settings (at least one `$N=V` line) — the $32 warning and the
   * "unverified" fallback in connect() key off this. */
  async queryGrblSettings(): Promise<boolean> {
    // Homed is native (reset per connection there) and arrives by snapshot.
    return this.readbackGrblSettings();
  },
};

export interface ConnectionError {
  message: string;
  suggestions: string[];
}

function categorizeConnectionError(raw: string): ConnectionError {
  const lower = raw.toLowerCase();

  if (lower.includes("permission") || lower.includes("access denied") || lower.includes("eacces")) {
    return {
      message: "Permission denied on serial port",
      suggestions: [
        "Close other programs using the port (e.g. Arduino IDE)",
        "Check your user has permission to access serial devices",
        "Try unplugging and reconnecting the USB cable",
      ],
    };
  }

  if (
    lower.includes("not found") ||
    lower.includes("no such file") ||
    lower.includes("does not exist")
  ) {
    return {
      message: "Serial port not found",
      suggestions: [
        "Verify USB cable is connected",
        "Try a different USB port",
        "Click Refresh to rescan available ports",
        "Check if the device driver is installed",
      ],
    };
  }

  if (lower.includes("busy") || lower.includes("in use") || lower.includes("resource")) {
    return {
      message: "Port is busy or in use",
      suggestions: [
        "Close other programs using this port (Arduino IDE, PuTTY, etc.)",
        "Unplug and reconnect the USB cable",
        "Try restarting the application",
      ],
    };
  }

  if (lower.includes("timeout") || lower.includes("timed out")) {
    return {
      message: "Connection timed out",
      suggestions: [
        "Verify baud rate is 115200 (standard for GRBL)",
        "Check that the controller is powered on",
        "Try unplugging and reconnecting the USB cable",
      ],
    };
  }

  // Generic fallback
  return {
    message: `Connection failed: ${raw}`,
    suggestions: [
      "Check COM port selection",
      "Verify baud rate (115200 for GRBL)",
      "Confirm USB cable is connected",
      "Try unplugging and reconnecting",
    ],
  };
}

// Test-only reset for the module-level failure counter.
// Not imported anywhere in production code.
export function _testResetPollFailures(): void {
  consecutivePollFailures = 0;
}

// S3 test-only reset: module-level jog-in-flight and bed-memory state would
// otherwise leak between tests that share this module instance.
// Not imported anywhere in production code.
export function _testResetJogAndBedState(): void {
  connectedPort = null;
  bedKey = null;
  bedSource = null;
  lastBed = null;
}
