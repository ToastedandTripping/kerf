use base64::Engine;
use image::ImageEncoder;

use crate::engine::gcode_gen::{self, CutObject, GcodeResult};
use crate::engine::image_gcode_gen::{self, ImageEngraveRequest};
use crate::engine::optimizer;

/// Compute the start point for nearest-neighbor from a corner name + workspace dims.
/// When origin_top is true, Y=0 is at the top (no Y-flip), so the mapping inverts.
fn start_point_from_corner(corner: &str, width: f64, height: f64, origin_top: bool) -> (f64, f64) {
    if origin_top {
        match corner {
            "bottomRight" => (width, -height),
            "topLeft" => (0.0, 0.0),
            "topRight" => (width, 0.0),
            "center" => (width / 2.0, -height / 2.0),
            _ => (0.0, -height), // "bottomLeft" or default
        }
    } else {
        match corner {
            "bottomRight" => (width, 0.0),
            "topLeft" => (0.0, height),
            "topRight" => (width, height),
            "center" => (width / 2.0, height / 2.0),
            _ => (0.0, 0.0), // "bottomLeft" or default
        }
    }
}

/// Order the objects for generation. Guarantees:
/// - Layer groups follow the arrival order of their `layer_index`.
/// - Within a mixed layer, every fill-ish object precedes every line object.
/// - Every input object appears exactly once in the output, and a mixed layer
///   holding an object in neither pass is an `Err`, never a drop.
fn order_objects(
    objects: &[CutObject],
    start_x: f64,
    start_y: f64,
) -> Result<Vec<CutObject>, String> {
    // F7: Group by layer_index to preserve user-set layer order.
    // Within each layer group:
    //   - line mode: apply inner-first, then NN travel optimization
    //   - fill/offsetFill: NN travel optimization only (inner-first irrelevant for fills)
    // Emit groups in the order their layer_index values first appear.

    // Collect unique layer indices in arrival order
    let mut layer_order: Vec<i32> = Vec::new();
    for obj in objects {
        let li = obj.layer_index.unwrap_or(0);
        if !layer_order.contains(&li) {
            layer_order.push(li);
        }
    }

    let mut final_objects: Vec<CutObject> = Vec::new();
    let mut cur_x = start_x;
    let mut cur_y = start_y;

    for &li in &layer_order {
        let layer_objs: Vec<CutObject> = objects
            .iter()
            .filter(|o| o.layer_index.unwrap_or(0) == li)
            .cloned()
            .collect();

        // A4b (must-fix #2): partition fill-ish and line objects within a layer
        // so that ALL fill passes precede ALL line (perimeter) passes.
        // For a fillLine layer both maskFill/fill objects AND line overlay objects
        // share the same layer_index — without partition, NN reordering could
        // interleave them, cutting the perimeter before the fill finishes and
        // shifting the workpiece. For pre-fillLine layers every object has one
        // mode, so the partition is a no-op.
        let is_fill_ish = |mode: &str| matches!(mode, "fill" | "maskFill" | "offsetFill");

        let has_mixed = layer_objs.iter().any(|o| is_fill_ish(&o.layer.mode))
            && layer_objs.iter().any(|o| o.layer.mode == "line");

        if has_mixed {
            if let Some(stray) = layer_objs
                .iter()
                .find(|o| !is_fill_ish(&o.layer.mode) && o.layer.mode != "line")
            {
                return Err(format!(
                    "layer {}: object '{}' has mode '{}', which is neither a fill pass nor a line pass; it would be dropped from the job",
                    li, stray.id, stray.layer.mode
                ));
            }
            // Partition into fill-ish and line groups
            let fill_group: Vec<CutObject> = layer_objs
                .iter()
                .filter(|o| is_fill_ish(&o.layer.mode))
                .cloned()
                .collect();
            let line_group: Vec<CutObject> = layer_objs
                .iter()
                .filter(|o| o.layer.mode == "line")
                .cloned()
                .collect();

            // Fill-ish: NN optimize (inner-first not meaningful for fills)
            let fill_order = optimizer::optimize_cut_order_from(&fill_group, cur_x, cur_y);
            for &idx in &fill_order {
                let obj = &fill_group[idx];
                // P2-A Fix #9: use optimizer's object_end_point (last path point)
                // instead of bbox corner, matching the optimizer's own tracking.
                let (ex, ey) = optimizer::object_end_point(obj);
                cur_x = ex;
                cur_y = ey;
                final_objects.push(obj.clone());
            }

            // Line: inner-first (toggle on, default) or pure NN (toggle off),
            // starting from where fills ended.
            // Operational note: cut_inner_first defaults true, so existing line layers
            // switch from plain NN to inner-first order on first generate — intended.
            // Toggle off is the instant escape hatch if a real-world cut regresses.
            // All objects in this layer group share one layer definition; reading the
            // first object's flag is correct. (If per-object overrides are ever added,
            // this becomes a per-object branch rather than a group-level read.)
            let inner_first = line_group
                .first()
                .map(|o| o.layer.cut_inner_first)
                .unwrap_or(true);
            let line_order = if inner_first {
                optimizer::order_inner_first_nn(&line_group, cur_x, cur_y)
            } else {
                optimizer::optimize_cut_order_from(&line_group, cur_x, cur_y)
            };
            for &idx in &line_order {
                let obj = &line_group[idx];
                // P2-A Fix #9: use optimizer's object_end_point (last path point)
                // instead of bbox corner, matching the optimizer's own tracking.
                let (ex, ey) = optimizer::object_end_point(obj);
                cur_x = ex;
                cur_y = ey;
                final_objects.push(obj.clone());
            }
        } else {
            // Homogeneous layer (pre-fillLine case — no-op partition)
            let is_line_mode = layer_objs
                .first()
                .map(|o| o.layer.mode.as_str() == "line")
                .unwrap_or(false);

            // Pure-fill layers stay pure NN even with the toggle on (is_line_mode guard).
            let order = if is_line_mode {
                // All objects in this layer group share one layer definition; reading the
                // first object's flag is correct. (If per-object overrides are ever added,
                // this becomes a per-object branch rather than a group-level read.)
                let inner_first = layer_objs
                    .first()
                    .map(|o| o.layer.cut_inner_first)
                    .unwrap_or(true);
                if inner_first {
                    optimizer::order_inner_first_nn(&layer_objs, cur_x, cur_y)
                } else {
                    optimizer::optimize_cut_order_from(&layer_objs, cur_x, cur_y)
                }
            } else {
                optimizer::optimize_cut_order_from(&layer_objs, cur_x, cur_y)
            };
            for &idx in &order {
                let obj = &layer_objs[idx];
                // P2-A Fix #9: use optimizer's object_end_point (last path point)
                // instead of bbox corner, matching the optimizer's own tracking.
                let (ex, ey) = optimizer::object_end_point(obj);
                cur_x = ex;
                cur_y = ey;
                final_objects.push(obj.clone());
            }
        }
    }

    Ok(final_objects)
}

/// True only for the exact value "1". `=0`, empty, or `true` compare instead of rewriting.
/// Pure so it can be tested without touching the process environment.
#[cfg(test)]
pub(crate) fn golden_update_requested(v: Option<&str>) -> bool {
    v == Some("1")
}

/// The one place in the crate that reads KERF_UPDATE_GOLDEN (pinned by T12).
#[cfg(test)]
pub(crate) fn golden_update_env() -> bool {
    golden_update_requested(std::env::var("KERF_UPDATE_GOLDEN").ok().as_deref())
}

