//! Motion-trust tests (relay `kerf-safety-motion-trust`, batch B1).
//!
//! Driven through the production bodies (`serial_send_inner`,
//! `serial_get_status_inner`, `serial_stream_job_inner`, `serial_stop_inner`,
//! `serial_connect_inner`, `disconnect_inner`) over a one-brain `ScriptedPort`
//! whose writer, reader and realtime handles share one ordered trace.
//!
//! Script separators are pre-released hold points: a `HoldUntilRelease`
//! step ends `bytes_to_read`'s contiguous-data count (so a drain stops there)
//! but costs no timeout tick when read.

use super::*;
use crate::sim::scripted_port::{HandleRole, ScriptStep, ScriptedPort, TraceEvent};

const BANNER: &[u8] = b"Grbl 1.1h ['$' for help]\r\n";

/// A console relative motion (class `Motion`). B1's tests used a `$J=` jog
/// as their motion carrier; from B2+B3 a jog is admitted only from a clean
/// home, mm units and a matching basis, so these tests move by console.
const MOVE: &str = "G91 G0 X1";

/// Pre-released separator hold ids.
const SEPS: [&str; 12] = [
    "s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10", "s11",
];

pub(super) struct Rig {
    pub inner: Arc<SerialInner>,
    pub base: ScriptedPort,
}

pub(super) fn sep(i: usize) -> ScriptStep {
    ScriptStep::HoldUntilRelease { id: SEPS[i] }
}

pub(super) fn data(d: &'static [u8]) -> ScriptStep {
    ScriptStep::Data(d)
}

fn channel_for(base: &ScriptedPort) -> CommandChannel {
    CommandChannel {
        writer: Box::new(base.clone_with_role(HandleRole::Writer)),
        reader: BufReader::new(
            Box::new(base.clone_with_role(HandleRole::Reader)) as Box<dyn SerialPort>
        ),
        pending: Vec::new(),
    }
}

/// Pre-release every separator (several times each, so an id may recur).
pub(super) fn release_seps(base: &ScriptedPort) {
    for id in SEPS {
        for _ in 0..16 {
            base.release_hold(id);
        }
    }
}

/// An installed, idle connection over a scripted port.
pub(super) fn rig(script: Vec<ScriptStep>) -> Rig {
    let base = ScriptedPort::new(script);
    release_seps(&base);
    let inner = Arc::new(SerialInner {
        command: Mutex::new(Some(channel_for(&base))),
        realtime: Mutex::new(Some(
            Box::new(base.clone_with_role(HandleRole::Realtime)) as Box<dyn SerialPort>
        )),
        connected: AtomicBool::new(true),
        pump_in_flight: AtomicBool::new(false),
        job_abort: AtomicBool::new(false),
        session: SerialSession::default(),
    });
    inner.session.epoch.store(1, Ordering::SeqCst);
    inner.session.phase.store(PHASE_IDLE, Ordering::SeqCst);
    Rig { inner, base }
}

pub(super) fn send(r: &Rig, cmd: &str) -> Result<SendOutcome, String> {
    serial_send_inner(&r.inner, cmd, None, cur(&r.inner), None)
}

pub(super) fn poll(r: &Rig) -> StatusOutcome {
    serial_get_status_inner(&r.inner, cur(&r.inner)).expect("status poll")
}

/// The published snapshot as TS sees it (JSON), so the reproduce-first
/// versions of these tests compile against the pre-B1 tree.
pub(super) fn snap_json(r: &Rig) -> serde_json::Value {
    serde_json::to_value(r.inner.session.read_snapshot().expect("a snapshot")).unwrap()
}

pub(super) fn writer_bytes(trace: &[TraceEvent]) -> Vec<u8> {
    trace
        .iter()
        .filter_map(|e| match e {
            TraceEvent::Write {
                role: HandleRole::Writer,
                data,
            } => Some(data.clone()),
            _ => None,
        })
        .flatten()
        .collect()
}

// ── N1 (reproduce-first): the drain and status-read sites ──────────────────

