//! Closing the window, and the last resort when Kerf exits.
//!
//! While the page says there is a reason to ask (a job is running), a close is
//! held and the page puts up a question. Native decides, not the page, so a
//! page that has crashed, hung or covered its question cannot keep the window:
//! a press that comes `UNANSWERED` after a question nobody showed closes it.
//!
//! With no reason to ask, closing does what it always did.
//!
//! Quit in the macOS menu is one more press on the close button.
//!
//! Whatever way Kerf ends, `RunEvent::Exit` stops the machine once if something
//! Kerf sent may still be going, and sends nothing otherwise.

use std::sync::atomic::Ordering;
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::menu::MenuEvent;
#[cfg(any(target_os = "macos", test))]
use tauri::menu::{Menu, MenuItem, MenuItemKind, Submenu};
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, Runtime, State, WebviewWindow, Window, WindowEvent,
};

use super::serial::{self, SerialInner, SerialState};

/// The page listens for this and shows the question.
const CLOSE_REQUESTED: &str = "kerf-close-requested";

/// How long the page has to show the question. A press before that is the
/// second half of a double press; one after it closes.
const UNANSWERED: Duration = Duration::from_secs(3);

/// The longest the exit waits for its stop: a little more than a stop takes on
/// a port that still drains (up to about 7 s).
const EXIT_LIMIT: Duration = Duration::from_secs(8);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Answer {
    Allow,
    Ask,
    Ignore,
}

/// `waiting_for` is how long the oldest question the page has not shown yet
/// has waited, or `None` when there is none.
fn decide(armed: bool, waiting_for: Option<Duration>) -> Answer {
    match waiting_for {
        _ if !armed => Answer::Allow,
        None => Answer::Ask,
        Some(waited) if waited < UNANSWERED => Answer::Ignore,
        Some(_) => Answer::Allow,
    }
}

#[derive(Default)]
struct Guard {
    armed: bool,
    asked_at: Option<Instant>,
    /// Of the last `close_guard_set` that counted.
    seq: u64,
}

#[derive(Default)]
pub struct CloseGuard(Mutex<Guard>);

impl CloseGuard {
    /// A poisoned lock must not hold the window.
    fn lock(&self) -> MutexGuard<'_, Guard> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Two of these can arrive in the wrong order, so an older one is ignored.
    fn set(&self, armed: bool, seq: u64) {
        let mut guard = self.lock();
        if seq <= guard.seq {
            return;
        }
        guard.seq = seq;
        guard.armed = armed;
        if !armed {
            // The next job's first press must not be measured from this one's.
            guard.asked_at = None;
        }
    }

    fn shown(&self) {
        self.lock().asked_at = None;
    }

    fn disarm(&self) {
        let mut guard = self.lock();
        guard.armed = false;
        guard.asked_at = None;
    }

    /// True to hold the close. `ask` puts the question to the page, and is
    /// false when it could not: nobody will answer, so the window may close.
    fn hold(&self, now: Instant, ask: impl FnOnce() -> bool) -> bool {
        {
            let mut guard = self.lock();
            let waiting_for = guard.asked_at.map(|at| now.saturating_duration_since(at));
            match decide(guard.armed, waiting_for) {
                Answer::Allow => return false,
                Answer::Ignore => return true,
                Answer::Ask => guard.asked_at = Some(now),
            }
        }
        // Without the lock: this calls into the window and the page.
        let asked = ask();
        if !asked {
            self.shown();
        }
        asked
    }
}

/// The builder's window handler.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        let guard = window.state::<CloseGuard>();
        let held = guard.hold(Instant::now(), || {
            // A hidden page does not paint, so its question could not show.
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            window.emit(CLOSE_REQUESTED, ()).is_ok()
        });
        if held {
            api.prevent_close();
        }
    }
}

/// The page's word on whether closing needs a question.
#[tauri::command]
pub fn close_guard_set(guard: State<'_, CloseGuard>, armed: bool, seq: u64) {
    guard.set(armed, seq);
}

/// The question is on screen and can be answered.
#[tauri::command]
pub fn close_question_shown(guard: State<'_, CloseGuard>) {
    guard.shown();
}