/// Generate G-code from design objects
/// Runs in spawn_blocking since G-code generation with optimization is CPU-heavy
#[tauri::command]
pub async fn generate_gcode(
    objects: Vec<CutObject>,
    workspace_height: f64,
    s_value_max: Option<f64>,
    start_corner: Option<String>,
    workspace_width: Option<f64>,
    origin_top: Option<bool>,
) -> Result<GcodeResult, String> {
    tokio::task::spawn_blocking(move || {
        let s_value_max = s_value_max.unwrap_or(1000.0);
        let ws_width = workspace_width.unwrap_or(500.0);
        let origin_top = origin_top.unwrap_or(false);
        let corner = start_corner.as_deref().unwrap_or("bottomLeft");
        let (start_x, start_y) =
            start_point_from_corner(corner, ws_width, workspace_height, origin_top);

        let final_objects = order_objects(&objects, start_x, start_y)?;

        gcode_gen::generate_gcode(&final_objects, workspace_height, s_value_max, origin_top)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// Generate G-code from an image for engraving
/// Runs in spawn_blocking since image processing is CPU-heavy
#[tauri::command]
pub async fn generate_image_gcode(request: ImageEngraveRequest) -> Result<GcodeResult, String> {
    tokio::task::spawn_blocking(move || image_gcode_gen::generate(&request))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

/// Preview dithered image: returns base64 PNG of the processed/dithered result
/// along with dimensions and the dither method used.
#[tauri::command]
pub async fn preview_image_dither(
    request: ImageEngraveRequest,
) -> Result<PreviewDitherResult, String> {
    tokio::task::spawn_blocking(move || {
        let dither_method = request.dither.clone();
        let (pixels, width, height) = image_gcode_gen::preview_dither(&request)?;

        // Encode as PNG
        let mut png_buf = Vec::new();
        let encoder = image::codecs::png::PngEncoder::new(&mut png_buf);
        encoder
            .write_image(&pixels, width, height, image::ExtendedColorType::L8)
            .map_err(|e| format!("PNG encode error: {}", e))?;

        let b64 = base64::engine::general_purpose::STANDARD.encode(&png_buf);
        let data_uri = format!("data:image/png;base64,{}", b64);

        Ok(PreviewDitherResult {
            image_data: data_uri,
            width,
            height,
            dither_method,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewDitherResult {
    pub image_data: String,
    pub width: u32,
    pub height: u32,
    pub dither_method: String,
}

#[cfg(test)]
mod tests {
    use crate::engine::gcode_gen::{CutLayer, CutObject};
    fn make_cut_layer(mode: &str) -> CutLayer {
        CutLayer {
            mode: mode.to_string(),
            power: 100.0,
            power_min: 0.0,
            speed: 1200.0,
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

    fn make_obj_with_mode(id: &str, mode: &str, layer_index: i32) -> CutObject {
        CutObject {
            id: id.to_string(),
            obj_type: "path".to_string(),
            x: 10.0,
            y: 10.0,
            width: 20.0,
            height: 20.0,
            paths: vec![],
            layer: make_cut_layer(mode),
            corner_radius: None,
            rotation: 0.0,
            priority: None,
            group_id: None,
            layer_index: Some(layer_index),
        }
    }

    /// A4b: a fillLine layer (mixed maskFill + line) emits ALL fill-ish objects
    /// before ANY line objects — no interleaving.
    #[test]
    fn fill_before_line_fillline_layer() {
        // Simulate: 3 maskFill objects + 1 line overlay (same layer_index)
        let objs = vec![
            make_obj_with_mode("fill_a", "maskFill", 0),
            make_obj_with_mode("line_overlay", "line", 0),
            make_obj_with_mode("fill_b", "maskFill", 0),
            make_obj_with_mode("fill_c", "fill", 0),
        ];
        let result = super::order_objects(&objs, 0.0, 0.0).expect("ordering");
        // All fill-ish objects must precede the line object
        let line_pos = result.iter().position(|o| o.layer.mode == "line").unwrap();
        for (i, obj) in result.iter().enumerate() {
            if obj.layer.mode != "line" {
                assert!(
                    i < line_pos,
                    "fill-ish object '{}' at pos {} must precede line at pos {}",
                    obj.id,
                    i,
                    line_pos
                );
            }
        }
        // Total object count preserved
        assert_eq!(result.len(), 4);
    }

    /// A4b: a homogeneous line-only layer is unchanged by the partition (no-op).
    #[test]
    fn homogeneous_line_layer_unchanged() {
        let objs = vec![
            make_obj_with_mode("a", "line", 0),
            make_obj_with_mode("b", "line", 0),
        ];
        let result = super::order_objects(&objs, 0.0, 0.0).expect("ordering");
        // 2 objects, both line — no change
        assert_eq!(result.len(), 2);
        assert!(result.iter().all(|o| o.layer.mode == "line"));
    }

    /// A4b: a homogeneous fill-only layer is unchanged by the partition (no-op).
    #[test]
    fn homogeneous_fill_layer_unchanged() {
        let objs = vec![
            make_obj_with_mode("a", "maskFill", 0),
            make_obj_with_mode("b", "maskFill", 0),
        ];
        let result = super::order_objects(&objs, 0.0, 0.0).expect("ordering");
        assert_eq!(result.len(), 2);
        assert!(result.iter().all(|o| o.layer.mode == "maskFill"));
    }

    /// E1b T2: the partition keeps every object exactly once, and on a mixed
    /// layer every fill-ish object precedes the line object.
    #[test]
    fn partition_keeps_every_object_exactly_once() {
        let objs = vec![
            make_obj_with_mode("a", "maskFill", 0),
            make_obj_with_mode("l", "line", 0),
            make_obj_with_mode("b", "maskFill", 0),
            make_obj_with_mode("c", "fill", 0),
            make_obj_with_mode("d", "offsetFill", 0),
            make_obj_with_mode("e", "line", 1),
        ];
        let result = super::order_objects(&objs, 0.0, 0.0).expect("ordering");
        let mut want: Vec<&str> = objs.iter().map(|o| o.id.as_str()).collect();
        let mut got: Vec<&str> = result.iter().map(|o| o.id.as_str()).collect();
        want.sort_unstable();
        got.sort_unstable();
        assert_eq!(got, want, "output ids must be the input ids, each once");
        let l_pos = result.iter().position(|o| o.id == "l").unwrap();
        for id in ["a", "b", "c", "d"] {
            let p = result.iter().position(|o| o.id == id).unwrap();
            assert!(
                p < l_pos,
                "fill-ish '{id}' at {p} must precede 'l' at {l_pos}"
            );
        }
    }

    /// E1b T3: a mixed layer holding an object in neither pass is an `Err`.
    #[test]
    fn mixed_layer_stray_mode_is_err() {
        let mut f = make_obj_with_mode("f", "maskFill", 0);
        f.paths = vec![crate::engine::gcode_gen::PathSegment {
            points: vec![
                crate::engine::gcode_gen::Point { x: 0.0, y: 0.0 },
                crate::engine::gcode_gen::Point { x: 20.0, y: 0.0 },
                crate::engine::gcode_gen::Point { x: 20.0, y: 20.0 },
                crate::engine::gcode_gen::Point { x: 0.0, y: 20.0 },
            ],
            closed: true,
        }];
        let objs = vec![
            f,
            make_obj_with_mode("l", "line", 0),
            make_obj_with_mode("b", "bogus", 0),
        ];
        let e = super::order_objects(&objs, 0.0, 0.0).expect_err("stray must be refused");
        assert!(
            e.contains("'b'") && e.contains("'bogus'") && e.contains("neither"),
            "{e}"
        );
    }

    // ── P6-A: start_point_from_corner table test ──────────────────────────
    //
    // 4 named corners x 2 origin modes = 8 cases. Pins the coordinate
    // mapping that feeds the nearest-neighbor optimizer's start position.

    use super::start_point_from_corner;

    #[test]
    fn start_point_from_corner_origin_bottom() {
        let (w, h) = (500.0, 300.0);
        // origin_top = false: Y=0 at bottom, Y=height at top
        assert_eq!(
            start_point_from_corner("bottomLeft", w, h, false),
            (0.0, 0.0)
        );
        assert_eq!(
            start_point_from_corner("bottomRight", w, h, false),
            (500.0, 0.0)
        );
        assert_eq!(
            start_point_from_corner("topLeft", w, h, false),
            (0.0, 300.0)
        );
        assert_eq!(
            start_point_from_corner("topRight", w, h, false),
            (500.0, 300.0)
        );
    }

    #[test]
    fn start_point_from_corner_origin_top() {
        let (w, h) = (500.0, 300.0);
        // origin_top = true: Y=0 at top, Y=-height at bottom
        assert_eq!(
            start_point_from_corner("bottomLeft", w, h, true),
            (0.0, -300.0)
        );
        assert_eq!(
            start_point_from_corner("bottomRight", w, h, true),
            (500.0, -300.0)
        );
        assert_eq!(start_point_from_corner("topLeft", w, h, true), (0.0, 0.0));
        assert_eq!(
            start_point_from_corner("topRight", w, h, true),
            (500.0, 0.0)
        );
    }

    #[test]
    fn start_point_from_corner_unknown_defaults_to_bottom_left() {
        // Unknown corner names fall through to the default arm (bottomLeft behavior)
        assert_eq!(
            start_point_from_corner("nonsense", 400.0, 200.0, false),
            (0.0, 0.0)
        );
        assert_eq!(
            start_point_from_corner("nonsense", 400.0, 200.0, true),
            (0.0, -200.0)
        );
    }
}

// ─────────────────────────────────────────────────────────────────────────
// Golden G-code snapshot corpus (kerf-hardening-program Phase 1, Relay 1C)
// ─────────────────────────────────────────────────────────────────────────
//
// These tests drive the REAL generation path -- the exact `generate_gcode` /
// `generate_image_gcode` command functions the frontend invokes over Tauri
// IPC -- and snapshot the emitted `gcode: String` against a committed fixture
// file under `tests/golden/`. See `tests/golden/README.md` for the full
// rationale and the KERF_UPDATE_GOLDEN regenerate workflow.
//
// The goldens capture CURRENT behavior, warts and all -- they are not a
// hand-verified "this is correct G-code" oracle. Phase 3 (IPC payload
// compaction) must keep every one of these byte-identical; Phase 4
// (geometry correctness work) is expected to change some of them
// deliberately, reviewed as a git diff.
#[cfg(test)]
mod golden_tests {
    use super::*;
    use crate::engine::gcode_gen::{CutLayer, PathSegment, Point, ScanMotion};
    use std::path::PathBuf;

    // ── golden-file harness ────────────────────────────────────────────────

    fn golden_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("golden")
    }

    /// Compare `actual` (the generator's emitted `gcode` string) against the
    /// committed golden fixture `<name>.gcode`. Set `KERF_UPDATE_GOLDEN=1` to
    /// (re)write the fixture instead of asserting -- see
    /// `tests/golden/README.md`.
    fn assert_golden(name: &str, actual: &str) {
        let path = golden_dir().join(format!("{name}.gcode"));
        if golden_update_env() {
            std::fs::create_dir_all(path.parent().expect("golden path has a parent dir"))
                .expect("failed to create tests/golden directory");
            std::fs::write(&path, format!("{actual}\n"))
                .unwrap_or_else(|e| panic!("failed to write golden file {}: {e}", path.display()));
        } else {
            let raw = std::fs::read_to_string(&path).unwrap_or_else(|e| {
                panic!(
                    "failed to read golden file {}: {e}. Run `KERF_UPDATE_GOLDEN=1 cargo test` \
                     to create it (see tests/golden/README.md).",
                    path.display()
                )
            });
            let expected = raw.strip_suffix('\n').unwrap_or(&raw);
            assert_eq!(
                actual,
                expected,
                "\nGolden mismatch for '{name}'.\n\
                 If this is a deliberate generator change (e.g. Phase 4 geometry work), \
                 regenerate with `KERF_UPDATE_GOLDEN=1 cargo test` and review the diff at \
                 {}.\nOtherwise this is a regression in generator output.\n",
                path.display()
            );
        }
    }

    // ── shared fixture builders ────────────────────────────────────────────

    fn base_layer(mode: &str) -> CutLayer {
        CutLayer {
            mode: mode.to_string(),
            power: 100.0,
            power_min: 0.0,
            speed: 1200.0,
            passes: 1,
            power_mode: "constant".to_string(),
            interval: 1.0,
            air_assist: true,
            cut_inner_first: true,
            dither: "threshold".to_string(),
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

    fn rect_obj(id: &str, x: f64, y: f64, w: f64, h: f64, layer: CutLayer) -> CutObject {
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

    fn rect_path(x: f64, y: f64, w: f64, h: f64) -> PathSegment {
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

    fn make_rgba_png_base64(width: u32, height: u32, pixels: &[(u8, u8, u8, u8)]) -> String {
        use image::{ImageBuffer, Rgba};
        let mut img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::new(width, height);
        for (i, &(r, g, b, a)) in pixels.iter().enumerate() {
            let x = (i as u32) % width;
            let y = (i as u32) / width;
            img.put_pixel(x, y, Rgba([r, g, b, a]));
        }
        let mut buf = std::io::Cursor::new(Vec::new());
        image::codecs::png::PngEncoder::new(&mut buf)
            .write_image(img.as_raw(), width, height, image::ExtendedColorType::Rgba8)
            .unwrap();
        let bytes = buf.into_inner();
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        )
    }

    // ── (1) simple rectangle cut ────────────────────────────────────────────

    #[tokio::test]
    async fn golden_01_simple_rect_cut() {
        let layer = CutLayer {
            power: 80.0,
            ..base_layer("line")
        };
        let obj = rect_obj("rect", 10.0, 10.0, 30.0, 20.0, layer);
        let result = generate_gcode(vec![obj], 300.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("01_simple_rect_cut", &result.gcode);
    }

    // ── (2) compound path with holes, inner-first ordering ─────────────────

    #[tokio::test]
    async fn golden_02_compound_holes_inner_first() {
        let mut layer = base_layer("line");
        layer.cut_inner_first = true;
        let mut obj = rect_obj("compound", 0.0, 0.0, 100.0, 100.0, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![
            rect_path(0.0, 0.0, 100.0, 100.0), // outer perimeter
            rect_path(30.0, 30.0, 20.0, 20.0), // hole
        ];
        let result = generate_gcode(vec![obj], 150.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("02_compound_holes_inner_first", &result.gcode);
    }

    // ── (3) a fill layer ─────────────────────────────────────────────────────

    #[tokio::test]
    async fn golden_03_fill_layer() {
        let mut layer = base_layer("fill");
        layer.power = 50.0;
        layer.speed = 3000.0;
        layer.interval = 5.0;
        let obj = rect_obj("fill_sq", 0.0, 0.0, 20.0, 20.0, layer);
        let result = generate_gcode(vec![obj], 50.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("03_fill_layer", &result.gcode);
    }

    // ── (4) a fillLine mixed layer (maskFill + perimeter line overlay) ─────

    #[tokio::test]
    async fn golden_04_fillline_mixed_layer() {
        let outer = rect_path(0.0, 0.0, 40.0, 40.0);
        let hole = rect_path(15.0, 15.0, 10.0, 10.0);

        let mut mask_layer = base_layer("maskFill");
        mask_layer.interval = 5.0;
        let mut mask_obj = rect_obj("fillline_fill", 0.0, 0.0, 40.0, 40.0, mask_layer);
        mask_obj.obj_type = "path".to_string();
        mask_obj.paths = vec![outer.clone(), hole];
        mask_obj.layer_index = Some(0);

        let mut line_layer = base_layer("line");
        line_layer.cut_inner_first = false; // single path, N/A
        let mut line_obj = rect_obj("fillline_perimeter", 0.0, 0.0, 40.0, 40.0, line_layer);
        line_obj.obj_type = "path".to_string();
        line_obj.paths = vec![outer];
        line_obj.layer_index = Some(0);

        // Deliberately present the line object FIRST in input order -- the
        // A4b partition in commands::gcode::generate_gcode must still emit
        // ALL fill-ish objects before ANY line objects within the shared layer.
        let result = generate_gcode(
            vec![line_obj, mask_obj],
            60.0,
            Some(1000.0),
            None,
            None,
            None,
        )
        .await
        .expect("generate_gcode should succeed");

        // Explicit invariant check (belt-and-suspenders alongside the snapshot):
        // the fill marker comment must precede the line-cut marker comment.
        let fill_pos = result
            .gcode
            .find("; Mask Fill:")
            .expect("mask fill marker present");
        let line_pos = result
            .gcode
            .find("; Cut:")
            .expect("line cut marker present");
        assert!(
            fill_pos < line_pos,
            "fill-ish pass must be emitted before the line pass"
        );

        assert_golden("04_fillline_mixed_layer", &result.gcode);
    }

    // ── (5) an image engrave ─────────────────────────────────────────────────

    #[tokio::test]
    async fn golden_05_image_engrave() {
        let image_data = make_rgba_png_base64(
            4,
            1,
            &[
                (0, 0, 0, 255),       // black
                (255, 255, 255, 255), // white
                (0, 0, 0, 255),       // black
                (255, 255, 255, 255), // white
            ],
        );
        let request = ImageEngraveRequest {
            image_data,
            x: 0.0,
            y: 0.0,
            width: 4.0,
            height: 1.0,
            rotation: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            power: 100.0,
            power_min: 0.0,
            speed: 3000.0,
            passes: 1,
            power_mode: "constant".to_string(),
            interval: 1.0,
            dither: "threshold".to_string(),
            overscan: 0.0,
            bidirectional: true,
            scanning_offset: 0.0,
            brightness: 0.0,
            contrast: 0.0,
            gamma: 1.0,
            invert: false,
            workspace_height: 50.0,
            origin_top: false,
            s_value_max: 1000.0,
            power_curve: None,
            newsprint_cell_size: None,
            newsprint_angle: None,
            remove_background: false,
            bg_tolerance: 20.0,
            scan_motion: None,
        };
        let result = generate_image_gcode(request)
            .await
            .expect("generate_image_gcode should succeed");
        assert_golden("05_image_engrave", &result.gcode);
    }

    // ── (6) a rotated object ─────────────────────────────────────────────────

    #[tokio::test]
    async fn golden_06_rotated_object() {
        let mut layer = base_layer("line");
        layer.power = 90.0;
        layer.speed = 1500.0;
        let mut obj = rect_obj("rotated", 0.0, 0.0, 20.0, 10.0, layer);
        obj.rotation = 30.0;
        let result = generate_gcode(vec![obj], 80.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("06_rotated_object", &result.gcode);
    }

    // ── (7) multi-layer priority ordering ───────────────────────────────────

    #[tokio::test]
    async fn golden_07_multilayer_priority_order() {
        // layer_index arrival order (5, then 1) must dominate travel distance:
        // B sits at the start corner (nearest possible object) but its
        // layer_index (1) is seen SECOND in the input, so it must still be
        // emitted after both layer-5 objects.
        let mut obj_a = rect_obj("A_far", 200.0, 200.0, 10.0, 10.0, base_layer("line"));
        obj_a.layer_index = Some(5);
        let mut obj_b = rect_obj("B_near_origin", 0.0, 0.0, 10.0, 10.0, base_layer("line"));
        obj_b.layer_index = Some(1);
        let mut obj_c = rect_obj("C_far_sibling", 220.0, 200.0, 5.0, 5.0, base_layer("line"));
        obj_c.layer_index = Some(5);

        let result = generate_gcode(
            vec![obj_a, obj_b, obj_c],
            250.0,
            Some(1000.0),
            None,
            None,
            None,
        )
        .await
        .expect("generate_gcode should succeed");

        // Explicit invariant: both layer-5 objects precede the layer-1 object,
        // despite B being geometrically nearest the start corner.
        let pos_a = result.gcode.find("; Cut: A_far").expect("A_far present");
        let pos_b = result
            .gcode
            .find("; Cut: B_near_origin")
            .expect("B_near_origin present");
        let pos_c = result
            .gcode
            .find("; Cut: C_far_sibling")
            .expect("C_far_sibling present");
        assert!(
            pos_a < pos_b,
            "layer_index 5 (arrival order first) must precede layer_index 1"
        );
        assert!(
            pos_c < pos_b,
            "layer_index 5 (arrival order first) must precede layer_index 1"
        );

        assert_golden("07_multilayer_priority_order", &result.gcode);
    }

    // ── (8) origin-top vs origin-bottom for the same design ─────────────────

    fn origin_test_object() -> CutObject {
        rect_obj("origin_test", 20.0, 20.0, 15.0, 25.0, base_layer("line"))
    }

    #[tokio::test]
    async fn golden_08a_origin_bottom() {
        let result = generate_gcode(
            vec![origin_test_object()],
            100.0,
            Some(1000.0),
            None,
            None,
            Some(false),
        )
        .await
        .expect("generate_gcode should succeed");
        assert_golden("08a_origin_bottom", &result.gcode);
    }

    #[tokio::test]
    async fn golden_08b_origin_top() {
        let result = generate_gcode(
            vec![origin_test_object()],
            100.0,
            Some(1000.0),
            None,
            None,
            Some(true),
        )
        .await
        .expect("generate_gcode should succeed");
        assert_golden("08b_origin_top", &result.gcode);
    }

    // ── (9) offsetFill: concentric inward rings ─────────────────────────────

    #[tokio::test]
    async fn golden_09_offsetfill() {
        let mut layer = base_layer("offsetFill");
        layer.power = 60.0;
        layer.interval = 4.0;
        let mut obj = rect_obj("offset_sq", 0.0, 0.0, 40.0, 40.0, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![rect_path(0.0, 0.0, 40.0, 40.0)];
        let result = generate_gcode(vec![obj], 100.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("09_offsetfill", &result.gcode);
    }

    // ── (10) perforation: alternating cut / skip along the path ─────────────

    #[tokio::test]
    async fn golden_10_perforation() {
        let mut layer = base_layer("line");
        layer.perforation_cut = 3.0;
        layer.perforation_skip = 2.0;
        let mut obj = rect_obj("perf_sq", 0.0, 0.0, 30.0, 20.0, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![rect_path(0.0, 0.0, 30.0, 20.0)];
        let result = generate_gcode(vec![obj], 100.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("10_perforation", &result.gcode);
    }

    // ── (11) tabs: uncut bridges holding the part in the sheet ──────────────

    #[tokio::test]
    async fn golden_11_tabs() {
        let mut layer = base_layer("line");
        layer.tab_spacing = 8.0;
        layer.tab_width = 2.0;
        let mut obj = rect_obj("tab_sq", 0.0, 0.0, 30.0, 20.0, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![rect_path(0.0, 0.0, 30.0, 20.0)];
        let result = generate_gcode(vec![obj], 100.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("11_tabs", &result.gcode);
    }

    // ── (12) lead-in / lead-out approach and exit moves ─────────────────────

    #[tokio::test]
    async fn golden_12_lead_in_out() {
        let mut layer = base_layer("line");
        layer.lead_in = 3.0;
        layer.lead_out = 2.0;
        let mut obj = rect_obj("lead_sq", 20.0, 20.0, 30.0, 20.0, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![rect_path(20.0, 20.0, 30.0, 20.0)];
        let result = generate_gcode(vec![obj], 100.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("12_lead_in_out", &result.gcode);
    }

    // ── (13) overcut: closed contour overshoots its own start ───────────────

    #[tokio::test]
    async fn golden_13_overcut() {
        let mut layer = base_layer("line");
        layer.overcut = 2.5;
        let mut obj = rect_obj("overcut_sq", 0.0, 0.0, 30.0, 20.0, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![rect_path(0.0, 0.0, 30.0, 20.0)];
        let result = generate_gcode(vec![obj], 100.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("13_overcut", &result.gcode);
    }

    // ── (14) cross-hatch: horizontal fill plus a vertical second pass ───────

    #[tokio::test]
    async fn golden_14_cross_hatch() {
        let mut layer = base_layer("fill");
        layer.power = 50.0;
        layer.interval = 5.0;
        layer.cross_hatch = true;
        let obj = rect_obj("hatch_sq", 0.0, 0.0, 20.0, 20.0, layer);
        let result = generate_gcode(vec![obj], 50.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");
        assert_golden("14_cross_hatch", &result.gcode);
    }

    // ── (15) line layer, VARIABLE power, non-zero power_min ────────────────

    /// The path that the M4 default just made the common case, and which had
    /// ZERO golden coverage: every other fixture in this corpus hardcodes
    /// `power_mode: "constant"`, so the M4 count across the whole committed
    /// corpus was zero, and the `line` arm had no variable-power test anywhere.
    ///
    /// It also pins W4's arithmetic in the same fixture. `power: 40` with
    /// `s_value_max: 1000` gives s_max = 400. `power_min: 60` would give an
    /// unclamped s_min of 600, and the M4 branch's `s_max.max(s_min)` would
    /// then command S600 — 50% more power than the operator's Power box.
    /// Clamped, power_min becomes 40, s_min becomes 400, and the commanded
    /// value stays S400.
    ///
    /// So the expected S value is **S400** on every `G1`, with the **M4** mode
    /// line at `S0`. If a `G1` reads S600, W4 has regressed; if the mode line
    /// reads M3, the variable default has regressed.
    #[tokio::test]
    async fn golden_15_line_variable_power_min() {
        let mut layer = base_layer("line");
        layer.power = 40.0; // s_max = 400
        layer.power_min = 60.0; // clamped to 40 => s_min = 400
        layer.power_mode = "variable".to_string(); // M4
        let mut obj = rect_obj("var_sq", 0.0, 0.0, 30.0, 20.0, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![rect_path(0.0, 0.0, 30.0, 20.0)];
        let result = generate_gcode(vec![obj], 100.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed");

        // Asserted inline as well as against the fixture: a golden proves the
        // bytes did not move, but only a named assertion says WHY these bytes.
        assert!(
            result.gcode.contains("M4 S0"),
            "expected the M4 mode line at S0 (W4's evidence now lives on the G1 words); \
             gcode:\n{}",
            result.gcode
        );
        let g1: Vec<&str> = result
            .gcode
            .lines()
            .filter(|l| l.starts_with("G1 "))
            .collect();
        assert!(
            !g1.is_empty() && g1.iter().all(|l| l.ends_with(" S400")),
            "expected every G1 at S400 (power=40% of s_value_max=1000); W4's evidence lives \
             on the G1 words. gcode:\n{}",
            result.gcode
        );
        assert!(
            !result.gcode.contains("S600"),
            "power_min=60 must not raise commanded power above power=40; gcode:\n{}",
            result.gcode
        );

        assert_golden("15_line_variable_power_min", &result.gcode);
    }

    // ── determinism guard ────────────────────────────────────────────────────

    /// The generator must be a pure function of its inputs: no HashMap iteration
    /// order, no time/random seeding. Running the same compound-path fixture
    /// twice in-process must produce byte-identical output. This is the
    /// in-CI complement to the manual "regenerate twice, diff" check performed
    /// when these goldens were authored (kerf-hardening-program Relay 1C).
    #[tokio::test]
    async fn golden_determinism_two_runs_identical() {
        let mut layer = base_layer("line");
        layer.cut_inner_first = true;
        let make_obj = || {
            let mut obj = rect_obj("compound", 0.0, 0.0, 100.0, 100.0, layer.clone());
            obj.obj_type = "path".to_string();
            obj.paths = vec![
                rect_path(0.0, 0.0, 100.0, 100.0),
                rect_path(30.0, 30.0, 20.0, 20.0),
            ];
            obj
        };

        let run1 = generate_gcode(vec![make_obj()], 150.0, Some(1000.0), None, None, None)
            .await
            .expect("run 1 should succeed");
        let run2 = generate_gcode(vec![make_obj()], 150.0, Some(1000.0), None, None, None)
            .await
            .expect("run 2 should succeed");

        assert_eq!(
            run1.gcode, run2.gcode,
            "generator output must be deterministic across runs"
        );
    }

    // ── safety engine-arm: G-code word parser and arm-diff classifier ──────
    //
    // "Mode line" means a line carrying an M3 or M4 word. The engine-arm rule
    // is that every mode line carries S0 and positive S rides only on G1 words
    // with motion. These helpers read that from emitted text, with no regex
    // crate: a hand-written scanner over `([A-Z])\s*(-?\d*\.?\d+)`.

    /// Every `(letter, number)` word on the code part of `line` (everything
    /// from the first `;` is a comment and is ignored).
    fn words(line: &str) -> Vec<(char, f64)> {
        let code = line.split(';').next().unwrap_or("");
        let bytes = code.as_bytes();
        let mut out = Vec::new();
        let mut i = 0;
        while i < bytes.len() {
            let c = bytes[i] as char;
            if c.is_ascii_uppercase() {
                let mut j = i + 1;
                while j < bytes.len() && (bytes[j] as char).is_ascii_whitespace() {
                    j += 1;
                }
                let start = j;
                if j < bytes.len() && bytes[j] == b'-' {
                    j += 1;
                }
                let digits_start = j;
                let mut seen_dot = false;
                while j < bytes.len() {
                    let d = bytes[j] as char;
                    if d.is_ascii_digit() {
                        j += 1;
                    } else if d == '.' && !seen_dot {
                        seen_dot = true;
                        j += 1;
                    } else {
                        break;
                    }
                }
                let num = &code[start..j];
                let has_digit = code[digits_start..j].bytes().any(|b| b.is_ascii_digit());
                if has_digit && !num.ends_with('.') {
                    if let Ok(v) = num.parse::<f64>() {
                        out.push((c, v));
                        i = j;
                        continue;
                    }
                }
            }
            i += 1;
        }
        out
    }

    fn s_word(line: &str) -> Option<f64> {
        words(line)
            .into_iter()
            .find(|&(c, _)| c == 'S')
            .map(|(_, v)| v)
    }

    fn is_mode_line(line: &str) -> bool {
        words(line)
            .iter()
            .any(|&(c, v)| c == 'M' && (v == 3.0 || v == 4.0))
    }

    fn has_word(line: &str, letter: char, value: f64) -> bool {
        words(line).iter().any(|&(c, v)| c == letter && v == value)
    }

    fn has_xy(line: &str) -> bool {
        words(line).iter().any(|&(c, _)| c == 'X' || c == 'Y')
    }

    /// `line` with its ` S<number>` token removed from the code part. Any `;`
    /// comment is kept byte-for-byte.
    fn strip_s_word(line: &str) -> String {
        let (code, comment) = match line.find(';') {
            Some(k) => (&line[..k], &line[k..]),
            None => (line, ""),
        };
        let bytes = code.as_bytes();
        let mut k = 0;
        while k < bytes.len() {
            let at_token_start = bytes[k] == b'S' && (k == 0 || bytes[k - 1] == b' ');
            if at_token_start {
                let mut j = k + 1;
                if j < bytes.len() && bytes[j] == b'-' {
                    j += 1;
                }
                let num_start = j;
                while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                    j += 1;
                }
                if j > num_start {
                    let from = if k > 0 { k - 1 } else { k };
                    return format!("{}{}{}", &code[..from], &code[j..], comment);
                }
            }
            k += 1;
        }
        line.to_string()
    }

    #[derive(Debug, Default, PartialEq)]
    struct ArmDiff {
        mode_s0: usize,
        g1_gained_s: usize,
    }

    /// Classify every changed line between two programs. The only accepted
    /// changes are class A (a positive mode line goes to S0, nothing else on
    /// the line moves) and class B (a G1 with X/Y and no S gains a positive S).
    fn classify_arm_diff(before: &str, after: &str) -> Result<ArmDiff, String> {
        let bl: Vec<&str> = before.lines().collect();
        let al: Vec<&str> = after.lines().collect();
        if bl.len() != al.len() {
            return Err(format!(
                "line count changed: {} before, {} after",
                bl.len(),
                al.len()
            ));
        }
        let mut diff = ArmDiff::default();
        for (i, (b, a)) in bl.iter().zip(al.iter()).enumerate() {
            let (b, a) = (*b, *a);
            if b == a {
                continue;
            }
            let same_apart_from_s = strip_s_word(b) == strip_s_word(a);
            let after_is_s0 = s_word(a) == Some(0.0);
            let before_s = s_word(b);
            if is_mode_line(b)
                && before_s.is_some_and(|s| s > 0.0)
                && after_is_s0
                && same_apart_from_s
            {
                diff.mode_s0 += 1;
                continue;
            }
            if has_word(b, 'G', 1.0)
                && has_xy(b)
                && before_s.is_none()
                && s_word(a).is_some_and(|s| s > 0.0)
                && same_apart_from_s
            {
                diff.g1_gained_s += 1;
                continue;
            }
            return Err(format!(
                "line {}: {:?} -> {:?} is neither a mode-line S0 nor a G1 gaining S",
                i + 1,
                b,
                a
            ));
        }
        Ok(diff)
    }

    /// Number of mode lines carrying a positive S in `program`.
    fn positive_mode_lines(program: &str) -> usize {
        program
            .lines()
            .filter(|l| is_mode_line(l) && s_word(l).is_some_and(|s| s > 0.0))
            .count()
    }

    #[test]
    fn arm_diff_accepts_only_mode_s0_and_g1_gaining_s() {
        assert_eq!(
            classify_arm_diff("M3 S1000", "M3 S0"),
            Ok(ArmDiff {
                mode_s0: 1,
                g1_gained_s: 0
            })
        );
        assert_eq!(
            classify_arm_diff("M4 S400", "M4 S0"),
            Ok(ArmDiff {
                mode_s0: 1,
                g1_gained_s: 0
            })
        );
        assert_eq!(
            classify_arm_diff("G1 X1.000 Y2.000 F1200", "G1 X1.000 Y2.000 F1200 S600"),
            Ok(ArmDiff {
                mode_s0: 0,
                g1_gained_s: 1
            })
        );
        let before = "G21\nM3 S600\nG1 X1.000 Y2.000 F1200\nG0 X0 Y0\nM4 S250 ; ring\nM5";
        let after = "G21\nM3 S0\nG1 X1.000 Y2.000 F1200 S600\nG0 X0 Y0\nM4 S0 ; ring\nM5";
        assert_eq!(
            classify_arm_diff(before, after),
            Ok(ArmDiff {
                mode_s0: 2,
                g1_gained_s: 1
            })
        );
    }

    #[test]
    fn arm_diff_rejects_everything_else() {
        let cases: [(&str, &str, &str, &str); 8] = [
            ("R1", "G21\nM3 S500", "G21\nM4 S0", "line 2:"),
            ("R2", "G21\nM3 S500", "G21\nM3 S700", "line 2:"),
            (
                "R3",
                "G1 X1.000 Y2.000 F1200 S600",
                "G1 X1.000 Y2.500 F1200 S600",
                "line 1:",
            ),
            (
                "R4",
                "G1 X1.000 Y2.000 F1200 S600",
                "G1 X1.000 Y2.000 F1200 S0",
                "line 1:",
            ),
            ("R5", "G21\nM3 S500", "G21\nM3 S0\nM5", "line count changed"),
            ("R6", "G0 X1.000 Y2.000", "G0 X1.000 Y2.000 S600", "line 1:"),
            ("R7", "G21\nG90\nM3 S500", "G21\nG90\nM3", "line 3:"),
            ("R8", "M3 S500 ; a", "M3 S0 ; b", "line 1:"),
        ];
        for (id, before, after, needle) in cases {
            match classify_arm_diff(before, after) {
                Ok(d) => panic!("{id}: {before:?} -> {after:?} must be rejected, got {d:?}"),
                Err(e) => assert!(
                    e.contains(needle),
                    "{id}: error must name {needle:?}, got {e:?}"
                ),
            }
        }
    }

    // ── safety engine-arm: the fixture matrix (every layer type, M3 and M4) ─

    /// One generated program from the matrix, with what it is expected to say.
    struct Program {
        gcode: String,
        /// `3.0` or `4.0`: the only M3/M4 number the program may carry.
        expected_mode: f64,
        /// The positive S every burning vector G1 must carry; `None` for raster.
        expected_s: Option<f64>,
    }

    fn arm_line_obj(id: &str, layer: CutLayer) -> CutObject {
        let mut obj = rect_obj(id, 0.0, 0.0, 30.0, 20.0, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![rect_path(0.0, 0.0, 30.0, 20.0)];
        obj
    }

    fn arm_layer(mode: &str, power_mode: &str) -> CutLayer {
        CutLayer {
            power: 60.0,
            power_min: 0.0,
            power_mode: power_mode.to_string(),
            ..base_layer(mode)
        }
    }

    fn arm_image_request(
        power_mode: &str,
        pixels: &[(u8, u8, u8, u8)],
        dither: &str,
    ) -> ImageEngraveRequest {
        ImageEngraveRequest {
            image_data: make_rgba_png_base64(4, 1, pixels),
            x: 0.0,
            y: 0.0,
            width: 4.0,
            height: 1.0,
            rotation: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            power: 100.0,
            power_min: 0.0,
            speed: 3000.0,
            passes: 1,
            power_mode: power_mode.to_string(),
            interval: 1.0,
            dither: dither.to_string(),
            overscan: 0.0,
            bidirectional: true,
            scanning_offset: 0.0,
            brightness: 0.0,
            contrast: 0.0,
            gamma: 1.0,
            invert: false,
            workspace_height: 50.0,
            origin_top: false,
            s_value_max: 1000.0,
            power_curve: None,
            newsprint_cell_size: None,
            newsprint_angle: None,
            remove_background: false,
            bg_tolerance: 20.0,
            scan_motion: None,
        }
    }

    async fn arm_vector(objs: Vec<CutObject>) -> String {
        generate_gcode(objs, 100.0, Some(1000.0), None, None, None)
            .await
            .expect("generate_gcode should succeed")
            .gcode
    }

    /// 12 fixtures x {constant, variable} = 24 programs, labelled
    /// `<label>_<power_mode>`. Shared by T1 and T5; labels and parameters must
    /// not change between a before-snapshot and its after-snapshot.
    async fn arm_matrix() -> Vec<(String, Program)> {
        let mut out = Vec::new();
        for pm in ["constant", "variable"] {
            let mode_letter = if pm == "variable" { 4.0 } else { 3.0 };
            let vector = |gcode: String| Program {
                gcode,
                expected_mode: mode_letter,
                expected_s: Some(600.0),
            };
            let name = |label: &str| format!("{label}_{pm}");

            let mut l = arm_layer("line", pm);
            l.passes = 2;
            out.push((
                name("line_plain_2pass"),
                vector(arm_vector(vec![arm_line_obj("plain", l)]).await),
            ));

            let mut l = arm_layer("line", pm);
            l.lead_in = 3.0;
            l.lead_out = 2.0;
            out.push((
                name("line_lead_in_out"),
                vector(arm_vector(vec![arm_line_obj("lead", l)]).await),
            ));

            let mut l = arm_layer("line", pm);
            l.perforation_cut = 3.0;
            l.perforation_skip = 2.0;
            out.push((
                name("line_perforation"),
                vector(arm_vector(vec![arm_line_obj("perf", l)]).await),
            ));

            let mut l = arm_layer("line", pm);
            l.tab_spacing = 8.0;
            l.tab_width = 2.0;
            out.push((
                name("line_tabs"),
                vector(arm_vector(vec![arm_line_obj("tabs", l)]).await),
            ));

            let mut l = arm_layer("line", pm);
            l.perforation_cut = 3.0;
            l.perforation_skip = 2.0;
            l.overcut = 2.5;
            l.lead_out = 2.0;
            out.push((
                name("line_perf_overcut_leadout"),
                vector(arm_vector(vec![arm_line_obj("perf_oc_lo", l)]).await),
            ));

            let mut l = arm_layer("fill", pm);
            l.interval = 5.0;
            l.overscan = 0.0;
            let obj = rect_obj("fill0", 0.0, 0.0, 20.0, 20.0, l);
            out.push((name("fill_overscan0"), vector(arm_vector(vec![obj]).await)));

            let mut l = arm_layer("fill", pm);
            l.interval = 5.0;
            l.overscan = 2.0;
            l.bidirectional = true;
            let obj = rect_obj("fill2", 0.0, 0.0, 20.0, 20.0, l);
            out.push((name("fill_overscan2"), vector(arm_vector(vec![obj]).await)));

            let mut l = arm_layer("fill", pm);
            l.interval = 5.0;
            l.overscan = 1.0;
            l.cross_hatch = true;
            l.fill_order = Some("flood".to_string());
            l.scan_angle = 30.0;
            let obj = rect_obj("hatch", 0.0, 0.0, 20.0, 20.0, l);
            out.push((
                name("fill_hatch_flood_30"),
                vector(arm_vector(vec![obj]).await),
            ));

            let mut l = arm_layer("offsetFill", pm);
            l.interval = 2.0;
            let mut obj = rect_obj("offset", 0.0, 0.0, 20.0, 20.0, l);
            obj.obj_type = "path".to_string();
            obj.paths = vec![rect_path(0.0, 0.0, 20.0, 20.0)];
            out.push((name("offset_fill"), vector(arm_vector(vec![obj]).await)));

            let outer = rect_path(0.0, 0.0, 40.0, 40.0);
            let hole = rect_path(15.0, 15.0, 10.0, 10.0);
            let mut ml = arm_layer("maskFill", pm);
            ml.interval = 5.0;
            let mut mask_obj = rect_obj("mf_fill", 0.0, 0.0, 40.0, 40.0, ml);
            mask_obj.obj_type = "path".to_string();
            mask_obj.paths = vec![outer.clone(), hole];
            mask_obj.layer_index = Some(0);
            let mut ll = arm_layer("line", pm);
            ll.cut_inner_first = false;
            let mut line_obj = rect_obj("mf_perimeter", 0.0, 0.0, 40.0, 40.0, ll);
            line_obj.obj_type = "path".to_string();
            line_obj.paths = vec![outer];
            line_obj.layer_index = Some(0);
            out.push((
                name("maskfill_then_line"),
                vector(arm_vector(vec![line_obj, mask_obj]).await),
            ));

            let bw = [
                (0, 0, 0, 255),
                (255, 255, 255, 255),
                (0, 0, 0, 255),
                (255, 255, 255, 255),
            ];
            let img = generate_image_gcode(arm_image_request(pm, &bw, "threshold"))
                .await
                .expect("generate_image_gcode should succeed");
            out.push((
                name("image_threshold"),
                Program {
                    gcode: img.gcode,
                    expected_mode: mode_letter,
                    expected_s: None,
                },
            ));

            let grey = [
                (0, 0, 0, 255),
                (128, 128, 128, 255),
                (200, 200, 200, 255),
                (255, 255, 255, 255),
            ];
            let img = generate_image_gcode(arm_image_request(pm, &grey, "grayscale"))
                .await
                .expect("generate_image_gcode should succeed");
            out.push((
                name("image_grayscale"),
                Program {
                    gcode: img.gcode,
                    // Grayscale forces M4 whatever the layer says.
                    expected_mode: 4.0,
                    expected_s: None,
                },
            ));
        }
        out
    }

    const ARM_MATRIX_OUT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/target/arm-matrix-out");
    const GOLDEN_BEFORE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/target/golden-before");

    fn gcode_files(dir: &std::path::Path) -> std::collections::BTreeMap<String, String> {
        let mut out = std::collections::BTreeMap::new();
        let entries =
            std::fs::read_dir(dir).unwrap_or_else(|e| panic!("cannot read {}: {e}", dir.display()));
        for entry in entries {
            let path = entry.expect("dir entry").path();
            if path.extension().and_then(|x| x.to_str()) == Some("gcode") {
                let name = path.file_name().unwrap().to_string_lossy().to_string();
                let text = std::fs::read_to_string(&path)
                    .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
                out.insert(name, text);
            }
        }
        out
    }

    /// T5: write every matrix program to `target/arm-matrix-out/<label>_<mode>.gcode`.
    /// Run explicitly (`-- --ignored`) to snapshot before/after an engine change.
    #[tokio::test]
    #[ignore]
    async fn arm_matrix_snapshot() {
        let dir = std::path::Path::new(ARM_MATRIX_OUT);
        if dir.exists() {
            std::fs::remove_dir_all(dir).expect("clear arm-matrix-out");
        }
        std::fs::create_dir_all(dir).expect("create arm-matrix-out");
        let matrix = arm_matrix().await;
        for (label, prog) in &matrix {
            std::fs::write(dir.join(format!("{label}.gcode")), &prog.gcode)
                .unwrap_or_else(|e| panic!("write {label}: {e}"));
        }
        let written = gcode_files(dir);
        assert_eq!(matrix.len(), 24, "matrix must hold 24 programs");
        assert_eq!(written.len(), 24, "must write exactly 24 distinct files");
    }

    /// T4: one-shot proof that a regeneration changed nothing but mode lines
    /// going to S0. Needs `target/golden-before` (the committed goldens plus
    /// `matrix/`, the T5 snapshot taken before the engine edit).
    #[test]
    #[ignore]
    fn golden_corpus_regeneration_is_arm_only() {
        let before_dir = std::path::Path::new(GOLDEN_BEFORE);
        assert!(
            before_dir.is_dir(),
            "{} is missing: snapshot the before state first",
            before_dir.display()
        );
        let before = gcode_files(before_dir);
        let after = gcode_files(&golden_dir());
        assert!(
            !after.is_empty() && before.len() >= after.len(),
            "before dir holds {} .gcode files, tests/golden holds {}",
            before.len(),
            after.len()
        );
        let before_m = gcode_files(&before_dir.join("matrix"));
        let after_m = gcode_files(std::path::Path::new(ARM_MATRIX_OUT));

        let check = |corpus: &str,
                     before: &std::collections::BTreeMap<String, String>,
                     after: &std::collections::BTreeMap<String, String>|
         -> (usize, usize) {
            assert_eq!(
                before.keys().collect::<Vec<_>>(),
                after.keys().collect::<Vec<_>>(),
                "{corpus}: before and after file sets differ"
            );
            let mut total = ArmDiff::default();
            let mut positive_before = 0;
            let mut errors = Vec::new();
            for (name, b) in before {
                let a = &after[name];
                let pos = positive_mode_lines(b);
                positive_before += pos;
                match classify_arm_diff(b, a) {
                    Ok(d) => {
                        println!(
                            "{corpus} {name}: mode_s0={} g1_gained_s={} (positive mode lines before: {pos})",
                            d.mode_s0, d.g1_gained_s
                        );
                        total.mode_s0 += d.mode_s0;
                        total.g1_gained_s += d.g1_gained_s;
                    }
                    Err(e) => errors.push(format!("{corpus} {name}: {e}")),
                }
                assert_eq!(
                    positive_mode_lines(a),
                    0,
                    "{corpus} {name}: positive mode line left after regeneration"
                );
            }
            let changed = before.iter().filter(|(n, b)| after[*n] != **b).count();
            println!(
                "{corpus} TOTAL: files={} changed={changed} mode_s0={} g1_gained_s={} rejects={} positive_before={positive_before}",
                before.len(),
                total.mode_s0,
                total.g1_gained_s,
                errors.len()
            );
            assert!(
                errors.is_empty(),
                "{corpus}: rejects:\n{}",
                errors.join("\n")
            );
            assert_eq!(
                total.g1_gained_s, 0,
                "{corpus}: no G1 may gain S in this batch"
            );
            assert_eq!(
                total.mode_s0, positive_before,
                "{corpus}: mode_s0 must equal the positive mode lines before"
            );
            (total.mode_s0, positive_before)
        };

        let (g, _) = check("golden", &before, &after);
        assert_eq!(before_m.len(), 24, "before matrix must hold 24 files");
        assert_eq!(after_m.len(), 24, "after matrix must hold 24 files");
        let (m, _) = check("matrix", &before_m, &after_m);
        assert!(
            g + m >= 1,
            "vacuous: no positive mode line in the before set"
        );
    }

    /// I1 and I2 over one program. Returns the number of mode lines seen.
    fn assert_never_arms(ctx: &str, gcode: &str) -> usize {
        let mut mode_lines = 0;
        for (i, line) in gcode.lines().enumerate() {
            let s = s_word(line);
            if is_mode_line(line) {
                mode_lines += 1;
                assert_eq!(
                    s,
                    Some(0.0),
                    "I1 ({ctx}) line {}: every M3/M4 line must carry S0: {line:?}",
                    i + 1
                );
            }
            if s.is_some_and(|v| v > 0.0) {
                assert!(
                    has_word(line, 'G', 1.0) && has_xy(line),
                    "I2 ({ctx}) line {}: positive S only on a G1 with X or Y: {line:?}",
                    i + 1
                );
            }
        }
        mode_lines
    }

    /// T1: no layer type, in either power mode, arms a stationary beam.
    #[tokio::test]
    async fn arm_invariants_every_layer_type() {
        let matrix = arm_matrix().await;
        assert_eq!(matrix.len(), 24, "matrix must hold 24 programs");
        for (label, prog) in &matrix {
            let modes = assert_never_arms(label, &prog.gcode);
            assert!(modes >= 1, "I3 ({label}): program has no mode line");
            let mut section = "";
            let mut positive_g1 = 0;
            for (i, line) in prog.gcode.lines().enumerate() {
                let n = i + 1;
                for marker in ["; Cut:", "; Offset Fill:", "; Engrave:", "; Mask Fill:"] {
                    if line.starts_with(marker) {
                        section = marker;
                    }
                }
                for &(c, v) in &words(line) {
                    if c == 'M' && (v == 3.0 || v == 4.0) {
                        assert_eq!(
                            v, prog.expected_mode,
                            "I3 ({label}) line {n}: wrong mode letter: {line:?}"
                        );
                    }
                }
                if !has_word(line, 'G', 1.0) {
                    continue;
                }
                let s = s_word(line);
                assert!(
                    s.is_some(),
                    "I4 ({label}) line {n}: every G1 must carry its own S: {line:?}"
                );
                let s = s.unwrap();
                if s > 0.0 {
                    positive_g1 += 1;
                }
                match (prog.expected_s, section) {
                    (Some(want), "; Cut:") | (Some(want), "; Offset Fill:") => assert_eq!(
                        s, want,
                        "P1 ({label}) line {n}: a {section} G1 must keep its power: {line:?}"
                    ),
                    (Some(want), "; Engrave:") => assert!(
                        s == 0.0 || s == want,
                        "P1 ({label}) line {n}: an engrave G1 is S0 or S{want}: {line:?}"
                    ),
                    _ => assert!(
                        s <= 1000.0,
                        "P1 ({label}) line {n}: raster S above s_value_max: {line:?}"
                    ),
                }
            }
            assert!(
                positive_g1 >= 1,
                "P1 ({label}): no G1 carries positive power; the program burns nothing"
            );
        }
    }

    /// T2: the committed corpus never arms. Guards a future regeneration from
    /// pinning a re-armed program as the new truth. (Kills no code mutant: it
    /// reads committed files.)
    #[test]
    fn committed_goldens_never_arm() {
        let files = gcode_files(&golden_dir());
        assert!(
            files.len() >= 16,
            "expected at least 16 goldens, found {}",
            files.len()
        );
        let modes: usize = files
            .iter()
            .map(|(name, text)| assert_never_arms(name, text))
            .sum();
        assert!(modes >= 1, "vacuous: no mode line across the corpus");
    }

    // ── safety leadin: every path starts G0 + mode line; no burning G1 stands still ─

    const SECTION_MARKERS: [&str; 5] = [
        "; Cut:",
        "; Engrave:",
        "; Offset Fill:",
        "; Mask Fill:",
        "; Pass ",
    ];

    /// The section marker `line` starts with, if any.
    fn starts_section(line: &str) -> Option<&'static str> {
        SECTION_MARKERS
            .iter()
            .copied()
            .find(|m| line.starts_with(m))
    }

    /// One step of a motor at the owner's $100/$101 = 80 steps/mm. A literal on
    /// purpose, never the engine's MIN_G1_AXIS_MM, so a mutant of the engine
    /// constant cannot move this yardstick.
    const STEP_MM: f64 = 0.0125;

    /// What a controller reading the program so far would believe.
    #[derive(Clone, Debug, Default)]
    struct LeadinState {
        pos: (f64, f64),
        positioned: bool,
        armed: bool,
        spindle_on: bool,
        section: &'static str,
    }

    impl LeadinState {
        fn step(&mut self, line: &str) {
            if let Some(m) = starts_section(line) {
                self.section = m;
            }
            let resets = starts_section(line).is_some() || has_word(line, 'M', 5.0);
            if resets {
                self.positioned = false;
                self.armed = false;
            }
            if has_word(line, 'M', 5.0) {
                self.spindle_on = false;
            }
            if is_mode_line(line) {
                self.armed = true;
                self.spindle_on = true;
            }
            let g0 = has_word(line, 'G', 0.0);
            if (g0 || has_word(line, 'G', 1.0)) && has_xy(line) {
                self.pos = g1_target(line, self.pos);
                if g0 {
                    self.positioned = true;
                }
            }
        }

        /// A mask fill that has left the laser enabled: an `M5` here is a seal.
        fn sealable(&self) -> bool {
            self.section == "; Mask Fill:" && self.spindle_on
        }
    }

    /// The modal X/Y target of a motion line from `pos`.
    fn g1_target(line: &str, pos: (f64, f64)) -> (f64, f64) {
        let mut t = pos;
        for (c, v) in words(line) {
            if c == 'X' {
                t.0 = v;
            } else if c == 'Y' {
                t.1 = v;
            }
        }
        t
    }

    /// True when a move from `from` to `to` (as written) is at least one step on some axis.
    fn g1_moves_text(from: (f64, f64), to: (f64, f64)) -> bool {
        (to.0 - from.0).abs() >= STEP_MM || (to.1 - from.1).abs() >= STEP_MM
    }

    fn is_g1_xy(line: &str) -> bool {
        has_word(line, 'G', 1.0) && has_xy(line)
    }

    fn is_positive_g1(line: &str) -> bool {
        is_g1_xy(line) && s_word(line).is_some_and(|s| s > 0.0)
    }

    fn is_g0_xy(line: &str) -> bool {
        has_word(line, 'G', 0.0) && has_xy(line)
    }

    fn is_mode_s0(line: &str) -> bool {
        is_mode_line(line) && s_word(line) == Some(0.0)
    }

    fn f_word(line: &str) -> Option<f64> {
        words(line)
            .into_iter()
            .find(|&(c, _)| c == 'F')
            .map(|(_, v)| v)
    }

    fn same_f_and_s(b: &str, a: &str) -> bool {
        f_word(b) == f_word(a) && s_word(b) == s_word(a)
    }

    fn is_boundary(line: &str) -> bool {
        line.is_empty() || starts_section(line).is_some() || line.starts_with("; KERF:FOOTER_BEGIN")
    }

    /// I-SEAM, I-ARM, I-DISP and I-STEP over one program. Each line is checked
    /// against the state BEFORE it.
    fn leadin_violations(label: &str, gcode: &str) -> Vec<String> {
        let mut st = LeadinState::default();
        let mut out = Vec::new();
        for (i, line) in gcode.lines().enumerate() {
            let n = i + 1;
            if starts_section(line).is_some() && st.spindle_on {
                out.push(format!(
                    "I-SEAM {label} line {n}: section starts with the laser enabled: {line:?}"
                ));
            }
            if is_positive_g1(line) && !(st.positioned && st.armed) {
                out.push(format!(
                    "I-ARM {label} line {n}: burning G1 without a G0 and mode line since the last M5: {line:?}"
                ));
            }
            if is_g1_xy(line) {
                let t = g1_target(line, st.pos);
                if (t.0 - st.pos.0).abs() < 1e-9 && (t.1 - st.pos.1).abs() < 1e-9 {
                    out.push(format!(
                        "I-DISP {label} line {n}: G1 with zero displacement: {line:?}"
                    ));
                }
            }
            if is_positive_g1(line)
                && matches!(st.section, "; Cut:" | "; Engrave:" | "; Offset Fill:")
                && !g1_moves_text(st.pos, g1_target(line, st.pos))
            {
                out.push(format!(
                    "I-STEP {label} line {n}: burning G1 moves less than one step: {line:?}"
                ));
            }
            st.step(line);
        }
        out
    }

    #[derive(Debug, Default, PartialEq)]
    struct LeadinDiff {
        start: usize,
        retarget: usize,
        delete: usize,
        seal: usize,
    }

    /// Classify a regeneration. Accepted changes: S (a G0 + S0 mode line inserted
    /// before an unarmed burn), R (the first burn after an inserted start moves
    /// by less than a step), M (an M5 sealing a mask fill at a boundary), D (a
    /// G1 that does not move the fixed program's head removed).
    fn classify_leadin_diff(before: &str, after: &str) -> Result<LeadinDiff, String> {
        let bl: Vec<&str> = before.lines().collect();
        let al: Vec<&str> = after.lines().collect();
        let (mut i, mut j) = (0usize, 0usize);
        let mut b_st = LeadinState::default();
        let mut a_st = LeadinState::default();
        let mut just_started = false;
        let mut diff = LeadinDiff::default();
        while i < bl.len() || j < al.len() {
            if i >= bl.len() {
                return Err(format!(
                    "after line {}: {:?} is not a leadin change (before has ended)",
                    j + 1,
                    al[j]
                ));
            }
            let b = bl[i];
            if j >= al.len() {
                let bt = g1_target(b, b_st.pos);
                if is_g1_xy(b) && !g1_moves_text(a_st.pos, bt) {
                    b_st.step(b);
                    i += 1;
                    diff.delete += 1;
                    continue;
                }
                return Err(format!(
                    "before line {}: {:?} is not a leadin change (after has ended)",
                    i + 1,
                    b
                ));
            }
            let a = al[j];
            if b == a {
                b_st.step(b);
                a_st.step(a);
                i += 1;
                j += 1;
                just_started = false;
                continue;
            }
            let (bt, at) = (g1_target(b, b_st.pos), g1_target(a, a_st.pos));
            let may_delete = is_g1_xy(b) && !g1_moves_text(a_st.pos, bt);
            let may_start = is_positive_g1(b) && !(b_st.positioned && b_st.armed);
            let may_seal = a == "M5" && b_st.sealable() && is_boundary(b);
            let may_retarget = just_started && same_f_and_s(b, a) && !g1_moves_text(bt, at);
            if may_start && is_g0_xy(a) && j + 1 < al.len() && is_mode_s0(al[j + 1]) {
                a_st.step(a);
                a_st.step(al[j + 1]);
                j += 2;
                diff.start += 1;
                just_started = true;
                continue;
            }
            if may_retarget && is_positive_g1(b) && is_positive_g1(a) {
                b_st.step(b);
                a_st.step(a);
                i += 1;
                j += 1;
                diff.retarget += 1;
                just_started = false;
                continue;
            }
            if may_seal {
                a_st.step(a);
                j += 1;
                diff.seal += 1;
                continue;
            }
            if may_delete {
                b_st.step(b);
                i += 1;
                diff.delete += 1;
                continue;
            }
            return Err(format!(
                "before line {} / after line {}: {:?} -> {:?} is not a leadin change",
                i + 1,
                j + 1,
                b,
                a
            ));
        }
        Ok(diff)
    }

    /// Number of section or footer markers `before` reaches while a mask fill
    /// has left the laser enabled: the seals a correct regeneration inserts.
    fn expected_seals(before: &str) -> usize {
        let mut st = LeadinState::default();
        let mut n = 0;
        for line in before.lines() {
            if (starts_section(line).is_some() || line.starts_with("; KERF:FOOTER_BEGIN"))
                && st.sealable()
            {
                n += 1;
            }
            st.step(line);
        }
        n
    }

    /// T-L3: the classifier accepts each known class with the right counts.
    #[test]
    fn leadin_diff_accepts_only_known_classes() {
        let ld = |start, retarget, delete, seal| LeadinDiff {
            start,
            retarget,
            delete,
            seal,
        };
        // A1: a duplicate G1 removed
        let b = "; Cut: a\nG0 X0.000 Y0.000\nM3 S0\nG1 X5.000 Y0.000 F1200 S600\nG1 X5.000 Y0.000 F1200 S600\nM5";
        let a = "; Cut: a\nG0 X0.000 Y0.000\nM3 S0\nG1 X5.000 Y0.000 F1200 S600\nM5";
        assert_eq!(classify_leadin_diff(b, a), Ok(ld(0, 0, 1, 0)), "A1");
        // A2: a start inserted
        let b = "; Cut: a\nG1 X10.000 Y90.000 F1200 S600\nM5";
        let a = "; Cut: a\nG0 X7.000 Y90.000\nM3 S0\nG1 X10.000 Y90.000 F1200 S600\nM5";
        assert_eq!(classify_leadin_diff(b, a), Ok(ld(1, 0, 0, 0)), "A2");
        // A3: a start inserted and the first burn retargeted
        let b = "; Cut: a\nG1 X10.001 Y90.000 F1200 S600\nM5";
        assert_eq!(classify_leadin_diff(b, a), Ok(ld(1, 1, 0, 0)), "A3");
        // A4: a mask fill sealed
        let b = "; Mask Fill: m\nM3 S0\nG0 X0.000 Y10.000 S0\nG1 X40.000 F1200 S1000\n\n; Cut: c";
        let a =
            "; Mask Fill: m\nM3 S0\nG0 X0.000 Y10.000 S0\nG1 X40.000 F1200 S1000\nM5\n\n; Cut: c";
        assert_eq!(classify_leadin_diff(b, a), Ok(ld(0, 0, 0, 1)), "A4");
        // A5: path_all_coincide
        let b = "; Cut: z\nG1 X20.000 Y80.000 F1200 S600\nG1 X20.000 Y80.000 F1200 S600\nM5";
        let a = "; Cut: z\nG0 X20.000 Y80.000\nM3 S0\nM5";
        assert_eq!(classify_leadin_diff(b, a), Ok(ld(1, 0, 2, 0)), "A5");
        // A6: identical
        let p = "; Cut: a\nG0 X0.000 Y0.000\nM3 S0\nG1 X5.000 Y0.000 F1200 S600\nM5";
        assert_eq!(classify_leadin_diff(p, p), Ok(ld(0, 0, 0, 0)), "A6");
    }

    /// T-L3b: everything else is rejected, naming the offending line.
    #[test]
    fn leadin_diff_rejects_everything_else() {
        let armed = "; Cut: a\nG0 X0.000 Y0.000\nM3 S0";
        let cases: Vec<(&str, String, String, &str)> = vec![
            (
                "R1",
                format!("{armed}\nG1 X5.000 Y0.000 F1200 S600\nM5"),
                format!("{armed}\nM5"),
                "before line 4",
            ),
            (
                "R2",
                format!("{armed}\nG1 X5.000 Y0.000 F1200 S600\nM5"),
                format!("{armed}\nG0 X0.000 Y0.000\nM3 S0\nG1 X5.000 Y0.000 F1200 S600\nM5"),
                "before line 4",
            ),
            (
                "R3",
                format!("{armed}\nG1 X5.000 Y0.000 F1200 S600\n\n; Cut: b"),
                format!("{armed}\nG1 X5.000 Y0.000 F1200 S600\nM5\n\n; Cut: b"),
                "after line 5",
            ),
            (
                "R4",
                format!("{armed}\nG1 X5.000 Y0.000 F1200 S600\nM5"),
                format!("{armed}\nG1 X5.001 Y0.000 F1200 S600\nM5"),
                "before line 4",
            ),
            (
                "R5",
                "; Cut: a\nG1 X10.001 Y90.000 F1200 S600\nM5".to_string(),
                "; Cut: a\nG0 X7.000 Y90.000\nM3 S0\nG1 X10.000 Y90.000 F1200 S500\nM5".to_string(),
                "before line 2",
            ),
            (
                "R6",
                format!("{armed}\nG1 X5.000 Y0.000 F1200 S600\nM5"),
                format!("{armed}\nG1 X5.000 Y0.000 F1200 S600\nG1 X7.000 Y0.000 F1200 S600\nM5"),
                "after line 5",
            ),
            (
                "R7",
                "; Cut: a\nG1 X10.000 Y90.000 F1200 S600\nM5".to_string(),
                "; Cut: a\nM3 S0\nG1 X10.000 Y90.000 F1200 S600\nM5".to_string(),
                "before line 2",
            ),
            (
                "R8",
                "; Mask Fill: m\nM3 S0\nG1 X40.000 F1200 S1000\nM5\n\n; Cut: c".to_string(),
                "; Mask Fill: m\nM3 S0\nG1 X40.000 F1200 S1000\nM5\nM5\n\n; Cut: c".to_string(),
                "after line 5",
            ),
            (
                "R9",
                format!("{armed}\nG1 X5.000 Y0.000 F1200 S600\nM5"),
                "; Cut: a\nM3 S0\nG1 X5.000 Y0.000 F1200 S600\nM5".to_string(),
                "before line 2",
            ),
        ];
        for (id, before, after, needle) in cases {
            match classify_leadin_diff(&before, &after) {
                Ok(d) => panic!("{id}: {before:?} -> {after:?} must be rejected, got {d:?}"),
                Err(e) => assert!(
                    e.contains(needle),
                    "{id}: error must name {needle:?}, got {e:?}"
                ),
            }
        }
    }

    /// T-L3c: the checker flags each known-bad shape, and only those.
    #[test]
    fn leadin_checker_flags_known_bad_programs() {
        let has = |v: &[String], id: &str| v.iter().any(|m| m.starts_with(id));
        // K1: clean
        let k1 = "; Cut: a\nG0 X0.000 Y0.000\nM3 S0\nG1 X5.000 Y0.000 F1200 S600\nM5\n\n; Cut: b";
        assert_eq!(leadin_violations("K1", k1), Vec::<String>::new(), "K1");
        // K2: burn straight after the marker
        let k2 = leadin_violations("K2", "; Cut: a\nG1 X5.000 Y0.000 F1200 S600\nM5");
        assert!(has(&k2, "I-ARM"), "K2: {k2:?}");
        // K3: the M5 resets arming within a section
        let k3 = leadin_violations(
            "K3",
            "; Cut: a\nG0 X0.000 Y0.000\nM3 S0\nG1 X5.000 Y0.000 F1200 S600\nM5\nG0 X10.000 Y0.000\nG1 X15.000 Y0.000 F1200 S600\nM5",
        );
        assert_eq!(k3.len(), 1, "K3: {k3:?}");
        assert!(
            k3[0].starts_with("I-ARM K3 line 7"),
            "K3: second burn must be I-ARM: {k3:?}"
        );
        // K4: a repeated G1
        let k4 = leadin_violations(
            "K4",
            "; Cut: a\nG0 X0.000 Y0.000\nM3 S0\nG1 X5.000 Y0.000 F1200 S600\nG1 X5.000 Y0.000 F1200 S600\nM5",
        );
        assert!(has(&k4, "I-DISP"), "K4: {k4:?}");
        // K5: sub-step burn in a vector section
        let k5 = leadin_violations(
            "K5",
            "; Cut: a\nG0 X0.000 Y0.000\nM3 S0\nG1 X0.010 Y0.000 F1200 S600\nM5",
        );
        assert!(has(&k5, "I-STEP"), "K5: {k5:?}");
        // K6: a mask fill hands the next section an enabled laser
        let k6 = leadin_violations(
            "K6",
            "; Mask Fill: m\nM3 S0\nG0 X0.000 Y10.000 S0\nG1 X40.000 F1200 S1000\n\n; Cut: c",
        );
        assert!(has(&k6, "I-SEAM"), "K6: {k6:?}");
        // K7: a sub-step raster burn is out of I-STEP's scope
        let k7 = leadin_violations(
            "K7",
            "; Mask Fill: m\nM3 S0\nG0 X0.000 Y10.000 S0\nG1 X0.010 F1200 S1000\nM5",
        );
        assert_eq!(k7, Vec::<String>::new(), "K7");
    }

    /// One leadin matrix program and what it must satisfy.
    struct LeadinFixture {
        gcode: String,
        /// P2: the path perimeter (times passes) the burn must cover.
        perimeter: Option<f64>,
        /// P3: the requested lead-in length.
        lead_in: Option<f64>,
        /// P1: whether anything must burn.
        expect_burn: bool,
    }

    fn pts_perimeter(pts: &[(f64, f64)], closed: bool) -> f64 {
        let mut p = 0.0;
        for w in pts.windows(2) {
            p += ((w[1].0 - w[0].0).powi(2) + (w[1].1 - w[0].1).powi(2)).sqrt();
        }
        if closed && pts.len() > 2 {
            let (f, l) = (pts[0], pts[pts.len() - 1]);
            p += ((f.0 - l.0).powi(2) + (f.1 - l.1).powi(2)).sqrt();
        }
        p
    }

    fn obj_perimeter(obj: &CutObject) -> f64 {
        let seg = crate::engine::gcode_gen::object_to_path(obj);
        let pts: Vec<(f64, f64)> = seg.points.iter().map(|p| (p.x, p.y)).collect();
        pts_perimeter(&pts, seg.closed)
    }

    fn leadin_path_obj(id: &str, pts: &[(f64, f64)], layer: CutLayer) -> CutObject {
        let min_x = pts.iter().map(|p| p.0).fold(f64::MAX, f64::min);
        let min_y = pts.iter().map(|p| p.1).fold(f64::MAX, f64::min);
        let max_x = pts.iter().map(|p| p.0).fold(f64::MIN, f64::max);
        let max_y = pts.iter().map(|p| p.1).fold(f64::MIN, f64::max);
        let mut obj = rect_obj(id, min_x, min_y, max_x - min_x, max_y - min_y, layer);
        obj.obj_type = "path".to_string();
        obj.paths = vec![PathSegment {
            points: pts.iter().map(|&(x, y)| Point { x, y }).collect(),
            closed: true,
        }];
        obj
    }

    fn rounded_obj(id: &str, x: f64, y: f64, w: f64, h: f64, r: f64, layer: CutLayer) -> CutObject {
        let mut obj = rect_obj(id, x, y, w, h, layer);
        obj.corner_radius = Some(r);
        obj
    }

    /// 17 fixtures x {constant, variable} = 34 programs, labelled
    /// `<label>_<power_mode>`. Labels and parameters must not change between a
    /// before-snapshot and its after-snapshot.
    async fn leadin_matrix() -> Vec<(String, LeadinFixture)> {
        let mut out = Vec::new();
        for pm in ["constant", "variable"] {
            let name = |label: &str| format!("{label}_{pm}");
            let line = |lead_in: f64| {
                let mut l = arm_layer("line", pm);
                l.lead_in = lead_in;
                l
            };
            let fx = |gcode: String, perimeter: Option<f64>, lead_in: Option<f64>, expect_burn| {
                LeadinFixture {
                    gcode,
                    perimeter,
                    lead_in,
                    expect_burn,
                }
            };

            // pill_leadin
            let obj = rounded_obj("pill", 10.0, 10.0, 10.0, 20.0, 5.0, line(3.0));
            let p = obj_perimeter(&obj);
            out.push((
                name("pill_leadin"),
                fx(arm_vector(vec![obj]).await, Some(p), Some(3.0), true),
            ));

            // pill_after_maskfill: depends on the A4b partition (commands/gcode.rs:75-110) emitting the mask fill first
            let outer = rect_path(0.0, 0.0, 40.0, 40.0);
            let hole = rect_path(15.0, 15.0, 10.0, 10.0);
            let mut ml = arm_layer("maskFill", pm);
            ml.interval = 5.0;
            let mut mask_obj = rect_obj("mf_fill", 0.0, 0.0, 40.0, 40.0, ml);
            mask_obj.obj_type = "path".to_string();
            mask_obj.paths = vec![outer, hole];
            mask_obj.layer_index = Some(0);
            let mut pill = rounded_obj("pill", 50.0, 10.0, 10.0, 20.0, 5.0, line(3.0));
            pill.layer_index = Some(0);
            let p = obj_perimeter(&pill);
            out.push((
                name("pill_after_maskfill"),
                fx(
                    arm_vector(vec![pill, mask_obj]).await,
                    Some(p),
                    Some(3.0),
                    true,
                ),
            ));

            // pill_radius_clamp
            let obj = rounded_obj("pill", 10.0, 10.0, 10.0, 20.0, 8.0, line(3.0));
            let p = obj_perimeter(&obj);
            out.push((
                name("pill_radius_clamp"),
                fx(arm_vector(vec![obj]).await, Some(p), Some(3.0), true),
            ));

            // pill_wide
            let mut l = line(3.0);
            l.lead_out = 2.0;
            let obj = rounded_obj("pill", 10.0, 10.0, 20.0, 10.0, 5.0, l);
            let p = obj_perimeter(&obj);
            out.push((
                name("pill_wide"),
                fx(arm_vector(vec![obj]).await, Some(p), Some(3.0), true),
            ));

            // rounded_plain_2pass
            let mut l = line(0.0);
            l.passes = 2;
            let obj = rounded_obj("rr", 10.0, 10.0, 30.0, 20.0, 3.0, l);
            let p = obj_perimeter(&obj) * 2.0;
            out.push((
                name("rounded_plain_2pass"),
                fx(arm_vector(vec![obj]).await, Some(p), None, true),
            ));

            // rounded_perf (control)
            let mut l = line(2.0);
            l.perforation_cut = 3.0;
            l.perforation_skip = 2.0;
            let obj = rounded_obj("rr", 10.0, 10.0, 30.0, 20.0, 3.0, l);
            out.push((
                name("rounded_perf"),
                fx(arm_vector(vec![obj]).await, None, None, true),
            ));

            // rounded_tabs (control)
            let mut l = line(0.0);
            l.tab_spacing = 8.0;
            l.tab_width = 2.0;
            let obj = rounded_obj("rr", 10.0, 10.0, 30.0, 20.0, 3.0, l);
            out.push((
                name("rounded_tabs"),
                fx(arm_vector(vec![obj]).await, None, None, true),
            ));

            // path_dup_first
            let pts = [
                (10.0, 10.0),
                (10.0, 10.0),
                (30.0, 10.0),
                (30.0, 30.0),
                (10.0, 30.0),
            ];
            let obj = leadin_path_obj("dup", &pts, line(3.0));
            out.push((
                name("path_dup_first"),
                fx(
                    arm_vector(vec![obj]).await,
                    Some(pts_perimeter(&pts, true)),
                    Some(3.0),
                    true,
                ),
            ));

            // path_near_dup_first
            let pts = [
                (10.0, 10.0),
                (10.0008, 10.0),
                (30.0, 10.0),
                (30.0, 30.0),
                (10.0, 30.0),
            ];
            let obj = leadin_path_obj("neardup", &pts, line(3.0));
            out.push((
                name("path_near_dup_first"),
                fx(
                    arm_vector(vec![obj]).await,
                    Some(pts_perimeter(&pts, true)),
                    Some(3.0),
                    true,
                ),
            ));

            // path_all_coincide
            let pts = [(20.0, 20.0); 4];
            let obj = leadin_path_obj("z", &pts, line(3.0));
            out.push((
                name("path_all_coincide"),
                fx(arm_vector(vec![obj]).await, None, None, false),
            ));

            // substep_junction
            let pts = [
                (10.0, 10.0),
                (30.0, 10.0),
                (30.0098, 10.0),
                (30.0098, 30.0),
                (10.0, 30.0),
            ];
            let obj = leadin_path_obj("junction", &pts, line(0.0));
            out.push((
                name("substep_junction"),
                fx(
                    arm_vector(vec![obj]).await,
                    Some(pts_perimeter(&pts, true)),
                    None,
                    true,
                ),
            ));

            // boundary_rounding
            let pts = [
                (10.0006, 10.0),
                (10.0133, 10.0),
                (30.0, 10.0),
                (30.0, 30.0),
                (10.0, 30.0),
            ];
            let obj = leadin_path_obj("rounding", &pts, line(0.0));
            out.push((
                name("boundary_rounding"),
                fx(
                    arm_vector(vec![obj]).await,
                    Some(pts_perimeter(&pts, true)),
                    None,
                    true,
                ),
            ));

            // rect_perf_on_corner
            let mut l = line(0.0);
            l.perforation_cut = 30.0;
            l.perforation_skip = 5.0;
            out.push((
                name("rect_perf_on_corner"),
                fx(
                    arm_vector(vec![arm_line_obj("perf", l)]).await,
                    None,
                    None,
                    true,
                ),
            ));

            // rect_tab_on_corner
            let mut l = line(0.0);
            l.tab_spacing = 30.0;
            l.tab_width = 2.0;
            out.push((
                name("rect_tab_on_corner"),
                fx(
                    arm_vector(vec![arm_line_obj("tabs", l)]).await,
                    None,
                    None,
                    true,
                ),
            ));

            // tiny_extensions
            let mut l = line(0.005);
            l.overcut = 0.005;
            l.lead_out = 0.005;
            out.push((
                name("tiny_extensions"),
                fx(
                    arm_vector(vec![arm_line_obj("tiny", l)]).await,
                    None,
                    None,
                    true,
                ),
            ));

            // zero_width_fill
            let mut l = arm_layer("fill", pm);
            l.interval = 2.0;
            l.overscan = 0.0;
            let obj = rect_obj("zw", 10.0, 10.0, 0.0, 10.0, l);
            out.push((
                name("zero_width_fill"),
                fx(arm_vector(vec![obj]).await, None, None, false),
            ));

            // offset_fill_rounded
            let mut l = arm_layer("offsetFill", pm);
            l.interval = 2.0;
            let obj = rounded_obj("of", 10.0, 10.0, 20.0, 20.0, 3.0, l);
            out.push((
                name("offset_fill_rounded"),
                fx(arm_vector(vec![obj]).await, None, None, true),
            ));
        }
        out
    }

    const LEADIN_MATRIX_OUT: &str =
        concat!(env!("CARGO_MANIFEST_DIR"), "/target/leadin-matrix-out");
    const LEADIN_BEFORE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/target/leadin-before");

    /// T-L5: write every leadin and arm matrix program to
    /// `target/leadin-matrix-out/`. Run explicitly (`-- --ignored`) to snapshot
    /// before and after the engine change.
    #[tokio::test]
    #[ignore]
    async fn leadin_matrix_snapshot() {
        let dir = std::path::Path::new(LEADIN_MATRIX_OUT);
        if dir.exists() {
            std::fs::remove_dir_all(dir).expect("clear leadin-matrix-out");
        }
        std::fs::create_dir_all(dir).expect("create leadin-matrix-out");
        let leadin = leadin_matrix().await;
        for (label, fx) in &leadin {
            std::fs::write(dir.join(format!("leadin__{label}.gcode")), &fx.gcode)
                .unwrap_or_else(|e| panic!("write {label}: {e}"));
        }
        let arm = arm_matrix().await;
        for (label, prog) in &arm {
            std::fs::write(dir.join(format!("arm__{label}.gcode")), &prog.gcode)
                .unwrap_or_else(|e| panic!("write {label}: {e}"));
        }
        assert_eq!(leadin.len(), 34, "leadin matrix must hold 34 programs");
        assert_eq!(arm.len(), 24, "arm matrix must hold 24 programs");
        assert_eq!(
            gcode_files(dir).len(),
            58,
            "must write exactly 58 distinct files"
        );
        let no_burn: Vec<&str> = leadin
            .iter()
            .filter(|(_, f)| !f.expect_burn)
            .map(|(l, _)| l.as_str())
            .collect();
        assert_eq!(no_burn.len(), 4, "expect_burn false: {no_burn:?}");
        assert!(no_burn
            .iter()
            .all(|l| l.starts_with("path_all_coincide_") || l.starts_with("zero_width_fill_")));
        let perims = leadin.iter().filter(|(_, f)| f.perimeter.is_some()).count();
        assert_eq!(perims, 18, "perimeter is Some for 18 programs");
        let leads: Vec<&str> = leadin
            .iter()
            .filter(|(_, f)| f.lead_in.is_some())
            .map(|(l, _)| l.as_str())
            .collect();
        assert_eq!(
            leads.len(),
            12,
            "lead_in is Some for 12 programs: {leads:?}"
        );
        for l in &leads {
            assert!(
                [
                    "pill_leadin_",
                    "pill_after_maskfill_",
                    "pill_radius_clamp_",
                    "pill_wide_",
                    "path_dup_first_",
                    "path_near_dup_first_"
                ]
                .iter()
                .any(|p| l.starts_with(p)),
                "unexpected lead_in fixture {l}"
            );
        }
    }

    /// Expected per-fixture classifier counts: (start, retarget, delete, seal,
    /// delete is a minimum).
    fn leadin_expected(fixture: &str) -> (usize, usize, usize, usize, bool) {
        match fixture {
            "pill_leadin" => (1, 0, 6, 0, false),
            "pill_after_maskfill" => (1, 0, 6, 1, false),
            "pill_radius_clamp" => (1, 0, 6, 0, false),
            "pill_wide" => (0, 0, 7, 0, false),
            "rounded_plain_2pass" => (0, 0, 10, 0, false),
            "rounded_perf" => (0, 0, 0, 0, false),
            "rounded_tabs" => (0, 0, 0, 0, false),
            "path_dup_first" => (1, 0, 0, 0, false),
            "path_near_dup_first" => (1, 1, 0, 0, false),
            "path_all_coincide" => (1, 0, 4, 0, false),
            "substep_junction" => (0, 0, 1, 0, false),
            "boundary_rounding" => (0, 0, 1, 0, false),
            "rect_perf_on_corner" => (0, 0, 1, 0, false),
            "rect_tab_on_corner" => (0, 0, 1, 0, false),
            "tiny_extensions" => (0, 0, 3, 0, false),
            "zero_width_fill" => (0, 0, 1, 0, true),
            "offset_fill_rounded" => (0, 0, 4, 0, true),
            other => panic!("no expectation for leadin fixture {other:?}"),
        }
    }

    /// T-L4: one-shot proof that the regeneration changed only classified
    /// lines. Needs `target/leadin-before` (the goldens) and
    /// `target/leadin-before/matrix` (the T-L5 snapshot at Commit 1), and the
    /// after-snapshot in `target/leadin-matrix-out`.
    #[test]
    #[ignore]
    fn leadin_regeneration_is_classified() {
        let before_dir = std::path::Path::new(LEADIN_BEFORE);
        assert!(
            before_dir.is_dir(),
            "{} is missing: snapshot the before state first",
            before_dir.display()
        );
        let before_g = gcode_files(before_dir);
        let after_g = gcode_files(&golden_dir());
        assert!(before_g.len() >= 16, "before goldens: {}", before_g.len());
        let before_m = gcode_files(&before_dir.join("matrix"));
        let after_m = gcode_files(std::path::Path::new(LEADIN_MATRIX_OUT));
        assert_eq!(before_m.len(), 58, "before matrix must hold 58 files");
        assert_eq!(after_m.len(), 58, "after matrix must hold 58 files");

        let mut errors = Vec::new();
        for (corpus, before, after) in [
            ("golden", &before_g, &after_g),
            ("matrix", &before_m, &after_m),
        ] {
            assert_eq!(
                before.keys().collect::<Vec<_>>(),
                after.keys().collect::<Vec<_>>(),
                "{corpus}: before and after file sets differ"
            );
            for (name, b) in before {
                let a = &after[name];
                let d = match classify_leadin_diff(b, a) {
                    Ok(d) => d,
                    Err(e) => {
                        errors.push(format!("{corpus} {name}: Err {e}"));
                        continue;
                    }
                };
                println!(
                    "{corpus} {name}: start={} retarget={} delete={} seal={}",
                    d.start, d.retarget, d.delete, d.seal
                );
                let expect = if let Some(rest) = name.strip_prefix("leadin__") {
                    let label = rest.trim_end_matches(".gcode");
                    let fixture = label
                        .strip_suffix("_constant")
                        .or_else(|| label.strip_suffix("_variable"))
                        .expect("leadin label ends in a power mode");
                    let (s, r, del, seal, del_min) = leadin_expected(fixture);
                    let del_ok = if del_min {
                        d.delete >= del
                    } else {
                        d.delete == del
                    };
                    (
                        d.start == s && d.retarget == r && del_ok && d.seal == seal,
                        format!(
                            "start={s} retarget={r} delete{}{del} seal={seal}",
                            if del_min { ">=" } else { "=" }
                        ),
                    )
                } else {
                    let seal = expected_seals(b);
                    (
                        d.start == 0 && d.retarget == 0 && d.delete == 0 && d.seal == seal,
                        format!("start=0 retarget=0 delete=0 seal={seal}"),
                    )
                };
                if !expect.0 {
                    errors.push(format!("{corpus} {name}: got {d:?}, expected {}", expect.1));
                }
            }
        }
        assert!(
            errors.is_empty(),
            "leadin regeneration:\n{}",
            errors.join("\n")
        );
    }

    /// P1, P2 and P3 over one leadin fixture.
    fn leadin_properties(label: &str, fx: &LeadinFixture) -> Vec<String> {
        struct Section {
            marker: &'static str,
            g0: bool,
            mode: bool,
            m5: bool,
            first_burn_after_mode: Option<f64>,
        }
        let mut st = LeadinState::default();
        let mut sections: Vec<Section> = Vec::new();
        let mut positives = 0usize;
        let mut burned = 0.0_f64;
        for line in fx.gcode.lines() {
            if let Some(m) = starts_section(line) {
                sections.push(Section {
                    marker: m,
                    g0: false,
                    mode: false,
                    m5: false,
                    first_burn_after_mode: None,
                });
            }
            if line.starts_with("; KERF:FOOTER_BEGIN") {
                // The footer is not a section: stop attributing lines to the last one.
                sections.push(Section {
                    marker: "footer",
                    g0: false,
                    mode: false,
                    m5: false,
                    first_burn_after_mode: None,
                });
            }
            if let Some(sec) = sections.last_mut() {
                if is_g0_xy(line) {
                    sec.g0 = true;
                }
                if has_word(line, 'M', 5.0) {
                    sec.m5 = true;
                }
                if is_positive_g1(line) {
                    let t = g1_target(line, st.pos);
                    let len = ((t.0 - st.pos.0).powi(2) + (t.1 - st.pos.1).powi(2)).sqrt();
                    if sec.marker == "; Cut:" {
                        burned += len;
                        if sec.mode && sec.first_burn_after_mode.is_none() {
                            sec.first_burn_after_mode = Some(len);
                        }
                    }
                }
                if is_mode_line(line) {
                    sec.mode = true;
                }
            }
            if is_positive_g1(line) {
                positives += 1;
            }
            st.step(line);
        }
        let real: Vec<&Section> = sections.iter().filter(|s| s.marker != "footer").collect();
        let cuts: Vec<&&Section> = real.iter().filter(|s| s.marker == "; Cut:").collect();
        let mut out = Vec::new();
        if fx.expect_burn {
            if positives == 0 {
                out.push(format!("P1 {label}: burns nothing"));
            }
        } else {
            if positives != 0 {
                out.push(format!(
                    "P1 {label}: {positives} burning G1s where nothing may burn"
                ));
            }
            for s in &real {
                if s.marker == "; Pass " {
                    continue;
                }
                if !(s.g0 && s.mode && s.m5) {
                    out.push(format!(
                        "P1 {label}: {} section lacks a G0 ({}), a mode line ({}) or an M5 ({})",
                        s.marker, s.g0, s.mode, s.m5
                    ));
                }
            }
        }
        if let Some(p) = fx.perimeter {
            let lead: f64 = if fx.lead_in.is_some() {
                cuts.iter().filter_map(|s| s.first_burn_after_mode).sum()
            } else {
                0.0
            };
            let net = burned - lead;
            if net < p - 0.1 {
                out.push(format!(
                    "P2 {label}: burned {net:.4} mm (excluding lead-in) < perimeter {p:.4} - 0.1"
                ));
            }
        }
        if let Some(l) = fx.lead_in {
            if cuts.is_empty() {
                out.push(format!("P3 {label}: no ; Cut: section"));
            }
            for s in &cuts {
                if !s.mode {
                    out.push(format!("P3 {label}: ; Cut: section has no mode line"));
                } else {
                    match s.first_burn_after_mode {
                        None => out.push(format!(
                            "P3 {label}: no burning G1 after the section's mode line"
                        )),
                        Some(len) if (len - l).abs() > 0.002 => out.push(format!(
                            "P3 {label}: lead-in G1 is {len:.4} mm, requested {l}"
                        )),
                        Some(_) => {}
                    }
                }
            }
        }
        out
    }

    /// T-L1: every leadin fixture and every arm fixture, both power modes, holds
    /// I-SEAM, I-ARM, I-DISP, I-STEP, P1-P3 and engine-arm's I1/I2.
    #[tokio::test]
    async fn leadin_invariants_every_fixture() {
        let leadin = leadin_matrix().await;
        let arm = arm_matrix().await;
        assert_eq!(leadin.len(), 34, "leadin matrix must hold 34 programs");
        assert_eq!(arm.len(), 24, "arm matrix must hold 24 programs");
        let mut report: Vec<String> = Vec::new();
        for (label, fx) in &leadin {
            let mut v = leadin_violations(label, &fx.gcode);
            v.extend(leadin_properties(label, fx));
            if !v.is_empty() {
                report.push(format!("{label}:\n  {}", v.join("\n  ")));
            }
        }
        for (label, prog) in &arm {
            let label = format!("arm__{label}");
            let v = leadin_violations(&label, &prog.gcode);
            if !v.is_empty() {
                report.push(format!("{label}:\n  {}", v.join("\n  ")));
            }
        }
        assert!(
            report.is_empty(),
            "leadin violations:\n{}",
            report.join("\n")
        );
        for (label, fx) in &leadin {
            assert_never_arms(label, &fx.gcode);
        }
        for (label, prog) in &arm {
            assert_never_arms(label, &prog.gcode);
        }
    }

    /// T-L2: the committed corpus holds the leadin invariants. Guards a future
    /// regeneration; kills no code mutant (it reads committed files).
    #[test]
    fn committed_goldens_hold_leadin_invariants() {
        let files = gcode_files(&golden_dir());
        assert!(
            files.len() >= 16,
            "expected at least 16 goldens, found {}",
            files.len()
        );
        let positives: usize = files
            .values()
            .map(|t| t.lines().filter(|l| is_positive_g1(l)).count())
            .sum();
        assert!(positives >= 1, "vacuous: no burning G1 across the corpus");
        let all: Vec<String> = files
            .iter()
            .flat_map(|(name, text)| leadin_violations(name, text))
            .collect();
        assert!(
            all.is_empty(),
            "golden leadin violations:\n{}",
            all.join("\n")
        );
    }

    /// The Stage 2.5 fixtures (Razor W1, D1-D4): each puts a non-burning move
    /// within a step of the next burn target, so deleting the matching
    /// `moved_to` lets a sub-step or stationary burning G1 through. Kept out of
    /// `leadin_matrix` so the T-L4/T-L5 snapshot sets stay as recorded.
    async fn leadin_moved_to_matrix() -> Vec<(String, String)> {
        let mut out = Vec::new();
        for pm in ["constant", "variable"] {
            let name = |label: &str| format!("{label}_{pm}");
            // D1: zero-width fill with overscan (scan_pen.moved_to)
            let mut l = arm_layer("fill", pm);
            l.interval = 2.0;
            l.overscan = 1.0;
            let obj = rect_obj("zwo", 10.0, 10.0, 0.0, 10.0, l);
            out.push((
                name("zero_width_fill_overscan"),
                arm_vector(vec![obj]).await,
            ));
            // D2b: perforation skip ends 0.005 before a corner
            let mut l = arm_layer("line", pm);
            l.perforation_cut = 25.0;
            l.perforation_skip = 4.995;
            out.push((
                name("perf_skip_end_near_corner"),
                arm_vector(vec![arm_line_obj("perfb", l)]).await,
            ));
            // D3b: tab ends 0.005 before a corner
            let mut l = arm_layer("line", pm);
            l.tab_spacing = 28.0;
            l.tab_width = 1.995;
            out.push((
                name("tab_end_near_corner"),
                arm_vector(vec![arm_line_obj("tabb", l)]).await,
            ));
            // D4: path ends inside a tab, tiny overcut (laser-off endpoint)
            let mut l = arm_layer("line", pm);
            l.tab_spacing = 97.0;
            l.tab_width = 5.0;
            l.overcut = 0.005;
            out.push((
                name("end_in_tab_tiny_overcut"),
                arm_vector(vec![arm_line_obj("tabend", l)]).await,
            ));
        }
        out
    }

    /// T-L6: the four position updates are pinned (Razor W1).
    #[tokio::test]
    async fn leadin_moved_to_fixtures_hold_invariants() {
        let progs = leadin_moved_to_matrix().await;
        assert_eq!(progs.len(), 8, "moved_to matrix must hold 8 programs");
        let mut report = Vec::new();
        for (label, g) in &progs {
            let v = leadin_violations(label, g);
            if !v.is_empty() {
                report.push(format!("{label}:\n  {}", v.join("\n  ")));
            }
            let burns = g.lines().filter(|l| is_positive_g1(l)).count();
            let zero_width = label.starts_with("zero_width_fill_overscan");
            if zero_width != (burns == 0) {
                report.push(format!("{label}: {burns} burning G1s"));
            }
            assert_never_arms(label, g);
        }
        assert!(
            report.is_empty(),
            "moved_to violations:\n{}",
            report.join("\n")
        );
    }

    /// The first G0 after the preamble's home move: the path's entry point.
    fn entry_g0(g: &str) -> String {
        g.lines()
            .find(|l| l.starts_with("G0 X") && !l.contains("; home"))
            .expect("program has an entry G0")
            .to_string()
    }

    /// T-L7: lead-in direction rules (Razor N1, D5/D6). An off-axis point within
    /// 0.001 mm of the start does not steer the lead-in, and an open path's
    /// lead-in runs straight back along its first segment.
    #[tokio::test]
    async fn leadin_direction_rules() {
        for pm in ["constant", "variable"] {
            let mut l = arm_layer("line", pm);
            l.lead_in = 3.0;
            let with = [
                (10.0, 10.0),
                (10.0, 9.9992),
                (30.0, 10.0),
                (30.0, 30.0),
                (10.0, 30.0),
            ];
            let without = [(10.0, 10.0), (30.0, 10.0), (30.0, 30.0), (10.0, 30.0)];
            let gw = arm_vector(vec![leadin_path_obj("w", &with, l.clone())]).await;
            let go = arm_vector(vec![leadin_path_obj("w", &without, l.clone())]).await;
            assert_eq!(entry_g0(&go), "G0 X10.000 Y93.000", "{pm}: closed entry");
            assert_eq!(
                entry_g0(&gw),
                entry_g0(&go),
                "{pm}: a near-duplicate steered the lead-in"
            );
            let mut o = leadin_path_obj("open", &[(10.0, 10.0), (30.0, 10.0), (30.0, 30.0)], l);
            o.paths[0].closed = false;
            let g = arm_vector(vec![o]).await;
            assert_eq!(
                entry_g0(&g),
                "G0 X7.000 Y90.000",
                "{pm}: open lead-in goes straight back"
            );
        }
    }

    // ── E1b: Fill+Line sharp rectangle, unknown modes, the golden gate ─────

    /// What `toCutObjects` emits for a 30 x 10 sharp rectangle at (10, 20) on a
    /// `fillLine` layer after E1a lowering: a maskFill object carrying a closed
    /// 4-corner contour, then its `_line_overlay` line object, on one layer.
    fn fillline_sharp_rect_pair(rotation: f64) -> Vec<CutObject> {
        let mk = |id: &str, mode: &str| CutObject {
            id: id.to_string(),
            obj_type: "rectangle".to_string(),
            x: 10.0,
            y: 20.0,
            width: 30.0,
            height: 10.0,
            paths: vec![rect_path(10.0, 20.0, 30.0, 10.0)],
            layer: base_layer(mode),
            corner_radius: None,
            rotation,
            priority: None,
            group_id: None,
            layer_index: Some(0),
        };
        vec![mk("r1", "maskFill"), mk("r1_line_overlay", "line")]
    }

    async fn run_fillline_pair(rotation: f64) -> GcodeResult {
        generate_gcode(
            fillline_sharp_rect_pair(rotation),
            60.0,
            Some(1000.0),
            None,
            None,
            None,
        )
        .await
        .expect("generate_gcode should succeed")
    }

    /// The code lines strictly between the preamble and footer markers.
    fn body_lines(gcode: &str) -> Vec<&str> {
        let start = gcode
            .lines()
            .position(|l| l == "; KERF:PREAMBLE_END")
            .expect("preamble end marker");
        let end = gcode
            .lines()
            .position(|l| l == "; KERF:FOOTER_BEGIN")
            .expect("footer begin marker");
        gcode
            .lines()
            .skip(start + 1)
            .take(end - start - 1)
            .collect()
    }

    fn is_motion(line: &str, g: f64) -> bool {
        words(line)
            .first()
            .map(|&(c, v)| c == 'G' && v == g)
            .unwrap_or(false)
    }

    /// E1b T4: the Fill+Line sharp rectangle through the real command.
    #[tokio::test]
    async fn golden_16_fillline_sharp_rect() {
        let result = run_fillline_pair(0.0).await;
        let g = &result.gcode;
        let fill = g.find("; Mask Fill: r1").expect("mask fill section");
        let cut = g
            .find("; Cut: r1_line_overlay")
            .expect("line overlay section");
        assert!(fill < cut, "the fill pass must precede the perimeter");
        assert_golden("16_fillline_sharp_rect", g);
    }

    /// The G0 and G1 lines between the preamble and the footer: where each one ends and whether
    /// it burns. A picture has no footer of its own.
    fn motion_lines(gcode: &str) -> Vec<(f64, f64, bool)> {
        let (_, body) = gcode
            .split_once("; KERF:PREAMBLE_END")
            .expect("preamble end marker");
        let body = body.split("; KERF:FOOTER_BEGIN").next().unwrap_or_default();
        let mut at = (0.0_f64, 0.0_f64);
        body.lines()
            .filter(|line| is_motion(line, 0.0) || is_motion(line, 1.0))
            .map(|line| {
                at = g1_target(line, at);
                (at.0, at.1, s_word(line).is_some_and(|s| s > 0.0))
            })
            .collect()
    }

    /// The move list and the program agree, move for move: FRAME and the bed check read the
    /// list, and the laser gets the program.
    fn assert_moves_match(label: &str, result: &GcodeResult) {
        let program = motion_lines(&result.gcode);
        assert!(
            program.iter().any(|&(_, _, burns)| burns),
            "vacuous ({label}): no burning line"
        );
        assert_eq!(
            result.moves.len(),
            program.len(),
            "{label}: moves vs G0/G1 line count"
        );
        for (i, (m, &(x, y, burns))) in result.moves.iter().zip(&program).enumerate() {
            assert!(
                (m.x - x).abs() < 1e-3 && (m.y - y).abs() < 1e-3,
                "{label}, index {i}: move ({}, {}) vs program ({x}, {y})",
                m.x,
                m.y
            );
            assert_eq!(
                m.power > 0.0,
                burns,
                "{label}, index {i}: move power {} vs a program line that {}",
                m.power,
                if burns { "burns" } else { "does not burn" }
            );
        }
    }

    /// E1b T5: the preview moves and the emitted program agree, move for move.
    #[tokio::test]
    async fn fillline_sharp_rect_moves_match_program() {
        assert_moves_match("fill and line", &run_fillline_pair(0.0).await);
    }

    /// T1-4: the same for pictures, turned shapes and every other kind of pass. Each job is the
    /// one its golden holds, and is compared with it so that the two cannot drift apart.
    #[tokio::test]
    async fn moves_match_program_for_every_kind() {
        let path = |id: &str, (x, y, w, h): (f64, f64, f64, f64), layer: CutLayer| CutObject {
            obj_type: "path".to_string(),
            paths: vec![rect_path(x, y, w, h)],
            ..rect_obj(id, x, y, w, h, layer)
        };
        let line = || base_layer("line");
        let sheet = (0.0, 0.0, 30.0, 20.0);
        let vectors = [
            (
                "06_rotated_object",
                80.0,
                CutObject {
                    rotation: 30.0,
                    ..rect_obj(
                        "rotated",
                        0.0,
                        0.0,
                        20.0,
                        10.0,
                        CutLayer {
                            power: 90.0,
                            speed: 1500.0,
                            ..line()
                        },
                    )
                },
            ),
            (
                "09_offsetfill",
                100.0,
                path(
                    "offset_sq",
                    (0.0, 0.0, 40.0, 40.0),
                    CutLayer {
                        power: 60.0,
                        interval: 4.0,
                        ..base_layer("offsetFill")
                    },
                ),
            ),
            (
                "10_perforation",
                100.0,
                path(
                    "perf_sq",
                    sheet,
                    CutLayer {
                        perforation_cut: 3.0,
                        perforation_skip: 2.0,
                        ..line()
                    },
                ),
            ),
            (
                "11_tabs",
                100.0,
                path(
                    "tab_sq",
                    sheet,
                    CutLayer {
                        tab_spacing: 8.0,
                        tab_width: 2.0,
                        ..line()
                    },
                ),
            ),
            (
                "12_lead_in_out",
                100.0,
                path(
                    "lead_sq",
                    (20.0, 20.0, 30.0, 20.0),
                    CutLayer {
                        lead_in: 3.0,
                        lead_out: 2.0,
                        ..line()
                    },
                ),
            ),
            (
                "13_overcut",
                100.0,
                path(
                    "overcut_sq",
                    sheet,
                    CutLayer {
                        overcut: 2.5,
                        ..line()
                    },
                ),
            ),
            (
                "14_cross_hatch",
                50.0,
                rect_obj(
                    "hatch_sq",
                    0.0,
                    0.0,
                    20.0,
                    20.0,
                    CutLayer {
                        power: 50.0,
                        interval: 5.0,
                        cross_hatch: true,
                        ..base_layer("fill")
                    },
                ),
            ),
            (
                "15_line_variable_power_min",
                100.0,
                path(
                    "var_sq",
                    sheet,
                    CutLayer {
                        power: 40.0,
                        power_min: 60.0,
                        power_mode: "variable".to_string(),
                        ..line()
                    },
                ),
            ),
        ];
        for (golden, bed, obj) in vectors {
            let result = generate_gcode(vec![obj], bed, Some(1000.0), None, None, None)
                .await
                .expect("generate_gcode should succeed");
            assert_golden(golden, &result.gcode);
            assert_moves_match(golden, &result);
        }

        const BLACK: (u8, u8, u8, u8) = (0, 0, 0, 255);
        const WHITE: (u8, u8, u8, u8) = (255, 255, 255, 255);
        let picture = generate_image_gcode(arm_image_request(
            "constant",
            &[BLACK, WHITE, BLACK, WHITE],
            "threshold",
        ))
        .await
        .expect("generate_image_gcode should succeed");
        assert_golden("05_image_engrave", &picture.gcode);
        assert_moves_match("05_image_engrave", &picture);

        // 12 x 8 pixels at 10 x 1 mm each: a mark at each end of every row, the left one wider
        // on the last two rows, and at least 70 mm of white between them.
        let pixels: Vec<_> = (0..8)
            .flat_map(|y| (0..12).map(move |x| (x, y)))
            .map(|(x, y)| {
                if x == 0 || x >= 10 || (y >= 6 && x < 3) {
                    BLACK
                } else {
                    WHITE
                }
            })
            .collect();
        let turned = generate_image_gcode(ImageEngraveRequest {
            image_data: make_rgba_png_base64(12, 8, &pixels),
            x: 40.0,
            y: 60.0,
            width: 120.0,
            height: 8.0,
            rotation: 30.0,
            overscan: 5.0,
            bidirectional: true,
            workspace_height: 200.0,
            scan_motion: Some(ScanMotion {
                acceleration_mm_s2: 500.0,
                rapid_mm_min: 6000.0,
            }),
            ..arm_image_request("variable", &[BLACK; 4], "threshold")
        })
        .await
        .expect("generate_image_gcode should succeed");
        let rapids = turned
            .gcode
            .lines()
            .filter(|l| is_motion(l, 0.0) && has_xy(l))
            .count();
        assert!(
            rapids > 8,
            "vacuous: 8 rows start with a G0 each and none crossed its gap with another, {rapids} in all"
        );
        assert_moves_match("a turned picture with fast gaps", &turned);
    }

    /// E1b T6: every laser-on segment lies inside the rectangle (after undoing
    /// the Y-flip and the object rotation), and both passes reach its edges.
    #[tokio::test]
    async fn fillline_sharp_rect_burns_inside_rect() {
        const TOL: f64 = 0.005;
        for rot in [0.0_f64, 30.0] {
            let result = run_fillline_pair(rot).await;
            let back = |gx: f64, gy: f64| -> (f64, f64) {
                let (dx, dy) = (gx - 25.0, (60.0 - gy) - 25.0);
                let r = -rot.to_radians();
                (
                    25.0 + dx * r.cos() - dy * r.sin(),
                    25.0 + dx * r.sin() + dy * r.cos(),
                )
            };
            let (mut x, mut y, mut s) = (0.0_f64, 0.0_f64, 0.0_f64);
            let mut section = "";
            let (mut fill_on, mut line_on) = (0usize, 0usize);
            let (mut lo_x, mut hi_x, mut lo_y, mut hi_y) = (f64::MAX, f64::MIN, f64::MAX, f64::MIN);
            for line in body_lines(&result.gcode) {
                if line.starts_with("; Mask Fill: r1") {
                    section = "fill";
                } else if line.starts_with("; Cut: r1_line_overlay") {
                    section = "line";
                }
                let w = words(line);
                // Every mode line (M3/M4 S0, M5) resets the modal S.
                if w.iter()
                    .any(|&(c, v)| c == 'M' && (v == 3.0 || v == 4.0 || v == 5.0))
                {
                    s = w
                        .iter()
                        .find(|&&(c, _)| c == 'S')
                        .map(|&(_, v)| v)
                        .unwrap_or(0.0);
                    continue;
                }
                if !(is_motion(line, 0.0) || is_motion(line, 1.0)) {
                    continue;
                }
                let (px, py) = (x, y);
                for &(c, v) in &w {
                    match c {
                        'X' => x = v,
                        'Y' => y = v,
                        'S' => s = v,
                        _ => {}
                    }
                }
                if is_motion(line, 1.0) && s > 0.0 {
                    match section {
                        "fill" => fill_on += 1,
                        "line" => line_on += 1,
                        _ => {}
                    }
                    for (ex, ey) in [back(px, py), back(x, y)] {
                        assert!(
                            (10.0 - TOL..=40.0 + TOL).contains(&ex)
                                && (20.0 - TOL..=30.0 + TOL).contains(&ey),
                            "rot {rot}: burn endpoint ({ex:.4}, {ey:.4}) outside the rectangle, line `{line}`"
                        );
                        lo_x = lo_x.min(ex);
                        hi_x = hi_x.max(ex);
                        lo_y = lo_y.min(ey);
                        hi_y = hi_y.max(ey);
                    }
                }
            }
            assert!(
                fill_on >= 1,
                "rot {rot}: no laser-on segment in the mask fill"
            );
            assert!(
                line_on >= 1,
                "rot {rot}: no laser-on segment in the line overlay"
            );
            assert!(
                lo_x <= 11.0 && hi_x >= 39.0 && lo_y <= 21.0 && hi_y >= 29.0,
                "rot {rot}: burned extents x [{lo_x}, {hi_x}] y [{lo_y}, {hi_y}] miss an edge"
            );
        }
    }

    /// E1b T8: an unknown mode on a homogeneous layer reaches the engine and
    /// fails the command, naming the mode and the object.
    #[tokio::test]
    async fn unknown_mode_is_err_at_command_boundary() {
        let mut ok = rect_obj("rl", 0.0, 0.0, 10.0, 10.0, base_layer("line"));
        ok.layer_index = Some(0);
        let mut bogus = rect_obj("rb", 20.0, 0.0, 10.0, 10.0, base_layer("bogus"));
        bogus.layer_index = Some(1);
        match generate_gcode(vec![ok, bogus], 100.0, Some(1000.0), None, None, None).await {
            Ok(r) => panic!("expected Err, got Ok with program:\n{}", r.gcode),
            Err(e) => assert!(
                e.contains("'bogus'") && e.contains("'rb'"),
                "error must name mode and object: {e}"
            ),
        }
    }

    /// The T3/T9 mixed layer: maskFill `f`, line `l`, and a stray `bogus` `b`.
    fn mixed_layer_with_stray() -> Vec<CutObject> {
        let mut f = rect_obj("f", 0.0, 0.0, 20.0, 20.0, base_layer("maskFill"));
        f.obj_type = "path".to_string();
        f.paths = vec![rect_path(0.0, 0.0, 20.0, 20.0)];
        let l = rect_obj("l", 30.0, 0.0, 10.0, 10.0, base_layer("line"));
        let b = rect_obj("b", 50.0, 0.0, 10.0, 10.0, base_layer("bogus"));
        let mut out = vec![f, l, b];
        for o in &mut out {
            o.layer_index = Some(0);
        }
        out
    }

    /// E1b T9: a stray mode on a mixed layer fails the command instead of
    /// vanishing from the job without trace.
    #[tokio::test]
    async fn mixed_layer_stray_mode_is_err_at_command_boundary() {
        match generate_gcode(
            mixed_layer_with_stray(),
            100.0,
            Some(1000.0),
            None,
            None,
            None,
        )
        .await
        {
            Ok(r) => panic!("expected Err, got Ok with program:\n{}", r.gcode),
            Err(e) => assert!(
                e.contains("'b'") && e.contains("neither"),
                "error must name the stray: {e}"
            ),
        }
    }

    /// E1b T7: only the exact value "1" regenerates. No environment access.
    #[test]
    fn golden_update_requested_only_for_exact_1() {
        for v in [None, Some("0"), Some(""), Some("true")] {
            assert!(!golden_update_requested(v), "{v:?} must compare");
        }
        assert!(golden_update_requested(Some("1")));
    }

    /// E1b T12: exactly one line in the crate passes the golden variable as a
    /// call argument, and it is the predicate call in `commands/gcode.rs`.
    /// Limit: a reader through `option_env!` or `env::vars()` evades this scan.
    #[test]
    fn golden_env_has_exactly_one_reader() {
        let needle = concat!("\"KERF_UPDATE", "_GOLDEN\")");
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).expect("read src dir") {
                let path = entry.expect("dir entry").path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().and_then(|x| x.to_str()) == Some("rs") {
                    out.push(path);
                }
            }
        }
        let mut files = Vec::new();
        walk(
            std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/src")),
            &mut files,
        );
        let mut hits: Vec<(std::path::PathBuf, String)> = Vec::new();
        for f in &files {
            let text = std::fs::read_to_string(f).expect("read .rs file");
            for line in text.lines() {
                if line.trim_start().starts_with("//") {
                    continue;
                }
                if line.contains(needle) {
                    hits.push((f.clone(), line.to_string()));
                }
            }
        }
        assert_eq!(hits.len(), 1, "golden env readers: {hits:?}");
        let (file, line) = &hits[0];
        assert!(line.contains("golden_update_requested("), "{line}");
        assert!(
            file.ends_with("commands/gcode.rs"),
            "reader lives in {}",
            file.display()
        );
    }

    // ── turned fills (TF1): a filled shape burns inside its own outline ─────
    //
    // The answers here are worked out from written corners, written curves and
    // plain arithmetic. Nothing reads the engine's boxes.
    mod turned_fills {
        use super::{assert_golden, base_layer, has_word, has_xy, rect_obj, words};
        use crate::commands::gcode::generate_gcode;
        use crate::engine::gcode_gen::{CutLayer, CutObject, GcodeResult, PathSegment, Point};

        type Pt = (f64, f64);
        type Ring = Vec<Pt>;
        /// Anchor, its handle out, the next anchor's handle in, the next anchor.
        type Cubic = [Pt; 4];

        const BED: f64 = 200.0;
        /// Scan interval of most shapes here.
        const I: f64 = 0.5;
        /// One motor step at 80 steps/mm, written out on purpose.
        const STEP_MM: f64 = 0.0125;

        // ── plain geometry ──────────────────────────────────────────────────

        fn turn(p: Pt, c: Pt, degrees: f64) -> Pt {
            let (s, k) = degrees.to_radians().sin_cos();
            let (dx, dy) = (p.0 - c.0, p.1 - c.1);
            (c.0 + dx * k - dy * s, c.1 + dx * s + dy * k)
        }

        fn turned(ring: &[Pt], c: Pt, degrees: f64) -> Ring {
            ring.iter().map(|&p| turn(p, c, degrees)).collect()
        }

        fn rect_ring(x: f64, y: f64, w: f64, h: f64) -> Ring {
            vec![(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
        }

        /// (min x, max x, min y, max y)
        fn extent(points: &[Pt]) -> (f64, f64, f64, f64) {
            let mut e = (
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
            );
            for &(x, y) in points {
                e = (e.0.min(x), e.1.max(x), e.2.min(y), e.3.max(y));
            }
            e
        }

        /// (x, y, width, height)
        fn box_of(points: &[Pt]) -> (f64, f64, f64, f64) {
            let e = extent(points);
            (e.0, e.2, e.1 - e.0, e.3 - e.2)
        }

        fn to_segment(p: Pt, a: Pt, b: Pt) -> f64 {
            let (dx, dy) = (b.0 - a.0, b.1 - a.1);
            let len2 = dx * dx + dy * dy;
            let t = if len2 > 0.0 {
                (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / len2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            (p.0 - a.0 - t * dx).hypot(p.1 - a.1 - t * dy)
        }

        /// Even-odd over all rings, so a ring inside a ring is a hole.
        fn inside(p: Pt, outline: &[Ring]) -> bool {
            let mut odd = false;
            for (a, b) in sides(outline) {
                if (a.1 > p.1) != (b.1 > p.1) && p.0 < a.0 + (p.1 - a.1) / (b.1 - a.1) * (b.0 - a.0)
                {
                    odd = !odd;
                }
            }
            odd
        }

        /// Every side of every ring.
        fn sides(outline: &[Ring]) -> Vec<(Pt, Pt)> {
            outline
                .iter()
                .flat_map(|ring| {
                    let next = ring.iter().cycle().skip(1);
                    ring.iter().copied().zip(next.copied())
                })
                .collect()
        }

        fn to_edge(p: Pt, outline: &[Ring]) -> f64 {
            sides(outline)
                .into_iter()
                .map(|(a, b)| to_segment(p, a, b))
                .fold(f64::INFINITY, f64::min)
        }

        fn sample(curves: &[Cubic]) -> Ring {
            let mut ring: Ring = Vec::new();
            for c in curves {
                for k in 0..64 {
                    let t = k as f64 / 64.0;
                    let u = 1.0 - t;
                    let w = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
                    let x = w[0] * c[0].0 + w[1] * c[1].0 + w[2] * c[2].0 + w[3] * c[3].0;
                    let y = w[0] * c[0].1 + w[1] * c[1].1 + w[2] * c[2].1 + w[3] * c[3].1;
                    ring.push((x, y));
                }
            }
            ring
        }

        /// The box of the anchors only, which is the box the app stores.
        fn anchor_box(curves: &[Cubic]) -> (f64, f64, f64, f64) {
            let anchors: Vec<Pt> = curves.iter().flat_map(|c| [c[0], c[3]]).collect();
            box_of(&anchors)
        }

        /// An ellipse as four curves, anchors at `start` degrees and each quarter
        /// after, the whole tilted about its centre.
        fn oval(c: Pt, rx: f64, ry: f64, start: f64, tilt: f64) -> Vec<Cubic> {
            const K: f64 = 0.5522847498;
            (0..4)
                .map(|i| {
                    let a = (start + 90.0 * i as f64).to_radians();
                    let b = a + std::f64::consts::FRAC_PI_2;
                    let p0 = (c.0 + rx * a.cos(), c.1 + ry * a.sin());
                    let p3 = (c.0 + rx * b.cos(), c.1 + ry * b.sin());
                    let p1 = (p0.0 - K * rx * a.sin(), p0.1 + K * ry * a.cos());
                    let p2 = (p3.0 + K * rx * b.sin(), p3.1 - K * ry * b.cos());
                    [
                        turn(p0, c, tilt),
                        turn(p1, c, tilt),
                        turn(p2, c, tilt),
                        turn(p3, c, tilt),
                    ]
                })
                .collect()
        }

        fn ellipse_ring(c: Pt, rx: f64, ry: f64, degrees: f64) -> Ring {
            let ring: Ring = (0..720)
                .map(|i| {
                    let a = (i as f64 * 0.5).to_radians();
                    (c.0 + rx * a.cos(), c.1 + ry * a.sin())
                })
                .collect();
            turned(&ring, c, degrees)
        }

        /// A level two-curve pen shape whose anchors are not at its extremes.
        fn pen_curves() -> Vec<Cubic> {
            vec![
                [(20.0, 110.0), (20.0, 90.0), (60.0, 90.0), (60.0, 120.0)],
                [(60.0, 120.0), (60.0, 140.0), (20.0, 140.0), (20.0, 110.0)],
            ]
        }

        /// Two level anchors: the anchor box has no height.
        fn lens_curves() -> Vec<Cubic> {
            vec![
                [(20.0, 100.0), (30.0, 90.0), (50.0, 90.0), (60.0, 100.0)],
                [(60.0, 100.0), (50.0, 110.0), (30.0, 110.0), (20.0, 100.0)],
            ]
        }

        // ── objects ─────────────────────────────────────────────────────────

        fn layer(mode: &str, interval: f64, scan_angle: f64) -> CutLayer {
            CutLayer {
                interval,
                scan_angle,
                ..base_layer(mode)
            }
        }

        fn rect(x: f64, y: f64, w: f64, h: f64, rotation: f64, layer: CutLayer) -> CutObject {
            CutObject {
                rotation,
                ..rect_obj("r", x, y, w, h, layer)
            }
        }

        /// A maskFill object as the app sends one: the box given, sampled contours.
        fn masked(
            id: &str,
            bounds: (f64, f64, f64, f64),
            rings: &[Ring],
            rotation: f64,
            layer: CutLayer,
        ) -> CutObject {
            let mut obj = rect_obj(id, bounds.0, bounds.1, bounds.2, bounds.3, layer);
            obj.obj_type = "path".to_string();
            obj.paths = rings
                .iter()
                .map(|ring| PathSegment {
                    points: ring.iter().map(|&(x, y)| Point { x, y }).collect(),
                    closed: true,
                })
                .collect();
            obj.rotation = rotation;
            obj
        }

        fn triangle() -> Vec<Ring> {
            vec![vec![(50.0, 50.0), (90.0, 60.0), (60.0, 85.0)]]
        }

        fn ell_with_hole() -> Vec<Ring> {
            vec![
                vec![
                    (50.0, 50.0),
                    (90.0, 50.0),
                    (90.0, 70.0),
                    (70.0, 70.0),
                    (70.0, 90.0),
                    (50.0, 90.0),
                ],
                rect_ring(55.0, 55.0, 10.0, 10.0),
            ]
        }

        /// The rings turned about the centre of their own box.
        fn turned_about_box(rings: &[Ring], degrees: f64) -> Vec<Ring> {
            let all: Vec<Pt> = rings.iter().flatten().copied().collect();
            let b = box_of(&all);
            let c = (b.0 + b.2 / 2.0, b.1 + b.3 / 2.0);
            rings.iter().map(|r| turned(r, c, degrees)).collect()
        }

        // ── reading the program ─────────────────────────────────────────────

        /// One burning move, in design millimetres.
        #[derive(Debug)]
        struct Burn {
            from: Pt,
            to: Pt,
            /// The id on the section comment the move sits under.
            id: String,
            /// "; Pass" and "; Cross-hatch" comments seen before the move.
            part: usize,
        }

        /// Every G0/G1 between preamble and footer as (written position, S), and
        /// every burning move. Reads the program text only.
        fn read(gcode: &str, origin_top: bool) -> (Vec<(Pt, f64)>, Vec<Burn>) {
            let design = |m: Pt| -> Pt { (m.0, if origin_top { -m.1 } else { BED - m.1 }) };
            let mut body = false;
            let mut pos: Pt = (0.0, 0.0);
            let mut motion = Vec::new();
            let mut burns = Vec::new();
            let mut id = String::new();
            let mut part = 0;
            for line in gcode.lines() {
                if line.starts_with("; KERF:PREAMBLE_END") {
                    body = true;
                    pos = (0.0, 0.0);
                    continue;
                }
                if line.starts_with("; KERF:FOOTER_BEGIN") {
                    body = false;
                }
                if !body {
                    continue;
                }
                for marker in ["; Engrave: ", "; Mask Fill: "] {
                    if let Some(rest) = line.strip_prefix(marker) {
                        id = rest.split(' ').next().unwrap_or("").to_string();
                    }
                }
                if line.starts_with("; Pass ") || line.starts_with("; Cross-hatch") {
                    part += 1;
                }
                let g0 = has_word(line, 'G', 0.0);
                if !(g0 || has_word(line, 'G', 1.0)) || !has_xy(line) {
                    continue;
                }
                let mut next = pos;
                let mut s = 0.0;
                for (c, v) in words(line) {
                    match c {
                        'X' => next.0 = v,
                        'Y' => next.1 = v,
                        'S' => s = v,
                        _ => {}
                    }
                }
                if !g0 && s > 0.0 {
                    burns.push(Burn {
                        from: design(pos),
                        to: design(next),
                        id: id.clone(),
                        part,
                    });
                }
                pos = next;
                motion.push((next, s));
            }
            (motion, burns)
        }

        /// Generate, check that the moves START, FRAME and Preview read are the
        /// program's own motion lines (TF-10), and return the burning moves.
        async fn burns_of(label: &str, objs: Vec<CutObject>, origin_top: bool) -> Vec<Burn> {
            let result: GcodeResult =
                generate_gcode(objs, BED, Some(1000.0), None, None, Some(origin_top))
                    .await
                    .unwrap_or_else(|e| panic!("{label}: {e}"));
            let (motion, burns) = read(&result.gcode, origin_top);
            assert_eq!(
                result.moves.len(),
                motion.len(),
                "{label}: moves and motion lines differ in number"
            );
            for (i, (m, (at, s))) in result.moves.iter().zip(motion.iter()).enumerate() {
                assert!(
                    (m.x - at.0).abs() < 0.001 && (m.y - at.1).abs() < 0.001,
                    "{label}: move {i} is at ({}, {}), its line at {at:?}",
                    m.x,
                    m.y
                );
                assert_eq!(m.power > 0.0, *s > 0.0, "{label}: move {i} power");
            }
            burns
        }

        // ── checks ──────────────────────────────────────────────────────────

        fn every(burns: &[Burn]) -> Vec<&Burn> {
            burns.iter().collect()
        }

        /// Every burning move, sampled along its length, lies in the outline or
        /// within `tol` of its edge.
        fn check_inside(label: &str, burns: &[&Burn], outline: &[Ring], tol: f64) {
            assert!(!burns.is_empty(), "{label}: nothing burns");
            for b in burns {
                let len = (b.to.0 - b.from.0).hypot(b.to.1 - b.from.1);
                let n = (len / 0.2).ceil().max(1.0) as usize;
                for k in 0..=n {
                    let t = k as f64 / n as f64;
                    let p = (
                        b.from.0 + (b.to.0 - b.from.0) * t,
                        b.from.1 + (b.to.1 - b.from.1) * t,
                    );
                    assert!(
                        inside(p, outline) || to_edge(p, outline) <= tol,
                        "{label}: burns outside the shape at ({:.3}, {:.3})",
                        p.0,
                        p.1
                    );
                }
            }
        }

        /// Every point of a grid inside the outline is within 1.5 intervals of a
        /// burning move. Points within `corner` of a vertex are left out: in the
        /// sharp corner of a rasterised polygon the pixel centres run out first.
        fn check_covered(
            label: &str,
            burns: &[&Burn],
            outline: &[Ring],
            interval: f64,
            corner: f64,
        ) {
            let all: Vec<Pt> = outline.iter().flatten().copied().collect();
            let (x0, x1, y0, y1) = extent(&all);
            let step = interval * 1.4;
            let mut y = y0 + 0.01;
            while y < y1 {
                let mut x = x0 + 0.01;
                while x < x1 {
                    let at_corner = all.iter().any(|v| (x - v.0).hypot(y - v.1) < corner);
                    if !at_corner && inside((x, y), outline) {
                        let near = burns
                            .iter()
                            .any(|b| to_segment((x, y), b.from, b.to) <= 1.5 * interval);
                        assert!(near, "{label}: left bare at ({x:.3}, {y:.3})");
                    }
                    x += step;
                }
                y += step;
            }
        }

        /// The burn reaches as far as the outline on all four sides.
        fn check_extents(label: &str, burns: &[&Burn], outline: &[Ring], slack: f64) {
            let shape: Vec<Pt> = outline.iter().flatten().copied().collect();
            let ends: Vec<Pt> = burns.iter().flat_map(|b| [b.from, b.to]).collect();
            let (a, b) = (extent(&shape), extent(&ends));
            let off = [a.0 - b.0, a.1 - b.1, a.2 - b.2, a.3 - b.3];
            assert!(
                off.iter().all(|d| d.abs() <= slack),
                "{label}: the burn spans {b:?}, the outline {a:?}"
            );
        }

        fn check_burns(
            label: &str,
            burns: &[&Burn],
            outline: &[Ring],
            tol: f64,
            interval: f64,
            corner: f64,
        ) {
            check_inside(label, burns, outline, tol);
            check_covered(label, burns, outline, interval, corner);
            check_extents(label, burns, outline, 1.5 * interval + corner);
        }

        /// Every line long enough to have a direction runs at `degrees`.
        fn check_direction(label: &str, burns: &[&Burn], degrees: f64) {
            let mut long = 0;
            for b in burns {
                let (dx, dy) = (b.to.0 - b.from.0, b.to.1 - b.from.1);
                if dx.hypot(dy) < 2.0 {
                    continue;
                }
                long += 1;
                let off = (dy.atan2(dx).to_degrees() - degrees).rem_euclid(180.0);
                assert!(
                    off.min(180.0 - off) < 0.5,
                    "{label}: a line runs {off:.2} degrees away from {degrees}"
                );
            }
            assert!(long > 0, "{label}: no line long enough to have a direction");
        }

        // ── TF-01 to TF-07, TF-09 ───────────────────────────────────────────

        #[tokio::test]
        async fn tf01_turned_rectangle_burns_its_own_outline() {
            for rotation in [30.0, 90.0, 200.0] {
                let outline = vec![turned(
                    &rect_ring(50.0, 50.0, 30.0, 40.0),
                    (65.0, 70.0),
                    rotation,
                )];
                for origin_top in [false, true] {
                    let label = format!("rect turned {rotation}, origin_top {origin_top}");
                    let obj = rect(50.0, 50.0, 30.0, 40.0, rotation, layer("fill", I, 0.0));
                    let burns = burns_of(&label, vec![obj], origin_top).await;
                    check_burns(&label, &every(&burns), &outline, 0.005, I, 0.0);
                }
            }
        }

        #[tokio::test]
        async fn tf02_scan_angle_turns_the_lines_not_the_rectangle() {
            let cases = [
                (0.0, 45.0),
                (0.0, 90.0),
                (0.0, 137.0),
                (30.0, 45.0),
                (30.0, 90.0),
                (30.0, 137.0),
                (200.0, 160.0),
            ];
            for (rotation, angle) in cases {
                let outline = vec![turned(
                    &rect_ring(50.0, 50.0, 30.0, 40.0),
                    (65.0, 70.0),
                    rotation,
                )];
                for origin_top in [false, true] {
                    let label = format!("rect turned {rotation}, scan angle {angle}, {origin_top}");
                    let obj = rect(50.0, 50.0, 30.0, 40.0, rotation, layer("fill", I, angle));
                    let burns = burns_of(&label, vec![obj], origin_top).await;
                    check_burns(&label, &every(&burns), &outline, 0.005, I, 0.0);
                    for b in &burns {
                        assert!(
                            (b.to.0 - b.from.0).abs() >= STEP_MM - 1e-9
                                || (b.to.1 - b.from.1).abs() >= STEP_MM - 1e-9,
                            "{label}: a burning move under one motor step: {b:?}"
                        );
                    }
                }
            }
        }

        /// Angle 30 on purpose: at 45 the wrong cross-hatch clip is the right one.
        #[tokio::test]
        async fn tf03_cross_hatch_and_flood_stay_inside() {
            for rotation in [0.0, 30.0] {
                let outline = vec![turned(
                    &rect_ring(50.0, 50.0, 30.0, 40.0),
                    (65.0, 70.0),
                    rotation,
                )];
                let hatched = |flood: bool, offset: f64| {
                    let mut l = layer("fill", I, 30.0);
                    l.cross_hatch = true;
                    l.scanning_offset = offset;
                    if flood {
                        l.fill_order = Some("flood".to_string());
                    }
                    rect(50.0, 50.0, 30.0, 40.0, rotation, l)
                };
                for origin_top in [false, true] {
                    let label = format!("cross-hatch, turned {rotation}, {origin_top}");
                    let burns = burns_of(&label, vec![hatched(true, 0.0)], origin_top).await;
                    for part in [0, 1] {
                        let one: Vec<&Burn> = burns.iter().filter(|b| b.part == part).collect();
                        check_burns(&label, &one, &outline, 0.005, I, 0.0);
                        check_direction(&label, &one, rotation + 30.0 + 90.0 * part as f64);
                    }
                }

                // A scanning offset moves reverse rows along their own line, as
                // before, and nothing else.
                let plain = burns_of("offset 0", vec![hatched(false, 0.0)], false).await;
                let moved = burns_of("offset 0.2", vec![hatched(false, 0.2)], false).await;
                assert_eq!(
                    plain.len(),
                    moved.len(),
                    "the offset changed the line count"
                );
                let mut shifted = 0;
                for (a, b) in plain.iter().zip(moved.iter()) {
                    let along = (rotation + 30.0 + 90.0 * a.part as f64).to_radians();
                    let off = (0.2 * along.cos(), 0.2 * along.sin());
                    for (was, is) in [(a.from, b.from), (a.to, b.to)] {
                        let d = (is.0 - was.0, is.1 - was.1);
                        let still = d.0.hypot(d.1) < 0.002;
                        let by_offset = (d.0 - off.0).hypot(d.1 - off.1) < 0.002;
                        assert!(still || by_offset, "moved by {d:?}, not by the offset");
                        if by_offset {
                            shifted += 1;
                        }
                    }
                }
                assert!(shifted > 0, "no row moved by the scanning offset");
            }
        }

        #[tokio::test]
        async fn tf04_masked_shapes_keep_their_place_under_a_scan_angle() {
            for (name, rings) in [("triangle", triangle()), ("L with a hole", ell_with_hole())] {
                let all: Vec<Pt> = rings.iter().flatten().copied().collect();
                for rotation in [0.0, 30.0] {
                    let outline = turned_about_box(&rings, rotation);
                    for angle in [45.0, 90.0] {
                        for origin_top in [false, true] {
                            let label =
                                format!("{name} turned {rotation}, angle {angle}, {origin_top}");
                            let obj = masked(
                                "m",
                                box_of(&all),
                                &rings,
                                rotation,
                                layer("maskFill", I, angle),
                            );
                            let burns = burns_of(&label, vec![obj], origin_top).await;
                            check_burns(&label, &every(&burns), &outline, 0.75 * I, I, 2.0 * I);
                        }
                    }
                }
            }
        }

        #[tokio::test]
        async fn tf05_angle_per_pass_turns_each_pass_lines() {
            let per_pass = |mode: &str| {
                let mut l = layer(mode, I, 0.0);
                l.passes = 2;
                l.angle_increment = 45.0;
                l
            };
            let rings = triangle();
            let all: Vec<Pt> = rings.iter().flatten().copied().collect();
            let cases = [
                (
                    "rectangle",
                    rect(50.0, 50.0, 30.0, 40.0, 30.0, per_pass("fill")),
                    vec![turned(
                        &rect_ring(50.0, 50.0, 30.0, 40.0),
                        (65.0, 70.0),
                        30.0,
                    )],
                    0.005,
                    0.0,
                ),
                (
                    "triangle",
                    masked("m", box_of(&all), &rings, 30.0, per_pass("maskFill")),
                    turned_about_box(&rings, 30.0),
                    0.75 * I,
                    2.0 * I,
                ),
            ];
            for (name, obj, outline, tol, corner) in cases {
                let burns = burns_of(name, vec![obj], false).await;
                for part in [1, 2] {
                    let label = format!("{name}, pass {part}");
                    let one: Vec<&Burn> = burns.iter().filter(|b| b.part == part).collect();
                    check_burns(&label, &one, &outline, tol, I, corner);
                    check_direction(&label, &one, 30.0 + 45.0 * (part - 1) as f64);
                }
            }
        }

        /// Control: green before the fix too.
        #[tokio::test]
        async fn tf06_scan_direction_is_rotation_plus_angle() {
            let rings = triangle();
            let all: Vec<Pt> = rings.iter().flatten().copied().collect();
            let objs = [
                rect(50.0, 50.0, 30.0, 40.0, 30.0, layer("fill", I, 45.0)),
                masked("m", box_of(&all), &rings, 30.0, layer("maskFill", I, 45.0)),
            ];
            for obj in objs {
                let burns = burns_of("direction", vec![obj], false).await;
                check_direction("direction", &every(&burns), 75.0);
            }
        }

        #[tokio::test]
        async fn tf07_curves_burn_whole() {
            const FINE: f64 = 0.1;
            let cases = [
                (
                    "circle with anchors at 45",
                    oval((70.0, 60.0), 10.0, 10.0, 45.0, 0.0),
                ),
                (
                    "ellipse tilted in the file",
                    oval((70.0, 60.0), 20.0, 10.0, 0.0, 45.0),
                ),
                ("level pen shape", pen_curves()),
                ("lens of two level points", lens_curves()),
            ];
            for (name, curves) in cases {
                let ring = sample(&curves);
                let bounds = anchor_box(&curves);
                let outline = vec![ring.clone()];
                for origin_top in [false, true] {
                    let label = format!("{name}, {origin_top}");
                    let obj = masked(
                        "c",
                        bounds,
                        std::slice::from_ref(&ring),
                        0.0,
                        layer("maskFill", FINE, 0.0),
                    );
                    let burns = burns_of(&label, vec![obj], origin_top).await;
                    check_burns(&label, &every(&burns), &outline, 0.75 * FINE, FINE, 0.0);
                    // Rows already burned stay put: every row sits a whole number
                    // of intervals from the anchor box's first row.
                    for b in &burns {
                        let rows = (b.from.1 - bounds.1) / FINE - 0.5;
                        assert!(
                            (rows - rows.round()).abs() * FINE < 0.002,
                            "{label}: a row moved, {} at {rows} intervals",
                            b.from.1
                        );
                    }
                    if name.starts_with("circle") {
                        let area: f64 = burns
                            .iter()
                            .map(|b| (b.to.0 - b.from.0).hypot(b.to.1 - b.from.1) * FINE)
                            .sum();
                        let want = std::f64::consts::PI * 100.0;
                        assert!(
                            (area - want).abs() < want * 0.01,
                            "{label}: burns {area:.1} mm2 of {want:.1}"
                        );
                    }
                }
            }
        }

        /// Control: a straight upright line has no area and burns nothing, also
        /// at the angle that lays it flat along the scan.
        #[tokio::test]
        async fn tf09_straight_line_still_burns_nothing() {
            let line: Ring = vec![(60.0, 50.0), (60.0, 60.0), (60.0, 70.0), (60.0, 81.0)];
            let mut obj = masked(
                "line",
                (60.0, 50.0, 0.0, 31.0),
                &[line],
                0.0,
                layer("maskFill", 1.0, 90.0),
            );
            obj.paths[0].closed = false;
            let burns = burns_of("straight line", vec![obj], false).await;
            assert!(burns.is_empty(), "a straight line burns: {burns:?}");
        }

        // ── TF-08 and TF-13: jobs that must not change by a byte ────────────

        const UNCHANGED: &str = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/turned_fill_unchanged.txt"
        );

        async fn unchanged_text() -> String {
            let mut jobs: Vec<(String, CutObject)> = Vec::new();
            // TF-13: level sharp rectangles, scan lines at right angles.
            for (w, h) in [(30.0, 40.0), (25.4, 12.7), (33.3, 17.1)] {
                for angle in [90.0, 180.0, 270.0, 360.0] {
                    for hatch in [false, true] {
                        let mut l = layer("fill", 2.0, angle);
                        l.cross_hatch = hatch;
                        jobs.push((
                            format!("rect {w}x{h} angle {angle} hatch {hatch}"),
                            rect(50.1, 49.9, w, h, 0.0, l),
                        ));
                    }
                }
                let mut l = layer("fill", 2.0, 0.0);
                l.passes = 2;
                l.angle_increment = 90.0;
                jobs.push((
                    format!("rect {w}x{h} two passes at 90"),
                    rect(50.1, 49.9, w, h, 0.0, l),
                ));
            }
            // TF-08: a bulge of less than half an interval.
            let fine: Ring = vec![
                (50.0, 50.0),
                (55.0, 49.96),
                (60.0, 50.0),
                (60.0, 60.0),
                (50.0, 60.0),
            ];
            let coarse: Ring = vec![
                (70.0, 50.0),
                (80.0, 49.6),
                (90.0, 50.0),
                (90.0, 70.0),
                (70.0, 70.0),
            ];
            for rotation in [0.0, 30.0] {
                jobs.push((
                    format!("small bulge fine, turned {rotation}"),
                    masked(
                        "b",
                        (50.0, 50.0, 10.0, 10.0),
                        std::slice::from_ref(&fine),
                        rotation,
                        layer("maskFill", 0.1, 0.0),
                    ),
                ));
                jobs.push((
                    format!("small bulge coarse, turned {rotation}"),
                    masked(
                        "b",
                        (70.0, 50.0, 20.0, 20.0),
                        std::slice::from_ref(&coarse),
                        rotation,
                        layer("maskFill", 1.0, 0.0),
                    ),
                ));
            }
            // TF-08: a turned outline with no scan angle.
            let rings = triangle();
            let all: Vec<Pt> = rings.iter().flatten().copied().collect();
            jobs.push((
                "turned triangle".to_string(),
                masked("t", box_of(&all), &rings, 30.0, layer("maskFill", 1.0, 0.0)),
            ));

            let mut out = String::new();
            for (name, obj) in jobs {
                let result = generate_gcode(vec![obj], BED, Some(1000.0), None, None, None)
                    .await
                    .unwrap_or_else(|e| panic!("{name}: {e}"));
                out.push_str(&format!("=== {name}\n{}\n", result.gcode));
            }
            out
        }

        /// Writes the baseline. Run it on the commit before the engine change.
        #[tokio::test]
        #[ignore]
        async fn turned_fill_record_unchanged() {
            let path = std::path::Path::new(UNCHANGED);
            assert!(
                !path.exists(),
                "{UNCHANGED} exists: delete it first to record again"
            );
            std::fs::create_dir_all(path.parent().expect("the baseline has a folder"))
                .expect("create the fixtures folder");
            std::fs::write(path, unchanged_text().await).expect("write the baseline");
        }

        #[tokio::test]
        async fn tf08_tf13_unchanged_jobs_keep_their_bytes() {
            let recorded = std::fs::read_to_string(UNCHANGED).unwrap_or_else(|e| {
                panic!(
                    "{UNCHANGED}: {e}. Record it on the commit before the engine change: \
                     cargo test --features sim turned_fill_record_unchanged -- --ignored"
                )
            });
            let now = unchanged_text().await;
            for (was, is) in recorded.split("=== ").zip(now.split("=== ")) {
                assert_eq!(was, is, "a job that must not change did");
            }
            assert_eq!(recorded, now, "the set of jobs differs from the recording");
        }

        // ── TF-12: golden 17, from the requests the app makes ───────────────

        const REQUESTS_17: &str = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/golden/17_turned_fills.json"
        );

        #[tokio::test]
        async fn tf12_golden_17_turned_fills() {
            let text = std::fs::read_to_string(REQUESTS_17).unwrap_or_else(|e| {
                panic!(
                    "{REQUESTS_17}: {e}. Write it first: RECORD_TURNED_BASELINE=1 npx vitest run \
                     src/lib/machine/__tests__/turnedFill.test.ts"
                )
            });
            let json: serde_json::Value = serde_json::from_str(&text).expect("requests JSON");
            let requests = json["requests"].as_array().expect("a list of requests");
            let mut programs: Vec<String> = Vec::new();
            for request in requests {
                let objs: Vec<CutObject> =
                    serde_json::from_value(request.clone()).expect("cut objects");
                let result = generate_gcode(objs, BED, Some(1000.0), None, None, None)
                    .await
                    .expect("generate_gcode should succeed");
                programs.push(result.gcode);
            }
            let program = programs.join("\n");
            assert_golden("17_turned_fills", &program);

            // The same shapes, written here by hand from the design.
            let (_, burns) = read(&program, false);
            // (id, outline, how far outside a burn may be, sharp-corner radius)
            let shapes = [
                (
                    "t_rect",
                    turned(&rect_ring(10.0, 20.0, 30.0, 40.0), (25.0, 40.0), 30.0),
                    0.005,
                    0.0,
                ),
                (
                    "g_oval",
                    ellipse_ring((80.0, 30.0), 20.0, 10.0, 45.0),
                    0.75,
                    0.0,
                ),
                (
                    "g_circle",
                    ellipse_ring((120.0, 30.0), 10.0, 10.0, 0.0),
                    0.75,
                    0.0,
                ),
                ("pen", sample(&pen_curves()), 0.75, 0.0),
                ("lvl_rect", rect_ring(120.0, 90.0, 30.0, 40.0), 0.005, 0.0),
                (
                    "lopsided",
                    vec![(200.0, 90.0), (250.0, 100.0), (210.0, 140.0)],
                    0.75,
                    2.0,
                ),
            ];
            for (id, ring, tol, corner) in shapes {
                let one: Vec<&Burn> = burns.iter().filter(|b| b.id == id).collect();
                check_burns(id, &one, &[ring], tol, 1.0, corner);
            }
        }
    }

    // ── requests recorded from the app, sent through the real commands ──────

    mod app_requests {
        use super::{assert_never_arms, leadin_violations, motion_lines, s_word};
        use crate::commands::serial_session::classify_outbound;
        use crate::engine::gcode_gen::CutObject;
        use crate::engine::image_gcode_gen::ImageEngraveRequest;
        use serde_json::{json, Value};

        /// One recorded call: a label for messages, the command and its arguments.
        struct Call {
            label: String,
            cmd: String,
            args: Value,
        }

        /// Sends each call through the real command layer, as the window does, so the names of
        /// the arguments are read too and not only what is inside them.
        fn answer_all(calls: &[Call]) -> Vec<Result<Value, Value>> {
            let app = tauri::test::mock_builder()
                .invoke_handler(tauri::generate_handler![
                    crate::commands::gcode::generate_gcode,
                    crate::commands::gcode::generate_image_gcode
                ])
                .build(tauri::test::mock_context(tauri::test::noop_assets()))
                .expect("mock app");
            let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                .build()
                .expect("mock webview");
            calls
                .iter()
                .map(|call| {
                    tauri::test::get_ipc_response(
                        &webview,
                        tauri::webview::InvokeRequest {
                            cmd: call.cmd.clone(),
                            callback: tauri::ipc::CallbackFn(0),
                            error: tauri::ipc::CallbackFn(1),
                            url: "http://tauri.localhost".parse().unwrap(),
                            body: tauri::ipc::InvokeBody::Json(call.args.clone()),
                            headers: Default::default(),
                            invoke_key: tauri::test::INVOKE_KEY.to_string(),
                        },
                    )
                    .map(|b| b.deserialize::<Value>().unwrap())
                })
                .collect()
        }

        fn calls_in(label: &str, list: &Value) -> Vec<Call> {
            list.as_array()
                .expect("a list of calls")
                .iter()
                .enumerate()
                .map(|(i, call)| Call {
                    label: format!("{label} {i}"),
                    cmd: call["cmd"].as_str().expect("a command name").to_string(),
                    args: call["args"].clone(),
                })
                .collect()
        }

        /// What the canvas and layers recordings hold: requests the app's own code made.
        fn recorded_calls() -> Vec<Call> {
            let mut calls = Vec::new();
            for lane in ["canvasLane", "layersLane"] {
                let path = format!(
                    "{}/../src/lib/machine/__tests__/fixtures/{lane}.requests.json",
                    env!("CARGO_MANIFEST_DIR")
                );
                let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
                let json: Value = serde_json::from_str(&text).expect("requests JSON");
                for part in ["current", "legacy"] {
                    calls.extend(calls_in(&format!("{lane} {part}"), &json[part]));
                }
            }
            calls
        }

        /// Everything in `sent` that `kept` lost or changed. Numbers may differ by 1e-6.
        fn lost(at: &str, sent: &Value, kept: &Value, out: &mut Vec<String>) {
            match (sent, kept) {
                (Value::Object(a), Value::Object(b)) => {
                    for (key, value) in a {
                        match b.get(key) {
                            Some(other) => lost(&format!("{at}.{key}"), value, other, out),
                            None => out.push(format!("{at}.{key} is gone")),
                        }
                    }
                }
                (Value::Array(a), Value::Array(b)) if a.len() == b.len() => {
                    for (i, (x, y)) in a.iter().zip(b).enumerate() {
                        lost(&format!("{at}[{i}]"), x, y, out);
                    }
                }
                (Value::Number(a), Value::Number(b)) => {
                    let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
                    if (a - b).abs() > 1e-6 {
                        out.push(format!("{at}: {a} became {b}"));
                    }
                }
                _ if sent == kept => {}
                _ => out.push(format!("{at} changed")),
            }
        }

        /// The old project in the layers recording. Its layers were saved before overcut, lead-in,
        /// tabs and others existed, the loader does not fill them in, and the engine refuses the
        /// request by name. That is loud, and it also means such a project cannot be generated.
        /// Once it can, this list is emptied and the four are held to the same checks as the rest.
        const REFUSED: [&str; 4] = [
            "layersLane legacy 0",
            "layersLane legacy 1",
            "layersLane legacy 2",
            "layersLane legacy 3",
        ];

        /// T1-2: many settings are optional in the engine, so one renamed on either side would
        /// be dropped without an error and replaced by a default.
        #[test]
        fn app_requests_are_fully_understood() {
            let calls = recorded_calls();
            let mut refused = Vec::new();
            let mut out = Vec::new();
            for (call, answer) in calls.iter().zip(answer_all(&calls)) {
                let label = &call.label;
                let result = match answer {
                    Ok(result) => result,
                    Err(why) => {
                        assert!(
                            why.to_string().contains("missing field"),
                            "{label} was refused: {why}"
                        );
                        refused.push(label.as_str());
                        continue;
                    }
                };
                let moves = result["moves"].as_array().expect("a list of moves").len();
                if call.cmd == "generate_image_gcode" {
                    let sent = &call.args["request"];
                    // These pictures are one pixel, so taking the background out leaves nothing.
                    let blank = sent["removeBackground"] == json!(true);
                    assert_eq!(moves == 0, blank, "{label}: {moves} moves");
                    let read: ImageEngraveRequest =
                        serde_json::from_value(sent.clone()).expect("a picture request");
                    lost(label, sent, &serde_json::to_value(&read).unwrap(), &mut out);
                } else {
                    assert!(moves > 0, "{label} gave no moves");
                    let mut names: Vec<&str> = call
                        .args
                        .as_object()
                        .expect("named arguments")
                        .keys()
                        .map(String::as_str)
                        .collect();
                    names.sort_unstable();
                    // A new argument here needs its own check in the test below.
                    assert_eq!(
                        names,
                        [
                            "objects",
                            "originTop",
                            "sValueMax",
                            "startCorner",
                            "workspaceHeight",
                            "workspaceWidth"
                        ],
                        "{label}: the arguments the app sends"
                    );
                    for (i, sent) in call.args["objects"].as_array().unwrap().iter().enumerate() {
                        let read: CutObject =
                            serde_json::from_value(sent.clone()).expect("a cut object");
                        let kept = serde_json::to_value(&read).unwrap();
                        lost(&format!("{label} object {i}"), sent, &kept, &mut out);
                    }
                }
            }
            assert_eq!(refused, REFUSED, "the requests the engine refuses");
            assert!(out.is_empty(), "the engine lost: {out:#?}");
        }

        /// `call` with some of its arguments set to other values. Each must already be there
        /// under that name, so the names stay the app's own.
        fn with(call: &Call, changes: &[(&str, Value)]) -> Call {
            let mut args = call.args.clone();
            let place = if call.cmd == "generate_image_gcode" {
                &mut args["request"]
            } else {
                &mut args
            };
            for (name, value) in changes {
                let slot = place
                    .get_mut(name)
                    .unwrap_or_else(|| panic!("{} does not send {name}", call.label));
                *slot = value.clone();
            }
            Call {
                label: format!("{} with {changes:?}", call.label),
                cmd: call.cmd.clone(),
                args,
            }
        }

        fn program(call: Call) -> String {
            let label = call.label.clone();
            let answer = answer_all(&[call]).remove(0);
            let result = answer.unwrap_or_else(|e| panic!("{label}: {e}"));
            result["gcode"].as_str().expect("a program").to_string()
        }

        /// T1-2, the call's own arguments: each one changes the program as its name says.
        #[test]
        fn app_request_arguments_are_obeyed() {
            let calls = recorded_calls();
            let vector = calls
                .iter()
                .find(|c| c.cmd == "generate_gcode")
                .expect("a vector request");
            let picture = calls
                .iter()
                .find(|c| {
                    c.cmd == "generate_image_gcode"
                        && c.args["request"]["removeBackground"] == json!(false)
                })
                .expect("a picture request");

            for call in [vector, picture] {
                let ys = |top: bool| -> Vec<f64> {
                    let gcode = program(with(call, &[("originTop", json!(top))]));
                    motion_lines(&gcode).iter().map(|m| m.1).collect()
                };
                let (top, bottom) = (ys(true), ys(false));
                assert!(
                    !top.is_empty() && top.iter().all(|&y| y <= 0.0),
                    "{}: origin at the top must give no Y above 0",
                    call.label
                );
                assert!(
                    bottom.iter().any(|&y| y > 0.0),
                    "{}: origin at the bottom gives Y above 0",
                    call.label
                );

                let strongest = |scale: f64| -> f64 {
                    let gcode = program(with(call, &[("sValueMax", json!(scale))]));
                    gcode.lines().filter_map(s_word).fold(0.0, f64::max)
                };
                let (low, high) = (strongest(255.0), strongest(1000.0));
                assert!(
                    low > 0.0 && low <= 255.0,
                    "{}: S{low} on a machine whose scale ends at 255",
                    call.label
                );
                assert!(
                    high > 255.0,
                    "{}: S{high} would pass whatever the scale",
                    call.label
                );
            }

            // Two parts at one height, starting at X 100 and X 320 on a bed 400 wide.
            let part = |id: &str, x: f64| {
                json!({
                    "id": id, "objType": "rectangle",
                    "x": x, "y": 150.0, "width": 10.0, "height": 10.0,
                    "paths": [], "cornerRadius": null, "rotation": 0.0,
                    "layerIndex": 0, "layer": vector.args["objects"][0]["layer"],
                })
            };
            let first = |corner: &str, bed_width: f64| -> String {
                let gcode = program(with(
                    vector,
                    &[
                        (
                            "objects",
                            json!([part("left", 100.0), part("right", 320.0)]),
                        ),
                        ("startCorner", json!(corner)),
                        ("workspaceWidth", json!(bed_width)),
                    ],
                ));
                let cut = gcode
                    .lines()
                    .find_map(|l| l.strip_prefix("; Cut: "))
                    .expect("a cut section");
                cut.split(' ').next().unwrap().to_string()
            };
            assert_eq!(first("bottomLeft", 400.0), "left");
            assert_eq!(first("topRight", 400.0), "right");
            // The middle is X 200 on this bed and X 250 on one 500 wide.
            assert_eq!(first("center", 400.0), "left");
            assert_eq!(first("center", 500.0), "right");
        }

        // ── T1-1: one job from the file to the sent lines ───────────────────
        //
        // `src/lib/machine/__tests__/wholeJob.test.tsx` imports a drawing and a picture, asks for
        // the program with `requests.json`, is answered from `replies.json`, and sends `job.gcode`.
        // This side proves that the replies are the engine's and that the job is safe to send.

        const WHOLE_JOB: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/whole_job");

        fn whole_job_file(name: &str) -> String {
            let path = format!("{WHOLE_JOB}/{name}");
            std::fs::read_to_string(&path).unwrap_or_else(|e| {
                panic!("{path}: {e}. Record it: sh src-tauri/tests/whole_job/record.sh")
            })
        }

        /// The engine's answers to the job's requests, as they are now.
        fn whole_job_answers() -> Vec<Value> {
            let requests: Value =
                serde_json::from_str(&whole_job_file("requests.json")).expect("requests JSON");
            let calls = calls_in("whole job", &requests);
            answer_all(&calls)
                .into_iter()
                .zip(&calls)
                .map(|(answer, call)| answer.unwrap_or_else(|e| panic!("{}: {e}", call.label)))
                .collect()
        }

        /// Writes the replies, one to a line. `record.sh` runs it; it never overwrites.
        #[test]
        #[ignore]
        fn whole_job_record_replies() {
            let path = format!("{WHOLE_JOB}/replies.json");
            assert!(
                !std::path::Path::new(&path).exists(),
                "{path} exists: delete it first to record again"
            );
            let lines: Vec<String> = whole_job_answers().iter().map(Value::to_string).collect();
            std::fs::write(&path, format!("[\n{}\n]\n", lines.join(",\n")))
                .expect("write the replies");
        }

        #[test]
        fn whole_job_replies_are_the_engines() {
            let recorded: Value =
                serde_json::from_str(&whole_job_file("replies.json")).expect("replies JSON");
            let now = Value::Array(whole_job_answers());
            assert!(!now.as_array().unwrap().is_empty(), "vacuous: no replies");
            let mut out = Vec::new();
            lost("recorded", &recorded, &now, &mut out);
            lost("now", &now, &recorded, &mut out);
            out.truncate(10);
            assert!(out.is_empty(), "the replies differ: {out:#?}");
        }

        #[test]
        fn whole_job_program_is_safe_to_send() {
            let job = whole_job_file("job.gcode");
            assert!(
                assert_never_arms("whole job", &job) >= 4,
                "vacuous: four layers of work, fewer mode lines"
            );
            assert_eq!(leadin_violations("whole job", &job), Vec::<String>::new());
            for line in job.lines().map(str::trim) {
                if line.is_empty() || line.starts_with(';') {
                    continue;
                }
                assert!(classify_outbound(line).is_ok(), "{line:?} would be refused");
            }
        }
    }
}