/// Home, observe, then a banner reaches the pre-write drain of the next
/// send. The published snapshot must stop saying homed.
#[test]
fn n1_banner_at_the_send_drain_revokes_homed() {
    let r = rig(vec![
        sep(0),
        data(b"ok\r\n"), // $H
        sep(0),
        data(b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n"), // barrier probe
        data(BANNER),                                      // buffered before the next send: drained
        sep(1),
        data(b"[GC:G0 G54 G17 G21 G90 G94 M5 M9 T0 F0 S0]\r\nok\r\n"), // $G
        sep(2),
        data(b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n"),
    ]);
    send(&r, "$H").unwrap();
    poll(&r);
    assert_eq!(
        snap_json(&r)["homed"],
        serde_json::Value::Bool(true),
        "control: a clean $H grants homed"
    );
    send(&r, "$G").unwrap();
    poll(&r);
    assert_eq!(
        snap_json(&r)["homed"],
        serde_json::Value::Bool(false),
        "a banner drained before a write revokes homed"
    );
}

/// Home, observe (the observation is then current, so the next poll takes
/// the ordinary status read), then a banner arrives inside that read.
#[test]
fn n1_banner_at_the_status_read_revokes_homed() {
    let r = rig(vec![
        sep(0),
        data(b"ok\r\n"), // $H
        sep(0),
        data(b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n"), // barrier probe
        sep(1),
        data(BANNER),
        data(b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n"),
    ]);
    send(&r, "$H").unwrap();
    poll(&r);
    assert_eq!(snap_json(&r)["homed"], serde_json::Value::Bool(true));
    poll(&r);
    assert_eq!(
        snap_json(&r)["homed"],
        serde_json::Value::Bool(false),
        "a banner read by the status read revokes homed"
    );
}

// ── N5 (reproduce-first): the observation barrier ──────────────────────────

/// A stale `<Idle|MPos:10…>` is already buffered after a jog's `ok`; the
/// real post-motion `<Idle|MPos:11…>` is the reply to the barrier's `?`.
#[test]
fn n5_barrier_drains_a_stale_idle_and_observes_the_probe_reply() {
    let r = rig(vec![
        sep(0),
        data(b"ok\r\n<Idle|MPos:10.000,0.000,0.000|FS:0,0>\r\n"),
        sep(0),
        data(b"<Idle|MPos:11.000,0.000,0.000|FS:0,0>\r\n"),
    ]);
    send(&r, MOVE).unwrap();
    let out = poll(&r);
    let snap = out.snapshot.expect("a snapshot");
    assert_eq!(
        snap.position,
        Some([11.0, 0.0, 0.0]),
        "the stale buffered Idle must not be the observation"
    );
    let j = snap_json(&r);
    assert_eq!(j["observedPos"], serde_json::json!([11.0, 0.0, 0.0]));
    assert_eq!(j["observedSeq"], serde_json::json!(snap.seq));
}

// ── N8 (reproduce-first): the uncontended stale-connection schedule ────────

/// Disconnect and reconnect run to completion; a send made for the OLD
/// connection must not reach the new port. B1 adds only the identity; the
/// refusal (and so this test going green) is B2+B3.
#[test]
fn n8_uncontended_stale_send_writes_nothing_to_the_new_port() {
    let old = ScriptedPort::new(vec![data(BANNER)]);
    let new = ScriptedPort::new(vec![data(BANNER), data(b"ok\r\n")]);
    let inner = Arc::new(SerialInner::default());
    let o = old.clone_with_role(HandleRole::Writer);
    let old_conn = serial_connect_inner(&inner, "old", 115200, &|_| {}, &move |_, _| o.try_clone())
        .unwrap()
        .conn_id;
    disconnect_inner(&inner).unwrap();
    let n = new.clone_with_role(HandleRole::Writer);
    serial_connect_inner(&inner, "new", 115200, &|_| {}, &move |_, _| n.try_clone()).unwrap();
    let before = writer_bytes(&new.trace()).len();
    // The old connection's send names the old connection (B2+B3).
    let res = serial_send_inner(&inner, "G91 G0 X50", None, old_conn, None);
    assert!(
        res.as_ref()
            .is_err_and(|e| e.starts_with("refused: stale-connection:")),
        "{res:?}"
    );
    let after = writer_bytes(&new.trace());
    assert_eq!(
        after.len(),
        before,
        "a send for the old connection wrote to the new port: {:?}",
        String::from_utf8_lossy(&after[before..])
    );
}

// ═══════════════════════════════════════════════════════════════════════════
// B1 suite
// ═══════════════════════════════════════════════════════════════════════════

use super::serial_session::{
    classify_outbound, lock_rank, normalize_grbl_line, Outbound, TrustView,
};
use std::thread;

const IDLE0: &[u8] = b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n";

fn tv(r: &Rig) -> TrustView {
    r.inner.session.trust_view()
}

fn epoch(r: &Rig) -> u64 {
    tv(r).trust_epoch
}

fn nap(_: Duration) {
    thread::sleep(Duration::from_millis(1));
}

/// A rig whose script starts with `$H` → `ok` and one barrier observation
/// (`IDLE0`), followed by `rest`. Returns homed and observed.
fn homed_rig(rest: Vec<ScriptStep>) -> Rig {
    let mut script = vec![sep(0), data(b"ok\r\n"), sep(0), data(IDLE0)];
    script.extend(rest);
    let r = rig(script);
    send(&r, "$H").unwrap();
    poll(&r);
    let v = tv(&r);
    assert!(v.homed, "precondition: homed after a clean $H: {v:?}");
    assert!(v.observed_seq.is_some(), "precondition: observed: {v:?}");
    r
}

// ── N1: every read site ────────────────────────────────────────────────────

#[test]
fn n1_run_pump_banner_terminal_revokes() {
    let r = homed_rig(vec![sep(1), data(BANNER)]);
    let e = epoch(&r);
    send(&r, "$G").unwrap();
    assert_eq!(epoch(&r), e + 1, "run_pump: the banner is noted once");
    assert!(!tv(&r).homed);
}

#[test]
fn n1_run_pump_alarm_line_revokes() {
    let r = homed_rig(vec![sep(1), data(b"ALARM:1\r\n")]);
    let e = epoch(&r);
    send(&r, "$G").unwrap();
    assert_eq!(epoch(&r), e + 1, "run_pump: ALARM:1 is noted");
    assert!(!tv(&r).homed);
}

#[test]
fn n1_run_pump_alarm_status_frame_revokes() {
    let r = homed_rig(vec![
        sep(1),
        data(b"<Alarm|MPos:0.000,0.000,0.000|FS:0,0>\r\nok\r\n"),
    ]);
    let e = epoch(&r);
    send(&r, "$G").unwrap();
    assert_eq!(epoch(&r), e + 1, "run_pump: <Alarm…> is noted");
    assert!(!tv(&r).homed);
}

#[test]
fn n1_run_pump_idle_status_frame_does_not_revoke() {
    let r = homed_rig(vec![
        sep(1),
        data(b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\nok\r\n"),
    ]);
    let e = epoch(&r);
    send(&r, "$G").unwrap();
    assert_eq!(epoch(&r), e, "an Idle frame and ok are not invalidating");
    assert!(tv(&r).homed);
}

#[test]
fn n1_drain_alarm_revokes() {
    let r = homed_rig(vec![data(b"ALARM:1\r\n"), sep(1), data(b"ok\r\n")]);
    let e = epoch(&r);
    send(&r, "$G").unwrap();
    assert_eq!(epoch(&r), e + 1, "the pre-write drain notes ALARM:1");
    assert!(!tv(&r).homed);
}

#[test]
fn n1_status_read_alarm_line_and_alarm_frame_revoke() {
    let r = homed_rig(vec![sep(1), data(b"ALARM:1\r\n"), data(IDLE0)]);
    let e = epoch(&r);
    poll(&r);
    assert_eq!(epoch(&r), e + 1, "status read notes ALARM:1");
    assert!(!tv(&r).homed);

    let r = homed_rig(vec![
        sep(1),
        data(b"<Alarm|MPos:0.000,0.000,0.000|FS:0,0>\r\n"),
    ]);
    let e = epoch(&r);
    poll(&r);
    assert_eq!(epoch(&r), e + 1, "status read notes <Alarm…>");
    assert!(!tv(&r).homed);
}

#[test]
fn n1_status_read_banner_advances_epoch_once() {
    let r = homed_rig(vec![sep(1), data(BANNER), data(IDLE0)]);
    let e = epoch(&r);
    poll(&r);
    assert_eq!(epoch(&r), e + 1);
}

#[test]
fn n1_buffered_pump_banner_revokes() {
    let r = homed_rig(vec![sep(1), data(BANNER)]);
    let job = serial_job_begin_inner(&r.inner).unwrap();
    let e = epoch(&r);
    let out = serial_stream_job_inner(&r.inner, "G1 X1 F100", job, true, &|_| Ok(())).unwrap();
    assert_eq!(out, "aborted");
    // +1 the noted banner, +1 the job ending without completing.
    assert_eq!(epoch(&r), e + 2, "buffered pump: the banner is noted");
    assert!(!tv(&r).homed);
}

#[test]
fn n1_connect_drain_notes_the_banner() {
    let port = ScriptedPort::new(vec![data(BANNER)]);
    let inner = Arc::new(SerialInner::default());
    let p = port.clone_with_role(HandleRole::Writer);
    serial_connect_inner(&inner, "p", 115200, &|_| {}, &move |_, _| p.try_clone()).unwrap();
    let v = inner.session.trust_view();
    // +1 the noted banner, +1 the connect install.
    assert_eq!(
        v.trust_epoch, 2,
        "connect drain: the banner is noted: {v:?}"
    );
    assert_eq!(v.conn_id, 1);
    assert!(!v.homed);

    // The drain function itself hands every line to the hook.
    let port = ScriptedPort::new(vec![data(b"\r\n"), data(b"ALARM:1\r\n"), data(BANNER)]);
    let mut ch = channel_for(&port);
    let mut seen = Vec::new();
    let banner = drain_startup_banner_noted(&mut ch, &mut |l: &str, c: LineClass| {
        seen.push((l.to_string(), c))
    });
    assert!(banner.contains("Grbl"));
    assert_eq!(
        seen,
        vec![
            ("ALARM:1".to_string(), LineClass::Alarm),
            ("Grbl 1.1h ['$' for help]".to_string(), LineClass::Banner),
        ]
    );
}

#[test]
fn n1_stop_read_notes_alarm_and_banner() {
    let r = homed_rig(vec![data(b"ALARM:3\r\n"), data(BANNER)]);
    let e = epoch(&r);
    let res = serial_stop_inner(&r.inner, &nap);
    assert!(matches!(res, StopResult::Confirmed { .. }), "{res:?}");
    // +1 close_admission, +1 the noted ALARM:3, +1 the noted banner.
    assert_eq!(epoch(&r), e + 3, "the stop read notes every line it takes");
    assert!(!tv(&r).homed);
}

// ── N2: reachable error paths ──────────────────────────────────────────────

#[test]
fn n2_run_pump_alarm_frame_then_io_error_advances_epoch() {
    let r = homed_rig(vec![
        sep(1),
        data(b"<Alarm|MPos:0.000,0.000,0.000|FS:0,0>\r\n"),
        ScriptStep::Error("boom".to_string()),
    ]);
    let e = epoch(&r);
    assert!(send(&r, "$G").is_err());
    assert_eq!(epoch(&r), e + 1, "the Status line was noted before the Err");
    assert!(!tv(&r).homed);
}

#[test]
fn n2_status_read_alarm_then_error_advances_epoch() {
    let r = homed_rig(vec![
        sep(1),
        data(b"ALARM:2\r\n"),
        ScriptStep::Error("boom".to_string()),
    ]);
    let e = epoch(&r);
    assert!(serial_get_status_inner(&r.inner, cur(&r.inner)).is_err());
    assert_eq!(epoch(&r), e + 1, "ALARM:2 was noted before the Err");
    assert!(!tv(&r).homed);
}

// ── N3: the grant ──────────────────────────────────────────────────────────

#[test]
fn n3_plain_home_ok_grants() {
    let r = rig(vec![sep(0), data(b"ok\r\n")]);
    assert!(!tv(&r).homed);
    send(&r, "$H").unwrap();
    assert!(tv(&r).homed);
}

#[test]
fn n3_home_axis_does_not_grant_and_revokes() {
    let r = homed_rig(vec![sep(1), data(b"ok\r\n")]);
    send(&r, "$HX").unwrap();
    assert!(!tv(&r).homed, "$HX never grants, and revokes");
}

#[test]
fn n3_home_with_alarm_frame_during_pump_does_not_grant() {
    let r = rig(vec![
        sep(0),
        data(b"<Alarm|MPos:0.000,0.000,0.000|FS:0,0>\r\nok\r\n"),
    ]);
    send(&r, "$H").unwrap();
    assert!(!tv(&r).homed, "an invalidating line during the $H call");
}

#[test]
fn n3_home_with_alarm_line_does_not_grant() {
    let r = rig(vec![sep(0), data(b"ALARM:9\r\n")]);
    send(&r, "$H").unwrap();
    assert!(!tv(&r).homed);
}

#[test]
fn n3_banner_drained_before_the_home_write_still_grants() {
    // Prior history is revoked by the drain; the new home re-earns trust.
    let r = rig(vec![data(BANNER), sep(0), data(b"ok\r\n")]);
    send(&r, "$H").unwrap();
    assert!(tv(&r).homed);
}

#[test]
fn n3_home_error_does_not_grant() {
    let r = rig(vec![sep(0), data(b"error:9\r\n")]);
    send(&r, "$H").unwrap();
    assert!(!tv(&r).homed);
}

// ── N5: the barrier, split-frame case ──────────────────────────────────────

#[test]
fn n5_split_stale_frame_is_completed_noted_and_discarded() {
    let r = rig(vec![
        sep(0),
        data(b"ok\r\n<Idle|MPos:10.000,0"),
        sep(1),
        data(b".000,0.000|FS:0,0>\r\n"),
        sep(2),
        data(b"<Idle|MPos:11.000,0.000,0.000|FS:0,0>\r\n"),
    ]);
    send(&r, MOVE).unwrap();
    let out = poll(&r);
    let snap = out.snapshot.unwrap();
    assert_eq!(snap.position, Some([11.0, 0.0, 0.0]));
    let v = tv(&r);
    assert_eq!(v.observed_pos, Some([11.0, 0.0, 0.0]));
    assert_eq!(v.observed_seq, Some(snap.seq));
    // The completed stale frame was published (as an ordinary snapshot)
    // before the probe: its seq precedes the observation's.
    assert_eq!(snap.seq, 2, "stale frame seq 1, observation seq 2");
    // And the probe `?` was written only after the stale tail was read.
    let trace = r.base.trace();
    let probe = trace
        .iter()
        .position(
            |e| matches!(e, TraceEvent::Write { role: HandleRole::Writer, data } if data == b"?"),
        )
        .expect("probe written");
    let tail_read = trace
        .iter()
        .position(|e| matches!(e, TraceEvent::HoldReleased { id } if id == "s1"))
        .expect("tail read");
    assert!(
        tail_read < probe,
        "the partial line completes before the probe: {trace:?}"
    );
}

#[test]
fn n5_still_partial_line_writes_no_probe_and_observes_nothing() {
    let r = rig(vec![
        sep(0),
        data(b"ok\r\n<Idle|MPos:10.000,0"),
        ScriptStep::Timeout,
    ]);
    send(&r, MOVE).unwrap();
    let out = poll(&r);
    assert_eq!(out.kind, StatusKind::NoResponse);
    assert!(tv(&r).observed_seq.is_none());
    assert!(
        !writer_bytes(&r.base.trace()).ends_with(b"?"),
        "no probe behind an unfinished line"
    );
}

#[test]
fn n5_barrier_waits_the_quiesce_after_motion() {
    let r = rig(vec![sep(0), data(b"ok\r\n"), sep(1), data(IDLE0)]);
    send(&r, MOVE).unwrap();
    let t = std::time::Instant::now();
    poll(&r);
    assert!(
        t.elapsed() >= Duration::from_millis(OBSERVE_QUIESCE_MS - 5),
        "the barrier must quiesce after a motion: {:?}",
        t.elapsed()
    );
    assert!(tv(&r).observed_seq.is_some());
}

#[test]
fn n5_barrier_reruns_until_idle() {
    let r = rig(vec![
        sep(0),
        data(b"ok\r\n"),
        sep(1),
        data(b"<Jog|MPos:0.500,0.000,0.000|FS:100,0>\r\n"),
        sep(2),
        data(b"<Idle|MPos:1.000,0.000,0.000|FS:0,0>\r\n"),
    ]);
    send(&r, MOVE).unwrap();
    poll(&r);
    assert!(
        tv(&r).observed_seq.is_none(),
        "a Jog observation is not current"
    );
    assert!(
        r.inner.session.observation_stale(),
        "and so the barrier re-runs"
    );
    poll(&r);
    assert_eq!(tv(&r).observed_pos, Some([1.0, 0.0, 0.0]));
}

#[test]
fn n5_current_observation_is_carried_by_later_snapshots() {
    let r = homed_rig(vec![
        sep(1),
        data(b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n"),
    ]);
    let first = tv(&r).observed_seq.unwrap();
    let out = poll(&r); // ordinary read: observation current
    let snap = out.snapshot.unwrap();
    assert!(snap.seq > first);
    assert_eq!(
        snap.observed_seq,
        Some(first),
        "same basis on a later frame"
    );
    assert_eq!(snap.observed_pos, Some([0.0, 0.0, 0.0]));
    assert!(snap.homed);
    assert_eq!(snap.conn_id, 0, "rig has no connect install");
}

// ── N6: the ledger ─────────────────────────────────────────────────────────

fn wait_for(what: &str, f: impl Fn() -> bool) {
    let deadline = std::time::Instant::now() + Duration::from_millis(1500);
    while !f() {
        assert!(
            std::time::Instant::now() < deadline,
            "never observed: {what}"
        );
        thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn n6_concurrent_motion_sends_are_all_counted() {
    let r = homed_rig(vec![
        sep(1),
        ScriptStep::HoldUntilRelease { id: "jogA" },
        data(b"ok\r\n"),
        sep(2),
        data(b"ok\r\n"),
        sep(3),
        data(IDLE0),
    ]);
    let pending = |r: &Rig| r.inner.session.trust().motion_pending;
    let a = {
        let inner = r.inner.clone();
        thread::spawn(move || serial_send_inner(&inner, MOVE, None, cur(&inner), None))
    };
    wait_for("A in its pump", || {
        r.base
            .trace()
            .iter()
            .any(|e| matches!(e, TraceEvent::HoldReached { id } if id == "jogA"))
    });
    assert_eq!(pending(&r), 1);
    let b = {
        let inner = r.inner.clone();
        thread::spawn(move || serial_send_inner(&inner, "G0 X1", None, cur(&inner), None))
    };
    wait_for("B counted while queued on command", || pending(&r) == 2);
    assert!(tv(&r).motion_pending);
    r.base.release_hold("jogA");
    a.join().unwrap().unwrap();
    b.join().unwrap().unwrap();
    assert_eq!(pending(&r), 0, "RAII decrement on return");
    assert!(!tv(&r).motion_pending);
    assert!(tv(&r).observed_seq.is_none(), "not observed after motion");
    poll(&r);
    assert!(tv(&r).observed_seq.is_some(), "observed after the barrier");
}

#[test]
fn n6_motion_guard_decrements_on_error_returns() {
    let r = rig(vec![sep(0), ScriptStep::Error("boom".to_string())]);
    assert!(send(&r, MOVE).is_err());
    assert_eq!(r.inner.session.trust().motion_pending, 0);
    // Non-motion sends are not counted.
    let r = rig(vec![
        sep(0),
        ScriptStep::HoldUntilRelease { id: "q" },
        data(b"ok\r\n"),
    ]);
    let inner = r.inner.clone();
    let h = thread::spawn(move || serial_send_inner(&inner, "$G", None, cur(&inner), None));
    wait_for("in pump", || {
        r.base
            .trace()
            .iter()
            .any(|e| matches!(e, TraceEvent::HoldReached { id } if id == "q"))
    });
    assert_eq!(
        r.inner.session.trust().motion_pending,
        0,
        "$G is not motion"
    );
    r.base.release_hold("q");
    h.join().unwrap().unwrap();
}

#[test]
fn n6_job_admission_clears_the_observation() {
    let r = homed_rig(vec![
        sep(1),
        data(b"ok\r\n"),
        sep(2),
        data(b"ok\r\n"),
        sep(3),
        data(IDLE0),
    ]);
    let w0 = r.inner.session.trust().motion_writes;
    let job = serial_job_begin_inner(&r.inner).unwrap();
    assert!(
        tv(&r).observed_seq.is_none(),
        "admitting a job clears the observation, before any line"
    );
    serial_send_inner(&r.inner, "G1 X1 F100", Some(job), cur(&r.inner), None).unwrap();
    serial_send_inner(&r.inner, "M5", Some(job), cur(&r.inner), None).unwrap();
    serial_job_end_inner(&r.inner, job).unwrap();
    assert!(tv(&r).observed_seq.is_none());
    assert_eq!(
        r.inner.session.trust().motion_writes,
        w0 + 2,
        "job lines are motion"
    );
    poll(&r);
    assert!(tv(&r).observed_seq.is_some(), "a new barrier observes");
}

#[test]
fn n6_job_line_write_clears_the_observation() {
    // Isolated from admission: re-observe after begin, then one line.
    let r = homed_rig(vec![sep(1), data(IDLE0), sep(2), data(b"ok\r\n")]);
    let job = serial_job_begin_inner(&r.inner).unwrap();
    poll(&r);
    assert!(tv(&r).observed_seq.is_some());
    serial_send_inner(&r.inner, "M5", Some(job), cur(&r.inner), None).unwrap();
    assert!(
        tv(&r).observed_seq.is_none(),
        "a job line is a motion write"
    );
}

#[test]
fn n6_buffered_job_lines_are_motion_writes() {
    let r = homed_rig(vec![sep(1), data(b"ok\r\nok\r\n")]);
    let w0 = r.inner.session.trust().motion_writes;
    let job = serial_job_begin_inner(&r.inner).unwrap();
    let out = serial_stream_job_inner(&r.inner, "G1 X1 F100\nM5", job, true, &|_| Ok(())).unwrap();
    assert_eq!(out, "complete");
    assert_eq!(r.inner.session.trust().motion_writes, w0 + 2);
    assert!(tv(&r).observed_seq.is_none());
    assert!(tv(&r).homed, "a completed job keeps the home");
}

// ── N7: literal Idle ───────────────────────────────────────────────────────

#[test]
fn n7_only_literal_idle_with_mpos_is_an_observation() {
    let cases: [(&'static [u8], bool); 7] = [
        (b"<Idle|MPos:1.000,2.000,0.000|FS:0,0>\r\n", true),
        (b"<Check|MPos:1.000,2.000,0.000|FS:0,0>\r\n", false),
        (b"<Sleep|MPos:1.000,2.000,0.000|FS:0,0>\r\n", false),
        (b"<Hold:0|MPos:1.000,2.000,0.000|FS:0,0>\r\n", false),
        (b"<Idle|WPos:1.000,2.000,0.000|FS:0,0>\r\n", false),
        (b"<Idle|FS:0,0>\r\n", false),
        (b"<Idle|MPos:1.000,nan,0.000|FS:0,0>\r\n", false),
    ];
    for (frame, want) in cases {
        let r = rig(vec![sep(0), data(frame)]);
        poll(&r);
        let o = r
            .inner
            .session
            .trust()
            .observed
            .expect("an observation was taken");
        assert_eq!(o.idle_mpos, want, "{}", String::from_utf8_lossy(frame));
        assert_eq!(o.mpos.is_some(), want);
        assert_eq!(tv(&r).observed_seq.is_some(), want);
    }
}

// ── N8 (B1 scope): connection identity bookkeeping ─────────────────────────

#[test]
fn n8_connect_and_disconnect_manage_the_connection_identity() {
    let a = ScriptedPort::new(vec![data(BANNER)]);
    let inner = Arc::new(SerialInner::default());
    let p = a.clone_with_role(HandleRole::Writer);
    serial_connect_inner(&inner, "a", 115200, &|_| {}, &move |_, _| p.try_clone()).unwrap();
    let v1 = inner.session.trust_view();
    assert_eq!(v1.conn_id, 1);
    // Trust some state, then tear down.
    {
        let mut t = inner.session.trust();
        t.homed_at = Some(t.trust_epoch);
        t.units_mm = Some(1);
    }
    disconnect_inner(&inner).unwrap();
    let v2 = inner.session.trust_view();
    assert_eq!(v2.conn_id, 0);
    assert!(v2.trust_epoch > v1.trust_epoch);
    assert!(!v2.homed && !v2.units_mm);
    assert!(inner.session.trust().units_mm.is_none());

    let b = ScriptedPort::new(vec![data(BANNER)]);
    let p = b.clone_with_role(HandleRole::Writer);
    serial_connect_inner(&inner, "b", 115200, &|_| {}, &move |_, _| p.try_clone()).unwrap();
    let v3 = inner.session.trust_view();
    assert_eq!(v3.conn_id, 2, "a new identity per connection");
    assert!(v3.trust_epoch > v2.trust_epoch);
    assert!(!v3.homed && !v3.units_mm && v3.observed_seq.is_none());
}

// ── N10: units ─────────────────────────────────────────────────────────────

const SETTINGS_MM: &[u8] = b"$0=10\r\n$13=0\r\n$32=1\r\nok\r\n";

#[test]
fn n10_settings_read_with_13_zero_sets_mm() {
    let r = rig(vec![sep(0), data(SETTINGS_MM)]);
    r.inner.session.trust().conn_id = 7;
    send(&r, "$$").unwrap();
    assert!(tv(&r).units_mm);
    assert_eq!(r.inner.session.trust().units_mm, Some(7));
}

#[test]
fn n10_no_units_without_a_connection() {
    let r = rig(vec![sep(0), data(SETTINGS_MM)]);
    send(&r, "$$").unwrap();
    assert!(!tv(&r).units_mm, "conn_id 0: no units");
}

fn mm_rig(rest: Vec<ScriptStep>) -> Rig {
    let mut script = vec![
        sep(0),
        data(b"ok\r\n"),
        sep(0),
        data(IDLE0),
        sep(0),
        data(SETTINGS_MM),
    ];
    script.extend(rest);
    let r = rig(script);
    r.inner.session.trust().conn_id = 1;
    send(&r, "$H").unwrap();
    poll(&r);
    send(&r, "$$").unwrap();
    let v = tv(&r);
    assert!(v.units_mm && v.homed, "precondition: {v:?}");
    r
}

#[test]
fn n10_report_units_write_clears_units_and_revokes_homed() {
    let r = mm_rig(vec![sep(1), data(b"ok\r\n")]);
    send(&r, "$13=1").unwrap();
    assert!(!tv(&r).units_mm);
    assert!(!tv(&r).homed, "$13 is frame-affecting");
}

#[test]
fn n10_frame_key_write_clears_units_and_revokes_homed() {
    let r = mm_rig(vec![sep(1), data(b"ok\r\n")]);
    send(&r, "$100=80").unwrap();
    assert!(!tv(&r).units_mm);
    assert!(!tv(&r).homed);
}

#[test]
fn n10_other_key_write_clears_units_only() {
    let r = mm_rig(vec![sep(1), data(b"ok\r\n")]);
    send(&r, "$32=1").unwrap();
    assert!(!tv(&r).units_mm);
    assert!(tv(&r).homed, "$32 is not frame-affecting");
}

#[test]
fn n10_startup_line_write_clears_units() {
    let r = mm_rig(vec![sep(1), data(b"ok\r\n")]);
    send(&r, "$N0=G21").unwrap();
    assert!(!tv(&r).units_mm);
}

#[test]
fn n10_settings_read_without_13_clears() {
    let r = mm_rig(vec![sep(1), data(b"$0=10\r\n$32=1\r\nok\r\n")]);
    send(&r, "$$").unwrap();
    assert!(!tv(&r).units_mm);
}

#[test]
fn n10_settings_read_with_13_one_clears() {
    let r = mm_rig(vec![sep(1), data(b"$13=0\r\n$13=1\r\nok\r\n")]);
    send(&r, "$$").unwrap();
    assert!(!tv(&r).units_mm);
}

#[test]
fn n10_settings_read_error_clears() {
    let r = mm_rig(vec![sep(1), ScriptStep::Error("boom".to_string())]);
    assert!(send(&r, "$$").is_err());
    assert!(!tv(&r).units_mm);
}

#[test]
fn n10_reset_settings_clears_units_and_revokes_homed() {
    let r = mm_rig(vec![sep(1), data(b"ok\r\n")]);
    send(&r, "$RST=$").unwrap();
    assert!(!tv(&r).units_mm);
    assert!(!tv(&r).homed);
}

#[test]
fn n10_banner_revokes_homed_but_keeps_units() {
    let r = mm_rig(vec![sep(1), data(BANNER)]);
    send(&r, "$G").unwrap();
    assert!(!tv(&r).homed);
    assert!(
        tv(&r).units_mm,
        "units live with the connection plus writes"
    );
}

#[test]
fn n10_units_serialise_as_mm_on_the_snapshot() {
    let r = mm_rig(vec![sep(1), data(IDLE0)]);
    poll(&r);
    let snap = r.inner.session.read_snapshot().unwrap();
    assert!(snap.units_mm);
    assert_eq!(snap.units, super::super::grbl_status::UnitsValidity::Mm);
    let j = snap_json(&r);
    assert_eq!(j["unitsMm"], serde_json::Value::Bool(true));
    assert_eq!(j["units"], serde_json::json!("Mm"));
    for key in [
        "connId",
        "trustEpoch",
        "homed",
        "unitsMm",
        "motionPending",
        "observedSeq",
        "observedPos",
    ] {
        assert!(j.get(key).is_some(), "snapshot JSON carries {key}: {j}");
    }
}

// ── N11: motion I/O error ──────────────────────────────────────────────────

#[test]
fn n11_motion_send_error_after_write_revokes_homed() {
    let r = homed_rig(vec![sep(1), ScriptStep::Error("io".to_string())]);
    let e = epoch(&r);
    assert!(send(&r, MOVE).is_err());
    assert_eq!(epoch(&r), e + 1, "position unknown after a failed motion");
    assert!(!tv(&r).homed);
}

#[test]
fn n11_non_motion_send_error_keeps_homed() {
    let r = homed_rig(vec![sep(1), ScriptStep::Error("io".to_string())]);
    assert!(send(&r, "$G").is_err());
    assert!(tv(&r).homed);
}

// ── Raw reset / jog cancel, and STOP ───────────────────────────────────────

#[test]
fn raw_reset_and_jog_cancel_revoke_homed_other_realtime_bytes_do_not() {
    for (b, revokes) in [
        (0x18u8, true),
        (0x85, true),
        (b'!', false),
        (b'~', false),
        (b'?', false),
    ] {
        let r = homed_rig(vec![]);
        send_byte_inner(&r.inner, cur(&r.inner), b).unwrap();
        assert_eq!(!tv(&r).homed, revokes, "byte 0x{b:02x}");
        assert!(r.base.trace().iter().any(
            |e| matches!(e, TraceEvent::Write { role: HandleRole::Realtime, data } if data == &[b])
        ));
    }
}

#[test]
fn realtime_reset_completes_while_command_lock_held_and_waits_only_on_submit() {
    let r = homed_rig(vec![]);
    let cmd = r.inner.command.lock().unwrap();
    // Hold `submit` as a job-line write would.
    let submit = r.inner.session.submit.lock().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    let inner = r.inner.clone();
    thread::spawn(move || {
        let _ = tx.send(send_byte_inner(&inner, cur(&inner), 0x18));
    });
    assert!(
        rx.recv_timeout(Duration::from_millis(50)).is_err(),
        "0x18 waits behind the one submit holder"
    );
    drop(submit);
    let res = rx
        .recv_timeout(Duration::from_millis(500))
        .expect("0x18 must complete while command is held once submit is free");
    assert!(res.is_ok());
    drop(cmd);
    assert!(!tv(&r).homed);
}

#[test]
fn stop_close_admission_revokes_homed() {
    let r = homed_rig(vec![data(BANNER)]);
    let e = epoch(&r);
    serial_stop_inner(&r.inner, &nap);
    // +1 close_admission, +1 the banner the stop read noted.
    assert_eq!(epoch(&r), e + 2);
}

// ── Grammar (classify-only in B1) ──────────────────────────────────────────

#[test]
fn grammar_normalises_like_grbl() {
    assert_eq!(normalize_grbl_line("  $j=g91 x1 f100 "), "$J=G91X1F100");
    assert_eq!(normalize_grbl_line("(a)$J=G91 X50"), "$J=G91X50");
    assert_eq!(normalize_grbl_line("G1 X1 ; X50"), "G1X1");
    assert_eq!(normalize_grbl_line("G1 (unclosed X5"), "G1");
    assert_eq!(normalize_grbl_line("/G1 X1"), "G1X1");
}

#[test]
fn grammar_classifies_jog_home_settings_reset() {
    let c = |s: &str| classify_outbound(s).unwrap();
    for s in [
        "$J=G91 X1",
        "  $j=g91 x1 f100 ",
        "$ J=G91 X1",
        "$J =G91X1",
        "(a)$J=G91 X50",
    ] {
        assert_eq!(c(s), Outbound::Jog, "{s:?}");
    }
    assert_eq!(c("$H"), Outbound::Home);
    assert_eq!(c("$h"), Outbound::Home);
    assert_eq!(c("$HX"), Outbound::HomeAxis);
    assert_eq!(c("$$"), Outbound::SettingsRead);
    assert_eq!(c("$RST=$"), Outbound::Reset);
    assert_eq!(c("$RST=*"), Outbound::Reset);
    assert_eq!(
        c("$13=1"),
        Outbound::SettingsWrite {
            key: 13,
            startup: false
        }
    );
    assert_eq!(
        c("$100 = 80"),
        Outbound::SettingsWrite {
            key: 100,
            startup: false
        }
    );
    assert_eq!(
        c("$N0=G21"),
        Outbound::SettingsWrite {
            key: 0,
            startup: true
        }
    );
    for s in ["$X", "$G", "$#", "$I", "$C", "$N", "$SLP", "$32"] {
        assert_eq!(c(s), Outbound::Other, "{s:?}");
    }
}

#[test]
fn grammar_motion_rule_matches_s3c_sets() {
    let c = |s: &str| classify_outbound(s).unwrap();
    for s in [
        "G0 X10",
        "g1y5 f100",
        "X5",
        "x-.5",
        "G28",
        "G30",
        "G38.2 Z-5",
        "G1 X1 (c)",
        "G0028",
        "Y+1",
    ] {
        assert_eq!(c(s), Outbound::Motion, "{s:?} is motion");
    }
    for s in [
        "M3 S0", "M5", "G4 P0.5", "G21", "G90", "G92.1", "G1 F100", "; X10", "(X10) M5", "G280", "",
    ] {
        assert_eq!(c(s), Outbound::Other, "{s:?} is not motion");
    }
}

#[test]
fn grammar_flags_malformed_payloads() {
    for s in [
        "$J=G91 X1\n$J=G91 X50",
        "$J=G91 X1\r",
        "G0 X1\u{18}",
        "$J=G91 X1?",
        "G0 X1!",
        "G0 X1~",
        "G0 X1\t",
        "G0 X1 \u{e9}",
        "G0 X1\u{7f}",
    ] {
        let e = classify_outbound(s).unwrap_err();
        assert!(e.starts_with("refused: malformed:"), "{s:?}: {e}");
    }
}

#[test]
fn n9_a_malformed_payload_is_refused_with_nothing_written_or_counted() {
    let r = homed_rig(vec![sep(1), data(b"ok\r\n")]);
    let before = writer_bytes(&r.base.trace()).len();
    let v0 = tv(&r);
    let e = send(&r, "G0 X1?").unwrap_err();
    assert!(e.starts_with("refused: malformed:"), "{e}");
    assert_eq!(writer_bytes(&r.base.trace()).len(), before, "zero bytes");
    assert_eq!(tv(&r), v0, "trust untouched: nothing was written");
    assert_eq!(r.inner.session.trust().motion_pending, 0);
}

// ── N12: source scan ───────────────────────────────────────────────────────

/// Every controller read site under `src/commands` (production code only):
/// `read_until(` and `pending.drain(`. The list is exact; a new read site
/// turns this red until it is added here WITH its `on_line` hook.
#[test]
fn n12_every_read_site_is_pinned_and_hooked() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands");
    let needles = [concat!("read_", "until("), concat!("pending.", "drain(")];
    let mut found: Vec<(String, String)> = Vec::new();
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        if !name.ends_with(".rs") || name.contains("_tests") {
            continue;
        }
        let src = std::fs::read_to_string(&path).unwrap();
        // Production code only: cut at the first test module.
        let prod = src.split("#[cfg(test)]\nmod ").next().unwrap();
        // Comments do not count as a hook (or as a site).
        let prod: String = prod
            .lines()
            .map(|l| l.split("//").next().unwrap_or(""))
            .collect::<Vec<_>>()
            .join("\n");
        // Split into functions; a site belongs to the function it sits in,
        // and that WHOLE function must hand its lines to the hook.
        let mut chunks: Vec<(String, String)> = vec![("<none>".to_string(), String::new())];
        for line in prod.lines() {
            let t = line.trim_start();
            if let Some(rest) = t
                .strip_prefix("pub fn ")
                .or_else(|| t.strip_prefix("pub(crate) fn "))
                .or_else(|| t.strip_prefix("fn "))
            {
                let f = rest.split(['(', '<']).next().unwrap().to_string();
                chunks.push((f, String::new()));
            }
            let last = chunks.last_mut().unwrap();
            last.1.push_str(line);
            last.1.push('\n');
        }
        for (f, text) in chunks {
            let sites = text
                .lines()
                .filter(|l| needles.iter().any(|n| l.contains(n)))
                .count();
            if sites == 0 {
                continue;
            }
            assert!(
                text.contains("on_line(") || text.contains("trust_note_line("),
                "{name}::{f} reads controller lines without the on_line hook"
            );
            for _ in 0..sites {
                found.push((name.clone(), f.clone()));
            }
        }
    }
    found.sort();
    let mut want: Vec<(String, String)> = [
        ("serial.rs", "drain_startup_banner_noted"),
        ("serial.rs", "send_claimed_stop"),
        ("serial_pump.rs", "complete_partial_line_noted"),
        ("serial_pump.rs", "drain_classified_noted"),
        ("serial_pump.rs", "read_status_bounded_noted"),
        ("serial_pump.rs", "run_buffered_pump_noted"),
        ("serial_pump.rs", "run_pump_noted"),
    ]
    .iter()
    .map(|(a, b)| (a.to_string(), b.to_string()))
    .collect();
    want.sort();
    assert_eq!(found, want, "the pinned read-site list");
}

// ── N13: lock order ────────────────────────────────────────────────────────

#[test]
#[should_panic(expected = "lock-order inversion")]
fn n13_tracker_panics_on_an_inversion() {
    let _t = lock_rank::hold(lock_rank::TRUST, "trust");
    let _s = lock_rank::hold(lock_rank::SUBMIT, "submit");
}

#[test]
fn n13_tracker_accepts_the_documented_order() {
    let _c = lock_rank::hold(lock_rank::COMMAND, "command");
    let _s = lock_rank::hold(lock_rank::SUBMIT, "submit");
    let _t = lock_rank::hold(lock_rank::TRUST, "trust");
    let _a = lock_rank::hold(lock_rank::ADMITTED_JOB, "admitted_job");
    let _n = lock_rank::hold(lock_rank::SNAPSHOT, "snapshot");
    drop((_n, _a, _t, _s, _c));
    let _r = lock_rank::hold(lock_rank::REALTIME, "realtime");
    let _t = lock_rank::hold(lock_rank::TRUST, "trust");
}

#[test]
fn n13_tracked_paths_hold_nothing_afterwards() {
    // Every tracked path releases its ranks: after a full homed cycle, a
    // stop, a job and a reconnect, this thread holds no rank.
    let r = homed_rig(vec![sep(1), data(b"ok\r\n"), data(BANNER)]);
    let job = serial_job_begin_inner(&r.inner).unwrap();
    serial_send_inner(&r.inner, "M5", Some(job), cur(&r.inner), None).unwrap();
    serial_job_end_inner(&r.inner, job).unwrap();
    serial_stop_inner(&r.inner, &nap);
    send_byte_inner(&r.inner, cur(&r.inner), 0x18).unwrap();
    disconnect_inner(&r.inner).unwrap();
    assert!(lock_rank::held().is_empty(), "{:?}", lock_rank::held());
}

// ── Fix pass (Razor W1 + NOTEs) ────────────────────────────────────────────

/// A STOP lands while the observation barrier holds `command` (quiescing
/// after a jog). The stop's own read cannot run, so the barrier must flag
/// the confirming banner it consumes at `script`'s window.
fn stop_during_barrier(script: Vec<ScriptStep>) {
    let r = rig(script);
    send(&r, MOVE).unwrap();
    let poller = {
        let inner = r.inner.clone();
        thread::spawn(move || serial_get_status_inner(&inner, cur(&inner)))
    };
    wait_for("barrier holds command", || {
        r.inner.command.try_lock().is_err()
    });
    let res = serial_stop_inner(&r.inner, &nap);
    poller.join().unwrap().unwrap();
    assert!(
        matches!(res, StopResult::Confirmed { .. }),
        "the barrier consumed the banner; the stop must still confirm: {res:?}"
    );
}

#[test]
fn w1_stop_confirms_when_the_barrier_drain_takes_the_banner() {
    stop_during_barrier(vec![
        sep(0),
        data(b"ok\r\n"),
        data(BANNER),
        sep(1),
        data(IDLE0),
    ]);
}

#[test]
fn w1_stop_confirms_when_the_barrier_partial_completion_takes_the_banner() {
    stop_during_barrier(vec![
        sep(0),
        data(b"ok\r\n"),
        data(b"Grbl 1.1h ['$' fo"),
        sep(1),
        data(b"r help]\r\n"),
        sep(2),
        data(IDLE0),
    ]);
}

#[test]
fn w1_stop_confirms_when_the_barrier_probe_takes_the_banner() {
    stop_during_barrier(vec![
        sep(0),
        data(b"ok\r\n"),
        sep(1),
        data(BANNER),
        data(IDLE0),
    ]);
}

#[test]
fn fix_n2_send_byte_bumps_before_the_reset_is_written() {
    let r = homed_rig(vec![]);
    let e = epoch(&r);
    let rt = r.inner.realtime.lock().unwrap(); // the write cannot happen yet
    let h = {
        let inner = r.inner.clone();
        thread::spawn(move || send_byte_inner(&inner, cur(&inner), 0x18))
    };
    wait_for("epoch bumped while the write is blocked", || {
        r.inner.session.trust().trust_epoch == e + 1
    });
    drop(rt);
    h.join().unwrap().unwrap();
}

#[test]
fn fix_n3_job_begin_takes_submit() {
    let r = homed_rig(vec![]);
    let submit = r.inner.session.submit.lock().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    let inner = r.inner.clone();
    thread::spawn(move || {
        let _ = tx.send(serial_job_begin_inner(&inner));
    });
    assert!(
        rx.recv_timeout(Duration::from_millis(50)).is_err(),
        "job admission must wait on submit"
    );
    drop(submit);
    rx.recv_timeout(Duration::from_millis(500))
        .unwrap()
        .unwrap();
}

#[test]
fn fix_partial_invalidating_line_completed_by_the_barrier_is_noted() {
    let r = homed_rig(vec![
        sep(1),
        data(b"ok\r\nALAR"),
        sep(2),
        data(b"M:1\r\n"),
        sep(3),
        data(IDLE0),
    ]);
    send(&r, MOVE).unwrap();
    assert!(tv(&r).homed, "a jog alone keeps the home");
    poll(&r);
    assert!(!tv(&r).homed, "the completed ALARM:1 was noted");
}

// ═══════════════════════════════════════════════════════════════════════════
// B2+B3 suite: connection identity and jog admission
// ═══════════════════════════════════════════════════════════════════════════

use super::serial_session::{TestHook, PHASE_STOPPING};

const JOG: &str = "$J=G21 G91 X1.000 F100";

/// The current observation's seq (the basis TS would send).
fn basis(r: &Rig) -> Option<u64> {
    tv(r).observed_seq
}

fn jog(r: &Rig, basis: Option<u64>) -> Result<SendOutcome, String> {
    serial_send_inner(&r.inner, JOG, None, cur(&r.inner), basis)
}

fn jog_bytes_written(r: &Rig) -> usize {
    let w = writer_bytes(&r.base.trace());
    w.windows(3).filter(|x| x == b"$J=").count()
}

fn refused_with(res: &Result<SendOutcome, String>, code: &str) -> bool {
    res.as_ref()
        .is_err_and(|e| e.starts_with(&format!("refused: {code}:")))
}

fn set_hook(r: &Rig, h: impl Fn(&str) + Send + Sync + 'static) {
    let h: TestHook = Arc::new(h);
    *r.inner.session.test_hook.lock().unwrap() = Some(h);
}

/// mm_rig (homed, observed, `$13=0`, conn 1) plus the jog's `ok`.
fn ready(rest: Vec<ScriptStep>) -> Rig {
    let mut s = vec![sep(1), data(b"ok\r\n")];
    s.extend(rest);
    let r = mm_rig(s);
    assert!(basis(&r).is_some(), "precondition: observed");
    r
}

// ── Admission: the control and every condition ─────────────────────────────

#[test]
fn b23_ready_jog_is_admitted_written_and_counted() {
    let r = ready(vec![]);
    let w0 = r.inner.session.trust().motion_writes;
    jog(&r, basis(&r)).expect("admitted");
    assert_eq!(jog_bytes_written(&r), 1);
    assert!(writer_bytes(&r.base.trace()).ends_with(b"$J=G21 G91 X1.000 F100\n"));
    assert_eq!(r.inner.session.trust().motion_writes, w0 + 1);
    assert!(basis(&r).is_none(), "a jog write clears the observation");
    assert!(tv(&r).homed, "a jog keeps the home");
}

#[test]
fn b23_not_homed_is_refused_with_nothing_written() {
    let r = ready(vec![]);
    r.inner.session.trust_bump();
    // Re-observe so only the home is missing.
    r.base.push_script(vec![sep(2), data(IDLE0)]);
    release_seps(&r.base);
    poll(&r);
    assert!(basis(&r).is_some());
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "not-homed"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 0);
}

#[test]
fn b23_units_not_mm_is_refused() {
    let r = ready(vec![]);
    r.inner.session.trust().units_mm = None;
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "units"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 0);
}

#[test]
fn b23_units_from_an_earlier_connection_are_refused() {
    let r = ready(vec![]);
    r.inner.session.trust().units_mm = Some(99);
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "units"), "{res:?}");
}

#[test]
fn b23_another_counted_motion_send_refuses_motion_pending() {
    let r = ready(vec![]);
    // A second motion send, counted before its `command` wait (as a queued
    // send is), is in flight.
    let queued = r.inner.session.motion_enter();
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "motion-pending"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 0);
    drop(queued);
    jog(&r, basis(&r)).expect("admitted once the other send returned");
}

#[test]
fn b23_after_motion_before_the_barrier_refuses_not_observed_then_admits() {
    let r = ready(vec![sep(2), data(IDLE0), sep(3), data(b"ok\r\n")]);
    let b = basis(&r);
    jog(&r, b).expect("first jog");
    let res = jog(&r, b);
    assert!(refused_with(&res, "not-observed"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 1);
    poll(&r); // the barrier observes
    assert!(basis(&r).is_some());
    let res = jog(&r, b);
    assert!(
        refused_with(&res, "stale-basis"),
        "the old basis is refused: {res:?}"
    );
    jog(&r, basis(&r)).expect("the barrier's basis is admitted");
    assert_eq!(jog_bytes_written(&r), 2);
}

#[test]
fn b23_non_idle_observation_is_not_observed() {
    let r = ready(vec![]);
    r.inner.session.trust().observed.as_mut().unwrap().idle_mpos = false;
    let res = jog(&r, basis(&r).or(Some(1)));
    assert!(refused_with(&res, "not-observed"), "{res:?}");
}

#[test]
fn b23_missing_or_wrong_basis_is_refused_stale_basis() {
    let r = ready(vec![]);
    let b = basis(&r).unwrap();
    for bad in [None, Some(b + 1), Some(b.wrapping_sub(1))] {
        let res = jog(&r, bad);
        assert!(refused_with(&res, "stale-basis"), "{bad:?}: {res:?}");
    }
    assert_eq!(jog_bytes_written(&r), 0);
}

#[test]
fn b23_admitted_job_refuses_job_active() {
    let r = ready(vec![sep(2), data(IDLE0)]);
    let _job = serial_job_begin_inner(&r.inner).unwrap();
    poll(&r); // re-observe, so only the job stands in the way
    assert!(basis(&r).is_some());
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "job-active"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 0);
}

#[test]
fn b23_stopping_phase_refuses_stopping() {
    let r = ready(vec![]);
    r.inner
        .session
        .phase
        .store(PHASE_STOPPING, Ordering::SeqCst);
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "stopping"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 0);
}

#[test]
fn b23_a_refused_jog_leaves_the_ledger_balanced() {
    let r = ready(vec![]);
    let _ = jog(&r, None);
    let t = r.inner.session.trust();
    assert_eq!(t.motion_pending, 0);
}

// ── N1 (Razor B1): a job admission during the barrier ──────────────────────

/// Job begin runs between the barrier's basis capture and its record (the
/// barrier holds `command`; job begin does not take it). The observation
/// must stay cleared.
#[test]
fn b23_n1_job_admitted_during_the_barrier_is_not_overwritten() {
    let r = ready(vec![sep(2), data(IDLE0)]);
    // Make the observation stale without an epoch or write change.
    r.inner.session.trust().observed = None;
    let fired = Arc::new(AtomicBool::new(false));
    {
        let inner = r.inner.clone();
        let fired = fired.clone();
        set_hook(&r, move |p| {
            if p == "barrier_after_basis" && !fired.swap(true, Ordering::SeqCst) {
                serial_job_begin_inner(&inner).expect("job begin");
            }
        });
    }
    poll(&r);
    assert!(fired.load(Ordering::SeqCst), "the interleaving ran");
    assert!(
        r.inner.session.trust().observed.is_none(),
        "a barrier that straddled a job admission recorded an observation"
    );
    assert!(basis(&r).is_none());
    // Control: the next barrier (after the admission) does observe.
    r.base.push_script(vec![sep(3), data(IDLE0)]);
    release_seps(&r.base);
    poll(&r);
    assert!(basis(&r).is_some(), "control: a later barrier observes");
}

// ── N4: STOP / raw reset / job begin against a jog inside `submit` ─────────

/// Runs a ready jog whose `jog_before_write` point starts `other` on a
/// second thread, waits (bounded) until `entered()` says it reached its
/// `submit` wait, checks it is parked (`parked()`), then lets the write go.
fn jog_against(
    r: &Rig,
    other: impl Fn(Arc<SerialInner>) + Send + Sync + 'static,
    entered_point: &'static str,
    parked: impl Fn(&SerialInner, &ScriptedPort) -> Result<(), String> + Send + Sync + 'static,
) -> thread::JoinHandle<()> {
    let fired = Arc::new(AtomicBool::new(false));
    let entered = Arc::new(AtomicBool::new(false));
    let handle: Arc<Mutex<Option<thread::JoinHandle<()>>>> = Arc::new(Mutex::new(None));
    let other = Arc::new(other);
    {
        let inner = r.inner.clone();
        let base = r.base.clone_with_role(HandleRole::Reader);
        let fired = fired.clone();
        let entered = entered.clone();
        let handle = handle.clone();
        set_hook(r, move |p| {
            if p == entered_point {
                entered.store(true, Ordering::SeqCst);
            }
            if p == "jog_before_write" && !fired.swap(true, Ordering::SeqCst) {
                let i2 = inner.clone();
                let o = other.clone();
                *handle.lock().unwrap() = Some(thread::spawn(move || o(i2)));
                let deadline = std::time::Instant::now() + Duration::from_secs(2);
                while !entered.load(Ordering::SeqCst) {
                    assert!(
                        std::time::Instant::now() < deadline,
                        "the other side never reached its submit wait"
                    );
                    thread::sleep(Duration::from_millis(1));
                }
                // It must be parked on `submit`, not past it.
                thread::sleep(Duration::from_millis(50));
                if let Err(e) = parked(&inner, &base) {
                    panic!("{e}");
                }
            }
        });
    }
    jog(r, basis(r)).expect("the jog was admitted before the other side");
    let h = handle.lock().unwrap().take().expect("the other side ran");
    h
}

fn realtime_resets(base: &ScriptedPort) -> usize {
    base.trace()
        .iter()
        .filter(|e| matches!(e, TraceEvent::Write { role: HandleRole::Realtime, data } if data == &[0x18]))
        .count()
}

fn jog_then_reset_order(base: &ScriptedPort) {
    let t = base.trace();
    let j = t
        .iter()
        .position(|e| matches!(e, TraceEvent::Write { role: HandleRole::Writer, data } if data.starts_with(b"$J=")))
        .expect("jog written");
    let x = t
        .iter()
        .position(|e| matches!(e, TraceEvent::Write { role: HandleRole::Realtime, data } if data == &[0x18]))
        .expect("0x18 written");
    assert!(j < x, "the jog's bytes must precede the 0x18: {t:?}");
}

#[test]
fn b23_n4_stop_waits_for_the_admitted_jog_write_then_resets() {
    let r = ready(vec![data(BANNER)]);
    let h = jog_against(
        &r,
        |i| {
            serial_stop_inner(&i, &nap);
        },
        "stop_entered",
        |inner, base| {
            if realtime_resets(base) != 0 {
                return Err("STOP's 0x18 was written while the jog held submit".into());
            }
            if inner.session.phase.load(Ordering::SeqCst) == PHASE_STOPPING {
                return Err("STOP closed admission while the jog held submit".into());
            }
            Ok(())
        },
    );
    h.join().unwrap();
    jog_then_reset_order(&r.base);
    assert_eq!(realtime_resets(&r.base), 1, "one stop, one reset");
    let res = jog(&r, basis(&r));
    assert!(
        refused_with(&res, "stopping") || refused_with(&res, "not-homed"),
        "{res:?}"
    );
    assert_eq!(jog_bytes_written(&r), 1);
}

#[test]
fn b23_n4_raw_reset_waits_for_the_admitted_jog_write() {
    let r = ready(vec![]);
    let e0 = Arc::new(std::sync::atomic::AtomicU64::new(0));
    e0.store(epoch(&r), Ordering::SeqCst);
    let e0c = e0.clone();
    let h = jog_against(
        &r,
        |i| {
            let c = cur(&i);
            send_byte_inner(&i, c, 0x18).unwrap();
        },
        "send_byte_before_submit",
        move |inner, base| {
            if realtime_resets(base) != 0 {
                return Err("the raw 0x18 was written while the jog held submit".into());
            }
            if inner.session.trust().trust_epoch != e0c.load(Ordering::SeqCst) {
                return Err("the raw reset bumped trust while the jog held submit".into());
            }
            Ok(())
        },
    );
    h.join().unwrap();
    jog_then_reset_order(&r.base);
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "not-homed"), "{res:?}");
}

