//! The connection flight recorder: keeps the recent traffic on the serial port
//! and writes it to a file when a connection fails, so the next failure
//! arrives with evidence.
//!
//! It wraps the port that stops a laser, so these rules come before anything
//! it records:
//!
//! - `write` calls the real `write` FIRST and returns its result unchanged.
//!   Afterwards it only copies into memory owned by that handle: no lock,
//!   allocation, file or channel.
//! - No handle ever waits for the ring. Publishing uses `try_lock`; a busy
//!   ring leaves the events in the handle, and past [`STASH`] of them they are
//!   counted as dropped.
//! - Every piece of recorder work runs inside `catch_unwind`. The real call
//!   and its result stay outside it.
//! - One writer thread owns formatting, files and timers. It copies the ring,
//!   releases it, then formats. Callers reach it by `try_send`; a full or
//!   closed channel is ignored.
//! - Nothing here opens a socket. A record stays on this computer.
//!
//! The recorder names no cause. The summary at the top of a file says what
//! was seen on the wire.

use serialport::{self, SerialPort};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::grbl_status::{parse_status_frame, PositionKind};
use super::serial::{ConnectOutcome, SendOutcome, StatusOutcome};
use super::serial_pump::{classify_line, LineClass};
use super::serial_session::{StopResult, PHASE_ACTIVE};

/// Bytes one event holds. Longer data spans several events.
pub(crate) const EVENT_DATA: usize = 160;
const RING_EVENTS: usize = 8192;
/// The first events of a connection, kept apart so the banner and settings
/// survive a long job.
const HEAD_EVENTS: usize = 128;
/// Events a handle can hold on to while the ring is busy.
const STASH: usize = 8;
/// The most one `write()` copies: the slot plus the stash.
const WRITE_COPY_CAP: usize = (STASH + 1) * EVENT_DATA;
const SLOW_FLUSH: Duration = Duration::from_millis(20);
/// A reset banner this soon after our own reset is its answer. The stop waits
/// this long for it.
const RESET_WINDOW: Duration = Duration::from_secs(3);
const BANNER_START: &[u8] = b"Grbl ";
const NOTE_CAPACITY: usize = 256;
const NOTE_LOG: usize = 256;
const KEEP_FILES: usize = 20;
const KEEP_BYTES: u64 = 20 * 1024 * 1024;
const NAME_PREFIX: &str = "kerf-connection-";
const NAME_SUFFIX: &str = "Z.txt";
/// How close a reported position must be to the last target to count as there.
const AT_TARGET_MM: f64 = 0.05;

/// The writer thread's clock settings. Tests shorten them.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Timing {
    /// A connect, disconnect or STOP running this long is recorded.
    pub stuck: Duration,
    /// How long after the first write a record is written again.
    pub rewrite: Duration,
    /// Repeats of one kind inside this window share a record.
    pub merge: Duration,
    pub tick: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            stuck: Duration::from_secs(5),
            rewrite: Duration::from_secs(6),
            merge: Duration::from_secs(10),
            tick: Duration::from_millis(250),
        }
    }
}

// ---------------------------------------------------------------------------
// Events and the ring
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    /// Bytes written to the port.
    Tx,
    /// Bytes read from the port.
    Rx,
    /// A flush that failed or was slow.
    Flush,
    /// A handle closed.
    Close,
    /// A port was opened, or failed to open.
    Open,
    /// The words of the error before it.
    Why,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Event {
    seq: u64,
    at_us: u64,
    conn: u32,
    handle: u8,
    kind: Kind,
    /// More events of the same write or read follow.
    more: bool,
    /// The write was longer than the recorder copies.
    cut: bool,
    /// Events just before this one were lost.
    gap: bool,
    error: Option<io::ErrorKind>,
    /// The code the error itself carries.
    os_error: Option<i32>,
    /// The thread's errno just after the call, when the error carries none.
    errno: Option<i32>,
    /// Tx: bytes the port did not take. Open, Flush and Close: milliseconds.
    extra: u32,
    len: u8,
    data: [u8; EVENT_DATA],
}

impl Event {
    const EMPTY: Event = Event {
        seq: 0,
        at_us: 0,
        conn: 0,
        handle: 0,
        kind: Kind::Close,
        more: false,
        cut: false,
        gap: false,
        error: None,
        os_error: None,
        errno: None,
        extra: 0,
        len: 0,
        data: [0; EVENT_DATA],
    };

    fn bytes(&self) -> &[u8] {
        &self.data[..usize::from(self.len)]
    }
}

/// Where the events live. Allocated once; pushing never allocates.
struct Ring {
    events: Vec<Event>,
    /// The next slot to overwrite once `events` is full.
    next: usize,
    overwritten: u64,
    /// The first events of the two newest connections.
    heads: [(u32, Vec<Event>); 2],
}

impl Ring {
    fn new() -> Self {
        Self {
            events: Vec::with_capacity(RING_EVENTS),
            next: 0,
            overwritten: 0,
            heads: [
                (0, Vec::with_capacity(HEAD_EVENTS)),
                (0, Vec::with_capacity(HEAD_EVENTS)),
            ],
        }
    }

    fn push(&mut self, event: Event) {
        let (conn, head) = &mut self.heads[(event.conn % 2) as usize];
        if event.conn > *conn && !(event.kind == Kind::Open && event.error.is_some()) {
            *conn = event.conn;
            head.clear();
        }
        // A failed open must not take an older connection's kept start.
        let failed_open = event.kind == Kind::Open && event.error.is_some();
        if *conn == event.conn && head.len() < HEAD_EVENTS && !failed_open {
            head.push(event);
        }
        if self.events.len() < RING_EVENTS {
            self.events.push(event);
        } else {
            self.events[self.next] = event;
            self.next = (self.next + 1) % RING_EVENTS;
            self.overwritten += 1;
        }
    }

    fn clear(&mut self) {
        self.events.clear();
        self.next = 0;
        self.overwritten = 0;
        for (conn, head) in &mut self.heads {
            *conn = 0;
            head.clear();
        }
    }
}

/// A copy of the ring, in sequence order.
pub(crate) struct Snapshot {
    events: Vec<Event>,
    /// When older events are missing: the oldest one the ring still has.
    gap_before: Option<u64>,
    /// The newest sent or received event a closing handle could not publish.
    lost_after: u64,
}

// ---------------------------------------------------------------------------
// The recorder
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Op {
    Connect,
    Disconnect,
    Stop,
}

impl Op {
    fn name(self) -> &'static str {
        match self {
            Op::Connect => "Connect",
            Op::Disconnect => "Disconnect",
            Op::Stop => "STOP",
        }
    }
}

/// Why a record is written. Repeats of one kind are merged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Trigger {
    Stall,
    Silence,
    PortError,
    Ceiling,
    Unanswered,
    Banner,
    StopUnconfirmed,
    StopNotSent,
    Stuck(Op),
    Failed(Op),
    NoBanner,
}

impl Trigger {
    fn describe(self) -> String {
        match self {
            Trigger::Stall => "a line got no answer while the controller reported Idle".into(),
            Trigger::Silence => "the controller went silent".into(),
            Trigger::PortError => "the port failed".into(),
            Trigger::Ceiling => "replies kept coming without an answer".into(),
            Trigger::Unanswered => "stopped while a line was unanswered".into(),
            Trigger::Banner => "the controller reset without being asked".into(),
            Trigger::StopUnconfirmed => "STOP was not confirmed".into(),
            Trigger::StopNotSent => "STOP could not be sent".into(),
            Trigger::Stuck(op) => format!("{} was still running", op.name()),
            Trigger::Failed(op) => format!("{} failed", op.name()),
            Trigger::NoBanner => "connected without the controller's banner".into(),
        }
    }
}

/// What the command wrappers tell the writer.
enum Note {
    Started {
        id: u64,
        op: Op,
        detail: String,
    },
    Ended {
        id: u64,
        op: Op,
        ok: bool,
        text: String,
        trouble: Option<Trigger>,
    },
    Fault {
        trigger: Trigger,
        text: String,
    },
    JobBegun(u64),
    Info(String),
    Usb {
        port: String,
        ids: Option<(u16, u16)>,
    },
}

pub(crate) struct Posted {
    seq: u64,
    at_us: u64,
    note: Note,
}

#[cfg(test)]
#[derive(Default)]
pub(crate) struct Hooks {
    pub panic_copy: std::sync::atomic::AtomicBool,
    pub panic_publish: std::sync::atomic::AtomicBool,
    pub ring_attempts: AtomicU64,
    pub posted: AtomicU64,
    pub handled: AtomicU64,
    pub on_started: Mutex<Option<Box<dyn Fn() + Send>>>,
}

pub(crate) struct Recorder {
    ring: Mutex<Ring>,
    seq: AtomicU64,
    /// Ports asked for so far: each attempt is a connection of its own.
    conns: AtomicU64,
    /// Ports that did open; 0 until the first.
    opened: AtomicU64,
    /// When the open, or a handle's flush or close, now running began (on the
    /// uptime clock, plus one), else 0.
    opening: AtomicU64,
    flushing: [AtomicU64; 4],
    closing: [AtomicU64; 4],
    /// The connection whose connect has ended.
    settled: AtomicU64,
    /// The newest connection a banner was read on.
    banner_conn: AtomicU64,
    /// When our last reset went out (uptime, plus one), else 0.
    reset_at: AtomicU64,
    reset_window_us: AtomicU64,
    /// The sequence number of a banner nobody asked for, until recorded.
    restarted: AtomicU64,
    lost_after: AtomicU64,
    dropped: AtomicU64,
    cut: AtomicU64,
    ops: AtomicU64,
    started: Instant,
    notes: SyncSender<Posted>,
    #[cfg(test)]
    pub(crate) hooks: Hooks,
}

