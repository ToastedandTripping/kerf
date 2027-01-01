//! Tests for the connection flight recorder.
//!
//! No test here depends on three Idle replies stalling a production pump, so a
//! time floor on the stall test cannot turn these red. The one real stall is in
//! `the_stall_words_are_the_pumps_own`, through the test-only `run_pump`
//! wrapper: that wrapper is where a floor of zero belongs.

use super::*;
use crate::commands::serial::{
    cur, disconnect_inner_with_job, send_byte_inner, serial_connect_inner, serial_get_status_inner,
    serial_job_begin_inner, serial_job_end_inner, serial_send_inner, serial_stop_inner,
    serial_stream_job_inner, SerialInner,
};
use crate::commands::serial_pump;
use crate::commands::serial_session::PHASE_IDLE;
use crate::sim::scripted_port::{HandleRole, ScriptStep, ScriptedPort, TraceEvent};
use std::io::BufReader;
use std::sync::atomic::{AtomicBool, AtomicUsize};
use std::sync::mpsc;
use std::thread;

const BANNER: &[u8] = b"Grbl 1.1h ['$' for help]\r\n";
const STALL: &str = "terminal lost: GRBL reported Idle 3 consecutive times with no ok";
/// How long a test waits for something that must happen. Long, so that a
/// loaded machine does not fail it.
const DEADLINE: Duration = Duration::from_secs(30);
/// How long a held call stays held if the test never lets go. Longer than any
/// wait, so that a hold running out cannot satisfy one.
const HOLD: Duration = Duration::from_secs(120);

// ── A port the tests can steer ─────────────────────────────────────────────

#[derive(Default)]
struct Knobs {
    clones: AtomicUsize,
    /// Flushes on the realtime handle do not return while set.
    hold_flush: AtomicBool,
    /// Closing a handle does not return while set.
    hold_close: AtomicBool,
    /// A flush, or a close, is now inside its hold.
    flush_held: AtomicBool,
    close_held: AtomicBool,
    /// The next write takes only this many bytes (0: all of them).
    short_write: AtomicUsize,
    /// The next write fails the way the port crate's do: words, no code.
    fail_in_words: AtomicBool,
    /// The next write fails with this OS code (0: it does not).
    fail_with_code: AtomicUsize,
    closed: AtomicUsize,
    on_write: Mutex<Option<Box<dyn Fn() + Send>>>,
    on_close: Mutex<Option<Box<dyn Fn() + Send>>>,
}

/// A `ScriptedPort` whose clones get the roles connect uses them for.
struct FakePort {
    port: ScriptedPort,
    role: HandleRole,
    knobs: Arc<Knobs>,
}

fn held(flag: &AtomicBool, inside: &AtomicBool) {
    let began = Instant::now();
    while flag.load(Ordering::SeqCst) && began.elapsed() < HOLD {
        inside.store(true, Ordering::SeqCst);
        thread::sleep(Duration::from_millis(2));
    }
}

impl Drop for FakePort {
    fn drop(&mut self) {
        held(&self.knobs.hold_close, &self.knobs.close_held);
        if let Some(hook) = self.knobs.on_close.lock().unwrap().as_ref() {
            hook();
        }
        self.knobs.closed.fetch_add(1, Ordering::SeqCst);
    }
}

impl Read for FakePort {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.port.read(buf)
    }
}

impl Write for FakePort {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if let Some(hook) = self.knobs.on_write.lock().unwrap().as_ref() {
            hook();
        }
        if self.knobs.fail_in_words.swap(false, Ordering::SeqCst) {
            // Leaves errno at "no such file" (2).
            let _ = std::fs::File::open("/nonexistent/kerf");
            return Err(io::Error::other("I/O error"));
        }
        let code = self.knobs.fail_with_code.swap(0, Ordering::SeqCst);
        if code != 0 {
            return Err(io::Error::from_raw_os_error(code as i32));
        }
        let short = self.knobs.short_write.swap(0, Ordering::SeqCst);
        let take = if short == 0 { buf.len() } else { short };
        self.port.write(&buf[..take.min(buf.len())])
    }
    fn flush(&mut self) -> io::Result<()> {
        if self.role == HandleRole::Realtime {
            held(&self.knobs.hold_flush, &self.knobs.flush_held);
        }
        self.port.flush()
    }
}

impl SerialPort for FakePort {
    fn name(&self) -> Option<String> {
        self.port.name()
    }
    fn baud_rate(&self) -> serialport::Result<u32> {
        self.port.baud_rate()
    }
    fn data_bits(&self) -> serialport::Result<serialport::DataBits> {
        self.port.data_bits()
    }
    fn flow_control(&self) -> serialport::Result<serialport::FlowControl> {
        self.port.flow_control()
    }
    fn parity(&self) -> serialport::Result<serialport::Parity> {
        self.port.parity()
    }
    fn stop_bits(&self) -> serialport::Result<serialport::StopBits> {
        self.port.stop_bits()
    }
    fn timeout(&self) -> Duration {
        self.port.timeout()
    }
    fn set_baud_rate(&mut self, v: u32) -> serialport::Result<()> {
        self.port.set_baud_rate(v)
    }
    fn set_data_bits(&mut self, v: serialport::DataBits) -> serialport::Result<()> {
        self.port.set_data_bits(v)
    }
    fn set_flow_control(&mut self, v: serialport::FlowControl) -> serialport::Result<()> {
        self.port.set_flow_control(v)
    }
    fn set_parity(&mut self, v: serialport::Parity) -> serialport::Result<()> {
        self.port.set_parity(v)
    }
    fn set_stop_bits(&mut self, v: serialport::StopBits) -> serialport::Result<()> {
        self.port.set_stop_bits(v)
    }
    fn set_timeout(&mut self, v: Duration) -> serialport::Result<()> {
        self.port.set_timeout(v)
    }
    fn write_request_to_send(&mut self, v: bool) -> serialport::Result<()> {
        self.port.write_request_to_send(v)
    }
    fn write_data_terminal_ready(&mut self, v: bool) -> serialport::Result<()> {
        self.port.write_data_terminal_ready(v)
    }
    fn read_clear_to_send(&mut self) -> serialport::Result<bool> {
        self.port.read_clear_to_send()
    }
    fn read_data_set_ready(&mut self) -> serialport::Result<bool> {
        self.port.read_data_set_ready()
    }
    fn read_ring_indicator(&mut self) -> serialport::Result<bool> {
        self.port.read_ring_indicator()
    }
    fn read_carrier_detect(&mut self) -> serialport::Result<bool> {
        self.port.read_carrier_detect()
    }
    fn bytes_to_read(&self) -> serialport::Result<u32> {
        self.port.bytes_to_read()
    }
    fn bytes_to_write(&self) -> serialport::Result<u32> {
        self.port.bytes_to_write()
    }
    fn clear(&self, v: serialport::ClearBuffer) -> serialport::Result<()> {
        self.port.clear(v)
    }
    fn try_clone(&self) -> serialport::Result<Box<dyn SerialPort>> {
        let role = match self.knobs.clones.fetch_add(1, Ordering::SeqCst) {
            0 => HandleRole::Realtime,
            _ => HandleRole::Reader,
        };
        Ok(Box::new(FakePort {
            port: self.port.clone_with_role(role),
            role,
            knobs: self.knobs.clone(),
        }))
    }
    fn set_break(&self) -> serialport::Result<()> {
        self.port.set_break()
    }
    fn clear_break(&self) -> serialport::Result<()> {
        self.port.clear_break()
    }
}

fn fake(script: Vec<ScriptStep>) -> (Box<dyn SerialPort>, ScriptedPort, Arc<Knobs>) {
    let base = ScriptedPort::new(script);
    let knobs = Arc::new(Knobs::default());
    let port = FakePort {
        port: base.clone_with_role(HandleRole::Writer),
        role: HandleRole::Writer,
        knobs: knobs.clone(),
    };
    (Box::new(port), base, knobs)
}

/// One wrapped handle over a fake port.
fn wrapped(
    rec: &Arc<Recorder>,
    script: Vec<ScriptStep>,
) -> (Box<dyn SerialPort>, ScriptedPort, Arc<Knobs>) {
    let (port, base, knobs) = fake(script);
    let port = open_recorded(Some(rec), || Ok(port)).unwrap();
    (port, base, knobs)
}

// ── A connection through the real connect body ─────────────────────────────

struct Rig {
    inner: Arc<SerialInner>,
    base: ScriptedPort,
    knobs: Arc<Knobs>,
}

fn connect(rec: Option<&Arc<Recorder>>) -> Rig {
    let inner = Arc::new(SerialInner::default());
    let (base, knobs) = connect_into(&inner, rec);
    Rig { inner, base, knobs }
}

/// A connection the app has been told about: from here a banner Kerf did not
/// ask for is a restart.
fn connect_watched(rec: &Arc<Recorder>) -> Rig {
    let rig = connect(Some(rec));
    ended_connect(Some(rec), cur(&rig.inner), "Grbl 1.1h ['$' for help]");
    rig
}

fn ended_connect(rec: Option<&Arc<Recorder>>, conn_id: u64, banner: &str) {
    watch(rec, Op::Connect, || "fake".into()).connected(&Ok(ConnectOutcome {
        banner: banner.into(),
        conn_id,
    }));
}

fn connect_into(inner: &SerialInner, rec: Option<&Arc<Recorder>>) -> (ScriptedPort, Arc<Knobs>) {
    let script = vec![ScriptStep::Data(BANNER), ScriptStep::Data(BANNER)];
    let (base, knobs, _) = connect_scripted(inner, rec, script);
    (base, knobs)
}

