//! Session-level admission fence for the serial command layer.
//!
//! `SerialSession` tracks connection epochs, job phases, submission permits,
//! and the stop operation. It is a field of `SerialInner` — NOT a lock itself.
//! Its fields are atomics plus small leaf mutexes.
//!
//! ## Epoch
//!
//! Incremented on connect, on confirmed stop, and on disconnect. A stale epoch
//! makes a job begin or a per-line write refuse without touching the wire.
//!
//! ## Phase
//!
//! `Disconnected` → `Idle` (connect) → `Active` (job begin) → `Stopping`
//! (stop) → `Idle` (confirmed) or `Unknown` (unconfirmed).
//!
//! ## Submission permit
//!
//! Admission is a phase + epoch check (`check_admission`). The check that
//! counts is made inside the `submit` critical section by `admit_and_write`,
//! atomically with the job line's single `write()` call. See "Job-line
//! admission" below.
//!
//! ## Stop operation
//!
//! Sends `0x18` immediately per the 2026-09-20 DECISIONS ruling (no feed hold,
//! no M5, no ack wait). `0x18` is idempotent and realtime; the stop takes no
//! epoch precondition. Single-flight: a second stop call while the first is
//! observing is a JOINER — it waits for the first to finish, returns
//! `last_stop`, and sends no byte at all. `send_claimed_stop` is the only
//! production writer of an abort `0x18`; no path re-sends it. Only a claimed
//! stop reaches it: `serial_stop_inner`, or `serial_stop_if_unsettled`, which
//! claims under `submit` and only when something may still be going.
//!
//! ## Job-line admission (RF-15, submission critical section)
//!
//! Every job line carries the epoch of the admitted job. **Invariant: every
//! job-epoch write goes through `admit_and_write`.** Both production send
//! paths (`serial_send` with `job_epoch`, `serial_stream_job` per line in the
//! buffered pump) run `permit_precheck` before
//! waiting on the command lock (fast-fail only) and `try_permit_begin` while
//! holding the command lock, before any drain (non-authoritative: it only
//! spares a refused send the drain). The authoritative check is inside
//! `admit_and_write`. A refused line returns a `refused: not-admitted:`
//! contract string and writes nothing.
//!
//! The same hold then asks whether the machine is homed (`check_homing`, relay
//! kerf-own-native-gate): `refused: job-not-homed:`, `job-homing-unread:` or,
//! for the job's own `$H`, `job-locked:`. The job stays admitted; the page
//! sends the one stop, or none when an alarm ended the job.
//!
//! The check runs for every line, and knows only what Kerf has read by then:
//!
//! - Per line, each line has its own drain first, so a restart whose banner has
//!   come in whole is known before the next line.
//! - Buffered, the port is drained once, before the first line. After that the
//!   pump reads one answer, writes what fits, and reads the next. A banner behind
//!   unread `ok`s is not known yet, and lines can still be written to the
//!   restarted controller: at most one RX budget (127 bytes). The banner then
//!   ends the job.
//!
//! ### Ordering argument
//!
//! - The writer, holding `submit`: check admission → one `write()` of the
//!   line → drop `submit`. The flush (`tcdrain`), reads and emits happen
//!   after the lock is dropped.
//! - The stop's Step 2, holding `submit` then `admitted_job`: phase Stopping,
//!   `admitted_job` cleared → drop both → later, `0x18`.
//! - A writer holding `submit` finishes its `write()` before the stop can
//!   close admission, so its bytes are queued before the stop's `0x18`. A
//!   writer taking `submit` after the stop released it sees admission closed
//!   and is refused with nothing written. No interleaving puts job bytes after
//!   the stop's `0x18`.
//! - **Assumption:** the writer and realtime handles are one tty
//!   (`try_clone` = `F_DUPFD_CLOEXEC`) with one kernel output queue, so bytes
//!   reach the wire in `write(2)` order.
//! - **Bound (premise):** `submit` covers the line's `write_all` (normally
//!   one `write(2)` after `POLLOUT` on a blocking fd). Buffered job lines are
//!   capped at 127 bytes (the RX budget); per-line job lines are uncapped but
//!   GRBL-sized, far below the driver buffer. Ordering never depends on
//!   length: the whole `write_all` runs under `submit`. Only the latency bound
//!   depends on it: the hold is one port timeout (1000 ms) per partial write,
//!   so a line past the driver buffer stretches it by one timeout per extra
//!   write. `write()` returns on enqueue, not on transmit. The stop never
//!   waits on the controller, an acknowledgement, or transmission.
//! - **Close under the lock:** the stop's admission close is
//!   `close_admission`, which takes the `submit` guard by reference, so the
//!   caller must hold it while phase and `admitted_job` are written (a
//!   barrier-only take-and-drop would let a writer pass the check in the gap).
//! - **Lock order:** `command` → `submit` → `trust` → {`admitted_job`,
//!   `snapshot`} (leaves; `admitted_job` may nest `snapshot` in
//!   `set_disconnected`), plus `realtime` → `trust` (connect install, a
//!   realtime byte's connection check, and the stamp of Kerf's own reset).
//!   Nothing takes `submit` while holding `realtime`, `trust` or a leaf.
//!   Every holder of `trust` releases it before any I/O. Every acquisition
//!   recovers from poison, so a panicked writer never stops STOP.
//!
//! ## Motion trust (relay kerf-safety-motion-trust, B1)
//!
//! `trust: Mutex<MotionTrust>` records what the native layer has SEEN, so a
//! later batch can admit a jog only from a clean home, a post-motion
//! observation, mm units and the current connection. B1 keeps the state and
//! never refuses anything:
//!
//! - `conn_id`: issued at connect install (under `command` + `realtime`),
//!   zeroed at disconnect (under `command`).
//! - `trust_epoch`: advanced by every position-invalidating event: a noted
//!   Banner, ALARM line or `<Alarm…>` frame on ANY read path (the `on_line`
//!   hook), STOP's `close_admission`, a raw `0x18`/`0x85` (bumped under
//!   `submit`), a `$H…` write, a frame-affecting settings write, `$RST=`, a
//!   motion send that fails after its write, connect and disconnect.
//! - `homed_at`: the epoch at which a plain `$H` returned `ok` with no
//!   invalidating line during its call.
//! - The motion ledger: `motion_pending` (RAII-counted motion sends, counted
//!   before the `command` wait) and `motion_writes` (bumped at each motion
//!   write, clearing `observed`). Job lines are motion.
//! - `observed`: the observation barrier's frame (`serial.rs`, run from the
//!   status poll), current only while connection, epoch and write count all
//!   still match and it was a literal Idle with a finite MPos.
//! - `units_mm`: the `conn_id` at which `$$` returned `$13=0`; cleared by any
//!   settings write, `$RST=`, a `$$` without it, and connect/disconnect.
//!
//! Facts kept from relay kerf-own-native-facts. `check_homing` refuses job lines
//! on `homing` and the lock; `serial_stop_if_unsettled` reads the rest:
//!
//! - `homing`: `$22` from every `$$` that ended in `ok`. Missing, unreadable
//!   or contradicting is `Unread`, and so is a new connection, a settings
//!   write or `$RST=`. A `$$` that did not end in `ok` changes nothing.
//! - The lock: `locked`, `lock_from_kerf` (a banner within
//!   `KERF_RESET_BANNER_MS` of Kerf's own reset, no good report since) and
//!   `other_alarm` (any alarm but a plain 3, a line that may have been one, or
//!   a lock Kerf did not cause that was there when Kerf sent a reset; only a
//!   completed home clears it).
//! - What may still be going: `moving` (a motion write with no literal Idle
//!   observed since) and `lit` (a console `M3`/`M4` with no `M5` answered
//!   `ok`). STOP's `close_admission`, a raw `0x18`, connect and disconnect
//!   clear both. `unsettled()` reads them for `serial_stop_if_unsettled`.
//!
//! Ending a job (`serial_job_end`) moves Active→Idle only (CAS); it never
//! overwrites Unknown.

use serde::{Deserialize, Serialize};
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::grbl_status::{GrblSnapshot, HomingSetting, MachineState, PositionKind};
use super::serial_pump::LineClass;

/// Phase of the serial session.
pub const PHASE_DISCONNECTED: u8 = 0;
pub const PHASE_IDLE: u8 = 1;
pub const PHASE_ACTIVE: u8 = 2;
pub const PHASE_STOPPING: u8 = 3;
pub const PHASE_UNKNOWN: u8 = 4;

/// Result of a stop operation. Serialized for the TS side (B4 consumes this).
/// The `tag = "outcome"` with `rename_all = "camelCase"` camelCases variant
/// names only. Field names use explicit `#[serde(rename)]` for TS compatibility.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum StopResult {
    /// Reset banner observed within the deadline.
    Confirmed {
        #[serde(rename = "epochBefore")]
        epoch_before: u64,
        #[serde(rename = "epochAfter")]
        epoch_after: u64,
        messages: Vec<String>,
    },
    /// `0x18` sent but banner not observed within the deadline.
    SubmittedUnconfirmed { epoch: u64, messages: Vec<String> },
    /// `0x18` write failed (both attempts).
    SubmissionFailed {
        epoch: u64,
        error: String,
        messages: Vec<String>,
    },
}