impl Recorder {
    pub(crate) fn new(note_capacity: usize) -> (Arc<Recorder>, Receiver<Posted>) {
        let (notes, receiver) = sync_channel(note_capacity);
        let recorder = Recorder {
            ring: Mutex::new(Ring::new()),
            seq: AtomicU64::new(1),
            conns: AtomicU64::new(0),
            opened: AtomicU64::new(0),
            opening: AtomicU64::new(0),
            flushing: Default::default(),
            closing: Default::default(),
            settled: AtomicU64::new(0),
            banner_conn: AtomicU64::new(0),
            reset_at: AtomicU64::new(0),
            reset_window_us: AtomicU64::new(RESET_WINDOW.as_micros() as u64),
            restarted: AtomicU64::new(0),
            lost_after: AtomicU64::new(0),
            dropped: AtomicU64::new(0),
            cut: AtomicU64::new(0),
            ops: AtomicU64::new(1),
            started: Instant::now(),
            notes,
            #[cfg(test)]
            hooks: Hooks::default(),
        };
        (Arc::new(recorder), receiver)
    }

    /// Uptime, for durations. It stops while the computer sleeps.
    fn now_us(&self) -> u64 {
        self.started.elapsed().as_micros() as u64
    }

    /// The computer's clock, for stamps: time asleep shows.
    fn wall_us(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_micros() as u64)
            .unwrap_or(0)
    }

    /// Claim `n` consecutive sequence numbers; returns the first.
    fn claim(&self, n: u64) -> u64 {
        self.seq.fetch_add(n, Ordering::SeqCst)
    }

    /// The sequence number the next event or note will get.
    pub(crate) fn next_seq(&self) -> u64 {
        self.seq.load(Ordering::SeqCst)
    }

    /// Never blocks: a full or closed channel loses the note.
    fn post(&self, note: Note) {
        let posted = Posted {
            seq: self.claim(1),
            at_us: self.wall_us(),
            note,
        };
        // Counted before the send, so the writer is never seen to be ahead.
        #[cfg(test)]
        self.hooks.posted.fetch_add(1, Ordering::SeqCst);
        let sent = self.notes.try_send(posted).is_ok();
        #[cfg(test)]
        if !sent {
            self.hooks.posted.fetch_sub(1, Ordering::SeqCst);
        }
        #[cfg(not(test))]
        let _ = sent;
    }

    /// The writer's lock on the ring. A ring poisoned by a panic is emptied
    /// and put back into service.
    fn lock_ring(&self) -> MutexGuard<'_, Ring> {
        match self.ring.lock() {
            Ok(ring) => ring,
            Err(poisoned) => {
                let mut ring = poisoned.into_inner();
                ring.clear();
                self.ring.clear_poison();
                ring
            }
        }
    }

    pub(crate) fn snapshot(&self) -> Snapshot {
        // Allocated before the lock: the ring is held for the copy alone.
        let mut events = Vec::with_capacity(RING_EVENTS + 2 * HEAD_EVENTS);
        let gap_before = {
            let ring = self.lock_ring();
            events.extend_from_slice(&ring.events);
            for (_, head) in &ring.heads {
                events.extend_from_slice(head);
            }
            // No hole when a kept head reaches as far as the ring's oldest.
            (ring.overwritten > 0)
                .then(|| ring.events.get(ring.next).map_or(0, |e| e.seq))
                .filter(|oldest| {
                    !ring
                        .heads
                        .iter()
                        .any(|(_, head)| head.iter().any(|e| e.seq == *oldest))
                })
        };
        // Handles publish at different moments: order is the sequence number.
        events.sort_by_key(|e| e.seq);
        events.dedup_by_key(|e| e.seq);
        Snapshot {
            events,
            gap_before,
            lost_after: self.lost_after.load(Ordering::SeqCst),
        }
    }
}

// ---------------------------------------------------------------------------
// The wrapper
// ---------------------------------------------------------------------------

/// One handle's own memory: everything `write` touches.
struct Tape {
    rec: Arc<Recorder>,
    conn: u32,
    handle: u8,
    /// Handles cloned from one open port are numbered from here.
    family: Arc<AtomicU8>,
    slot: Option<Event>,
    stash: [Event; STASH],
    stashed: usize,
    /// Reading: how much of the banner the current line starts with; `None`
    /// once it cannot be one.
    banner: Option<usize>,
}

impl Tape {
    fn new(rec: Arc<Recorder>, conn: u32, family: Arc<AtomicU8>) -> Self {
        let handle = family.fetch_add(1, Ordering::SeqCst);
        Self {
            rec,
            conn,
            handle,
            family,
            slot: None,
            stash: [Event::EMPTY; STASH],
            stashed: 0,
            banner: Some(0),
        }
    }

    fn event(&self, kind: Kind, seq: u64, at_us: u64) -> Event {
        Event {
            seq,
            at_us,
            conn: self.conn,
            handle: self.handle,
            kind,
            ..Event::EMPTY
        }
    }

    fn keep_in_stash(&mut self, event: Event) {
        if self.stashed == STASH {
            self.stash.rotate_left(1);
            self.stashed -= 1;
            self.stash[0].gap = true;
            self.rec.dropped.fetch_add(1, Ordering::Relaxed);
        }
        self.stash[self.stashed] = event;
        self.stashed += 1;
    }

    /// Put an event in the slot, moving an unpublished one to the stash.
    fn hold(&mut self, event: Event) {
        if let Some(old) = self.slot.take() {
            self.keep_in_stash(old);
        }
        self.slot = Some(event);
    }

    /// Move what this handle holds into the ring, if the ring is free.
    fn publish(&mut self) {
        if self.slot.is_none() && self.stashed == 0 {
            return;
        }
        #[cfg(test)]
        self.rec.hooks.ring_attempts.fetch_add(1, Ordering::SeqCst);
        let rec = self.rec.clone();
        let Ok(mut ring) = rec.ring.try_lock() else {
            if let Some(event) = self.slot.take() {
                self.keep_in_stash(event);
            }
            return;
        };
        #[cfg(test)]
        if rec.hooks.panic_publish.load(Ordering::SeqCst) {
            panic!("test: publishing fails");
        }
        for event in &self.stash[..self.stashed] {
            ring.push(*event);
        }
        self.stashed = 0;
        if let Some(event) = self.slot.take() {
            ring.push(event);
        }
    }

    /// Stamp and hold `bytes`, split over as many events as they need.
    /// `publish_each` is for reads, which may be longer than a handle holds.
    fn hold_bytes(&mut self, template: Event, bytes: &[u8], publish_each: bool) {
        let chunks = bytes.len().div_ceil(EVENT_DATA).max(1);
        let first = self.rec.claim(chunks as u64);
        let at_us = self.rec.wall_us();
        for i in 0..chunks {
            let start = i * EVENT_DATA;
            let chunk = &bytes[start..bytes.len().min(start + EVENT_DATA)];
            let mut event = template;
            event.seq = first + i as u64;
            event.at_us = at_us;
            event.more = i + 1 < chunks;
            event.len = chunk.len() as u8;
            event.data[..chunk.len()].copy_from_slice(chunk);
            self.hold(event);
            if publish_each {
                self.publish();
            }
        }
    }

    /// The error's own words, when it carries no code: the port crate drops
    /// the code, so the message is what there is. No allocation.
    fn why(&mut self, error: &io::Error) {
        if error.raw_os_error().is_some() {
            return;
        }
        let mut text = [0u8; EVENT_DATA];
        let mut cursor = io::Cursor::new(&mut text[..]);
        // A message longer than one event is cut there.
        let _ = write!(cursor, "{error}");
        let len = cursor.position() as usize;
        let event = self.event(Kind::Why, 0, 0);
        self.hold_bytes(event, &text[..len], false);
    }

    /// After a `write`. Takes no lock.
    fn wrote(&mut self, buf: &[u8], result: &io::Result<usize>, errno: Option<i32>) {
        // Remember our own resets, so that their banner is expected.
        let asks_reset = buf == [0x18]
            || buf
                .get(..5)
                .is_some_and(|b| b.eq_ignore_ascii_case(b"$RST="));
        if asks_reset && matches!(result, Ok(n) if *n > 0) {
            self.rec
                .reset_at
                .store(self.rec.now_us() + 1, Ordering::SeqCst);
        }
        #[cfg(test)]
        if self.rec.hooks.panic_copy.load(Ordering::SeqCst) {
            panic!("test: the copy fails");
        }
        let mut event = self.event(Kind::Tx, 0, 0);
        let mut bytes = match result {
            Ok(taken) => {
                let taken = (*taken).min(buf.len());
                event.extra = (buf.len() - taken) as u32;
                &buf[..taken]
            }
            // `write_all` retries this one itself.
            Err(e) if e.kind() == io::ErrorKind::Interrupted => return,
            Err(e) => {
                event.error = Some(e.kind());
                event.os_error = e.raw_os_error();
                event.errno = errno;
                buf
            }
        };
        if bytes.len() > WRITE_COPY_CAP {
            bytes = &bytes[..WRITE_COPY_CAP];
            event.cut = true;
            self.rec.cut.fetch_add(1, Ordering::Relaxed);
        }
        self.hold_bytes(event, bytes, false);
        if let Err(e) = result {
            self.why(e);
        }
    }

    /// Do these bytes bring a reset banner to the start of a line?
    fn hears_banner(&mut self, bytes: &[u8]) -> bool {
        let mut heard = false;
        for &byte in bytes {
            self.banner = match (byte, self.banner) {
                (b'\n', _) => Some(0),
                (b'\r' | b' ', Some(0)) => Some(0),
                (_, Some(n)) if BANNER_START.get(n) == Some(&byte) => {
                    heard |= n + 1 == BANNER_START.len();
                    Some(n + 1)
                }
                _ => None,
            };
        }
        heard
    }

    /// A banner was read. The connect's own, and the one answering our reset,
    /// are expected; any other means the controller restarted by itself.
    /// Atomics only: this is on the read path.
    fn banner_read(&self) {
        let rec = &self.rec;
        if rec.settled.load(Ordering::SeqCst) != u64::from(self.conn) {
            return;
        }
        let reset = rec.reset_at.load(Ordering::SeqCst);
        let window = rec.reset_window_us.load(Ordering::SeqCst);
        if reset != 0 && rec.now_us().saturating_sub(reset - 1) < window {
            return;
        }
        rec.restarted
            .store(rec.next_seq().saturating_sub(1), Ordering::SeqCst);
    }