#[test]
fn b23_n4_job_begin_waits_for_the_admitted_jog_write() {
    let r = ready(vec![]);
    let h = jog_against(
        &r,
        |i| {
            serial_job_begin_inner(&i).unwrap();
        },
        "job_begin_before_submit",
        |inner, _| {
            if inner.session.phase.load(Ordering::SeqCst) != PHASE_IDLE {
                return Err("job admitted while the jog held submit".into());
            }
            Ok(())
        },
    );
    h.join().unwrap();
    assert_eq!(r.inner.session.phase.load(Ordering::SeqCst), PHASE_ACTIVE);
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "job-active"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 1);
}

// ── N8: stale connection ───────────────────────────────────────────────────

struct Two {
    inner: Arc<SerialInner>,
    old_conn: u64,
    new: ScriptedPort,
}

fn connect_to(inner: &SerialInner, port: &ScriptedPort, name: &str) -> u64 {
    let p = port.clone_with_role(HandleRole::Writer);
    serial_connect_inner(inner, name, 115200, &|_| {}, &move |_, _| p.try_clone())
        .unwrap()
        .conn_id
}

/// Connected to "old"; `new` is the port a reconnect will open.
fn two() -> Two {
    let old = ScriptedPort::new(vec![data(BANNER)]);
    let new = ScriptedPort::new(vec![data(BANNER), data(b"ok\r\n"), data(IDLE0)]);
    let inner = Arc::new(SerialInner::default());
    let old_conn = connect_to(&inner, &old, "old");
    Two {
        inner,
        old_conn,
        new,
    }
}