impl StopResult {
    /// Console messages this result carries. Used by B4's TS-side display.
    #[allow(dead_code)]
    pub fn messages(&self) -> &[String] {
        match self {
            StopResult::Confirmed { messages, .. } => messages,
            StopResult::SubmittedUnconfirmed { messages, .. } => messages,
            StopResult::SubmissionFailed { messages, .. } => messages,
        }
    }
}

/// Stable prefix of every job-line refusal. TS (`connection.ts`
/// `PERMIT_REFUSED_PREFIX`) matches it with `startsWith`.
pub(crate) const REFUSED_PREFIX: &str = "refused:";

/// Refusal: the session is not in the Active phase.
pub(crate) fn refused_not_active(phase: u8) -> String {
    format!(
        "{REFUSED_PREFIX} not-admitted: session not active (phase={})",
        phase_name(phase)
    )
}

/// Refusal: the line's job epoch is not the admitted job.
pub(crate) fn refused_epoch_mismatch(job: u64, admitted: Option<u64>) -> String {
    let admitted = match admitted {
        Some(n) => n.to_string(),
        None => "none".to_string(),
    };
    format!("{REFUSED_PREFIX} not-admitted: epoch mismatch (job {job}, admitted {admitted})")
}

/// What a job line is to the homing rule (`check_homing`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum JobLine {
    /// Exactly `M5`. It cannot move the head or raise power, so it always
    /// passes: a job sends it before it homes.
    LaserOff,
    /// Exactly `$H`, the job's own home.
    Home,
    /// Every other line, `M5 S100`, `M5 G0 X1`, `$HX` and `G21` included.
    Other,
}

impl JobLine {
    /// `line` as it goes on the wire, without its line end.
    pub(crate) fn of(line: &str) -> Self {
        match line {
            "M5" => JobLine::LaserOff,
            "$H" => JobLine::Home,
            _ => JobLine::Other,
        }
    }
}

/// Type alias to avoid clippy::type_complexity on the observer.
type SessionObserver = Box<dyn Fn(&str) + Send + Sync>;

/// The session-level admission fence. Lives as a field of `SerialInner`.
pub struct SerialSession {
    /// Connection epoch — incremented on connect, confirmed stop, disconnect.
    pub(crate) epoch: AtomicU64,
    /// Phase: disconnected=0, idle=1, active=2, stopping=3, unknown=4.
    pub(crate) phase: AtomicU8,
    /// The epoch at which the current job was admitted. None if no job.
    pub(crate) admitted_job: Mutex<Option<u64>>,
    /// True while a stop operation is in the observation phase (RAII-guarded).
    pub(crate) stop_in_flight: AtomicBool,
    /// Set by ANY body that reads a Banner line while `stop_in_flight` is true.
    pub(crate) banner_observed: AtomicBool,
    /// Submission critical section: held only across a job line's admission
    /// check plus its single `write()` call (`admit_and_write`), and by the
    /// stop's admission close. Never held across a read, flush, drain, pump
    /// wait or emit. Lock order: `command` → `submit` → `trust` → `admitted_job`.
    pub(crate) submit: Mutex<()>,
    /// Result slot for joiners — written by the stop, read+cleared by the joiner.
    pub(crate) last_stop: Mutex<Option<StopResult>>,
    /// Session-event sink for tests. Production leaves this None.
    pub(crate) observer: Mutex<Option<SessionObserver>>,
    /// Set when an event-sink failure caused the stop (so the wrapper can
    /// distinguish sink failure from user cancel).
    pub(crate) sink_failed: AtomicBool,
    /// Monotonic status snapshot sequence counter.
    pub(crate) snapshot_seq: AtomicU64,
    /// Last parsed status snapshot. Leaf lock — never held while waiting on
    /// anything (lock-order table: leaf below `trust`, alongside
    /// admitted_job/last_stop/observer).
    pub(crate) snapshot: Mutex<Option<GrblSnapshot>>,
    /// Motion trust (see the module doc). Order: below `submit` and
    /// `realtime`, above the leaves. Never held across I/O. Take it only
    /// through `trust()`, which recovers poison.
    pub(crate) trust: Mutex<MotionTrust>,
    /// Test-only interleaving hook: called with a point name at the named
    /// schedule points (`test_point`). Production has no such field.
    #[cfg(test)]
    pub(crate) test_hook: Mutex<Option<TestHook>>,
}

/// A test interleaving hook (see `SerialSession::test_point`).
#[cfg(test)]
pub(crate) type TestHook = std::sync::Arc<dyn Fn(&str) + Send + Sync>;

impl Default for SerialSession {
    fn default() -> Self {
        Self {
            epoch: AtomicU64::new(0),
            phase: AtomicU8::new(PHASE_DISCONNECTED),
            admitted_job: Mutex::new(None),
            stop_in_flight: AtomicBool::new(false),
            banner_observed: AtomicBool::new(false),
            submit: Mutex::new(()),
            last_stop: Mutex::new(None),
            observer: Mutex::new(None),
            sink_failed: AtomicBool::new(false),
            snapshot_seq: AtomicU64::new(0),
            snapshot: Mutex::new(None),
            trust: Mutex::new(MotionTrust::default()),
            #[cfg(test)]
            test_hook: Mutex::new(None),
        }
    }
}

impl SerialSession {
    /// Test-only schedule point. The hook is cloned out and called with the
    /// hook mutex released, so a hook may drive other threads that reach
    /// their own points.
    #[cfg(test)]
    pub(crate) fn test_point(&self, name: &str) {
        let hook = self
            .test_hook
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(h) = hook {
            h(name);
        }
    }

    /// Emit a session event to the observer (if set).
    pub(crate) fn emit(&self, event: &str) {
        if let Ok(guard) = self.observer.lock() {
            if let Some(ref f) = *guard {
                f(event);
            }
        }
    }