/// The real connect body over `script`; also the banner text it returns.
fn connect_scripted(
    inner: &SerialInner,
    rec: Option<&Arc<Recorder>>,
    script: Vec<ScriptStep>,
) -> (ScriptedPort, Arc<Knobs>, String) {
    let base = ScriptedPort::new(script);
    let knobs = Arc::new(Knobs::default());
    // The factory type is `'static`: it owns what it opens with.
    let rec = rec.cloned();
    let (opened, shared) = (base.clone_with_role(HandleRole::Writer), knobs.clone());
    let factory = move |_: &str, _: u32| -> serialport::Result<Box<dyn SerialPort>> {
        open_recorded(rec.as_ref(), || {
            Ok(Box::new(FakePort {
                port: opened.clone_with_role(HandleRole::Writer),
                role: HandleRole::Writer,
                knobs: shared.clone(),
            }))
        })
    };
    let out = serial_connect_inner(inner, "fake", 115200, &|_| {}, &factory).unwrap();
    inner.session.state_no_homing();
    (base, knobs, out.banner)
}

/// A separator the drain stops at and the pump walks straight past.
fn push_reply(base: &ScriptedPort, replies: &[&'static [u8]]) {
    let mut steps = vec![ScriptStep::HoldUntilRelease { id: "sep" }];
    steps.extend(replies.iter().map(|r| ScriptStep::Data(r)));
    base.push_script(steps);
    base.release_hold("sep");
}

fn nap(_: Duration) {
    thread::sleep(Duration::from_millis(1));
}

fn send(rig: &Rig, line: &str, job: Option<u64>) -> Result<SendOutcome, String> {
    serial_send_inner(&rig.inner, line, job, cur(&rig.inner), None)
}

fn phase(rig: &Rig) -> u8 {
    rig.inner.session.phase.load(Ordering::SeqCst)
}

fn wait_until(what: &str, cond: impl Fn() -> bool) {
    let began = Instant::now();
    while !cond() {
        assert!(began.elapsed() < DEADLINE, "timed out waiting for {what}");
        thread::sleep(Duration::from_millis(2));
    }
}

fn is_reset(e: &TraceEvent) -> bool {
    matches!(e, TraceEvent::Write { role: HandleRole::Realtime, data } if data == &[0x18])
}

fn reached(base: &ScriptedPort, id: &str) -> bool {
    base.trace()
        .iter()
        .any(|e| matches!(e, TraceEvent::HoldReached { id: i } if i == id))
}

/// Releases parked reads and writes on the way out, so a failed assertion
/// inside a thread scope fails the test instead of hanging it.
struct Release<'a>(&'a ScriptedPort, &'a [&'static str]);

impl Drop for Release<'_> {
    fn drop(&mut self) {
        for id in self.1 {
            self.0.release_hold(id);
        }
    }
}

/// What reached the wire, per handle: two threads may interleave, one cannot.
fn wire_of(base: &ScriptedPort) -> Vec<String> {
    let trace = base.trace();
    let mut out = Vec::new();
    for role in [HandleRole::Writer, HandleRole::Realtime, HandleRole::Reader] {
        for event in &trace {
            match event {
                TraceEvent::Write { role: r, data } if *r == role => {
                    out.push(format!("{role:?} write {data:?}"))
                }
                TraceEvent::Flush { role: r } if *r == role => out.push(format!("{role:?} flush")),
                _ => {}
            }
        }
    }
    for event in &trace {
        if matches!(
            event,
            TraceEvent::WriteDataTerminalReady { .. }
                | TraceEvent::ReadData { .. }
                | TraceEvent::ReadTimeout
        ) {
            out.push(format!("{event:?}"));
        }
    }
    out.push(format!("{:?}", base.timeout_log()));
    out
}

// ── A recorder with a folder ───────────────────────────────────────────────

struct Bench {
    rec: Arc<Recorder>,
    folder: PathBuf,
}

impl Drop for Bench {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

fn temporary_folder() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let folder = std::env::temp_dir().join(format!(
        "kerf-recorder-test-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    ));
    std::fs::create_dir_all(&folder).unwrap();
    folder
}

fn quick() -> Timing {
    Timing {
        stuck: HOLD,
        rewrite: Duration::from_millis(100),
        merge: HOLD,
        tick: Duration::from_millis(10),
    }
}

fn bench_with(timing: Timing) -> Bench {
    let (rec, notes) = Recorder::new(NOTE_CAPACITY);
    // However slowly a test gets from its own reset to the banner, that banner
    // is expected. The restart tests set a short window themselves.
    rec.reset_window_us
        .store(HOLD.as_micros() as u64, Ordering::SeqCst);
    let folder = temporary_folder();
    spawn_writer(&rec, notes, folder.clone(), timing, |_| None).unwrap();
    Bench { rec, folder }
}

fn bench() -> Bench {
    bench_with(quick())
}

impl Bench {
    /// Wait until the writer has dealt with every note posted so far.
    fn settle(&self) {
        wait_until("the writer", || {
            self.rec.hooks.handled.load(Ordering::SeqCst)
                >= self.rec.hooks.posted.load(Ordering::SeqCst)
        });
    }

    /// Every record's text, oldest first.
    fn records(&self) -> Vec<String> {
        self.settle();
        read_records(&self.folder)
    }
}

fn read_records(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(folder)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| is_record_name(n))
        .collect();
    names.sort();
    names
        .iter()
        .filter_map(|n| std::fs::read_to_string(folder.join(n)).ok())
        .collect()
}

fn traffic(rec: &Recorder) -> String {
    let mut out = String::new();
    render_traffic(&mut out, &rec.snapshot(), &VecDeque::new());
    out
}

fn wire(rec: &Recorder) -> Wire {
    let snapshot = rec.snapshot();
    read_wire(&snapshot, conn_at(&snapshot, u64::MAX), u64::MAX)
}

fn stall() -> String {
    format!("disconnected: {STALL}")
}

fn unconfirmed() -> Result<StopResult, String> {
    Ok(StopResult::SubmittedUnconfirmed {
        epoch: 1,
        messages: Vec::new(),
    })
}

fn count(records: &[String], words: &str) -> usize {
    records.iter().filter(|r| r.contains(words)).count()
}

// ── The port is not changed ────────────────────────────────────────────────

/// Connect, `$$`, a status poll, a job, a STOP while a line is mid-write and a
/// disconnect.
fn whole_session(rec: Option<&Arc<Recorder>>) -> (Vec<String>, Vec<String>) {
    let rig = connect(rec);
    let mut results = Vec::new();

    rig.base.push_script(vec![
        ScriptStep::Timeout,
        ScriptStep::Data(b"$13=0\r\n$22=0\r\nok\r\n"),
    ]);
    results.push(format!("{:?}", send(&rig, "$$", None)));

    rig.base.push_script(vec![ScriptStep::Timeout]);
    let status = serial_get_status_inner(&rig.inner, cur(&rig.inner)).unwrap();
    results.push(format!("{:?}", status.kind));

    let job = serial_job_begin_inner(&rig.inner).unwrap();
    rig.base
        .push_script(vec![ScriptStep::Timeout, ScriptStep::Data(b"ok\r\nok\r\n")]);
    let streamed = serial_stream_job_inner(&rig.inner, "G1 X1 Y1\nG1 X2\n", job, true, &|_| Ok(()));
    results.push(format!("{streamed:?}"));
    serial_job_end_inner(&rig.inner, job).unwrap();

    let job = serial_job_begin_inner(&rig.inner).unwrap();
    rig.base.hold_next_write(HandleRole::Writer, "line");
    rig.base.push_script(vec![
        ScriptStep::HoldUntilRelease { id: "banner" },
        ScriptStep::Data(BANNER),
    ]);
    thread::scope(|scope| {
        let _release = Release(&rig.base, &["line", "banner"]);
        let line = scope.spawn(|| format!("{:?}", send(&rig, "G1 X3", Some(job))));
        wait_until("the held write", || reached(&rig.base, "line"));
        let stop = scope.spawn(|| format!("{:?}", serial_stop_inner(&rig.inner, &nap)));
        wait_until("the stop", || {
            rig.inner.session.stop_in_flight.load(Ordering::SeqCst)
        });
        thread::sleep(Duration::from_millis(20));
        rig.base.release_hold("line");
        wait_until("the reset", || rig.base.trace().iter().any(is_reset));
        rig.base.release_hold("banner");
        results.push(line.join().unwrap());
        results.push(stop.join().unwrap());
    });

    results.push(format!(
        "{:?}",
        disconnect_inner_with_job(&rig.inner, false)
    ));
    (wire_of(&rig.base), results)
}

#[test]
fn same_trace_wrapped_or_bare() {
    let bench = bench();
    let (bare, bare_results) = whole_session(None);
    let (wrapped, wrapped_results) = whole_session(Some(&bench.rec));
    assert_eq!(wrapped, bare);
    assert_eq!(wrapped_results, bare_results);
    assert!(
        bare_results.iter().any(|r| r.contains("Confirmed")),
        "the stop was confirmed: {bare_results:?}"
    );
    // The control: the wrapped run really was recorded.
    let seen = traffic(&bench.rec);
    assert!(seen.contains("G1 X3"), "{seen}");
}

#[test]
fn real_write_comes_first() {
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, knobs) = wrapped(&rec, vec![]);
    let before = rec.next_seq();
    let during = Arc::new(AtomicU64::new(0));
    let (seen, probe) = (during.clone(), rec.clone());
    *knobs.on_write.lock().unwrap() = Some(Box::new(move || {
        seen.store(probe.next_seq(), Ordering::SeqCst);
    }));
    port.write_all(b"\x18").unwrap();
    assert_eq!(
        during.load(Ordering::SeqCst),
        before,
        "the recorder had stamped the write before the port saw it"
    );
    assert!(rec.next_seq() > before, "and it did stamp it afterwards");
}

#[test]
fn write_never_touches_the_ring() {
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, _knobs) = wrapped(&rec, vec![]);
    let opened = rec.hooks.ring_attempts.load(Ordering::SeqCst);
    for _ in 0..3 {
        port.write_all(b"G1 X1\n").unwrap();
    }
    assert_eq!(rec.hooks.ring_attempts.load(Ordering::SeqCst), opened);
    port.flush().unwrap();
    assert!(rec.hooks.ring_attempts.load(Ordering::SeqCst) > opened);
}