fn reconnect(t: &Two) {
    disconnect_inner(&t.inner).unwrap();
    let c = connect_to(&t.inner, &t.new, "new");
    assert_ne!(c, t.old_conn);
}

/// Every write on `p` (the connect path clones all three handles from one
/// port, so roles do not separate them here).
fn port_writes(p: &ScriptedPort) -> Vec<Vec<u8>> {
    p.trace()
        .iter()
        .filter_map(|e| match e {
            TraceEvent::Write { data, .. } => Some(data.clone()),
            _ => None,
        })
        .collect()
}

/// The new port saw only its own connect's soft reset.
fn only_connect_writes(p: &ScriptedPort) -> bool {
    port_writes(p) == vec![vec![0x18u8]]
}

fn in_flight_reconnect(t: &Two, point: &'static str) {
    let inner = t.inner.clone();
    let new = t.new.clone_with_role(HandleRole::Writer);
    let old_conn = t.old_conn;
    let fired = Arc::new(AtomicBool::new(false));
    let h: TestHook = Arc::new(move |p: &str| {
        if p == point && !fired.swap(true, Ordering::SeqCst) {
            disconnect_inner(&inner).unwrap();
            let n = new.clone_with_role(HandleRole::Writer);
            let c =
                serial_connect_inner(&inner, "new", 115200, &|_| {}, &move |_, _| n.try_clone())
                    .unwrap()
                    .conn_id;
            assert_ne!(c, old_conn);
        }
    });
    *t.inner.session.test_hook.lock().unwrap() = Some(h);
}