    /// Increment epoch and return the new value.
    pub(crate) fn increment_epoch(&self) -> u64 {
        self.epoch.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Pre-drain admission check, made while holding the command lock before
    /// any drain. NON-AUTHORITATIVE: it only spares a refused send the drain
    /// (so a refusal here consumes no reader bytes). The check that counts is the
    /// one inside `admit_and_write`. Emits `permit_granted` on success, after
    /// the `admitted_job` guard is released.
    pub(crate) fn try_permit_begin(&self, epoch: Option<u64>) -> Result<(), String> {
        self.check_admission(epoch)?;
        self.emit("permit_granted");
        Ok(())
    }

    /// The submission critical section. Takes `submit`, checks admission for
    /// `epoch`, then that a machine that homes is homed (`check_homing`), and
    /// on success calls `write` (one `write_all` of the line bytes) before
    /// dropping `submit`. Returns the write's io result, or a `refused:`
    /// string with nothing written.
    ///
    /// The caller holds `command`, and every line it has read has been noted.
    /// That is all these checks know. `serial_send` drains the port right before
    /// each line. The buffered pump drained it before its first line only, so
    /// answers it has not read yet can be waiting (see the module doc).
    ///
    /// The caller flushes AFTER this returns, outside the lock, and emits
    /// nothing while it is held. **Every job-epoch write goes through here.**
    ///
    /// Bound: the lock covers the line's `write_all`. Ordering never depends
    /// on line length; the hold is one port timeout (1000 ms) per partial
    /// write (buffered lines are capped at 127 bytes, per-line lines are
    /// uncapped but GRBL-sized, far below the driver buffer).
    pub(crate) fn admit_and_write(
        &self,
        epoch: u64,
        line: JobLine,
        write: impl FnOnce() -> io::Result<()>,
    ) -> Result<io::Result<()>, String> {
        #[cfg(test)]
        let _rk = lock_rank::hold(lock_rank::SUBMIT, "submit");
        let _submit = self.submit.lock().unwrap_or_else(|e| e.into_inner());
        self.check_admission(Some(epoch))?;
        self.check_homing(line)?;
        Ok(write())
    }

    /// The homing rule for a job line (caller holds `submit`). Decided only
    /// from what native read itself: a machine whose `$22=0` was read on this
    /// connection is asked nothing, any other must be homed in the current
    /// trust epoch. `$H` is how a job gets there, but not out of a lock Kerf's
    /// own reset does not explain: the head may be against its end.
    fn check_homing(&self, line: JobLine) -> Result<(), String> {
        let t = self.trust();
        let code = match line {
            JobLine::LaserOff => return Ok(()),
            JobLine::Home if t.locked && !t.reset_lock() => "job-locked",
            JobLine::Home => return Ok(()),
            JobLine::Other if t.homed() || t.homing == HomingSetting::Off => return Ok(()),
            JobLine::Other if t.homing == HomingSetting::On => "job-not-homed",
            JobLine::Other => "job-homing-unread",
        };
        Err(refusal(code))
    }

    /// Tests: a machine that does not home, as if `$22=0` had been read. A rig
    /// whose job is not about homing says so with this.
    #[cfg(test)]
    pub(crate) fn state_no_homing(&self) {
        self.trust().homing = HomingSetting::Off;
    }

    /// Pre-lock fast-fail: phase + epoch, no generation capture. An
    /// optimisation only; the check inside `admit_and_write` is the one that
    /// counts. Emits `permit_prechecked` on success.
    pub(crate) fn permit_precheck(&self, epoch: u64) -> Result<(), String> {
        self.check_admission(Some(epoch))?;
        self.emit("permit_prechecked");
        Ok(())
    }

    /// Shared phase + epoch check. The `admitted_job` guard is dropped before
    /// returning, so callers may emit afterwards (no leaf under leaf).
    fn check_admission(&self, epoch: Option<u64>) -> Result<(), String> {
        let current_phase = self.phase.load(Ordering::SeqCst);
        if current_phase != PHASE_ACTIVE {
            return Err(refused_not_active(current_phase));
        }
        if let Some(ep) = epoch {
            #[cfg(test)]
            let _rk = lock_rank::hold(lock_rank::ADMITTED_JOB, "admitted_job");
            let admitted = *self.admitted_job.lock().unwrap_or_else(|e| e.into_inner());
            if admitted != Some(ep) {
                return Err(refused_epoch_mismatch(ep, admitted));
            }
        }
        Ok(())
    }

    /// The stop's admission close: phase Stopping and `admitted_job` cleared.
    /// `_held` is the `submit` guard: the caller must HOLD `submit` across
    /// this call (not take-and-drop it as a barrier), or a writer could pass
    /// `check_admission` in the gap and write after the stop's `0x18`.
    pub(crate) fn close_admission(&self, _held: &std::sync::MutexGuard<'_, ()>) {
        #[cfg(test)]
        assert!(
            self.submit.try_lock().is_err(),
            "close_admission: submit must be held while admission closes"
        );
        // Motion trust: a STOP invalidates position, before its `0x18`. It
        // also answers for whatever was still going, in this same hold, so a
        // second stop that waited on `submit` finds nothing left to stop.
        {
            let mut t = self.trust();
            t.bump();
            t.clear_going();
        }
        #[cfg(test)]
        let _rk = lock_rank::hold(lock_rank::ADMITTED_JOB, "admitted_job");
        let mut aj = self.admitted_job.lock().unwrap_or_else(|e| e.into_inner());
        self.phase.store(PHASE_STOPPING, Ordering::SeqCst);
        *aj = None;
    }

    /// Unconditional Idle store: connect ONLY. No stop path may call this.
    pub(crate) fn set_idle_on_connect(&self) {
        self.phase.store(PHASE_IDLE, Ordering::SeqCst);
    }

    /// The stop's confirmed transition: Stopping→Idle by CAS. Returns false
    /// (leaving the phase alone) if anything moved it off Stopping, e.g. a
    /// concurrent disconnect storing Disconnected.
    pub(crate) fn set_idle_from_stopping(&self) -> bool {
        self.phase
            .compare_exchange(
                PHASE_STOPPING,
                PHASE_IDLE,
                Ordering::SeqCst,
                Ordering::SeqCst,
            )
            .is_ok()
    }

    /// Publish a parsed status snapshot. Enforces monotonic `(epoch, seq)`:
    /// a snapshot with a stale epoch or lower seq is silently dropped.
    /// `lock_epoch` is the epoch captured when the command lock was acquired
    /// (not the current epoch — prevents post-stop snapshots carrying pre-stop epochs).
    ///
    /// Returns the parsed frame (published or not), so the observation
    /// barrier can build its observation from exactly the frame it read.
    pub(crate) fn publish_snapshot(&self, raw: &str, lock_epoch: u64) -> Option<GrblSnapshot> {
        let seq = self.snapshot_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let parsed = super::grbl_status::parse_status_frame(raw, lock_epoch, seq)?;
        #[cfg(test)]
        let _rk = lock_rank::hold(lock_rank::SNAPSHOT, "snapshot");
        let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        // Monotonic: reject if epoch regressed or (same epoch, lower seq).
        if let Some(ref existing) = *guard {
            if lock_epoch < existing.epoch || (lock_epoch == existing.epoch && seq <= existing.seq)
            {
                return Some(parsed);
            }
        }
        *guard = Some(parsed.clone());
        Some(parsed)
    }

    /// Invalidate the snapshot (on stop or disconnect). The next reader sees None.
    pub(crate) fn invalidate_snapshot(&self) {
        #[cfg(test)]
        let _rk = lock_rank::hold(lock_rank::SNAPSHOT, "snapshot");
        let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }

    /// Read the current snapshot (if any). Returns a clone.
    ///
    /// The trust fields (`connId`, `trustEpoch`, `homed`, `unitsMm`,
    /// `motionPending`, `observedSeq`, `observedPos`, and `units`) are
    /// overlaid from the CURRENT trust state at read time, so every reader
    /// sees trust as it is now, not as it was when the frame arrived.
    pub(crate) fn read_snapshot(&self) -> Option<GrblSnapshot> {
        let view = self.trust_view();
        #[cfg(test)]
        let _rk = lock_rank::hold(lock_rank::SNAPSHOT, "snapshot");
        let guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone().map(|mut s| {
            view.apply(&mut s);
            s
        })
    }

    /// Transition to disconnected phase and reset state.
    pub(crate) fn set_disconnected(&self) {
        self.phase.store(PHASE_DISCONNECTED, Ordering::SeqCst);
        // Clear admitted job
        #[cfg(test)]
        let _rk = lock_rank::hold(lock_rank::ADMITTED_JOB, "admitted_job");
        let mut aj = self.admitted_job.lock().unwrap_or_else(|e| e.into_inner());
        *aj = None;
        // Invalidate snapshot: after disconnect + reconnect to a different
        // machine, stale position data must not be readable.
        self.invalidate_snapshot();
    }
}

// ---------------------------------------------------------------------------
// Motion trust (relay kerf-safety-motion-trust, B1): state, ledger, units,
// observation and the outbound grammar. B1 records; it never refuses.
// ---------------------------------------------------------------------------

/// Quiesce before the observation barrier's drain: the barrier waits until
/// this long after the last motion send returned. A hardware-qualified
/// parameter (owner card step 4): the assumption is that the owner's
/// controller starts a cycle within this window of the motion's `ok`.
pub(crate) const OBSERVE_QUIESCE_MS: u64 = 150;

/// Tolerance for "the same position" between a status frame and the
/// observation: GRBL prints MPos in mm to 3 decimals (`$13=0`), so a
/// stationary machine repeats the identical text. 0.002 mm is two print
/// steps: above any rounding of one fixed position, far below any real move.
pub(crate) const OBSERVE_SAME_POS_MM: f64 = 0.002;

/// Bound on the barrier's probe read: the first status frame after its `?`.
pub(crate) const OBSERVE_PROBE_MS: u64 = 500;

/// A banner read within this long of Kerf's own reset is that reset's banner.
pub(crate) const KERF_RESET_BANNER_MS: u64 = 5000;

/// One barrier observation: the status frame read after the barrier's own
/// probe, with the trust basis captured when the barrier began.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Observation {
    pub(crate) conn_id: u64,
    pub(crate) trust_epoch: u64,
    pub(crate) after_writes: u64,
    /// The frame's snapshot `seq`.
    pub(crate) seq: u64,
    /// Literal `Idle` with a finite MPos.
    pub(crate) idle_mpos: bool,
    /// The frame's MPos when `idle_mpos`.
    pub(crate) mpos: Option<[f64; 3]>,
}

/// Native motion-trust state. See the module doc.
#[derive(Debug, Default)]
pub(crate) struct MotionTrust {
    /// Current connection; 0 = disconnected.
    pub(crate) conn_id: u64,
    /// Advances on every position-invalidating event.
    pub(crate) trust_epoch: u64,
    /// `trust_epoch` at which a clean `$H` completed.
    pub(crate) homed_at: Option<u64>,
    /// Motion sends (jog, `$H`, console motion, job lines) entered and not
    /// returned.
    pub(crate) motion_pending: u32,
    /// Motion writes made (bumped at write).
    pub(crate) motion_writes: u64,
    /// The latest barrier observation.
    pub(crate) observed: Option<Observation>,
    /// `conn_id` at which `$13=0` was read.
    pub(crate) units_mm: Option<u64>,
    /// Last connection id issued (ids start at 1).
    pub(crate) last_conn_id: u64,
    /// When the last motion send returned (the barrier's quiesce anchor).
    pub(crate) last_motion_end: Option<Instant>,
    /// Job admissions made (bumped under `submit` by job begin). Part of the
    /// barrier's basis: a barrier that straddles a job admission records
    /// nothing (Razor B1 N1).
    pub(crate) job_admissions: u64,
    /// `$22` on this connection.
    pub(crate) homing: HomingSetting,
    /// When Kerf's last reset went out.
    pub(crate) reset_sent_at: Option<Instant>,
    /// The last banner was Kerf's own reset, and no good report came since.
    pub(crate) lock_from_kerf: bool,
    /// Since the last completed home: an alarm other than a plain 3, a line
    /// that may have been one, or a lock Kerf's reset found and did not cause.
    pub(crate) other_alarm: bool,
    /// The controller is, or may be, in its alarm lock.
    pub(crate) locked: bool,
    /// A motion write was made and no literal Idle was observed since.
    pub(crate) moving: bool,
    /// A console `M3`/`M4` was written and no console `M5` was answered `ok`.
    pub(crate) lit: bool,
}