#[test]
fn reset_with_the_ring_held() {
    let (rec, _notes) = Recorder::new(1);
    let rig = connect(Some(&rec));
    let job = serial_job_begin_inner(&rig.inner).unwrap();
    let held = rec.ring.lock().unwrap();

    push_reply(&rig.base, &[b"ok\r\n"]);
    let base = rig.base.clone_with_role(HandleRole::Writer);
    let (done, finished) = mpsc::channel();
    thread::spawn(move || {
        let line = send(&rig, "G1 X1", Some(job)).map(|o| o.responses);
        push_reply(&rig.base, &[BANNER]);
        let stop = serial_stop_inner(&rig.inner, &nap);
        let _ = done.send((line, stop));
    });
    let (line, stop) = finished
        .recv_timeout(DEADLINE)
        .expect("a job line or STOP waited for the recorder");
    drop(held);

    assert_eq!(line.unwrap(), vec!["ok"]);
    assert!(matches!(stop, StopResult::Confirmed { .. }), "{stop:?}");
    let trace = base.trace();
    let line_at = trace
        .iter()
        .position(|e| matches!(e, TraceEvent::Write { data, .. } if data == b"G1 X1\n"))
        .unwrap();
    let reset_at = trace.iter().position(is_reset).unwrap();
    assert!(line_at < reset_at);
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Failure {
    CopyPanics,
    PublishingPanics,
    PoisonedRing,
    FullChannel,
    DeadWriter,
    UnwritableFolder,
}

/// A job line, a STOP and a later send, with every wrapper's report made.
fn job_and_stop(rec: Option<Arc<Recorder>>) -> (Vec<String>, Vec<String>) {
    let rig = connect(rec.as_ref());
    let mut results = Vec::new();
    let job = serial_job_begin_inner(&rig.inner);
    note_job_begin(rec.as_ref(), &job);
    let job = job.unwrap();

    push_reply(&rig.base, &[b"ok\r\n"]);
    let line = send(&rig, "G1 X1", Some(job));
    note_send(rec.as_ref(), true, phase(&rig), &line);
    results.push(format!("{line:?}"));
    note_send(rec.as_ref(), true, phase(&rig), &Err(stall()));

    push_reply(&rig.base, &[BANNER]);
    let watch = watch(rec.as_ref(), Op::Stop, String::new);
    let stop = Ok(serial_stop_inner(&rig.inner, &nap));
    watch.stopped(&stop);
    results.push(format!("{stop:?}"));

    push_reply(&rig.base, &[b"ok\r\n"]);
    let later = send(&rig, "M5", None);
    note_send(rec.as_ref(), false, phase(&rig), &later);
    results.push(format!("{later:?}"));
    (wire_of(&rig.base), results)
}

#[test]
fn job_survives_every_recorder_failure() {
    let bare = job_and_stop(None);
    assert!(bare.1[2].contains("ok"), "the later send works: {bare:?}");

    for failure in [
        Failure::CopyPanics,
        Failure::PublishingPanics,
        Failure::PoisonedRing,
        Failure::FullChannel,
        Failure::DeadWriter,
        Failure::UnwritableFolder,
    ] {
        let capacity = match failure {
            Failure::FullChannel => 1,
            _ => NOTE_CAPACITY,
        };
        let (rec, notes) = Recorder::new(capacity);
        let folder = temporary_folder();
        // Held for the run: a full channel needs its receiver alive.
        let mut unread = None;
        match failure {
            Failure::FullChannel => unread = Some(notes),
            Failure::DeadWriter => drop(notes),
            Failure::UnwritableFolder => {
                let file = folder.join("a-file");
                std::fs::write(&file, b"").unwrap();
                spawn_writer(&rec, notes, file, quick(), |_| None).unwrap();
            }
            _ => spawn_writer(&rec, notes, folder.clone(), quick(), |_| None).unwrap(),
        }
        match failure {
            Failure::CopyPanics => rec.hooks.panic_copy.store(true, Ordering::SeqCst),
            Failure::PublishingPanics => rec.hooks.panic_publish.store(true, Ordering::SeqCst),
            Failure::PoisonedRing => {
                let rec = rec.clone();
                let _ = thread::spawn(move || {
                    let _ring = rec.ring.lock().unwrap();
                    panic!("test: poison the ring");
                })
                .join();
            }
            _ => {}
        }

        let run = rec.clone();
        let wrapped = ScriptedPort::run_scenario(move || job_and_stop(Some(run)), DEADLINE)
            .unwrap_or_else(|e| panic!("{failure:?}: the job did not survive: {e}"));
        assert_eq!(wrapped, bare, "{failure:?}");
        drop(unread);
        let _ = std::fs::remove_dir_all(&folder);
    }
}

#[test]
fn a_poisoned_ring_goes_back_into_service() {
    let bench = bench();
    let rec = bench.rec.clone();
    let _ = thread::spawn(move || {
        let _ring = rec.ring.lock().unwrap();
        panic!("test: poison the ring");
    })
    .join();
    wait_until("the writer to clear it", || !bench.rec.ring.is_poisoned());
    let (mut port, _base, _knobs) = wrapped(&bench.rec, vec![]);
    port.write_all(b"G1 X4\n").unwrap();
    port.flush().unwrap();
    assert!(traffic(&bench.rec).contains("G1 X4"));
}

#[test]
fn failed_writes_are_in_the_file() {
    let bench = bench();
    let rig = connect(Some(&bench.rec));
    serial_job_begin_inner(&rig.inner).unwrap();

    rig.base.fail_writes_after(HandleRole::Realtime, 0);
    let stop = serial_stop_inner(&rig.inner, &nap);
    assert!(
        matches!(stop, StopResult::SubmissionFailed { .. }),
        "{stop:?}"
    );
    rig.base.fail_writes_after(HandleRole::Writer, 0);
    let line = send(&rig, "G1 X7", None);
    assert!(line.is_err());
    // Nothing has flushed: closing the handles is what publishes these.
    disconnect_inner_with_job(&rig.inner, false).unwrap();

    note_send(Some(&bench.rec), false, phase(&rig), &line);
    let records = bench.records();
    let record = &records[0];
    assert_eq!(record.matches("\\x18  FAILED").count(), 2, "{record}");
    assert!(record.contains("G1 X7\\n  FAILED"), "{record}");
}

#[test]
fn partial_writes_are_kept() {
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, knobs) = wrapped(&rec, vec![]);
    knobs.short_write.store(4, Ordering::SeqCst);
    port.write_all(b"G1 X12\n").unwrap();
    port.flush().unwrap();
    let seen = traffic(&rec);
    assert!(seen.contains("short write: 3 bytes not taken"), "{seen}");
    assert!(seen.contains("G1 X12\\n"), "{seen}");
    assert_eq!(wire(&rec).last_line.as_deref(), Some("G1 X12"));
}

#[test]
fn inner_port_always_closes() {
    let (rec, _notes) = Recorder::new(1);
    let (port, _base, knobs) = wrapped(&rec, vec![]);
    let before = rec.next_seq();
    let at_close = Arc::new(AtomicU64::new(0));
    let (seen, probe) = (at_close.clone(), rec.clone());
    *knobs.on_close.lock().unwrap() = Some(Box::new(move || {
        seen.store(probe.next_seq(), Ordering::SeqCst);
    }));
    rec.hooks.panic_publish.store(true, Ordering::SeqCst);
    drop(port);
    assert_eq!(knobs.closed.load(Ordering::SeqCst), 1);
    assert_eq!(
        at_close.load(Ordering::SeqCst),
        before,
        "the recorder ran before the real port closed"
    );
}

#[test]
fn slow_flushes_are_kept() {
    // A quick one is not news. A loaded machine can make any one flush slow,
    // so judge one that was quick by the test's own clock.
    let seen = (0..1000)
        .find_map(|_| {
            let (rec, _notes) = Recorder::new(1);
            let (port, _base, _knobs) = wrapped(&rec, vec![]);
            let mut realtime = port.try_clone().unwrap();
            let began = Instant::now();
            realtime.flush().unwrap();
            (began.elapsed() < SLOW_FLUSH).then(|| traffic(&rec))
        })
        .expect("one quick flush");
    assert!(!seen.contains("flush took"), "{seen}");

    let (rec, _notes) = Recorder::new(1);
    let (port, _base, knobs) = wrapped(&rec, vec![]);
    let mut realtime = port.try_clone().unwrap();
    knobs.hold_flush.store(true, Ordering::SeqCst);
    let release = knobs.clone();
    let releaser = thread::spawn(move || {
        wait_until("the held flush", || {
            release.flush_held.load(Ordering::SeqCst)
        });
        thread::sleep(SLOW_FLUSH * 3);
        release.hold_flush.store(false, Ordering::SeqCst);
    });
    realtime.flush().unwrap();
    releaser.join().unwrap();
    assert!(traffic(&rec).contains("h1    flush took"));
}

// ── What causes a record ───────────────────────────────────────────────────

