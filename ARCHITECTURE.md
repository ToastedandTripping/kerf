# Kerf Architecture

## Stack

| Layer    | Technology                            | Purpose                                                    |
| -------- | ------------------------------------- | ---------------------------------------------------------- |
| Frontend | React 18 + Pixi.js 8                  | UI panels + WebGL canvas                                   |
| State    | Zustand                               | Single store; one extracted action factory (geometry)      |
| Styling  | CSS custom properties + inline styles | Dark mode, design tokens                                   |
| Backend  | Rust (Tauri v2)                       | Serial/GRBL, G-code gen, raster scan, tracing, dithering   |
| Build    | Vite                                  | Frontend bundling                                          |
| CI       | GitHub Actions                        | macOS + Linux builds, tests                                |
| Desktop  | Tauri v2                              | Native window, file dialogs, serial port access            |

## Directory Structure

Line counts are `wc -l` at the time of writing and include inline test modules.

```
src/
  main.tsx                   — React root inside AppErrorBoundary; calls installKeepAwake(),
                               installStopKey() and installFirstClickGuard() once, before React
                               renders
  app/
    AppErrorBoundary.tsx     - The crash screen, with its own STOP (operatorStop)
    App.tsx                  — Root component, dialog wiring, auto-save, onboarding;
                               mounts ActiveLayerStrip and JobActionBar
    types.ts                 — DesignObject, Layer, SubLayer, MaterialPreset, KerfProject
    store/
      index.ts               — Zustand store creation, CRUD, selection, layers, undo,
                               z-order, zoom, machine, project, UI (~1070 lines);
                               module-level dirtyObjectIds + cursor-position pub/sub
      geometryActions.ts     — Align, flip, group, boolean, array, convert, offset
                               (~1200 lines, uses polygon-clipping + opentype)
      storeHelpers.ts        — buildObjectsById, selectionPatch
      layerEdits.ts          - Layer edits as undo steps; the only caller of the store's layer writers
      storeTypes.ts          — AppState interface, Command, generateId, type aliases
      __tests__/             — Store and geometry action tests

  components/
    bottom/
      Console.tsx            — GRBL serial console (send/receive)
      JobPreview.tsx         — Animated G-code preview (Canvas 2D, rAF playback)
      StatusBar.tsx          — Connection state, object count, cursor position
      statusBarTone.ts       - Which machine states tint the whole status bar
    panels/
      ActiveLayerStrip.tsx   — Pinned-top strip: active layer colour, name, power, speed
      JobActionBar.tsx       — Pinned-bottom START / FRAME / PAUSE / STOP + progress and
                               elapsed time; the main job entry point (see Data Flow)
      jobBarPresentation.ts  - Pure: how the job bar is drawn and worded (JOB_BAR's one height,
                               STOP's look, the stop's answer)
      usePressGuard.ts       - START, FRAME and RESUME ignore a press that began before they were
                               available; STOP and PAUSE have no guard
      usePauseResumePress.ts - Whether a click on the PAUSE/RESUME button stops, resumes or does
                               nothing, from what its press began on
      LayerPanel.tsx         — Cut layers with drag reorder, inline settings, sub-layers
      PropertiesPanel.tsx    — Object transform, opacity, power scale, image adjustments
      MachinePanel.tsx       — Serial connect, alarm/unlock/home, limits and laser-mode
                               controls, jog, set origin, Generate G-code
      MaterialLibrary.tsx    — Browse/search/apply/save/export/import presets
      SvgImportDialog.tsx    — The SVG and DXF import window (see Import): rows, picture, size
                               and totals. It reads through lib/fileOps; tests still reach the
                               SVG importer via _testImportSvgWithLayers
      ImageImportDialog.tsx  — Drag-and-drop image import (layer, where it lands, auto-trace)
      TracedPictureNotice.tsx - The canvas line saying a traced picture will still burn, or
                               that a picture is hidden
      [11 other dialogs]     — Preferences, GRBL settings, QR, image trace, material test,
                               PDF import, power curve, dither preview, variable text,
                               nesting, project notes
      OnboardingOverlay.tsx  — First-run walkthrough
      ShortcutOverlay.tsx    — Keyboard shortcut reference
      SpeedInput.tsx         — Log-scale speed slider + field, capped by $110/$111
      CollapsibleSection.tsx — Shared collapsible panel section; keepMounted hides a closed
                               section instead of dropping it
      Chevron.tsx            - The open and closed mark of a section
      Banner.tsx             - A notice with a tone and optional buttons (no user yet)
      __tests__/             — Panel, job-loop and SVG import tests
    ui/
      NumberField.tsx        - The number box of the layer panel, strip, SpeedInput, Material Test,
                               QR and Nesting windows (see Layer edits)
      startHold.ts           - Holds one START press after a typed number was thrown away
    toolbar/
      Toolbar.tsx            — Tool selection (select, rect, ellipse, line, pen, text, node,
                               measure, pan)
    topbar/
      MenuBar.tsx            — File/Edit/View/Arrange/Tools/Help menus, recent files
      CommandPalette.tsx     — Ctrl+K fuzzy command search
      CloseQuestion.tsx      - The strip that asks before closing during a job
    viewport/
      Viewport.tsx           — Pixi.js 8 WebGL canvas, persistent display cache, selection handles
      layerDisplayColor.ts   — what colour and line weight the canvas draws a shape in:
                               CANVAS_COLOUR_SOURCE, layerDisplayColor / TextColor, solidBurn
                               (what the generator burns solid), canvasLineWidth,
                               colourNumber, CANVAS_COLOURS, contrastRatio
      renderHelpers.ts       — placeSprite / applyTextImageTransform / rotationPlacement /
                               applyObjectRotation / renderImageObject: one placement rule for
                               rotated and flipped text, images and Graphics (pivot at centre)
      textureCache.ts        — module-private image texture cache: getReadyTexture (decode,
                               then a pending/failed state; never an empty outline),
                               isTextureFailed (crossed-box placeholder), evictTextures,
                               clearTextures (generation bump), setTextureReadyListener
      Rulers.tsx             — mm rulers along canvas edges

  lib/
    fileOps/
      index.ts               — fileOperations object, Tauri dialog routing, project I/O,
                               project-load migrations
      svgImport.ts           — parsePathD only (~530 lines): SVG path `d` parser returning
                               subpaths, incl. arc flattening. Used by svgDocument and
                               ImageTraceDialog. It is NOT the SVG importer (see below)
      svgDocument.ts         — The SVG importer, the only one. readSvg parses once and returns
                               rows, what was left out, damage and the page, plus build(choices):
                               transform attr, units, paint cascade (inline, stylesheet by
                               specificity, attribute, parent), colours to #rrggbb, element walker
      importLayers.ts        — The only answer to "which layer does an imported row start on":
                               the starting table, pickLineLayer / pickFillLayer / pickCutLayer,
                               the light-Score limit and burnMeasure, the cut-order warning,
                               the shared ImportRead shape and importRead (one undo step),
                               the window's sentences (totalsText, sizeText) and
                               cutLayerForTest (the Material Test's Cut layer)
      placement.ts           - Where an imported drawing or page lands (see Import)
      importPreview.ts       — The import window's picture: the paper and ink colours, the
                               one-pixel line style, and which file colours show on the paper
      dxfImport.ts           — DXF LINE/CIRCLE/ARC/LWPOLYLINE/POLYLINE/ELLIPSE/SPLINE reader,
                               with blocks placed by INSERT; same read shape as SVG (readDxf,
                               importDxfRows); importDxfDirect opens the window
      dxfCurves.ts           - Ellipse and spline points within 0.05 mm, and the block matrix
      imageImport.ts         — Image byte→base64→canvas import, PNG pHYs DPI, where a
                               picture lands
      svgExport.ts           — Design objects→SVG XML export
      pdfImport.ts           — PDF vector extraction via pdf.js (paths, lines, rectangles),
                               from the page viewport's transform, with form matrices;
                               pdfjs-dist 6, same operator-list encoding as 5; unit tests mock
                               pdfjs, so nothing in CI exercises the real library
      __tests__/             — Reader, placement, export, migration and file-safety tests
    machine/
      connection.ts          — machineConnection: connect/disconnect, $$ settings parse,
                               250ms status poll + 3-strike disconnect, send, jog, home,
                               emergencyStop (invokes serial_stop), and the rule that a connect
                               waits for the last link to close
                               The spindle-drop check is `noteSpindleSample` in
                               `lastSentLine.ts` (total, status only), fed from
                               `pollStatus` (no job), `send()` in-pump reports
                               (per-line), `getStatusReport` (drain) and buffered
                               `status` events. It is reset per job by `startJobEvidence`
                               and summarised per job by `endJobEvidence`.
      jobStream.ts           — streamJob: shared streaming loop for every G-code send;
                               dispatches on streamingMode (perLine default | buffered);
                               pauseJob (= stop) / resumeJob
      jobSession.ts          — JobSession: job lifetime from serial_job_begin through
                               drain to serial_job_end; module-level single active session
      operatorStop.ts        - The operator's STOP, shared by the button, the Stop keys, the
                               crash screen, Stop and Close and an unanswered Fire
      homeBeforeJob.ts       - Homing as a job's first act, and why a job was not started
      workOrigin.ts          - Remembers that a work origin was set, and raises the question
      activityLedger.ts      - invokeMachine, the one door for commands that can write to the
                               machine; what is in flight; whether output may be on
      stopOutcome.ts         - What a stop may say about itself (see Stop outcome)
      stopFailsafe.ts        - STOP_LAYER_Z and the page-level banner of last resort
      grblLine.ts            - normalizeGrblLine and the line and program classifiers the ledger uses
      machineStatus.ts       — Status consumer: GrblSnapshot mirror types, monotonic
                               epoch/seq rejection, store writes, 3s eligibility
      canStartJob.ts         — The one admission for all four powered doors (START,
                               main FRAME, material-test Send and Frame): canStartJob
                               (state, ext?); ext supplied = locally generated program
                               (skips gcodeResult/gcodeStale, bounds from ext with
                               originTop). Plus moves extents, frameTargets,
                               isWithinBounds, gcodeExtents (text G-code)
      gcodeGen.ts            — Frontend G-code orchestrator, calls Rust backend via
                               Tauri invoke (hard-fail on engine error — no JS
                               fallback), bezier sampling at serialization,
                               layer-order sorting, assembleGcode
      overscan.ts            — computeOverscan: acceleration-derived fill overscan
      keepAwake.ts           — jobRunning subscription → keep_awake_acquire/release
      machineStateDisplay.ts — State colours and labels, and which one the bar shows
      alarmWords.ts          - The alarm box's words: the alarm's cause where Kerf knows it, and
                               the one way out
      knownDevices.ts        — USB VID/PID table for auto-detect priority sorting
      textGcode.ts           — textToGcode: text → G-code lines (font outline extraction)
      materialTestGcode.ts   — generateMaterialTestGcode / generateFrameGcode (pure, no store)
      __tests__/             — G-code, connection, streaming, status, gate, keep-awake and
                               safety tests; serialTraceHarness.ts
    tools/
      toolHandler.ts         — Pointer event state machines for all tools, snap guides
    hooks/
      useEscapeClose.ts      — Escape-to-close for modal dialogs
      useFocusTrap.ts        — Keyboard focus trap for modal dialogs. Contract: every aria-modal root
                               calls it (pinned by a source scan with a reasoned allowlist); focus
                               moves in on open (optional initial target), Tab wraps, and focus is
                               restored on close only if it is on body or inside the closing dialog.
    autoSave.ts              — 60s periodic save to Tauri appDataDir, crash recovery
    recoveryCopies.ts        - Copies of work that was not saved, kept for a week
    closeGuard.ts            - Tells native when closing needs a question, and answers it
    endSound.ts              - The two end-of-job sounds
    constants.ts             — Shared constants (PX_PER_MM, MM_PER_INCH, zoom limits, formatTime)
    fileDrop.ts              — Drag-and-drop file handler (SVG/DXF/image/PDF detection) and
                               useImportGate, the busy gate of every import window
    importQueue.ts           - One import window per dropped file, in order
    presetFile.ts            - Writes preset files and judges one before it is imported
    kerfWidth.ts             - A layer's kerf as side and width, and shapes too small for it
    wheelCamera.ts           - Where a scroll or pinch takes the canvas (pure)
    canvasPrefs.ts           - Whether scrolling moves the view or zooms
    a11y/announce.ts         - The one way to speak to a screen reader
    stopKey.ts               - The Stop keys (isStopChord, installStopKey)
    firstClick.ts            - The click that brings Kerf forward presses nothing but STOP and PAUSE
    geometry/
      index.ts               — Shared geometry utilities: 2x3 affine helpers,
                               composeGroupChild(Transform), buildGroupObject,
                               composedLeaves/drawnLeaves (render = cut composition),
                               matrixMaxStretch (SVG arc tolerance in real mm),
                               computeAABB/rotatedExtents/pointsBBox, move/scale/points
                               partials, orientedHandlePoints, offsetRingByDistance,
                               adaptive bezier sampler + CURVE_CHORD_TOLERANCE_MM
      arrange.ts             - Selection bounds, mirroring and turning about a point (flip,
                               rotate 90, circular array)
    materials.ts             — 18 default MaterialPreset entries
    presets.ts               - What a preset writes, which one a layer still holds, and its menu label
    measure.ts               — Pure helpers for the Measure tool
    nesting.ts               — Skyline Bottom-Left-Fill bin-packing algorithm
    platform.ts              — isMac(), the one platform test
    recentFiles.ts           — localStorage-backed recent file list
    shortcuts.ts             — Keyboard shortcut registration (includes 1-6 layer assignment). First
                               statement: any mounted [aria-modal="true"] makes every global shortcut
                               inert (modals unmount when closed), with a central Tab containment
                               fallback for modals without their own trap. Which keys run for which
                               focused element is keyScope.ts ("Who owns a key").
    keyScope.ts              — Who owns a key, the mouse focus rule and the Space rule
    openModal.ts             — isModalOpen(), the one "is a dialog open" test
    editCommands.ts          — The one copy/cut/paste/delete/duplicate/flip implementation; MenuBar, CommandPalette and shortcuts.ts all call it
    speedScale.ts            — Speed-to-display scaling utilities
    variableText.ts          — Template placeholder parser, serial number generator, CSV import
    __tests__/               — Cross-module tests (creator invariants, image pipeline, ...)

src-tauri/src/
  lib.rs                     — Tauri builder, managed state, command registration, the one
                               `.setup` (window fit, recorder) and the exit event
  window_fit.rs              - Keeps the window on the screen and remembers its size and place
  commands/
    mod.rs                   — Module list (file I/O is tauri-plugin-fs; no custom commands)
    serial.rs                — Tauri serial commands: list/connect/disconnect/send/send_byte/
                               get_status/stream_job/abort_job/stop/job_begin/job_end.
                               Two-mutex (command + realtime) state, stop operation,
                               buffered stream wrapper; tests + sim_integration module
    serial_session.rs        — Session-level admission fence: epoch, phase transitions,
                               permit generation, StopResult enum, StopGuard RAII,
                               status snapshot slot (monotonic epoch/seq). MotionTrust
                               (conn_id, trust_epoch, homed_at, motion ledger, observation,
                               units) and native jog admission (`admit_jog_and_write`),
                               classify_outbound (the GRBL-normalised outbound grammar)
    serial_pump.rs           — Line-protocol pumps: run_pump (wait-for-terminal, `?`
                               liveness probing, idle-stall detector, line classification
                               ok/error/ALARM/banner), drain_classified, read_status_bounded,
                               run_buffered_pump (127-byte RX budget character counting)
    grbl_status.rs           — parse_status_frame: `<…>` report → GrblSnapshot (state,
                               MPos/WPos, WCO, FS, accessory, unknown fields)
    gcode.rs                 — Tauri commands: generate_gcode, generate_image_gcode,
                               preview_image_dither; golden_tests module.
                               `order_objects`: layer arrival order and the fill-before-line
                               partition; a mixed layer with an object in neither pass is an
                               `Err`, never a drop (evidence E1b).
    image_trace.rs           — Tauri command: trace_image_command (calls engine)
    power.rs                 — keep-awake acquire/release (OS sleep inhibitor during jobs)
    window_close.rs          - The close guard, its three commands and the stop at exit
    serial_recorder.rs       - The connection flight recorder (see Machine Communication)
  sim/                       — Test infrastructure, #[cfg(any(test, feature = "sim"))] only
    grbl.rs                  — Virtual GRBL 1.1 controller implementing serialport::SerialPort:
                               shared Arc<Mutex> brain, two-stage RX→planner buffer with
                               ok-on-accept, fault injection, strict-hold (M3/M4/M5-in-Hold)
                               invariant. The CI backbone for the streaming stack.
                               `$$` is a settings table and `$32` is tracked (non-zero
                               integer part = laser mode, stored as 1/0): the hold
                               auto-off applies only under `$32=1`. `set_reject_setting`
                               (error:3, not applied); `set_ignore_setting` (ok, not
                               applied: the START ruling's acknowledged-but-not-accepted
                               case). Writes are accepted in every state (stock error:8
                               outside Idle/Alarm is not modelled), and 0x18 always
                               clears the spindle. `set_wedge_after_spindle_cmd` arms when
                               the M3/M4 line is parsed: from then until 0x18 every line
                               not yet acked, parked ones sent before it included, is
                               accepted and executed but never acked; `?` answers.
                               Non-finite setting values answer error:2.
                               `SimProfile::{Stock, Captured127}` (128/15 vs 65535/127).
                               `A:` field per profile: Stock `A:S` while the sim's spindle
                               flag is set (stock-source intent); Captured127 `A:S` on every
                               report (the 2026-09-14 capture shows it only on reports
                               carrying overrides). Not a beam signal under either
                               profile (DECISIONS 2026-09-25). Host/model evidence only;
                               never certifies the owner's controller.
    scripted_port.rs         — Deterministic test double with scripted read steps,
                               ordered I/O trace, hold points, session-event observer
  engine/
    gcode_gen.rs             — G-code generation per CutObject mode: line (vector cut with
                               lead-in/out, tabs, perforation, overcut); fill (scan lines
                               over the object's box, turned by rotation + scan angle —
                               accepts only primitives or a single closed 4-point path,
                               other paths emit "; fill skipped". A scan angle turns the
                               lines only: each is cut to the rectangle, `RectClip`);
                               offsetFill (inward polygon rings); maskFill (delegates to
                               mask_fill.rs). maskFill is internal-only, assigned by
                               gcodeGen.ts for non-rectangular/compound fills
                               The TS generator never sends `fillLine` to Rust: it lowers
                               it to maskFill plus a `line` overlay (a sharp rectangle gets
                               a synthesized 4-corner contour), and `assertNoFillLine`
                               throws otherwise.
                               Every mode line is `{M3|M4} S0`; power rides only on `G1`
                               words that carry X or Y (safety engine-arm, 2026-09-26).
                               Every line path starts `G0` then `{M3|M4} S0`; every burning
                               vector `G1` goes through `CutPen`, which refuses a move under one
                               motor step (0.0125 mm per axis, as written); a mask fill ends `M5`
                               (safety engine-leadin). Raster and TS emitters are not covered.
                               An unknown mode, or an unknown object type with no paths, is an
                               `Err` naming it and the object (evidence E1b); degenerate
                               geometry is still skipped per object with a `;` comment.
    mask_fill.rs             — The one shared raster scanner (~1170 lines + tests):
                               scan_mask_to_gcode (MaskScanParams; binary or grayscale S)
                               used by image engrave and maskFill; fill_compound_mask
                               rasterizes compound contours even-odd via tiny-skia;
                               shape_for_scan first turns the contours back by the scan
                               angle (the shape stays put) and grows the box about its
                               centre by whole intervals to hold bulging curves
    image_gcode_gen.rs       — Image→G-code: decode, adjustments, power-curve LUT,
                               background removal, dither, then delegates the scan to
                               mask_fill::scan_mask_to_gcode. Also holds the run-finders
                               and time estimator that mask_fill.rs imports
    coords.rs                — to_grbl_coords: rotation about centre + Y-flip; shared by
                               gcode_gen, mask_fill and image_gcode_gen
    limits.rs                — Resource caps + EngineError: scan-interval floor, raster /
                               move / trace caps, KERF_MAX_* env overrides
    dither.rs                — 8 dithering algorithms (threshold, ordered, Floyd-Steinberg,
                               Jarvis, Stucki, Atkinson, grayscale, newsprint halftone)
    offset.rs                — Polygon inward offset (convex/concave, self-intersection cleanup)
    optimizer.rs             — Cut ordering: layer-index arrival,
                               inner-first rank (containment DAG), NN within rank bands;
                               flood fill segment reordering, start corner selection
    tracer.rs                — vtracer-based image→SVG vectorization with preprocessing
                               (adaptive threshold, morphological ops, blur). Modes that read
                               brightness lay a see-through picture on white first

src-tauri/tests/
  golden/*.gcode             — Frozen G-code snapshots (compared in gcode.rs golden_tests).
                               Phase 3 proves output byte-identical; Phase 4 reviews geometry
                               diffs. Regenerate with KERF_UPDATE_GOLDEN=1 (only the exact value `1`;
                               one reader, `golden_update_env`, pinned by a source-scan test;
                               CI guards it unset).
  golden/stop_result_fixture.json — StopResult serde shapes. No test reads this file (Razor N3):
                               serial.rs b1_stop_result_fixture_round_trip round-trips
                               in-memory variants only, and no TS test loads it.
  whole_job/                 - One recorded job (requests, replies, G-code) that the TS and
                               Rust tests both check; record.sh writes it once
  trace/base_traces.json     - Traces the tracer must still produce byte for byte
```