impl MotionTrust {
    pub(crate) fn bump(&mut self) {
        self.trust_epoch += 1;
    }

    /// A reset, a connect or a disconnect: nothing Kerf sent is still going.
    fn clear_going(&mut self) {
        self.moving = false;
        self.lit = false;
    }

    /// The lock the controller is in is known to be Kerf's own reset's.
    fn reset_lock(&self) -> bool {
        self.locked && self.lock_from_kerf && !self.other_alarm
    }

    /// A reset banner. A controller that restarted by itself may be locked.
    fn note_banner(&mut self) {
        self.lock_from_kerf = self
            .reset_sent_at
            .is_some_and(|at| at.elapsed() <= Duration::from_millis(KERF_RESET_BANNER_MS));
        if !self.lock_from_kerf {
            self.locked = true;
        }
    }

    /// Kerf is about to reset. A lock that is already there and is not Kerf's
    /// own does not become so by this: its cause stays another alarm's until a
    /// completed home. Asked at the stamp, not at the banner, or the reset's
    /// own `ALARM:3` would count against it.
    fn stamp_reset(&mut self) -> Option<Instant> {
        if self.locked && !self.lock_from_kerf {
            self.other_alarm = true;
        }
        self.reset_sent_at.replace(Instant::now())
    }

    /// An alarm line or an Alarm frame. `other`: its number is not a plain 3.
    fn note_alarm(&mut self, other: bool) {
        self.locked = true;
        if other {
            self.other_alarm = true;
        }
    }

    pub(crate) fn homed(&self) -> bool {
        self.homed_at == Some(self.trust_epoch)
    }

    /// The observation, if it is still current: same connection, same
    /// epoch, no motion write since, and a literal Idle with MPos.
    pub(crate) fn current_observation(&self) -> Option<Observation> {
        self.observed.filter(|o| {
            o.conn_id == self.conn_id
                && o.trust_epoch == self.trust_epoch
                && o.after_writes == self.motion_writes
                && o.idle_mpos
        })
    }

    /// The lock evidence is left alone: a connect's own drain ran before this,
    /// and `other_alarm` outlives a connection.
    fn reset_for_connection(&mut self, conn_id: u64) {
        self.conn_id = conn_id;
        self.bump();
        self.homed_at = None;
        self.observed = None;
        self.units_mm = None;
        self.homing = HomingSetting::Unread;
        self.clear_going();
    }
}

/// Trust as serialised onto a snapshot (and read by tests).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct TrustView {
    pub(crate) conn_id: u64,
    pub(crate) trust_epoch: u64,
    pub(crate) homed: bool,
    pub(crate) units_mm: bool,
    pub(crate) motion_pending: bool,
    pub(crate) observed_seq: Option<u64>,
    pub(crate) observed_pos: Option<[f64; 3]>,
    pub(crate) homing: HomingSetting,
    pub(crate) reset_lock: bool,
}

impl TrustView {
    pub(crate) fn apply(&self, s: &mut GrblSnapshot) {
        s.conn_id = self.conn_id;
        s.trust_epoch = self.trust_epoch;
        s.homed = self.homed;
        s.units_mm = self.units_mm;
        s.motion_pending = self.motion_pending;
        s.observed_seq = self.observed_seq;
        s.observed_pos = self.observed_pos;
        s.homing = self.homing;
        s.reset_lock = self.reset_lock;
        // Kerf refuses rather than converts: `Inches` is never set.
        s.units = if self.units_mm {
            super::grbl_status::UnitsValidity::Mm
        } else {
            super::grbl_status::UnitsValidity::Unknown
        };
    }
}

/// The barrier's basis, captured when it begins (before its drain).
#[derive(Debug, Clone, Copy)]
pub(crate) struct BarrierBasis {
    pub(crate) conn_id: u64,
    pub(crate) trust_epoch: u64,
    pub(crate) motion_writes: u64,
    pub(crate) last_motion_end: Option<Instant>,
    pub(crate) job_admissions: u64,
}

/// `trust` guard: poison-recovering, rank-tracked in tests.
pub(crate) struct TrustGuard<'a> {
    g: MutexGuard<'a, MotionTrust>,
    #[cfg(test)]
    _rank: lock_rank::Token,
}

impl std::ops::Deref for TrustGuard<'_> {
    type Target = MotionTrust;
    fn deref(&self) -> &MotionTrust {
        &self.g
    }
}

impl std::ops::DerefMut for TrustGuard<'_> {
    fn deref_mut(&mut self) -> &mut MotionTrust {
        &mut self.g
    }
}

/// RAII count of one motion send in the ledger. Constructed before the
/// `command` wait; dropping it (every return path, panics included)
/// decrements `motion_pending` and stamps the quiesce anchor.
pub(crate) struct MotionGuard<'a> {
    session: &'a SerialSession,
}

impl Drop for MotionGuard<'_> {
    fn drop(&mut self) {
        let mut t = self.session.trust();
        t.motion_pending = t.motion_pending.saturating_sub(1);
        t.last_motion_end = Some(Instant::now());
    }
}

/// What a write did to trust, kept by the send for its after-pump step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WriteNote {
    /// `Some(h)`: a plain `$H` was written at epoch `h`.
    pub(crate) home_at: Option<u64>,
    /// The line counted as a motion write.
    pub(crate) motion: bool,
}

/// Frame-affecting settings keys: a write to one invalidates position
/// (direction, report units, limits/homing, steps/mm, max rate, accel,
/// travel).
pub(crate) fn frame_affecting_key(key: u32) -> bool {
    matches!(key, 3 | 13 | 20..=27 | 100..=102 | 110..=112 | 120..=122 | 130..=132)
}

/// `Some` when a `<…>` status frame's state field is `Alarm`: the text after
/// its colon, or `None` inside for a plain `Alarm`.
fn alarm_frame(line: &str) -> Option<Option<&str>> {
    let state = line.strip_prefix('<')?.split(['|', '>']).next()?;
    if state == "Alarm" {
        return Some(None);
    }
    state.strip_prefix("Alarm:").map(Some)
}

/// Two neighbouring letters of `ALARM`: what is left of a damaged one.
fn has_alarm_piece(text: &str) -> bool {
    ["AL", "LA", "AR", "RM"].iter().any(|p| text.contains(p))
}

/// A line that is no alarm as it reads, but may be one cut off, garbled or
/// run into another line. Used only as lock evidence, where doubt means "not
/// from Kerf". What a healthy controller sends, and a report the reset cut
/// short, must all be false here, or Kerf's own lock would never be known.
fn may_be_alarm(line: &str) -> bool {
    if let Some(frame) = line.strip_prefix('<') {
        let state = frame.split(['|', '>']).next().unwrap_or("");
        // No known state but Alarm starts with an A or holds such a piece.
        return state.is_empty()
            || state.starts_with('A')
            || has_alarm_piece(&state.to_ascii_uppercase())
            || has_alarm_piece(frame);
    }
    if line.starts_with("Grbl ") {
        return line.contains("ALARM");
    }
    if line.is_empty() || (line.starts_with('[') && line.ends_with(']')) {
        return false;
    }
    if has_alarm_piece(line) {
        return true;
    }
    if line.starts_with("error:") || line.starts_with('[') {
        return false;
    }
    // The tail of one: `M:1`, `:1`, `1`. Or its first letter alone.
    let head = line.trim_end_matches(|c: char| c.is_ascii_digit());
    matches!(head, "" | "A" | "M") || head.ends_with(':')
}

/// `$22` out of a `$$` reply that ended in `ok`. Missing, unreadable, or two
/// lines that disagree: `Unread`.
fn homing_from_settings(lines: &[String]) -> HomingSetting {
    let mut seen: Option<f64> = None;
    for line in lines {
        let Some(text) = line.trim().strip_prefix("$22=") else {
            continue;
        };
        let Some(value) = text.trim().parse::<f64>().ok().filter(|v| v.is_finite()) else {
            return HomingSetting::Unread;
        };
        if seen.is_some_and(|earlier| earlier != value) {
            return HomingSetting::Unread;
        }
        seen = Some(value);
    }
    let Some(value) = seen else {
        return HomingSetting::Unread; // no `$22` in the reply
    };
    if value == 0.0 {
        HomingSetting::Off
    } else {
        HomingSetting::On
    }
}

