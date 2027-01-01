//! Keeps the whole window on the screen. STOP sits at the right-hand edge, so a
//! window wider than the screen hides it.
//!
//! At launch the window goes back to its last size and place. If that no longer
//! fits, or that screen is gone, it is made to fit the screen it opens on.
//!
//! Everything here is in points (logical pixels): on macOS those are the only
//! units shared by screens of different density.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::Duration;

use tauri::{App, LogicalPosition, LogicalSize, Manager, Monitor, WebviewWindow, WindowEvent};

const PLACE_FILE: &str = "window-place.txt";
/// How long the window must be left alone before its place is written.
const SETTLE: Duration = Duration::from_millis(500);
/// The tallest macOS menu bar, the one beside a camera notch.
const MENU_BAR: f64 = 38.0;
/// Room left for the title bar on Linux, where it cannot be measured at launch.
/// A little more than GNOME's, the tallest of the common ones.
const LINUX_TITLE_BAR: f64 = 48.0;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Fits the main window to its screen, then keeps its place from there on.
/// Never fails: an error returned from Tauri's setup would stop the app opening.
pub fn fit_window(app: &App) {
    let Some(window) = app.get_webview_window("main") else {
        eprintln!("window fit: no main window");
        return;
    };
    let file = match app.path().app_config_dir() {
        Ok(dir) => Some(dir.join(PLACE_FILE)),
        Err(e) => {
            eprintln!("window fit: no settings folder: {e}");
            None
        }
    };
    let saved = file.as_deref().and_then(read_place);
    let config = app.config().app.windows.first();
    let min = (
        config.and_then(|w| w.min_width).unwrap_or(0.0),
        config.and_then(|w| w.min_height).unwrap_or(0.0),
    );
    if let Err(e) = place(&window, saved, min) {
        eprintln!("window fit: {e}");
    }
    if let Some(file) = file {
        keep_place(&window, file);
    }
}

fn place(window: &WebviewWindow, saved: Option<Rect>, min: (f64, f64)) -> tauri::Result<()> {
    // The screen the window opened on comes first: it is the one to fall back to.
    let first = match window.current_monitor()? {
        Some(monitor) => Some(monitor),
        None => window.primary_monitor()?,
    };
    let areas: Vec<Rect> = first
        .into_iter()
        .chain(window.available_monitors()?)
        .map(|monitor| usable_area(&monitor))
        .collect();

    let scale = window.scale_factor()?;
    let inner = window.inner_size()?.to_logical::<f64>(scale);
    let outer = window.outer_size()?.to_logical::<f64>(scale);
    let border = border(inner, outer);
    let size = saved.map_or((inner.width, inner.height), |s| (s.width, s.height));
    let Some((area, fitted)) = fit(size, saved.map(|s| (s.x, s.y)), border, min, &areas) else {
        return Ok(());
    };

    // The smallest size allowed must fit too, or it overrules the size set below.
    window.set_min_size(Some(LogicalSize::new(
        min.0.min(area.width - border.0),
        min.1.min(area.height - border.1),
    )))?;
    window.set_size(LogicalSize::new(fitted.width, fitted.height))?;
    window.set_position(LogicalPosition::new(fitted.x, fitted.y))
}

/// What the title bar and borders add to the window's size.
/// On Linux `outer` is not a size yet at launch: until the window system first
/// reports back, it holds the window's position.
fn border(inner: LogicalSize<f64>, outer: LogicalSize<f64>) -> (f64, f64) {
    if cfg!(target_os = "linux") {
        return (0.0, LINUX_TITLE_BAR);
    }
    (
        (outer.width - inner.width).max(0.0),
        (outer.height - inner.height).max(0.0),
    )
}