#[test]
fn b23_n8_uncontended_stale_send_byte_and_status() {
    let t = two();
    reconnect(&t);
    assert!(only_connect_writes(&t.new), "{:?}", port_writes(&t.new));
    let e = send_byte_inner(&t.inner, t.old_conn, b'!').unwrap_err();
    assert!(e.starts_with("refused: stale-connection:"), "{e}");
    let e = serial_get_status_inner(&t.inner, t.old_conn).unwrap_err();
    assert!(e.starts_with("refused: stale-connection:"), "{e}");
    assert!(
        only_connect_writes(&t.new),
        "a stale feed hold or status probe reached the new port: {:?}",
        port_writes(&t.new)
    );
    // The exception: a reset is never refused.
    send_byte_inner(&t.inner, t.old_conn, 0x18).unwrap();
    assert_eq!(port_writes(&t.new), vec![vec![0x18u8], vec![0x18u8]]);
    // Control: the current connection is accepted.
    let c = cur(&t.inner);
    send_byte_inner(&t.inner, c, b'!').unwrap();
}

#[test]
fn b23_n8_in_flight_send_parked_before_command_is_refused_after_reconnect() {
    let t = two();
    in_flight_reconnect(&t, "send_before_command");
    let res = serial_send_inner(&t.inner, "G91 G0 X50", None, t.old_conn, None);
    assert!(
        res.as_ref()
            .is_err_and(|e| e.starts_with("refused: stale-connection:")),
        "{res:?}"
    );
    assert!(
        only_connect_writes(&t.new),
        "the new port got some of its bytes: {:?}",
        port_writes(&t.new)
    );
    assert_eq!(
        t.inner.session.trust().motion_pending,
        0,
        "the RAII guard decremented"
    );
}

#[test]
fn b23_n8_in_flight_send_byte_parked_before_realtime_is_refused_after_reconnect() {
    let t = two();
    in_flight_reconnect(&t, "send_byte_before_realtime");
    let e = send_byte_inner(&t.inner, t.old_conn, 0x21).unwrap_err();
    assert!(e.starts_with("refused: stale-connection:"), "{e}");
    assert!(
        only_connect_writes(&t.new),
        "the new port got the feed hold: {:?}",
        port_writes(&t.new)
    );
    // 0x18 under the same schedule is written.
    let t = two();
    in_flight_reconnect(&t, "send_byte_before_realtime");
    send_byte_inner(&t.inner, t.old_conn, 0x18).unwrap();
    assert_eq!(port_writes(&t.new), vec![vec![0x18u8], vec![0x18u8]]);
}

#[test]
fn b23_n8_in_flight_status_poll_is_refused_after_reconnect() {
    let t = two();
    in_flight_reconnect(&t, "status_before_command");
    let e = serial_get_status_inner(&t.inner, t.old_conn).unwrap_err();
    assert!(e.starts_with("refused: stale-connection:"), "{e}");
    assert!(only_connect_writes(&t.new), "{:?}", port_writes(&t.new));
}

#[test]
fn b23_n8_outcomes_carry_the_connection() {
    let r = rig(vec![
        sep(0),
        data(b"ok\r\n"),
        sep(1),
        data(IDLE0),
        sep(2),
        data(IDLE0),
    ]);
    r.inner.session.trust().conn_id = 7;
    assert_eq!(send(&r, "$G").unwrap().conn_id, 7);
    assert_eq!(poll(&r).conn_id, 7, "barrier poll");
    assert_eq!(poll(&r).conn_id, 7, "ordinary poll");
    let busy = r.inner.command.lock().unwrap();
    let o = serial_get_status_inner(&r.inner, 7).unwrap();
    drop(busy);
    assert_eq!((o.kind, o.conn_id), (StatusKind::Busy, 7));
}

// ── N9: grammar refusals through the send ─────────────────────────────────

#[test]
fn b23_n9_malformed_payloads_are_refused_with_zero_bytes() {
    let r = ready(vec![]);
    let before = writer_bytes(&r.base.trace()).len();
    for bad in [
        "$J=G91 X1\n$J=G91 X50",
        "$J=G91 X1\r",
        "G0 X1\u{18}",
        "$J=G91 X1?",
        "G0 X1 \u{e9}",
        "$J=G91 X1\n",
        "G0\tX1",
    ] {
        let res = serial_send_inner(&r.inner, bad, None, cur(&r.inner), basis(&r));
        assert!(refused_with(&res, "malformed"), "{bad:?}: {res:?}");
    }
    assert_eq!(writer_bytes(&r.base.trace()).len(), before, "zero bytes");
    assert!(tv(&r).homed, "a refusal changes no trust");
    // A newline or CR is named as a line delimiter (two commands to GRBL),
    // not merely a control byte.
    for bad in ["$J=G91 X1\n$J=G91 X50", "$J=G91 X1\r"] {
        let e = classify_outbound(bad).unwrap_err();
        assert!(e.contains("line delimiter"), "{bad:?}: {e}");
    }
}

#[test]
fn b23_n9_normalised_jog_spellings_are_gated_as_jogs() {
    for spelling in [
        "  $j=g91 x1 f100 ",
        "$ J=G91 X1",
        "$J =G91X1",
        "(a)$J=G91 X50",
    ] {
        let r = ready(vec![]);
        let res = serial_send_inner(&r.inner, spelling, None, cur(&r.inner), None);
        assert!(
            refused_with(&res, "stale-basis"),
            "{spelling:?} must be gated as a jog: {res:?}"
        );
    }
}

// ── N10 / N11: units and motion errors refuse the next jog ────────────────

#[test]
fn b23_n10_units_write_then_frame_write_refuse() {
    let r = ready(vec![sep(2), data(b"ok\r\n")]);
    // `$13=1` is a settings write: units cleared (and a frame key, so the
    // home goes too).
    send(&r, "$13=1").unwrap();
    let res = jog(&r, basis(&r));
    assert!(res.is_err(), "{res:?}");
    assert!(!tv(&r).units_mm && !tv(&r).homed);
    let r = ready(vec![sep(2), data(b"ok\r\n")]);
    send(&r, "$10=1").unwrap(); // not a frame key: units only
    assert!(tv(&r).homed);
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "units"), "{res:?}");
}

#[test]
fn b23_n11_motion_error_after_write_refuses_the_next_jog_not_homed() {
    let r = ready(vec![sep(2), ScriptStep::Error("gone".to_string())]);
    // Consume the ready rig's jog `ok` with a console motion first.
    send(&r, MOVE).unwrap();
    assert!(send(&r, MOVE).is_err());
    let res = jog(&r, basis(&r));
    assert!(refused_with(&res, "not-homed"), "{res:?}");
}

// ── N4 (card note): the probe-timeout restore ─────────────────────────────

#[test]
fn b23_barrier_probe_timeout_is_set_then_restored() {
    let r = homed_rig(vec![]);
    let log = r.base.timeout_log();
    let probe = Duration::from_millis(OBSERVE_PROBE_MS);
    assert!(
        log.iter()
            .any(|(role, t)| *role == HandleRole::Reader && *t == probe),
        "the barrier's probe read ran at OBSERVE_PROBE_MS: {log:?}"
    );
    assert_eq!(
        r.base.timeout_of(HandleRole::Reader),
        Duration::from_millis(1000),
        "the reader's timeout is restored after the barrier: {log:?}"
    );
    assert!(
        log.iter().all(|(role, _)| *role == HandleRole::Reader),
        "only the reader handle's timeout is touched: {log:?}"
    );
}

// ── T-C9: every golden G-code line passes the grammar ─────────────────────

#[test]
fn b23_golden_gcode_lines_pass_the_outbound_grammar() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden");
    let mut files = 0;
    let mut lines = 0;
    for entry in std::fs::read_dir(&dir).unwrap() {
        let p = entry.unwrap().path();
        if p.extension().and_then(|e| e.to_str()) != Some("gcode") {
            continue;
        }
        files += 1;
        let text = std::fs::read_to_string(&p).unwrap();
        // As both job paths do: split on '\n', trim, skip blanks and
        // ';' comment lines.
        for l in text.split('\n') {
            let l = l.trim();
            if l.is_empty() || l.starts_with(';') {
                continue;
            }
            lines += 1;
            assert!(
                classify_outbound(l).is_ok(),
                "{}: {l:?} is malformed to the grammar",
                p.display()
            );
        }
    }
    assert!(files >= 10 && lines > 100, "files {files}, lines {lines}");
}

// ── Fix pass (Razor b23 W2): a contradicting frame ends the observation ────

/// mm_rig (observed at MPos 0) then one ordinary poll that reads `frame`.
fn observed_then_frame(frame: &'static [u8], rest: Vec<ScriptStep>) -> (Rig, Option<u64>) {
    let mut s = vec![sep(1), data(frame)];
    s.extend(rest);
    let r = mm_rig(s);
    let b = basis(&r);
    assert!(b.is_some(), "precondition: observed");
    poll(&r); // observation current: the ordinary status read
    (r, b)
}