## Data Flow

### Core Loop: Import → Layer → Preview → Send

```
1. Import
   SVG, DXF → menu or drop → SvgImportDialog → readSvg or readDxf → one ImportRead
           → startRow per row → importRead (place) → store.withUndo → addObject → zoomToFitAll
   PDF   → PdfImportDialog (pdfImport.ts extraction, place) → App onImportVector → addObject
   Image → menu: imageImport.ts importImageData (place) → addObject
           drop: ImageImportDialog (place) → addObject

2. Assign to Layers
   LayerPanel.tsx → layerEdits.editLayer() → store.updateLayer()
   Objects have layerIndex, layers have cut settings

3. Generate G-code
   MachinePanel "Generate" → gcodeGen.ts generateGcode()
   → text converted to paths (text that will not convert on an output layer
     fails the job), toCutObjects() (flattens groups, a group's Power Scale
     going into each part, routes non-rect/compound fills to maskFill, applies
     computeOverscan)
   → per layer position: invoke("generate_image_gcode") per image,
     then invoke("generate_gcode") for the vector objects → Rust engine
   → assembleGcode() (one preamble, one footer, M5 at every seam)
   → store.setGcodeResult()

4. Preview
   JobPreview.tsx reads gcodeResult.moves[]
   Canvas 2D animation with rAF playback

5. Send to Machine
   JobActionBar START → canStartJob(store) gate
   → jobSession.beginJobSession() → invoke("serial_job_begin")
   → setJobRunning(true) → jobStream.streamJob(gcode, { waitForIdle, session, homeFirst })
   → homeBeforeJob() (see "Homing is the first act of a job")
   → getStreamingMode() reads localStorage "streamingMode" (default "perLine"):
       perLine  — TS loop: machineConnection.send(line) per line
                  → invoke("serial_send") → run_pump waits for ok/error/ALARM/banner
       buffered — invoke("serial_stream_job", Channel) → refuses unless laserModeVerified
                  (the readback-set flag), writes no setting,
                  then run_buffered_pump; Progress/Console/Status/Finished JobEvents
   → session.drain() → session.end() → invoke("serial_job_end")
```