    /// After a `read`: publish what came back, and anything still held.
    fn heard(&mut self, buf: &[u8], result: &io::Result<usize>, errno: Option<i32>) {
        let mut event = self.event(Kind::Rx, 0, 0);
        match result {
            Ok(0) => {
                event.error = Some(io::ErrorKind::UnexpectedEof);
                self.hold_bytes(event, &[], true);
            }
            Ok(n) => {
                let bytes = &buf[..(*n).min(buf.len())];
                self.hold_bytes(event, bytes, true);
                if self.hears_banner(bytes) {
                    // The connect may drop this text from what it returns.
                    self.rec
                        .banner_conn
                        .store(u64::from(self.conn), Ordering::SeqCst);
                    self.banner_read();
                }
            }
            // The read tick: not news.
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::Interrupted
                ) => {}
            Err(e) => {
                event.error = Some(e.kind());
                event.os_error = e.raw_os_error();
                event.errno = errno;
                self.hold_bytes(event, &[], true);
                self.why(e);
            }
        }
        self.publish();
    }

    fn timed(&mut self, kind: Kind, took: Duration) -> Event {
        let mut event = self.event(kind, self.rec.claim(1), self.rec.wall_us());
        event.extra = took.as_millis().min(u128::from(u32::MAX)) as u32;
        event
    }

    /// The port was opened, or was not. Only on the connect path.
    fn opened(&mut self, took: Duration, error: Option<&serialport::Error>) {
        let mut event = self.timed(Kind::Open, took);
        if let Some(e) = error {
            let text = e.to_string();
            let len = text.len().min(EVENT_DATA);
            event.error = Some(io::ErrorKind::Other);
            event.len = len as u8;
            event.data[..len].copy_from_slice(&text.as_bytes()[..len]);
        }
        self.hold(event);
        self.publish();
    }

    fn flush_started(&mut self) {
        self.publish();
        let slot = usize::from(self.handle) % self.rec.flushing.len();
        self.rec.flushing[slot].store(self.rec.now_us() + 1, Ordering::SeqCst);
    }

    fn flush_ended(&mut self, took: Duration, result: &io::Result<()>, errno: Option<i32>) {
        let slot = usize::from(self.handle) % self.rec.flushing.len();
        self.rec.flushing[slot].store(0, Ordering::SeqCst);
        if result.is_err() || took >= SLOW_FLUSH {
            let mut event = self.timed(Kind::Flush, took);
            if let Err(e) = result {
                event.error = Some(e.kind());
                event.os_error = e.raw_os_error();
                event.errno = errno;
            }
            self.hold(event);
            if let Err(e) = result {
                self.why(e);
            }
        }
        // A second try: the writer may have had the ring a moment ago, and
        // the realtime handle may not flush again for a long while.
        self.publish();
    }

    fn closed(&mut self, took: Duration) {
        let event = self.timed(Kind::Close, took);
        self.hold(event);
        self.publish();
        // Still here: the ring was busy and this handle gets no other go.
        for event in self.stash[..self.stashed].iter().chain(self.slot.as_ref()) {
            self.rec.dropped.fetch_add(1, Ordering::Relaxed);
            if matches!(event.kind, Kind::Tx | Kind::Rx) {
                self.rec.lost_after.fetch_max(event.seq, Ordering::SeqCst);
            }
        }
    }
}

/// The thread's errno, read straight after a failed call. Reading it is not a
/// system call.
fn errno_after<T>(result: &io::Result<T>) -> Option<i32> {
    match result {
        Err(e) if e.kind() != io::ErrorKind::TimedOut => io::Error::last_os_error()
            .raw_os_error()
            .filter(|code| *code != 0),
        _ => None,
    }
}

/// A serial port that remembers its traffic. Every method delegates.
pub(crate) struct RecordingPort {
    /// `None` only while dropping.
    port: Option<Box<dyn SerialPort>>,
    tape: Tape,
}

impl RecordingPort {
    fn real(&self) -> &dyn SerialPort {
        self.port.as_deref().expect("open until drop")
    }

    fn real_mut(&mut self) -> &mut dyn SerialPort {
        self.port.as_deref_mut().expect("open until drop")
    }

    /// Recorder work: a panic in it stops here.
    fn quietly(&mut self, work: impl FnOnce(&mut Tape)) {
        let tape = &mut self.tape;
        let _ = catch_unwind(AssertUnwindSafe(|| work(tape)));
    }
}

impl Read for RecordingPort {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let result = self.real_mut().read(buf);
        let errno = errno_after(&result);
        self.quietly(|tape| tape.heard(buf, &result, errno));
        result
    }
}

impl Write for RecordingPort {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let result = self.real_mut().write(buf);
        let errno = errno_after(&result);
        self.quietly(|tape| tape.wrote(buf, &result, errno));
        result
    }

    fn flush(&mut self) -> io::Result<()> {
        self.quietly(Tape::flush_started);
        let began = Instant::now();
        let result = self.real_mut().flush();
        let errno = errno_after(&result);
        self.quietly(|tape| tape.flush_ended(began.elapsed(), &result, errno));
        result
    }
}

impl SerialPort for RecordingPort {
    fn name(&self) -> Option<String> {
        self.real().name()
    }
    fn baud_rate(&self) -> serialport::Result<u32> {
        self.real().baud_rate()
    }
    fn data_bits(&self) -> serialport::Result<serialport::DataBits> {
        self.real().data_bits()
    }
    fn flow_control(&self) -> serialport::Result<serialport::FlowControl> {
        self.real().flow_control()
    }
    fn parity(&self) -> serialport::Result<serialport::Parity> {
        self.real().parity()
    }
    fn stop_bits(&self) -> serialport::Result<serialport::StopBits> {
        self.real().stop_bits()
    }
    fn timeout(&self) -> Duration {
        self.real().timeout()
    }
    fn set_baud_rate(&mut self, baud_rate: u32) -> serialport::Result<()> {
        self.real_mut().set_baud_rate(baud_rate)
    }
    fn set_data_bits(&mut self, data_bits: serialport::DataBits) -> serialport::Result<()> {
        self.real_mut().set_data_bits(data_bits)
    }
    fn set_flow_control(
        &mut self,
        flow_control: serialport::FlowControl,
    ) -> serialport::Result<()> {
        self.real_mut().set_flow_control(flow_control)
    }
    fn set_parity(&mut self, parity: serialport::Parity) -> serialport::Result<()> {
        self.real_mut().set_parity(parity)
    }
    fn set_stop_bits(&mut self, stop_bits: serialport::StopBits) -> serialport::Result<()> {
        self.real_mut().set_stop_bits(stop_bits)
    }
    fn set_timeout(&mut self, timeout: Duration) -> serialport::Result<()> {
        self.real_mut().set_timeout(timeout)
    }
    fn write_request_to_send(&mut self, level: bool) -> serialport::Result<()> {
        self.real_mut().write_request_to_send(level)
    }
    fn write_data_terminal_ready(&mut self, level: bool) -> serialport::Result<()> {
        self.real_mut().write_data_terminal_ready(level)
    }
    fn read_clear_to_send(&mut self) -> serialport::Result<bool> {
        self.real_mut().read_clear_to_send()
    }
    fn read_data_set_ready(&mut self) -> serialport::Result<bool> {
        self.real_mut().read_data_set_ready()
    }
    fn read_ring_indicator(&mut self) -> serialport::Result<bool> {
        self.real_mut().read_ring_indicator()
    }
    fn read_carrier_detect(&mut self) -> serialport::Result<bool> {
        self.real_mut().read_carrier_detect()
    }
    fn bytes_to_read(&self) -> serialport::Result<u32> {
        self.real().bytes_to_read()
    }
    fn bytes_to_write(&self) -> serialport::Result<u32> {
        self.real().bytes_to_write()
    }
    fn clear(&self, buffer_to_clear: serialport::ClearBuffer) -> serialport::Result<()> {
        self.real().clear(buffer_to_clear)
    }
    fn try_clone(&self) -> serialport::Result<Box<dyn SerialPort>> {
        let port = self.real().try_clone()?;
        Ok(Box::new(RecordingPort {
            port: Some(port),
            tape: Tape::new(
                self.tape.rec.clone(),
                self.tape.conn,
                self.tape.family.clone(),
            ),
        }))
    }
    fn set_break(&self) -> serialport::Result<()> {
        self.real().set_break()
    }
    fn clear_break(&self) -> serialport::Result<()> {
        self.real().clear_break()
    }
}

impl Drop for RecordingPort {
    fn drop(&mut self) {
        // Marked first (a store cannot fail), so that a close that never
        // returns can be seen. Then the real port closes, whatever the
        // recorder does next.
        let rec = &self.tape.rec;
        let slot = usize::from(self.tape.handle) % rec.closing.len();
        rec.closing[slot].store(rec.now_us() + 1, Ordering::SeqCst);
        let began = Instant::now();
        drop(self.port.take());
        let took = began.elapsed();
        self.tape.rec.closing[slot].store(0, Ordering::SeqCst);
        self.quietly(|tape| tape.closed(took));
    }
}

/// Open a port and, when there is a recorder, wrap it.
pub(crate) fn open_recorded(
    recorder: Option<&Arc<Recorder>>,
    open: impl FnOnce() -> serialport::Result<Box<dyn SerialPort>>,
) -> serialport::Result<Box<dyn SerialPort>> {
    let Some(rec) = recorder else {
        return open();
    };
    rec.opening.store(rec.now_us() + 1, Ordering::SeqCst);
    let began = Instant::now();
    let port = open();
    let took = began.elapsed();
    rec.opening.store(0, Ordering::SeqCst);

    let conn = rec.conns.fetch_add(1, Ordering::SeqCst) as u32 + 1;
    let mut tape = Tape::new(rec.clone(), conn, Arc::new(AtomicU8::new(0)));
    let _ = catch_unwind(AssertUnwindSafe(|| tape.opened(took, port.as_ref().err())));
    let port = port?;
    rec.opened.fetch_add(1, Ordering::SeqCst);
    Ok(Box::new(RecordingPort {
        port: Some(port),
        tape,
    }))
}

// ---------------------------------------------------------------------------
// What the command wrappers report
// ---------------------------------------------------------------------------