#[test]
fn fix_w2_a_jog_state_frame_ends_the_observation() {
    let (r, b) = observed_then_frame(b"<Jog|MPos:0.500,0.000,0.000|FS:100,0>\r\n", vec![]);
    let e = epoch(&r);
    assert!(
        basis(&r).is_none(),
        "a Jog frame contradicts an Idle observation"
    );
    let res = jog(&r, b);
    assert!(refused_with(&res, "not-observed"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 0);
    assert_eq!(epoch(&r), e, "no epoch bump: homed survives");
    assert!(tv(&r).homed);
}

#[test]
fn fix_w2_an_idle_frame_elsewhere_ends_the_observation_until_re_observed() {
    let (r, b) = observed_then_frame(
        b"<Idle|MPos:5.000,0.000,0.000|FS:0,0>\r\n",
        vec![
            sep(2),
            data(b"<Idle|MPos:5.000,0.000,0.000|FS:0,0>\r\n"),
            sep(3),
            data(b"ok\r\n"),
        ],
    );
    let res = jog(&r, b);
    assert!(refused_with(&res, "not-observed"), "{res:?}");
    assert!(tv(&r).homed, "no epoch bump");
    poll(&r); // the barrier re-observes at the new position
    let v = tv(&r);
    assert_eq!(v.observed_pos, Some([5.0, 0.0, 0.0]));
    jog(&r, v.observed_seq).expect("admitted after the barrier re-observed");
    assert_eq!(jog_bytes_written(&r), 1);
}

#[test]
fn fix_w2_control_an_idle_frame_at_the_same_position_keeps_the_basis() {
    let (r, b) = observed_then_frame(
        b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n",
        vec![sep(2), data(b"ok\r\n")],
    );
    assert_eq!(basis(&r), b, "same position: the basis stands");
    jog(&r, b).expect("admitted");
}

// ── Fix pass (Razor b23 NOTEs) ─────────────────────────────────────────────

/// N3/N10: a buffered job with one malformed line is refused whole, before
/// any write, and trust is untouched.
#[test]
fn fix_n3_buffered_job_with_a_malformed_line_is_refused_before_any_write() {
    let r = homed_rig(vec![sep(1), data(b"ok\r\nok\r\n")]);
    let before = writer_bytes(&r.base.trace()).len();
    let v0 = tv(&r);
    let job = serial_job_begin_inner(&r.inner).unwrap();
    let res = serial_stream_job_inner(&r.inner, "G1 X1 F100\nG1\tX2", job, true, &|_| Ok(()));
    let e = res.unwrap_err();
    assert!(
        e.starts_with("refused: malformed:") && e.contains("job line 2"),
        "{e}"
    );
    assert_eq!(writer_bytes(&r.base.trace()).len(), before, "zero bytes");
    let v = tv(&r);
    assert_eq!((v.homed, v.trust_epoch), (v0.homed, v0.trust_epoch));
    // Control: the same job without the tab streams.
    let out =
        serial_stream_job_inner(&r.inner, "G1 X1 F100\nG1 X2", job, true, &|_| Ok(())).unwrap();
    assert_eq!(out, "complete");
}

/// N2 rz2: the connection check comes before the pre-write drain, so a
/// stale send consumes none of the new connection's buffered lines.
#[test]
fn fix_n2_a_stale_send_drains_nothing() {
    let r = rig(vec![data(b"ALARM:1\r\n"), sep(0), data(b"ok\r\n")]);
    r.inner.session.trust().conn_id = 2;
    let res = serial_send_inner(&r.inner, "$G", None, 1, None);
    assert!(refused_with(&res, "stale-connection"), "{res:?}");
    let out = serial_send_inner(&r.inner, "$G", None, 2, None).unwrap();
    assert!(
        out.drained.iter().any(|l| l == "ALARM:1"),
        "the new connection's buffered ALARM reaches its own send: {out:?}"
    );
}

/// N2 rz3: only 0x18 is exempt from the stale-connection refusal.
#[test]
fn fix_n2_a_stale_jog_cancel_is_refused() {
    let t = two();
    reconnect(&t);
    let e = send_byte_inner(&t.inner, t.old_conn, 0x85).unwrap_err();
    assert!(e.starts_with("refused: stale-connection:"), "{e}");
    assert!(only_connect_writes(&t.new), "{:?}", port_writes(&t.new));
}

/// N11: a STOP's banner drained by a send's pre-write drain confirms it.
#[test]
fn fix_n11_a_banner_drained_before_a_send_is_the_stops_confirmation() {
    let r = rig(vec![data(BANNER), sep(0), data(b"ok\r\n")]);
    r.inner.session.stop_in_flight.store(true, Ordering::SeqCst);
    send(&r, "$G").unwrap();
    assert!(r.inner.session.banner_observed.load(Ordering::SeqCst));
}

/// W2, the state half isolated: a non-Idle frame AT the observed position
/// still ends the observation (a cycle that has started but not yet moved).
#[test]
fn fix_w2_a_non_idle_frame_at_the_same_position_ends_the_observation() {
    for frame in [
        &b"<Jog|MPos:0.000,0.000,0.000|FS:100,0>\r\n"[..],
        &b"<Run|MPos:0.000,0.000,0.000|FS:100,0>\r\n"[..],
        &b"<Hold:0|MPos:0.000,0.000,0.000|FS:0,0>\r\n"[..],
    ] {
        let leaked: &'static [u8] = Box::leak(frame.to_vec().into_boxed_slice());
        let (r, b) = observed_then_frame(leaked, vec![]);
        assert!(basis(&r).is_none(), "{:?}", String::from_utf8_lossy(frame));
        let res = jog(&r, b);
        assert!(refused_with(&res, "not-observed"), "{res:?}");
        assert!(tv(&r).homed);
    }
}

/// Razor b23 R1: W2 compares every axis at a tight epsilon. An Idle frame
/// 0.01 mm off in Y alone (X and Z identical) still ends the observation, so
/// neither an X-only compare nor a loosened tolerance survives.
#[test]
fn fix_r1_an_idle_frame_a_hundredth_off_in_y_ends_the_observation() {
    let (r, b) = observed_then_frame(b"<Idle|MPos:0.000,0.010,0.000|FS:0,0>\r\n", vec![]);
    assert!(basis(&r).is_none(), "a 0.01 mm Y move is a move");
    let res = jog(&r, b);
    assert!(refused_with(&res, "not-observed"), "{res:?}");
    assert_eq!(jog_bytes_written(&r), 0);
    assert!(tv(&r).homed, "no epoch bump");
}

// ═══════════════════════════════════════════════════════════════════════════
// The kept facts (relay kerf-own-native-facts): homing, the lock, and what
// may still be going. Nothing is refused on them here.
// ═══════════════════════════════════════════════════════════════════════════

use super::super::grbl_status::HomingSetting;
use super::serial_session::{laser_word, LaserWord, KERF_RESET_BANNER_MS};

const ALARM0: &[u8] = b"<Alarm|MPos:0.000,0.000,0.000|FS:0,0>\r\n";
const RUN0: &[u8] = b"<Run|MPos:1.000,0.000,0.000|FS:100,0>\r\n";
const OK: &[u8] = b"ok\r\n";
const HOMING_OFF: &[u8] = b"$0=10\r\n$22=0\r\n$32=1\r\nok\r\n";

/// `inner` connected through the production connect to a port that answers
/// the resets with one banner, then plays `rest`.
fn connect_rig(inner: Arc<SerialInner>, rest: Vec<ScriptStep>) -> Rig {
    let mut script = vec![data(BANNER), ScriptStep::Timeout];
    script.extend(rest);
    let base = ScriptedPort::new(script);
    release_seps(&base);
    connect_to(&inner, &base, "p");
    Rig { inner, base }
}

fn connected(rest: Vec<ScriptStep>) -> Rig {
    connect_rig(Arc::new(SerialInner::default()), rest)
}

fn reconnected(r: Rig, rest: Vec<ScriptStep>) -> Rig {
    disconnect_inner(&r.inner).unwrap();
    connect_rig(r.inner, rest)
}

fn homing(r: &Rig) -> HomingSetting {
    tv(r).homing
}

fn stop(r: &Rig) {
    let res = serial_stop_inner(&r.inner, &nap);
    assert!(matches!(res, StopResult::Confirmed { .. }), "{res:?}");
}

/// `resetLock` as the page reads it after one status poll.
fn reset_lock_after_poll(r: &Rig) -> bool {
    poll(r);
    snap_json(r)["resetLock"].as_bool().expect("resetLock")
}

fn exit_stop(r: &Rig) -> Option<StopResult> {
    serial_stop_if_unsettled(&r.inner, &nap)
}

/// The exit stop declined: no result, no byte, no claim, phase untouched.
fn assert_declines(r: &Rig, what: &str) {
    let phase = r.inner.session.phase.load(Ordering::SeqCst);
    let before = port_writes(&r.base);
    assert!(exit_stop(r).is_none(), "{what}: it must decline");
    assert_eq!(port_writes(&r.base), before, "{what}: it wrote");
    assert_eq!(r.inner.session.phase.load(Ordering::SeqCst), phase);
    assert!(!r.inner.session.stop_in_flight.load(Ordering::SeqCst));
}

fn assert_stops_once(r: &Rig, what: &str) {
    let res = exit_stop(r);
    assert!(
        matches!(res, Some(StopResult::Confirmed { .. })),
        "{what}: {res:?}"
    );
    assert_eq!(realtime_resets(&r.base), 1, "{what}: one reset");
    assert_declines(r, what);
}

/// One job line written and acknowledged, and the job ended.
fn after_a_job(rest: Vec<ScriptStep>) -> Rig {
    let mut script = vec![sep(0), data(OK)];
    script.extend(rest);
    let r = rig(script);
    r.inner.session.state_no_homing();
    let job = serial_job_begin_inner(&r.inner).unwrap();
    serial_send_inner(&r.inner, "G1 X1 F100", Some(job), cur(&r.inner), None).unwrap();
    serial_job_end_inner(&r.inner, job).unwrap();
    r
}

// ── N1: a job's own home ───────────────────────────────────────────────────

#[test]
fn b1n_n1_a_job_numbered_home_grants_homed_and_a_stop_fences_it() {
    let r = rig(vec![sep(0), data(OK)]);
    r.inner.session.trust_note_line("ALARM:1", LineClass::Alarm);
    assert!(r.inner.session.trust().other_alarm, "precondition");
    // Unlocked since, or the job's home would be refused (B1c, A6).
    let idle = "<Idle|MPos:0.000,0.000,0.000|FS:0,0>";
    r.inner.session.trust_note_line(idle, LineClass::Status);
    let job = serial_job_begin_inner(&r.inner).unwrap();
    serial_send_inner(&r.inner, "$H", Some(job), cur(&r.inner), None).unwrap();
    assert!(tv(&r).homed, "a job-numbered $H answered ok grants homed");
    assert!(
        !r.inner.session.trust().other_alarm,
        "and it is a completed home for the lock evidence too"
    );
    {
        let held = r.inner.session.submit.lock().unwrap();
        r.inner.session.close_admission(&held);
    }
    let before = port_writes(&r.base);
    let res = serial_send_inner(&r.inner, "$H", Some(job), cur(&r.inner), None);
    assert!(refused_with(&res, "not-admitted"), "{res:?}");
    assert_eq!(port_writes(&r.base), before, "nothing was written");
    assert!(!tv(&r).homed);
}

// ── N2: `$22` ──────────────────────────────────────────────────────────────

#[test]
fn b1n_n2_homing_is_what_a_clear_settings_reply_said() {
    let cases: [(&'static [u8], HomingSetting, &str); 9] = [
        (b"$22=1\r\nok\r\n", HomingSetting::On, "on"),
        (b"$22=3\r\nok\r\n", HomingSetting::On, "on"),
        (HOMING_OFF, HomingSetting::Off, "off"),
        (b"$0=10\r\n$32=1\r\nok\r\n", HomingSetting::Unread, "unread"),
        (OK, HomingSetting::Unread, "unread"),
        (b"$22=0\r\n$22=1\r\nok\r\n", HomingSetting::Unread, "unread"),
        (b"$22=1\r\n$22=0\r\nok\r\n", HomingSetting::Unread, "unread"),
        (b"$22=\r\nok\r\n", HomingSetting::Unread, "unread"),
        (b"$22=0\r\n$22=x\r\nok\r\n", HomingSetting::Unread, "unread"),
    ];
    for (reply, want, word) in cases {
        let r = rig(vec![sep(0), data(reply), sep(1), data(IDLE0)]);
        send(&r, "$$").unwrap();
        let name = String::from_utf8_lossy(reply);
        assert_eq!(homing(&r), want, "{name}");
        poll(&r);
        assert_eq!(snap_json(&r)["homing"], serde_json::json!(word), "{name}");
    }
}

#[test]
fn b1n_n2_a_failed_settings_read_changes_nothing_and_a_connect_forgets() {
    let r = connected(vec![
        sep(0),
        data(HOMING_OFF),
        sep(1),
        data(b"error:8\r\n"),
        sep(2),
        ScriptStep::Error("boom".to_string()),
    ]);
    assert_eq!(homing(&r), HomingSetting::Unread, "nothing read yet");
    send(&r, "$$").unwrap();
    assert_eq!(homing(&r), HomingSetting::Off);
    send(&r, "$$").unwrap();
    assert_eq!(homing(&r), HomingSetting::Off, "error:8 says nothing new");
    assert!(send(&r, "$$").is_err());
    assert_eq!(homing(&r), HomingSetting::Off, "nor does a broken read");

    let r = reconnected(r, vec![sep(0), data(b"error:8\r\n")]);
    assert_eq!(homing(&r), HomingSetting::Unread, "a new connection");
    send(&r, "$$").unwrap();
    assert_eq!(homing(&r), HomingSetting::Unread, "a failed first read");
}

#[test]
fn b1n_n2_a_settings_write_or_a_restore_makes_homing_unread() {
    for line in ["$22=0", "$110=500", "$N0=G21", "$RST=$"] {
        let r = rig(vec![sep(0), data(HOMING_OFF), sep(1), data(OK)]);
        send(&r, "$$").unwrap();
        assert_eq!(homing(&r), HomingSetting::Off);
        send(&r, line).unwrap();
        assert_eq!(homing(&r), HomingSetting::Unread, "{line}");
    }
}

// ── N3 to N7: where a lock came from ───────────────────────────────────────

#[test]
fn b1n_n3_a_lock_after_kerfs_own_reset_is_kerfs() {
    // The stop's reset, with and without the abort alarm it can raise.
    let r = rig(vec![data(BANNER), sep(0), data(ALARM0)]);
    stop(&r);
    assert!(reset_lock_after_poll(&r), "stop, banner, Alarm");
    let r = rig(vec![
        data(b"ALARM:3\r\n"),
        data(BANNER),
        sep(0),
        data(ALARM0),
    ]);
    stop(&r);
    assert!(reset_lock_after_poll(&r), "stop, ALARM:3, banner, Alarm");
    // A raw reset.
    let r = rig(vec![data(BANNER), sep(0), data(ALARM0)]);
    send_byte_inner(&r.inner, cur(&r.inner), 0x18).unwrap();
    assert!(reset_lock_after_poll(&r), "raw 0x18, banner, Alarm");
    // A connect.
    let r = connected(vec![sep(0), data(ALARM0)]);
    assert!(reset_lock_after_poll(&r), "connect, banner, Alarm");
}

#[test]
fn b1n_n4_another_alarm_outlives_a_reset_and_a_reconnect_until_a_home() {
    let r = homed_rig(vec![
        sep(1),
        data(b"ALARM:1\r\n"),
        sep(2),
        data(b"ALARM:3\r\n"),
        data(BANNER),
        sep(3),
        data(ALARM0),
    ]);
    send(&r, "$G").unwrap();
    stop(&r);
    assert!(!reset_lock_after_poll(&r), "ALARM:1, then a stop's ALARM:3");
    {
        let t = r.inner.session.trust();
        assert!(t.locked && t.lock_from_kerf, "control: only the 1 refuses");
    }
    let r = reconnected(
        r,
        vec![
            sep(0),
            data(ALARM0),
            sep(1),
            data(OK),
            sep(2),
            data(BANNER),
            sep(3),
            data(ALARM0),
        ],
    );
    assert!(!reset_lock_after_poll(&r), "still, after a reconnect");
    {
        let t = r.inner.session.trust();
        assert!(t.locked && t.lock_from_kerf, "control: only the 1 refuses");
    }
    send(&r, "$H").unwrap();
    assert!(tv(&r).homed);
    assert!(!tv(&r).reset_lock, "homed: not locked");
    stop(&r);
    assert!(reset_lock_after_poll(&r), "a home, then a new reset");
}

#[test]
fn b1n_n4_only_a_plain_three_or_no_number_is_not_another_alarm() {
    for (line, other) in [
        ("ALARM:3", false),
        ("ALARM:1", true),
        ("ALARM:33", true),
        ("ALARM:", true),
        ("ALARM", true),
        ("ALARM:x", true),
        ("<Alarm|MPos:0.000,0.000,0.000|FS:0,0>", false),
        ("<Alarm:3|MPos:0.000,0.000,0.000|FS:0,0>", false),
        ("<Alarm:1|MPos:0.000,0.000,0.000|FS:0,0>", true),
        ("<Alarm:|MPos:0.000,0.000,0.000|FS:0,0>", true),
    ] {
        let s = SerialSession::default();
        s.trust_note_line(line, serial_pump::classify_line(line));
        assert_eq!(s.trust().other_alarm, other, "{line}");
        assert!(s.trust().locked, "{line}");
    }
}

#[test]
fn b1n_n5_an_alarm_cut_in_two_inside_the_stops_read_is_still_seen() {
    let r = rig(vec![
        data(b"ALAR"),
        ScriptStep::Timeout,
        data(b"M:1\r\n"),
        data(BANNER),
        sep(0),
        data(ALARM0),
    ]);
    stop(&r);
    assert_eq!(realtime_resets(&r.base), 1);
    assert!(r.inner.session.trust().other_alarm, "the 1 was read whole");
    assert!(!reset_lock_after_poll(&r));

    // The reset's own alarm, cut the same way: read whole, it is a plain 3.
    let r = rig(vec![
        data(b"ALAR"),
        ScriptStep::Timeout,
        data(b"M:3\r\n"),
        data(BANNER),
        sep(0),
        data(ALARM0),
    ]);
    stop(&r);
    assert!(reset_lock_after_poll(&r), "the 3 was read whole");
}

/// A half line left in `pending`, cut off by the reset with no line end: the
/// banner straight behind it confirms the stop, as before the half was kept.
#[test]
fn b1n_n5_a_banner_behind_a_kept_half_line_still_confirms() {
    let r = rig(vec![data(BANNER), sep(0), data(ALARM0)]);
    r.inner.command.lock().unwrap().as_mut().unwrap().pending = b"<Run|MPos:1.0".to_vec();
    stop(&r);
    let guard = r.inner.command.lock().unwrap();
    assert!(guard.as_ref().unwrap().pending.is_empty());
    drop(guard);
    assert!(reset_lock_after_poll(&r));
}

#[test]
fn b1n_n6_a_banner_kerf_did_not_cause_is_not_kerfs_lock() {
    let script = || vec![data(BANNER), sep(0), data(ALARM0)];
    let r = rig(script());
    assert!(!reset_lock_after_poll(&r), "no reset at all");
    assert!(r.inner.session.trust().locked);

    // A reset too long ago.
    let r = rig(script());
    let old = Duration::from_millis(KERF_RESET_BANNER_MS + 200);
    r.inner.session.trust().reset_sent_at = std::time::Instant::now().checked_sub(old);
    assert!(!reset_lock_after_poll(&r), "an old reset");

    // A reset that could not be written.
    let r = rig(script());
    r.base.fail_writes_after(HandleRole::Realtime, 0);
    assert!(send_byte_inner(&r.inner, cur(&r.inner), 0x18).is_err());
    assert!(!reset_lock_after_poll(&r), "a reset that never went out");
}

#[test]
fn b1n_n7_one_good_report_ends_the_evidence() {
    let r = rig(vec![
        data(BANNER),
        sep(0),
        data(IDLE0),
        sep(1),
        data(ALARM0),
    ]);
    stop(&r);
    assert!(!reset_lock_after_poll(&r), "Idle: not locked");
    assert!(!reset_lock_after_poll(&r), "a lock after an Idle is new");
    assert!(r.inner.session.trust().locked);
}

/// A frame that cannot be read takes the claim away and unlocks nothing.
#[test]
fn b1n_n7_an_unreadable_report_neither_unlocks_nor_vouches() {
    let s = SerialSession::default();
    {
        let mut t = s.trust();
        t.locked = true;
        t.lock_from_kerf = true;
    }
    s.trust_note_line("<Idle|MPos:0.0", LineClass::Status);
    let t = s.trust();
    assert!(t.locked && !t.lock_from_kerf);
}

// ── W1: a lock Kerf did not cause does not become Kerf's by a reset ────────

/// Control: Kerf's own ordinary sequence is still known, also with a report
/// the reset cut short, and also after a second stop.
#[test]
fn b1n_w1_kerfs_own_ordinary_stop_is_still_kerfs_lock() {
    for (what, before) in [
        ("Idle", vec![data(IDLE0)]),
        ("Run", vec![data(RUN0)]),
        ("Run, then a report cut short", vec![data(RUN0)]),
    ] {
        let mut script = vec![sep(0)];
        script.extend(before);
        script.push(sep(1));
        if what.ends_with("short") {
            script.push(data(b"<Run|MPos:1.0\r\n"));
        }
        script.extend([data(b"ALARM:3\r\n"), data(BANNER), sep(2), data(ALARM0)]);
        script.extend([sep(3), data(BANNER), sep(4), data(ALARM0)]);
        let r = rig(script);
        poll(&r);
        stop(&r);
        assert!(reset_lock_after_poll(&r), "{what}, stop, banner, Alarm");
        stop(&r);
        assert!(reset_lock_after_poll(&r), "{what}: a second stop");
    }
}

/// An Alarm frame with no alarm line: nobody knows why, and a reset of Kerf's
/// does not explain it.
#[test]
fn b1n_w1_a_plain_alarm_lock_is_not_kerfs_after_a_reset() {
    let script = || {
        vec![
            sep(0),
            data(ALARM0),
            sep(1),
            data(BANNER),
            sep(2),
            data(ALARM0),
        ]
    };
    let r = rig(script());
    assert!(!reset_lock_after_poll(&r));
    stop(&r);
    assert!(!reset_lock_after_poll(&r), "Alarm, stop, banner, Alarm");

    let r = rig(script());
    assert!(!reset_lock_after_poll(&r));
    send_byte_inner(&r.inner, cur(&r.inner), 0x18).unwrap();
    assert!(!reset_lock_after_poll(&r), "the same by a raw reset");
    assert!(r.inner.session.trust().lock_from_kerf, "control");
}

#[test]
fn b1n_w1_a_restart_kerf_did_not_cause_is_not_kerfs_after_a_reset() {
    let r = rig(vec![
        data(BANNER),
        sep(0),
        data(ALARM0),
        sep(1),
        data(BANNER),
        sep(2),
        data(ALARM0),
    ]);
    assert!(!reset_lock_after_poll(&r));
    stop(&r);
    assert!(!reset_lock_after_poll(&r), "restart, Alarm, stop, Alarm");
}

#[test]
fn b1n_w1_a_link_lost_while_locked_stays_unexplained() {
    let r = rig(vec![sep(0), data(ALARM0)]);
    assert!(!reset_lock_after_poll(&r));
    let r = reconnected(r, vec![sep(0), data(ALARM0)]);
    assert!(!reset_lock_after_poll(&r), "Alarm, reconnect, Alarm");
    assert!(r.inner.session.trust().lock_from_kerf, "control");
}

/// The link closes with half an alarm line read, or a connect gives up on one.
#[test]
fn b1n_w1_half_an_alarm_line_at_a_connect_or_disconnect_counts() {
    let r = rig(vec![]);
    r.inner.command.lock().unwrap().as_mut().unwrap().pending = b"ALAR".to_vec();
    let r = reconnected(r, vec![sep(0), data(ALARM0)]);
    assert!(!reset_lock_after_poll(&r), "left behind by a disconnect");

    let base = ScriptedPort::new(vec![
        data(b"ALAR"),
        ScriptStep::Timeout,
        data(BANNER),
        sep(0),
        data(ALARM0),
    ]);
    release_seps(&base);
    let inner = Arc::new(SerialInner::default());
    connect_to(&inner, &base, "p");
    let r = Rig { inner, base };
    assert!(!reset_lock_after_poll(&r), "given up on by a connect");
}

/// An alarm line that arrives damaged, then a stop before any other report.
#[test]
fn b1n_w1_a_damaged_alarm_line_before_a_stop_counts() {
    let lines: [&'static [u8]; 6] = [
        b"<Idle|MPos:0.0ALARM:1\r\n",
        b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>ALARM:1\r\n",
        b"LARM:1\r\n",
        b"okALARM:1\r\n",
        b"M:1\r\n",
        b"<Alar\r\n",
    ];
    for line in lines {
        let r = rig(vec![
            data(line),
            sep(0),
            data(OK),
            sep(1),
            data(BANNER),
            sep(2),
            data(ALARM0),
        ]);
        send(&r, "$G").unwrap();
        stop(&r);
        let what = String::from_utf8_lossy(line);
        assert!(!reset_lock_after_poll(&r), "{what}");
        assert!(r.inner.session.trust().lock_from_kerf, "control: {what}");
    }
}

/// What may be an alarm, and what a healthy controller sends.
#[test]
fn b1n_w1_doubtful_lines_count_and_ordinary_ones_do_not() {
    for (line, counts) in [
        ("ALRM:1", true),
        ("A", true),
        (":1", true),
        ("1", true),
        ("error:9ALARM:1", true),
        ("Grbl 1.1h ['$' for help]ALARM:1", true),
        ("ALARGrbl 1.1h ['$' for help]", true),
        ("<", true),
        ("<Alarm", true),
        ("<Alrm|MPos:0.000,0.000,0.000>", true),
        ("<Alarm|MPos:0.0ALARM:1", true),
        ("ok", false),
        ("error:9", false),
        ("$22=1", false),
        (">G21:ok", false),
        ("[MSG:'$H'|'$X' to unlock]", false),
        ("[OPT:VHL,127,65536]", false),
        ("[MSG:Res", false),
        ("Grbl 1.1f ['$' for help]", false),
        ("Grbl 1.", false),
        ("<Ru", false),
        ("<Run|MPos:1.0", false),
        ("<Hold:0|MPos:0.000,0.000,0.000|Pn:XYZ|A:SFM>", false),
    ] {
        let s = SerialSession::default();
        s.trust_note_line(line, serial_pump::classify_line(line));
        assert_eq!(s.trust().other_alarm, counts, "{line}");
    }
}

// ── Console lines and a stop ───────────────────────────────────────────────

/// A stop lands while a console line is inside its write. The line is noted
/// and written in one hold of `submit`, so the one reset comes after it: the
/// flags can not be cleared for a line that has yet to go out.
#[test]
fn b1n_r1_a_stop_never_lands_between_a_console_lines_note_and_its_write() {
    for line in [MOVE, "M3 S10"] {
        let r = rig(vec![
            ScriptStep::HoldUntilRelease { id: "banner" },
            data(BANNER),
        ]);
        r.base.hold_next_write(HandleRole::Writer, "line");
        let held = |id: &'static str| {
            r.base
                .trace()
                .iter()
                .any(|e| matches!(e, TraceEvent::HoldReached { id: i } if i == id))
        };
        let inner = r.inner.clone();
        let sender =
            thread::spawn(move || serial_send_inner(&inner, line, None, cur(&inner), None));
        wait_for("the line is inside its write", || held("line"));
        let inner = r.inner.clone();
        let stopper = thread::spawn(move || serial_stop_inner(&inner, &nap));
        wait_for("the stop has claimed", || {
            r.inner.session.stop_in_flight.load(Ordering::SeqCst)
        });
        // Time for the stop to run as far as it can.
        thread::sleep(Duration::from_millis(50));
        r.base.release_hold("line");
        wait_for("the banner is awaited", || held("banner"));
        wait_for("the reset", || realtime_resets(&r.base) == 1);
        r.base.release_hold("banner");
        sender.join().unwrap().unwrap();
        stopper.join().unwrap();
        let writes = port_writes(&r.base);
        assert_eq!(
            writes,
            vec![format!("{line}\n").into_bytes(), vec![0x18]],
            "{line}: written first, then the one reset"
        );
        let t = r.inner.session.trust();
        assert!(!t.moving && !t.lit, "{line}: the reset ended it");
    }
}

// ── N8: the exit's conditional stop ────────────────────────────────────────

#[test]
fn b1n_n8_an_active_job_is_stopped_once() {
    let r = rig(vec![data(BANNER)]);
    serial_job_begin_inner(&r.inner).unwrap();
    assert_stops_once(&r, "Active");
}

#[test]
fn b1n_n8_a_cut_that_outlasted_its_job_is_stopped_once() {
    let r = after_a_job(vec![sep(1), data(RUN0), data(BANNER)]);
    poll(&r);
    assert_eq!(r.inner.session.phase.load(Ordering::SeqCst), PHASE_IDLE);
    assert_stops_once(&r, "job ended, last report Run");
}

#[test]
fn b1n_n8_nothing_is_sent_once_the_head_was_seen_to_stop() {
    let r = after_a_job(vec![sep(1), data(IDLE0)]);
    poll(&r);
    assert_declines(&r, "after an observed Idle");
}

#[test]
fn b1n_n8_nothing_is_sent_after_a_confirmed_stop() {
    let r = after_a_job(vec![data(BANNER)]);
    stop(&r);
    assert_declines(&r, "after a confirmed stop");
    assert_eq!(realtime_resets(&r.base), 1, "the person's stop alone");
}

#[test]
fn b1n_n8_a_console_laser_on_is_stopped_until_its_m5_is_ok() {
    let r = rig(vec![sep(0), data(OK), data(BANNER)]);
    send(&r, "M3 S10").unwrap();
    assert_stops_once(&r, "M3 and no M5");

    let r = rig(vec![
        sep(0),
        data(OK),
        sep(1),
        data(b"error:9\r\n"),
        data(BANNER),
    ]);
    send(&r, "M4 S10").unwrap();
    send(&r, "M5").unwrap();
    assert_stops_once(&r, "M5 was refused");

    let r = rig(vec![sep(0), data(OK), sep(1), data(OK)]);
    send(&r, "M3 S10").unwrap();
    send(&r, "M5").unwrap();
    assert_declines(&r, "after M5");
}

#[test]
fn b1n_n8_unknown_and_disconnected_are_left_alone() {
    for phase in [PHASE_UNKNOWN, PHASE_DISCONNECTED] {
        let r = rig(vec![sep(0), data(OK)]);
        send(&r, MOVE).unwrap();
        assert!(r.inner.session.trust().moving);
        r.inner.session.phase.store(phase, Ordering::SeqCst);
        assert_declines(&r, serial_session::phase_name(phase));
    }
}

#[test]
fn b1n_n8_every_reset_connect_and_disconnect_clears_what_was_going() {
    let going = |r: &Rig| {
        let t = r.inner.session.trust();
        (t.moving, t.lit)
    };
    let set = |r: &Rig| {
        let mut t = r.inner.session.trust();
        t.moving = true;
        t.lit = true;
    };
    let r = rig(vec![data(BANNER)]);
    set(&r);
    stop(&r);
    assert_eq!(going(&r), (false, false), "stop");
    set(&r);
    send_byte_inner(&r.inner, cur(&r.inner), 0x85).unwrap();
    assert_eq!(going(&r), (true, true), "a jog cancel is not a reset");
    send_byte_inner(&r.inner, cur(&r.inner), 0x18).unwrap();
    assert_eq!(going(&r), (false, false), "raw 0x18");
    set(&r);
    disconnect_inner(&r.inner).unwrap();
    assert_eq!(going(&r), (false, false), "disconnect");
    set(&r);
    let r = connect_rig(r.inner, vec![]);
    assert_eq!(going(&r), (false, false), "connect");
}

#[test]
fn b1n_n8_an_idle_older_than_the_last_motion_does_not_settle_it() {
    let s = SerialSession::default();
    let frame =
        super::super::grbl_status::parse_status_frame("<Idle|MPos:0.000,0.000,0.000|FS:0,0>", 1, 1)
            .unwrap();
    let old = s.barrier_basis();
    s.trust_note_write(Some(Outbound::Motion), false);
    s.record_observation(old, &frame);
    assert!(s.trust().moving, "the barrier began before the write");
    s.record_observation(s.barrier_basis(), &frame);
    assert!(!s.trust().moving);
}

#[test]
fn b1n_n8_an_admitted_jog_is_moving() {
    let r = ready(vec![]);
    assert!(!r.inner.session.trust().moving);
    jog(&r, basis(&r)).unwrap();
    assert!(r.inner.session.trust().moving);
}

#[test]
fn b1n_n8_laser_words_are_read_as_the_controller_reads_them() {
    for (line, want) in [
        ("M3", Some(LaserWord::On)),
        ("m 03 s100", Some(LaserWord::On)),
        ("G1X1M4S10", Some(LaserWord::On)),
        ("M5 M3", Some(LaserWord::On)),
        ("M5", Some(LaserWord::Off)),
        ("M05 S0", Some(LaserWord::Off)),
        ("M30", None),
        ("M8", None),
        ("G0 X3", None),
        ("; M3", None),
        ("(M3) G0 X1", None),
        ("$N0=M3", None),
    ] {
        assert_eq!(laser_word(line), want, "{line}");
    }
}

// ── N9: two stops side by side ─────────────────────────────────────────────

type Beside<T> = Arc<Mutex<Option<thread::JoinHandle<T>>>>;

/// When the stop under test reaches `point`, start `other` on its own thread
/// and hold there until a stop reaches `until`, or two seconds have passed.
fn beside<T: Send + 'static>(
    r: &Rig,
    point: &'static str,
    until: &'static str,
    other: fn(&SerialInner) -> T,
) -> Beside<T> {
    let handle: Beside<T> = Arc::new(Mutex::new(None));
    let (slot, inner) = (handle.clone(), r.inner.clone());
    let reached = AtomicBool::new(false);
    set_hook(r, move |p| {
        if p == until {
            reached.store(true, Ordering::SeqCst);
        }
        if p != point {
            return;
        }
        let i = inner.clone();
        *slot.lock().unwrap() = Some(thread::spawn(move || other(&i)));
        let end = std::time::Instant::now() + Duration::from_secs(2);
        while !reached.load(Ordering::SeqCst) && std::time::Instant::now() < end {
            thread::sleep(Duration::from_millis(1));
        }
    });
    handle
}