/// A job line, one reply, then STOP while the pump still waits (or has
/// finished, when the reply ends the line). Returns the records.
fn stopped_after(reply: &[&'static [u8]]) -> Vec<String> {
    let bench = bench();
    let rig = connect(Some(&bench.rec));
    let job = serial_job_begin_inner(&rig.inner).unwrap();
    let answered = reply.iter().any(|r| r.starts_with(b"ok"));
    push_reply(&rig.base, reply);
    let stop_under_watch = || {
        let watch = watch(Some(&bench.rec), Op::Stop, String::new);
        assert!(
            bench.records().is_empty(),
            "the writer read the ring while the STOP was still to run"
        );
        watch
    };
    let stop = |watch: Watch| {
        let result = Ok(serial_stop_inner(&rig.inner, &nap));
        watch.stopped(&result);
        assert!(
            matches!(result, Ok(StopResult::Confirmed { .. })),
            "{result:?}"
        );
    };
    if answered {
        send(&rig, "G1 X9", Some(job)).unwrap();
        rig.base.push_script(vec![ScriptStep::Data(BANNER)]);
        stop(stop_under_watch());
    } else {
        rig.base.push_script(vec![
            ScriptStep::HoldUntilRelease { id: "late" },
            ScriptStep::Data(BANNER),
        ]);
        thread::scope(|scope| {
            let _release = Release(&rig.base, &["late"]);
            let line = scope.spawn(|| send(&rig, "G1 X9", Some(job)));
            wait_until("the pump to wait", || reached(&rig.base, "late"));
            let watch = stop_under_watch();
            let stopping = scope.spawn(|| stop(watch));
            wait_until("the reset", || rig.base.trace().iter().any(is_reset));
            rig.base.release_hold("late");
            line.join().unwrap().unwrap();
            stopping.join().unwrap();
        });
    }
    // A disconnect afterwards looks again, and must not say it twice.
    let watch = watch(Some(&bench.rec), Op::Disconnect, String::new);
    let result = disconnect_inner_with_job(&rig.inner, false);
    watch.disconnected(&result);
    bench.records()
}

const IDLE: &[u8] = b"<Idle|MPos:0.000,0.000,0.000|Bf:15,128|FS:0,0>\r\n";
const RUN: &[u8] = b"<Run|MPos:1.000,0.000,0.000|Bf:14,128|FS:500,0>\r\n";

#[test]
fn stopping_a_frozen_line_is_recorded() {
    let records = stopped_after(&[IDLE]);
    assert_eq!(records.len(), 1, "{records:?}");
    assert!(
        records[0].contains("Why: stopped while a line was unanswered"),
        "{}",
        records[0]
    );
    assert!(records[0].contains("last line sent: G1 X9"));
    assert!(records[0].contains("Idle replies since that line: 1"));

    assert!(stopped_after(&[RUN]).is_empty(), "the head was moving");
    assert!(
        stopped_after(&[IDLE, b"ok\r\n"]).is_empty(),
        "the line was answered"
    );
}

#[test]
fn both_modes_record_a_stall() {
    // Per line, a stall is an Err.
    let per_line = bench();
    note_job_begin(Some(&per_line.rec), &Ok(1));
    note_send(Some(&per_line.rec), true, PHASE_ACTIVE, &Err(stall()));
    let records = per_line.records();
    assert_eq!(
        count(&records, "Why: a line got no answer"),
        1,
        "{records:?}"
    );
    assert!(records[0].contains("jobs since connect: 1"));

    // Buffered, the same stall is an Ok.
    let buffered = bench();
    note_stream(Some(&buffered.rec), PHASE_ACTIVE, &Ok(stall()));
    let records = buffered.records();
    assert_eq!(
        count(&records, "Why: a line got no answer"),
        1,
        "{records:?}"
    );
}

/// Enough read ticks to outlast the liveness window.
fn silence() -> Vec<ScriptStep> {
    (0..serial_pump::DEFAULT_LIVENESS_TICKS + 2)
        .map(|_| ScriptStep::Timeout)
        .collect()
}

#[test]
fn both_modes_record_silence_from_the_real_bodies() {
    let per_line = bench();
    let rig = connect(Some(&per_line.rec));
    rig.base.push_script(silence());
    let result = send(&rig, "G1 X1", None);
    assert!(result.is_err(), "{result:?}");
    note_send(Some(&per_line.rec), false, phase(&rig), &result);
    let records = per_line.records();
    assert_eq!(
        count(&records, "Why: the controller went silent"),
        1,
        "{records:?}"
    );
    assert!(records[0].contains("reading: silent"), "{}", records[0]);

    let buffered = bench();
    let rig = connect(Some(&buffered.rec));
    let job = serial_job_begin_inner(&rig.inner).unwrap();
    rig.base.push_script(silence());
    let result = serial_stream_job_inner(&rig.inner, "G1 X1\n", job, true, &|_| Ok(()));
    assert!(
        matches!(&result, Ok(text) if text.starts_with("disconnected:")),
        "{result:?}"
    );
    note_stream(Some(&buffered.rec), phase(&rig), &result);
    let records = buffered.records();
    assert_eq!(
        count(&records, "Why: the controller went silent"),
        1,
        "{records:?}"
    );
}

#[test]
fn the_stall_words_are_the_pumps_own() {
    let base = ScriptedPort::new(vec![
        ScriptStep::Data(IDLE),
        ScriptStep::Data(IDLE),
        ScriptStep::Data(IDLE),
    ]);
    let mut reader = BufReader::new(base.try_clone().unwrap());
    let mut probe = base.try_clone().unwrap();
    let result = serial_pump::run_pump(
        &mut reader,
        &mut probe,
        &mut Vec::new(),
        serial_pump::DEFAULT_LIVENESS_TICKS,
        serial_pump::DEFAULT_IDLE_STALL_TICKS,
        None,
    );
    match result {
        Err(serial_pump::PumpFailure::Disconnected(text)) => {
            assert_eq!(text, STALL);
            assert_eq!(fault_in(&stall()), Some(Trigger::Stall));
        }
        other => panic!("expected a stall, got {other:?}"),
    }
}

#[test]
fn an_unexpected_reset_is_recorded_in_both_modes() {
    let why = UNASKED;

    let per_line = bench();
    let rig = connect(Some(&per_line.rec));
    let job = serial_job_begin_inner(&rig.inner).unwrap();
    push_reply(&rig.base, &[BANNER]);
    let result = send(&rig, "G1 X1", Some(job));
    assert!(result.is_ok(), "a reset comes back as success: {result:?}");
    note_send(Some(&per_line.rec), true, phase(&rig), &result);
    let records = per_line.records();
    assert_eq!(count(&records, why), 1, "{records:?}");

    let buffered = bench();
    let rig = connect(Some(&buffered.rec));
    let job = serial_job_begin_inner(&rig.inner).unwrap();
    rig.base
        .push_script(vec![ScriptStep::Timeout, ScriptStep::Data(BANNER)]);
    let result = serial_stream_job_inner(&rig.inner, "G1 X1\n", job, true, &|_| Ok(()));
    assert_eq!(result.as_deref(), Ok("aborted"));
    note_stream(Some(&buffered.rec), phase(&rig), &result);
    let records = buffered.records();
    assert_eq!(count(&records, why), 1, "{records:?}");

    // After a STOP the session is not Active, and a console line is no job.
    let quiet = bench();
    let banner = Ok(SendOutcome {
        responses: vec!["Grbl 1.1h ['$' for help]".into()],
        drained: Vec::new(),
        conn_id: 1,
    });
    note_send(Some(&quiet.rec), true, PHASE_IDLE, &banner);
    note_send(Some(&quiet.rec), false, PHASE_ACTIVE, &banner);
    note_stream(Some(&quiet.rec), PHASE_IDLE, &Ok("aborted".into()));
    assert!(quiet.records().is_empty());
}

#[test]
fn only_port_errors_from_a_status_poll_count() {
    let bench = bench();
    for text in [
        "Not connected",
        "refused: stale-connection",
        "Lock failed: x",
    ] {
        note_status(Some(&bench.rec), &Err(text.into()));
    }
    note_send(
        Some(&bench.rec),
        true,
        PHASE_ACTIVE,
        &Err("refused: not-admitted: epoch mismatch".into()),
    );
    note_stream(Some(&bench.rec), PHASE_ACTIVE, &Ok("complete".into()));
    assert!(bench.records().is_empty());

    note_status(
        Some(&bench.rec),
        &Err("Read error: Input/output error".into()),
    );
    let records = bench.records();
    assert_eq!(count(&records, "Why: the port failed"), 1, "{records:?}");
    assert!(records[0].contains("reading: port error"));
}

#[test]
fn a_stop_with_no_port_ever_opened_writes_nothing() {
    let bench = bench();
    let failed = Ok(StopResult::SubmissionFailed {
        epoch: 0,
        error: "not connected".into(),
        messages: Vec::new(),
    });
    watch(Some(&bench.rec), Op::Stop, String::new).stopped(&failed);
    assert!(bench.records().is_empty());
}

#[test]
fn a_watched_body_is_spawned_before_its_note_is_posted() {
    let runtime = tokio::runtime::Builder::new_multi_thread().build().unwrap();
    let _inside = runtime.enter();
    let (rec, _notes) = Recorder::new(1);
    let (began, has_begun) = mpsc::channel();
    let spawned_first = Arc::new(AtomicBool::new(false));
    let seen = spawned_first.clone();
    *rec.hooks.on_started.lock().unwrap() = Some(Box::new(move || {
        let running = has_begun.recv_timeout(DEADLINE).is_ok();
        seen.store(running, Ordering::SeqCst);
    }));
    let (task, _watch) = spawn_watched(Some(&rec), Op::Stop, String::new, move || {
        let _ = began.send(());
    });
    runtime.block_on(task).unwrap();
    assert!(
        spawned_first.load(Ordering::SeqCst),
        "the note was posted before the body was spawned"
    );
}

/// The stuck clock starts at the note, so these tests post it only once the
/// call is inside its hold: the record is written once, with what it sees then.
#[test]
fn stuck_calls_are_recorded_while_stuck() {
    let runtime = tokio::runtime::Builder::new_multi_thread().build().unwrap();
    let _inside = runtime.enter();
    let timing = Timing {
        stuck: Duration::from_millis(200),
        ..quick()
    };

    // A STOP whose flush never returns.
    let bench = bench_with(timing);
    let rig = connect(Some(&bench.rec));
    rig.knobs.hold_flush.store(true, Ordering::SeqCst);
    rig.base.push_script(vec![ScriptStep::Data(BANNER)]);
    let inner = rig.inner.clone();
    let task = runtime.spawn_blocking(move || Ok::<_, String>(serial_stop_inner(&inner, &nap)));
    wait_until("the held flush", || {
        rig.knobs.flush_held.load(Ordering::SeqCst)
    });
    let stopping = watch(Some(&bench.rec), Op::Stop, String::new);
    wait_until("the STOP record", || {
        count(&read_records(&bench.folder), "Why: STOP was still running") == 1
    });
    assert!(!task.is_finished(), "written while it is still stuck");
    let record = read_records(&bench.folder).remove(0);
    assert!(record.contains("h1 >  \\x18"), "{record}");
    assert!(
        record.contains("a flush on h1 has not returned"),
        "{record}"
    );
    rig.knobs.hold_flush.store(false, Ordering::SeqCst);
    let result = runtime.block_on(task).unwrap();
    stopping.stopped(&result);

    // A disconnect that blocks.
    let bench = bench_with(timing);
    let rig = connect(Some(&bench.rec));
    rig.knobs.hold_close.store(true, Ordering::SeqCst);
    let inner = rig.inner.clone();
    let task = runtime.spawn_blocking(move || disconnect_inner_with_job(&inner, false));
    wait_until("the held close", || {
        rig.knobs.close_held.load(Ordering::SeqCst)
    });
    let disconnecting = watch(Some(&bench.rec), Op::Disconnect, String::new);
    wait_until("the disconnect record", || {
        count(
            &read_records(&bench.folder),
            "Why: Disconnect was still running",
        ) == 1
    });
    assert!(!task.is_finished(), "written while it is still stuck");
    rig.knobs.hold_close.store(false, Ordering::SeqCst);
    let result = runtime.block_on(task).unwrap();
    disconnecting.disconnected(&result);
}

#[test]
fn different_faults_are_not_merged() {
    let bench = bench();
    let rec = Some(&bench.rec);
    note_send(rec, true, PHASE_ACTIVE, &Err(stall()));
    watch(rec, Op::Stop, String::new).stopped(&unconfirmed());
    // The control: a repeat of a kind already written adds no file.
    note_send(rec, true, PHASE_ACTIVE, &Err(stall()));
    note_send(rec, true, PHASE_ACTIVE, &Err(stall()));
    let records = bench.records();
    assert_eq!(records.len(), 2, "{records:?}");
    assert_eq!(count(&records, "Why: a line got no answer"), 1);
    assert_eq!(count(&records, "Why: STOP was not confirmed"), 1);
}

// ── What is in the file ────────────────────────────────────────────────────

#[test]
fn long_data_is_rebuilt() {
    let long: &'static [u8] = Box::leak(
        format!("[OPT:{}]\r\n", "abcdefghij".repeat(200))
            .into_bytes()
            .into_boxed_slice(),
    );
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, _knobs) = wrapped(
        &rec,
        vec![
            ScriptStep::Data(b"<Idle|MPos:"),
            ScriptStep::Data(b"1.000,2.000,0.000>\r\n"),
            ScriptStep::Data(long),
        ],
    );
    let line = format!("G1{}", " X1.000 Y2.000".repeat(30));
    port.write_all(format!("{line}\n").as_bytes()).unwrap();
    port.flush().unwrap();
    let mut buf = vec![0u8; 4096];
    for _ in 0..3 {
        assert!(port.read(&mut buf).unwrap() > 0);
    }
    let seen = traffic(&rec);
    assert!(seen.contains(&format!("{line}\\n")), "{seen}");
    assert!(seen.contains("< <Idle|MPos:1.000,2.000,0.000>"), "{seen}");
    // One read longer than a handle can hold is whole too.
    assert!(seen.contains(&"abcdefghij".repeat(200)), "{seen}");
    assert_eq!(wire(&rec).last_line, Some(line));

    // A write longer than the recorder copies says so.
    port.write_all(&[b'x'; 2000]).unwrap();
    port.flush().unwrap();
    assert_eq!(rec.cut.load(Ordering::SeqCst), 1);
    assert!(traffic(&rec).contains("(longer than the recorder copies)"));
}