/// The fault a failed line's text describes, if it is a connection fault.
/// A refusal and "Not connected" are not.
pub(crate) fn fault_in(text: &str) -> Option<Trigger> {
    if text.starts_with("refused:") || text == "Not connected" {
        return None;
    }
    let has = |needle: &str| text.contains(needle);
    if has("terminal lost") {
        Some(Trigger::Stall)
    } else if has("no response from GRBL") {
        Some(Trigger::Silence)
    } else if has("pump ceiling reached") || has("diagnostic data cap") {
        Some(Trigger::Ceiling)
    } else if has("Write error")
        || has("Flush error")
        || has("Read error")
        || has("read error")
        || has("write failed")
        || has("flush failed")
        || has("port closed")
    {
        Some(Trigger::PortError)
    } else {
        None
    }
}

/// Recorder work in a command wrapper: a panic in it stops here.
fn report(recorder: Option<&Arc<Recorder>>, work: impl FnOnce(&Recorder)) {
    if let Some(rec) = recorder {
        let _ = catch_unwind(AssertUnwindSafe(|| work(rec)));
    }
}

/// `phase` is the session's phase once the send returned: a reset banner is
/// unexpected only while the job is still Active.
pub(crate) fn note_send(
    recorder: Option<&Arc<Recorder>>,
    job: bool,
    phase: u8,
    result: &Result<SendOutcome, String>,
) {
    report(recorder, |rec| match result {
        Err(text) => {
            if let Some(trigger) = fault_in(text) {
                rec.post(Note::Fault {
                    trigger,
                    text: text.clone(),
                });
            }
        }
        Ok(out) => {
            let reset = out
                .responses
                .iter()
                .any(|line| classify_line(line) == LineClass::Banner);
            if job && phase == PHASE_ACTIVE && reset {
                rec.post(Note::Fault {
                    trigger: Trigger::Banner,
                    text: "a job line was answered by the reset banner".into(),
                });
            }
        }
    });
}

/// A buffered job's result. A stall comes back as success text, so the text
/// decides, not the `Result`.
pub(crate) fn note_stream(
    recorder: Option<&Arc<Recorder>>,
    phase: u8,
    result: &Result<String, String>,
) {
    report(recorder, |rec| {
        let text = match result {
            Ok(text) | Err(text) => text,
        };
        let trigger = if text == "aborted" && phase == PHASE_ACTIVE {
            Some(Trigger::Banner)
        } else {
            fault_in(text)
        };
        rec.post(match trigger {
            Some(trigger) => Note::Fault {
                trigger,
                text: text.clone(),
            },
            None => Note::Info(format!("job ended: {text}")),
        });
    });
}

/// Only a port error is worth a record; a good poll says nothing.
pub(crate) fn note_status(
    recorder: Option<&Arc<Recorder>>,
    result: &Result<StatusOutcome, String>,
) {
    report(recorder, |rec| {
        let Err(text) = result else {
            return;
        };
        if fault_in(text) == Some(Trigger::PortError) {
            rec.post(Note::Fault {
                trigger: Trigger::PortError,
                text: text.clone(),
            });
        }
    });
}

pub(crate) fn note_job_begin(recorder: Option<&Arc<Recorder>>, result: &Result<u64, String>) {
    report(recorder, |rec| {
        rec.post(match result {
            Ok(id) => Note::JobBegun(*id),
            Err(text) => Note::Info(format!("job not begun: {text}")),
        });
    });
}

/// The watch on one connect, disconnect or STOP.
pub(crate) struct Watch {
    recorder: Option<Arc<Recorder>>,
    id: u64,
    op: Op,
    ended: bool,
}

pub(crate) fn watch(
    recorder: Option<&Arc<Recorder>>,
    op: Op,
    detail: impl FnOnce() -> String,
) -> Watch {
    let mut id = 0;
    report(recorder, |rec| {
        id = rec.ops.fetch_add(1, Ordering::SeqCst);
        rec.post(Note::Started {
            id,
            op,
            detail: detail(),
        });
        #[cfg(test)]
        if let Some(hook) = rec.hooks.on_started.lock().unwrap().as_ref() {
            hook();
        }
    });
    Watch {
        recorder: recorder.cloned(),
        id,
        op,
        ended: false,
    }
}

/// Spawn a command's blocking body, then start watching it. In that order, so
/// nothing of the recorder's runs ahead of a reset.
pub(crate) fn spawn_watched<T: Send + 'static>(
    recorder: Option<&Arc<Recorder>>,
    op: Op,
    detail: impl FnOnce() -> String,
    body: impl FnOnce() -> T + Send + 'static,
) -> (tokio::task::JoinHandle<T>, Watch) {
    let task = tokio::task::spawn_blocking(body);
    let watch = watch(recorder, op, detail);
    (task, watch)
}

impl Watch {
    fn end(&mut self, ok: bool, text: String, trouble: Option<Trigger>) {
        self.ended = true;
        let (id, op) = (self.id, self.op);
        report(self.recorder.as_ref(), |rec| {
            rec.post(Note::Ended {
                id,
                op,
                ok,
                text,
                trouble,
            });
        });
    }

    pub(crate) fn connected(mut self, result: &Result<ConnectOutcome, String>) {
        match result {
            Ok(out) => {
                let mut heard = false;
                report(self.recorder.as_ref(), |rec| {
                    let conn = rec.conns.load(Ordering::SeqCst);
                    // From here on, a banner Kerf did not ask for is a restart.
                    rec.settled.store(conn, Ordering::SeqCst);
                    heard = rec.banner_conn.load(Ordering::SeqCst) == conn;
                });
                // Silent only if neither the wire nor the returned text had one.
                let silent = !heard && !out.banner.contains("Grbl");
                self.end(
                    true,
                    "connected".into(),
                    silent.then_some(Trigger::NoBanner),
                );
            }
            Err(text) => self.end(false, text.clone(), Some(Trigger::Failed(Op::Connect))),
        }
    }

    pub(crate) fn disconnected(mut self, result: &Result<(), String>) {
        match result {
            Ok(()) => self.end(true, "disconnected".into(), None),
            Err(text) => self.end(false, text.clone(), Some(Trigger::Failed(Op::Disconnect))),
        }
    }

    pub(crate) fn stopped(mut self, result: &Result<StopResult, String>) {
        match result {
            Ok(StopResult::Confirmed { .. }) => self.end(true, "reset confirmed".into(), None),
            Ok(StopResult::SubmittedUnconfirmed { .. }) => self.end(
                false,
                "reset sent, not confirmed".into(),
                Some(Trigger::StopUnconfirmed),
            ),
            Ok(StopResult::SubmissionFailed { error, .. }) => self.end(
                false,
                format!("reset not sent: {error}"),
                Some(Trigger::StopNotSent),
            ),
            Err(text) => self.end(false, text.clone(), Some(Trigger::Failed(Op::Stop))),
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        if !self.ended {
            let trouble = Some(Trigger::Failed(self.op));
            self.end(false, "ended without a result".into(), trouble);
        }
    }
}

// ---------------------------------------------------------------------------
// What may be written down
// ---------------------------------------------------------------------------

/// `$` commands that carry no value.
const PLAIN_COMMANDS: [&str; 16] = [
    "$", "$$", "$#", "$G", "$I", "$C", "$X", "$H", "$HX", "$HY", "$HZ", "$N", "$SLP", "$RST=$",
    "$RST=#", "$RST=*",
];

/// A sent line without its comments: they are free text.
fn without_comments(line: &str) -> String {
    let mut code = String::with_capacity(line.len());
    let mut in_comment = false;
    for c in line.chars() {
        match c {
            ')' if in_comment => in_comment = false,
            _ if in_comment => {}
            '(' => in_comment = true,
            ';' => break,
            _ => code.push(c),
        }
    }
    code.trim().to_string()
}

/// Nothing but G-code words.
fn is_gcode(code: &str) -> bool {
    let mut rest = code.trim_start();
    let mut words = 0;
    while let Some(letter) = rest.chars().next() {
        if !"GMXYZIJKRFSPLNT".contains(letter.to_ascii_uppercase()) {
            return false;
        }
        rest = rest[1..].trim_start();
        let end = rest
            .find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | '+')))
            .unwrap_or(rest.len());
        if !rest[..end].contains(|c: char| c.is_ascii_digit()) {
            return false;
        }
        rest = rest[end..].trim_start();
        words += 1;
    }
    words > 0
}

/// A `$` line with nothing in it that a person could have written freely.
fn is_plain_setting(line: &str) -> bool {
    let upper = line.to_ascii_uppercase();
    if PLAIN_COMMANDS.contains(&upper.as_str()) {
        return true;
    }
    if let Some(jog) = upper.strip_prefix("$J=") {
        return is_gcode(jog);
    }
    let Some((key, value)) = upper.strip_prefix('$').and_then(|l| l.split_once('=')) else {
        return false;
    };
    if let Some(block) = key.strip_prefix('N') {
        return block.parse::<u8>().is_ok() && (value.is_empty() || is_gcode(value));
    }
    // GRBL's own settings and the axis blocks hold numbers. Firmware that
    // keeps names and passwords in numbered settings uses other numbers.
    let numeric = key
        .parse::<u16>()
        .is_ok_and(|n| n < 64 || (100..200).contains(&n));
    numeric
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'+'))
}

/// How a line starts and how long it is, and no more.
fn cut_short(line: &str) -> String {
    let head = match line.strip_prefix('$') {
        Some(rest) => {
            let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
            match digits {
                1..=4 => format!("${}", &rest[..digits]),
                0 => format!("${}", rest.chars().take(1).collect::<String>()),
                _ => "$".into(),
            }
        }
        None => line.chars().take(1).collect(),
    };
    format!("<{head}..., {} characters, not kept>", line.chars().count())
}

/// The code of a sent line that may be written down, its comments left out;
/// `None` if the line is to be cut. The port cannot tell who typed a line, so
/// the shape decides: G-code and Kerf's own `$` commands are kept.
fn kept_code(line: &str) -> Option<String> {
    let code = without_comments(line);
    let kept = match code.starts_with('$') {
        true => is_plain_setting(&code),
        false => is_gcode(&code),
    };
    kept.then_some(code)
}

/// A sent line as it may go into a file.
fn sent_as_kept(line: &str) -> Cow<'_, str> {
    let text = line.trim();
    if text.is_empty() {
        return line.into();
    }
    match kept_code(text) {
        Some(code) => code.into(),
        None => cut_short(text).into(),
    }
}