/// What a console line's `M` words ask of the laser.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LaserWord {
    /// `M3` or `M4`, whatever else the line says.
    On,
    /// `M5` and neither of those.
    Off,
}

/// The laser word in `cmd`, read as GRBL reads it (`M03`, `m 3`). A `$` line
/// carries none.
pub(crate) fn laser_word(cmd: &str) -> Option<LaserWord> {
    let n = normalize_grbl_line(cmd);
    if n.starts_with('$') {
        return None;
    }
    let mut found = None;
    for rest in n.split('M').skip(1) {
        let end = rest
            .find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '+' | '-')))
            .unwrap_or(rest.len());
        let Ok(value) = rest[..end].parse::<f64>() else {
            continue;
        };
        if value == 3.0 || value == 4.0 {
            return Some(LaserWord::On);
        }
        if value == 5.0 {
            found = Some(LaserWord::Off);
        }
    }
    found
}

impl SerialSession {
    /// The `trust` lock. Poison is recovered, so a panicked holder can never
    /// block STOP. Never hold it across I/O.
    pub(crate) fn trust(&self) -> TrustGuard<'_> {
        #[cfg(test)]
        let rank = lock_rank::hold(lock_rank::TRUST, "trust");
        let g = self.trust.lock().unwrap_or_else(|e| e.into_inner());
        TrustGuard {
            g,
            #[cfg(test)]
            _rank: rank,
        }
    }

    /// The `on_line` hook body: every line any native read path extracts.
    /// A Banner, an ALARM line, or a `<Alarm…>` status frame advances the
    /// trust epoch (revoking homed and any observation), and each says what it
    /// can about the alarm lock.
    pub(crate) fn trust_note_line(&self, line: &str, class: LineClass) {
        match class {
            LineClass::Banner => {
                let mut t = self.trust();
                t.bump();
                t.note_banner();
                if may_be_alarm(line) {
                    t.note_alarm(true);
                }
            }
            LineClass::Alarm => {
                let mut t = self.trust();
                t.bump();
                // Anything but a plain 3 counts, an unreadable number too.
                t.note_alarm(line != "ALARM:3");
            }
            LineClass::Status => match alarm_frame(line) {
                Some(number) => {
                    let mut t = self.trust();
                    t.bump();
                    // A plain `Alarm` names no cause, unless the frame was cut
                    // before its number or has an alarm line run into it.
                    let other = match number {
                        Some(n) => n != "3",
                        None => !line.contains(['|', '>']),
                    };
                    t.note_alarm(other || has_alarm_piece(line));
                }
                None => {
                    self.trust_note_status_frame(line);
                    if may_be_alarm(line) {
                        self.trust().note_alarm(true);
                    }
                }
            },
            _ => {
                if may_be_alarm(line) {
                    self.trust().note_alarm(true);
                }
            }
        }
    }

    /// A status frame that contradicts the current observation ends it
    /// (Razor b23 W2): a state other than literal Idle, a frame without a
    /// finite MPos, or an MPos more than `OBSERVE_SAME_POS_MM` from the
    /// observed one on any axis. The machine moved (or may be moving) by
    /// something Kerf did not count: a second client, a pendant, a button.
    /// The observation is cleared, so the barrier re-observes at the new
    /// position; the epoch is NOT bumped, because Kerf's own jog is followed
    /// by `<Jog…>` frames with no motion pending, and a bump would revoke the
    /// home after every jog.
    ///
    /// It also ends the lock evidence: this report is not an Alarm. A frame
    /// that cannot be read says nothing about being unlocked, so it only takes
    /// away the claim that a lock is Kerf's own.
    fn trust_note_status_frame(&self, line: &str) {
        let frame = super::grbl_status::parse_status_frame(line, 0, 0);
        let mut t = self.trust();
        t.lock_from_kerf = false;
        if frame
            .as_ref()
            .is_some_and(|f| !matches!(f.state, MachineState::Unknown(_)))
        {
            t.locked = false;
        }
        let Some(o) = t.observed else {
            return;
        };
        let agrees = frame.is_some_and(|f| {
            f.state == MachineState::Idle
                && f.position_kind == Some(PositionKind::MPos)
                && match (f.position, o.mpos) {
                    (Some(p), Some(q)) => p
                        .iter()
                        .zip(q.iter())
                        .all(|(a, b)| a.is_finite() && (a - b).abs() <= OBSERVE_SAME_POS_MM),
                    _ => false,
                }
        });
        if !agrees {
            t.observed = None;
        }
    }

    /// Advance the trust epoch (a raw jog cancel).
    pub(crate) fn trust_bump(&self) {
        self.trust().bump();
    }

    /// A raw `0x18` is on its way (caller holds `submit`): position is lost,
    /// and nothing sent before it is still going.
    pub(crate) fn trust_note_raw_reset(&self) {
        let mut t = self.trust();
        t.bump();
        t.clear_going();
    }

    /// Kerf's reset goes out now. Stamped just before the byte, so its banner
    /// cannot be read ahead of the stamp. Returns the stamp it replaced, for
    /// `trust_note_reset_failed`.
    pub(crate) fn trust_note_reset_sent(&self) -> Option<Instant> {
        self.trust().stamp_reset()
    }

    /// That reset could not be written: a banner after this is not Kerf's. An
    /// unexplained lock it marked stays marked, since it is still unexplained.
    pub(crate) fn trust_note_reset_failed(&self, earlier: Option<Instant>) {
        self.trust().reset_sent_at = earlier;
    }

    /// A connect is about to reset the controller by its line: what an
    /// earlier connection knew of the lock ends here, except `other_alarm`.
    pub(crate) fn trust_note_connect_reset(&self) {
        let mut t = self.trust();
        t.stamp_reset();
        t.locked = false;
        t.lock_from_kerf = false;
    }

    /// A line that will never be finished: its link closed, or a connect gave
    /// up on it.
    pub(crate) fn trust_note_cut_off(&self, bytes: &[u8]) {
        let text = String::from_utf8_lossy(bytes);
        self.trust_note_line(text.trim(), LineClass::Other);
    }

    /// A console line is about to be written (`On`), or was answered `ok`
    /// (`Off`).
    pub(crate) fn trust_note_laser(&self, word: LaserWord) {
        self.trust().lit = word == LaserWord::On;
    }

    /// Something Kerf sent may still be going: a job is admitted, or, with
    /// the session idle, a motion was never seen to end or the console left
    /// the laser on. Read it while holding `submit`: every stop clears it
    /// there (`close_admission`).
    pub(crate) fn unsettled(&self) -> bool {
        match self.phase.load(Ordering::SeqCst) {
            PHASE_ACTIVE => true,
            PHASE_IDLE => {
                let t = self.trust();
                t.moving || t.lit
            }
            _ => false,
        }
    }

    /// Connect install (caller holds `command` + `realtime`): a new
    /// connection id and a fresh, untrusted state.
    pub(crate) fn trust_on_connect(&self) -> u64 {
        let mut t = self.trust();
        t.last_conn_id += 1;
        let c = t.last_conn_id;
        t.reset_for_connection(c);
        c
    }

    /// Disconnect teardown (caller holds `command`).
    pub(crate) fn trust_on_disconnect(&self) {
        self.trust().reset_for_connection(0);
    }

    /// Count one motion send into the ledger. Call after classification and
    /// BEFORE the `command` wait, so sends queued on `command` all count.
    pub(crate) fn motion_enter(&self) -> MotionGuard<'_> {
        self.trust().motion_pending += 1;
        MotionGuard { session: self }
    }

    /// Record a line about to be written. `class` is `None` for a payload
    /// the grammar calls malformed (B1 still writes it, so it is treated as
    /// the worst case: motion, invalidating, units cleared). `job_line`
    /// marks a job line, which is always motion.
    pub(crate) fn trust_note_write(&self, class: Option<Outbound>, job_line: bool) -> WriteNote {
        let mut t = self.trust();
        let motion = job_line || class.is_none_or(|c| c.is_motion());
        if motion {
            t.motion_writes += 1;
            t.observed = None;
            t.moving = true;
        }
        let mut home_at = None;
        match class {
            Some(Outbound::Home) => {
                t.bump();
                home_at = Some(t.trust_epoch);
            }
            Some(Outbound::HomeAxis) => t.bump(),
            Some(Outbound::SettingsWrite { key, startup }) => {
                if !startup && frame_affecting_key(key) {
                    t.bump();
                }
                t.units_mm = None;
                t.homing = HomingSetting::Unread;
            }
            Some(Outbound::Reset) | None => {
                t.bump();
                t.units_mm = None;
                t.homing = HomingSetting::Unread;
            }
            _ => {}
        }
        WriteNote { home_at, motion }
    }

    /// A plain `$H` written at epoch `h` returned: grant only on a terminal
    /// `ok` with the epoch unchanged since the write.
    pub(crate) fn trust_note_home(&self, h: u64, ok_terminal: bool) {
        let mut t = self.trust();
        if ok_terminal && t.trust_epoch == h {
            t.homed_at = Some(h);
            // A completed home is the one thing that clears an alarm's mark.
            t.other_alarm = false;
            t.lock_from_kerf = false;
            t.locked = false;
        }
    }

    /// A `$$` returned. `lines` is `Some` only for a pump that returned `Ok`
    /// with a terminal `ok`. Units become mm only for a `$13=0` reply line
    /// with no `$13=` line of another value, on the current connection.
    /// `$22` is taken from the same reply; a `$$` that did not end in `ok`
    /// (a busy controller answers `error:8`) says nothing new about it.
    pub(crate) fn trust_note_settings_read(&self, lines: Option<&[String]>) {
        let mm = lines.is_some_and(|ls| {
            let mut zero = false;
            for l in ls {
                if let Some(v) = l.trim().strip_prefix("$13=") {
                    if v.trim() == "0" {
                        zero = true;
                    } else {
                        return false;
                    }
                }
            }
            zero
        });
        let mut t = self.trust();
        t.units_mm = if mm && t.conn_id != 0 {
            Some(t.conn_id)
        } else {
            None
        };
        if let Some(ls) = lines {
            t.homing = homing_from_settings(ls);
        }
    }

    /// A motion send's pump returned (caller still holds `command`): stamp
    /// the barrier's quiesce anchor before `command` is released, so a
    /// barrier that takes `command` next cannot see an older anchor.
    pub(crate) fn trust_note_motion_end(&self) {
        self.trust().last_motion_end = Some(Instant::now());
    }

    /// A motion send failed after its write (I/O, flush, missing terminal):
    /// position unknown.
    pub(crate) fn trust_note_motion_failure(&self) {
        self.trust().bump();
    }

    /// A job was admitted (caller holds `submit`): any observation predates
    /// it, and a barrier already under way (it holds `command`, which job
    /// begin does not take) must not re-populate it: the admission count is
    /// in the barrier's basis.
    pub(crate) fn trust_note_job_admitted(&self) {
        let mut t = self.trust();
        t.job_admissions += 1;
        t.observed = None;
    }

    /// True when the observation is not current (barrier needed).
    pub(crate) fn observation_stale(&self) -> bool {
        self.trust().current_observation().is_none()
    }

    /// Capture the barrier's basis, before its drain.
    pub(crate) fn barrier_basis(&self) -> BarrierBasis {
        let t = self.trust();
        BarrierBasis {
            conn_id: t.conn_id,
            trust_epoch: t.trust_epoch,
            motion_writes: t.motion_writes,
            last_motion_end: t.last_motion_end,
            job_admissions: t.job_admissions,
        }
    }

    /// Store the barrier's observation of `frame` against the basis captured
    /// at its start. Anything that moved during the barrier leaves it stale.
    pub(crate) fn record_observation(&self, basis: BarrierBasis, frame: &GrblSnapshot) {
        let idle_mpos = frame.state == MachineState::Idle
            && frame.position_kind == Some(PositionKind::MPos)
            && frame
                .position
                .is_some_and(|p| p.iter().all(|v| v.is_finite()));
        let o = Observation {
            conn_id: basis.conn_id,
            trust_epoch: basis.trust_epoch,
            after_writes: basis.motion_writes,
            seq: frame.seq,
            idle_mpos,
            mpos: if idle_mpos { frame.position } else { None },
        };
        let mut t = self.trust();
        // A job admitted during the barrier cleared `observed` without moving
        // the epoch or the write count; recording now would undo that clear.
        if t.job_admissions != basis.job_admissions {
            return;
        }
        t.observed = Some(o);
        // A literal Idle with no motion written since the barrier began.
        if t.current_observation().is_some() {
            t.moving = false;
        }
    }

    /// The trust fields as a snapshot carries them.
    pub(crate) fn trust_view(&self) -> TrustView {
        let t = self.trust();
        let cur = t.current_observation();
        TrustView {
            conn_id: t.conn_id,
            trust_epoch: t.trust_epoch,
            homed: t.homed(),
            units_mm: t.units_mm.is_some() && t.units_mm == Some(t.conn_id),
            motion_pending: t.motion_pending > 0,
            observed_seq: cur.map(|o| o.seq),
            observed_pos: cur.and_then(|o| o.mpos),
            homing: t.homing,
            reset_lock: t.reset_lock(),
        }
    }
}