/// Send `lines` and read `replies`, in turn, then read the wire.
fn heard(steps: &[(&str, &'static [u8])], trigger: Trigger) -> Reading {
    let (rec, _notes) = Recorder::new(1);
    let script = steps
        .iter()
        .filter(|(_, reply)| !reply.is_empty())
        .map(|&(_, reply)| ScriptStep::Data(reply))
        .collect();
    let (mut port, _base, _knobs) = wrapped(&rec, script);
    let mut buf = [0u8; 256];
    for (line, reply) in steps {
        if !line.is_empty() {
            port.write_all(format!("{line}\n").as_bytes()).unwrap();
            port.flush().unwrap();
        }
        if !reply.is_empty() {
            assert!(port.read(&mut buf).unwrap() > 0);
        }
    }
    reading(&wire(&rec), trigger)
}

#[test]
fn summary_reads_the_status() {
    // This controller's empty planner reports 15.
    const EMPTY: &[u8] = b"<Idle|MPos:0.000,0.000,0.000|Bf:15,128|WCO:0.000,0.000,0.000>\r\n";
    const QUEUED: &[u8] = b"<Idle|MPos:3.000,0.000,0.000|Bf:12,128>\r\n";
    const THERE: &[u8] = b"<Idle|MPos:12.000,7.000,0.000|Bf:15,128|WCO:2.000,2.000,0.000>\r\n";
    let stall = Trigger::Stall;
    assert_eq!(
        heard(&[("", EMPTY), ("G1 X10 Y5", QUEUED)], stall),
        Reading::IdleQueued
    );
    assert_eq!(
        heard(&[("", EMPTY), ("G1 X10 Y5 F900", THERE)], stall),
        Reading::IdleAtTarget
    );
    assert_eq!(
        heard(&[("", EMPTY), ("G1 X99 Y5", THERE)], stall),
        Reading::Other,
        "not at the target"
    );
    assert_eq!(
        heard(&[("", EMPTY), ("G1 X10", b"")], stall),
        Reading::Silent
    );
    assert_eq!(heard(&[("", RUN)], Trigger::Silence), Reading::Silent);
    assert_eq!(heard(&[("", RUN)], Trigger::PortError), Reading::PortError);
    assert_eq!(heard(&[("G1 X10", RUN)], stall), Reading::Other);
}

#[test]
fn events_are_in_sequence() {
    let (rec, _notes) = Recorder::new(1);
    let (mut first, _base, _knobs) = wrapped(&rec, vec![]);
    let mut second = first.try_clone().unwrap();
    first.write_all(b"G1 X1\n").unwrap();
    second.write_all(b"G1 X2\n").unwrap();
    second.flush().unwrap();
    first.flush().unwrap();
    assert_eq!(wire(&rec).last_line.as_deref(), Some("G1 X2"));
    let seen = traffic(&rec);
    assert!(seen.find("G1 X1").unwrap() < seen.find("G1 X2").unwrap());
}

#[test]
fn the_first_events_outlive_the_ring() {
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, _knobs) = wrapped(&rec, vec![]);
    port.write_all(b"G0 X7777\n").unwrap();
    port.flush().unwrap();
    for i in 0..RING_EVENTS + HEAD_EVENTS + 50 {
        port.write_all(format!("G1 X{i}\n").as_bytes()).unwrap();
        port.flush().unwrap();
    }
    let seen = traffic(&rec);
    assert!(seen.contains("G0 X7777"));
    assert!(seen.contains("---- older traffic was not kept ----"));
    assert!(seen.contains(&format!("G1 X{}\\n", RING_EVENTS + HEAD_EVENTS + 49)));
}

#[test]
fn names_are_utc_stamps() {
    assert_eq!(
        file_name(1_798_329_730_123),
        "kerf-connection-20261227T000210123Z.txt"
    );
    assert_eq!(
        file_name(1_709_164_800_000),
        "kerf-connection-20240229T000000000Z.txt"
    );
    assert!(is_record_name(&file_name(0)));
}

fn address(port: &(dyn SerialPort + 'static)) -> *const u8 {
    port as *const dyn SerialPort as *const u8
}

#[test]
fn production_open_is_wrapped() {
    let (port, _base, _knobs) = fake(vec![]);
    let opened = address(port.as_ref());
    let bare = open_recorded(None, || Ok(port)).unwrap();
    assert_eq!(address(bare.as_ref()), opened, "the bare port itself");

    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, _knobs) = wrapped(&rec, vec![]);
    port.write_all(b"G1 X1\n").unwrap();
    port.flush().unwrap();
    assert!(traffic(&rec).contains("G1 X1"));

    // And each command wrapper in serial.rs reports.
    let source = include_str!("serial.rs");
    let body = |name: &str| {
        let start = source
            .find(&format!("pub async fn {name}("))
            .unwrap_or_else(|| panic!("{name} not found"));
        let end = source[start..].find("\n}\n").unwrap();
        &source[start..start + end]
    };
    for (name, hook) in [
        ("serial_connect", "recorder::open_recorded("),
        ("serial_connect", "recorder::Op::Connect"),
        ("serial_disconnect", "recorder::Op::Disconnect"),
        ("serial_send", "recorder::note_send("),
        ("serial_get_status", "recorder::note_status("),
        ("serial_stream_job", "recorder::note_stream("),
        ("serial_stop", "recorder::Op::Stop"),
        ("serial_job_begin", "recorder::note_job_begin("),
    ] {
        assert!(body(name).contains(hook), "{name} does not call {hook}");
    }
}

#[test]
fn cleanup_only_touches_its_own_files() {
    // One older than any record by name, so a looser match would take it.
    let strays = [
        "notes.txt",
        "kerf-connection-0-mine.txt",
        "kerf-connection-20200101T000000000Z.txt.bak",
    ];
    let bench = bench_with(Timing {
        merge: Duration::ZERO,
        ..quick()
    });
    for name in strays {
        std::fs::write(bench.folder.join(name), b"keep me").unwrap();
    }
    for _ in 0..25 {
        note_send(Some(&bench.rec), true, PHASE_ACTIVE, &Err(stall()));
    }
    assert_eq!(bench.records().len(), KEEP_FILES);
    for name in strays {
        assert!(bench.folder.join(name).exists(), "{name} was deleted");
    }

    // The size cap: three records of 8 MB leave the newest two.
    let folder = temporary_folder();
    for i in 0..3 {
        let file = std::fs::File::create(folder.join(file_name(i * 1000))).unwrap();
        file.set_len(8 * 1024 * 1024).unwrap();
    }
    // Big, and older by name than any record: a looser match would take it.
    let stray = folder.join("kerf-connection-0-mine.txt");
    let file = std::fs::File::create(&stray).unwrap();
    file.set_len(8 * 1024 * 1024).unwrap();
    clean_up(&folder);
    assert!(stray.exists(), "a file that is not ours was deleted");
    assert!(!folder.join(file_name(0)).exists());
    assert!(folder.join(file_name(1000)).exists());
    assert!(folder.join(file_name(2000)).exists());

    // A half-written one counts too, and pushes the oldest out.
    let half = folder.join(file_name(3000)).with_extension("tmp");
    let file = std::fs::File::create(&half).unwrap();
    file.set_len(8 * 1024 * 1024).unwrap();
    clean_up(&folder);
    assert!(half.exists());
    assert!(folder.join(file_name(2000)).exists());
    assert!(!folder.join(file_name(1000)).exists());
    std::fs::remove_dir_all(&folder).unwrap();
}

#[test]
fn no_network_in_the_recorder() {
    let finds = |source: &str| {
        [
            "std::net",
            "TcpStream",
            "TcpListener",
            "UdpSocket",
            "reqwest",
            "ureq::",
            "hyper::",
            "tauri_plugin_http",
            "Command::new",
        ]
        .iter()
        .any(|needle| source.contains(needle))
    };
    assert!(finds("use std::net::TcpStream;"), "the scan can find one");
    assert!(!finds(include_str!("serial_recorder.rs")));
}

/// A recorder panic must unwind into `catch_unwind`, not end the app.
#[test]
fn panic_abort_stays_off() {
    let aborts = |text: &str| {
        let squashed: String = text
            .lines()
            .map(|l| l.split('#').next().unwrap_or(""))
            .collect::<String>()
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        ["panic=\"abort\"", "panic='abort'", "panic=abort"]
            .iter()
            .any(|n| squashed.contains(n))
    };
    assert!(aborts("[profile.release]\npanic = \"abort\"\n"));
    assert!(!aborts("# panic = \"abort\"\n[profile.release]\n"));

    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    assert!(!aborts(include_str!("../../Cargo.toml")));
    for path in [
        manifest.join(".cargo/config.toml"),
        manifest.join(".cargo/config"),
        manifest.join("../.cargo/config.toml"),
        manifest.join("../.cargo/config"),
    ] {
        if let Ok(text) = std::fs::read_to_string(&path) {
            assert!(!aborts(&text), "{}", path.display());
        }
    }
    for entry in std::fs::read_dir(manifest.join("../.github/workflows")).unwrap() {
        let path = entry.unwrap().path();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!aborts(&text), "{}", path.display());
    }
}