/// GRBL's `[MSG:]` texts, and the one the owner's kind of board prints before
/// its banner.
const KNOWN_MESSAGES: [&str; 12] = [
    "Reset to continue",
    "'$H'|'$X' to unlock",
    "Caution: Unlocked",
    "Enabled",
    "Disabled",
    "Check Door",
    "Check Limits",
    "Pgm End",
    "Restoring defaults",
    "Restoring spindle",
    "Sleeping",
    "Using cpu_map...esp32-s3",
];

const STATES: [&str; 9] = [
    "Idle", "Run", "Hold", "Jog", "Home", "Alarm", "Door", "Check", "Sleep",
];

const STATUS_KEYS: [&str; 10] = [
    "MPos", "WPos", "WCO", "Bf", "FS", "F", "Ov", "A", "Pn", "Ln",
];
/// What their values are made of: numbers, and the pin and accessory letters.
const STATUS_VALUES: &str = "0123456789.,-XYZPDHRSFM";

fn is_number(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())
}

/// A status report of known fields. A line broken off part way still counts:
/// where it broke is evidence.
fn is_status(text: &str) -> bool {
    let Some(body) = text.strip_prefix('<') else {
        return false;
    };
    let (body, whole) = match body.strip_suffix('>') {
        Some(body) => (body, true),
        None => (body, false),
    };
    let mut fields = body.split('|').peekable();
    let state = fields.next().unwrap_or("");
    let (name, sub) = state.split_once(':').unwrap_or((state, ""));
    if !STATES.contains(&name) || !sub.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    while let Some(field) = fields.next() {
        let broken_off = !whole && fields.peek().is_none();
        let known = match field.split_once(':') {
            Some((key, value)) => {
                STATUS_KEYS.contains(&key) && value.chars().all(|c| STATUS_VALUES.contains(c))
            }
            None => broken_off && STATUS_KEYS.iter().any(|k| k.starts_with(field)),
        };
        if !known {
            return false;
        }
    }
    true
}

/// Is this one of the shapes a GRBL controller sends that holds no free text?
fn is_known_reply(text: &str) -> bool {
    let inside = |prefix: &str| {
        text.strip_prefix(prefix)
            .and_then(|rest| rest.strip_suffix(']'))
    };
    let all = |body: &str, others: &str| {
        body.chars()
            .all(|c| c.is_ascii_alphanumeric() || others.contains(c))
    };
    let coordinates = ["[G54:", "[G55:", "[G56:", "[G57:", "[G58:", "[G59:"]
        .into_iter()
        .chain(["[G28:", "[G30:", "[G92:", "[TLO:", "[PRB:"])
        .filter_map(inside)
        .any(|body| body.chars().all(|c| "0123456789.,:-".contains(c)));
    // A version starts with a digit: a name in its place is not one.
    let version = |body: &str, others: &str| {
        body.starts_with(|c: char| c.is_ascii_digit()) && all(body, others)
    };
    text.is_empty()
        || text == "ok"
        || text.strip_prefix("error:").is_some_and(is_number)
        || text.strip_prefix("ALARM:").is_some_and(is_number)
        || is_status(text)
        || text
            .strip_prefix("Grbl ")
            .and_then(|rest| rest.strip_suffix(" ['$' for help]"))
            .is_some_and(|body| version(body, "."))
        || inside("[VER:")
            .and_then(|body| body.strip_suffix(':'))
            .is_some_and(|body| version(body, ".-"))
        || inside("[OPT:").is_some_and(|body| all(body, ",.+*$#@-"))
        || inside("[GC:").is_some_and(is_gcode)
        || inside("[MSG:").is_some_and(|body| KNOWN_MESSAGES.contains(&body))
        || coordinates
        || (text.starts_with('$') && is_plain_setting(text))
}

/// A line of no known shape: how it starts, its first word and its length. A
/// word that is the whole line is not given, since it may be the secret.
fn describe_unknown(text: &str) -> String {
    let kind = ["[MSG:", "[", "$", "<"]
        .into_iter()
        .find(|kind| text.starts_with(kind))
        .unwrap_or("");
    let rest = &text[kind.len()..];
    let end = rest
        .find(|c: char| !c.is_ascii_alphanumeric())
        .unwrap_or(rest.len());
    let followed = !rest[end..].trim_end_matches([']', '>']).is_empty();
    let word = if followed { &rest[..end.min(16)] } else { "" };
    format!(
        "<{kind}{word}..., {} characters, not kept>",
        text.chars().count()
    )
}

/// A received line as it may go into a file: kept only if its shape is known,
/// since a controller can list names and passwords back.
fn reply_as_kept(line: &str) -> Cow<'_, str> {
    let text = line.trim();
    if is_known_reply(text) {
        return line.into();
    }
    // The build-info line ends with whatever was stored by `$I=`.
    if let Some((version, name)) = text
        .strip_prefix("[VER:")
        .and_then(|rest| rest.strip_suffix(']'))
        .and_then(|rest| rest.split_once(':'))
    {
        if version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-".contains(c))
        {
            let length = name.chars().count();
            return format!("[VER:{version}:<{length} characters, not kept>]").into();
        }
    }
    describe_unknown(text).into()
}

// ---------------------------------------------------------------------------
// Reading the wire
// ---------------------------------------------------------------------------

/// What one connection's traffic shows, up to the reset that followed the
/// last line.
#[derive(Debug, Default)]
pub(crate) struct Wire {
    pub last_line: Option<String>,
    /// Sequence numbers of the sent lines with no answer, oldest first.
    pub waiting: VecDeque<u64>,
    /// Idle replies in a row while a line waits.
    pub idle_while_waiting: u32,
    pub idle_since_line: u32,
    pub heard_since_line: bool,
    pub last_idle: bool,
    pub bf: Option<(u32, u32)>,
    /// The most free planner blocks seen: what an empty planner reports.
    pub most_free: Option<u32>,
    pub position: Option<(PositionKind, [f64; 3])>,
    pub wco: Option<[f64; 3]>,
    /// Last commanded X and Y, taken as absolute.
    pub target: [Option<f64>; 2],
    pub port_error: bool,
    /// A reset has gone out since the last line: what follows answers it.
    reset: bool,
}

impl Wire {
    fn sent(&mut self, seq: u64, line: &str) {
        if self.reset {
            self.reset = false;
            self.waiting.clear();
        }
        if self.waiting.is_empty() {
            self.idle_while_waiting = 0;
        }
        self.waiting.push_back(seq);
        self.idle_since_line = 0;
        self.heard_since_line = false;
        self.port_error = false;
        self.last_line = Some(line.to_string());
        // Only a line that may be written down gives up its numbers.
        if let Some(code) = kept_code(line) {
            read_target(&code, &mut self.target);
        }
    }

    fn received(&mut self, line: &str) {
        let class = classify_line(line);
        let bf = (class == LineClass::Status)
            .then(|| read_bf(line))
            .flatten();
        if let Some((free, _)) = bf {
            self.most_free = self.most_free.max(Some(free));
        }
        if self.reset {
            return;
        }
        self.heard_since_line = true;
        match class {
            LineClass::Ok | LineClass::Error => {
                self.waiting.pop_front();
                self.idle_while_waiting = 0;
            }
            LineClass::Alarm | LineClass::Banner => {
                self.waiting.clear();
                self.idle_while_waiting = 0;
            }
            LineClass::Status => {
                let Some(frame) = parse_status_frame(line, 0, 0) else {
                    return;
                };
                self.last_idle = frame.state.is_idle();
                if self.last_idle {
                    self.idle_since_line += 1;
                    if !self.waiting.is_empty() {
                        self.idle_while_waiting += 1;
                    }
                } else {
                    self.idle_while_waiting = 0;
                }
                self.bf = bf.or(self.bf);
                self.position = frame.position_kind.zip(frame.position).or(self.position);
                self.wco = frame.wco.or(self.wco);
            }
            LineClass::Msg | LineClass::Other => {}
        }
    }

    /// Traffic is missing here: what was waiting may have been answered.
    fn lost_track(&mut self) {
        self.waiting.clear();
        self.idle_while_waiting = 0;
        self.idle_since_line = 0;
    }

    /// Is a line waiting while the machine says it has nothing to do?
    pub(crate) fn frozen_line(&self) -> Option<u64> {
        if self.idle_while_waiting == 0 {
            return None;
        }
        self.waiting.front().copied()
    }