/// The person has answered, or there was nothing to ask.
#[tauri::command]
pub fn close_window_now<R: Runtime>(
    window: WebviewWindow<R>,
    guard: State<'_, CloseGuard>,
) -> Result<(), String> {
    // First, so that a failure below still leaves a window that closes.
    guard.disarm();
    window.destroy().map_err(|e| e.to_string())
}

/// Kerf's own Quit item on macOS. The stock one sends `terminate:`, which no
/// handler can refuse.
const QUIT_ID: &str = "kerf-quit";

/// The builder's menu handler.
pub fn on_menu_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    on_quit(app, &event, |app| app.exit(0));
}

/// `close` raises the `CloseRequested` that the red button raises, so
/// `on_window_event` decides. With no window to close there is nobody to ask,
/// and `end` ends Kerf. It is `exit`, which asks the event loop to end, and that
/// reaches `RunEvent::Exit` and its stop. Were the loop gone, Tauri would end
/// the process with no such event and no stop; this is called from that loop.
/// The mock runtime cannot run `exit`, so the tests hand in their own `end`.
fn on_quit<R: Runtime>(app: &AppHandle<R>, event: &MenuEvent, end: impl FnOnce(&AppHandle<R>)) {
    if event.id != QUIT_ID {
        return;
    }
    let closing = app
        .get_webview_window("main")
        .is_some_and(|window| window.close().is_ok());
    if !closing {
        end(app);
    }
}

/// The menu Tauri gives macOS by default, with Kerf's Quit where the stock one
/// was. The tests build it too, so that Linux compiles it.
#[cfg(any(target_os = "macos", test))]
pub fn app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    // On macOS the first submenu is the one named after the app.
    let items = menu.items()?;
    let swapped = match items.first().and_then(MenuItemKind::as_submenu) {
        Some(first) => swap_quit(first)?,
        None => false,
    };
    if !swapped {
        eprintln!("[menu] no stock Quit item: Cmd+Q will not ask");
    }
    Ok(menu)
}

/// Kerf's item takes the stock one's words and place. False when `submenu` has
/// no stock Quit, and then nothing is changed.
#[cfg(any(target_os = "macos", test))]
fn swap_quit<R: Runtime>(submenu: &Submenu<R>) -> tauri::Result<bool> {
    for (at, item) in submenu.items()?.iter().enumerate() {
        let Some(stock) = item.as_predefined_menuitem() else {
            continue;
        };
        // A predefined item does not say what kind it is; its words do.
        let words = stock.text()?;
        if !words.starts_with("Quit") {
            continue;
        }
        let app = submenu.app_handle();
        let ours = MenuItem::with_id(app, QUIT_ID, words, true, Some("CmdOrCtrl+Q"))?;
        submenu.remove(stock)?;
        submenu.insert(&ours, at)?;
        return Ok(true);
    }
    Ok(false)
}

/// What `App::run` calls for every event.
pub fn on_run_event<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    if let RunEvent::Exit = event {
        stop_at_exit(&app.state::<SerialState>().0);
    }
}

/// The stop runs on a thread of its own, because a flush on a port that no
/// longer drains never returns, and Kerf must still end. That thread owns the
/// stop's one claim, so leaving it behind sends nothing more. An exit with
/// nothing to stop starts no thread and waits for nothing.
///
/// The stop's result is not used: one that joined another stop can carry an
/// earlier stop's "confirmed".
fn stop_at_exit(inner: &Arc<SerialInner>) {
    if nothing_to_stop(inner) {
        return;
    }
    let (done, ended) = channel();
    let inner = Arc::clone(inner);
    let started = std::thread::Builder::new()
        .name("exit-stop".into())
        .spawn(move || {
            let _ = serial::serial_stop_if_unsettled(&inner, &std::thread::sleep);
            let _ = done.send(());
        });
    if started.is_ok() {
        let _ = ended.recv_timeout(EXIT_LIMIT);
    }
}

