use super::limits;
use super::optimizer;
use serde::{Deserialize, Serialize};

/// Rapid (G0) traverse speed reported on generated moves, mm/min.
///
/// This is METADATA ONLY: it populates `GcodeMove.speed` for the preview and
/// the time estimate. G0 lines carry no F word, so the machine uses its own
/// $110-$112 rapid rate — changing this cannot change emitted G-code.
pub(crate) const RAPID_SPEED_MM_MIN: f64 = 3000.0;

/// Machine acceleration and rapid feed rate for rapid-gap optimization.
///
/// Optional metadata passed from the frontend to enable gap acceleration profiles.
/// When present, the scanner may replace G1 S0 gap transits with a three-segment
/// rapid model (decel ramp, rapid center, accel ramp) if the time savings exceed 10%.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanMotion {
    pub acceleration_mm_s2: f64,
    pub rapid_mm_min: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PathSegment {
    pub points: Vec<Point>,
    pub closed: bool,
}

/// W4 — minimum power can never exceed commanded power.
///
/// `power` and `power_min` clamp independently to 0-100 and nothing has ever
/// cross-clamped them. Under constant power that was inert: `power_min` was
/// simply unused, while the Min Pwr field rendered unconditionally and was
/// therefore editable. Under variable power it is NOT inert — the s_min floor
/// raises the commanded S — so a layer left at `power: 40, power_min: 60`
/// emitted S400 under M3 and would emit S600 under M4: 50% more power than the
/// number in the operator's Power box, on a layer they did not knowingly change.
/// Flipping the default to variable is what turns that latent field into live
/// output, so the clamp lands with the flip.
///
/// This lives at generation, in Rust, because it is the one point every caller
/// must pass through: the UI clamp added alongside it is an explanation for the
/// operator, not the enforcement.
///
/// NOTE (Razor W3, owner's call): this does NOT choose a `power_min` default and
/// does not touch one. It only bounds the value from above. A job at
/// `power_min: 0` — today's default — is completely unaffected by this function,
/// so whatever the owner decides about under-powered short segments composes
/// with it cleanly: any new default below `power` passes through untouched.
#[inline]
pub fn clamp_power_min(power: f64, power_min: f64) -> f64 {
    if power_min.is_nan() || power.is_nan() {
        return 0.0;
    }
    power_min.min(power).max(0.0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutLayer {
    pub mode: String,   // "line", "fill"
    pub power: f64,     // 0-100
    pub power_min: f64, // 0-100
    pub speed: f64,     // mm/min
    pub passes: u32,
    pub power_mode: String, // "constant" or "variable"
    pub interval: f64,      // mm - line interval for fill
    pub air_assist: bool,
    pub cut_inner_first: bool,
    pub dither: String,
    #[serde(default)]
    pub scan_angle: f64, // degrees - scan direction for fill mode
    #[serde(default)]
    pub angle_increment: f64, // degrees - added per pass
    pub overcut: f64,
    pub lead_in: f64,
    pub lead_out: f64,
    pub overscan: f64,
    pub bidirectional: bool,
    pub cross_hatch: bool,
    pub scanning_offset: f64,
    pub tab_spacing: f64,
    pub tab_width: f64,
    pub perforation_cut: f64,  // mm - 0 = disabled
    pub perforation_skip: f64, // mm
    #[serde(default)]
    pub power_curve: Option<Vec<(f64, f64)>>, // (shade 0-255, power 0-100%) control points
    #[serde(default)]
    pub fill_order: Option<String>, // "sequential" (default) or "flood"
    #[serde(default)]
    pub newsprint_cell_size: Option<u32>, // Newsprint dither cell size (default 6)
    #[serde(default)]
    pub newsprint_angle: Option<f64>, // Newsprint dither angle (default 45)
    #[serde(default)]
    pub scan_motion: Option<ScanMotion>, // Optional acceleration + rapid rate for gap optimization
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutObject {
    pub id: String,
    pub obj_type: String, // "rectangle", "ellipse", "line", "path"
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub paths: Vec<PathSegment>,
    pub layer: CutLayer,
    pub corner_radius: Option<f64>,
    pub rotation: f64,
    // dead: no Rust reader; kept for IPC shape stability.
    // `priority` is still written by a live Properties-panel "Cut Order" control
    // and persisted into .kerf files, so dropping the wire field would silently
    // cement that control as inert — a product call, not a cleanup.
    // `group_id` is load-bearing on the TS side (it keys maskFill coalescing);
    // only the copy sent over IPC is unread here.
    #[serde(default)]
    pub priority: Option<i32>,
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub layer_index: Option<i32>, // F7: preserves TS layer position for cut ordering
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcodeMove {
    pub x: f64,
    pub y: f64,
    pub move_type: String, // "rapid", "cut", "engrave"
    pub speed: f64,        // mm/min (GRBL uses mm/min)
    pub power: f64,        // 0-1000 (S value)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcodeResult {
    pub gcode: String,
    pub moves: Vec<GcodeMove>,
    pub total_distance: f64,  // mm
    pub cut_distance: f64,    // mm
    pub travel_distance: f64, // mm
    pub estimated_time_secs: f64,
    pub line_count: usize,
}

struct ScanLineParams {
    overscan: f64,
    scanning_offset: f64,
    interval: f64,
    bidirectional: bool,
    speed_mm_min: f64,
    s_max: f64,
    power_cmd: String,
    workspace_height: f64,
    origin_top: bool,
    rotation_rad: f64,
    center_x: f64,
    center_y: f64,
    /// Set when the scan is turned away from the rectangle's own sides.
    clip: Option<RectClip>,
}

/// The rectangle of a `fill` object as a scan turned by the layer angle sees
/// it. Scan lines are laid in a frame that angle away from the rectangle's own,
/// and each is cut to the stretch that lies inside.
struct RectClip {
    cos: f64,
    sin: f64,
    half_w: f64,
    half_h: f64,
}

impl RectClip {
    /// The part of one scan line between `low` and `high` that lies inside the
    /// rectangle, or None when under two motor steps of it does. `pos` is the
    /// line's fixed coordinate: y on a horizontal pass, x on a vertical one.
    fn cut_line(
        &self,
        center: (f64, f64),
        pos: f64,
        low: f64,
        high: f64,
        vertical: bool,
    ) -> Option<(f64, f64)> {
        let (mid, across) = if vertical {
            (center.1, pos - center.0)
        } else {
            (center.0, pos - center.1)
        };
        // A point `t` along the line from the centre is inside while
        // |a * t + b| <= half, for both pairs of sides.
        let sides = if vertical {
            [
                (-self.sin, across * self.cos, self.half_w),
                (self.cos, across * self.sin, self.half_h),
            ]
        } else {
            [
                (self.cos, -across * self.sin, self.half_w),
                (self.sin, across * self.cos, self.half_h),
            ]
        };
        let mut from = low - mid;
        let mut to = high - mid;
        for (a, b, half) in sides {
            if a.abs() < 1e-9 {
                // The line runs along this pair of sides (a right angle). Only
                // ask whether it lies between them; never divide by `a`.
                if b.abs() > half + 1e-6 {
                    return None;
                }
            } else {
                let p = (-half - b) / a;
                let q = (half - b) / a;
                from = from.max(p.min(q));
                to = to.min(p.max(q));
            }
        }
        // An end that is the box end takes the box end exactly.
        let snap = |v: f64, end: f64| if (v - end).abs() < 1e-6 { end } else { v };
        let from = snap(mid + from, low);
        let to = snap(mid + to, high);
        (to - from >= 2.0 * MIN_G1_AXIS_MM).then_some((from, to))
    }
}

/// A single scan segment in design space (before transform to GRBL coords).
/// `y` is the scan-line position, `x_start`/`x_end` define the engrave stroke,
/// and `forward` indicates direction (for bidirectional scanning).
#[derive(Debug, Clone)]
struct ScanSegment {
    y: f64,        // line position (scan-line coordinate)
    x_start: f64,  // start of engrave (in scan axis)
    x_end: f64,    // end of engrave (in scan axis)
    forward: bool, // direction of travel
}

/// Transform a design-space point through optional rotation and Y-flip to GRBL coordinates.
/// Delegates to the shared `coords::to_grbl_coords` helper.
fn transform_to_grbl(x: f64, y: f64, params: &ScanLineParams) -> (f64, f64) {
    super::coords::to_grbl_coords(
        x,
        y,
        params.center_x,
        params.center_y,
        params.rotation_rad,
        params.origin_top,
        params.workspace_height,
    )
}

/// Collect scan segments for fill mode (horizontal or vertical) without emitting G-code.
fn collect_scan_segments(
    params: &ScanLineParams,
    scan_min: f64,
    scan_max: f64,
    line_min: f64,
    line_max: f64,
    vertical: bool,
) -> Vec<ScanSegment> {
    let mut segments = Vec::new();
    let mut pos = line_min;
    let mut forward = true;

    while pos <= line_max {
        let stretch = match &params.clip {
            Some(clip) => clip.cut_line(
                (params.center_x, params.center_y),
                pos,
                scan_min,
                scan_max,
                vertical,
            ),
            None => Some((scan_min, scan_max)),
        };

        // A line that misses the rectangle burns nothing and does not turn the
        // head round.
        if let Some((low, high)) = stretch {
            let offset = if !forward {
                params.scanning_offset
            } else {
                0.0
            };
            let (start, end) = if forward {
                (low, high)
            } else {
                (high + offset, low + offset)
            };

            segments.push(ScanSegment {
                y: pos,
                x_start: start,
                x_end: end,
                forward,
            });

            if params.bidirectional {
                forward = !forward;
            }
        }

        pos += params.interval;
    }

    segments
}

/// Safety leadin (Razor W1): the smallest per-axis move, in the coordinates as
/// written (`{:.3}`), that a burning G1 may make. A shorter G1 can round to zero
/// motor steps. Stock GRBL then plans an empty block, and under M3 in laser mode
/// it syncs the spindle at that G1's S with the head stopped (grbl
/// motion_control.c mc_line, planner.c plan_buffer_line). 0.0125 mm is one step
/// at the owner's $100/$101 = 80 steps/mm.
pub(crate) const MIN_G1_AXIS_MM: f64 = 0.0125;

/// True when a G1 from `from` to `to` moves at least MIN_G1_AXIS_MM on some axis,
/// measured on the coordinates exactly as they are written to the program.
pub(crate) fn g1_moves(from: (f64, f64), to: (f64, f64)) -> bool {
    let q = |v: f64| format!("{:.3}", v).parse::<f64>().unwrap_or(v);
    (q(to.0) - q(from.0)).abs() >= MIN_G1_AXIS_MM || (q(to.1) - q(from.1)).abs() >= MIN_G1_AXIS_MM
}

/// Writes the burning G1s of one path, ring or scan line (safety leadin). It
/// remembers the last position written to the program and writes nothing for a
/// G1 that would not move the head (see MIN_G1_AXIS_MM).
struct CutPen {
    last: (f64, f64),
    speed: f64,
    s: f64,
    move_type: &'static str,
}

impl CutPen {
    /// A non-burning move (G0, or a G1 at S0) put the head at (x, y).
    fn moved_to(&mut self, x: f64, y: f64) {
        self.last = (x, y);
    }

    /// `G1 X Y F S` to (x, y), or nothing when it would not move the head.
    fn cut(&mut self, lines: &mut Vec<String>, moves: &mut Vec<GcodeMove>, x: f64, y: f64) {
        if !g1_moves(self.last, (x, y)) {
            return;
        }
        lines.push(format!(
            "G1 X{:.3} Y{:.3} F{:.0} S{}",
            x, y, self.speed, self.s
        ));
        moves.push(GcodeMove {
            x,
            y,
            move_type: self.move_type.to_string(),
            speed: self.speed,
            power: self.s,
        });
        self.last = (x, y);
    }
}

/// The lead-in entry point of a path (safety leadin, Razor W2): `lead_in` away
/// from gpts[0], set by the first point more than 0.001 mm from gpts[0]
/// (perpendicular and outward for a closed path, straight back for an open
/// one). None when every point is within 0.001 mm of gpts[0].
fn lead_in_point(gpts: &[(f64, f64)], closed: bool, lead_in: f64) -> Option<(f64, f64)> {
    let (dx, dy, seg_len) = gpts[1..].iter().find_map(|p| {
        let (dx, dy) = (p.0 - gpts[0].0, p.1 - gpts[0].1);
        let len = (dx * dx + dy * dy).sqrt();
        (len > 0.001).then_some((dx, dy, len))
    })?;
    if closed {
        // P2-A Fix #4: select lead-in side based on polygon winding.
        //
        // Left normal (-dy, dx) points to the LEFT of travel direction.
        // For CCW polygons (positive signed area in G-code space):
        //   left = interior → need RIGHT normal for outside approach.
        // For CW polygons (negative signed area):
        //   left = exterior → left normal is correct.
        //
        // Multiply by -sign(signed_area) to always get the outward normal.
        let nx = -dy / seg_len;
        let ny = dx / seg_len;

        // Compute signed area of the polygon in G-code space
        // (exclude closing duplicate point).
        let gcode_pts = &gpts[..gpts.len() - 1];
        let signed_area = {
            let n = gcode_pts.len();
            let mut sum = 0.0_f64;
            for i in 0..n {
                let j = (i + 1) % n;
                sum += gcode_pts[i].0 * gcode_pts[j].1;
                sum -= gcode_pts[j].0 * gcode_pts[i].1;
            }
            sum / 2.0
        };

        // Flip for CCW (positive area) — left normal is inward.
        let sign = if signed_area > 0.0 { -1.0 } else { 1.0 };
        Some((
            gpts[0].0 + sign * nx * lead_in,
            gpts[0].1 + sign * ny * lead_in,
        ))
    } else {
        Some((
            gpts[0].0 - dx / seg_len * lead_in,
            gpts[0].1 - dy / seg_len * lead_in,
        ))
    }
}

/// Emit G-code from a list of scan segments (possibly reordered).
#[allow(clippy::too_many_arguments)]
fn emit_scan_segments(
    segments: &[ScanSegment],
    params: &ScanLineParams,
    lines: &mut Vec<String>,
    moves: &mut Vec<GcodeMove>,
    cut_distance: &mut f64,
    travel_distance: &mut f64,
    total_distance: &mut f64,
    cur_x: &mut f64,
    cur_y: &mut f64,
    vertical: bool,
) {
    for seg in segments {
        let overscan_start = if seg.forward {
            seg.x_start - params.overscan
        } else {
            seg.x_start + params.overscan
        };
        let overscan_end = if seg.forward {
            seg.x_end + params.overscan
        } else {
            seg.x_end - params.overscan
        };

        let (rsx, rsy) = if vertical {
            transform_to_grbl(seg.y, overscan_start, params)
        } else {
            transform_to_grbl(overscan_start, seg.y, params)
        };

        // Rapid to overscan start
        let dist = ((rsx - *cur_x).powi(2) + (rsy - *cur_y).powi(2)).sqrt();
        *travel_distance += dist;
        *total_distance += dist;
        lines.push(format!("G0 X{:.3} Y{:.3}", rsx, rsy));
        moves.push(GcodeMove {
            x: rsx,
            y: rsy,
            move_type: "rapid".to_string(),
            speed: RAPID_SPEED_MM_MIN,
            power: 0.0,
        });
        let mut scan_pen = CutPen {
            last: (rsx, rsy),
            speed: params.speed_mm_min,
            s: params.s_max,
            move_type: "engrave",
        };

        // Accelerate to boundary at engrave speed with laser off
        if params.overscan > 0.0 {
            let (bsx, bsy) = if vertical {
                transform_to_grbl(seg.y, seg.x_start, params)
            } else {
                transform_to_grbl(seg.x_start, seg.y, params)
            };
            let d = params.overscan;
            *travel_distance += d;
            *total_distance += d;
            lines.push(format!(
                "G1 X{:.3} Y{:.3} F{:.0} S0",
                bsx, bsy, params.speed_mm_min
            ));
            moves.push(GcodeMove {
                x: bsx,
                y: bsy,
                move_type: "rapid".to_string(),
                speed: params.speed_mm_min,
                power: 0.0,
            });
            scan_pen.moved_to(bsx, bsy);
        }

        // Engrave scan line
        lines.push(format!("{} S0", params.power_cmd));
        let (esx, esy) = if vertical {
            transform_to_grbl(seg.y, seg.x_end, params)
        } else {
            transform_to_grbl(seg.x_end, seg.y, params)
        };
        let scan_dist = (seg.x_end - seg.x_start).abs();
        *cut_distance += scan_dist;
        *total_distance += scan_dist;
        scan_pen.cut(lines, moves, esx, esy);
        lines.push("M5".to_string());

        // Deceleration overscan zone
        if params.overscan > 0.0 {
            let (oex, oey) = if vertical {
                transform_to_grbl(seg.y, overscan_end, params)
            } else {
                transform_to_grbl(overscan_end, seg.y, params)
            };
            let d = params.overscan;
            *travel_distance += d;
            *total_distance += d;
            lines.push(format!(
                "G1 X{:.3} Y{:.3} F{:.0} S0",
                oex, oey, params.speed_mm_min
            ));
            moves.push(GcodeMove {
                x: oex,
                y: oey,
                move_type: "rapid".to_string(),
                speed: params.speed_mm_min,
                power: 0.0,
            });
            *cur_x = oex;
            *cur_y = oey;
        } else {
            *cur_x = esx;
            *cur_y = esy;
        }
    }
}

/// Generate scan lines for fill mode (horizontal or vertical).
/// Collects segments, optionally reorders for flood fill, then emits G-code.
#[allow(clippy::too_many_arguments)]
fn generate_scan_lines(
    params: &ScanLineParams,
    lines: &mut Vec<String>,
    moves: &mut Vec<GcodeMove>,
    cut_distance: &mut f64,
    travel_distance: &mut f64,
    total_distance: &mut f64,
    cur_x: &mut f64,
    cur_y: &mut f64,
    scan_min: f64,
    scan_max: f64,
    line_min: f64,
    line_max: f64,
    vertical: bool,
    fill_order: Option<&str>,
) {
    let segments = collect_scan_segments(params, scan_min, scan_max, line_min, line_max, vertical);

    let segments = if fill_order == Some("flood") {
        // Convert to (y, x_start, x_end) tuples for flood reorder
        let tuples: Vec<(f64, f64, f64)> =
            segments.iter().map(|s| (s.y, s.x_start, s.x_end)).collect();
        let reordered = super::optimizer::flood_reorder_segments(&tuples);
        // Rebuild ScanSegments from reordered tuples, recalculating direction
        reordered
            .iter()
            .map(|&(y, x_start, x_end)| ScanSegment {
                y,
                x_start,
                x_end,
                forward: x_end >= x_start,
            })
            .collect()
    } else {
        segments
    };

    emit_scan_segments(
        &segments,
        params,
        lines,
        moves,
        cut_distance,
        travel_distance,
        total_distance,
        cur_x,
        cur_y,
        vertical,
    );
}

/// Generate G-code from a list of objects with their layer settings.
///
/// Returns `Err` if a resource limit is exceeded, if an object with no paths
/// has a type this engine cannot draw, or if an object's layer mode has no arm
/// here (the error names the mode and the object; a silently partial program is
/// never returned). Degenerate geometry is still skipped per object with a `;`
/// comment; which of those should refuse the job is parked with astra 2.6.
pub fn generate_gcode(
    objects: &[CutObject],
    workspace_height: f64,
    s_value_max: f64,
    origin_top: bool,
) -> Result<GcodeResult, String> {
    let fy = |y: f64| -> f64 {
        if origin_top {
            -y
        } else {
            workspace_height - y
        }
    };
    let mut lines: Vec<String> = Vec::new();
    let mut moves: Vec<GcodeMove> = Vec::new();
    let mut total_distance = 0.0_f64;
    let mut cut_distance = 0.0_f64;
    let mut travel_distance = 0.0_f64;
    let mut cur_x = 0.0_f64;
    let mut cur_y = 0.0_f64;

    // Header
    // NOTE: The preamble lines below are a JS↔Rust contract.
    // assembleGcode() in gcodeGen.ts strips everything up to and including
    // "; KERF:PREAMBLE_END" when merging multi-layer fragments.
    // If you change any preamble line, update stripFraming() in gcodeGen.ts.
    lines.push("; Generated by Kerf".to_string());
    lines.push("G21 ; mm mode".to_string());
    lines.push("G90 ; absolute positioning".to_string());
    lines.push("M5 ; laser off".to_string());
    lines.push("G0 X0 Y0 ; home".to_string());
    lines.push("; KERF:PREAMBLE_END".to_string());
    lines.push(String::new());

    // Objects arrive pre-sorted by commands/gcode.rs (inner-first via longest-path rank + nearest-neighbor within rank bands).
    // Within each object, sub-contours are also ordered inner-first (holes before perimeter) in the "line" arm below.

    for obj in objects {
        if obj.paths.is_empty()
            && !matches!(
                obj.obj_type.as_str(),
                "rectangle" | "ellipse" | "line" | "path"
            )
        {
            let unknown_type_err = format!(
                "unknown object type '{}' on object '{}' (no paths to cut)",
                obj.obj_type, obj.id
            );
            return Err(unknown_type_err);
        }
        let layer = &obj.layer;
        let speed_mm_min = layer.speed; // canonical unit is mm/min
        let s_max = (layer.power / 100.0 * s_value_max).round();
        // Fix 6: compute s_min from power_min; used in M4 (variable) mode to floor S values.
        // W4: power_min is clamped to power FIRST. See clamp_power_min.
        let s_min = (clamp_power_min(layer.power, layer.power_min) / 100.0 * s_value_max).round();

        // Power mode command. Every mode line below is `{power_cmd} S0`; positive S
        // rides only on G1 words that carry X or Y, so no mode line arms a
        // stationary beam (DECISIONS 2026-09-10; safety engine-arm). Every burning
        // G1 of the vector arms goes through CutPen, which refuses one that would
        // not move the head (safety leadin, Razor W1).
        let power_cmd = if layer.power_mode == "variable" {
            "M4"
        } else {
            "M3"
        };

        // P2-A Fix #5: compute effective_s_max ONCE, outside the mode match.
        // In M4 (variable) mode, floor S values at s_min so the laser doesn't
        // drop below min power during GRBL's speed-compensation at corners/decel.
        // Previously this floor existed only in the "line" arm.
        //
        // W4: with s_min now clamped at or below s_max, this max() can never
        // RAISE the commanded value — which is the whole point. It is kept
        // rather than collapsed to `s_max` so the clamp has exactly one home
        // (clamp_power_min) and this stays a belt over it, not a second rule
        // that could drift from the first.
        let effective_s_max = if layer.power_mode == "variable" {
            s_max.max(s_min)
        } else {
            s_max
        };

        for pass in 0..layer.passes {
            if layer.passes > 1 {
                lines.push(format!("; Pass {}/{}", pass + 1, layer.passes));
            }

            match layer.mode.as_str() {
                "line" => {
                    // Vector cut mode
                    lines.push(format!(
                        "; Cut: {} ({}% @ {}mm/min)",
                        obj.id, layer.power, layer.speed
                    ));

                    let mut paths = if obj.paths.is_empty() {
                        vec![object_to_path(obj)]
                    } else {
                        let mut paths = obj.paths.clone();
                        for path in &mut paths {
                            rotate_segment(path, obj);
                        }
                        paths
                    };

                    // §D: order sub-contours inner-first (holes before perimeter) within a single object.
                    // Only applied when cut_inner_first is set and the object has multiple paths.
                    // This fixes the case where a shape imported as one object (perimeter + holes as
                    // sub-paths) would otherwise emit them in stored order.
                    if layer.cut_inner_first && paths.len() > 1 {
                        optimizer::order_paths_inner_first(&mut paths);
                    }

                    for path in &paths {
                        if path.points.len() < 2 {
                            continue;
                        }

                        // Build flattened point list in G-code coords (Y-flipped)
                        let mut gpts: Vec<(f64, f64)> =
                            path.points.iter().map(|p| (p.x, fy(p.y))).collect();
                        if path.closed && gpts.len() > 2 {
                            gpts.push(gpts[0]);
                        }

                        // Compute cumulative distances along the path
                        let mut cum_dist = vec![0.0_f64];
                        for i in 1..gpts.len() {
                            let d = ((gpts[i].0 - gpts[i - 1].0).powi(2)
                                + (gpts[i].1 - gpts[i - 1].1).powi(2))
                            .sqrt();
                            cum_dist.push(cum_dist[i - 1] + d);
                        }

                        // Path start (safety leadin, Razor W2). Every path starts the same way,
                        // whatever lead_in or the first segment's length: a G0 to its entry point,
                        // then the mode line. With a lead-in, the entry point is off the path and
                        // a burning G1 runs from it to gpts[0].
                        let lead_in = layer.lead_in;
                        let entry = if lead_in > 0.0 {
                            lead_in_point(&gpts, path.closed, lead_in)
                        } else {
                            None
                        };
                        let (sx, sy) = entry.unwrap_or(gpts[0]);
                        let dist = ((sx - cur_x).powi(2) + (sy - cur_y).powi(2)).sqrt();
                        travel_distance += dist;
                        total_distance += dist;
                        lines.push(format!("G0 X{:.3} Y{:.3}", sx, sy));
                        moves.push(GcodeMove {
                            x: sx,
                            y: sy,
                            move_type: "rapid".to_string(),
                            speed: RAPID_SPEED_MM_MIN,
                            power: 0.0,
                        });
                        cur_x = sx;
                        cur_y = sy;
                        lines.push(format!("{} S0", power_cmd)); // safety leadin: path start
                        let mut pen = CutPen {
                            last: (sx, sy),
                            speed: speed_mm_min,
                            s: effective_s_max,
                            move_type: "cut",
                        };
                        if entry.is_some() {
                            // Lead-in: burn from the entry point to the path's first point
                            let d = ((gpts[0].0 - sx).powi(2) + (gpts[0].1 - sy).powi(2)).sqrt();
                            cut_distance += d;
                            total_distance += d;
                            pen.cut(&mut lines, &mut moves, gpts[0].0, gpts[0].1);
                            cur_x = gpts[0].0;
                            cur_y = gpts[0].1;
                        }

                        // Cut along path with perforation or tab support
                        // Perforation takes priority over tabs (mutually exclusive)
                        let perf_cut = layer.perforation_cut;
                        let perf_skip = layer.perforation_skip;
                        let perf_enabled = perf_cut > 0.0 && perf_skip > 0.0;

                        let tab_spacing = layer.tab_spacing;
                        let tab_width = layer.tab_width;
                        let tabs_enabled = !perf_enabled && tab_spacing > 0.0 && tab_width > 0.0;

                        let mut laser_on = true;
                        let mut next_toggle_dist = if perf_enabled {
                            perf_cut // first toggle: end of first cut segment
                        } else if tabs_enabled {
                            tab_spacing
                        } else {
                            f64::MAX
                        };

                        for i in 1..gpts.len() {
                            let px = gpts[i].0;
                            let py = gpts[i].1;
                            let seg_start_dist = cum_dist[i - 1];
                            let seg_end_dist = cum_dist[i];

                            if perf_enabled {
                                // Perforation state machine: alternating cut/skip
                                let seg_dx = px - cur_x;
                                let seg_dy = py - cur_y;
                                let seg_len = ((seg_dx).powi(2) + (seg_dy).powi(2)).sqrt();
                                if seg_len < 0.001 {
                                    continue;
                                }
                                loop {
                                    if next_toggle_dist >= seg_end_dist {
                                        break;
                                    }
                                    // Interpolate toggle point within segment
                                    let t = (next_toggle_dist - seg_start_dist)
                                        / (seg_end_dist - seg_start_dist);
                                    let tx = gpts[i - 1].0 + seg_dx * t;
                                    let ty = gpts[i - 1].1 + seg_dy * t;
                                    let d = ((tx - cur_x).powi(2) + (ty - cur_y).powi(2)).sqrt();
                                    if laser_on {
                                        // End of cut segment
                                        cut_distance += d;
                                        total_distance += d;
                                        pen.cut(&mut lines, &mut moves, tx, ty);
                                        lines.push("M5".to_string());
                                        laser_on = false;
                                        next_toggle_dist += perf_skip;
                                    } else {
                                        // End of skip segment
                                        travel_distance += d;
                                        total_distance += d;
                                        lines.push(format!("G0 X{:.3} Y{:.3}", tx, ty));
                                        moves.push(GcodeMove {
                                            x: tx,
                                            y: ty,
                                            move_type: "rapid".to_string(),
                                            speed: RAPID_SPEED_MM_MIN,
                                            power: 0.0,
                                        });
                                        pen.moved_to(tx, ty);
                                        lines.push(format!("{} S0", power_cmd));
                                        laser_on = true;
                                        next_toggle_dist += perf_cut;
                                    }
                                    cur_x = tx;
                                    cur_y = ty;
                                }
                            } else if tabs_enabled {
                                // Tab state machine (existing logic)
                                let seg_dx = px - cur_x;
                                let seg_dy = py - cur_y;
                                let seg_len = ((seg_dx).powi(2) + (seg_dy).powi(2)).sqrt();
                                if seg_len < 0.001 {
                                    continue;
                                }
                                loop {
                                    if !laser_on {
                                        let tab_end_dist = next_toggle_dist;
                                        if tab_end_dist >= seg_end_dist {
                                            break;
                                        }
                                        let t = (tab_end_dist - seg_start_dist)
                                            / (seg_end_dist - seg_start_dist);
                                        let tx = gpts[i - 1].0 + seg_dx * t;
                                        let ty = gpts[i - 1].1 + seg_dy * t;
                                        let d =
                                            ((tx - cur_x).powi(2) + (ty - cur_y).powi(2)).sqrt();
                                        travel_distance += d;
                                        total_distance += d;
                                        lines.push(format!("G0 X{:.3} Y{:.3}", tx, ty));
                                        moves.push(GcodeMove {
                                            x: tx,
                                            y: ty,
                                            move_type: "rapid".to_string(),
                                            speed: RAPID_SPEED_MM_MIN,
                                            power: 0.0,
                                        });
                                        pen.moved_to(tx, ty);
                                        cur_x = tx;
                                        cur_y = ty;
                                        lines.push(format!("{} S0", power_cmd));
                                        laser_on = true;
                                        next_toggle_dist = tab_end_dist + tab_spacing;
                                    } else {
                                        if next_toggle_dist >= seg_end_dist {
                                            break;
                                        }
                                        let t = (next_toggle_dist - seg_start_dist)
                                            / (seg_end_dist - seg_start_dist);
                                        let tx = gpts[i - 1].0 + seg_dx * t;
                                        let ty = gpts[i - 1].1 + seg_dy * t;
                                        let d =
                                            ((tx - cur_x).powi(2) + (ty - cur_y).powi(2)).sqrt();
                                        cut_distance += d;
                                        total_distance += d;
                                        pen.cut(&mut lines, &mut moves, tx, ty);
                                        cur_x = tx;
                                        cur_y = ty;
                                        lines.push("M5".to_string());
                                        laser_on = false;
                                        next_toggle_dist += tab_width;
                                    }
                                }
                            }

                            // Cut (or rapid) to segment endpoint
                            if laser_on {
                                let d = ((px - cur_x).powi(2) + (py - cur_y).powi(2)).sqrt();
                                cut_distance += d;
                                total_distance += d;
                                pen.cut(&mut lines, &mut moves, px, py);
                            } else {
                                let d = ((px - cur_x).powi(2) + (py - cur_y).powi(2)).sqrt();
                                travel_distance += d;
                                total_distance += d;
                                lines.push(format!("G0 X{:.3} Y{:.3}", px, py));
                                moves.push(GcodeMove {
                                    x: px,
                                    y: py,
                                    move_type: "rapid".to_string(),
                                    speed: RAPID_SPEED_MM_MIN,
                                    power: 0.0,
                                });
                                pen.moved_to(px, py);
                            }
                            cur_x = px;
                            cur_y = py;
                        }

                        // Overcut: extend past start for closed paths
                        let overcut = layer.overcut;
                        if overcut > 0.0 && path.closed && gpts.len() >= 3 {
                            // Continue along the path direction from the start
                            let dx = gpts[1].0 - gpts[0].0;
                            let dy = gpts[1].1 - gpts[0].1;
                            let seg_len = (dx * dx + dy * dy).sqrt();
                            if seg_len > 0.001 {
                                let ext = overcut.min(seg_len);
                                let ox = gpts[0].0 + dx / seg_len * ext;
                                let oy = gpts[0].1 + dy / seg_len * ext;
                                if !laser_on {
                                    lines.push(format!("{} S0", power_cmd));
                                }
                                cut_distance += ext;
                                total_distance += ext;
                                pen.cut(&mut lines, &mut moves, ox, oy);
                                cur_x = ox;
                                cur_y = oy;
                            }
                        }

                        // Lead-out: extend past end
                        let lead_out = layer.lead_out;
                        if lead_out > 0.0 && gpts.len() >= 2 {
                            let n = gpts.len();
                            let dx = gpts[n - 1].0 - gpts[n - 2].0;
                            let dy = gpts[n - 1].1 - gpts[n - 2].1;
                            let seg_len = (dx * dx + dy * dy).sqrt();
                            if seg_len > 0.001 {
                                let lox = gpts[n - 1].0 + dx / seg_len * lead_out;
                                let loy = gpts[n - 1].1 + dy / seg_len * lead_out;
                                if !laser_on {
                                    lines.push(format!("{} S0", power_cmd));
                                }
                                cut_distance += lead_out;
                                total_distance += lead_out;
                                pen.cut(&mut lines, &mut moves, lox, loy);
                                cur_x = lox;
                                cur_y = loy;
                            }
                        }

                        // Laser off
                        lines.push("M5".to_string());
                    }
                }
                "fill" => {
                    // Raster engrave mode
                    lines.push(format!(
                        "; Engrave: {} ({}% @ {}mm/min, interval {}mm)",
                        obj.id, layer.power, layer.speed, layer.interval
                    ));

                    // P2-A Fix #6: fill mode engraves the full AABB unclipped. Guard against
                    // non-rectangular paths — the TS routing should send these to maskFill.
                    // Accept: no paths (primitive rect/ellipse), or a single closed 4-point path
                    // (rectangle). Reject: multiple paths, open paths, or >4-point shapes.
                    if !obj.paths.is_empty() {
                        let is_rect = obj.paths.len() == 1
                            && obj.paths[0].closed
                            && obj.paths[0].points.len() == 4;
                        if !is_rect {
                            eprintln!(
                                "[gcode_gen] fill mode skipped '{}': non-rectangular paths \
                                 (use maskFill for compound/non-rect shapes)",
                                obj.id
                            );
                            lines.push(format!(
                                "; fill skipped: non-rectangular paths for '{}' (use maskFill)",
                                obj.id
                            ));
                            continue;
                        }
                    }

                    let interval = limits::validated_interval(if layer.interval > 0.0 {
                        layer.interval
                    } else {
                        0.1
                    });
                    let overscan = layer.overscan.max(0.0);
                    let scanning_offset = layer.scanning_offset;

                    // Combine object rotation + layer scan angle + per-pass angle increment
                    let obj_rot = if obj.rotation.abs() > 0.001 {
                        obj.rotation.to_radians()
                    } else {
                        0.0
                    };
                    let layer_angle = layer.scan_angle.to_radians()
                        + (pass as f64) * layer.angle_increment.to_radians();
                    let rotation_rad = obj_rot + layer_angle;
                    let center_x = obj.x + obj.width / 2.0;
                    let center_y = obj.y + obj.height / 2.0;

                    // Scan lines are laid in a frame that transform_to_grbl turns by
                    // +rotation_rad. The rectangle turned by the object's rotation
                    // lies in that frame at -layer_angle: with no scan angle it is
                    // the object's own box, whatever the rotation. With one, the box
                    // round the turned-back corners bounds the lines and each line
                    // is then cut to the rectangle, so only the lines turn.
                    let angled = layer_angle.abs() > 1e-6;
                    let clip = angled.then(|| RectClip {
                        cos: layer_angle.cos(),
                        sin: layer_angle.sin(),
                        half_w: obj.width / 2.0,
                        half_h: obj.height / 2.0,
                    });
                    let (x_min, x_max, y_min, y_max) = if angled {
                        let corners = [
                            (obj.x, obj.y),
                            (obj.x + obj.width, obj.y),
                            (obj.x + obj.width, obj.y + obj.height),
                            (obj.x, obj.y + obj.height),
                        ];
                        let cos_r = (-layer_angle).cos();
                        let sin_r = (-layer_angle).sin();
                        let rotated: Vec<(f64, f64)> = corners
                            .iter()
                            .map(|&(px, py)| {
                                let dx = px - center_x;
                                let dy = py - center_y;
                                (
                                    center_x + dx * cos_r - dy * sin_r,
                                    center_y + dx * sin_r + dy * cos_r,
                                )
                            })
                            .collect();
                        let rx_min = rotated
                            .iter()
                            .map(|&(x, _)| x)
                            .fold(f64::INFINITY, f64::min);
                        let rx_max = rotated
                            .iter()
                            .map(|&(x, _)| x)
                            .fold(f64::NEG_INFINITY, f64::max);
                        let ry_min = rotated
                            .iter()
                            .map(|&(_, y)| y)
                            .fold(f64::INFINITY, f64::min);
                        let ry_max = rotated
                            .iter()
                            .map(|&(_, y)| y)
                            .fold(f64::NEG_INFINITY, f64::max);
                        (rx_min, rx_max, ry_min, ry_max)
                    } else {
                        (obj.x, obj.x + obj.width, obj.y, obj.y + obj.height)
                    };

                    let scan_params = ScanLineParams {
                        overscan,
                        scanning_offset,
                        interval,
                        bidirectional: layer.bidirectional,
                        speed_mm_min,
                        s_max: effective_s_max, // P2-A Fix #5: use floored s_max
                        power_cmd: power_cmd.to_string(),
                        workspace_height,
                        origin_top,
                        rotation_rad,
                        center_x,
                        center_y,
                        clip,
                    };

                    let fill_order = layer.fill_order.as_deref();

                    // Horizontal scan lines
                    generate_scan_lines(
                        &scan_params,
                        &mut lines,
                        &mut moves,
                        &mut cut_distance,
                        &mut travel_distance,
                        &mut total_distance,
                        &mut cur_x,
                        &mut cur_y,
                        x_min,
                        x_max,
                        y_min,
                        y_max,
                        false,
                        fill_order,
                    );

                    // Cross-hatch: vertical scan lines
                    if layer.cross_hatch {
                        lines.push("; Cross-hatch pass".to_string());
                        generate_scan_lines(
                            &scan_params,
                            &mut lines,
                            &mut moves,
                            &mut cut_distance,
                            &mut travel_distance,
                            &mut total_distance,
                            &mut cur_x,
                            &mut cur_y,
                            y_min,
                            y_max,
                            x_min,
                            x_max,
                            true,
                            fill_order,
                        );
                    }
                }
                "offsetFill" => {
                    // Offset fill mode: concentric paths spiraling inward
                    lines.push(format!(
                        "; Offset Fill: {} ({}% @ {}mm/min, interval {}mm)",
                        obj.id, layer.power, layer.speed, layer.interval
                    ));

                    let interval = if layer.interval > 0.0 {
                        layer.interval
                    } else {
                        0.5
                    };

                    // Build polygons from object geometry -- iterate all paths
                    let paths_to_offset: Vec<PathSegment> = if obj.paths.is_empty() {
                        vec![object_to_path(obj)]
                    } else {
                        obj.paths
                            .iter()
                            .map(|p| {
                                let mut seg = p.clone();
                                rotate_segment(&mut seg, obj);
                                seg
                            })
                            .collect()
                    };

                    // F8: no bulk M3 here — laser is enabled per-ring, off between rings.
                    // This prevents G0 rapids between rings from firing the laser under $32=0.

                    for path in &paths_to_offset {
                        if path.points.len() < 3 {
                            continue;
                        }

                        let polygon: Vec<super::gcode_gen::Point> = path
                            .points
                            .iter()
                            .map(|p| Point { x: p.x, y: p.y })
                            .collect();

                        let rings = super::offset::generate_offset_rings(&polygon, interval);

                        for ring in &rings {
                            if ring.len() < 2 {
                                continue;
                            }

                            // Laser off before rapid — safe traverse between rings (F8)
                            lines.push("M5".to_string());

                            // Rapid to ring start
                            let (rsx, rsy) = (ring[0].x, fy(ring[0].y));
                            let dist = ((rsx - cur_x).powi(2) + (rsy - cur_y).powi(2)).sqrt();
                            travel_distance += dist;
                            total_distance += dist;
                            lines.push(format!("G0 X{:.3} Y{:.3}", rsx, rsy));
                            moves.push(GcodeMove {
                                x: rsx,
                                y: rsy,
                                move_type: "rapid".to_string(),
                                speed: RAPID_SPEED_MM_MIN,
                                power: 0.0,
                            });
                            cur_x = rsx;
                            cur_y = rsy;
                            let mut oring = CutPen {
                                last: (rsx, rsy),
                                speed: speed_mm_min,
                                s: effective_s_max,
                                move_type: "cut",
                            };

                            // Laser on before cutting this ring (F8)
                            // Mode at S0; power rides on the G1 words below (safety engine-arm)
                            lines.push(format!("{} S0", power_cmd));

                            // Cut along ring
                            for pt in ring.iter().skip(1) {
                                let (px, py) = (pt.x, fy(pt.y));
                                let d = ((px - cur_x).powi(2) + (py - cur_y).powi(2)).sqrt();
                                cut_distance += d;
                                total_distance += d;
                                oring.cut(&mut lines, &mut moves, px, py);
                                cur_x = px;
                                cur_y = py;
                            }

                            // Close the ring
                            let (cfx, cfy) = (ring[0].x, fy(ring[0].y));
                            let d = ((cfx - cur_x).powi(2) + (cfy - cur_y).powi(2)).sqrt();
                            if d > 0.001 {
                                cut_distance += d;
                                total_distance += d;
                                oring.cut(&mut lines, &mut moves, cfx, cfy);
                                cur_x = cfx;
                                cur_y = cfy;
                            }
                        }
                    }

                    lines.push("M5".to_string());
                }
                "maskFill" => {
                    // Hole-aware bitmap-mask scanline fill (Phase 2).
                    //
                    // Even-odd fill rule: winding direction is IRRELEVANT here — do NOT
                    // re-add CCW import normalization (Fix-2 in ImageTraceDialog) when
                    // debugging hole issues. If a counter still burns, check the EvenOdd
                    // probe test or the alpha-threshold in mask_fill.rs.
                    lines.push(format!(
                        "; Mask Fill: {} ({}% @ {}mm/min, interval {}mm)",
                        obj.id, layer.power, layer.speed, layer.interval
                    ));

                    let interval = limits::validated_interval(if layer.interval > 0.0 {
                        layer.interval
                    } else {
                        0.1
                    });

                    // Combine object rotation + scan angle + per-pass increment.
                    // Matches the "fill" arm's rotation convention exactly.
                    let obj_rot = if obj.rotation.abs() > 0.001 {
                        obj.rotation.to_radians()
                    } else {
                        0.0
                    };
                    let layer_angle = layer.scan_angle.to_radians()
                        + (pass as f64) * layer.angle_increment.to_radians();
                    let rotation_rad = obj_rot + layer_angle;

                    // Rasterize the compound shape to an even-odd binary mask.
                    // obj.paths are NOT pre-rotated (rotate_segment is the vector arm):
                    // obj.rotation is carried via rotation_rad into scan_mask_to_gcode,
                    // which rotates each output coordinate about the box centre.
                    // shape_for_scan turns the points back by the layer angle first, so
                    // that angle turns the lines and not the shape, and grows the box
                    // about the same centre where a curve reaches past it.
                    let reshaped = super::mask_fill::shape_for_scan(obj, interval, layer_angle);
                    let shape = reshaped.as_ref().unwrap_or(obj);
                    let mask_result = super::mask_fill::fill_compound_mask(shape, interval);

                    match mask_result {
                        Err(e) if e.contains("limit exceeded") => {
                            // Resource limit hit — the job is too large. Fail loudly
                            // rather than silently producing an incomplete cut.
                            return Err(e);
                        }
                        Err(e) => {
                            // Degenerate / empty mask (critic must-fix #3): skip + warn.
                            // Do not silently emit nothing — log the warning and continue.
                            // This preserves the job for all other objects.
                            eprintln!("[gcode_gen] maskFill skipped '{}': {}", obj.id, e);
                            lines.push(format!("; maskFill skipped: {}", e));
                        }
                        Ok((pixels, mask_w, mask_h, origin_x, origin_y)) => {
                            // Check for all-background mask (degenerate input after dilation)
                            let has_content = pixels.contains(&0);
                            if !has_content {
                                eprintln!(
                                    "[gcode_gen] maskFill: '{}' produced all-background mask \
                                     (zero-area path after thin-stroke dilation). Skipping.",
                                    obj.id
                                );
                                lines.push(format!(
                                    "; maskFill skipped: all-background mask for '{}'",
                                    obj.id
                                ));
                            } else {
                                let scan_params = super::mask_fill::MaskScanParams {
                                    origin_x,
                                    origin_y,
                                    width_mm: shape.width,
                                    height_mm: shape.height,
                                    interval,
                                    overscan: layer.overscan.max(0.0),
                                    bidirectional: layer.bidirectional,
                                    scanning_offset: layer.scanning_offset,
                                    speed_mm_min,
                                    s_max,
                                    s_min: 0.0, // maskFill is always binary (constant power per run)
                                    power_cmd: power_cmd.to_string(),
                                    workspace_height,
                                    origin_top,
                                    rotation_rad,
                                    passes: 1, // outer pass loop already handles multi-pass
                                    grayscale_pixels: None, // maskFill uses binary fill
                                    scan_motion: layer.scan_motion.clone(),
                                };

                                match super::mask_fill::scan_mask_to_gcode(
                                    &pixels,
                                    mask_w,
                                    mask_h,
                                    &scan_params,
                                ) {
                                    Ok(scan_result) => {
                                        for line in scan_result.gcode.lines() {
                                            lines.push(line.to_string());
                                        }
                                        cut_distance += scan_result.cut_distance;
                                        travel_distance += scan_result.travel_distance;
                                        total_distance += scan_result.total_distance;
                                        if let Some(last) = scan_result.moves.last() {
                                            cur_x = last.x;
                                            cur_y = last.y;
                                        }
                                        moves.extend(scan_result.moves);
                                        // The raster scanner leaves the laser enabled (no M5, by
                                        // design); the next object must not inherit it.
                                        lines.push("M5".to_string()); // seal the mask fill
                                    }
                                    Err(e) if e.contains("limit exceeded") => {
                                        // As for the mask above: never a job with
                                        // this shape quietly missing from it.
                                        return Err(e);
                                    }
                                    Err(e) => {
                                        eprintln!(
                                            "[gcode_gen] maskFill scan error for '{}': {}",
                                            obj.id, e
                                        );
                                        lines.push(format!("; maskFill scan error: {}", e));
                                    }
                                }
                            }
                        }
                    }
                }
                other => {
                    let unknown_mode_err =
                        format!("unknown layer mode '{}' on object '{}'", other, obj.id);
                    return Err(unknown_mode_err);
                }
            }

            lines.push(String::new());
        }
    }

    // Footer
    // NOTE: assembleGcode() in gcodeGen.ts strips everything from
    // "; KERF:FOOTER_BEGIN" onward when merging multi-layer fragments.
    // If you change any footer line, update stripFraming() in gcodeGen.ts.
    lines.push("; KERF:FOOTER_BEGIN".to_string());
    lines.push("M5 ; laser off".to_string());
    lines.push("G0 X0 Y0 ; return home".to_string());
    lines.push("M2 ; program end".to_string());

    // Time estimation
    // Account for acceleration: assume 200mm/s^2 default GRBL accel
    let accel = 200.0_f64; // mm/s^2
    let estimated_time = estimate_time(&moves, accel);

    // Check move count against the cap before returning.
    if let Err(e) = limits::check_move_count(moves.len()) {
        return Err(format!("{}", e));
    }

    Ok(GcodeResult {
        gcode: lines.join("\n"),
        moves,
        total_distance,
        cut_distance,
        travel_distance,
        estimated_time_secs: estimated_time,
        line_count: lines.len(),
    })
}

/// Rotate a point around a center
pub(crate) fn rotate_point(px: f64, py: f64, cx: f64, cy: f64, angle_rad: f64) -> Point {
    let dx = px - cx;
    let dy = py - cy;
    Point {
        x: cx + dx * angle_rad.cos() - dy * angle_rad.sin(),
        y: cy + dx * angle_rad.sin() + dy * angle_rad.cos(),
    }
}

/// Apply rotation to all points in a path segment
pub(crate) fn rotate_segment(segment: &mut PathSegment, obj: &CutObject) {
    if obj.rotation.abs() > 0.001 {
        let cx = obj.x + obj.width / 2.0;
        let cy = obj.y + obj.height / 2.0;
        let rad = obj.rotation.to_radians();
        for pt in &mut segment.points {
            let rotated = rotate_point(pt.x, pt.y, cx, cy, rad);
            pt.x = rotated.x;
            pt.y = rotated.y;
        }
    }
}

/// Convert object geometry to a path (with rotation applied).
/// pub(crate) so optimizer.rs can reuse the same geometry for containment checks,
/// ensuring containment is computed on identical geometry to what is actually cut.
pub(crate) fn object_to_path(obj: &CutObject) -> PathSegment {
    let mut segment = match obj.obj_type.as_str() {
        "rectangle" => {
            let x = obj.x;
            let y = obj.y;
            let w = obj.width;
            let h = obj.height;

            let is_rounded = obj.corner_radius.is_some_and(|r| r > 0.0);
            if is_rounded {
                let r = obj.corner_radius.unwrap().min(w / 2.0).min(h / 2.0);
                let mut points = Vec::new();
                points.push(Point { x: x + r, y });
                points.push(Point { x: x + w - r, y });
                arc_points(&mut points, x + w - r, y + r, r, -90.0, 0.0, 8);
                points.push(Point {
                    x: x + w,
                    y: y + h - r,
                });
                arc_points(&mut points, x + w - r, y + h - r, r, 0.0, 90.0, 8);
                points.push(Point { x: x + r, y: y + h });
                arc_points(&mut points, x + r, y + h - r, r, 90.0, 180.0, 8);
                points.push(Point { x, y: y + r });
                arc_points(&mut points, x + r, y + r, r, 180.0, 270.0, 8);
                PathSegment {
                    points,
                    closed: true,
                }
            } else {
                PathSegment {
                    points: vec![
                        Point { x, y },
                        Point { x: x + w, y },
                        Point { x: x + w, y: y + h },
                        Point { x, y: y + h },
                    ],
                    closed: true,
                }
            }
        }
        "ellipse" => {
            let cx = obj.x + obj.width / 2.0;
            let cy = obj.y + obj.height / 2.0;
            let rx = obj.width / 2.0;
            let ry = obj.height / 2.0;
            let segments = 64;
            let mut points = Vec::with_capacity(segments);
            for i in 0..segments {
                let angle = 2.0 * std::f64::consts::PI * (i as f64) / (segments as f64);
                points.push(Point {
                    x: cx + rx * angle.cos(),
                    y: cy + ry * angle.sin(),
                });
            }
            PathSegment {
                points,
                closed: true,
            }
        }
        "line" => PathSegment {
            points: vec![
                Point { x: obj.x, y: obj.y },
                Point {
                    x: obj.x + obj.width,
                    y: obj.y + obj.height,
                },
            ],
            closed: false,
        },
        other => {
            eprintln!(
                "[gcode_gen] object_to_path: unknown obj_type '{}' for '{}'",
                other, obj.id
            );
            PathSegment {
                points: vec![],
                closed: false,
            }
        }
    };

    rotate_segment(&mut segment, obj);
    segment
}

/// Generate arc points for rounded corners
fn arc_points(
    points: &mut Vec<Point>,
    cx: f64,
    cy: f64,
    r: f64,
    start_deg: f64,
    end_deg: f64,
    segments: usize,
) {
    let start_rad = start_deg.to_radians();
    let end_rad = end_deg.to_radians();
    for i in 0..=segments {
        let t = i as f64 / segments as f64;
        let angle = start_rad + (end_rad - start_rad) * t;
        points.push(Point {
            x: cx + r * angle.cos(),
            y: cy + r * angle.sin(),
        });
    }
}

/// Estimate job time accounting for acceleration curves
fn estimate_time(moves: &[GcodeMove], accel: f64) -> f64 {
    let mut total_time = 0.0_f64;
    let mut prev_x = 0.0_f64;
    let mut prev_y = 0.0_f64;

    for m in moves {
        let dist = ((m.x - prev_x).powi(2) + (m.y - prev_y).powi(2)).sqrt();
        if dist < 0.001 {
            prev_x = m.x;
            prev_y = m.y;
            continue;
        }

        let max_speed = m.speed / 60.0; // mm/min to mm/s

        // Time with trapezoidal acceleration profile
        // Distance to accelerate to max speed: d = v^2 / (2*a)
        let accel_dist = max_speed * max_speed / (2.0 * accel);

        if dist < 2.0 * accel_dist {
            // Triangle profile: never reaches max speed
            // t = 2 * sqrt(d / a)
            total_time += 2.0 * (dist / accel).sqrt();
        } else {
            // Trapezoidal: accel + cruise + decel
            let accel_time = max_speed / accel;
            let cruise_dist = dist - 2.0 * accel_dist;
            let cruise_time = cruise_dist / max_speed;
            total_time += 2.0 * accel_time + cruise_time;
        }

        prev_x = m.x;
        prev_y = m.y;
    }

    total_time
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_layer_line() -> CutLayer {
        CutLayer {
            mode: "line".to_string(),
            power: 100.0,
            power_min: 0.0,
            speed: 1200.0, // mm/min (was 20 mm/s before unit switch)
            passes: 1,
            power_mode: "constant".to_string(),
            interval: 0.1,
            air_assist: true,
            cut_inner_first: true,
            dither: "floydSteinberg".to_string(),
            scan_angle: 0.0,
            angle_increment: 0.0,
            overcut: 0.0,
            lead_in: 0.0,
            lead_out: 0.0,
            overscan: 0.0,
            bidirectional: true,
            cross_hatch: false,
            scanning_offset: 0.0,
            tab_spacing: 0.0,
            tab_width: 0.0,
            perforation_cut: 0.0,
            perforation_skip: 0.0,
            power_curve: None,
            fill_order: None,
            newsprint_cell_size: None,
            newsprint_angle: None,
            scan_motion: None,
        }
    }

    fn make_rect_obj(id: &str, x: f64, y: f64, w: f64, h: f64, layer: CutLayer) -> CutObject {
        CutObject {
            id: id.to_string(),
            obj_type: "rectangle".to_string(),
            x,
            y,
            width: w,
            height: h,
            paths: vec![],
            layer,
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: None,
        }
    }

    // TN1a — Y-flip convention: a 10mm square at (0,0) in a 100mm workspace.
    // Design-space Y goes up; GRBL Y goes down. Y-flip: grbl_y = workspace_height - design_y.
    // For a 10×10 square at (0,0): corners are (0,0),(10,0),(10,10),(0,10) in design space.
    // After Y-flip in a 100mm workspace: (0,100),(10,100),(10,90),(0,90).
    // The G-code cuts should visit these flipped Y coords.
    #[test]
    fn tn1a_y_flip_10mm_square() {
        let workspace_height = 100.0;
        let obj = make_rect_obj("sq", 0.0, 0.0, 10.0, 10.0, make_layer_line());
        let result =
            generate_gcode(&[obj], workspace_height, 1000.0, false).expect("generate_gcode");
        let gcode = &result.gcode;

        // Rapid to first corner (0,0) design → (0,100) grbl
        assert!(
            gcode.contains("G0 X0.000 Y100.000"),
            "Expected G0 to (0,100); got:\n{}",
            gcode
        );
        // After closing, should visit (10,100)
        assert!(
            gcode.contains("Y100.000") && gcode.contains("X10.000"),
            "Expected cut moves at Y=100 (bottom edge flipped); got:\n{}",
            gcode
        );
        // Top of square in design = y=10 → grbl y = 100-10 = 90
        assert!(
            gcode.contains("Y90.000"),
            "Expected Y90 for top edge (design y=10 flipped); got:\n{}",
            gcode
        );
    }

    // TN1b — perforation toggle: 2mm cut / 1mm skip on a 10mm line.
    // Expected: alternating G1 (cut) / G0 (skip) pattern with M5 between.
    #[test]
    fn tn1b_perforation_toggle() {
        let mut layer = make_layer_line();
        layer.perforation_cut = 2.0;
        layer.perforation_skip = 1.0;
        // 10mm horizontal line at y=0 in 100mm workspace
        let obj = CutObject {
            id: "perf".to_string(),
            obj_type: "line".to_string(),
            x: 0.0,
            y: 50.0,
            width: 10.0,
            height: 0.0,
            paths: vec![PathSegment {
                points: vec![Point { x: 0.0, y: 50.0 }, Point { x: 10.0, y: 50.0 }],
                closed: false,
            }],
            layer,
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: None,
        };
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        let gcode = &result.gcode;
        // Should contain an M5 (laser off between perforations) beyond the final M5
        let m5_count = gcode.matches("M5").count();
        assert!(
            m5_count >= 2,
            "Expected at least 2 M5 commands (one per skip + final); got {} in:\n{}",
            m5_count,
            gcode
        );
        // Should also contain a G0 (rapid for the skip segment)
        assert!(
            gcode.matches("G0 X").count() >= 2,
            "Expected at least 2 G0 moves (lead-in + skip); got:\n{}",
            gcode
        );
    }

    // TN1c — tab insertion: 5mm spacing, 1mm tab on a 10mm line.
    // Tabs create a rapid (laser off) segment, then re-enable.
    #[test]
    fn tn1c_tab_insertion() {
        let mut layer = make_layer_line();
        layer.tab_spacing = 5.0;
        layer.tab_width = 1.0;
        let obj = CutObject {
            id: "tabs".to_string(),
            obj_type: "line".to_string(),
            x: 0.0,
            y: 50.0,
            width: 10.0,
            height: 0.0,
            paths: vec![PathSegment {
                points: vec![Point { x: 0.0, y: 50.0 }, Point { x: 10.0, y: 50.0 }],
                closed: false,
            }],
            layer,
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: None,
        };
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        let gcode = &result.gcode;
        // Should have M5 for the tab gap
        assert!(
            gcode.contains("M5"),
            "Expected M5 for tab gap; got:\n{}",
            gcode
        );
    }

    // TN1d — lead-in/out: a path with lead-in 2mm must emit a G0 approach before
    // laser-on G1, and lead-out extends past the path end.
    #[test]
    fn tn1d_lead_in_out_present() {
        let mut layer = make_layer_line();
        layer.lead_in = 2.0;
        layer.lead_out = 2.0;
        let obj = make_rect_obj("rect", 10.0, 10.0, 20.0, 20.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        let gcode = &result.gcode;
        // Lead-in: there should be a rapid to a point offset from the first corner,
        // then a G1 to the first corner, then the M3/M4 + path cut.
        // At minimum the gcode should have more than the bare minimum G0/G1 sequence
        let g0_count = gcode.matches("G0 X").count();
        let g1_count = gcode.matches("G1 X").count();
        assert!(
            g0_count >= 2,
            "Expected multiple G0 moves (home + lead-in approach); got:\n{}",
            gcode
        );
        assert!(
            g1_count >= 2,
            "Expected G1 for lead-in cut + path cuts; got:\n{}",
            gcode
        );
    }

    // F8 — offsetFill: each ring's G0 rapid is preceded by M5 and followed by
    // the power command. No M3 fires before any G0 between rings.
    #[test]
    fn f8_offset_fill_m5_before_each_ring_rapid() {
        let mut layer = make_layer_line();
        layer.mode = "offsetFill".to_string();
        layer.interval = 0.5;
        // 20×20 square — large enough to produce at least 2 concentric rings
        let obj = make_rect_obj("sq", 0.0, 0.0, 20.0, 20.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        let gcode = &result.gcode;

        // There must be at least 2 rings to validate inter-ring safety
        let g0_count = gcode.matches("G0 X").count();
        assert!(g0_count >= 2, "Expected ≥2 rings; got:\n{}", gcode);

        // Every G0 rapid must be preceded by M5 (no active laser across rapids)
        let lines: Vec<&str> = gcode.lines().collect();
        for (i, line) in lines.iter().enumerate() {
            if line.starts_with("G0 X") && !line.contains("Y0") {
                // skip final G0 home
                // Scan backward for the nearest M5 or power command before this G0
                let mut found_m5 = false;
                let mut found_power = false;
                for j in (0..i).rev() {
                    if lines[j].starts_with("M5") {
                        found_m5 = true;
                        break;
                    }
                    if lines[j].starts_with("M3") || lines[j].starts_with("M4") {
                        found_power = true;
                        break;
                    }
                }
                assert!(
                    found_m5 && !found_power,
                    "Expected M5 immediately before G0 at line {i}: {line}\nFull G-code:\n{gcode}"
                );
            }
        }

        // Every cut segment (G1 X) must be preceded by a power command (M3/M4) before any G0
        for (i, line) in lines.iter().enumerate() {
            if line.starts_with("G1 X") {
                let mut found_power = false;
                let mut found_g0 = false;
                for j in (0..i).rev() {
                    if lines[j].starts_with("M3") || lines[j].starts_with("M4") {
                        found_power = true;
                        break;
                    }
                    if lines[j].starts_with("G0 X") {
                        found_g0 = true;
                    }
                    // Stop scan at object header comment
                    if lines[j].starts_with("; Offset Fill:") {
                        break;
                    }
                }
                let _ = found_g0; // presence of G0 is expected between power and G1
                assert!(found_power,
                    "Expected power command (M3/M4) before G1 at line {i}: {line}\nFull G-code:\n{gcode}");
            }
        }
    }

    // F10 / TF-11: a scan angle turns the lines, never the shape. A 10 x 10
    // square at 45 degrees burns inside itself and reaches all four sides.
    #[test]
    fn f10_fill_scan_angle_turns_lines_inside_the_square() {
        let mut layer = make_layer_line();
        layer.mode = "fill".to_string();
        layer.scan_angle = 45.0;
        layer.interval = 0.5;
        // 10x10 square at (0,0); in a 100 mm workspace it sits at machine Y 90..100.
        let obj = make_rect_obj("sq", 0.0, 0.0, 10.0, 10.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");

        // Both ends of every burning move.
        let mut ends: Vec<(f64, f64)> = Vec::new();
        let mut from = (0.0, 0.0);
        for m in &result.moves {
            if m.power > 0.0 {
                ends.push(from);
                ends.push((m.x, m.y));
            }
            from = (m.x, m.y);
        }
        assert!(!ends.is_empty(), "nothing burns:\n{}", result.gcode);
        for &(x, y) in &ends {
            assert!(
                (-0.001..=10.001).contains(&x) && (89.999..=100.001).contains(&y),
                "burns outside the square at ({x:.3}, {y:.3})\n{}",
                result.gcode
            );
        }
        let x_min = ends.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
        let x_max = ends.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
        let y_min = ends.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
        let y_max = ends.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max);
        assert!(
            x_min <= 0.5 && x_max >= 9.5 && y_min <= 90.5 && y_max >= 99.5,
            "does not reach all four sides: x {x_min:.3}..{x_max:.3} y {y_min:.3}..{y_max:.3}"
        );
    }

    // SPEED-UNIT — after the mm/s → mm/min canonical switch, the ×60 multiplier
    // is gone: a layer at 1200 mm/min must emit F1200 (not F72000).
    // The ×60 line was at gcode_gen.rs:322 and has been removed; these tests
    // are the regression guard.
    #[test]
    fn speed_unit_1200mmmin_emits_f1200() {
        let mut layer = make_layer_line();
        layer.speed = 1200.0; // mm/min — LightBurn-equivalent of 20 mm/s
        let obj = make_rect_obj("r", 0.0, 0.0, 10.0, 10.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        assert!(
            result.gcode.contains("F1200"),
            "Expected F1200 for 1200 mm/min layer; got:\n{}",
            result.gcode
        );
        assert!(
            !result.gcode.contains("F72000"),
            "F72000 indicates leftover ×60 multiply; got:\n{}",
            result.gcode
        );
    }

    // LightBurn parity — the cut that prompted the unit switch:
    // plywood at 480 mm/min, 60% power must emit F480.
    /// MUST-FIX 4: Serde round-trip — CutObject with >1 PathSegment must survive
    /// serialize → deserialize intact.
    ///
    /// Before this PR, the frontend never emitted multi-path CutObjects (single
    /// contour only). The maskFill dispatch arm is the first code path that expects
    /// `obj.paths` to carry multiple contours (compound shapes, glyphs). If the
    /// Tauri IPC layer silently drops path segments the maskFill engrave is silently
    /// wrong — only the first contour is rasterized, so holes and dropout-prone glyphs
    /// look correct in tests but fail in production.
    ///
    /// This test serializes a CutObject with 3 PathSegments (H-shape: left vertical,
    /// right vertical, crossbar) to JSON and back, then asserts all 3 segments and
    /// all their points survive the round-trip.
    #[test]
    fn cutobject_multi_path_serde_roundtrip() {
        let make_rect_path = |x0: f64, y0: f64, x1: f64, y1: f64| PathSegment {
            points: vec![
                Point { x: x0, y: y0 },
                Point { x: x1, y: y0 },
                Point { x: x1, y: y1 },
                Point { x: x0, y: y1 },
            ],
            closed: true,
        };

        let obj = CutObject {
            id: "H-compound".to_string(),
            obj_type: "path".to_string(),
            x: 0.0,
            y: 0.0,
            width: 10.0,
            height: 10.0,
            paths: vec![
                make_rect_path(0.0, 0.0, 2.0, 10.0),  // left vertical
                make_rect_path(8.0, 0.0, 10.0, 10.0), // right vertical
                make_rect_path(0.0, 4.0, 10.0, 6.0),  // crossbar
            ],
            layer: CutLayer {
                mode: "maskFill".to_string(),
                power: 100.0,
                power_min: 0.0,
                speed: 6000.0,
                passes: 1,
                power_mode: "constant".to_string(),
                interval: 1.0,
                air_assist: false,
                cut_inner_first: false,
                dither: "threshold".to_string(),
                scan_angle: 0.0,
                angle_increment: 0.0,
                overcut: 0.0,
                lead_in: 0.0,
                lead_out: 0.0,
                overscan: 0.0,
                bidirectional: false,
                cross_hatch: false,
                scanning_offset: 0.0,
                tab_spacing: 0.0,
                tab_width: 0.0,
                perforation_cut: 0.0,
                perforation_skip: 0.0,
                power_curve: None,
                fill_order: None,
                newsprint_cell_size: None,
                newsprint_angle: None,
                scan_motion: None,
            },
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: None,
        };

        // Serialize to JSON
        let json = serde_json::to_string(&obj).expect("CutObject should serialize to JSON");

        // Deserialize back
        let restored: CutObject = serde_json::from_str(&json)
            .expect("CutObject JSON should deserialize back to CutObject");

        // All 3 path segments must survive
        assert_eq!(
            restored.paths.len(),
            3,
            "Expected 3 PathSegments after round-trip, got {}. \
             IPC or serde is silently dropping compound paths.",
            restored.paths.len()
        );

        // Each segment's point count must be preserved
        for (i, seg) in restored.paths.iter().enumerate() {
            assert_eq!(
                seg.points.len(),
                4,
                "Segment {} should have 4 points after round-trip, got {}",
                i,
                seg.points.len()
            );
            assert!(
                seg.closed,
                "Segment {} should be closed after round-trip",
                i
            );
        }

        // Spot-check a coordinate value that shouldn't be 0.0
        let left_x1 = restored.paths[0].points[1].x;
        assert!(
            (left_x1 - 2.0).abs() < 1e-9,
            "Left vertical segment point[1].x should be 2.0, got {}",
            left_x1
        );
        let crossbar_y0 = restored.paths[2].points[0].y;
        assert!(
            (crossbar_y0 - 4.0).abs() < 1e-9,
            "Crossbar segment point[0].y should be 4.0, got {}",
            crossbar_y0
        );

        // Layer mode must survive (if "maskFill" were coerced to a default the
        // dispatch arm would silently skip the object)
        assert_eq!(
            restored.layer.mode, "maskFill",
            "Layer mode must survive serde round-trip; got '{}'",
            restored.layer.mode
        );
    }

    #[test]
    fn speed_unit_lightburn_parity_480mmmin() {
        let mut layer = make_layer_line();
        layer.speed = 480.0;
        layer.power = 60.0;
        let obj = make_rect_obj("r", 0.0, 0.0, 10.0, 10.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        assert!(
            result.gcode.contains("F480"),
            "Expected F480 for 480 mm/min layer (LightBurn parity); got:\n{}",
            result.gcode
        );
        assert!(
            !result.gcode.contains("F28800"),
            "F28800 indicates leftover ×60 multiply; got:\n{}",
            result.gcode
        );
    }

    // ─────────────────────────────────────────────────────────────────────
    // Part 2 (kerf-hardening-program Relay 1C): additional unit coverage on
    // under-tested pure helpers. These complement the golden corpus
    // (commands::gcode::golden_tests) -- goldens catch ANY change, these
    // localize WHICH property broke.
    // ─────────────────────────────────────────────────────────────────────

    fn make_scan_params(
        rotation_rad: f64,
        center_x: f64,
        center_y: f64,
        origin_top: bool,
        workspace_height: f64,
    ) -> ScanLineParams {
        ScanLineParams {
            overscan: 0.0,
            scanning_offset: 0.0,
            interval: 1.0,
            bidirectional: false,
            speed_mm_min: 1000.0,
            s_max: 1000.0,
            power_cmd: "M3".to_string(),
            workspace_height,
            origin_top,
            rotation_rad,
            center_x,
            center_y,
            clip: None,
        }
    }

    // ─── transform_to_grbl: Y-flip / origin handling ──────────────────────

    #[test]
    fn transform_to_grbl_origin_bottom_flips_y() {
        let params = make_scan_params(0.0, 0.0, 0.0, false, 100.0);
        let (x, y) = transform_to_grbl(5.0, 30.0, &params);
        assert!(
            (x - 5.0).abs() < 1e-9,
            "x should pass through unchanged, got {x}"
        );
        assert!(
            (y - 70.0).abs() < 1e-9,
            "origin-bottom: y should flip to workspace_height - y = 70, got {y}"
        );
    }

    #[test]
    fn transform_to_grbl_origin_top_negates_y() {
        let params = make_scan_params(0.0, 0.0, 0.0, true, 100.0);
        let (x, y) = transform_to_grbl(5.0, 30.0, &params);
        assert!(
            (x - 5.0).abs() < 1e-9,
            "x should pass through unchanged, got {x}"
        );
        assert!(
            (y - (-30.0)).abs() < 1e-9,
            "origin-top: y should negate to -y = -30 (workspace_height irrelevant), got {y}"
        );
    }

    #[test]
    fn transform_to_grbl_rotation_about_center() {
        // 90deg CCW rotation about the origin; origin_top=true isolates the
        // sign flip from the rotation math (y_final = -rotated_y, no
        // workspace_height term to reason about at the same time).
        let params = make_scan_params(std::f64::consts::FRAC_PI_2, 0.0, 0.0, true, 100.0);
        let (x, y) = transform_to_grbl(10.0, 0.0, &params);
        // (10,0) rotated 90deg CCW about (0,0) -> (0,10); origin_top negates y -> (0,-10)
        assert!(
            (x - 0.0).abs() < 1e-9,
            "expected x~0 after 90deg rotation, got {x}"
        );
        assert!(
            (y - (-10.0)).abs() < 1e-9,
            "expected y~-10 after 90deg rotation + origin-top negate, got {y}"
        );
    }

    // ─── collect_scan_segments: fill scan-line math ───────────────────────

    #[test]
    fn collect_scan_segments_count_and_bidirectional_alternation() {
        let mut params = make_scan_params(0.0, 0.0, 0.0, false, 100.0);
        params.interval = 2.0;
        params.bidirectional = true;
        params.scanning_offset = 1.0;

        let segments = collect_scan_segments(&params, 0.0, 10.0, 0.0, 6.0, false);
        // pos steps 0,2,4,6 (all <= line_max=6.0) -> 4 scan lines
        assert_eq!(
            segments.len(),
            4,
            "expected 4 scan lines at interval 2 over [0,6]"
        );

        let forwards: Vec<bool> = segments.iter().map(|s| s.forward).collect();
        assert_eq!(
            forwards,
            vec![true, false, true, false],
            "bidirectional must alternate direction every line"
        );

        // Forward segments run scan_min..scan_max unchanged.
        assert_eq!((segments[0].x_start, segments[0].x_end), (0.0, 10.0));
        // Reverse segments run scan_max+offset..scan_min+offset (flipped, offset applied).
        assert_eq!((segments[1].x_start, segments[1].x_end), (11.0, 1.0));
    }

    // ─── lead-in / lead-out / overcut: exact emitted geometry ─────────────

    #[test]
    fn lead_in_perpendicular_point_exact_for_closed_path() {
        // Closed 10x10 square, lead_in=2mm, workspace_height=100 (fy(y)=100-y).
        // gpts (Y-flipped) = (0,100),(10,100),(10,90),(0,90). First edge
        // (0,100)->(10,100): dx=10,dy=0,len=10. Perpendicular (closed path):
        // nx=-dy/len=0, ny=dx/len=1 -> lead-in point = (0+0*2, 100+1*2) = (0,102).
        let mut layer = make_layer_line();
        layer.lead_in = 2.0;
        let obj = make_rect_obj("sq", 0.0, 0.0, 10.0, 10.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        assert!(
            result.gcode.contains("G0 X0.000 Y102.000"),
            "expected lead-in rapid to perpendicular point (0,102); got:\n{}",
            result.gcode
        );
    }

    #[test]
    fn lead_out_extends_past_end_exact() {
        // Same square, lead_out=3mm. Closing edge (0,90)->(0,100) [Y-flipped]:
        // dx=0,dy=10,len=10 -> lead-out point = (0+0/10*3, 100+10/10*3) = (0,103).
        let mut layer = make_layer_line();
        layer.lead_out = 3.0;
        let obj = make_rect_obj("sq", 0.0, 0.0, 10.0, 10.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        assert!(
            result.gcode.contains("G1 X0.000 Y103.000"),
            "expected lead-out cut extending to (0,103); got:\n{}",
            result.gcode
        );
    }

    #[test]
    fn overcut_extends_past_start_along_path_direction() {
        // Same square, overcut=1.5mm. First edge (0,100)->(10,100): dx=10,dy=0,
        // len=10, ext=min(1.5,10)=1.5 -> overcut point = (0+10/10*1.5, 100+0) = (1.5,100).
        let mut layer = make_layer_line();
        layer.overcut = 1.5;
        let obj = make_rect_obj("sq", 0.0, 0.0, 10.0, 10.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        assert!(
            result.gcode.contains("G1 X1.500 Y100.000"),
            "expected overcut extending 1.5mm past start along first-edge direction; got:\n{}",
            result.gcode
        );
    }

    // ─── offsetFill: rings shrink inward (kerf-offset direction) ──────────

    #[test]
    fn offsetfill_rings_shrink_inward() {
        let mut layer = make_layer_line();
        layer.mode = "offsetFill".to_string();
        layer.interval = 2.0;
        let obj = make_rect_obj("sq", 0.0, 0.0, 20.0, 20.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        let gcode = &result.gcode;

        // Parse ring-by-ring: each ring's cut moves are bounded by M5 (laser
        // off before the rapid to the next ring, per F8). Collect the X-span
        // (bbox width) of each ring's G1 moves and assert successive rings
        // shrink -- i.e. the offset direction is genuinely inward.
        let mut ring_widths: Vec<f64> = Vec::new();
        let mut cur_xs: Vec<f64> = Vec::new();
        for line in gcode.lines() {
            if line.starts_with("M5") {
                if !cur_xs.is_empty() {
                    let min_x = cur_xs.iter().cloned().fold(f64::INFINITY, f64::min);
                    let max_x = cur_xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
                    ring_widths.push(max_x - min_x);
                    cur_xs.clear();
                }
            } else if line.starts_with("G1 X") {
                if let Some(xi) = line.find('X') {
                    if let Some(x) = line[xi + 1..]
                        .split_whitespace()
                        .next()
                        .and_then(|s| s.parse::<f64>().ok())
                    {
                        cur_xs.push(x);
                    }
                }
            }
        }

        assert!(
            ring_widths.len() >= 3,
            "expected at least 3 concentric rings; got {:?}",
            ring_widths
        );
        for pair in ring_widths.windows(2) {
            assert!(
                pair[1] < pair[0],
                "each successive offsetFill ring must shrink inward; widths={:?}",
                ring_widths
            );
        }
    }

    // ─── cross-hatch: second (vertical) pass wiring ───────────────────────

    #[test]
    fn cross_hatch_emits_second_pass_with_comment_and_more_moves() {
        let mut layer = make_layer_line();
        layer.mode = "fill".to_string();
        layer.interval = 5.0;
        layer.cross_hatch = false;
        let obj_no_hatch = make_rect_obj("sq1", 0.0, 0.0, 20.0, 20.0, layer.clone());

        let mut layer_hatch = layer.clone();
        layer_hatch.cross_hatch = true;
        let obj_hatch = make_rect_obj("sq2", 0.0, 0.0, 20.0, 20.0, layer_hatch);

        let no_hatch =
            generate_gcode(&[obj_no_hatch], 50.0, 1000.0, false).expect("generate_gcode");
        let with_hatch = generate_gcode(&[obj_hatch], 50.0, 1000.0, false).expect("generate_gcode");

        assert!(
            !no_hatch.gcode.contains("; Cross-hatch pass"),
            "cross_hatch=false must not emit the cross-hatch marker"
        );
        assert!(
            with_hatch.gcode.contains("; Cross-hatch pass"),
            "cross_hatch=true must emit the cross-hatch marker"
        );

        let moves_no = no_hatch.gcode.matches("G1 X").count();
        let moves_hatch = with_hatch.gcode.matches("G1 X").count();
        assert!(
            moves_hatch > moves_no,
            "cross-hatch pass must add additional scan moves (no_hatch={moves_no}, with_hatch={moves_hatch})"
        );
    }

    // ─── perforation vs tabs: documented mutual-exclusion priority ───────

    #[test]
    fn perforation_takes_priority_over_tabs_when_both_set() {
        // Both perforation AND tab settings configured on the same path.
        // Production code documents perforation as taking priority over tabs
        // (mutually exclusive): `tabs_enabled = !perf_enabled && ...`.
        // tab_spacing is deliberately larger than the whole path: if tabs
        // incorrectly took over, there would be ZERO toggles (laser stays on
        // for the entire 10mm run, one M5 at the very end only).
        let mut layer = make_layer_line();
        layer.perforation_cut = 3.0;
        layer.perforation_skip = 1.0;
        layer.tab_spacing = 100.0;
        layer.tab_width = 50.0;
        let obj = CutObject {
            id: "perf_over_tab".to_string(),
            obj_type: "line".to_string(),
            x: 0.0,
            y: 50.0,
            width: 10.0,
            height: 0.0,
            paths: vec![PathSegment {
                points: vec![Point { x: 0.0, y: 50.0 }, Point { x: 10.0, y: 50.0 }],
                closed: false,
            }],
            layer,
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: None,
        };
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        let m5_count = result.gcode.matches("M5").count();
        assert!(
            m5_count >= 3,
            "expected multiple perforation toggles (cut=3/skip=1 on a 10mm line) proving \
             perforation -- not the 100mm tab_spacing -- governed the cut; got {m5_count} M5s in:\n{}",
            result.gcode
        );
    }

    // ─── P2-A Finding #4: lead-in winding check ──────────────────────────────

    /// CW-wound closed path: lead-in must land OUTSIDE the shape (not inside).
    ///
    /// A CW square (in design space, which is Y-up) has negative signed area.
    /// The default left-normal picks the inward direction for CW paths, scarring
    /// the part. The fix flips the normal based on winding so the lead-in always
    /// approaches from scrap/void.
    ///
    /// Setup: 100x100 CW square at (0,0) with 10mm lead-in. Design space is Y-up.
    /// After Y-flip (workspace_height=200): first two G-code points are (0,200) and (100,200).
    /// Path direction: (0,0)->(100,0)->(100,100)->(0,100) = CW in design space (Y-up).
    /// After Y-flip: (0,200)->(100,200)->(100,100)->(0,100) = CCW in screen space.
    ///
    /// Left normal of first edge (dx=100, dy=0 in G-code space):
    ///   nx = -0/100 = 0, ny = 100/100 = 1  →  lead-in at (0, 210) — ABOVE the path
    /// Right normal: (0, -1) → lead-in at (0, 190) — BELOW = INSIDE the shape in G-code space.
    ///
    /// For a CW outer (design Y-up), "outside" in G-code space is the direction where
    /// the lead-in Y is > max(path Y) = 200. So the lead-in Y must be > 200.
    #[test]
    fn p2a_lead_in_outside_cw_path() {
        let mut layer = make_layer_line();
        layer.lead_in = 10.0;
        // CW square in design space (Y-up): (0,0) -> (100,0) -> (100,100) -> (0,100)
        let obj = CutObject {
            id: "cw_sq".to_string(),
            obj_type: "path".to_string(),
            x: 0.0,
            y: 0.0,
            width: 100.0,
            height: 100.0,
            paths: vec![PathSegment {
                points: vec![
                    Point { x: 0.0, y: 0.0 },
                    Point { x: 100.0, y: 0.0 },
                    Point { x: 100.0, y: 100.0 },
                    Point { x: 0.0, y: 100.0 },
                ],
                closed: true,
            }],
            layer,
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: None,
        };
        let result = generate_gcode(&[obj], 200.0, 1000.0, false).expect("generate_gcode");

        // Find the G0 lead-in (first G0 after PREAMBLE_END, which has decimal coords)
        let after_preamble = result
            .gcode
            .split("PREAMBLE_END")
            .nth(1)
            .expect("Expected PREAMBLE_END marker");
        let g0_lead = after_preamble
            .lines()
            .find(|l| l.starts_with("G0 X") && l.contains("Y"))
            .expect("Expected a G0 lead-in line after preamble");

        let lead_y: f64 = g0_lead
            .split_whitespace()
            .find(|t| t.starts_with("Y"))
            .and_then(|t| t[1..].parse::<f64>().ok())
            .expect("lead-in should have Y");

        // The path's first point after Y-flip is (0, 200).
        // Lead-in must be OUTSIDE the shape. For this CW outer, "outside" in G-code
        // space means Y > 200 (above the bottom edge of the shape).
        assert!(
            lead_y > 200.0,
            "CW outer path: lead-in Y ({lead_y:.3}) must be > 200 (outside the shape). \
             Got Y={lead_y:.3} which is inside. Bug: left normal picks inward for CW paths.\n\
             G-code:\n{}",
            result.gcode
        );
    }

    /// CCW-wound closed path (standard outer winding in design space):
    /// lead-in must land OUTSIDE the shape.
    ///
    /// CCW in design space (Y-up): (0,0) -> (0,100) -> (100,100) -> (100,0)
    /// After Y-flip (wh=200): (0,200) -> (0,100) -> (100,100) -> (100,200)
    /// Shape interior in G-code space: roughly [0..100, 100..200]
    ///
    /// First edge: (0,200)->(0,100), dx=0, dy=-100
    /// Left normal: nx = 100/100 = 1, ny = 0
    /// Lead-in: (0+10, 200) = (10, 200) — INSIDE the shape!
    ///
    /// The fix should detect CCW winding (standard outer) and flip the normal
    /// so the lead-in lands outside.
    #[test]
    fn p2a_lead_in_outside_ccw_path() {
        let mut layer = make_layer_line();
        layer.lead_in = 10.0;
        let obj = CutObject {
            id: "ccw_sq".to_string(),
            obj_type: "path".to_string(),
            x: 0.0,
            y: 0.0,
            width: 100.0,
            height: 100.0,
            paths: vec![PathSegment {
                points: vec![
                    Point { x: 0.0, y: 0.0 },
                    Point { x: 0.0, y: 100.0 },
                    Point { x: 100.0, y: 100.0 },
                    Point { x: 100.0, y: 0.0 },
                ],
                closed: true,
            }],
            layer,
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: None,
        };
        let result = generate_gcode(&[obj], 200.0, 1000.0, false).expect("generate_gcode");

        // Find the G0 lead-in (after preamble)
        let after_preamble = result
            .gcode
            .split("PREAMBLE_END")
            .nth(1)
            .expect("Expected PREAMBLE_END marker");
        let g0_lead = after_preamble
            .lines()
            .find(|l| l.starts_with("G0 X") && l.contains("Y"))
            .expect("Expected a G0 lead-in line");

        let lead_x: f64 = g0_lead
            .split_whitespace()
            .find(|t| t.starts_with("X"))
            .and_then(|t| t[1..].parse::<f64>().ok())
            .expect("lead-in should have X");

        // The shape spans X=[0,100], Y=[100,200] in G-code space.
        // Lead-in must NOT be inside the shape. With the bug:
        //   left normal of first edge (0,200)->(0,100) = (+1, 0)
        //   lead-in at (10, 200) = inside the shape.
        // After the fix: normal should be flipped to (-1, 0)
        //   lead-in at (-10, 200) = outside the shape.
        assert!(
            lead_x < 0.0,
            "CCW outer path: lead-in X ({lead_x:.3}) must be < 0 (outside the shape). \
             Got X={lead_x:.3} which is inside [0..100]. Bug: left normal picks inward \
             for CCW design-space paths after Y-flip.\n\
             G-code:\n{}",
            result.gcode
        );
    }

    // ─── W4: power_min is clamped to power (supersedes P2-A Finding #5) ──────
    //
    // These two tests were `p2a_fill_uses_s_min_floor` and
    // `p2a_offset_fill_uses_s_min_floor`. They asserted that with power=10 and
    // power_min=50, the fill and offsetFill arms emit S>=500 — i.e. that the
    // s_min floor RAISES the commanded value above the operator's Power box.
    // That was the P2-A intent, and it is the W4 defect: 500 is five times the
    // 100 the operator asked for. The expectation is inverted here rather than
    // deleted, so the fill/offsetFill-vs-line consistency P2-A was protecting is
    // still covered — all three arms must now agree that S never exceeds s_max.

    /// W4: fill arm, M4, power_min > power. Every emitted S must equal s_max
    /// (100), never the unclamped s_min (500).
    #[test]
    fn w4_fill_clamps_power_min_to_power() {
        let mut layer = make_layer_line();
        layer.mode = "fill".to_string();
        layer.power = 10.0; // s_max = 100
        layer.power_min = 50.0; // unclamped s_min would be 500
        layer.power_mode = "variable".to_string();
        layer.interval = 1.0;
        let obj = make_rect_obj("fill_smin", 0.0, 0.0, 5.0, 5.0, layer);

        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");

        let engrave_s_values: Vec<f64> = result
            .gcode
            .lines()
            .filter(|l| l.starts_with("G1 ") && !l.contains("S0"))
            .filter_map(|l| {
                l.split_whitespace()
                    .find(|t| t.starts_with("S"))
                    .and_then(|t| t[1..].parse::<f64>().ok())
            })
            .collect();

        assert!(
            !engrave_s_values.is_empty(),
            "Expected engrave moves; gcode:\n{}",
            result.gcode
        );

        for &s in &engrave_s_values {
            assert!(
                s <= 100.0,
                "Fill mode: engrave S={s} exceeds s_max=100 (power=10%). power_min \
                 must be clamped to power, never raise commanded power.\n\
                 G-code:\n{}",
                result.gcode
            );
        }
    }

    /// W4: offsetFill arm, same clamp.
    #[test]
    fn w4_offset_fill_clamps_power_min_to_power() {
        let mut layer = make_layer_line();
        layer.mode = "offsetFill".to_string();
        layer.power = 10.0; // s_max = 100
        layer.power_min = 50.0; // unclamped s_min would be 500
        layer.power_mode = "variable".to_string();
        layer.interval = 2.0;
        let obj = make_rect_obj("ofill_smin", 0.0, 0.0, 10.0, 10.0, layer);

        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");

        let cut_s_values: Vec<f64> = result
            .gcode
            .lines()
            .filter(|l| l.starts_with("G1 ") && !l.contains("S0"))
            .filter_map(|l| {
                l.split_whitespace()
                    .find(|t| t.starts_with("S"))
                    .and_then(|t| t[1..].parse::<f64>().ok())
            })
            .collect();

        assert!(
            !cut_s_values.is_empty(),
            "Expected cut moves; gcode:\n{}",
            result.gcode
        );

        for &s in &cut_s_values {
            assert!(
                s <= 100.0,
                "OffsetFill mode: cut S={s} exceeds s_max=100 (power=10%).\n\
                 G-code:\n{}",
                result.gcode
            );
        }
    }

    /// W4: the line arm — the one the M4 default just turned on for every new
    /// vector cut. This is the exact scenario in the finding: power=40,
    /// power_min=60. Yesterday (M3) it emitted S400; unclamped M4 emits S600.
    #[test]
    fn w4_line_clamps_power_min_to_power() {
        let mut layer = make_layer_line();
        layer.power = 40.0; // s_max = 400
        layer.power_min = 60.0; // unclamped s_min would be 600
        layer.power_mode = "variable".to_string();
        let obj = make_rect_obj("line_clamp", 0.0, 0.0, 10.0, 10.0, layer);

        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");

        assert!(
            result.gcode.contains("M4 S0"),
            "Expected the M4 mode line at S0 (W4's evidence now lives on the G1 words); gcode:\n{}",
            result.gcode
        );
        let g1: Vec<&str> = result
            .gcode
            .lines()
            .filter(|l| l.starts_with("G1 "))
            .collect();
        assert!(
            !g1.is_empty() && g1.iter().all(|l| l.ends_with(" S400")),
            "Expected every G1 at S400 (power=40% of 1000); W4's evidence lives on the G1 \
             words. gcode:\n{}",
            result.gcode
        );
        assert!(
            !result.gcode.contains("S600"),
            "power_min=60 must NOT raise commanded power above power=40.\n\
             G-code:\n{}",
            result.gcode
        );
    }

    /// W4: the clamp helper itself, including the degenerate inputs. Pinned
    /// directly so the rule has a home that does not depend on any arm.
    #[test]
    fn w4_clamp_power_min_helper() {
        assert_eq!(
            clamp_power_min(40.0, 60.0),
            40.0,
            "must clamp down to power"
        );
        assert_eq!(
            clamp_power_min(40.0, 10.0),
            10.0,
            "must pass through when below power"
        );
        assert_eq!(clamp_power_min(40.0, 40.0), 40.0, "equal is allowed");
        // W3 is the owner's call and this must not disturb it: the current
        // default of 0 passes through untouched.
        assert_eq!(
            clamp_power_min(40.0, 0.0),
            0.0,
            "power_min=0 default unaffected"
        );
        assert_eq!(
            clamp_power_min(0.0, 50.0),
            0.0,
            "power=0 floors everything to 0"
        );
        assert_eq!(clamp_power_min(40.0, -5.0), 0.0, "never negative");
        assert_eq!(
            clamp_power_min(f64::NAN, 50.0),
            0.0,
            "NaN is not a power level"
        );
        assert_eq!(
            clamp_power_min(40.0, f64::NAN),
            0.0,
            "NaN is not a power level"
        );
    }

    // ─── P5: Engine robustness (limits + error propagation) ─────────────

    /// P5 Finding 1: corrupt tiny interval gets clamped to MIN_SCAN_INTERVAL_MM.
    /// A fill with interval=1e-9 must produce a finite number of scan lines
    /// (clamped to 0.01mm), not hang.
    #[test]
    fn p5_corrupt_interval_clamped_not_hang() {
        let mut layer = make_layer_line();
        layer.mode = "fill".to_string();
        layer.interval = 1e-9; // corrupt: would produce ~1e11 scan segments
        let obj = make_rect_obj("tiny_interval", 0.0, 0.0, 1.0, 1.0, layer);
        // This must complete quickly, not hang. The interval is clamped to 0.01mm.
        let result = generate_gcode(&[obj], 100.0, 1000.0, false).expect("generate_gcode");
        // 1mm / 0.01mm = 100 scan lines max — should produce a finite count
        let g1_count = result.gcode.matches("G1 X").count();
        assert!(
            g1_count > 0,
            "Expected scan moves even with corrupt interval"
        );
        assert!(
            g1_count < 1_000_000,
            "Expected clamped interval to produce < 1M moves, got {}",
            g1_count
        );
    }

    /// P5 Finding 2: generate_gcode returns Result — verify it succeeds for
    /// valid inputs and returns Err for over-limit inputs.
    #[test]
    fn p5_generate_gcode_returns_result_ok_for_valid() {
        let layer = make_layer_line();
        let obj = make_rect_obj("ok", 0.0, 0.0, 10.0, 10.0, layer);
        let result = generate_gcode(&[obj], 100.0, 1000.0, false);
        assert!(result.is_ok(), "Valid input should return Ok");
    }

    /// P5 Finding 6: unknown obj_type in object_to_path produces empty path
    /// with a warning (generate_gcode refuses such an object before any arm (E1b T11)).
    #[test]
    fn p5_unknown_obj_type_produces_empty_path() {
        let path = object_to_path(&CutObject {
            id: "mystery".to_string(),
            obj_type: "hyperbolic_paraboloid".to_string(),
            x: 0.0,
            y: 0.0,
            width: 10.0,
            height: 10.0,
            paths: vec![],
            layer: make_layer_line(),
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: None,
        });
        assert!(
            path.points.is_empty(),
            "Unknown obj_type should produce empty path"
        );
    }

    /// P5: the legit golden corpus must pass under the caps — verify the
    /// existing golden test objects all pass through generate_gcode without
    /// hitting any limit.
    #[test]
    fn p5_legit_job_under_caps_passes() {
        // Exercise a representative set of modes: line, fill, offsetFill, maskFill.
        let line_obj = make_rect_obj("r1", 0.0, 0.0, 50.0, 50.0, make_layer_line());

        let mut fill_layer = make_layer_line();
        fill_layer.mode = "fill".to_string();
        fill_layer.interval = 1.0;
        let fill_obj = make_rect_obj("r2", 60.0, 0.0, 30.0, 30.0, fill_layer);

        let mut offset_layer = make_layer_line();
        offset_layer.mode = "offsetFill".to_string();
        offset_layer.interval = 2.0;
        let offset_obj = make_rect_obj("r3", 100.0, 0.0, 20.0, 20.0, offset_layer);

        let result = generate_gcode(&[line_obj, fill_obj, offset_obj], 200.0, 1000.0, false);
        assert!(
            result.is_ok(),
            "Legit multi-mode job must pass under caps: {:?}",
            result.err()
        );
    }

    /// A vector fill the scanner refuses for size must fail the whole job. If it
    /// were skipped, the line around it would still cut and the count at the end
    /// of `generate_gcode` would see only that small job.
    #[test]
    fn b45_vector_fill_over_the_move_cap_fails_the_whole_job() {
        let line = make_rect_obj("line", 40.0, 0.0, 10.0, 10.0, make_layer_line());
        let mut layer = make_layer_line();
        layer.mode = "maskFill".to_string();
        layer.interval = 1.0;
        let mut fill = make_rect_obj("fill", 0.0, 0.0, 10.0, 30.0, layer);
        fill.paths = vec![PathSegment {
            points: vec![
                Point { x: 0.0, y: 0.0 },
                Point { x: 10.0, y: 0.0 },
                Point { x: 10.0, y: 30.0 },
                Point { x: 0.0, y: 30.0 },
            ],
            closed: true,
        }];
        let job = [line.clone(), fill];

        let whole = generate_gcode(&job, 100.0, 1000.0, false).expect("fits the shipped cap");
        let line_only = generate_gcode(&[line], 100.0, 1000.0, false).expect("line alone");
        assert!(line_only.moves.len() < 30 && whole.moves.len() > 30);

        match limits::with_max_moves(30, || generate_gcode(&job, 100.0, 1000.0, false)) {
            Ok(r) => panic!("the job was accepted without its fill:\n{}", r.gcode),
            Err(e) => assert!(e.contains("limit exceeded"), "got: {e}"),
        }
    }

    /// E1b T10: an unknown layer mode fails the whole job, naming the mode and
    /// the object. No partial `Ok` program is returned.
    #[test]
    fn unknown_mode_is_err_naming_mode_and_object() {
        let ok = make_rect_obj("ok", 0.0, 0.0, 10.0, 10.0, make_layer_line());
        let mut bogus_layer = make_layer_line();
        bogus_layer.mode = "bogus".to_string();
        let bogus = make_rect_obj("r_bogus", 20.0, 0.0, 10.0, 10.0, bogus_layer);
        let result = generate_gcode(&[ok, bogus], 100.0, 1000.0, false);
        match result {
            Ok(r) => panic!("expected Err, got Ok with program:\n{}", r.gcode),
            Err(e) => assert_eq!(e, "unknown layer mode 'bogus' on object 'r_bogus'"),
        }
    }

    /// E1b T11: a path-less object of an unknown type is refused on both arms
    /// that call `object_to_path` (line, offsetFill). A point-less `path` is a
    /// known type with degenerate geometry and keeps today's skip.
    #[test]
    fn unknown_obj_type_is_err_naming_type_and_object() {
        for mode in ["line", "offsetFill"] {
            let mut layer = make_layer_line();
            layer.mode = mode.to_string();
            let mut tri = make_rect_obj("tri", 0.0, 0.0, 10.0, 10.0, layer);
            tri.obj_type = "triangle".to_string();
            match generate_gcode(&[tri], 100.0, 1000.0, false) {
                Ok(r) => panic!("{mode}: expected Err, got Ok with program:\n{}", r.gcode),
                Err(e) => assert_eq!(
                    e, "unknown object type 'triangle' on object 'tri' (no paths to cut)",
                    "{mode}"
                ),
            }
        }
        let mut p = make_rect_obj("p", 0.0, 0.0, 10.0, 10.0, make_layer_line());
        p.obj_type = "path".to_string();
        assert!(
            generate_gcode(&[p], 100.0, 1000.0, false).is_ok(),
            "a point-less path keeps the degenerate-geometry skip"
        );
    }
}