    fn at_target(&self) -> bool {
        let Some((kind, position)) = self.position else {
            return false;
        };
        let offset = match (kind, self.wco) {
            (PositionKind::WPos, _) => [0.0; 3],
            (PositionKind::MPos, Some(wco)) => wco,
            (PositionKind::MPos, None) => return false,
        };
        if self.target == [None, None] {
            return false;
        }
        (0..2).all(|axis| {
            self.target[axis]
                .is_none_or(|t| (position[axis] - offset[axis] - t).abs() <= AT_TARGET_MM)
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reading {
    IdleQueued,
    IdleAtTarget,
    Silent,
    PortError,
    Other,
}

impl Reading {
    fn words(self) -> &'static str {
        match self {
            Reading::IdleQueued => "idle with moves still queued",
            Reading::IdleAtTarget => "idle at the target with nothing queued",
            Reading::Silent => "silent",
            Reading::PortError => "port error",
            Reading::Other => "other",
        }
    }
}

pub(crate) fn reading(wire: &Wire, trigger: Trigger) -> Reading {
    if trigger == Trigger::PortError || wire.port_error {
        return Reading::PortError;
    }
    if trigger == Trigger::Silence || (!wire.waiting.is_empty() && !wire.heard_since_line) {
        return Reading::Silent;
    }
    match (wire.last_idle, wire.bf, wire.most_free) {
        (true, Some((free, _)), Some(most)) if free < most => Reading::IdleQueued,
        (true, Some(_), Some(_)) if wire.at_target() => Reading::IdleAtTarget,
        _ => Reading::Other,
    }
}

fn read_bf(status: &str) -> Option<(u32, u32)> {
    let mut fields = status.strip_suffix('>')?.split('|');
    let (planner, rx) = fields
        .find_map(|f| f.strip_prefix("Bf:"))?
        .split_once(',')?;
    Some((planner.parse().ok()?, rx.parse().ok()?))
}

fn read_target(line: &str, target: &mut [Option<f64>; 2]) {
    let code = line.split([';', '(']).next().unwrap_or("");
    let code = match code.strip_prefix("$J=") {
        Some(jog) => jog,
        None if code.starts_with('$') => return,
        None => code,
    };
    let code = code.to_ascii_uppercase();
    // These set offsets; their numbers are not a destination.
    if code.contains("G10") || code.contains("G92") {
        return;
    }
    for (axis, letter) in ['X', 'Y'].into_iter().enumerate() {
        let Some(at) = code.find(letter) else {
            continue;
        };
        let number: String = code[at + 1..]
            .trim_start()
            .chars()
            .take_while(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '+'))
            .collect();
        if let Ok(value) = number.parse() {
            target[axis] = Some(value);
        }
    }
}

/// Split off each complete line, without its ending.
fn take_lines(buffer: &mut Vec<u8>, mut line: impl FnMut(&str)) {
    while let Some(end) = buffer.iter().position(|&b| b == b'\n') {
        let raw: Vec<u8> = buffer.drain(..=end).collect();
        let text = String::from_utf8_lossy(&raw);
        if !text.trim().is_empty() {
            line(text.trim());
        }
    }
}

fn is_realtime(bytes: &[u8]) -> bool {
    matches!(bytes, [b'?' | b'!' | b'~' | 0x18 | 0x85])
}

/// Walk connection `conn`'s events up to sequence number `cut`.
pub(crate) fn read_wire(snapshot: &Snapshot, conn: u32, cut: u64) -> Wire {
    let mut wire = Wire::default();
    let mut sending: HashMap<u8, Vec<u8>> = HashMap::new();
    let mut receiving: HashMap<u8, Vec<u8>> = HashMap::new();
    let lost = snapshot.lost_after;
    let mut previous: Option<u64> = None;
    for event in &snapshot.events {
        if event.conn != conn || event.seq > cut {
            continue;
        }
        let hole = previous.is_some_and(|before| {
            snapshot
                .gap_before
                .is_some_and(|oldest| before < oldest && event.seq >= oldest)
                || (before <= lost && lost < event.seq)
        });
        previous = Some(event.seq);
        if hole || event.gap {
            wire.lost_track();
            sending.clear();
            receiving.clear();
        }
        match event.kind {
            Kind::Tx if event.error.is_some() => wire.port_error |= !wire.reset,
            Kind::Tx if is_realtime(event.bytes()) => {
                if event.bytes() == [0x18] {
                    wire.reset = true;
                    sending.clear();
                }
            }
            Kind::Tx => {
                let buffer = sending.entry(event.handle).or_default();
                buffer.extend_from_slice(event.bytes());
                take_lines(buffer, |line| wire.sent(event.seq, line));
            }
            Kind::Rx if event.error.is_some() => wire.port_error |= !wire.reset,
            Kind::Rx => {
                let buffer = receiving.entry(event.handle).or_default();
                buffer.extend_from_slice(event.bytes());
                take_lines(buffer, |line| wire.received(line));
            }
            Kind::Flush => wire.port_error |= event.error.is_some() && !wire.reset,
            Kind::Close | Kind::Open | Kind::Why => {}
        }
    }
    // Lost after the last event there is.
    if previous.is_some_and(|before| before < lost && lost <= cut) {
        wire.lost_track();
    }
    wire
}

/// The connection the newest event at or before `cut` belongs to.
fn conn_at(snapshot: &Snapshot, cut: u64) -> u32 {
    snapshot
        .events
        .iter()
        .rev()
        .find(|e| e.seq <= cut)
        .map(|e| e.conn)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

/// (year, month, day, hour, minute, second, millisecond) in UTC.
fn utc(unix_ms: u64) -> (u64, u64, u64, u64, u64, u64, u64) {
    let (seconds, ms) = (unix_ms / 1000, unix_ms % 1000);
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    // Days since 1970 to a calendar date (Howard Hinnant's civil_from_days).
    let z = days + 719_468;
    let (era, doe) = (z / 146_097, z % 146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    (year, month, day, rest / 3600, rest / 60 % 60, rest % 60, ms)
}

fn file_name(unix_ms: u64) -> String {
    let (y, mo, d, h, mi, s, ms) = utc(unix_ms);
    format!("{NAME_PREFIX}{y:04}{mo:02}{d:02}T{h:02}{mi:02}{s:02}{ms:03}{NAME_SUFFIX}")
}

/// Exactly the names this module writes: clean-up deletes nothing else.
fn is_record_name(name: &str) -> bool {
    let Some(stamp) = name
        .strip_prefix(NAME_PREFIX)
        .and_then(|rest| rest.strip_suffix(NAME_SUFFIX))
    else {
        return false;
    };
    stamp.len() == 18
        && stamp.bytes().enumerate().all(|(i, b)| {
            if i == 8 {
                b == b'T'
            } else {
                b.is_ascii_digit()
            }
        })
}

/// A record half written: the same name, ending `.tmp`.
fn is_temporary_name(name: &str) -> bool {
    name.strip_suffix(".tmp")
        .is_some_and(|stem| is_record_name(&format!("{stem}.txt")))
}

/// Keep the newest [`KEEP_FILES`] records, [`KEEP_BYTES`] at most, counting
/// any left half written.
pub(crate) fn clean_up(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    let mut records: Vec<(String, u64)> = entries
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name().into_string().ok()?;
            let meta = entry.metadata().ok()?;
            let ours = is_record_name(&name) || is_temporary_name(&name);
            (meta.is_file() && ours).then_some((name, meta.len()))
        })
        .collect();
    // The stamp makes name order time order.
    records.sort_by(|a, b| b.0.cmp(&a.0));
    let (mut kept, mut bytes) = (0, 0);
    for (name, size) in records {
        let whole = is_record_name(&name);
        if bytes + size <= KEEP_BYTES && !(whole && kept == KEEP_FILES) {
            kept += usize::from(whole);
            bytes += size;
        } else {
            let _ = std::fs::remove_file(folder.join(name));
        }
    }
}

fn visible(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &byte in bytes {
        match byte {
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            0x20..=0x7e => out.push(char::from(byte)),
            other => out.push_str(&format!("\\x{other:02x}")),
        }
    }
    out
}

fn failure(event: &Event) -> String {
    match (event.error, event.os_error, event.errno) {
        (Some(kind), Some(os), _) => format!("  FAILED ({kind:?}, os error {os})"),
        (Some(kind), None, Some(code)) => format!("  FAILED ({kind:?}, errno {code} then)"),
        (Some(kind), None, None) => format!("  FAILED ({kind:?})"),
        _ => String::new(),
    }
}

fn note_text(note: &Note) -> String {
    match note {
        Note::Started { op, detail, .. } => format!("{} started {detail}", op.name()),
        Note::Ended { op, text, .. } => format!("{} ended: {text}", op.name()),
        Note::Fault { trigger, text } => format!("{}: {text}", trigger.describe()),
        Note::JobBegun(id) => format!("job begun ({id})"),
        Note::Info(text) => text.clone(),
        Note::Usb {
            ids: Some((vid, pid)),
            ..
        } => format!("USB {vid:04x}:{pid:04x}"),
        Note::Usb { ids: None, .. } => "USB ids not found".into(),
    }
}

fn clock(at_us: u64) -> String {
    let (.., h, mi, s, ms) = utc(at_us / 1000);
    format!("{h:02}:{mi:02}:{s:02}.{ms:03}")
}

/// Bytes of one handle that have not yet made a line.
#[derive(Default)]
struct Partial {
    bytes: Vec<u8>,
    /// Sent only: the write now being put together from its events.
    attempt: Vec<u8>,
    seq: u64,
    at_us: u64,
}

/// A connection and one of its handles.
type Stream = (u32, u8);

/// One rendered line: its sequence number, its time and its words.
type Line = (u64, u64, String);

fn sent_words(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let (body, ending) = match text.strip_suffix('\n') {
        Some(body) => (body, "\\n"),
        None => (text.as_ref(), ""),
    };
    format!("{}{ending}", visible(sent_as_kept(body).as_bytes()))
}

fn reply_words(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    visible(reply_as_kept(&text).as_bytes())
}

/// Write out whatever never became a line, saying why.
fn cut_off(
    lines: &mut Vec<Line>,
    (conn, handle): Stream,
    partial: &mut Partial,
    sent: bool,
    why: &str,
) {
    if partial.bytes.is_empty() {
        return;
    }
    let text = match sent {
        true => format!(
            "c{conn} h{handle} >  {}  ({why})",
            sent_words(&partial.bytes)
        ),
        false => format!(
            "c{conn} h{handle}  < {}  ({why})",
            reply_words(&partial.bytes)
        ),
    };
    lines.push((partial.seq, partial.at_us, text));
    partial.bytes.clear();
}

/// Traffic and notes together, one line each, in sequence order. Streams are
/// kept apart by connection and handle.
fn render_traffic(out: &mut String, snapshot: &Snapshot, notes: &VecDeque<Posted>) {
    let mut lines: Vec<Line> = Vec::new();
    let mut sending: BTreeMap<Stream, Partial> = BTreeMap::new();
    let mut receiving: BTreeMap<Stream, Partial> = BTreeMap::new();
    let mut previous = 0;
    for event in &snapshot.events {
        let stream = (event.conn, event.handle);
        let (conn, h) = stream;
        let hole = event.gap
            || snapshot
                .gap_before
                .is_some_and(|oldest| previous < oldest && event.seq >= oldest)
            || (previous <= snapshot.lost_after && snapshot.lost_after < event.seq);
        if hole {
            for (key, partial) in &mut sending {
                cut_off(&mut lines, *key, partial, true, "cut off: traffic missing");
            }
            for (key, partial) in &mut receiving {
                cut_off(&mut lines, *key, partial, false, "cut off: traffic missing");
            }
        }
        previous = event.seq;
        let stamp = |text: String| (event.seq, event.at_us, format!("c{conn} h{h}{text}"));
        match event.kind {
            Kind::Tx => {
                let partial = sending.entry(stream).or_default();
                partial.attempt.extend_from_slice(event.bytes());
                if event.more {
                    continue;
                }
                let attempt = std::mem::take(&mut partial.attempt);
                (partial.seq, partial.at_us) = (event.seq, event.at_us);
                if event.error.is_some() {
                    // The rest of this line will not be sent.
                    let words = if is_realtime(&attempt) {
                        visible(&attempt)
                    } else {
                        partial.bytes.extend_from_slice(&attempt);
                        let words = sent_words(&partial.bytes);
                        partial.bytes.clear();
                        words
                    };
                    lines.push(stamp(format!(" >  {words}{}", failure(event))));
                    continue;
                }
                if event.extra > 0 {
                    let short = format!("    short write: {} bytes not taken", event.extra);
                    lines.push(stamp(short));
                }
                if is_realtime(&attempt) {
                    lines.push(stamp(format!(" >  {}", visible(&attempt))));
                    continue;
                }
                partial.bytes.extend_from_slice(&attempt);
                while let Some(end) = partial.bytes.iter().position(|&b| b == b'\n') {
                    let line: Vec<u8> = partial.bytes.drain(..=end).collect();
                    lines.push(stamp(format!(" >  {}", sent_words(&line))));
                }
                if event.cut {
                    cut_off(
                        &mut lines,
                        stream,
                        partial,
                        true,
                        "longer than the recorder copies",
                    );
                }
            }
            Kind::Rx if event.error.is_some() => {
                lines.push(stamp(format!("  < read{}", failure(event))));
            }
            Kind::Rx => {
                let partial = receiving.entry(stream).or_default();
                (partial.seq, partial.at_us) = (event.seq, event.at_us);
                partial.bytes.extend_from_slice(event.bytes());
                while let Some(end) = partial.bytes.iter().position(|&b| b == b'\n') {
                    let raw: Vec<u8> = partial.bytes.drain(..=end).collect();
                    let line = raw.trim_ascii_end();
                    if !line.is_empty() {
                        lines.push(stamp(format!("  < {}", reply_words(line))));
                    }
                }
            }
            Kind::Open if event.error.is_some() => lines.push(stamp(format!(
                "    open FAILED after {} ms: {}",
                event.extra,
                visible(event.bytes())
            ))),
            Kind::Open => lines.push(stamp(format!("    opened in {} ms", event.extra))),
            Kind::Why => lines.push(stamp(format!("    error: {}", visible(event.bytes())))),
            Kind::Flush => lines.push(stamp(format!(
                "    flush took {} ms{}",
                event.extra,
                failure(event)
            ))),
            Kind::Close => {
                if let Some(partial) = sending.get_mut(&stream) {
                    cut_off(
                        &mut lines,
                        stream,
                        partial,
                        true,
                        "cut off: the port closed",
                    );
                }
                if let Some(partial) = receiving.get_mut(&stream) {
                    cut_off(
                        &mut lines,
                        stream,
                        partial,
                        false,
                        "cut off: the port closed",
                    );
                }
                lines.push(stamp(format!("    closed in {} ms", event.extra)));
            }
        }
    }
    for (key, partial) in &mut sending {
        cut_off(&mut lines, *key, partial, true, "no line ending yet");
    }
    for (key, partial) in &mut receiving {
        cut_off(&mut lines, *key, partial, false, "no line ending yet");
    }
    for posted in notes {
        let text = format!("== {}", note_text(&posted.note));
        lines.push((posted.seq, posted.at_us, text));
    }
    lines.sort_by_key(|line| line.0);

    let mut gap = snapshot.gap_before;
    for (seq, at_us, text) in lines {
        if gap.is_some_and(|oldest| seq >= oldest) {
            out.push_str("---- older traffic was not kept ----\n");
            gap = None;
        }
        out.push_str(&clock(at_us));
        out.push(' ');
        out.push_str(&text);
        out.push('\n');
    }
}

// ---------------------------------------------------------------------------
// The writer thread
// ---------------------------------------------------------------------------

struct Running {
    id: u64,
    op: Op,
    since: Instant,
    recorded: bool,
}

/// One file on disk, to be written again with what followed.
struct Record {
    trigger: Trigger,
    path: PathBuf,
    due: Option<Instant>,
    written: Instant,
    reasons: Vec<String>,
    /// The stuck calls this file is about, and how they ended.
    ops: Vec<u64>,
    later: Vec<String>,
    /// Has it reached the disk once? Then a missing file was cleaned up or
    /// removed by hand, and is left that way.
    on_disk: bool,
    /// Everything between the reasons and the traffic, fixed at first write.
    summary: String,
}

struct Writer {
    folder: PathBuf,
    timing: Timing,
    usb_ids: fn(&str) -> Option<(u16, u16)>,
    notes: VecDeque<Posted>,
    running: Vec<Running>,
    records: Vec<Record>,
    /// The line already recorded as "stopped while unanswered".
    stopped_line: Option<u64>,
    port: String,
    usb: Option<(u16, u16)>,
    connected_at_us: Option<u64>,
    jobs: u32,
    complained: bool,
}

impl Writer {
    fn handle(&mut self, rec: &Arc<Recorder>, posted: Posted) {
        let (seq, at_us) = (posted.seq, posted.at_us);
        let mut fault = None;
        let mut stopping = false;
        match &posted.note {
            Note::Started { id, op, detail } => {
                self.running.push(Running {
                    id: *id,
                    op: *op,
                    since: Instant::now(),
                    recorded: false,
                });
                if *op == Op::Connect {
                    self.port = detail.clone();
                    self.usb = None;
                    self.connected_at_us = None;
                    self.jobs = 0;
                }
            }
            Note::Ended {
                id,
                op,
                ok,
                text,
                trouble,
            } => {
                // How long the call took, however short of being stuck.
                let mut took = String::new();
                if let Some(at) = self.running.iter().position(|r| r.id == *id) {
                    let call = self.running.remove(at);
                    took = format!(" (after {:.1} s)", call.since.elapsed().as_secs_f64());
                    if call.recorded {
                        self.ended_late(call, text);
                    }
                }
                stopping = *op != Op::Connect;
                if *op == Op::Connect {
                    self.connected_at_us = ok.then_some(at_us);
                    self.look_up_usb(rec);
                }
                fault = trouble.map(|t| (t, format!("{text}{took}")));
            }
            Note::Fault { trigger, text } => fault = Some((*trigger, text.clone())),
            Note::JobBegun(_) => self.jobs += 1,
            Note::Info(_) => {}
            Note::Usb { port, ids } => {
                if *port == self.port {
                    self.usb = *ids;
                }
            }
        }
        if self.notes.len() == NOTE_LOG {
            self.notes.pop_front();
        }
        self.notes.push_back(posted);

        // The operator may act before any detector does: look after every STOP
        // and disconnect for a line the machine had gone idle on. Only once
        // the call has ENDED: copying the ring while it runs would make the
        // reset's flush, or a closing handle, find the ring busy.
        if stopping {
            let snapshot = rec.snapshot();
            let conn = conn_at(&snapshot, seq);
            if let Some(line) = read_wire(&snapshot, conn, seq).frozen_line() {
                if self.stopped_line != Some(line) {
                    self.stopped_line = Some(line);
                    let trigger = Trigger::Unanswered;
                    self.record(rec, trigger, String::new(), seq, at_us, None);
                }
            }
        }
        if let Some((trigger, text)) = fault {
            // With no port ever opened there is nothing to show.
            if !(trigger == Trigger::StopNotSent && rec.opened.load(Ordering::SeqCst) == 0) {
                self.record(rec, trigger, text, seq, at_us, None);
            }
        }
    }

    /// A call already recorded as stuck has ended: write its file again.
    fn ended_late(&mut self, call: Running, text: &str) {
        let line = format!(
            "{} ended after {:.1} s: {text}",
            call.op.name(),
            call.since.elapsed().as_secs_f64()
        );
        for record in &mut self.records {
            if record.ops.contains(&call.id) {
                record.later.push(line.clone());
                record.due = Some(Instant::now());
            }
        }
    }

    /// On a thread of its own, once the connect has ended: listing ports can
    /// block, and must not stop the timers or meet the open.
    fn look_up_usb(&self, rec: &Arc<Recorder>) {
        let (rec, port, lookup) = (rec.clone(), self.port.clone(), self.usb_ids);
        let _ = std::thread::Builder::new()
            .name("connection-recorder-usb".into())
            .spawn(move || {
                let ids = lookup(&port);
                rec.post(Note::Usb { port, ids });
            });
    }

    fn tick(&mut self, rec: &Recorder) {
        if rec.ring.is_poisoned() {
            drop(rec.lock_ring());
        }
        let restarted = rec.restarted.swap(0, Ordering::SeqCst);
        if restarted != 0 {
            let text = "a reset banner arrived that Kerf did not ask for".into();
            let trigger = Trigger::Banner;
            self.record(rec, trigger, text, restarted, rec.wall_us(), None);
        }
        let stuck: Vec<(u64, Op, Duration)> = self
            .running
            .iter_mut()
            .filter(|r| !r.recorded && r.since.elapsed() >= self.timing.stuck)
            .map(|r| {
                r.recorded = true;
                (r.id, r.op, r.since.elapsed())
            })
            .collect();
        for (id, op, running) in stuck {
            let text = format!("not finished after {:.1} s", running.as_secs_f64());
            let seq = rec.next_seq();
            let trigger = Trigger::Stuck(op);
            self.record(rec, trigger, text, seq, rec.wall_us(), Some(id));
        }
        let now = Instant::now();
        let mut records = std::mem::take(&mut self.records);
        for record in &mut records {
            if record.due.is_some_and(|due| now >= due) {
                record.due = None;
                // A failed first write gets its second chance here.
                if !record.on_disk || record.path.exists() {
                    record.on_disk |= self.write_file(rec, &rec.snapshot(), record);
                }
            }
        }
        let merge = self.timing.merge;
        records.retain(|r| {
            r.due.is_some()
                || r.written.elapsed() < merge
                || self.running.iter().any(|call| r.ops.contains(&call.id))
        });
        self.records = records;
    }

    /// Write a new record, unless one of this kind was written just now: then
    /// add to that one and see that it is written again.
    fn record(
        &mut self,
        rec: &Recorder,
        trigger: Trigger,
        text: String,
        cut: u64,
        at_us: u64,
        op: Option<u64>,
    ) {
        let reason = match text.is_empty() {
            true => trigger.describe(),
            false => format!("{}: {text}", trigger.describe()),
        };
        let Timing { merge, rewrite, .. } = self.timing;
        let recent = self
            .records
            .iter_mut()
            .rev()
            .find(|r| r.trigger == trigger && r.written.elapsed() < merge);
        if let Some(record) = recent {
            record.reasons.push(reason);
            record.ops.extend(op);
            record.due.get_or_insert(Instant::now() + rewrite);
            return;
        }
        let mut unix_ms = rec.wall_us() / 1000;
        let mut path = self.folder.join(file_name(unix_ms));
        while path.exists() {
            unix_ms += 1;
            path = self.folder.join(file_name(unix_ms));
        }
        let snapshot = rec.snapshot();
        let mut record = Record {
            trigger,
            path,
            due: Some(Instant::now() + rewrite),
            written: Instant::now(),
            reasons: vec![reason],
            ops: op.into_iter().collect(),
            later: Vec::new(),
            on_disk: false,
            summary: self.summary(rec, &snapshot, trigger, cut, at_us),
        };
        record.on_disk = self.write_file(rec, &snapshot, &record);
        self.records.push(record);
    }

    fn summary(
        &self,
        rec: &Recorder,
        snapshot: &Snapshot,
        trigger: Trigger,
        cut: u64,
        at_us: u64,
    ) -> String {
        let wire = read_wire(snapshot, conn_at(snapshot, cut), cut);
        let since_connect = self
            .connected_at_us
            .map(|c| format!("{:.0}", at_us.saturating_sub(c) as f64 / 1e6))
            .unwrap_or_else(|| "not known".into());
        let bf = wire
            .bf
            .map(|(planner, rx)| format!("{planner},{rx}"))
            .unwrap_or_else(|| "not seen".into());
        let position = wire
            .position
            .map(|(kind, p)| format!("{kind:?} {:.3},{:.3},{:.3}", p[0], p[1], p[2]))
            .unwrap_or_else(|| "not seen".into());
        let axis = |letter: &str, value: Option<f64>| {
            value
                .map(|v| format!("{letter}{v}"))
                .unwrap_or_else(|| format!("{letter} not seen"))
        };
        let offset = wire
            .wco
            .map(|w| format!("work offset {:.3},{:.3},{:.3}", w[0], w[1], w[2]))
            .unwrap_or_else(|| "offset not seen".into());
        let port = match self.usb {
            Some((vid, pid)) => format!("{}  USB {vid:04x}:{pid:04x}", self.port),
            None => self.port.clone(),
        };
        let mut running: String = self
            .running
            .iter()
            .map(|r| {
                format!(
                    "  still running: {} for {:.1} s\n",
                    r.op.name(),
                    r.since.elapsed().as_secs_f64()
                )
            })
            .collect();
        let mut waiting_on = |what: String, began: &AtomicU64| {
            let began = began.load(Ordering::SeqCst);
            if began > 0 {
                let waited = rec.now_us().saturating_sub(began - 1) as f64 / 1e6;
                running.push_str(&format!("  {what} has not returned for {waited:.1} s\n"));
            }
        };
        waiting_on("opening the port".into(), &rec.opening);
        for (h, began) in rec.flushing.iter().enumerate() {
            waiting_on(format!("a flush on h{h}"), began);
        }
        for (h, began) in rec.closing.iter().enumerate() {
            waiting_on(format!("closing h{h}"), began);
        }
        format!(
            "Port: {port}\n\
             \n\
             Summary\n\
             \x20 last line sent: {line}\n\
             \x20 seconds since connect: {since_connect}\n\
             \x20 jobs since connect: {jobs}\n\
             \x20 Idle replies since that line: {idle}\n\
             \x20 last Bf: {bf}\n\
             \x20 last position: {position}\n\
             \x20 last commanded target: {x} {y} (assumed absolute; {offset})\n\
             \x20 reading: {reading}\n\
             {running}\
             \n\
             Not kept: {dropped} events dropped, {cut_writes} long writes shortened\n",
            line = wire
                .last_line
                .as_deref()
                .map_or("none".into(), sent_as_kept),
            jobs = self.jobs,
            idle = wire.idle_since_line,
            x = axis("X", wire.target[0]),
            y = axis("Y", wire.target[1]),
            reading = reading(&wire, trigger).words(),
            dropped = rec.dropped.load(Ordering::Relaxed),
            cut_writes = rec.cut.load(Ordering::Relaxed),
        )
    }

    fn write_file(&mut self, rec: &Recorder, snapshot: &Snapshot, record: &Record) -> bool {
        let (y, mo, d, h, mi, s, _) = utc(rec.wall_us() / 1000);
        let mut out = format!(
            "Kerf connection record\n\
             \n\
             This file holds what Kerf and the controller sent each other, including the\n\
             G-code lines of the job, so it describes part of your design. Kerf saves it\n\
             on this computer and sends it nowhere. Comments are left out of sent lines.\n\
             A sent line that is not G-code or one of Kerf's own commands, and a reply of\n\
             no shape Kerf knows, is cut to how it starts and how long it is.\n\
             \n\
             Kerf {version}\n\
             Written {y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02} UTC\n",
            version = env!("CARGO_PKG_VERSION"),
        );
        for reason in &record.reasons {
            out.push_str(&format!("Why: {reason}\n"));
        }
        for later in &record.later {
            out.push_str(&format!("Later: {later}\n"));
        }
        out.push_str(&record.summary);
        out.push_str(
            "\nTraffic and notes. > was sent, < was received. c is the connection, h0 the\n\
             port as opened, h1 and h2 its copies for real-time bytes and reading. Times\n\
             are the computer's clock in UTC, so sleep shows as a gap; durations leave\n\
             sleep out. errno is read just after a failed call and after a failed wait\n\
             can be left over from an earlier one.\n",
        );
        render_traffic(&mut out, snapshot, &self.notes);

        let temporary = record.path.with_extension("tmp");
        let written = std::fs::write(&temporary, out)
            .and_then(|()| std::fs::rename(&temporary, &record.path));
        let reached_disk = written.is_ok();
        if !reached_disk {
            let _ = std::fs::remove_file(&temporary);
        }
        match written {
            Ok(()) => clean_up(&self.folder),
            Err(e) if !self.complained => {
                self.complained = true;
                eprintln!("[recorder] could not write a record: {e}");
            }
            Err(_) => {}
        }
        reached_disk
    }
}

/// Start the thread that owns formatting, files and timers. It ends when the
/// last holder of the recorder does.
pub(crate) fn spawn_writer(
    recorder: &Arc<Recorder>,
    notes: Receiver<Posted>,
    folder: PathBuf,
    timing: Timing,
    usb_ids: fn(&str) -> Option<(u16, u16)>,
) -> io::Result<()> {
    let weak: Weak<Recorder> = Arc::downgrade(recorder);
    let mut writer = Writer {
        folder,
        timing,
        usb_ids,
        notes: VecDeque::with_capacity(NOTE_LOG),
        running: Vec::new(),
        records: Vec::new(),
        stopped_line: None,
        port: "not known".into(),
        usb: None,
        connected_at_us: None,
        jobs: 0,
        complained: false,
    };
    std::thread::Builder::new()
        .name("connection-recorder".into())
        .spawn(move || loop {
            let next = notes.recv_timeout(timing.tick);
            if matches!(next, Err(RecvTimeoutError::Disconnected)) {
                break;
            }
            let Some(rec) = weak.upgrade() else {
                break;
            };
            // A panic costs one note or one tick, not the thread.
            if let Ok(posted) = next {
                let _ = catch_unwind(AssertUnwindSafe(|| writer.handle(&rec, posted)));
                #[cfg(test)]
                rec.hooks.handled.fetch_add(1, Ordering::SeqCst);
            }
            let _ = catch_unwind(AssertUnwindSafe(|| writer.tick(&rec)));
        })
        .map(|_| ())
}

/// The USB ids of `port`, without opening any port: on Linux the port crate's
/// own listing opens built-in ones, so sysfs is read directly there.
#[cfg(target_os = "linux")]
fn usb_ids(port: &str) -> Option<(u16, u16)> {
    sysfs_usb_ids(Path::new("/sys/class/tty"), port)
}

#[cfg(any(target_os = "linux", test))]
fn sysfs_usb_ids(class: &Path, port: &str) -> Option<(u16, u16)> {
    let port = std::fs::canonicalize(port).unwrap_or_else(|_| port.into());
    let device = class.join(port.file_name()?).join("device");
    let device = std::fs::canonicalize(device).ok()?;
    let id = |dir: &Path, file: &str| {
        let text = std::fs::read_to_string(dir.join(file)).ok()?;
        u16::from_str_radix(text.trim(), 16).ok()
    };
    // The ids sit on the USB device, a few levels above the tty's own node.
    device
        .ancestors()
        .take(4)
        .find_map(|dir| Some((id(dir, "idVendor")?, id(dir, "idProduct")?)))
}

/// Elsewhere the listing reads the system's registry and opens nothing.
#[cfg(not(target_os = "linux"))]
fn usb_ids(port: &str) -> Option<(u16, u16)> {
    let ports = serialport::available_ports().ok()?;
    match ports.into_iter().find(|p| p.port_name == port)?.port_type {
        serialport::SerialPortType::UsbPort(info) => Some((info.vid, info.pid)),
        _ => None,
    }
}

static RECORDER: OnceLock<Arc<Recorder>> = OnceLock::new();

/// The app's recorder. `None` when it could not be set up: ports are then not
/// wrapped.
pub(crate) fn global() -> Option<&'static Arc<Recorder>> {
    RECORDER.get()
}

/// Set up the app's recorder, writing to `folder`. A failure leaves recording
/// off and is logged once; it never stops the app.
pub(crate) fn start(folder: PathBuf) {
    let started = std::fs::create_dir_all(&folder).and_then(|()| {
        let (recorder, notes) = Recorder::new(NOTE_CAPACITY);
        spawn_writer(&recorder, notes, folder, Timing::default(), usb_ids)?;
        let _ = RECORDER.set(recorder);
        Ok(())
    });
    if let Err(e) = started {
        eprintln!("[recorder] off: {e}");
    }
}

#[cfg(test)]
#[path = "serial_recorder_tests.rs"]
mod tests;