/// Where the window goes: the screen area used, and the window inside it.
/// Sizes leave out the title bar and borders, as Tauri's own do; `border` is
/// what those add. `None` when no screen is known.
fn fit(
    size: (f64, f64),
    at: Option<(f64, f64)>,
    border: (f64, f64),
    min: (f64, f64),
    areas: &[Rect],
) -> Option<(Rect, Rect)> {
    let width = size.0.max(min.0) + border.0;
    let height = size.1.max(min.1) + border.1;

    // The screen holding most of the old place. None of them: that screen is gone.
    let mut home: Option<(f64, Rect)> = None;
    if let Some((x, y)) = at {
        for area in areas {
            let across = (x + width).min(area.x + area.width) - x.max(area.x);
            let down = (y + height).min(area.y + area.height) - y.max(area.y);
            let shared = across.max(0.0) * down.max(0.0);
            if shared > home.map_or(0.0, |(most, _)| most) {
                home = Some((shared, *area));
            }
        }
    }
    let area = home.map(|(_, area)| area).or(areas.first().copied())?;

    let width = width.min(area.width);
    let height = height.min(area.height);
    let spare = (area.width - width, area.height - height);
    let (x, y) = match at {
        Some((x, y)) if home.is_some() => (
            x.max(area.x).min(area.x + spare.0),
            y.max(area.y).min(area.y + spare.1),
        ),
        _ => (area.x + spare.0 / 2.0, area.y + spare.1 / 2.0),
    };
    let fitted = Rect {
        x,
        y,
        width: width - border.0,
        height: height - border.1,
    };
    Some((area, fitted))
}

fn usable_area(monitor: &Monitor) -> Rect {
    let scale = monitor.scale_factor();
    let place = monitor.position().to_logical::<f64>(scale);
    let size = monitor.size().to_logical::<f64>(scale);
    let work_place = monitor.work_area().position.to_logical::<f64>(scale);
    let work_size = monitor.work_area().size.to_logical::<f64>(scale);
    let screen = Rect {
        x: place.x,
        y: place.y,
        width: size.width,
        height: size.height,
    };
    let work = Rect {
        x: work_place.x,
        y: work_place.y,
        width: work_size.width,
        height: work_size.height,
    };
    if cfg!(target_os = "macos") {
        below_menu_bar(screen, work)
    } else {
        work
    }
}

/// On macOS Tauri takes the menu bar and the Dock off the work area's height but
/// still starts it at the top of the screen, under the menu bar. It does not say
/// how much of the missing height is which, so leave room for the tallest menu bar.
fn below_menu_bar(screen: Rect, work: Rect) -> Rect {
    let missing = screen.height - work.height;
    if work.y > screen.y || missing <= 0.0 {
        return work;
    }
    let top = missing.min(MENU_BAR);
    // A gap no taller than a menu bar is the menu bar alone, and all of `work` is
    // free below it. A taller one also holds the Dock, so keep the lower edge.
    let height = if missing <= MENU_BAR {
        work.height
    } else {
        work.height - top
    };
    Rect {
        y: work.y + top,
        height,
        ..work
    }
}

/// Writes the window's place each time it has been moved or resized and then left
/// alone. Not on closing: quitting from the macOS menu closes no window.
fn keep_place(window: &WebviewWindow, file: PathBuf) {
    let (moved, moves) = channel();
    let watched = window.clone();
    let spawned = std::thread::Builder::new()
        .name("window-place".into())
        .spawn(move || {
            while settled(&moves, SETTLE) {
                match current_place(&watched) {
                    Ok(Some(place)) => {
                        if let Err(e) = write_place(&file, place) {
                            eprintln!("window fit: place not saved: {e}");
                        }
                    }
                    Ok(None) => {}
                    Err(e) => eprintln!("window fit: place not read: {e}"),
                }
            }
        });
    if let Err(e) = spawned {
        eprintln!("window fit: place will not be saved: {e}");
        return;
    }
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
            let _ = moved.send(());
        }
    });
}

/// Waits for a move, then for the moves to stop. False once the window is gone.
fn settled(moves: &Receiver<()>, quiet: Duration) -> bool {
    if moves.recv().is_err() {
        return false;
    }
    loop {
        match moves.recv_timeout(quiet) {
            Ok(()) => {}
            Err(RecvTimeoutError::Timeout) => return true,
            Err(RecvTimeoutError::Disconnected) => return false,
        }
    }
}