fn joined<T>(handle: &Beside<T>) -> T {
    let h = handle.lock().unwrap().take().expect("the other stop ran");
    h.join().unwrap()
}

#[test]
fn b1n_n9_an_exit_stop_joins_the_persons_stop() {
    let r = rig(vec![data(BANNER)]);
    serial_job_begin_inner(&r.inner).unwrap();
    // The person's stop has claimed, and has not closed admission yet.
    let exit = beside(&r, "stop_entered", "stop_joining", |i| {
        serial_stop_if_unsettled(i, &nap)
    });
    stop(&r);
    assert!(joined(&exit).is_some(), "it waited for the person's stop");
    assert_eq!(realtime_resets(&r.base), 1, "one reset in all");
}

#[test]
fn b1n_n9_the_persons_stop_joins_an_exit_stop() {
    let r = rig(vec![data(BANNER)]);
    serial_job_begin_inner(&r.inner).unwrap();
    let person = beside(&r, "exit_stop_claimed", "stop_joining", |i| {
        serial_stop_inner(i, &nap)
    });
    let res = exit_stop(&r);
    assert!(matches!(res, Some(StopResult::Confirmed { .. })), "{res:?}");
    joined(&person);
    assert_eq!(realtime_resets(&r.base), 1, "one reset in all");
}

/// The person's stop runs from start to end while the exit waits for
/// `submit`: the exit must look again, not go by what it saw before.
#[test]
fn b1n_n9_an_exit_stop_reads_its_condition_under_submit() {
    let r = rig(vec![data(BANNER)]);
    serial_job_begin_inner(&r.inner).unwrap();
    let inner = r.inner.clone();
    set_hook(&r, move |p| {
        if p == "exit_stop_before_submit" {
            serial_stop_inner(&inner, &nap);
        }
    });
    let res = exit_stop(&r);
    assert_eq!(realtime_resets(&r.base), 1, "one reset in all");
    assert!(res.is_none(), "{res:?}");
}

/// STOP pressed just as an exit stop declines still sends its own reset.
#[test]
fn b1n_n9_a_declining_exit_never_swallows_the_persons_stop() {
    let r = rig(vec![data(BANNER)]);
    let person = beside(&r, "exit_stop_declining", "stop_entered", |i| {
        serial_stop_inner(i, &nap)
    });
    let res = exit_stop(&r);
    assert!(res.is_none(), "{res:?}");
    let person = joined(&person);
    assert_eq!(realtime_resets(&r.base), 1, "the person's own reset");
    assert!(matches!(person, StopResult::Confirmed { .. }), "{person:?}");
}