**Import (SVG and DXF).** A file is read once, into one `ImportRead`: its rows, what was left
out, damage, the page, and `build(choices)`, so the rows count exactly what the import makes.
`startRow` in `importLayers.ts` is the only layer table, for both formats. What the file hides,
page backgrounds and white fills start on Don't import. A group or layer named exactly `cut`
starts on Cut, outlines only, while Cut is on and a line layer. Closed filled shapes named
`engrave` and unnamed filled shapes start on Engrave. Every other outline starts on Score. Score
counts only while it is a light line layer and Engrave only while it fills; without them the row
waits for a choice and blocks the import. A DXF states no fills, so its `engrave` starts on Score.
"Import all" uses the active layer and is off when that layer would fill outlines.

`useImportGate` keeps the SVG, DXF, image and PDF windows off the screen while the machine is
busy: a job running, motion pending, or state run, hold or door. Dropped files wait in
`importQueue.ts` and open one window each, in order, once the machine is still and no window is
open. An open window that the machine closes says so, and its file must be dropped again. Alarm
does not count as busy.

**Where imports land** (`placement.ts`; DECISIONS 2026-12-31). A page the size of the bed in use,
or of the last bed this computer knew (`kerf-last-bed`, within 2 mm a side, either way up), lands
as drawn. Anything else is centred: by its page when that holds every shape, else by the shapes'
box. The SVG and DXF, PDF-lines and picture windows offer the other choice and give the reason.
A bed-sized page whose shapes Kerf could not place by it stays as drawn with a warning. The
menu's picture import has no window and takes the automatic place. The remembered bed sets and
verifies nothing.