/// The window's size as `set_size` takes it, so that a saved size given back
/// leaves the window as it was. `None` once the app is closing.
#[cfg(not(target_os = "linux"))]
fn settable_size(window: &WebviewWindow) -> tauri::Result<Option<LogicalSize<f64>>> {
    let scale = window.scale_factor()?;
    Ok(Some(window.inner_size()?.to_logical(scale)))
}

/// On Linux it has to come from GTK. Under Wayland Tauri's `inner_size` counts the
/// title bar and `set_size` does not, so the window would grow at every launch.
#[cfg(target_os = "linux")]
fn settable_size(window: &WebviewWindow) -> tauri::Result<Option<LogicalSize<f64>>> {
    use gtk::prelude::GtkWindowExt;

    let (answer, answered) = channel();
    let asked = window.clone();
    // GTK may only be used on the main thread.
    window.run_on_main_thread(move || {
        let _ = answer.send(asked.gtk_window().map(|gtk_window| gtk_window.size()));
    })?;
    match answered.recv() {
        Ok(size) => size.map(|(width, height)| Some(LogicalSize::new(width.into(), height.into()))),
        Err(_) => Ok(None),
    }
}

/// `None` while full screen or minimised: neither is a place to come back to.
fn current_place(window: &WebviewWindow) -> tauri::Result<Option<Rect>> {
    if window.is_fullscreen()? || window.is_minimized()? {
        return Ok(None);
    }
    let scale = window.scale_factor()?;
    let at = window.outer_position()?.to_logical::<f64>(scale);
    let Some(size) = settable_size(window)? else {
        return Ok(None);
    };
    Ok(Some(Rect {
        x: at.x,
        y: at.y,
        width: size.width,
        height: size.height,
    }))
}

fn write_place(file: &Path, place: Rect) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let Rect {
        x,
        y,
        width,
        height,
    } = place;
    std::fs::write(file, format!("{x} {y} {width} {height}\n"))
}