/// Jog, connection and job-homing refusal codes. Each is written
/// `refused: <code>: <plain reason>`; TS shows the reason verbatim.
pub(crate) fn refusal(code: &str) -> String {
    let why = match code {
        "stale-connection" => {
            "this command was made for an earlier connection, so nothing was sent. Kerf has reconnected since."
        }
        "job-active" => "a job is running. Jogging waits until it ends.",
        "job-not-homed" => "the machine is not homed, so this job line was not sent.",
        "job-homing-unread" => {
            "Kerf hasn't read if this machine homes, so this job line was not sent."
        }
        "job-locked" => {
            "the machine is locked, and not by Kerf's own reset, so the job did not home it."
        }
        "stopping" => "a stop is in progress.",
        "not-homed" => {
            "Home the machine ($H) before jogging. Kerf jogs only from a completed Home, and a reset, an alarm, a stop, a reconnect or a machine-settings change since then needs a new Home."
        }
        "units" => {
            "Kerf has not read positions in mm ($13=0) from the machine on this connection since the last settings change. Send $$, or reconnect."
        }
        "motion-pending" => "another motion command is still in progress.",
        "not-observed" => {
            "Kerf is still waiting for the machine to report that it has stopped."
        }
        "stale-basis" => {
            "the position this jog was measured from is out of date. Press the arrow again."
        }
        _ => "refused.",
    };
    format!("{REFUSED_PREFIX} {code}: {why}")
}

impl SerialSession {
    /// The stale-connection check: `conn` must be the current connection.
    /// A disconnected session (`conn_id == 0`) has no handle either, so any
    /// caller reaching this without a handle already failed "Not connected".
    pub(crate) fn check_conn(&self, conn: u64) -> Result<(), String> {
        if self.trust().conn_id != conn {
            return Err(refusal("stale-connection"));
        }
        Ok(())
    }

    /// Jog admission (the enforcing gate). Takes `submit`, then `trust`, and
    /// checks every condition; on success counts the write (`motion_writes`,
    /// `observed = None`), releases `trust`, and calls `write` (the jog
    /// line's one `write_all`) while still holding `submit`. A STOP's
    /// `close_admission` needs `submit`, so it either ran entirely before the
    /// check (and the check refuses) or waits for this one write and then
    /// sends its `0x18` after the jog's bytes. A refusal writes nothing.
    pub(crate) fn admit_jog_and_write(
        &self,
        jog_basis: Option<u64>,
        write: impl FnOnce() -> io::Result<()>,
    ) -> Result<io::Result<()>, String> {
        #[cfg(test)]
        let _rk = lock_rank::hold(lock_rank::SUBMIT, "submit");
        let _submit = self.submit.lock().unwrap_or_else(|e| e.into_inner());
        {
            let mut t = self.trust();
            let job = {
                #[cfg(test)]
                let _rk = lock_rank::hold(lock_rank::ADMITTED_JOB, "admitted_job");
                self.admitted_job
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .is_some()
            };
            let phase = self.phase.load(Ordering::SeqCst);
            if job || phase == PHASE_ACTIVE {
                return Err(refusal("job-active"));
            }
            if phase == PHASE_STOPPING {
                return Err(refusal("stopping"));
            }
            if !t.homed() {
                return Err(refusal("not-homed"));
            }
            if t.units_mm != Some(t.conn_id) {
                return Err(refusal("units"));
            }
            if t.motion_pending != 1 {
                return Err(refusal("motion-pending"));
            }
            let Some(o) = t.current_observation() else {
                return Err(refusal("not-observed"));
            };
            if jog_basis != Some(o.seq) {
                return Err(refusal("stale-basis"));
            }
            t.motion_writes += 1;
            t.observed = None;
            t.moving = true;
        }
        #[cfg(test)]
        self.test_point("jog_before_write");
        Ok(write())
    }
}

// ---------------------------------------------------------------------------
// The outbound command grammar (`classify_outbound`). B1 is classify-only:
// the result drives trust bookkeeping; nothing is refused.
// ---------------------------------------------------------------------------

/// Classification of one outbound command line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Outbound {
    /// `$J=…`
    Jog,
    /// Exactly `$H`.
    Home,
    /// `$H…` other than `$H` (single-axis homing).
    HomeAxis,
    /// `$<n>=…` (`startup: false`) or `$N<n>=…` (`startup: true`, a stored
    /// startup line run after every reset). `key` is `u32::MAX` if `n`
    /// does not fit.
    SettingsWrite {
        key: u32,
        startup: bool,
    },
    /// `$$`
    SettingsRead,
    /// `$RST=…`
    Reset,
    /// G-code with an axis word, or `G28`/`G30`/`G38`.
    Motion,
    Other,
}