// ═══════════════════════════════════════════════════════════════════════════
// The job-line homing gate (relay kerf-own-native-gate, B1c)
// ═══════════════════════════════════════════════════════════════════════════

const HOMING_ON: &[u8] = b"$0=10\r\n$22=1\r\n$32=1\r\nok\r\n";
const BOTH_MODES: [bool; 2] = [false, true];

/// The controller's answer to the next line, behind a separator so that the
/// drain before that line leaves it alone.
fn answer(r: &Rig, reply: &'static [u8]) {
    r.base.push_script(vec![sep(0), data(reply)]);
    r.base.release_hold(SEPS[0]);
}

/// Already received when the next line is about to go out: its drain takes it.
fn unasked(r: &Rig, line: &'static [u8]) {
    r.base.push_script(vec![data(line)]);
}

/// A rig that has read `settings`, or has read nothing.
fn read_rig(settings: Option<&'static [u8]>) -> Rig {
    let r = rig(vec![]);
    if let Some(reply) = settings {
        answer(&r, reply);
        send(&r, "$$").unwrap();
    }
    r
}

/// Homing on, and homed.
fn homed_and_read() -> Rig {
    let r = read_rig(Some(HOMING_ON));
    answer(&r, OK);
    send(&r, "$H").unwrap();
    let v = tv(&r);
    assert!(v.homed && v.homing == HomingSetting::On, "{v:?}");
    r
}

fn job_line(r: &Rig, job: u64, line: &str) -> Result<SendOutcome, String> {
    serial_send_inner(&r.inner, line, Some(job), cur(&r.inner), None)
}

fn stream(r: &Rig, job: u64, gcode: &str) -> Result<(), String> {
    let out = serial_stream_job_inner(&r.inner, gcode, job, true, &|_| Ok(())).unwrap();
    if out == "complete" {
        Ok(())
    } else {
        Err(out)
    }
}

/// `line` as the whole of a job, in one streaming mode.
fn one_line(r: &Rig, job: u64, buffered: bool, line: &str) -> Result<(), String> {
    if buffered {
        stream(r, job, line)
    } else {
        plain(job_line(r, job, line)).map(|_| ())
    }
}

/// A refusal that came beside drained lines, as the `Err` it is without them.
fn plain(res: Result<SendOutcome, String>) -> Result<SendOutcome, String> {
    match res {
        Ok(out) if out.responses[0].starts_with("refused:") => {
            assert!(!out.drained.is_empty(), "nothing to carry: {out:?}");
            Err(out.responses[0].clone())
        }
        res => res,
    }
}

/// `line` is refused with `code`, nothing of it is written, and the job is
/// still the admitted one: it is the page that stops it.
fn assert_line_refused(r: &Rig, job: u64, buffered: bool, line: &str, code: &str) {
    let before = port_writes(&r.base);
    let res = one_line(r, job, buffered, line);
    let what = format!("{line}, buffered {buffered}");
    assert!(
        res.as_ref()
            .is_err_and(|e| e.starts_with(&format!("refused: {code}:"))),
        "{what}: {res:?}"
    );
    assert_eq!(port_writes(&r.base), before, "{what}: it was written");
    assert_eq!(r.inner.session.phase.load(Ordering::SeqCst), PHASE_ACTIVE);
}

fn assert_line_written(r: &Rig, job: u64, buffered: bool, line: &str) {
    answer(r, OK);
    let res = one_line(r, job, buffered, line);
    assert!(res.is_ok(), "{line}, buffered {buffered}: {res:?}");
    assert_eq!(
        port_writes(&r.base).last(),
        Some(&format!("{line}\n").into_bytes()),
        "buffered {buffered}"
    );
}

#[test]
fn b1c_a1_a_restart_waiting_at_the_first_line_refuses_it() {
    for buffered in BOTH_MODES {
        let r = homed_and_read();
        let job = serial_job_begin_inner(&r.inner).unwrap();
        unasked(&r, BANNER);
        assert_line_refused(&r, job, buffered, "G21", "job-not-homed");
    }
}

#[test]
fn b1c_a2_a_restart_between_two_lines_refuses_the_next() {
    let r = homed_and_read();
    let job = serial_job_begin_inner(&r.inner).unwrap();
    for line in ["G21", "G90", "G0 X1"] {
        assert_line_written(&r, job, false, line);
    }
    unasked(&r, BANNER);
    assert_line_refused(&r, job, false, "G1 X2", "job-not-homed");
}

/// The buffered pump ends on a banner by itself. What it reads on through is an
/// Alarm report: the next line after it is refused all the same.
#[test]
fn b1c_a2_a_buffered_job_is_refused_at_the_line_after_the_home_was_lost() {
    let r = homed_and_read();
    let job = serial_job_begin_inner(&r.inner).unwrap();
    // Three lines fill the controller's buffer, so the fourth waits for an ok.
    let lines: Vec<String> = (1..=4).map(|i| format!("G1 X{i:0>37}")).collect();
    assert_eq!(lines[0].len() + 1, 42);
    let before = writer_bytes(&r.base.trace()).len();
    r.base.push_script(vec![sep(0), data(ALARM0), data(OK)]);
    r.base.release_hold(SEPS[0]);
    let res = stream(&r, job, &lines.join("\n"));
    assert!(
        res.as_ref()
            .is_err_and(|e| e.starts_with("refused: job-not-homed:")),
        "{res:?}"
    );
    let written = writer_bytes(&r.base.trace());
    assert_eq!(
        String::from_utf8_lossy(&written[before..]),
        format!("{}\n", lines[..3].join("\n"))
    );
}

#[test]
fn b1c_a3_unread_refuses_until_the_jobs_own_home() {
    for buffered in BOTH_MODES {
        let r = read_rig(None);
        let job = serial_job_begin_inner(&r.inner).unwrap();
        assert_line_refused(&r, job, buffered, "G21", "job-homing-unread");
        assert_line_written(&r, job, false, "$H");
        assert!(tv(&r).homed);
        for line in ["G21", "G0 X1"] {
            assert_line_written(&r, job, buffered, line);
        }
    }
}

/// A machine that does not home: the recorded whole job, unhomed, reaches the
/// wire byte for byte.
#[test]
fn b1c_a4_a_machine_without_homing_gets_the_whole_job_unchanged() {
    let lines: Vec<&str> = include_str!("../../tests/whole_job/job.gcode")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with(';'))
        .collect();
    assert!(lines.len() > 200, "vacuous: {} lines", lines.len());
    let want = format!("{}\n", lines.join("\n"));
    for buffered in BOTH_MODES {
        let r = read_rig(Some(HOMING_OFF));
        assert!(!tv(&r).homed);
        let job = serial_job_begin_inner(&r.inner).unwrap();
        let before = writer_bytes(&r.base.trace()).len();
        if buffered {
            let oks = "ok\r\n".repeat(lines.len()).into_bytes();
            answer(&r, Box::leak(oks.into_boxed_slice()));
            assert_eq!(stream(&r, job, &lines.join("\n")), Ok(()));
        } else {
            for line in &lines {
                answer(&r, OK);
                job_line(&r, job, line).unwrap();
            }
        }
        let written = writer_bytes(&r.base.trace());
        assert_eq!(String::from_utf8_lossy(&written[before..]), want);
    }
}

const NOT_EXEMPT: [&str; 11] = [
    "G0 X1",
    "M4 S10",
    "M5 S100",
    "M5 G0 X1",
    "G21",
    "$HX",
    "S0",
    "M5 ; laser off",
    "m5",
    "M05",
    "$h",
];

#[test]
fn b1c_a5_only_the_exact_m5_and_home_pass_unhomed() {
    for (settings, code) in [
        (Some(HOMING_ON), "job-not-homed"),
        (None, "job-homing-unread"),
    ] {
        for buffered in BOTH_MODES {
            for line in ["M5", "$H"] {
                let r = read_rig(settings);
                let job = serial_job_begin_inner(&r.inner).unwrap();
                assert_line_written(&r, job, buffered, line);
            }
            for line in NOT_EXEMPT {
                let r = read_rig(settings);
                let job = serial_job_begin_inner(&r.inner).unwrap();
                assert_line_refused(&r, job, buffered, line, code);
            }
        }
    }
}

#[test]
fn b1c_a5_a_machine_without_homing_is_refused_none_of_them() {
    for buffered in BOTH_MODES {
        for line in NOT_EXEMPT.into_iter().chain(["M5", "$H"]) {
            let r = read_rig(Some(HOMING_OFF));
            let job = serial_job_begin_inner(&r.inner).unwrap();
            assert_line_written(&r, job, buffered, line);
        }
    }
}

#[test]
fn b1c_a6_a_job_does_not_home_out_of_a_lock_kerf_did_not_cause() {
    for (settings, next) in [
        (Some(HOMING_ON), Some("job-not-homed")),
        (None, Some("job-homing-unread")),
        (Some(HOMING_OFF), None),
    ] {
        let r = read_rig(settings);
        let job = serial_job_begin_inner(&r.inner).unwrap();
        unasked(&r, b"ALARM:1\r\n");
        assert_line_refused(&r, job, false, "$H", "job-locked");
        assert_line_written(&r, job, false, "M5");
        // Every other line goes by `$22`, locked or not.
        match next {
            Some(code) => assert_line_refused(&r, job, false, "G21", code),
            None => assert_line_written(&r, job, false, "G21"),
        }
    }
}

/// `res` is a refusal with `code` that brings `lines`, which its drain read.
fn assert_refused_beside(res: Result<SendOutcome, String>, code: &str, lines: &[&str]) {
    let out = res.unwrap_or_else(|e| panic!("{code}: the drained lines are lost: {e}"));
    assert_eq!(out.responses.len(), 1, "{out:?}");
    assert!(
        out.responses[0].starts_with(&format!("refused: {code}:")),
        "{out:?}"
    );
    assert_eq!(out.drained, lines, "{code}");
}

/// The alarm behind a refusal leaves the port with the drain before it. It must
/// reach the page, or the panel names an older one as the cause.
#[test]
fn b1c_w1_a_refused_job_line_brings_the_alarm_that_was_waiting() {
    let r = homed_and_read();
    let job = serial_job_begin_inner(&r.inner).unwrap();
    assert_line_written(&r, job, false, "G21");
    let before = port_writes(&r.base);
    unasked(&r, b"ALARM:1\r\n");
    let res = job_line(&r, job, "G1 X2");
    assert_refused_beside(res, "job-not-homed", &["ALARM:1"]);
    // Read once, told once: the next refusal has nothing to bring.
    let res = job_line(&r, job, "G1 X2");
    assert!(refused_with(&res, "job-not-homed"), "{res:?}");
    assert_eq!(port_writes(&r.base), before, "nothing was written");

    // The job's own home.
    let r = read_rig(Some(HOMING_ON));
    let job = serial_job_begin_inner(&r.inner).unwrap();
    let before = port_writes(&r.base);
    unasked(&r, b"ALARM:1\r\n");
    assert_refused_beside(job_line(&r, job, "$H"), "job-locked", &["ALARM:1"]);
    assert_eq!(port_writes(&r.base), before, "nothing was written");
}

/// A restart that says it is locked: the banner is dropped as ever, the message
/// comes with the refusal, and there is no alarm for the page to end the job on.
#[test]
fn b1c_w1_a_refused_job_line_brings_the_message_of_a_restart() {
    let r = homed_and_read();
    let job = serial_job_begin_inner(&r.inner).unwrap();
    unasked(&r, BANNER);
    unasked(&r, b"[MSG:'$H'|'$X' to unlock]\r\n");
    let res = job_line(&r, job, "G21");
    assert_refused_beside(res, "job-not-homed", &["[MSG:'$H'|'$X' to unlock]"]);
}

#[test]
fn b1c_w1_a_refused_jog_brings_the_alarm_that_was_waiting() {
    let r = mm_rig(vec![]);
    let seq = basis(&r);
    unasked(&r, b"ALARM:1\r\n");
    assert_refused_beside(jog(&r, seq), "not-homed", &["ALARM:1"]);
    assert_eq!(jog_bytes_written(&r), 0);
}

/// Buffered, the console gets the alarm before the first line is tried. The
/// job's result is that alarm, and not the refusal it led to.
#[test]
fn b1c_w1_a_buffered_job_refused_behind_an_alarm_ends_as_that_alarm() {
    for (waiting, ends) in [
        (b"ALARM:1\r\n".as_slice(), "alarm: ALARM:1"),
        // Control: a restart is no alarm.
        (BANNER, "refused: job-not-homed:"),
    ] {
        let r = homed_and_read();
        let job = serial_job_begin_inner(&r.inner).unwrap();
        let before = port_writes(&r.base);
        unasked(&r, waiting);
        let said = std::cell::RefCell::new(Vec::new());
        let out = serial_stream_job_inner(&r.inner, "G21\nG0 X1", job, true, &|event| {
            if let JobEvent::Console { text } = event {
                said.borrow_mut().push(text);
            }
            Ok(())
        })
        .unwrap();
        assert!(out.starts_with(ends), "{out}");
        let alarms: &[&str] = if waiting == BANNER { &[] } else { &["ALARM:1"] };
        assert_eq!(said.into_inner(), alarms);
        assert_eq!(port_writes(&r.base), before, "nothing was written");
    }
}

/// Control for A6: out of the lock Kerf's own reset left, the job homes.
#[test]
fn b1c_a6_a_job_homes_out_of_kerfs_own_lock() {
    let r = read_rig(Some(HOMING_ON));
    unasked(&r, BANNER);
    stop(&r);
    answer(&r, ALARM0);
    assert!(reset_lock_after_poll(&r));
    let job = serial_job_begin_inner(&r.inner).unwrap();
    answer(&r, b"error:9\r\n");
    job_line(&r, job, "M5").unwrap();
    assert_line_written(&r, job, false, "$H");
    assert_line_written(&r, job, false, "G21");
}

/// A stop takes the home away too. Its refusal must stay `not-admitted`, which
/// the page answers with nothing, and not a `job-` one, which it answers with a
/// stop: that would be a second reset.
#[test]
fn b1c_a8_a_stopped_jobs_line_reads_as_not_admitted() {
    let r = homed_and_read();
    let job = serial_job_begin_inner(&r.inner).unwrap();
    {
        let held = r.inner.session.submit.lock().unwrap();
        r.inner.session.close_admission(&held);
    }
    assert!(!tv(&r).homed);
    // Past the early checks, as a line is that was waiting for `submit`.
    let res = r
        .inner
        .session
        .admit_and_write(job, JobLine::Other, || panic!("written"));
    let e = res.unwrap_err();
    assert!(e.starts_with("refused: not-admitted:"), "{e}");
}

/// What Kerf itself may do between two lines of a good job does not end it, on
/// a machine without homing and on a homed one.
#[test]
fn b1c_a9_nothing_kerf_does_itself_ends_a_good_job() {
    for r in [read_rig(Some(HOMING_OFF)), homed_and_read()] {
        let job = serial_job_begin_inner(&r.inner).unwrap();
        assert_line_written(&r, job, false, "G1 X1 F100");

        answer(&r, b"error:8\r\n");
        send(&r, "$$").unwrap();
        assert_line_written(&r, job, false, "G1 X2");

        answer(&r, RUN0);
        assert_eq!(poll(&r).kind, StatusKind::Report);
        assert_line_written(&r, job, false, "G1 X3");

        let res = send(&r, "G0\tX1");
        assert!(refused_with(&res, "malformed"), "{res:?}");
        let res = jog(&r, basis(&r));
        assert!(refused_with(&res, "job-active"), "{res:?}");
        assert_line_written(&r, job, false, "G1 X4");
    }
}