/// A missing or damaged file is the same as no file.
fn read_place(file: &Path) -> Option<Rect> {
    let text = std::fs::read_to_string(file).ok()?;
    let numbers: Vec<f64> = text
        .split_whitespace()
        .map(|word| word.parse().ok().filter(|n: &f64| n.is_finite()))
        .collect::<Option<_>>()?;
    match numbers[..] {
        [x, y, width, height] if width > 0.0 && height > 0.0 => Some(Rect {
            x,
            y,
            width,
            height,
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TITLE_BAR: (f64, f64) = (0.0, 28.0);
    const MIN: (f64, f64) = (1000.0, 600.0);

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn fitted(size: (f64, f64), at: Option<(f64, f64)>, areas: &[Rect]) -> Rect {
        fit(size, at, TITLE_BAR, MIN, areas).unwrap().1
    }

    #[test]
    fn the_first_window_fits_a_small_screen() {
        let area = rect(0.0, 25.0, 1280.0, 775.0);
        assert_eq!(
            fitted((1400.0, 900.0), None, &[area]),
            rect(0.0, 25.0, 1280.0, 747.0)
        );
    }

    #[test]
    fn a_window_that_fits_keeps_its_size_and_is_centred() {
        let area = rect(0.0, 0.0, 1920.0, 1080.0);
        assert_eq!(
            fitted((1400.0, 900.0), None, &[area]),
            rect(260.0, 76.0, 1400.0, 900.0)
        );
    }

    #[test]
    fn a_screen_smaller_than_the_minimum_still_holds_the_window() {
        let area = rect(0.0, 0.0, 900.0, 560.0);
        assert_eq!(
            fitted((1400.0, 900.0), None, &[area]),
            rect(0.0, 0.0, 900.0, 532.0)
        );
    }

    #[test]
    fn the_last_place_comes_back_on_its_own_screen() {
        let areas = [
            rect(0.0, 0.0, 1280.0, 800.0),
            rect(1280.0, 0.0, 1920.0, 1080.0),
        ];
        assert_eq!(
            fitted((1100.0, 700.0), Some((1500.0, 90.0)), &areas),
            rect(1500.0, 90.0, 1100.0, 700.0)
        );
    }

    #[test]
    fn a_last_place_hanging_off_the_right_is_pulled_back() {
        let area = rect(0.0, 0.0, 1280.0, 800.0);
        assert_eq!(
            fitted((1100.0, 700.0), Some((600.0, 300.0)), &[area]),
            rect(180.0, 72.0, 1100.0, 700.0)
        );
    }

    #[test]
    fn a_last_place_on_a_missing_screen_is_centred_on_the_first() {
        let area = rect(0.0, 0.0, 1280.0, 800.0);
        assert_eq!(
            fitted((1100.0, 700.0), Some((3000.0, 90.0)), &[area]),
            rect(90.0, 36.0, 1100.0, 700.0)
        );
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn on_linux_the_title_bar_has_room_before_it_can_be_measured() {
        let inner = LogicalSize::new(1400.0, 900.0);
        let area = rect(0.0, 27.0, 1366.0, 741.0);
        // At launch `outer` is the window's position, whatever that happens to be.
        for outer in [LogicalSize::new(0.0, 0.0), LogicalSize::new(1920.0, 950.0)] {
            let border = border(inner, outer);
            let (_, window) = fit((1400.0, 900.0), None, border, MIN, &[area]).unwrap();
            assert_eq!(window, rect(0.0, 27.0, 1366.0, 693.0), "{outer:?}");
        }
    }

    #[test]
    #[cfg(not(target_os = "linux"))]
    fn the_title_bar_is_measured() {
        let inner = LogicalSize::new(1400.0, 900.0);
        assert_eq!(border(inner, LogicalSize::new(1400.0, 928.0)), TITLE_BAR);
    }

    #[test]
    fn no_screen_means_no_change() {
        assert_eq!(fit((1400.0, 900.0), None, TITLE_BAR, MIN, &[]), None);
    }

    #[test]
    fn the_menu_bar_is_left_clear() {
        let screen = rect(0.0, 0.0, 1280.0, 800.0);
        // Menu bar alone: everything below it is free.
        assert_eq!(
            below_menu_bar(screen, rect(0.0, 0.0, 1280.0, 775.0)),
            rect(0.0, 25.0, 1280.0, 775.0)
        );
        // Menu bar and Dock: stay clear of both.
        assert_eq!(
            below_menu_bar(screen, rect(0.0, 0.0, 1280.0, 705.0)),
            rect(0.0, 38.0, 1280.0, 667.0)
        );
        // Neither, or a work area that already starts below the bar.
        assert_eq!(below_menu_bar(screen, screen), screen);
        let right = rect(0.0, 25.0, 1280.0, 705.0);
        assert_eq!(below_menu_bar(screen, right), right);
    }

    #[test]
    fn the_place_survives_a_round_trip_and_damage_reads_as_none() {
        let dir = std::env::temp_dir().join(format!("kerf-window-fit-{}", std::process::id()));
        let file = dir.join("settings").join(PLACE_FILE);
        assert_eq!(read_place(&file), None);

        let place = rect(-1200.5, 40.0, 1100.0, 700.0);
        write_place(&file, place).unwrap();
        assert_eq!(read_place(&file), Some(place));

        for damaged in [
            "",
            "1 2 3",
            "1 2 3 4 5",
            "1 2 wide 4",
            "1 2 NaN 4",
            "1 2 0 4",
        ] {
            std::fs::write(&file, damaged).unwrap();
            assert_eq!(read_place(&file), None, "{damaged:?}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_burst_of_moves_is_one_save_and_a_closed_window_ends_it() {
        let (moved, moves) = channel();
        for _ in 0..5 {
            moved.send(()).unwrap();
        }
        assert!(settled(&moves, Duration::from_millis(5)));
        assert!(moves.try_recv().is_err());
        drop(moved);
        assert!(!settled(&moves, Duration::from_millis(5)));
    }
}