impl Outbound {
    pub(crate) fn is_motion(self) -> bool {
        matches!(
            self,
            Outbound::Jog | Outbound::Home | Outbound::HomeAxis | Outbound::Motion
        )
    }
}

/// Normalise as GRBL 1.1's line reader does before executing a line (and as
/// `normalizeGrblLine` does in `connection.ts`): drop `(…)` comments (an
/// unclosed `(` runs to the end), cut at `;`, delete every byte `<= 0x20`
/// and every `/`, upper-case.
pub(crate) fn normalize_grbl_line(cmd: &str) -> String {
    let mut no_parens = String::with_capacity(cmd.len());
    let mut in_comment = false;
    for ch in cmd.chars() {
        if in_comment {
            if ch == ')' {
                in_comment = false;
            }
        } else if ch == '(' {
            in_comment = true;
        } else {
            no_parens.push(ch);
        }
    }
    let code = no_parens.split(';').next().unwrap_or("");
    code.chars()
        .filter(|&c| c as u32 > 0x20 && c != '/')
        .collect::<String>()
        .to_ascii_uppercase()
}

/// `$<digits>=` → the key; `None` if the shape does not match.
fn settings_key(after_dollar: &str) -> Option<u32> {
    let digits: String = after_dollar
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() || !after_dollar[digits.len()..].starts_with('=') {
        return None;
    }
    Some(digits.parse::<u32>().unwrap_or(u32::MAX))
}

/// Motion rule for normalised G-code (ported from S3c's `isMotionCommand`):
/// an axis word (`[XYZABC][-+]?[.0-9]`), or `G` + zeros + `28`/`30`/`38`
/// not followed by a digit (`G28`, `G30`, `G38.2`; not `G280`).
fn is_motion_gcode(n: &str) -> bool {
    let b = n.as_bytes();
    for i in 0..b.len() {
        match b[i] {
            b'X' | b'Y' | b'Z' | b'A' | b'B' | b'C' => {
                let mut j = i + 1;
                if j < b.len() && (b[j] == b'-' || b[j] == b'+') {
                    j += 1;
                }
                if j < b.len() && (b[j] == b'.' || b[j].is_ascii_digit()) {
                    return true;
                }
            }
            b'G' => {
                let mut j = i + 1;
                while j < b.len() && b[j] == b'0' {
                    j += 1;
                }
                if j + 1 < b.len() {
                    let two = &b[j..j + 2];
                    if (two == b"28" || two == b"30" || two == b"38")
                        && !(j + 2 < b.len() && b[j + 2].is_ascii_digit())
                    {
                        return true;
                    }
                }
            }
            _ => {}
        }
    }
    false
}

/// The one outbound command grammar. `Err` is a malformed payload: a line
/// delimiter, a control byte, a non-ASCII byte, or a realtime character
/// (`?`, `!`, `~`), any of which makes the line mean something different to
/// GRBL than to a prefix check. From B2+B3, `serial_send` refuses an `Err`
/// with nothing written. (The buffered job pump still classifies its lines
/// with `.ok()` and records a malformed line as the worst case; its lines
/// are Kerf-generated and pinned by the fixture-grammar golden.)
pub(crate) fn classify_outbound(cmd: &str) -> Result<Outbound, String> {
    for b in cmd.bytes() {
        let why = match b {
            b'\r' | b'\n' => Some("line delimiter"),
            0x00..=0x1f => Some("control byte"),
            0x7f..=0xff => Some("non-ASCII byte"),
            b'?' | b'!' | b'~' => Some("realtime character"),
            _ => None,
        };
        if let Some(why) = why {
            return Err(format!(
                "{REFUSED_PREFIX} malformed: {why} (0x{b:02x}). Nothing was sent. Kerf sends one command per line, with no tabs or other control characters and none of the realtime characters ? ! ~ inside it. Retype the command without them."
            ));
        }
    }
    let n = normalize_grbl_line(cmd);
    let class = if n.starts_with("$J=") {
        Outbound::Jog
    } else if n == "$H" {
        Outbound::Home
    } else if n.starts_with("$H") {
        Outbound::HomeAxis
    } else if n.starts_with("$RST=") {
        Outbound::Reset
    } else if n == "$$" {
        Outbound::SettingsRead
    } else if let Some(rest) = n.strip_prefix("$N") {
        let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
        if rest[digits..].starts_with('=') {
            Outbound::SettingsWrite {
                key: rest[..digits].parse::<u32>().unwrap_or(u32::MAX),
                startup: true,
            }
        } else {
            Outbound::Other
        }
    } else if let Some(key) = n.strip_prefix('$').and_then(settings_key) {
        Outbound::SettingsWrite {
            key,
            startup: false,
        }
    } else if n.starts_with('$') {
        Outbound::Other
    } else if is_motion_gcode(&n) {
        Outbound::Motion
    } else {
        Outbound::Other
    };
    Ok(class)
}

// ---------------------------------------------------------------------------
// Lock-rank tracker (tests only, N13): a thread-local stack of held ranks.
// A blocking acquisition must rank strictly above everything this thread
// holds; an inversion panics. `try_lock` holds are recorded, not checked.
// ---------------------------------------------------------------------------
#[cfg(test)]
pub(crate) mod lock_rank {
    use std::cell::RefCell;

    pub(crate) const COMMAND: u8 = 1;
    pub(crate) const SUBMIT: u8 = 2;
    pub(crate) const REALTIME: u8 = 3;
    pub(crate) const TRUST: u8 = 4;
    pub(crate) const ADMITTED_JOB: u8 = 5;
    pub(crate) const SNAPSHOT: u8 = 6;

    thread_local! {
        static HELD: RefCell<Vec<(u8, &'static str)>> = const { RefCell::new(Vec::new()) };
    }

    pub(crate) struct Token {
        rank: u8,
    }

    /// A blocking acquisition of `name` at `rank`.
    pub(crate) fn hold(rank: u8, name: &'static str) -> Token {
        HELD.with(|h| {
            let h = &mut *h.borrow_mut();
            if let Some(&(r, n)) = h.iter().find(|(r, _)| *r >= rank) {
                panic!("lock-order inversion: taking {name} (rank {rank}) while holding {n} (rank {r}); held: {h:?}");
            }
            h.push((rank, name));
        });
        Token { rank }
    }

    /// A `try_lock` acquisition: recorded (so nested takes are checked
    /// against it), never checked itself (it cannot wait).
    pub(crate) fn hold_try(rank: u8, name: &'static str) -> Token {
        HELD.with(|h| h.borrow_mut().push((rank, name)));
        Token { rank }
    }

    /// Ranks this thread currently holds.
    #[allow(dead_code)]
    pub(crate) fn held() -> Vec<u8> {
        HELD.with(|h| h.borrow().iter().map(|(r, _)| *r).collect())
    }

    impl Drop for Token {
        fn drop(&mut self) {
            HELD.with(|h| {
                let h = &mut *h.borrow_mut();
                if let Some(i) = h.iter().rposition(|(r, _)| *r == self.rank) {
                    h.remove(i);
                }
            });
        }
    }
}

/// RAII guard for the `stop_in_flight` flag. Sets true on creation,
/// clears on Drop (panic-safe).
pub(crate) struct StopGuard<'a> {
    flag: &'a AtomicBool,
}

impl<'a> StopGuard<'a> {
    /// Begin a stop observation phase. Returns None if a stop is already in
    /// flight (the caller should join instead).
    pub(crate) fn begin(flag: &'a AtomicBool) -> Option<Self> {
        // If already true, another stop is in the observation phase.
        if flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            Some(Self { flag })
        } else {
            None
        }
    }
}

impl Drop for StopGuard<'_> {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