JobActionBar FRAME, MaterialTestDialog "Send" and MaterialTestDialog "Frame" take the same
path (beginJobSession → streamJob). START and the material test's Send pass `waitForIdle`; the
two FRAMEs do not. All four doors pass `canStartJob`
first: FRAME with no `ext`, so `gcodeStale` still applies; the material
test with `ext = gcodeExtents(grid)`. The gate also judges the job from the work origin the
machine reports, and refuses while that origin is unknown or in question. A refusal prints the
reason verbatim to the console and, in the material test, in the window; the buttons' disabled
state comes from the same gate.

**Homing is the first act of a job** (`homeBeforeJob.ts`; DECISIONS 2026-12-31). All four doors
pass `homeFirst`, and nothing else in Kerf homes on its own. A job may home only when the gate
answers `homesFirst`: `$22` is on, this connection is not homed, and any alarm lock is one Kerf's
own reset explains (`resetLock`). Inside its own session the job sends `M5`, then `$H`, each with
the job number, waits for a fresh report that says homed, idle and still, and asks the door's
gate a second time on the same program. The words say so before the press, and "Homing first"
shows while it runs. Any other outcome ends the session with no program line sent; only a port
lost with a line out also sends a stop. The reason stays above START.

**Work origin memory** (`workOrigin.ts`). A `G92` or `G10` line the controller answers `ok` is
remembered with the offset from the next report; nothing is saved to disk, and it survives a
reconnect. A reset can clear an origin without a word and homing moves the zero it was measured
from, so a lost value raises the question "cleared" and an origin set before homing raises
"beforeHome". While a question is open all four doors refuse, and the Machine panel offers **Set
It Again** and **Use the Bed Corner** (`G92.1`). Set It Again and Set Origin ask one check
(`originSetHeld` in `MachinePanel.tsx`). Both wait for a home on a machine that homes, for the
first position report of this connection, and while a job, an unanswered STOP, an alarm or a move
is in the way. Use the Bed Corner needs no home. A `G92` typed in the console is not held.

**Laser-mode flag (`grblLaserMode`).** Only `applyLaserModeReadback` in `connection.ts`
sets it true: a `$$` response carrying `$32=1` and a `$30` above 0 (which it stores as
`grblSValueMax`), and only if no settings write happened after that readback began (module-level `settingsGeneration`). Every settings write
(`$n=`, `$Nn=`, `$RST=`, normalized the way GRBL reads a line) is detected in
`machineConnection.send()`. The write invalidates the flag before its invoke and again
after it settles. `enableLaserMode` invalidates explicitly, because its write bypasses
`send()`. A console `$$` re-verifies `$32` and `$30` only. The full settings parse runs only from
`queryGrblSettings` (on connect, and the soft-limit requery). A failed readback and
`disconnect()` both leave the flag false. The buffered command `serial_stream_job` receives the flag as `laserModeVerified` (a
plain `bool`, so a missing key is rejected by Tauri before the body runs) and refuses
before any serial I/O when it is false; it no longer writes `$32=1` (kerf-safety-s1b). A
`0x18` does not clear the flag (S4a), and per-line mode has no Rust-side gate (S4a).

**Jog admission and bed trust (kerf-safety-s3).** `jogBlockReason` (pure,
`src/lib/machine/jogBounds.ts`) judges every jog first. It refuses while not connected, in alarm
or in a job; on a machine with no homing or not homed; until positions in mm have been read; while
another motion is pending or the position is not yet observed; while the bed is unconfirmed; and
while the status is stale or not idle. A work offset, set or unknown, always refuses Position
Laser. It refuses the jog keys only while the machine reports work positions. The jog keys then
clip their distance with `clipJog`, toward zero at the bed edge, never reversed or enlarged, and
non-finite input refuses. `jogTo` (Position Laser) refuses an out-of-envelope
target; canvas Y maps to machine Y by the generator's rule (`originTop ? -y : H - y`). Every
`$J=` carries `G21`. Bed verification has three sources: the controller's `$130/$131`, an
operator confirmation remembered per machine (keyed by port plus `$3/$23/$100/$101/$130/$131`,
re-applied only on a full settings read, forgotten on a key-setting write, a changed key, a
failed read or Change), and a this-session confirmation; all are cleared on disconnect.
A changed bed size in Preferences clears the confirmation, and so does
opening a project that changes the bed or origin while connected. If it
changed the origin, `originUnchecked` is also set: a settings read then updates the size but
does not verify the bed, across a reconnect too, until the operator confirms it. A new
connection starts stale, and a stale status displays as "Stale" in grey, never a green
Idle/Ready. After an `ok` to `G92 X0 Y0`, `setOrigin` records WCO = MPos, but only from a fresh
machine-frame position with no reset meanwhile. Otherwise the offset is NaN (unknown) and
`jogTo` refuses. With no `ok` the known offset stands. The material-test program
is mirrored in Y on origin-top machines. Known residuals (MPos 0 trusted as the bed corner;
a jog racing Home) were queued as S3c; motion trust (below) took them over natively.

**Motion trust (kerf-safety-motion-trust).** Jog trust is native. `MotionTrust` (behind its own `trust` mutex in `serial_session.rs`) holds the connection id, a trust epoch, `homed_at`, a motion ledger (`motion_pending`, `motion_writes`, job admissions) and the current observation. Every native line-extraction site calls one `on_line` hook. Banners, alarms, `<Alarm>` frames, STOP's admission close, raw `0x18`/`0x85`, connect and disconnect, `$RST`, frame-affecting settings writes and motion I/O errors bump the epoch. A status frame that is not literal Idle, has no MPos, or sits more than 0.002 mm from the observation clears the observation without bumping the epoch. Only an exact `$H` that returns `ok` in the epoch it was written in grants `homed_at`. The observation barrier runs in `serial_get_status` while the observation is stale: it quiesces 150 ms since the last motion terminal, drains, completes any partial line, probes `?` with a bounded read and takes the first frame. The barrier basis includes the job-admission count, so a barrier that spans a job begin records nothing. A jog is admitted in `admit_jog_and_write` under `submit` then `trust`. It needs no job, no stop in progress, homed in this epoch, mm units on this connection, exactly this call pending, and a current observation whose seq equals the caller's `jog_basis`. The line is then written while `submit` is still held, so a STOP either refuses it or waits for that one write. Lock order: command → submit → trust → {snapshot, admitted_job}, plus realtime → trust. `serial_connect` returns `{banner, connId}`; `serial_send`, `serial_send_byte` and `serial_get_status` require `conn`; a stale conn is refused, except for `0x18`. TS (`connection.ts`, `machineStatus.ts`) stores `connId`, discards any result or rejection from an older connection, and mirrors trust from snapshots into store scalars (`trustHomed`, `trustUnitsMm`, `motionPending`, `trustObserved`, `basisSeq`, `basisPosition`, `homingSetting`, `resetLock`). The jog clip reads `basisPosition` only. `jogBlockReason` orders its reasons: not connected, alarm, job, NO_HOMING/HOME, units, motion, bed, stale, busy, offset. `MachinePanel` shows one reason per control, a hold note after 5 s naming the cause, and a flash of `jog()`'s own returned outcome. Bed confirmation (S3) is unchanged. Frame correctness is S3e, and no frame refusal exists before it (DECISIONS 2026-09-29).

**Job-session lifetime (`jobSession.ts`).** One module-level active session. `beginJobSession`
refuses while another session is active or a stop is settling, and when `serial_job_begin`
rejects. After the last line, `drain(waitForIdle)` polls `getStatusReport()` every 200ms:
with `waitForIdle` it returns on `<Idle`/`<Alarm`, and after 30s returns `unknown`; without
it, it polls for up to 5s and then returns `complete`. Either way it returns `cancelled` or
`alarm` as soon as something else has cleared `jobRunning`. `idleSeen` records that the machine
itself said Idle. `end(outcome)` calls
`serial_job_end` and, unless the outcome is `unknown`, clears `jobRunning` and
`jobProgress`. An `unknown` outcome leaves `jobRunning` true (keep-awake held, STOP
available). `stopActiveSession()` cancels the session, wakes the drain, and blocks new
sessions until the old one settles. Callbacks from a cancelled session are discarded.