// ── Review fixes: connects and stuck calls ─────────────────────────────────

const UNASKED: &str = "Why: the controller reset without being asked";

#[test]
fn a_connect_that_fails_or_says_nothing_is_recorded() {
    let bench = bench();
    let rec = Some(&bench.rec);
    let refused = open_recorded(rec, || {
        Err(serialport::Error::new(
            serialport::ErrorKind::NoDevice,
            "Device or resource busy",
        ))
    });
    assert!(refused.is_err());
    watch(rec, Op::Connect, || "/dev/fake".into())
        .connected(&Err("Failed to open port: busy".into()));
    let records = bench.records();
    assert_eq!(count(&records, "Why: Connect failed"), 1, "{records:?}");
    let record = &records[0];
    assert!(record.contains("open FAILED"), "{record}");
    assert!(record.contains("Device or resource busy"), "{record}");
    assert!(record.contains("Port: /dev/fake"), "{record}");

    let quiet = "Why: connected without the controller's banner";
    ended_connect(rec, 1, "Grbl 1.1h ['$' for help]");
    assert_eq!(bench.records().len(), 1, "a banner is as it should be");
    ended_connect(rec, 1, "Connected to /dev/fake at 115200 baud");
    assert_eq!(count(&bench.records(), quiet), 1);

    watch(rec, Op::Disconnect, String::new).disconnected(&Err("Lock failed".into()));
    assert_eq!(count(&bench.records(), "Why: Disconnect failed"), 1);
    // A body that panicked never reports: the watch does.
    drop(watch(rec, Op::Stop, String::new));
    assert_eq!(count(&bench.records(), "Why: STOP failed"), 1);
}

#[test]
fn a_board_that_prints_boot_text_first_is_not_called_silent() {
    const BOOT: &[u8] = b"boot 1\r\nboot 2\r\nboot 3\r\nboot 4\r\nboot 5\r\n";
    let bench = bench();
    let inner = SerialInner::default();
    let script = vec![ScriptStep::Data(BOOT), ScriptStep::Data(BANNER)];
    let (_base, _knobs, returned) = connect_scripted(&inner, Some(&bench.rec), script);
    assert!(
        !returned.contains("Grbl"),
        "the banner is dropped: {returned}"
    );
    ended_connect(Some(&bench.rec), cur(&inner), &returned);
    assert!(bench.records().is_empty(), "{:?}", bench.records());
}

#[test]
fn a_quick_failure_says_how_long_it_took() {
    let bench = bench();
    let watch = watch(Some(&bench.rec), Op::Connect, || "/dev/fake".into());
    bench.settle();
    thread::sleep(Duration::from_millis(300));
    watch.connected(&Err("Failed to open port: busy".into()));
    let records = bench.records();
    let total = records[0]
        .split("(after ")
        .nth(1)
        .and_then(|rest| rest.split(" s)").next())
        .and_then(|seconds| seconds.parse::<f64>().ok())
        .expect("a total");
    assert!((0.3..DEADLINE.as_secs_f64()).contains(&total), "{total}");
}

#[test]
fn a_stuck_call_is_written_again_when_it_ends() {
    let runtime = tokio::runtime::Builder::new_multi_thread().build().unwrap();
    let _inside = runtime.enter();
    // Merging ends at once, so only the call itself keeps its record open.
    let bench = bench_with(Timing {
        stuck: Duration::from_millis(150),
        rewrite: Duration::from_millis(50),
        merge: Duration::from_millis(20),
        ..quick()
    });
    let rig = connect(Some(&bench.rec));
    rig.knobs.hold_close.store(true, Ordering::SeqCst);
    let inner = rig.inner.clone();
    let task = runtime.spawn_blocking(move || disconnect_inner_with_job(&inner, false));
    wait_until("the held close", || {
        rig.knobs.close_held.load(Ordering::SeqCst)
    });
    let disconnecting = watch(Some(&bench.rec), Op::Disconnect, String::new);
    let has = |words: &str| count(&read_records(&bench.folder), words) == 1;
    wait_until("the stuck record", || {
        has("Why: Disconnect was still running")
    });
    assert!(has("closing h0 has not returned"));
    thread::sleep(Duration::from_secs(1)); // past the rewrite and the merge
    rig.knobs.hold_close.store(false, Ordering::SeqCst);
    let result = runtime.block_on(task).unwrap();
    disconnecting.disconnected(&result);
    wait_until("how it ended", || has("Later: Disconnect ended after "));
    let record = read_records(&bench.folder).remove(0);
    assert!(record.contains("h0    closed in "), "{record}");

    // An open that does not return. It is inside before the note is posted,
    // however late its thread is scheduled.
    let (entered, inside) = mpsc::channel::<()>();
    let (release, released) = mpsc::channel::<()>();
    let rec = bench.rec.clone();
    let opening = thread::spawn(move || {
        open_recorded(Some(&rec), || {
            let _ = entered.send(());
            let _ = released.recv_timeout(HOLD);
            Err(serialport::Error::new(
                serialport::ErrorKind::Unknown,
                "gave up",
            ))
        })
        .map(|_| ())
    });
    inside.recv_timeout(DEADLINE).expect("the open began");
    let connecting = watch(Some(&bench.rec), Op::Connect, || "/dev/fake".into());
    wait_until("the stuck connect", || {
        has("opening the port has not returned")
    });
    release.send(()).unwrap();
    assert!(opening.join().unwrap().is_err());
    connecting.connected(&Err("gave up".into()));
    wait_until("how the connect ended", || {
        has("Later: Connect ended after")
    });
}

#[test]
fn a_repeat_after_the_rewrite_reaches_disk() {
    let bench = bench();
    let fault = |text: &str| {
        let text = format!("{} ({text})", stall());
        note_send(Some(&bench.rec), true, PHASE_ACTIVE, &Err(text));
    };
    fault("first");
    bench.settle();
    thread::sleep(Duration::from_secs(1)); // past the rewrite
    fault("second");
    wait_until("the repeat on disk", || {
        count(&read_records(&bench.folder), "(second)") == 1
    });
    assert_eq!(bench.records().len(), 1, "still one record");
}