/// Human-readable phase name.
pub fn phase_name(phase: u8) -> &'static str {
    match phase {
        PHASE_DISCONNECTED => "disconnected",
        PHASE_IDLE => "idle",
        PHASE_ACTIVE => "active",
        PHASE_STOPPING => "stopping",
        PHASE_UNKNOWN => "unknown",
        _ => "invalid",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_result_serde_confirmed() {
        let result = StopResult::Confirmed {
            epoch_before: 1,
            epoch_after: 2,
            messages: vec![
                "STOP: 0x18 sent".to_string(),
                "STOP: reset confirmed. Controller reset confirmed. Beam state unqualified — verify visually.".to_string(),
            ],
        };
        let json = serde_json::to_string_pretty(&result).unwrap();
        let parsed: StopResult = serde_json::from_str(&json).unwrap();
        assert_eq!(result, parsed);
        // Pin the shape for B4's TS test
        assert!(json.contains("\"outcome\": \"confirmed\""), "json: {json}");
        assert!(json.contains("\"epochBefore\""), "json: {json}");
        assert!(json.contains("\"epochAfter\""), "json: {json}");
        assert!(json.contains("\"messages\""), "json: {json}");
    }

    #[test]
    fn stop_result_serde_submitted_unconfirmed() {
        let result = StopResult::SubmittedUnconfirmed {
            epoch: 3,
            messages: vec![
                "STOP: 0x18 sent".to_string(),
                "STOP: unconfirmed — use the machine's physical stop. Beam state unqualified — verify visually.".to_string(),
            ],
        };
        let json = serde_json::to_string_pretty(&result).unwrap();
        let parsed: StopResult = serde_json::from_str(&json).unwrap();
        assert_eq!(result, parsed);
        assert!(
            json.contains("\"outcome\": \"submittedUnconfirmed\""),
            "json: {json}"
        );
        assert!(!json.contains("inFlightWrite"), "json: {json}");
        assert!(json.contains("\"epoch\": 3"), "json: {json}");
    }

    #[test]
    fn stop_result_serde_submission_failed() {
        let result = StopResult::SubmissionFailed {
            epoch: 4,
            error: "write failed".to_string(),
            messages: vec![
                "STOP failed: could not send reset. Use the machine's physical emergency stop. Beam state unqualified.".to_string(),
            ],
        };
        let json = serde_json::to_string_pretty(&result).unwrap();
        let parsed: StopResult = serde_json::from_str(&json).unwrap();
        assert_eq!(result, parsed);
        assert!(json.contains("\"outcome\": \"submissionFailed\""));
    }

    #[test]
    fn stop_guard_raii() {
        let flag = AtomicBool::new(false);
        {
            let guard = StopGuard::begin(&flag);
            assert!(guard.is_some());
            assert!(flag.load(Ordering::SeqCst));
            // Second attempt should return None (single-flight)
            assert!(StopGuard::begin(&flag).is_none());
        }
        assert!(!flag.load(Ordering::SeqCst));
    }

    #[test]
    fn stop_guard_panic_safe() {
        let flag = AtomicBool::new(false);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = StopGuard::begin(&flag);
            panic!("simulated panic");
        }));
        assert!(result.is_err());
        assert!(!flag.load(Ordering::SeqCst));
    }

    #[test]
    fn try_permit_begin_refuses_non_active() {
        let session = SerialSession::default();
        session.phase.store(PHASE_IDLE, Ordering::SeqCst);
        assert!(session.try_permit_begin(None).is_err());
    }

    #[test]
    fn try_permit_begin_accepts_active() {
        let session = SerialSession::default();
        session.phase.store(PHASE_ACTIVE, Ordering::SeqCst);
        *session.admitted_job.lock().unwrap() = Some(1);
        assert!(session.try_permit_begin(Some(1)).is_ok());
    }

    #[test]
    fn try_permit_begin_refuses_wrong_epoch() {
        let session = SerialSession::default();
        session.phase.store(PHASE_ACTIVE, Ordering::SeqCst);
        *session.admitted_job.lock().unwrap() = Some(1);
        assert!(session.try_permit_begin(Some(99)).is_err());
    }

    /// U1 (kills M4): a refused `admit_and_write` never invokes the write.
    #[test]
    fn rf15_u1_admit_and_write_refuses_without_writing() {
        let session = SerialSession::default();
        session.state_no_homing();
        // Stopping phase.
        session.phase.store(PHASE_STOPPING, Ordering::SeqCst);
        *session.admitted_job.lock().unwrap() = Some(1);
        let mut called = false;
        let r = session.admit_and_write(1, JobLine::Other, || {
            called = true;
            Ok(())
        });
        assert!(!called, "U1: write invoked while Stopping");
        assert!(r.unwrap_err().starts_with("refused: not-admitted:"));
        // Active, but admission closed (admitted_job None).
        session.phase.store(PHASE_ACTIVE, Ordering::SeqCst);
        *session.admitted_job.lock().unwrap() = None;
        let mut called = false;
        let r = session.admit_and_write(1, JobLine::Other, || {
            called = true;
            Ok(())
        });
        assert!(!called, "U1: write invoked with admitted_job None");
        assert!(r.unwrap_err().starts_with("refused: not-admitted:"));
        // Positive sibling: admitted → the write runs and its result returns.
        *session.admitted_job.lock().unwrap() = Some(1);
        let mut called = false;
        let r = session.admit_and_write(1, JobLine::Other, || {
            called = true;
            Err(io::Error::other("boom"))
        });
        assert!(called, "U1: admitted write not invoked");
        assert_eq!(r.unwrap().unwrap_err().to_string(), "boom");
    }

    /// W1: `close_admission` closes admission only while `submit` is held.
    #[test]
    fn rf15_close_admission_under_submit() {
        let session = SerialSession::default();
        session.phase.store(PHASE_ACTIVE, Ordering::SeqCst);
        *session.admitted_job.lock().unwrap() = Some(1);
        let held = session.submit.lock().unwrap();
        session.close_admission(&held);
        drop(held);
        assert_eq!(session.phase.load(Ordering::SeqCst), PHASE_STOPPING);
        assert!(session.admitted_job.lock().unwrap().is_none());
    }

    /// W1: a barrier-only take-and-drop of `submit` trips the held assertion.
    #[test]
    #[should_panic(expected = "submit must be held")]
    fn rf15_close_admission_panics_when_submit_not_held() {
        let session = SerialSession::default();
        drop(session.submit.lock().unwrap());
        let other = Mutex::new(());
        let not_submit = other.lock().unwrap();
        session.close_admission(&not_submit);
    }

    /// `admit_and_write` holds `submit` across the write (the closure cannot
    /// take it), and releases it afterwards.
    #[test]
    fn rf15_admit_and_write_holds_submit_during_write() {
        let session = SerialSession::default();
        session.state_no_homing();
        session.phase.store(PHASE_ACTIVE, Ordering::SeqCst);
        *session.admitted_job.lock().unwrap() = Some(1);
        let r = session.admit_and_write(1, JobLine::Other, || {
            assert!(session.submit.try_lock().is_err(), "submit not held");
            Ok(())
        });
        assert!(r.unwrap().is_ok());
        assert!(session.submit.try_lock().is_ok(), "submit not released");
    }

    #[test]
    fn rf15_refusal_strings_carry_prefix_and_name_phase() {
        let session = SerialSession::default();
        session.phase.store(PHASE_STOPPING, Ordering::SeqCst);
        let e = session.try_permit_begin(Some(1)).unwrap_err();
        assert_eq!(
            e,
            "refused: not-admitted: session not active (phase=stopping)"
        );
        assert!(e.starts_with(REFUSED_PREFIX));
        let e = session.permit_precheck(1).unwrap_err();
        assert_eq!(
            e,
            "refused: not-admitted: session not active (phase=stopping)"
        );

        session.phase.store(PHASE_ACTIVE, Ordering::SeqCst);
        let e = session.try_permit_begin(Some(5)).unwrap_err();
        assert_eq!(
            e,
            "refused: not-admitted: epoch mismatch (job 5, admitted none)"
        );
        *session.admitted_job.lock().unwrap() = Some(3);
        let e = session.permit_precheck(5).unwrap_err();
        assert_eq!(
            e,
            "refused: not-admitted: epoch mismatch (job 5, admitted 3)"
        );
    }

    #[test]
    fn rf15_permit_granted_emitted_only_on_success() {
        let session = SerialSession::default();
        let events = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
        let ev = events.clone();
        *session.observer.lock().unwrap() = Some(Box::new(move |e: &str| {
            ev.lock().unwrap().push(e.to_string());
        }));
        session.phase.store(PHASE_IDLE, Ordering::SeqCst);
        assert!(session.try_permit_begin(Some(1)).is_err());
        assert!(session.permit_precheck(1).is_err());
        assert!(events.lock().unwrap().is_empty());

        session.phase.store(PHASE_ACTIVE, Ordering::SeqCst);
        *session.admitted_job.lock().unwrap() = Some(1);
        assert!(session.permit_precheck(1).is_ok());
        assert!(session.try_permit_begin(Some(1)).is_ok());
        assert_eq!(
            *events.lock().unwrap(),
            vec![
                "permit_prechecked".to_string(),
                "permit_granted".to_string()
            ]
        );
    }

    #[test]
    fn rf15_set_idle_from_stopping_leaves_unknown() {
        let session = SerialSession::default();
        session.phase.store(PHASE_UNKNOWN, Ordering::SeqCst);
        assert!(!session.set_idle_from_stopping());
        assert_eq!(session.phase.load(Ordering::SeqCst), PHASE_UNKNOWN);
        session.phase.store(PHASE_STOPPING, Ordering::SeqCst);
        assert!(session.set_idle_from_stopping());
        assert_eq!(session.phase.load(Ordering::SeqCst), PHASE_IDLE);
    }

    #[test]
    fn default_phase_is_disconnected() {
        let session = SerialSession::default();
        assert_eq!(session.phase.load(Ordering::SeqCst), PHASE_DISCONNECTED);
        assert_eq!(session.epoch.load(Ordering::SeqCst), 0);
    }
}