**The end sound and who ended a job** (`endSound.ts`). A job or material test makes one of two
sounds as its session ends: two rising notes only for `complete` with `idleSeen`, three low
notes for anything that needs a look. It is silent when a person ended it (a STOP has gone out
since the press, read before the job's own stop) and nothing else went wrong. FRAME is silent.
Preferences turns it off and plays both. Nothing waits for it, and it says nothing about the beam.

**G-code producers.** G-code comes from three places:
1. The Rust engine via `gcodeGen.ts` (`generate_gcode`, `generate_image_gcode`), joined by
   `assembleGcode` under its laser-safety contract.
2. JobActionBar FRAME: an M5-bracketed G0 program built from `frameTargets(moves)`, the box of
   the powered moves.
3. The material test: `src/lib/machine/materialTestGcode.ts` (`generateMaterialTestGcode`,
   `generateFrameGcode`, pure and store-free, called by `MaterialTestDialog.tsx`) writes its
   own preamble and footer and computes S as `(power / 100) * grblSValueMax`; labels come
   from `textGcode.ts` `textToGcode`, which emits its own G0 / mode / G1 / M5 per glyph
   contour. Every `M3`/`M4` mode line both emit carries `S0`; positive S appears only on `G1`
   words with motion, so the material test never arms a stationary beam (safety S2,
   2026-09-25). The window reads the layer named Cut (`cutLayerForTest`): cut cells take its
   mode and passes unless a mode button is pressed, and the border is all of it (power, speed, passes, mode). With no usable Cut
   layer there is no border. A change to Cut while the machine homes calls the test off. This
   output does not pass through
   the Rust engine, `limits.rs`, `assembleGcode` or the golden fixtures, and the Rust
   engine's mode lines carry `S0` as well (safety engine-arm, 2026-09-26).

### Serial Lock Order

| Order | Lock | Held by | Duration |
|-------|------|---------|----------|
| leaf  | `session.admitted_job`, `session.last_stop`, `session.observer`, `session.snapshot` | admission/stop/test, snapshot publish/read | Microseconds |
| 1.5   | `session.trust` | every motion-trust transition; taken under `submit`, `command` or `realtime` | Microseconds; never across I/O |
| 2     | `realtime` | `send_byte_inner`, `send_claimed_stop`, `disconnect_inner_with_job`, connect install | Microseconds |
| 2.5   | `session.submit` | `admit_and_write` (job line), `admit_jog_and_write`, a console line that moves or lights, the stop's admission close, `serial_stop_if_unsettled`, `serial_job_begin`, a raw `0x18`/`0x85` | Microseconds; at most one `write(2)` enqueue, bounded by the port timeout (1000 ms) |
| 3     | `command` | `serial_send_inner`, `serial_stream_job_inner`, `serial_connect_inner`, `disconnect_inner_with_job`; `try_lock` only in `serial_get_status_inner` and the stop's banner read | Seconds to minutes |

Connect is the one nesting exception: acquires `command` then `realtime` to install both
handles atomically. Job-line order is `command` → `submit` → `trust` → `admitted_job`; nothing takes
`submit` while holding `realtime` or `admitted_job`, and `submit` is never held across a read,
flush, drain, pump wait or emit. The stop operation takes `submit` → `admitted_job`, releases
both, then takes `realtime` (never `command`);
after `0x18` it may `try_lock` `command` (never wait) for a banner read. The canonical table
is the module doc at the top of `serial.rs`.

### State Architecture

Single Zustand store with 78 state fields and 110 actions, counted from the `AppState`
interface in `storeTypes.ts` (members whose type is a function are actions; the rest are
state). Dialog state managed via `openDialogs: Set<string>` with `openDialog`/`closeDialog`
actions (no module-level state).
The `geometryActions.ts` slice is the only factory extracted as `createGeometryActions(set, get)`;
all other actions are inline in the main `create()` call. All cross-slice references use lazy `get()`.

Two pieces of UI state live outside the store, in module scope in `store/index.ts`:
`dirtyObjectIds` (see Rendering) and the canvas cursor position. The cursor position never
enters the store: Viewport calls `setCursorPosition`, and StatusBar reads it through
`useSyncExternalStore(subscribeCursorPosition, getCursorPosition)`.

Undo/redo uses a command pattern with snapshot capture (`pushObjectsUndo`). Image data
(base64) is replaced by a placeholder in undo snapshots; the originals are kept in a
per-command map keyed by object id, and restore uses that map with live objects taking
precedence. Stack capped at 50.

**Nested groups render to any depth** (kerf-refresh-cut-vs-screen F1). The Viewport draws
`drawnLeaves(obj, layers)` for each top-level object. That is `composedLeaves` (the same
recursion and `composeGroupChild` as `gcodeGen.ts` `flattenObjects`, keyed by id path
`outer/inner/leaf`), filtered by the cut's own per-leaf rule: it skips `!leaf.visible` and
a leaf whose layer (by `l.index`, falling back to `layers[0]`) is hidden. Unlike the cut,
it does NOT skip `output === false`: output-off objects stay drawn as reference. Texture
eviction walks image ids at any depth.

**Layer reorder is one undo command** (F6/F7). `reorderLayers` remaps `layerIndex` through
every descendant (`remapLayerIndexDeep`) and pushes a `reorder-layers` command whose
undo and redo apply the inverse or forward index permutation to LIVE state
(`applyLayerIndexMap`). It never restores a layers or objects snapshot, so nothing
done in between is lost.

**Layer edits.** The layer panel, the strip and the Material library write a layer only through
`layerEdits.ts`, which records each edit as one undo step holding just the keys it changed; one
slider drag or one held arrow key is one step. A source test bans other callers of the store's
layer writers. `NumberField` keeps typing as a draft and stores it once, on Enter, on leaving the
box, on an arrow key or on a press elsewhere, and only then applies the limits. Speed and Passes
under 1 and an interval of zero or less are refused. When an entry was thrown away the G-code is
still current, so `startHold.ts` holds the START press that follows, once; STOP and the job
bar's FRAME never read it. The Material Test window uses its boxes' numbers directly, so its Send,
Frame and Copy take the same hold, and there an entry changed by a limit holds the press too
(`sends`). QR's Generate and Nest take it as well. A change to any of the Material Test's inputs
while the program is being built calls that program off.

**Kerf side per layer** (`kerfWidth.ts`; DECISIONS 2026-12-31). A Line layer says Outside, Inside
or Off, and its box takes the full measured width of the cut. The file and the engine still hold
`kerfOffset`, one signed number for each edge: half the width, plus outward, 0 for Off. On an
Inside layer, Generate names in the console any shape too narrow for its kerf.

**Presets** are found by id (`activePresetId`), because names are not unique. `activePresetOf`
names a preset only while the layer holds all seven of its settings; otherwise the menu says
Custom.

**Preset files** (`presetFile.ts`). Export writes `{ kerfPresetFile: 1, speedUnit: "mm/min",
presets }`; a bare list from an older Kerf still reads, and a newer version is refused. Before
anything is added the speeds are judged against Kerf's own presets in the file: all 60 times low
or high offers a correction, and speeds under 60 or over 36000 mm/min, or disagreeing built-ins,
are listed for the person to answer.

**Unsaved work.** `autoSave.ts` writes `recovery.kerf` every minute, and only it is offered at
launch. `recoveryCopies.ts` keeps what Don't Save dropped, and other work an autosave is about to
write over, as listed `unsaved-*.kerf` files for a week; File > Open Unsaved Copy opens the
newest. Restored work counts as unsaved.

### Rendering

Viewport uses Pixi.js 8 with a persistent display object cache (`Map<id, Container>`).
Dirty tracking (`dirtyObjectIds` set) ensures only modified objects are re-rendered per
frame — unrelated object changes skip the render loop. Text/image display objects use
content hashing to avoid GPU texture re-uploads when only transforms change.

Batch updates (`updateObjects`) consolidate N per-object state writes into a single
Zustand `set()` call during drag. The pan camera is held in a ref during a pan and written
to the store with `setCamera` on pointer-up. `objectsById` Map and `selectedSet` Set
provide O(1) lookups in hot paths.

Both mutation primitives (`updateObject`, `updateObjects`) apply partials through one
recursive `applyPartialsDeep` helper that descends into `group.children` and writes a
partial to ANY id present in the update map, at any depth — preserving reference identity
for unchanged subtrees (so the per-frame drag path doesn't rebuild the tree). It only
touches explicitly-mapped ids, so a group write never cascades onto its children
(move/rotate/scale pass top-level ids only; children ride along via render-time
composition). `objectsById` is deliberately a TOP-LEVEL-only index — `.get(nestedId)`
returns undefined by design; callers needing a nested object walk `children`.

Selection overlay and drawing layer are separate Pixi containers on top of the
objects container.

A trace leaves its picture where it is (DECISIONS 2026-12-31). The picture is marked `traced`,
and `TracedPictureNotice.tsx` says on the canvas that it will burn too.

**The canvas shows the layer, not the file** (DECISIONS 2026-10-02). Outlines, tints
and text are drawn in the colour of the shape's layer, found by `layer.index` through a Map
built once per pass (`layerDisplayColor.ts`). This is display only. `stroke`, `fill` and
`strokeWidth` on the object are never written, so the project, SVG export and the engine
request keep the file's values. Images are not coloured. `CANVAS_COLOUR_SOURCE` is the one
switch; `"file"` is the old rendering. A stored colour that is not hex draws light grey
through `colourNumber`, because Pixi throws on NaN.

**Outlines are 1.5 px on screen.** They are drawn `1.5 / lineZoom` world units wide, where
`lineZoom` is Viewport state that follows `camera.zoom` only after the zoom has been still
for 150 ms. A run of zoom steps therefore costs one redraw of the vector shapes; while it
runs, the world's scale carries the lines. That pass skips text and images. A change of
`layers` or of `lineZoom` restyles every shape, so the dirty set does not narrow it. Nothing
here runs per frame, and the Viewport reads no job or machine state.

**The tint is what will burn solid, never what the file painted.** `solidBurn` mirrors
`toCutObjects` (`gcodeGen.ts`) and the engine's `fill`, `maskFill` and `offsetFill` arms.
A line layer tints nothing, and neither does a layer with its output off. On a filling
layer every rectangle, ellipse and path with an inside is tinted as drawn: since the
turned-fill fix the engine burns the area inside the outline, whatever turned it, at any
scan angle, curves whole. There is no box, scan-angle, curve or ellipse exception any
more. In a group, an outline whose turned box touches no other outline of the same fill
is tinted as it would be alone (`sharedFillLeaves`). Outlines that touch within a group
(holes, islands), and a single path whose outline crosses itself (a star drawn in one
stroke burns with a clear middle), are left untinted, because that burn cannot be drawn
one leaf at a time. The crossing is searched on the outline the generator sends
(`sampleBezierPath`), once per change of the path's shape (`pathCrossing` keeps the answer
per leaf, and a move does not change it), within stated limits: `MAX_CROSSING_ANCHORS`
points, `MAX_CROSSING_POINTS` sampled points, `MAX_CROSSING_PAIRS` pairs of sides. Past
any of them the path is not tinted and not guessed at. In all these cases Properties then shows `SHARED_BURN_NOTE`, so an untinted letter is not
read as unburned. That note is checked when the selection or the layers change, and
150 ms after the shapes last changed, never on each move of a drag.

Two tests in `layerDisplayColor.test.ts` hold the tint to the engine, and they see
different things:

- **The area test (TF-30) compares the tint with the burn.** It reads the design in
  `src-tauri/tests/golden/17_turned_fills.json`, tints it by `solidBurn`, and lays that
  area over the powered moves in `17_turned_fills.gcode`, which the real engine wrote
  from the requests in the same file (`turnedFill.test.ts` checks `toCutObjects` still
  makes those requests). Every powered move must lie in the tint and every part of the
  tint must be burned. An engine change that moves the burn re-records golden 17, and
  this test is then red until the tint shows the same area. **It covers the six shapes in
  golden 17 and nothing else:** a turned sharp rectangle, a level one at a scan angle, a
  lopsided path at a scan angle, a turned oval in a group, a four-curve circle in a
  turned group, and a level pen curve. A new kind of fill is covered only once it is
  added to golden 17.
- **The agreement test compares the tint with the request,** shape kind by shape kind
  through the real `toCutObjects`. It sees requests only, never the area burned from
  one, so it catches a change in what is asked for (which shapes, which mode, which
  group key) and nothing about how the engine burns it.

Selection outlines are white on a dark halo. No canvas chrome uses a layer's colour.
Above `MAX_SELECTION_BOXES` (20) selected shapes only the one box round the whole
selection is drawn, so a fresh import does not bury its layer colours under boxes.

### Canvas gestures

Artwork moves only while a button is held and has really travelled.

**One press record in `Viewport`.** A press stores its pointer id, the button bit that
holds it, and whether the press itself reported a non-zero `buttons`. Events from another
pointer are ignored. A press ends one way, on release, `pointercancel`, a move with that
bit off, the canvas losing pointer capture, or a new press from the same pointer (its
release was lost). The ending event's position is never applied. The bit is only trusted if the press reported it, so an engine
that never fills `buttons` still drags. Every press captures its pointer except the text
tool's, which hands over to its text box.

**A live drag** (`isGestureLive()` in `toolHandler`) is a move, resize, rotate, marquee,
shape drawing or node drag. It comes from what the press started, not from `drag.isDragging`, which
every press sets, and moves and releases are dispatched on it even if the tool changes
underneath. While one is live, Escape puts the pressed objects back without touching undo,
and other keys are consumed, except the Stop chords (Cmd+. or Ctrl+., Shift+Escape). The
undo record is made from the ids captured at press. A project opened mid-drag
(`projectEpoch`) drops the gesture without writing. A node drag is one `node-edit` command
for its own path, recorded on release or when the tool changes, so no document snapshot
is held while it runs.

**Thresholds.** Move, resize, rotate, node drags and shape drawing begin after 4 screen px,
then follow the whole distance, so a jittery click draws nothing. Guides pull within 6 screen px and never more than 2 mm, to the nearest
edge of the rotated bounds; Cmd or Ctrl turns them off. Grid snap applies one offset to the
whole selection, and while it is on there are no guides.

**Also.** On macOS (`lib/platform.ts` `isMac()`) Ctrl+press is a right-click and starts
nothing. With the Select tool a right-click first selects the shape under the pointer.

**Scroll and pinch** (`wheelCamera.ts`; DECISIONS 2026-12-31). Two fingers move the view and a
pinch zooms; Cmd or Ctrl with scroll zooms, and Preferences can make plain scroll zoom
(`kerf-canvas-scroll`). A pinch arrives as WebKit's gesture events or as a Ctrl wheel with no
Ctrl key down. The listeners are native and non-passive, and both are ignored while a button is
held.

**The canvas baseline.** `lib/machine/__tests__/canvasLanePayload.test.ts` compares every
request the fixture projects send to the generators with
`fixtures/canvasLane.requests.json`. No canvas change re-records it. A change that alters
requests on purpose re-records in its own commit and states each changed field.

### Machine Communication

**Connect.** `serial_connect_inner` opens the port, toggles DTR, reads the startup banner
through the one persistent reader, sends a fallback `0x18`, installs the command and
realtime handles, increments the session epoch and sets phase Idle. `connection.ts`
`connect()` then starts the status poll, runs `queryGrblSettings()` (`$$`) and one
`serial_get_status`.

Native does not order `serial_connect` and `serial_disconnect`, so `connect()` posts only once
every earlier one has been answered. It waits up to 10 s (`LINK_LIMIT_MS`), then gives up and says
to unplug the cable. A connect or an operator's Disconnect still unanswered at 10 s says the same
and keeps running. After every wait each side checks whether the other has overtaken it, and an
overtaken one touches nothing that belongs to the newer connection. A job's own clean-up passes
`linkToken()`, so it cannot close a connection made since.

**Settings read on connect** (`queryGrblSettings`; the only full parse. A console or dialog `$$` and the Enable Laser Mode readback apply `$32` and `$30` only; Machine Settings also copies `$110` to `$121` from its own re-read):

| Setting | Store field | Read by |
|---|---|---|
| `$20` / `$21` / `$22` | `grblSoftLimits` / `grblHardLimits` / `grblHoming` | MachinePanel, jogBlockReason (`grblHoming`); the job doors read native's `homingSetting`; `grblHardLimits`: no reader |
| `$30` | `grblSValueMax` (firmware wins over the persisted value) | gcodeGen.ts, MaterialTestDialog, MachinePanel |
| `$32` | `grblLaserMode` | canStartJob (all four doors), gcodeGen.ts ($32=0 warning), MachinePanel |
| `$110` / `$111` | `grblMaxFeedRateX/Y` | SpeedInput cap, gcodeGen.ts scan motion, MaterialTestDialog, GrblSettingsDialog |
| `$120` / `$121` | `grblAccelX/Y` | gcodeGen.ts (`computeOverscan`, scan motion), GrblSettingsDialog |
| `$130` / `$131` | `workspaceWidth/Height` + `workspaceVerified = true` (not while `originUnchecked`) | canStartJob, FRAME, jogBlockReason/clipJog |

**Status polling.** `pollStatus()` runs every 250ms and is skipped while `jobRunning` is true.
`serial_get_status` `try_lock`s the command mutex: when a pump holds it, it writes `?` on the
realtime handle and returns kind `busy` with the last snapshot; otherwise it reads one `<…>`
report (bounded at `STATUS_MAX_TICKS`). `<…>` frames read by the status query, by
`serial_send`'s pump and by the buffered pump are published to the session snapshot slot
(`grbl_status.rs` parse, monotonic epoch/seq).
`machineStatus.ts` `consumeStatusOutcome` rejects stale epoch/seq, writes state, position
(MPos/WPos kind kept), WCO, spindle, feed and accessory flags, and `setStatusStale` is set
from `isStatusEligible()` (last valid report under 3s old), which `canStartJob` reads.
A rejected `serial_get_status` invoke counts a strike; `busy`/no-response sentinels reset the
count. Three consecutive strikes set disconnected, clear `jobRunning` and call `disconnect()`.

During a job the poll is off. In perLine mode the `<…>` reports that come with a line's
answer write neither position nor `machineState`. They feed the spindle check, and the panel greys
its numbers as "Position before the job". In buffered mode `Status` JobEvents update
position. `JobSession.drain()` polls `getStatusReport()` directly, and a job that homes reads
with `readStatusNow()`, which accepts only a whole report and does write position and state.

**Quiet during a job.** Machine Settings sends nothing while a job runs or a STOP is unanswered,
never reads by itself afterwards, and shows old values only as old. The panel's Enable Laser
Mode waits the same way.

**Status bar.** Disconnected, stale, alarm, door and hold show as themselves. Otherwise a job
names itself (or "Homing first"), and after a job ends the bar waits for a fresh report
(`statusAwaited`) before it says Ready. The whole bar takes the state's tint
(`statusBarTone.ts`; DECISIONS 2026-10-02).

**The alarm box** (`alarmWords.ts`). It names a cause only when the alarm's number came on this
connection (`connectMark` marks where the console stood at connect) and no `$H`, `$X` or restart
has followed it. "Kerf reset it." is said only on native's `resetLock`. It offers START only where
`canStartJob` would home first, and otherwise names Home or Unlock alone.

**Stop.** STOP on the job bar, the Stop keys (Ctrl+. or Cmd+., and Shift+Escape), the crash
screen, Stop and Close, and a Fire whose `M5` got no `ok` all call `operatorStop()`: `stopActiveSession()` (not awaited), `setJobRunning(false)`,
then `machineConnection.emergencyStop()` → `serial_stop`. Nothing may be added before it. Per the DECISIONS ruling of
2026-09-20 ("Abort sends 0x18 immediately — no feed hold, no M5, no ack wait"),
`serial_stop_inner`:
1. Single-flights via `StopGuard`; a concurrent caller waits up to 3s and returns `last_stop`.
2. Closes admission under `submit` then `admitted_job`: phase Stopping, `admitted_job`
   cleared; releases both; invalidates the snapshot; sets `job_abort`.
3. Writes `0x18` on the realtime handle, retrying once on write failure.
4. Waits up to 3s for a reset banner, seen by any pump or status body or by its own
   `try_lock`ed read.
Result: `confirmed` (epoch incremented, phase Idle via a Stopping→Idle compare-and-swap),
`submittedUnconfirmed` (phase Unknown) or `submissionFailed` (phase Unknown; TS sets
`machineState` to alarm). Every message says beam state is unqualified. One stop sends one
reset; `send_claimed_stop` is the only production writer of an abort `0x18`, reached from
`serial_stop_inner` and from the exit's `serial_stop_if_unsettled`. A concurrent stop call is a joiner: it waits, returns `last_stop`, and sends no byte. Job
error/abort outcomes in `jobStream.ts` route through the same `emergencyStop()`. So does
`disconnect()` when a job or motion is active, or when the link is up and the ledger says output
may be on. Rust `disconnect_inner_with_job` calls `serial_stop_inner` before teardown when a pump
or job is active, or when TS reports that its own reset did not go out, so a Disconnect sends one
reset.

**Activity ledger** (`activityLedger.ts`). Every command that can write to the machine or admit a
job goes through `invokeMachine`, which holds it in one in-flight set until its IPC promise
settles. `serial_stop` is posted directly and recorded straight after, so nothing delays it; lint
rules and `stopIdentityScan.test.ts` pin both. The ledger also keeps Kerf's last word to the laser:
output counts as on until a clean `M5`, sent with nothing else in flight and answered `ok`. If the
Tauri bridge ever falls back to its second path, output stays "maybe on" and no stop reads as
confirmed until Kerf is restarted. Its blocking calls, for native file dialogs, have no callers yet.

**Stop outcome** (`stopOutcome.ts` → store `stopOutcome`). Presses are grouped into episodes. A
stop reads as confirmed only if every press was confirmed by a fresh reset on this connection and
nothing else could have written meanwhile. A stop during a buffered job therefore always reads as
not confirmed. After 7 s without an answer it reads as not confirmed too. A confirmed answer clears
at the next command, and any settled one at the next job or connection. A fault while showing the
result draws the `stopFailsafe.ts` banner. The words say what the controller answered, never that
the beam is off.

**Stop layer.** STOP and its answer sit at `STOP_LAYER_Z`, above every other z-index in the app;
`stopLayer.test.ts` fails on anything higher and on an ancestor that would trap or disable them.
Native file dialogs and select menus are outside its reach. The job bar is one height in every
state (`JOB_BAR`), so its buttons never move under a pointer: the stop's answer, job progress and
the skipped-layers note share one slot.

**First click.** `acceptFirstMouse` in `tauri.conf.json` lets the click that activates the window
on macOS reach the page. `firstClick.ts`, window capture listeners on every platform, then swallows
any press that began without window focus, within 150 ms of gaining it, or in the same quick run of
clicks. With or without focus, a later click of a double click counts only on the control where the
run began, so one that closes a window presses nothing behind it. Elements marked
`data-stop-control` are exempt: both STOP buttons, and PAUSE while it reads
PAUSE. A new control that stops the machine needs that mark. Keys are not touched. No canvas press
moves the head: the Position tool acts on the completed click, at the pressed spot, and a drag of
more than 4 px cancels it. How the Mac's webview orders focus and press is unproven.

**Pause becomes stop.** `pauseJob()` logs that paused jobs cannot resume until a dark hold is
qualified on hardware, clears `jobRunning` and calls `emergencyStop()` (DECISIONS 2026-09-10,
"Pause is hold-only, and becomes stop wherever a dark hold has not been observed on
hardware"). `resumeJob()` sends only `~`.

**Admission fence** (`serial_session.rs`, RF-15). Phase: Disconnected → Idle (connect) →
Active (`serial_job_begin`) → Stopping (stop) → Idle (confirmed) or Unknown (unconfirmed or
failed stop). `serial_job_begin` succeeds only from Idle and returns the epoch as the job id;
`serial_job_end` requires that id and moves Active→Idle only (a CAS: ending a job never
overwrites Unknown). After an unconfirmed or failed stop, no job can begin until a later stop
is confirmed by a reset banner or the port is reconnected. That later stop is the recovery the
operator's live STOP button reaches: its Step 2 stores Stopping unconditionally, and a banner
lets the CAS move Stopping→Idle.

Every job line carries the admitted epoch: `serial_send` takes `jobEpoch`, present on
every job line, a homing job's own `M5` and `$H` included. It is absent for the console, the Home
button's `$H` and settings writes, which are not phase-gated, and for jogs, which
`admit_jog_and_write` judges itself. `serial_stream_job` requires it.
**Every job-epoch write goes through `SerialSession::admit_and_write`**: it takes `submit`,
checks admission, makes the line's single `write()` and drops `submit`; the flush (`tcdrain`)
follows outside the lock. The sites are the `serial_send` job line and
the buffered pump's Phase A (`SubmissionGate::admit_write` in `serial_pump.rs`, implemented by
`JobPermit` inside `TrustedJobPermit`, independently of the shared `job_abort` flag). `permit_precheck` before the
command-lock wait and `try_permit_begin` under `command` before the drain are
non-authoritative fast-fails that spare a refused line the drain. The stop closes admission
under the same `submit` lock, so a job line is either queued before the stop's single `0x18`
or refused with nothing written; no interleaving puts job bytes after the reset. The premise
(both handles are one tty with one output queue; a job line of at most 127 bytes is one
`write(2)` that returns on enqueue, so the stop waits at most one enqueue, bounded by the port
timeout, and never on the controller, an acknowledgement or transmission) is in the
`serial_session.rs` module doc. The stream body never clears `job_abort` (`serial_job_begin`
is its only clearer). The buffered pump publishes the reset banner it reads while a stop is in flight, as
`serial_send` does, so a STOP during a buffered job still confirms.

Refusals write nothing and are carried in the existing `Err(String)` / outcome contracts:
`refused: not-admitted: …`, and the ones that ask about homing. A machine whose `$22=0` was read on
this connection is exempt: every line passes unhomed, except a job's own `$H` in a lock. Any other
machine must have been homed since its last reset, or the line is refused as `job-not-homed`, or as
`job-homing-unread` while `$22` has not been read. Exactly `M5` always passes. Exactly `$H` passes
unhomed, but in a lock that Kerf's own reset does not explain it is refused as `job-locked`.
Native decides all of this itself (`check_homing`): the job number first, then `$22`, the home in
the current trust epoch and the lock, under the one `submit` hold that writes the line. A lock is
Kerf's own only when its banner came within 5 s of a reset Kerf sent and no other alarm is on
record.

When the drain just before a refused line read an alarm or a message, `serial_send` returns those
lines in `drained` with the refusal as the only response. A buffered job refused for its home
behind such an alarm returns `alarm: …` in place of the refusal. `connection.send()` returns a
refusal as `[<string>]`, never `error:disconnected`. `jobStream` checks it first:

| Backend answer | `endState` | `jobRunning` after | TS sends anything? |
|---|---|---|---|
| `not-admitted` (or any other `refused:` string) | `cancelled` | false | No |
| `job-not-homed`, `job-homing-unread` | `aborted` | false | The one shared stop, only while `jobRunning` is true |
| `job-locked`, to the `$H` that `homeBeforeJob` sends (its outcome is `locked`) | `alarm` | false | No |
| a refusal with an alarm in `drained` that ended the job | `alarm` | false | No, as for every alarm |

A refusal is never `complete`. Only a lost or unread home triggers a stop from TS: the job is still
Kerf's own then, and lines already taken must not run on. The buffered path defaults to
`unknown` (RF-8). `disconnect()` clears `jobRunning` at its tail, so no job-running flag
outlives the connection.

Residuals: the one line admitted just before STOP can execute before the reset arrives (beam
state unqualified); `None`-epoch writes (console, Test Fire, settings) are not phase-gated and
can land after STOP (Parking Lot: phase policy for manual writes); a future job-write site
added without `admit_and_write` would reopen the race.

**Idle-stall disconnect.** Both pumps count consecutive `<Idle…>` reports with no terminal in
between. At `DEFAULT_IDLE_STALL_TICKS` (3) they conclude the ack was lost and return a
disconnected result ("terminal lost"); `run_buffered_pump` applies it only while lines are in
flight. Separately, 60 zero-byte probe ticks (`DEFAULT_LIVENESS_TICKS`) is a dead port. In
perLine mode the failure reaches `connection.send()` as a rejection, which returns
`["error:disconnected"]`; `streamJob` marks the port disconnected, calls `emergencyStop()`
if `jobRunning` is still true, ends the session and calls `disconnect()`. The buffered path
does the same on a `disconnected:` outcome.

**Keep-awake.** `keepAwake.ts` acquires the OS sleep inhibitor on `jobRunning` false→true and
releases it on true→false.

**Connection flight recorder** (`serial_recorder.rs`). It wraps the port and keeps recent traffic
in memory. When a connection fails (a line unanswered while Idle, silence, a port error, a STOP
unconfirmed or unsent, a stuck or failed connect, disconnect or STOP, an unasked reset) it writes
a text file to `connection-records` in the app's data folder, 20 files and 20 MB at most. A write
reaches the port before anything records it, no handle waits on the recorder, and recorder faults
are caught. Sent lines that are not G-code or a plain setting are cut. Nothing leaves the
computer, and it names no cause.

### The window

**Size and place** (`window_fit.rs`). At launch the window goes back to its last size and place,
made to fit the usable screen so STOP is on it; on a screen smaller than 1000 x 600 the minimum
size is lowered. Its place is written to `window-place.txt` half a second after it stops moving.

**Closing during a job** (`window_close.rs`, `closeGuard.ts`; DECISIONS 2026-12-31). While
`jobRunning` is true native holds the window's close and `CloseQuestion.tsx` asks in a strip
below STOP's layer. Stop and Close sends one stop and closes once it reads confirmed; otherwise
the strip says so and offers Close Anyway or Stay. A second press more than 3 s after a question
that never appeared closes the window. Quit in the macOS menu (Cmd+Q) is a menu item of Kerf's own
that counts as one more press on the close button; no Mac has shown it yet. Quit from the Dock,
logging out and shutting down do not ask; only the stop at exit covers those.

**The stop at exit.** On `RunEvent::Exit` native stops the machine once if something Kerf sent
may still be going (an admitted job, an unfinished move, a console laser-on), and sends nothing
otherwise. It waits at most 8 s. That the event arrives on macOS for Quit is unproven.

### Who owns a key

The element that has focus when a key is pressed decides what the key does
(`lib/keyScope.ts`). Rows are checked in this order.

| Scope | When | What keys do |
|---|---|---|
| dialog | an `aria-modal` element is open | global shortcuts are inert; Tab stays in the dialog |
| field | INPUT, TEXTAREA, SELECT or editable text | typing. Under Preview the canvas tools hear nothing, and a field that takes no text (the Preview slider) still passes the Preview commands, unless a component already took the key |
| preview | Preview flagged open and G-code exists | New, Open, Save, Save As, Undo, Redo and the four zooms. Tab does nothing. Every other key is left to the browser |
| control | a `<button>`, or role `button` or `menuitem`, menu titles excepted | Cmd and Ctrl shortcuts, Alt+V and Tab. Never Delete, Backspace, Page Up or Page Down. Escape takes focus off and changes nothing else. Inside a `data-tab-panel` (Properties), Tab goes to the panel's next control instead, until the panel's edge |
| canvas | anything else, menu titles included | every shortcut. From a menu title, Space, Enter and the arrows are the menu bar's, and Escape closes an open menu or lets go of the title |

**A live canvas drag takes the key first**, in any scope but a dialog, on `window` in capture, so
a Preview that opens mid-drag does not get its Escape. The Stop chords pass, and Space and Enter
on a focused STOP are never taken.

**A mouse press leaves no button focused**, so whatever has focus is what the person means. The
rule: a pointer press that ends anywhere but on the button it began on never leaves a motion
button focused. It is heard as `pointerup` too, since no mouse event from a disabled control
reaches `window`.
The click listener runs in the capture phase, before the button's own handler, so a dialog it
opens remembers the page and cannot hand focus back to Home or Fire. A press that ends in no
click (slid off, right or middle button, cancelled, lost capture, button disabled while held)
lets go too. A press by keyboard or assistive technology (`detail` 0) keeps focus.
Exempt: STOP (`data-stop-variant`), menu titles (`aria-haspopup="menu"`) and buttons inside a
dialog. A menu title opened with the mouse lets go as its menu closes.

**Leaving the window** drops a button the pointer focused, and a button reached by Tab keeps
focus. A motion button (`data-motion`: Fire, FRAME, Home, the jog keys, START, and PAUSE because
it turns into RESUME) gives its focus to its `data-motion-panel`, a named group made focusable
for the purpose, and never to another button. There it counts as a control, Space and Enter do
nothing, and Tab goes on to the next control. A mouse press makes the panel unfocusable again.
STOP always keeps focus.

**Space** from a dialog, Preview or a button stops at `document`, so the canvas pan on `window`
never arms. It is never prevented, so the focused button is pressed as usual. Keyup always passes.

**The Stop chords** (Cmd+. or Ctrl+., Shift+Escape) are never prevented or stopped here, and
Shift+Escape is not the Escape that lets go of a button. On the canvas it still reaches the
Escape branch until the Stop key listener, which runs first, consumes it.

## Conventions

- GRBL only (no other firmware)
- Coordinates in mm, origin bottom-left in G-code (Y-flipped from screen)
- 6 default layers, in the order they run: Engrave, Score, Cut + 3 custom
- Layer order = G-code output order (drag to reorder)
- Dark mode only, Apple-esque design (CSS custom properties)
- TypeScript strict mode, zero ts-ignore