/// Never waits. A held `submit` means that something is being written or
/// stopped at this moment, so the stop itself has to look.
fn nothing_to_stop(inner: &SerialInner) -> bool {
    let session = &inner.session;
    let Ok(_submit) = session.submit.try_lock() else {
        return false;
    };
    !session.unsettled() && !session.stop_in_flight.load(Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::serial::{
        cur, serial_connect_inner, serial_get_status_inner, serial_job_begin_inner,
        serial_job_end_inner, serial_send_inner, serial_stop_inner,
    };
    use crate::commands::serial_session::{
        StopResult, PHASE_DISCONNECTED, PHASE_IDLE, PHASE_UNKNOWN,
    };
    use crate::sim::scripted_port::{HandleRole, ScriptStep, ScriptedPort, TraceEvent};
    use serialport::{
        ClearBuffer, DataBits, FlowControl, Parity, Result as PortResult, SerialPort, StopBits,
    };
    use std::cell::RefCell;
    use std::io::{self, Read, Write};
    use std::rc::Rc;
    use std::sync::atomic::AtomicBool;
    use std::thread;
    use tauri::test::MockRuntime;

    // ── C1: the decision ───────────────────────────────────────────────────

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn c1_nothing_to_ask_about_closes() {
        assert_eq!(decide(false, None), Answer::Allow);
        assert_eq!(decide(false, Some(ms(100))), Answer::Allow);
    }

    #[test]
    fn c1_a_quick_second_press_is_ignored_and_a_late_one_closes() {
        assert_eq!(decide(true, None), Answer::Ask, "first press");
        assert_eq!(decide(true, Some(ms(300))), Answer::Ignore, "0.3 s");
        assert_eq!(decide(true, Some(ms(2900))), Answer::Ignore, "2.9 s");
        assert_eq!(decide(true, Some(ms(3000))), Answer::Allow, "3.0 s");
    }

    /// A press `at` ms: (the close was held, the page was asked).
    fn press(guard: &CloseGuard, start: Instant, at: u64) -> (bool, bool) {
        let mut asked = false;
        let held = guard.hold(start + ms(at), || {
            asked = true;
            true
        });
        (held, asked)
    }

    const ASKED: (bool, bool) = (true, true);
    const IGNORED: (bool, bool) = (true, false);
    const CLOSED: (bool, bool) = (false, false);

    #[test]
    fn c1_the_clock_runs_from_the_first_unshown_question() {
        let (guard, start) = (CloseGuard::default(), Instant::now());
        assert_eq!(press(&guard, start, 0), CLOSED, "never armed");
        guard.set(true, 1);
        assert_eq!(press(&guard, start, 0), ASKED);
        assert_eq!(press(&guard, start, 300), IGNORED);
        // The press at 0.3 s did not restart it.
        assert_eq!(press(&guard, start, 2900), IGNORED);
        assert_eq!(press(&guard, start, 3000), CLOSED);
    }

    #[test]
    fn c1_a_shown_question_stops_the_clock() {
        let (guard, start) = (CloseGuard::default(), Instant::now());
        guard.set(true, 1);
        assert_eq!(press(&guard, start, 0), ASKED);
        guard.shown();
        assert_eq!(press(&guard, start, 60_000), ASKED, "asks again");
        assert_eq!(press(&guard, start, 60_300), IGNORED);
    }

    #[test]
    fn c1_a_question_that_cannot_be_put_lets_the_window_close() {
        let (guard, start) = (CloseGuard::default(), Instant::now());
        guard.set(true, 1);
        assert!(!guard.hold(start, || false));
        assert_eq!(press(&guard, start, 100), ASKED, "and leaves no clock");
    }

    #[test]
    fn c1_an_older_word_from_the_page_is_ignored() {
        let (guard, start) = (CloseGuard::default(), Instant::now());
        guard.set(true, 7);
        guard.set(false, 6);
        assert_eq!(press(&guard, start, 0), ASKED);
        guard.set(false, 8);
        guard.set(true, 7);
        assert_eq!(press(&guard, start, 100), CLOSED);
    }

    #[test]
    fn c1_disarming_lets_the_window_close_with_a_question_waiting() {
        let (guard, start) = (CloseGuard::default(), Instant::now());
        guard.set(true, 1);
        assert_eq!(press(&guard, start, 0), ASKED);
        guard.disarm();
        assert_eq!(press(&guard, start, 100), CLOSED);
    }

    // ── C10: a second job ──────────────────────────────────────────────────

    #[test]
    fn c10_a_second_job_asks_whatever_the_first_left_behind() {
        let (guard, start) = (CloseGuard::default(), Instant::now());
        guard.set(true, 1);
        // The first job ends before its question was shown.
        assert_eq!(press(&guard, start, 0), ASKED);
        guard.set(false, 2);
        guard.set(true, 3);
        assert_eq!(press(&guard, start, 60_000), ASKED);
    }

    // ── C9: the exit's one stop ────────────────────────────────────────────

    const BANNER: &[u8] = b"Grbl 1.1h ['$' for help]\r\n";
    const OK: &[u8] = b"ok\r\n";
    const IDLE: &[u8] = b"<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n";
    const RUN: &[u8] = b"<Run|MPos:1.000,0.000,0.000|FS:100,0>\r\n";

    /// The scripted port, with a flush that does not return while `stuck`: a USB
    /// adapter that takes bytes into its buffer and never sends them on.
    struct Clogging {
        port: Box<dyn SerialPort>,
        stuck: Arc<AtomicBool>,
    }

    impl Read for Clogging {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.port.read(buf)
        }
    }

    impl Write for Clogging {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.port.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            while self.stuck.load(Ordering::SeqCst) {
                thread::sleep(ms(5));
            }
            self.port.flush()
        }
    }

    impl SerialPort for Clogging {
        fn name(&self) -> Option<String> {
            self.port.name()
        }
        fn baud_rate(&self) -> PortResult<u32> {
            self.port.baud_rate()
        }
        fn data_bits(&self) -> PortResult<DataBits> {
            self.port.data_bits()
        }
        fn flow_control(&self) -> PortResult<FlowControl> {
            self.port.flow_control()
        }
        fn parity(&self) -> PortResult<Parity> {
            self.port.parity()
        }
        fn stop_bits(&self) -> PortResult<StopBits> {
            self.port.stop_bits()
        }
        fn timeout(&self) -> Duration {
            self.port.timeout()
        }
        fn set_baud_rate(&mut self, rate: u32) -> PortResult<()> {
            self.port.set_baud_rate(rate)
        }
        fn set_data_bits(&mut self, bits: DataBits) -> PortResult<()> {
            self.port.set_data_bits(bits)
        }
        fn set_flow_control(&mut self, flow: FlowControl) -> PortResult<()> {
            self.port.set_flow_control(flow)
        }
        fn set_parity(&mut self, parity: Parity) -> PortResult<()> {
            self.port.set_parity(parity)
        }
        fn set_stop_bits(&mut self, bits: StopBits) -> PortResult<()> {
            self.port.set_stop_bits(bits)
        }
        fn set_timeout(&mut self, timeout: Duration) -> PortResult<()> {
            self.port.set_timeout(timeout)
        }
        fn write_request_to_send(&mut self, level: bool) -> PortResult<()> {
            self.port.write_request_to_send(level)
        }
        fn write_data_terminal_ready(&mut self, level: bool) -> PortResult<()> {
            self.port.write_data_terminal_ready(level)
        }
        fn read_clear_to_send(&mut self) -> PortResult<bool> {
            self.port.read_clear_to_send()
        }
        fn read_data_set_ready(&mut self) -> PortResult<bool> {
            self.port.read_data_set_ready()
        }
        fn read_ring_indicator(&mut self) -> PortResult<bool> {
            self.port.read_ring_indicator()
        }
        fn read_carrier_detect(&mut self) -> PortResult<bool> {
            self.port.read_carrier_detect()
        }
        fn bytes_to_read(&self) -> PortResult<u32> {
            self.port.bytes_to_read()
        }
        fn bytes_to_write(&self) -> PortResult<u32> {
            self.port.bytes_to_write()
        }
        fn clear(&self, buffer: ClearBuffer) -> PortResult<()> {
            self.port.clear(buffer)
        }
        fn try_clone(&self) -> PortResult<Box<dyn SerialPort>> {
            Ok(Box::new(Clogging {
                port: self.port.try_clone()?,
                stuck: self.stuck.clone(),
            }))
        }
        fn set_break(&self) -> PortResult<()> {
            self.port.set_break()
        }
        fn clear_break(&self) -> PortResult<()> {
            self.port.clear_break()
        }
    }

    struct Rig {
        inner: Arc<SerialInner>,
        port: ScriptedPort,
        /// Set it to stop the port draining.
        stuck: Arc<AtomicBool>,
    }

    /// Connected and idle; then the controller answers with `script`, one entry
    /// for each time it is spoken to.
    fn rig(script: &[&'static [u8]]) -> Rig {
        const GAPS: [&str; 4] = ["g0", "g1", "g2", "g3"];
        let port = ScriptedPort::new(vec![ScriptStep::Data(BANNER), ScriptStep::Timeout]);
        let inner = Arc::new(SerialInner::default());
        let stuck = Arc::new(AtomicBool::new(false));
        let opened = Clogging {
            port: Box::new(port.clone_with_role(HandleRole::Writer)),
            stuck: stuck.clone(),
        };
        serial_connect_inner(&inner, "p", 115200, &|_| {}, &move |_, _| {
            opened.try_clone()
        })
        .unwrap();
        for (gap, answer) in GAPS.into_iter().zip(script.iter().copied()) {
            // An answer behind a gap is not there before it is asked for.
            port.push_script(vec![
                ScriptStep::HoldUntilRelease { id: gap },
                ScriptStep::Data(answer),
            ]);
            port.release_hold(gap);
        }
        Rig { inner, port, stuck }
    }

    fn send(r: &Rig, line: &str, job: Option<u64>) {
        serial_send_inner(&r.inner, line, job, cur(&r.inner), None).unwrap();
    }

    fn poll(r: &Rig) {
        serial_get_status_inner(&r.inner, cur(&r.inner)).unwrap();
    }

    /// One job line written and answered, and the job ended.
    fn after_a_job(script: &[&'static [u8]]) -> Rig {
        let r = rig(script);
        r.inner.session.state_no_homing();
        let job = serial_job_begin_inner(&r.inner).unwrap();
        send(&r, "G1 X1 F100", Some(job));
        serial_job_end_inner(&r.inner, job).unwrap();
        assert_eq!(r.inner.session.phase.load(Ordering::SeqCst), PHASE_IDLE);
        r
    }

    fn writes(r: &Rig) -> Vec<Vec<u8>> {
        r.port
            .trace()
            .into_iter()
            .filter_map(|e| match e {
                TraceEvent::Write { data, .. } => Some(data),
                _ => None,
            })
            .collect()
    }

    /// One run event, through the real handler.
    fn run(inner: &Arc<SerialInner>, event: RunEvent) {
        let app = tauri::test::mock_builder()
            .manage(SerialState(inner.clone()))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        on_run_event(app.handle(), &event);
    }

    /// What one run event wrote to the port.
    fn written_by(r: &Rig, event: RunEvent) -> Vec<Vec<u8>> {
        let before = writes(r).len();
        run(&r.inner, event);
        writes(r).split_off(before)
    }

    /// True once `check` holds, false after `limit`.
    fn within(limit: Duration, check: impl Fn() -> bool) -> bool {
        let end = Instant::now() + limit;
        while !check() {
            if Instant::now() > end {
                return false;
            }
            thread::sleep(ms(1));
        }
        true
    }

    /// Set once the stop under test has reached `point`.
    fn reached(r: &Rig, point: &'static str) -> Arc<AtomicBool> {
        let seen = Arc::new(AtomicBool::new(false));
        let mark = seen.clone();
        *r.inner.session.test_hook.lock().unwrap() = Some(Arc::new(move |p: &str| {
            if p == point {
                mark.store(true, Ordering::SeqCst);
            }
        }));
        seen
    }

    fn assert_exit(r: &Rig, resets: usize, what: &str) {
        let want = vec![vec![0x18u8]; resets];
        assert_eq!(written_by(r, RunEvent::Exit), want, "{what}");
        let none: Vec<Vec<u8>> = Vec::new();
        assert_eq!(written_by(r, RunEvent::Exit), none, "{what}: a second exit");
    }

    #[test]
    fn c9_exit_stops_an_active_job_once() {
        let r = rig(&[BANNER]);
        serial_job_begin_inner(&r.inner).unwrap();
        assert_exit(&r, 1, "Active");
    }

    #[test]
    fn c9_exit_stops_a_cut_that_outlasted_its_job() {
        let r = after_a_job(&[OK, RUN, BANNER]);
        poll(&r);
        assert_exit(&r, 1, "job ended, last report Run");
    }

    #[test]
    fn c9_exit_stops_a_move_and_a_laser_left_on() {
        let r = rig(&[OK, BANNER]);
        send(&r, "G91 G0 X1", None);
        assert_exit(&r, 1, "a move not seen to end");

        let r = rig(&[OK, BANNER]);
        send(&r, "M3 S10", None);
        assert_exit(&r, 1, "M3 and no M5");
    }

    #[test]
    fn c9_exit_sends_nothing_when_nothing_is_going() {
        assert_exit(&rig(&[]), 0, "connected and idle");

        let r = after_a_job(&[OK, IDLE]);
        poll(&r);
        assert_exit(&r, 0, "after an observed Idle");

        let r = rig(&[OK, OK]);
        send(&r, "M3 S10", None);
        send(&r, "M5", None);
        assert_exit(&r, 0, "after M5");

        for phase in [PHASE_UNKNOWN, PHASE_DISCONNECTED] {
            let r = rig(&[OK]);
            send(&r, "G91 G0 X1", None);
            r.inner.session.phase.store(phase, Ordering::SeqCst);
            assert_exit(&r, 0, &format!("phase {phase}"));
        }
    }

    #[test]
    fn c9_exit_sends_nothing_after_a_stop_confirmed_or_not() {
        let stop = |r: &Rig| serial_stop_inner(&r.inner, &std::thread::sleep);

        let r = after_a_job(&[OK, BANNER]);
        let res = stop(&r);
        assert!(matches!(res, StopResult::Confirmed { .. }), "{res:?}");
        assert_exit(&r, 0, "after a confirmed stop");

        let r = after_a_job(&[OK]);
        let res = stop(&r);
        assert!(
            matches!(res, StopResult::SubmittedUnconfirmed { .. }),
            "{res:?}"
        );
        assert_exit(&r, 0, "after an unconfirmed stop");
    }

    #[test]
    fn c9_an_exit_on_a_port_that_no_longer_drains_still_ends() {
        let r = rig(&[BANNER]);
        serial_job_begin_inner(&r.inner).unwrap();
        let before = writes(&r).len();
        r.stuck.store(true, Ordering::SeqCst);

        let (done, ended) = channel();
        let inner = r.inner.clone();
        thread::spawn(move || {
            run(&inner, RunEvent::Exit);
            let _ = done.send(());
        });
        // The limit is 8 s; the rest is for a slow computer.
        let left = ended.recv_timeout(Duration::from_secs(13));
        let sent = writes(&r).split_off(before);
        // Before the assertions, so that nothing is left hanging.
        r.stuck.store(false, Ordering::SeqCst);
        assert!(left.is_ok(), "the exit never came back");
        assert_eq!(sent, vec![vec![0x18u8]], "the reset had gone out");

        let session = &r.inner.session;
        assert!(within(Duration::from_secs(10), || {
            !session.stop_in_flight.load(Ordering::SeqCst)
        }));
        assert_eq!(writes(&r).len(), before + 1, "and no second one follows");
    }

    #[test]
    fn c9_an_exit_with_nothing_to_stop_starts_no_stop() {
        let r = rig(&[]);
        let started = reached(&r, "exit_stop_before_submit");
        run(&r.inner, RunEvent::Exit);
        assert!(!started.load(Ordering::SeqCst), "idle");
        serial_job_begin_inner(&r.inner).unwrap();
        run(&r.inner, RunEvent::Exit);
        assert!(started.load(Ordering::SeqCst), "control: a job");
    }

    /// A line is on its way out as Kerf exits: what it leaves going decides.
    #[test]
    fn c9_an_exit_beside_a_write_waits_to_see_what_it_was() {
        for moves in [true, false] {
            let r = rig(&[BANNER]);
            let before = writes(&r).len();
            let looking = reached(&r, "exit_stop_before_submit");
            let submit = r.inner.session.submit.lock().unwrap();
            let inner = r.inner.clone();
            let exit = thread::spawn(move || run(&inner, RunEvent::Exit));
            let looked = within(Duration::from_secs(5), || looking.load(Ordering::SeqCst));
            r.inner.session.trust().moving = moves;
            drop(submit);
            exit.join().unwrap();
            assert!(looked, "moves={moves}");
            assert_eq!(writes(&r).len() - before, usize::from(moves));
        }
    }

    #[test]
    fn c9_an_exit_waits_for_a_stop_already_going() {
        let r = rig(&[]);
        r.port.push_script(vec![
            ScriptStep::HoldUntilRelease { id: "late" },
            ScriptStep::Data(BANNER),
        ]);
        serial_job_begin_inner(&r.inner).unwrap();
        let before = writes(&r).len();
        let inner = r.inner.clone();
        let person = thread::spawn(move || serial_stop_inner(&inner, &thread::sleep));
        assert!(within(Duration::from_secs(5), || writes(&r).len() > before));

        let joining = reached(&r, "stop_joining");
        let inner = r.inner.clone();
        let exit = thread::spawn(move || {
            run(&inner, RunEvent::Exit);
            inner.session.stop_in_flight.load(Ordering::SeqCst)
        });
        let joined = within(Duration::from_secs(2), || joining.load(Ordering::SeqCst));
        r.port.release_hold("late");
        let still_going = exit.join().unwrap();
        person.join().unwrap();
        assert!(joined && !still_going, "the exit left a stop behind");
        assert_eq!(writes(&r).len(), before + 1, "one reset in all");
    }

    #[test]
    fn c9_only_the_exit_event_stops() {
        let r = rig(&[BANNER]);
        serial_job_begin_inner(&r.inner).unwrap();
        let none: Vec<Vec<u8>> = Vec::new();
        assert_eq!(written_by(&r, RunEvent::Ready), none);
        assert_eq!(written_by(&r, RunEvent::MainEventsCleared), none);
    }

    // ── B3b: Quit in the macOS menu ────────────────────────────────────────

    fn quit_app() -> tauri::App<MockRuntime> {
        tauri::test::mock_builder()
            .manage(CloseGuard::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app")
    }

    fn chosen(id: &str) -> MenuEvent {
        MenuEvent { id: id.into() }
    }

    /// Quit chosen once in a running app with a main window: what came of it.
    fn quit_in_a_running_app(armed: bool) -> Vec<&'static str> {
        let app = quit_app();
        app.state::<CloseGuard>().set(armed, 1);
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("main window");
        let seen = Rc::new(RefCell::new(Vec::new()));
        let log = seen.clone();
        let (mut rounds, mut ending) = (0, false);
        app.run(move |app, event| match event {
            RunEvent::Ready => on_quit(app, &chosen(QUIT_ID), |_| log.borrow_mut().push("ended")),
            RunEvent::WindowEvent { event, .. } => {
                if let WindowEvent::CloseRequested { .. } = event {
                    log.borrow_mut().push("asked to close");
                    let window = app.get_webview_window("main").expect("main window");
                    on_window_event(&window.as_ref().window(), &event);
                }
            }
            RunEvent::ExitRequested { .. } => log.borrow_mut().push("exit"),
            // Reached after a close request only if the window is still there.
            RunEvent::MainEventsCleared if !ending => {
                rounds += 1;
                let asked = log.borrow().contains(&"asked to close");
                if asked || rounds > 3 {
                    ending = true;
                    log.borrow_mut().push("window stayed");
                    let window = app.get_webview_window("main").expect("main window");
                    window.destroy().expect("destroy");
                }
            }
            _ => {}
        });
        seen.take()
    }

    #[test]
    fn b3b_quit_during_a_job_is_held_like_the_red_button() {
        let want = ["asked to close", "window stayed", "exit"];
        assert_eq!(quit_in_a_running_app(true), want);
    }

    #[test]
    fn b3b_quit_with_nothing_to_ask_closes_the_window_and_exits() {
        assert_eq!(quit_in_a_running_app(false), ["asked to close", "exit"]);
    }

    /// How often `end` was called for `id` in an app with no window.
    fn ends_with_no_window(id: &str) -> u32 {
        let app = quit_app();
        let mut ended = 0;
        on_quit(app.handle(), &chosen(id), |_| ended += 1);
        ended
    }

    #[test]
    fn b3b_quit_with_no_window_ends_kerf() {
        assert_eq!(ends_with_no_window(QUIT_ID), 1);
    }

    #[test]
    fn b3b_another_menu_item_does_not_end_kerf() {
        assert_eq!(ends_with_no_window("something-else"), 0);
    }

    /// The line only a Mac compiles, and the one that sends Quit here.
    #[test]
    fn b3b_lib_rs_wires_the_menu() {
        let lib = include_str!("../lib.rs");
        for line in [
            "\n        .on_menu_event(window_close::on_menu_event)\n",
            "\n    #[cfg(target_os = \"macos\")]\n    let builder = builder.menu(window_close::app_menu);\n",
        ] {
            assert_eq!(lib.matches(line).count(), 1, "{line}");
        }
    }

    /// AppKit builds menus on the main thread only, which a test is not on.
    #[cfg(not(target_os = "macos"))]
    mod menus {
        use super::*;
        use tauri::menu::PredefinedMenuItem;

        /// Each item's id and words.
        fn listed(submenu: &Submenu<MockRuntime>) -> Vec<(String, String)> {
            let items = submenu.items().expect("items");
            items
                .iter()
                .map(|item| {
                    let words = match item {
                        MenuItemKind::MenuItem(i) => i.text(),
                        MenuItemKind::Predefined(i) => i.text(),
                        _ => unreachable!("only plain items here"),
                    };
                    (item.id().0.clone(), words.expect("text"))
                })
                .collect()
        }

        #[test]
        fn b3b_only_the_quit_item_is_swapped_and_in_its_place() {
            let app = quit_app();
            let about = PredefinedMenuItem::about(&app, Some("About Kerf"), None).unwrap();
            let line = PredefinedMenuItem::separator(&app).unwrap();
            let hide = PredefinedMenuItem::hide(&app, Some("Hide Kerf")).unwrap();
            let quit = PredefinedMenuItem::quit(&app, Some("Quit Kerf")).unwrap();
            let after = MenuItem::with_id(&app, "after", "After", true, None::<&str>).unwrap();
            let items: &[&dyn tauri::menu::IsMenuItem<MockRuntime>] =
                &[&about, &line, &hide, &quit, &after];
            let menu = Submenu::with_items(&app, "Kerf", true, items).unwrap();
            let mut want = listed(&menu);
            want[3] = (QUIT_ID.into(), "Quit Kerf".into());

            assert!(swap_quit(&menu).unwrap());
            assert_eq!(listed(&menu), want);
            assert!(!swap_quit(&menu).unwrap(), "no stock Quit left");
            assert_eq!(listed(&menu), want);
        }

        /// Off macOS the first submenu of the stock menu has no Quit.
        #[test]
        fn b3b_the_stock_menu_stands_when_there_is_no_quit_to_swap() {
            let app = quit_app();
            let texts = |menu: Menu<MockRuntime>| -> Vec<Vec<String>> {
                let items = menu.items().expect("items");
                items
                    .iter()
                    .map(|item| listed(item.as_submenu().expect("submenu")))
                    .map(|rows| rows.into_iter().map(|(_, text)| text).collect())
                    .collect()
            };
            let ours = texts(app_menu(app.handle()).unwrap());
            assert_eq!(ours, texts(Menu::default(app.handle()).unwrap()));
        }
    }
}