#[test]
fn a_failed_first_write_is_tried_again() {
    // The folder has to be back before the second try.
    let bench = bench_with(Timing {
        rewrite: Duration::from_secs(2),
        ..quick()
    });
    std::fs::remove_dir_all(&bench.folder).unwrap();
    note_send(Some(&bench.rec), true, PHASE_ACTIVE, &Err(stall()));
    bench.settle();
    std::fs::create_dir_all(&bench.folder).unwrap();
    wait_until("the second try", || read_records(&bench.folder).len() == 1);

    // Once on disk, a file that was removed stays removed.
    // The removal has to come before the rewrite, and the look after it.
    let bench = bench_with(Timing {
        rewrite: Duration::from_secs(1),
        ..quick()
    });
    note_send(Some(&bench.rec), true, PHASE_ACTIVE, &Err(stall()));
    bench.settle();
    for entry in std::fs::read_dir(&bench.folder).unwrap() {
        std::fs::remove_file(entry.unwrap().path()).unwrap();
    }
    thread::sleep(Duration::from_secs(2));
    assert!(bench.records().is_empty());
}

// ── Review fixes: a restart nobody asked for ───────────────────────────────

/// A status poll that finds `bytes` waiting.
fn poll(rig: &Rig, bytes: &'static [u8]) {
    rig.base
        .push_script(vec![ScriptStep::Data(bytes), ScriptStep::Timeout]);
    let _ = serial_get_status_inner(&rig.inner, cur(&rig.inner));
}

#[test]
fn a_restart_after_the_last_ok_or_between_lines_is_recorded() {
    // Each is long after the connect's own reset: no window to wait out.
    let long_ago = |bench: &Bench| bench.rec.reset_window_us.store(0, Ordering::SeqCst);
    let after = bench();
    let rig = connect_watched(&after.rec);
    long_ago(&after);
    push_reply(&rig.base, &[b"ok\r\n"]);
    send(&rig, "G1 X1", None).unwrap();
    poll(&rig, BANNER);
    wait_until("the restart", || {
        count(&read_records(&after.folder), UNASKED) == 1
    });
    assert!(read_records(&after.folder)[0].contains("last line sent: G1 X1"));

    // Read by the next send's drain, and split across two reads.
    let between = bench();
    let rig = connect_watched(&between.rec);
    long_ago(&between);
    rig.base.push_script(vec![
        ScriptStep::Data(b"\r\nGr"),
        ScriptStep::Data(b"bl 1.1h ['$' for help]\r\n"),
    ]);
    push_reply(&rig.base, &[b"ok\r\n"]);
    let sent = send(&rig, "G1 X2", None).unwrap();
    assert_eq!(sent.responses, vec!["ok"], "the drain had eaten the banner");
    wait_until("the restart", || {
        count(&read_records(&between.folder), UNASKED) == 1
    });
}

#[test]
fn an_expected_banner_is_not_a_restart() {
    let settle = |bench: &Bench| {
        thread::sleep(Duration::from_millis(500)); // many writer ticks
        bench.records()
    };
    let bench = bench();
    // The connect's own banners, before the app is told.
    let rig = connect_watched(&bench.rec);
    assert!(settle(&bench).is_empty(), "the connect's banners");

    rig.base.push_script(vec![ScriptStep::Data(BANNER)]);
    serial_stop_inner(&rig.inner, &nap);
    send_byte_inner(&rig.inner, cur(&rig.inner), 0x18).unwrap();
    poll(&rig, BANNER);
    push_reply(&rig.base, &[b"ok\r\n"]);
    // Forget the resets above: only `$RST=` can expect the next banner.
    bench.rec.reset_at.store(0, Ordering::SeqCst);
    send(&rig, "$RST=*", None).unwrap();
    poll(&rig, BANNER);
    poll(&rig, b"[MSG:see Grbl 1.1h]\r\n");
    let records = settle(&bench);
    assert_eq!(count(&records, UNASKED), 0, "{records:?}");

    // The same banner long after our last reset is a restart.
    bench.rec.reset_window_us.store(20_000, Ordering::SeqCst);
    thread::sleep(Duration::from_millis(40));
    poll(&rig, BANNER);
    wait_until("the restart", || {
        count(&read_records(&bench.folder), UNASKED) == 1
    });
}

// ── Review fixes: holes in the traffic ─────────────────────────────────────

#[test]
fn a_line_whose_answer_fell_in_the_hole_is_not_called_unanswered() {
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, _knobs) = wrapped(
        &rec,
        vec![ScriptStep::Data(b"ok\r\n"), ScriptStep::Data(IDLE)],
    );
    let probe = |port: &mut Box<dyn SerialPort>| {
        port.write_all(b"?").unwrap();
        port.flush().unwrap();
    };
    // The open and these fill the kept start up to the line in question.
    for _ in 0..HEAD_EVENTS - 2 {
        probe(&mut port);
    }
    port.write_all(b"$H\n").unwrap();
    port.flush().unwrap();
    let mut buf = [0u8; 128];
    assert!(port.read(&mut buf).unwrap() > 0); // its `ok`: not in the start
    assert!(wire(&rec).waiting.is_empty(), "answered, before the wrap");
    for _ in 0..RING_EVENTS {
        probe(&mut port);
    }
    assert!(port.read(&mut buf).unwrap() > 0); // Idle
    assert!(rec.snapshot().gap_before.is_some(), "there is a hole");
    assert_eq!(wire(&rec).frozen_line(), None);
}

/// Run `work` while this thread holds the ring, so a handle that waits for it
/// fails the test instead of hanging it.
fn while_ring_busy<T: Send + 'static>(
    rec: &Recorder,
    work: impl FnOnce() -> T + Send + 'static,
) -> T {
    let busy = rec.ring.lock().unwrap();
    let (done, finished) = mpsc::channel();
    thread::spawn(move || {
        let _ = done.send(work());
    });
    let out = finished
        .recv_timeout(DEADLINE)
        .expect("a handle waited for the ring");
    drop(busy);
    out
}

#[test]
fn a_reply_lost_to_a_busy_ring_leaves_no_line_waiting() {
    let mut script = vec![ScriptStep::Data(b"ok\r\n")];
    script.extend((0..9).map(|_| ScriptStep::Data(b"[MSG:x]\r\n")));
    script.push(ScriptStep::Data(IDLE));
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, _knobs) = wrapped(&rec, script);
    let mut buf = [0u8; 128];
    port.write_all(b"G1 X1\n").unwrap();
    port.flush().unwrap();
    let mut port = while_ring_busy(&rec, move || {
        let mut buf = [0u8; 128];
        for _ in 0..10 {
            assert!(port.read(&mut buf).unwrap() > 0);
        }
        port
    });
    assert!(port.read(&mut buf).unwrap() > 0);
    assert!(rec.dropped.load(Ordering::SeqCst) > 0, "the ok was dropped");
    assert_eq!(wire(&rec).frozen_line(), None);

    // Dropped as the handle closed, with nothing after it.
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, _knobs) = wrapped(
        &rec,
        vec![ScriptStep::Data(IDLE), ScriptStep::Data(b"ok\r\n")],
    );
    port.write_all(b"G1 X1\n").unwrap();
    port.flush().unwrap();
    assert!(port.read(&mut buf).unwrap() > 0);
    assert!(wire(&rec).frozen_line().is_some(), "the control");
    while_ring_busy(&rec, move || {
        let mut buf = [0u8; 128];
        assert!(port.read(&mut buf).unwrap() > 0);
        drop(port);
    });
    assert_eq!(wire(&rec).frozen_line(), None);
}

#[test]
fn two_connections_stay_apart() {
    let (rec, _notes) = Recorder::new(1);
    let mut buf = [0u8; 128];
    let (mut first, _base, _knobs) = wrapped(&rec, vec![ScriptStep::Data(b"<Idle|MPos:1.0")]);
    assert!(first.read(&mut buf).unwrap() > 0);
    drop(first);
    let (mut second, _base, _knobs) = wrapped(&rec, vec![ScriptStep::Data(BANNER)]);
    assert!(second.read(&mut buf).unwrap() > 0);
    let seen = traffic(&rec);
    assert!(
        seen.contains("c1 h0  < <Idle|MPos:1.0  (cut off: the port closed)"),
        "{seen}"
    );
    assert!(
        seen.contains("c2 h0  < Grbl 1.1h ['$' for help]\n"),
        "{seen}"
    );
}

// ── Review fixes: errors, privacy, USB ─────────────────────────────────────

#[test]
fn an_error_keeps_its_words_and_its_code() {
    let (rec, _notes) = Recorder::new(1);
    let (mut port, _base, knobs) = wrapped(&rec, vec![]);
    knobs.fail_in_words.store(true, Ordering::SeqCst);
    assert!(port.write(b"G1 X1\n").is_err());
    knobs.fail_with_code.store(5, Ordering::SeqCst);
    assert!(port.write(b"G1 X2\n").is_err());
    port.flush().unwrap();
    let seen = traffic(&rec);
    assert!(seen.contains("FAILED (Other, errno 2 then)"), "{seen}");
    assert!(seen.contains("error: I/O error"), "{seen}");
    assert!(seen.contains("os error 5"), "{seen}");
}

#[test]
fn typed_lines_are_cut_and_kerfs_are_whole() {
    let replies: [&'static [u8]; 6] = [
        b"$74=HomeNet\r\n",
        b"$Sta/SSID=HomeNet\r\n",
        b"[MSG:Mode=STA:SSID=HomeNet:Status=Connected]\r\n",
        b"[VER:1.1h.20190825:MyShop]\r\n",
        b"$110=5000.000\r\n",
        b"$N0=G54\r\n",
    ];
    let kerfs = [
        "$H",
        "$$",
        "$X",
        "$I",
        "$J=G21 G91 X10.000 F1000",
        "$32=1",
        "$130=300.000",
        "G92 X0 Y0",
        "G92.1",
        "M3 S100",
        "G4 P0.5",
        "M5",
        "G1 X10 Y5 S200",
        "$RST=*",
    ];
    // A comment is free text: the code is kept, the comment is not.
    let commented = [
        ("M5 ; hunter3", "M5"),
        ("G0 X1 (hunter4)", "G0 X1"),
        ("$H ; hunter5", "$H"),
        ("M5 (a) hunter6", "<M..., 14 characters, not kept>"),
    ];
    let typed = [
        "$Sta/Password=hunter2",
        "$75=12345678",
        "[ESP101]hunter2",
        "[ESP101]pw X98765",
        "$I=MyShop",
        "hunter2",
        "$140=99 hunter2",
    ];
    let bench = bench();
    let script = replies.iter().map(|r| ScriptStep::Data(r)).collect();
    let (mut port, _base, _knobs) = wrapped(&bench.rec, script);
    let commented_lines = commented.iter().map(|(line, _)| line);
    for line in kerfs.iter().chain(commented_lines).chain(&typed) {
        port.write_all(format!("{line}\n").as_bytes()).unwrap();
        port.flush().unwrap();
    }
    let mut buf = [0u8; 128];
    for _ in replies {
        assert!(port.read(&mut buf).unwrap() > 0);
    }
    note_status(Some(&bench.rec), &Err("Read error: x".into()));
    let record = bench.records().remove(0);
    for line in kerfs {
        assert!(record.contains(&format!("{line}\\n")), "{line}: {record}");
    }
    for (line, kept) in commented {
        let sent = format!(">  {kept}\\n");
        assert!(record.contains(&sent), "{line}: {record}");
    }
    // "98765" would come through the summary's last commanded target.
    for secret in ["hunter", "98765", "12345678", "MyShop", "HomeNet"] {
        assert!(!record.contains(secret), "{secret} is in: {record}");
    }
    assert!(
        record.contains("<$S..., 21 characters, not kept>"),
        "{record}"
    );
    assert!(record.contains("<$75..., 12 characters, not kept>"));
    assert!(record.contains("last line sent: <$140..., 15 characters, not kept>"));
    assert!(record.contains("[VER:1.1h.20190825:<6 characters, not kept>]"));
    assert!(record.contains("$110=5000.000") && record.contains("$N0=G54"));
}

#[test]
fn a_reply_keeps_its_text_only_if_its_shape_is_known() {
    for line in [
        "ok",
        "error:9",
        "ALARM:1",
        "<Idle|MPos:0.000,0.000,0.000|Bf:15,128|FS:0,0>",
        "<Hold:0|WPos:22.225,-22.225,0.000|Bf:126,65535|FS:0,0|Ov:100,100,100|A:SF>",
        "<Idle|MPos:1.0",
        "Grbl 1.1f ['$' for help]",
        "[VER:1.1f.20220810:]",
        "[OPT:VHL,127,65536]",
        "[GC:G0 G54 G17 G21 G90 G94 M5 M9 T0 F0 S0]",
        "[MSG:Caution: Unlocked]",
        "[MSG:Using cpu_map...esp32-s3]",
        "[G54:0.000,0.000,0.000]",
        "[PRB:0.000,0.000,0.000:0]",
        "$110=5000.000",
    ] {
        assert_eq!(reply_as_kept(line), line);
    }
    for (line, kept) in [
        (
            "[MSG:Connecting to HomeNet]",
            "<[MSG:Connecting..., 27 characters, not kept>",
        ),
        ("[MSG:HomeNet]", "<[MSG:..., 13 characters, not kept>"),
        // A line that lost its start, and one that is a single word.
        ("ord=hunter2", "<ord..., 11 characters, not kept>"),
        ("hunter2", "<..., 7 characters, not kept>"),
        ("error:hunter2", "<error..., 13 characters, not kept>"),
        (
            "<Idle|SD:12.5,part.gcode>",
            "<<Idle..., 25 characters, not kept>",
        ),
        (
            "Grbl HomeNet ['$' for help]",
            "<Grbl..., 27 characters, not kept>",
        ),
    ] {
        assert_eq!(reply_as_kept(line), kept);
    }
}

static LOOKUPS: AtomicUsize = AtomicUsize::new(0);
static LOOKUP_HELD: AtomicBool = AtomicBool::new(false);

fn slow_ids(_: &str) -> Option<(u16, u16)> {
    LOOKUPS.fetch_add(1, Ordering::SeqCst);
    let began = Instant::now();
    while LOOKUP_HELD.load(Ordering::SeqCst) && began.elapsed() < HOLD {
        thread::sleep(Duration::from_millis(2));
    }
    Some((0x1a86, 0x7523))
}

#[test]
fn usb_ids_are_looked_up_after_the_connect_and_off_the_writer() {
    let (rec, notes) = Recorder::new(NOTE_CAPACITY);
    let folder = temporary_folder();
    spawn_writer(&rec, notes, folder.clone(), quick(), slow_ids).unwrap();
    let bench = Bench { rec, folder };
    let rec = Some(&bench.rec);
    LOOKUP_HELD.store(true, Ordering::SeqCst);
    let watch = watch(rec, Op::Connect, || "fake".into());
    bench.settle();
    thread::sleep(Duration::from_millis(500)); // time for a lookup to show
    assert_eq!(LOOKUPS.load(Ordering::SeqCst), 0, "not while it connects");
    watch.connected(&Ok(ConnectOutcome {
        banner: "Grbl 1.1h".into(),
        conn_id: 1,
    }));
    wait_until("the lookup", || LOOKUPS.load(Ordering::SeqCst) == 1);
    // The writer goes on while the lookup does not return.
    note_send(rec, true, PHASE_ACTIVE, &Err(stall()));
    assert_eq!(bench.records().len(), 1);
    let posted = bench.rec.hooks.posted.load(Ordering::SeqCst);
    LOOKUP_HELD.store(false, Ordering::SeqCst);
    wait_until("the ids", || {
        bench.rec.hooks.posted.load(Ordering::SeqCst) > posted
    });
    note_status(rec, &Err("Read error: x".into()));
    let records = bench.records();
    assert_eq!(
        count(&records, "Port: fake  USB 1a86:7523"),
        1,
        "{records:?}"
    );
}

#[cfg(unix)]
#[test]
fn linux_ids_come_from_sysfs() {
    let root = temporary_folder();
    let device = root.join("devices/usb1/1-1");
    let tty = device.join("1-1:1.0/ttyUSB9");
    std::fs::create_dir_all(&tty).unwrap();
    std::fs::create_dir_all(root.join("class/ttyUSB9")).unwrap();
    std::fs::write(device.join("idVendor"), "1a86\n").unwrap();
    std::fs::write(device.join("idProduct"), "7523\n").unwrap();
    std::os::unix::fs::symlink(&tty, root.join("class/ttyUSB9/device")).unwrap();
    let ids = |port: &str| sysfs_usb_ids(&root.join("class"), port);
    assert_eq!(ids("/dev/ttyUSB9"), Some((0x1a86, 0x7523)));
    assert_eq!(ids("/dev/ttyS0"), None);
    std::fs::remove_dir_all(&root).unwrap();
}

// ── The real wrappers ──────────────────────────────────────────────────────

/// The seven commands as the app calls them, with the app's recorder set.
/// (Set once for the whole test binary: nothing else here reads it.)
#[test]
fn the_real_wrappers_report() {
    use crate::commands::serial::{
        serial_connect, serial_disconnect, serial_get_status, serial_job_begin, serial_send,
        serial_stop, serial_stream_job, SerialState,
    };
    use tauri::Manager;

    let bench = bench_with(Timing {
        stuck: Duration::from_millis(400),
        ..quick()
    });
    assert!(RECORDER.set(bench.rec.clone()).is_ok());
    let runtime = tokio::runtime::Builder::new_multi_thread().build().unwrap();
    let app = tauri::test::mock_builder()
        .manage(SerialState::default())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let inner = app.state::<SerialState>().0.clone();
    let written = |words: &str| {
        wait_until(words, || count(&read_records(&bench.folder), words) >= 1);
    };

    let port = "/dev/kerf-no-such-port".to_string();
    let failed = runtime.block_on(serial_connect(app.state(), port, 115200));
    assert!(failed.is_err());
    written("Why: Connect failed");
    written("Port: /dev/kerf-no-such-port");
    written("open FAILED");

    let (base, knobs) = connect_into(&inner, global());
    ended_connect(global(), cur(&inner), "Grbl 1.1h");

    let job = runtime.block_on(serial_job_begin(app.state())).unwrap();
    push_reply(&base, &[BANNER]);
    let line = serial_send(app.state(), "G1 X1".into(), Some(job), cur(&inner), None);
    runtime.block_on(line).unwrap();
    written("a job line was answered by the reset banner");
    serial_job_end_inner(&inner, job).unwrap();

    base.push_script(vec![ScriptStep::Error("boom".into())]);
    let status = runtime.block_on(serial_get_status(app.state(), cur(&inner)));
    assert!(status.is_err(), "{status:?}");
    written("Why: the port failed: Read error: boom");

    let job = runtime.block_on(serial_job_begin(app.state())).unwrap();
    base.push_script(vec![ScriptStep::Timeout, ScriptStep::Data(BANNER)]);
    let events = tauri::ipc::Channel::new(|_| Ok(()));
    let stream = serial_stream_job(app.state(), "G1 X1\n".into(), job, true, events);
    assert_eq!(runtime.block_on(stream).as_deref(), Ok("aborted"));
    written("reset without being asked: aborted");

    base.fail_writes_after(HandleRole::Realtime, 0);
    let stop = runtime.block_on(serial_stop(app.state()));
    assert!(matches!(stop, Ok(StopResult::SubmissionFailed { .. })));
    written("Why: STOP could not be sent");

    knobs.hold_close.store(true, Ordering::SeqCst);
    let folder = bench.folder.clone();
    let release = knobs.clone();
    let releaser = thread::spawn(move || {
        wait_until("the stuck disconnect", || {
            count(&read_records(&folder), "Why: Disconnect was still running") >= 1
        });
        release.hold_close.store(false, Ordering::SeqCst);
    });
    runtime
        .block_on(serial_disconnect(app.state(), None))
        .unwrap();
    releaser.join().unwrap();
    written("Later: Disconnect ended after");
    written("job begun");
}
