---
status: active
current: "v0.8.34 RELEASED 2026-12-31: START homes first, closing and Cmd+Q ask during a job, a doubted work origin is asked about, where imports land, kerf side per layer, the crash recorder, a new sidebar. Nothing in it has run on a real machine yet. Card: docs/owner-cards/v0.8.34.md. v0.8.33 is skipped and runs no real jobs (ruling of 2026-12-31). Earlier: v0.8.33 RELEASED 2026-12-27: STOP reach and keys, reconnect, File > New, import by group, canvas, number boxes, presets and layer undo. Card: docs/owner-cards/v0.8.33.md. Earlier: v0.8.32 PUBLISHED 2026-11-27 (https://github.com/ToastedandTripping/kerf/releases/tag/v0.8.32; Lee's 2026-11-27 ruling, option A): marvin/kerf-gap (E1b, editing and shortcuts, motion trust, polish A1 and A7, TB3 power-curve presets and the publication guard) plus the Oct 22 security fold (pdfjs-dist 6.4.299, xmldom 0.8.15) and a clippy fix for Rust 1.100. Owner cards for this build: docs/owner-cards/v0.8.32.md. relay/kerf-ui-polish-a2 stays parked; the August refresh was binned (bundle in ~/marvin-backups). Earlier: v0.8.31 PUBLISHED 2026-09-27 (stop spine, fence, S1-S3, engine S0 and lead-in, evidence E1a-E5, cut-vs-screen, canvas display); release gate on the wedge lifted by Lee in the 2026-09-27 grill, and the wedge is named open in the notes. Owner cards below are now runnable on a real build. Earlier: STOP SPINE + FENCE MERGED TO MASTER. Remediation Phase 1 stop spine (batches 1.1-1.5: 0x18 immediately, pause becomes stop, status contract, job lifetime) merged as 6e1f507; the admission fence (fence-reopen, then fence-single-reset: one stop, one reset) merged to master as caa0dcc on 2026-09-24. Neither is in a released build; the owner 4-step fence hardware test in next is still owed. The laser-switch wedge (2026-09-05) remains open. The hardening-program plan file was not found anywhere on this host (searched 2026-09-25). The three gap-pass code-refresh relays are done: refresh-editing-shortcuts, the last, merged into marvin/kerf-gap on 2026-09-29 and is not yet on master or in a release. NEXT: the combined jog-safety job (kerf-safety-motion-trust, S3c+S3d), with B2+B3 in progress and then B4."
next: "The owner runs the v0.8.34 card once, on the installed build, before any real job (DECISIONS 2026-12-31). Then whatever the card finds. Development tools still carry 2 critical, 8 high and 13 moderate npm advisories; nothing that ships has one. Earlier: REMEDIATION Phase 1 (batches 1.1-1.5, the stop spine: 0x18 immediately, pause becomes stop, status contract, job lifetime) MERGED to master 2026-09-22 and CI green again (first full run since 2026-09-07; Prettier had skipped every Rust CI step since 2026-09-11). RF-15 FIXED 2026-09-24: relay kerf-fence-reopen wires 1.1's admission fence to both production send paths (plan .claude/plans/fence-wiring-1.1-reopen.md, 3 critic rounds; Ted+Razor PASS, 0 CRITICAL / 0 WARNING / 4 NOTE, 19/19 requirements covered; 842 JS / 326 Rust, 40/40 mutants killed). THEN, per Lee 2026-09-24 (\"figure out the right way to patch this and not try to design work around\"), relay kerf-fence-single-reset replaced that relay's detect-and-re-send with a submission critical section: admission check + the line's write(2) are atomic against the stop's admission close, so one stop sends one reset and a job line can no longer land after it (plan .claude/plans/fence-single-reset.md, critic r1 folded; Ted+Razor PASS after one fix pass; 836 JS / 329 Rust, M1-M9 and X2 killed). OWNER HARDWARE TEST REQUIRED for the fence (4 steps, bullet below). THEN three code-refresh relays, plans final and critic-converged, in order: refresh-cut-vs-screen (nested groups invisible but cut; SVG arcs; dropped PNG DPI; SVG export flips; flipped/rotated text cut wrong; layer reorder and reorder-undo put grouped parts on the wrong layer), refresh-canvas-display, refresh-editing-shortcuts (Ctrl+Shift+V = Flip Vertical per Lee 2026-09-22). Machine-side refresh findings RF-1..RF-16 are in the remediation PLAN.md addendum. RELEASE GATE LIFTED by Lee 2026-09-27 (grill; v0.8.31 published): the laser-switch wedge stays OPEN, is never reported fixed, and every release names it (DECISIONS amended). Pause re-arm is contained by pause-becomes-stop. Phase 2A A/B (gate D1c) deferred behind both. Batch 2.3 must be re-specified (restricted envelope → full feature set corrections). CHARTER GATES still open: (charter gate) the core loop Import, Trace, Layers, Preview, Send runs end to end on the owner's laser with no cut dying mid-job and no silent G-code error — REGRESSION reported by Lee 2026-09-24: the first-Start-of-session bug (fixed v0.8.18) is back, and disconnect/reconnect often hangs (both in the Parking Lot; need console text from a recurrence); (charter gate) the streaming and safety stack verified in CI by the GRBL simulator, which needs the simulator to model 0x9E as a toggle and the firmware's own hold-off (DECISIONS evidence correction 2026-09-05); (charter gate) the hardening program's phases shipped and the owner hardware test card passing on a release build."
owner_cards: |-
  • V0.8.34 CARD (2026-12-31): OWNER HARDWARE AND DESKTOP TEST REQUIRED on v0.8.34, the one laser check for everything since v0.8.32. Start with "Get ready" and step 1, with the laser module off. Card: docs/owner-cards/v0.8.34.md. Release notes: docs/release-notes-v0.8.34.md.
  • V0.8.33 CARD (2026-12-27; superseded 2026-12-31: v0.8.33 is skipped and the check is done once, on v0.8.34): OWNER HARDWARE AND DESKTOP TEST REQUIRED on v0.8.33 (STOP reach, keys, answer and first click, reconnect, File > New, import by group, canvas, rulers, number boxes, presets, undo of layer edits). One card, ten steps to do first and the rest when there is a moment, laser module off or test layers at power 0 until the one cut: docs/owner-cards/v0.8.33.md. Release notes: docs/release-notes-v0.8.33.md.
  • RF-15 FENCE WIRING (relay kerf-fence-reopen, 2026-09-24) — OWNER HARDWARE TEST REQUIRED (the browser dev server cannot reach invoke, and no in-app scripted port exists). Falcon connected, default per-line mode; evidence is status-only, never whether the beam went dark. (1) Stop mid-frame: Frame a design, press STOP halfway. The head stops; the console shows "Emergency stop initiated", "STOP: 0x18 sent" and a reset line, then "Frame cancelled" or the "no longer accepting this job's lines" message; NO "Disconnected", and the machine still shows connected. (2) Frame again: press FRAME straight away; it runs to the end and logs "Frame complete" (a new job is admitted after a confirmed stop). (3) Full job: run a short low-power job on scrap to completion with normal precautions; expect "Job complete" (no false refusal cuts a real job short). (4) Idle commands: while idle, type `$$` in the console, jog once and home once; all three work. Buffered mode is not owner-tested here (behind gate D1c); the write-versus-STOP ordering cannot be triggered by hand, so Rust O1 (per-line), O2 (buffered) and O4 (stop first) are its only evidence (O3, the `$32=1` bracket, was retired by kerf-safety-s1b: the buffered start no longer writes `$32=1`) (relay kerf-fence-single-reset removed the in-flight re-send; one stop, one reset).
  • CANVAS DISPLAY IMAGE CHECK (relay kerf-refresh-canvas-display, 2026-09-25): OWNER DESKTOP TEST REQUIRED. The Tauri file dialog and the WebKit webview are unreachable from the browser (Razor N5: the decode path was exercised only in Chromium). In the built app: (1) save a project containing several images, quit, relaunch, and open it via File → Open; (2) force-quit with unsaved image work, relaunch, and choose Restore. Pass line: images from an opened file appear, none stay blank, and none show the crossed box.
  • MATERIAL-TEST CARD BURN (relay kerf-safety-s2, 2026-09-25): OWNER HARDWARE TEST REQUIRED. Evidence is the card itself, since status reports cannot show the beam is dark. (1) Material Test at M4, cut, labels on, border on: look for any dot or pit at a cell start or a label start (there should be none). Cells and labels should still burn, and the border should still cut through. Under M4 the border's corners get less energy than before. (2) Razor N1 on S2: one M3 Quick Cut card, again looking for dots at label starts. Some label G1 moves are shorter than one motor step, and under M3 those may hold a lit beam on a stationary head. That class predates S2 and is parked with the M3 presets.
  • ENGINE MODE-LINE S0 CARD (relay kerf-safety-engine-arm, 2026-09-26): OWNER HARDWARE TEST REQUIRED, witness-card evidence under DECISIONS 2026-09-10 as amended 2026-09-25; Lee runs every step with fire precautions. See `### Owner card: kerf-safety-engine-arm (2026-09-26)` below the Parking Lot for steps 1-7 verbatim (release-build G-code check; a control dot; M3 and M4 pieces looking for dots at square start, dash starts and fill scan ends; step 5 Fill+Line, where 5b under M3 is an observation only; optional before/after; an M3 through-cut).
  • ENGINE LEAD-IN CARD (relay kerf-safety-engine-leadin, 2026-09-26): OWNER HARDWARE TEST REQUIRED, witness-card evidence; Lee runs every step with fire precautions. Steps 1-7 verbatim under `### Owner card: kerf-safety-engine-leadin (2026-09-26)` below the Parking Lot. WORKAROUND UNTIL THE GEOMETRY PROGRAM: use lead-in and lead-out on outer cuts only; on a hole (an inner cut) both burn into the finished part, a straight stub or a diagonal chord when overcut is also set.
  • E1B GENERATE CHECK (relay kerf-evidence-e1b, 2026-09-27): OWNER RELEASE-BUILD CHECK, no laser needed. In the Tauri app, set a layer to Fill+Line, draw a rectangle and press Generate. The console must show "G-code generated: …", not a failure. This confirms the new partition check and the unknown-mode error leave the normal path alone in the real IPC build. The error paths themselves are covered by tests at the command function (T8, T9); nobody hand-edits a project file to see them.
  • EDITING AND SHORTCUTS DESKTOP CHECK (relay kerf-refresh-editing-shortcuts, 2026-09-29): OWNER DESKTOP TEST REQUIRED, no laser needed. The Tauri file dialog and the recovery file cannot be reached from the browser. In the built app: (1) File > Import Image..., pick any PNG, press Ctrl+Z (the image disappears), then Ctrl+Y (it returns at the same size and position). (2) Import a PDF with vector paths through File > Import (or drop it on the window), choose the vector option, then Ctrl+Z: every imported path goes in one step, and Ctrl+Y brings them all back. (3) Force a recovery prompt (quit the app with unsaved changes by closing the terminal or killing the process, then relaunch): the prompt opens with Restore focused, and pressing Enter restores rather than discards. (4) On a Mac only: Option+V should Paste in Place (unverified; see the Parking Lot).
  • JOG AND POSITION LASER CARD (relay kerf-safety-s3, 2026-09-26): OWNER HARDWARE TEST REQUIRED, laser isolated for every motion check. Run steps 1, 2 and 6 AFTER homing ($H) in the session (Razor W1: the envelope trusts that machine position 0 is the bed corner, and connect resets it wherever the head is). Step 6 is the watch-it-move Position Laser check on an origin-top machine, before any burn. Steps verbatim: `### Owner card: kerf-safety-s3 (2026-09-26)` below the Parking Lot.
  • JOG TRUST CARD (relay kerf-safety-motion-trust, 2026-10-02): OWNER HARDWARE TEST REQUIRED, laser power isolated, every motion is Home or a 1 mm relative move at F100. It qualifies the observation barrier (OBSERVE_QUIESCE_MS=150) on this controller and sets $1=255 first. Steps verbatim under `### Owner card: kerf-safety-motion-trust (2026-10-02)` below the Parking Lot. It supersedes the S3 card's jog-trust steps; the S3 card's bed and Position Laser steps stand.
  • COMPREHENSIVE REMEDIATION — ✅ COMPLETE, v0.8.25 (2026-08-06). 6-phase, 10-relay program: P1 safety hardening (shared jobStream, pause 0x9E, e-stop, disconnect), P2 cut correctness (9 Rust + 7 TS fixes), P3 data integrity (atomic save, PDF import, isDirty), P4 UI correctness (shortcuts, dialogs, geometry), P5 engine robustness (limits, error propagation), P6 CI hardening. 922 tests (709 TS + 213 Rust). Plan: `.claude/plans/kerf-comprehensive-remediation.md`.
  • v0.8.26 RELEASE (pending tag) — ships the v0.8.25 remediation (never built due to CI breaks) + CI fixes (lint, prettier) + limits.rs wiring relay (image_gcode_gen + tracer allocator-abort guards, mask_fill twin check; 216 Rust tests). Laser confirmed back 2026-08-27.
  • OWNER HARDWARE TEST (v0.8.26) — pause/resume 0x9E check, disconnect safety, rotated compound fill, ellipse on Engrave, save round-trip, shortcuts Ctrl+Shift+C/A. USE docs/test-card.md.
  • PHASE 2A — ✅ IMPLEMENTED AND REVIEWED (2026-08-29, relay kerf-phase-2a-streaming, Ted+Razor PASS). Character-counting buffered streaming pump: `run_buffered_pump` (serial_pump.rs, 127B RX budget, FIFO ack attribution, pause/liveness/idle-stall detection), `serial_stream_job` Tauri command (Channel API, $32=1 hard-gate, cooperative abort), TS `streamJobBuffered` + mode dispatch (localStorage `streamingMode`, default `perLine`). Safety volley on error/cancel. All three DECISIONS.md pins verified (abort order, $32=1 gate, perLine default). 231 Rust tests (15 new: 9 unit + 4 sim integration + 2 existing), 721 TS tests (12 new). Ships behind opt-in toggle; owner hardware A/B test (session #1, ~30-45min) is the gate before buffered becomes the default. Plan: `~/.claude/plans/prancy-fluttering-wave.md`. Phase 2B (recovery UX) follows.
  • SVG PATH-COORDINATE DRIFT — CLOSED until it recurs (Lee, 2026-09-27 grill); save the file that shows it and reopen.
  • WS5 ENGRAVE-EVENNESS — ✅ OWNER-CONFIRMED (2026-06-25): M4 engrave came out much cleaner.
  • WS6 INTERRUPT-RECOVERY — Core idle-stall detection DONE. Remainder (stall-recovery UI, clean-abort/drain UX, threshold setting) is scheduled as program Phase 2B.
  • ENGRAVE EFFICIENCY RELAY B — ✅ COMPLETE (2026-09-19, relay engrave-efficiency-b, Ted+Razor PASS_WITH_WARNINGS, W1 fixed). Acceleration-safe rapid gap traversal: eligible blank gaps between engraved runs split into three segments (G1 S0 decel ramp, G0 S0 rapid center, G1 S0 accel ramp) instead of continuous G1 S0 at engraving speed. Gated on 10% modeled time savings and conservative kinematics (d = max(overscan, 1.2v²/2a, 0.5mm)). ScanMotion metadata (min($120,$121) acceleration, min($110,$111) rapid rate) flows through both IPC paths (vector CutLayer + image ImageEngraveRequest). Backward compatible: absent/invalid metadata produces identical G-code. 251 Rust (5 new) + 764 JS (2 new) tests. Plan: `.claude/plans/engrave-efficiency.md`. Relay A (compression, modal hoist, overscan floor, layer warning) merged in prior session.
  • CARRY-OVERS — Fill Phase C winding hygiene + offsetFill/Clipper2 decision → program Phase 4; v0.9 Camera & Rotary parked behind gate D4 (hardware unconfirmed).
testing: null
pinned: true
shipped:
  - date: 2026-12-31
    item: "v0.8.34 released (owner card owed). It holds every entry below dated 2026-12-31; where one says it is not in a release, this release is the one that carries it."
  - date: 2026-12-31
    item: "Implemented (owner check owed): START homes the machine first (relays kerf-own-home-first, kerf-own-native-facts, kerf-own-home-doors and kerf-own-native-gate, joined in c47dd86). START, FRAME and the Material Test's Send and Frame send laser off, home, and run only after a fresh report says homed and the same check passes again. Native refuses a job line from a machine that homes and has not been homed, and STOP ends a homing. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): the work origin is judged and remembered (relays kerf-w1-work-origin, kerf-own-origin-memory and kerf-own-origin-question). START, FRAME and the Material Test judge a job from the origin the machine reports. When a reset may have cleared an origin, or it was set before homing, all four refuse and the Machine panel offers Set It Again or Use the Bed Corner. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): closing during a job asks first (relay kerf-own-close-guard). Stop and Close sends one stop and closes once it is confirmed, and Kerf's exit stops the machine once if something it sent may still be going. Quit from the macOS menu asks the same question (relay kerf-own-quit-menu); that is unproven on a Mac until step 9 of the card. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): the machine side says what is true (relays kerf-w1-job-end, kerf-w1-power-units, kerf-w1-machine-panel, kerf-w1-open-project, kerf-w1j-machine, kerf-status-a8 and kerf-own-settings-quiet). A job that ends in an alarm, a stop or a lost link says so, and no line about how a job ended claims the laser is off. A missing power scale holds START. Machine Settings sends nothing during a job. Fire and Home wait while the head moves. A file that changes the bed or origin asks for the bed to be confirmed, and the status bar takes the machine state's colour. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): the burn matches what was asked (relays kerf-turned-tint, kerf-w1-group-power, kerf-w1-picture-burn, kerf-w1-material-test, kerf-own-material-like-cut, kerf-own-kerf-side and kerf-w1-whole-job-tests). Turned, angled and curved fills burn inside their outline. A group's Power Scale reaches the laser, so a saved project that has one now burns lower. A darkened or inverted picture leaves its removed background alone. The Material Test cuts the way the Cut layer cuts and FRAME traces its border. Each Line layer says Outside, Inside or Off for its kerf, in full width. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): imports land where they should (relays kerf-w1-svg-place, kerf-w1-dxf-curves, kerf-w1-pdf, kerf-w1-picture-window, kerf-w1-old-presets, kerf-w1j-imports, kerf-own-import-place and kerf-own-place-pictures). SVG drawings keep their own place and size, DXF curves and blocks come in, PDF pages come in whole, and each dropped file gets its own window. A page the size of the bed lands as drawn and anything else is centred, with the other choice offered. A preset file with speeds 60 times out asks before it adds anything. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): panels, canvas and keys (relays kerf-w1-arrange, kerf-w1-canvas-keys, kerf-w1-menus, kerf-w1-layer-panel, kerf-w1-qr-nest, kerf-w1-window, kerf-w1-freeze, kerf-w1j-panels, kerf-access-first, kerf-trace-b1, kerf-own-trackpad, kerf-own-leftovers and kerf-ownj-windows). Flip, Ungroup, Rotate and arrays treat a design as one piece. Two fingers move the view and a pinch zooms. The window stays on the screen and remembers its size. PAUSE and RESUME act once per press. A traced picture is said to burn too. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): kept work, evidence and a sound (relays kerf-own-dont-save, kerf-recorder-r1 and kerf-own-sound-priority). Work dropped with Don't Save is kept a week and not offered at launch. A failed connection writes a record to a file on this computer. A job or material test ends with one of two sounds, and the Priority box is gone from Properties. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): papaparse 5.7.2 (relay kerf-csv-library), for GHSA-2m3w-6mh6-8j3w, so a crafted CSV can no longer hang Kerf. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): the alarm box and Set Origin say what holds (relay kerf-ownj-machine, merge 3b08cff). The alarm box gives a cause only when Kerf knows it, and one way out. Set Origin waits for a home on a machine that homes, as Set It Again does. The work origin box keeps its buttons in place. A homing that failed says to press Home. Not in a release."
  - date: 2026-12-31
    item: "Implemented (owner check owed): the sidebar (relays kerf-ui-polish-a2 and kerf-ui-polish-a2b). Properties is grouped, with stroke and opacity under Appearance (not in the G-code), and Tab reaches every control in it. Materials has one header and keeps a waiting import question while it is closed. The question is scrolled into view each time Materials is opened while it waits, and says how many presets wait. Saved presets show their own name. The toolbar icons are one family. A minus can be typed in Properties. Not in a release."
  - date: 2026-12-27
    item: "v0.8.33 released (owner card owed). It holds every entry below dated 2026-12-26 and 2026-12-27; where one says it is not in a release, this release is the one that carries it."
  - date: 2026-12-27
    item: "Implemented (owner check owed): the preset picked is the one applied, and layer edits undo (relay kerf-preset-pick, commits 851c12d to 01d0f25, joining the session branch). Presets are told apart by id, not name: before, picking the second of two with one name applied the first. The menu shows a preset only while the layer holds its settings, else Custom. Each layer edit is its own undo step, and one slider drag or held arrow key is one step: before, Cmd+Z after a layer change removed the last thing drawn. Not in a release. Card: docs/owner-cards/v0.8.33.md steps 28 to 32."
  - date: 2026-12-27
    item: "Implemented (owner check owed): number boxes keep what is typed (relay kerf-layers-first, merge b0b7c4c). In the layer panel and strip a number is stored once, on Enter, on leaving the box or on a press elsewhere. Before, every key was limited as it was typed: 3 passes became 13, an interval of 0.08 became about 0.01 and a kerf of -0.08 became +0.08. Speed and Passes under 1 and an interval of zero or less are refused. When an entry was thrown away, the START press that follows is held once and names the number still stored. A recording pins that unedited projects send the same requests. On the session branch, not in a release. Card: the set-up of the cut before step 9, and steps 20, 26 and 27."
  - date: 2026-12-27
    item: "Implemented (owner check owed): a double click presses only what it began on (relay kerf-double-click, merge fed4b31). The second click of a double click that closes a window no longer presses what was behind it. STOP is never judged. On the session branch, not in a release. Card: step 19."
  - date: 2026-12-27
    item: "Implemented (owner check owed): one click on STOP from behind another app (relay kerf-stop-first-click, merge 03d4241). On macOS the click that brings Kerf forward now reaches the page (acceptFirstMouse), and a guard ignores it on everything except STOP and PAUSE while it reads PAUSE. A quick double or triple click from behind is ignored to its end. The Position tool moves the head when the click is completed, not on the press. Only the Mac can prove it: until step 4 passes, do not claim that one click always stops. On the session branch, not in a release. Card: docs/owner-cards/v0.8.33.md steps 4, 13 to 18 and 42 to 45."
  - date: 2026-12-27
    item: "Implemented (owner check owed): rulers and flat shapes (relay kerf-canvas-after, merge 8c29e10). Both rulers start at the bed's corner; before, every reading was off by the ruler's own 24 px, about 6 mm at normal zoom. A rectangle or ellipse drawn with no width or no height is dropped; before, it would still have been cut. The canvas uses the one Stop key rule, the shortcut sheet lists the two drag keys, and a tied swipe keeps counting. Not in a release. Card: docs/owner-cards/v0.8.33.md steps 35 and 36."
  - date: 2026-12-27
    item: "Implemented (owner check owed): STOP tests joined with the import windows (relay kerf-joined-tests, tests only, merge 421a94e). The SVG, image and PDF import windows close when the machine gets busy, so the STOP tests now require the window gone and exactly one stop from the click and from both keys. No app code changed. On the session branch, not in a release."
  - date: 2026-12-27
    item: "Implemented (owner check owed): import polish (relay kerf-import-polish, merge 05ddd85). The view fits everything after an import. The import picture draws clipped shapes whole, leaves out what Kerf leaves out, and draws a DXF in its rows' colours. A row that waits for a choice has an amber edge and the window says why. A damaged or empty file shows no blank sheet. Starting layers, sizes and positions are unchanged. On the session branch, not in a release. Card: docs/owner-cards/v0.8.33.md steps 8 and 33."
  - date: 2026-12-27
    item: "Implemented (owner check owed): layer colours on the canvas (relay kerf-layer-colours, merge 01b7d0f). Shapes and text are drawn in their layer's colour, with a light fill where the generator will burn solid and none where that cannot be drawn truthfully. Outlines stay 1.5 px at every zoom, the selection is white, and above 20 selected shapes only one box is drawn. Display only: the file's colours, SVG export and what the engine is sent are unchanged. On the session branch, not in a release. Card: steps 33, 41 and 50."
  - date: 2026-12-27
    item: "Implemented (owner check owed): canvas moves (relay kerf-canvas-moves, merge 228c63d). Artwork moves only while a button is held and has travelled 4 screen px. A drag ends where it is released, even outside the canvas, and Escape puts it back. Guides pull from 6 screen px and never more than 2 mm, Cmd or Ctrl turns them off, and there are none while the grid is on. Ctrl+click on macOS starts nothing, and a sideways swipe no longer zooms. A recorded baseline pins what the canvas sends to the generators. On the session branch, not in a release. Card: steps 37 to 40."
  - date: 2026-12-27
    item: "Implemented (owner check owed): import by group (relay kerf-import-first, merge d17009a). SVG and DXF go through one window with a row per group, its starting layer, the drawing's size and a line saying what will burn solid. An SVG or DXF group named exactly cut may start on Cut, outlines only; other outlines start on Score and nothing guessed starts on a cut. POLYLINE is read. No import window opens or stays open while the machine is busy. On the session branch, not in a release. Card: steps 8 and 34."
  - date: 2026-12-27
    item: "Implemented (owner check owed): one click on STOP under every Kerf window (relay kerf-stop-reachability-b3, merge a869909). STOP and its answer sit above every overlay Kerf draws. The answer is worded as confirmed or not confirmed and never says the beam is off. The job bar is one height in every state, START, FRAME and RESUME ignore a press that began before they were available, and the crash screen's STOP is larger. On the session branch, not in a release. Card: steps 3 and 11."
  - date: 2026-12-26
    item: "Implemented (owner check owed): File > New keeps the machine's setup (relay kerf-files-first, merge 9f72523). New keeps the bed, start corner, origin and the person's own presets, and no longer multiplies default layer and preset speeds by 60, a fault in every release from v0.8.6 to v0.8.32. Opening a file with a speed above 36000 mm/min warns and changes nothing. The Welcome Guide opens in place, only while disconnected, and console text can be copied. On the session branch, not in a release. Card: steps 7, 23 to 25 and 46 to 49."
  - date: 2026-12-26
    item: "Implemented (owner check owed): STOP wiring and reconnect (relay kerf-stop-reachability-b1b, merge ed794dd). Every command that can write to the machine goes through one ledger, and a stop's outcome is tracked per connection. An old disconnect can no longer close a newer connection: a connect waits up to 10 s for the last one to close and says so if it does not. Disconnect resets the controller once when Kerf's own record says output may be on. On the session branch, not in a release. Card: steps 6, 21 and 22."
  - date: 2026-12-26
    item: "Implemented (owner check owed): stop outcome core and activity ledger (relay kerf-stop-reachability-b1a, merge cdc48f4). The rules for when a stop may read as confirmed, and the record of what is in flight and whether Kerf last commanded the laser off. Every rule only withholds the word Stopped. Nothing called it until the wiring batch. On the session branch, not in a release. Card: steps 3 and 5."
  - date: 2026-12-26
    item: "Implemented (owner check owed): the STOP keys and a STOP on the crash screen (relay kerf-stop-reachability-b2, merge 678397b). Ctrl+. (Cmd+. on macOS) and Shift+Esc run the same stop as the button, from any window or text field, and keep working after a crash of the screen. On the session branch, not in a release. Card: steps 5 and 12; the crash screen cannot be tested by hand."
  - date: 2026-11-27
    item: "Release v0.8.32 (tag e036cbb, Build + CI green, macOS arm64/x64 + Linux AppImage/deb). Carries marvin/kerf-gap since v0.8.31: E1b, editing and shortcuts, motion trust, UI polish A1 and A7, TB3 (S-Curve and Posterize no longer burn a negative; stale G-code is marked out of date). Security fold 2baac02: pdfjs-dist 5.7.284 to 6.4.299 (GHSA-hq66-cqwq-w95j) and @xmldom/xmldom 0.8.15; npm audit --omit=dev 0. Razor PASS_WITH_WARNINGS (W1: pdfjs 6 needs Iterator at load; Mac PDF import is on the owner card). A real-pdfjs A/B in Chromium matched v5 exactly. The first tag build failed on clippy::byte_char_slices (CI stable moved to 1.100); fixed in e036cbb and the unreleased tag moved. Notes name the wedge open and make no beam-dark claim. Owner cards: docs/owner-cards/v0.8.32.md. Dev-only npm highs (8) remain, unshipped."
  - date: 2026-10-05
    item: "UI polish A7: job bar presentation (relay kerf-ui-polish-a7, Standard, 1 batch; implementation merged to the session branch marvin/kerf-gap, not master). Presentation only, 5 files; every handler, gate, disabled/onClick/title expression, the PAUSE label, the timer and the progress arithmetic are byte-identical (mechanically compared). STOP is dimmed only when disconnected (before, it was 48px at 0.4 opacity while enabled); connected and idle it is a full-strength red outline; in run, hold, door, alarm or stale it is the large solid button and the dominant control, never clipped (192 live fit cases, 6 fonts, both viewports). START and FRAME refusal reasons show as a visible line; progress reads elapsed, time left and percent, and its fill is grey when stale, red in alarm, amber in hold and door; a door line; a Not in the G-code caption names output-off and hidden layers that hold objects; new pure src/lib/layerContents.ts for A6. Razor WARNING (STOP clipped mid-job) fixed, re-check PASS twice; behavioural CONCERNS and Jen CONCERNS (no regressions; four fixed in A7, four parked). OWNER DESKTOP CHECK, no new burn: on the release build, connected and idle, STOP is the red outline; during the fence card step 3 job on scrap it is the large solid button and nothing on the bar is cut off, including FRAME and RESUME in hold on the system font."
  - date: 2026-10-05
    item: "UI polish TB3, CORRECTNESS: power-curve presets and the G-code publication guard (relay kerf-power-curve-presets, Standard, 2 batches; implementation merged to the session branch marvin/kerf-gap; owner card pending; not physically qualified). tb3-guard: generation takes a ticket of the twelve inputs it reads plus a store-held project epoch and sequence; publishGeneration discards cross-project and superseded results and publishes the rest stale when an input changed; one store subscription stales a published result on any later input change (accel, feed rate and laser mode raised nothing before). tb3: S-Curve and Posterize mirrored to Linear's direction, the editor draws on open, the Linear reference line falls, presets expose aria-pressed; native tests pin the LUT (N1), a spatial power map against an independent oracle (N2) and legacy goldens captured at base (N3); saved curves are never rewritten. Razor PASS on both batches and both fix re-checks; behavioural PASS; Jen CONCERNS (no regressions; two folded, two to A4). Release note (owed by the release session): \"Fixed: the S-Curve and Posterize power-curve presets were inverted, so they burned an image as its negative. Layers that already used them keep their old curve until you change it: open the layer's power curve, pick the preset, press Apply, then save the project. Also fixed: a G-code result that finished generating after you changed the design or the machine settings was shown as up to date; it is now marked out of date, so START asks you to generate again. A result that finishes after you open or start a different project is now thrown away instead of appearing in the new one.\" Owner card: see ### Owner card: kerf-power-curve-presets (2026-10-05). OWNER DESKTOP TEST also owed: in the Tauri app, press Generate, change a layer setting before it finishes, and confirm the result shows Regenerate and START refuses."
  - date: 2026-10-04
    item: "UI polish A1: design tokens, global CSS and contrast evidence (relay kerf-ui-polish-a1, Standard, 1 batch; implementation merged to the session branch marvin/kerf-gap, not master). Presentation only, 3 files: src/index.css (the principle-1 token table with one blue per Lee's 2026-10-02 rulings, the paper preview token #f4f1ea, the type scale, IBM Plex Mono, a focus ring, 16px drawn checkboxes and radios, color-scheme dark), src/lib/__tests__/tokenContrast.test.ts (every token pair against WCAG AA, mutation-verified) and scripts/ui-audit/contrast-walk.js (an in-page walker, never bundled). Failing idle text contrast fell from 57 to 21 of 109 nodes; every remaining miss is a literal owned by a named later batch. Razor PASS (0/0/7) and re-check PASS after Jen's fix pass (C1-C3); behavioural CONCERNS and Jen CONCERNS, none caused by A1. OWNER DESKTOP CHECK, no laser: in the built app on Linux, an unchecked checkbox is a dark box, not a white square, and the port dropdown is readable; on macOS, monospace text uses SF Mono."
  - date: 2026-10-02
    item: "Safety: motion trust owned natively (relay kerf-safety-motion-trust, Architectural, 3 batches; the combined S3c+S3d job Lee chose on 2026-09-29, 'Hold for full fix'). A jog is admitted and written by the Rust serial layer, inside the same submit critical section the stop uses to close admission. It is admitted only when all of these hold: the machine was homed in the current trust epoch (an exact $H with a terminal ok); there is a current post-motion observation (quiesce 150 ms, drain, complete any partial line, probe ?, take the first frame: literal Idle with a finite MPos); units are mm ($13=0 read back on this connection); no other motion is pending; and the call carries the current native connection id. Every banner, alarm, <Alarm> frame, reset byte, STOP, reconnect, frame-affecting settings write, $RST or motion I/O error revokes trust, and a status frame that contradicts the observation ends it. serial_connect returns {banner, connId}; every serial call carries conn, and a result or rejection from an old connection is discarded before TS processes it. Malformed outbound commands (an embedded newline, CR, control byte, ? or non-ASCII) are refused with zero bytes written, and the buffered pump refuses a malformed job before its first write. TS reads trust only from native snapshots (trustHomed, trustUnitsMm, motionPending, trustObserved, basisSeq, basisPosition): the clip uses the observation position, reply lines no longer write position, machineHomed is a read-only alias, and settingsGeneration bumps on disconnect. The Machine panel shows one plain reason per blocked jog (Home first after connect or STOP), a hold note after 5 s naming the cause (command, stale status, position, state), and a 2 s flash of the click's own refusal. Both Home keys are off when disconnected or during a job and stay live in Alarm. Review: Razor per batch (B1 WARNING tests-only, fixed; B2+B3 W2 contradicting frames fixed, W1 decided as the $1=255 operating constraint; B4 WARNING console-cap flash, fixed and then superseded by outcome-based reporting); the behavioural evaluation used a mocked controller (CONCERNS, two fixed, two to Jen); Jen Stage 3 fidelity complete with 5 CONCERNs, all applied. 473 Rust, 1253 vitest, batteries all killed. OWNER HARDWARE CARD in next, with the barrier qualified at step 4. Frame correctness stays S3e (DECISIONS 2026-09-29: no refusal before then)."
  - date: 2026-09-29
    item: "Refresh: editing and shortcuts (relay kerf-refresh-editing-shortcuts, Complex, 2 batches). One edit-command module (src/lib/editCommands.ts) now backs the menu, the command palette and the keyboard, and paste deep-clones with fresh ids at every depth (no more duplicate ids inside pasted groups). Keyboard Delete undo puts objects back at their original stacking positions. Ctrl+Shift+V is Flip Vertical, with no copy (Lee 2026-09-22); Alt+V is Paste in Place. Help > Keyboard Shortcuts opens the sheet. Palette tool commands go through the same tool switch as the toolbar (node edit auto-enters, measure resets), and the palette gains Measure and Pan. S toggles snap; ] and [ rotate 90 degrees, one undo step each. Global shortcuts are inert while any modal is open (the DOM aria-modal guard), and every modal now holds keyboard focus: focus moves in on open, Tab wraps, and focus is restored on close only when it has not moved on to a newer dialog; a central Tab fallback in the guard covers the two frozen dialogs. Image and PDF-vector imports are one undo step each. The layer strip Speed goes through clampSpeed. NAMED BEHAVIOUR CHANGES: (1) Escape with the ? sheet open (or the palette, when its input is not focused) now only closes it; before, it also deselected and switched to Select. (2) While onboarding or the recovery prompt is up, every global shortcut is inert. (3) Opening any dialog moves keyboard focus into it; the recovery prompt opens on Restore and onboarding opens on Next, never on the destructive or dismissing button. Review: Razor batch 1 WARNING fixed and re-checked closed; batch 2 WARNING fixed and closed. The Stage 2.8 behavioural evaluation (independent, real Chrome) FAILED F7 on a focus leak that F7 itself exposed: ten modals had no focus trap, and Tab plus an arrow changed a layer power behind the open sheet. It was fixed across four commits, a Razor re-check found two follow-on focus warnings, and both were fixed and closed with a Chrome re-drive. Jen Stage 3: CONCERNS (2), full fidelity to the Stage 0.7 spec and no ruling violated; both concerns (the sheet's frame focus ring, and Auto-Nest's initial focus on a ring-less slider) were fixed in this relay. vitest 1188 across 70 files, tsc/lint/format clean. OWNER DESKTOP TESTS in next. Deferrals: Parking Lot."
  - date: 2026-09-27
    item: "Evidence E1b: relay kerf-evidence-e1b (Standard, 5 files under src-tauri). Razor PASS: 0 CRITICAL, 0 WARNING, 6 NOTE; 29/29 requirements covered. The Rust generator no longer returns a program that silently omits an object. An unknown layer mode is an Err naming the mode and the object, and so is an unknown object type with no paths. The fill-before-line partition moved into a real function, order_objects, which the tests now exercise instead of a test-local copy; a mixed layer holding an object in neither pass is an Err instead of a traceless drop. Goldens regenerate only on KERF_UPDATE_GOLDEN=1: there is one reader, pinned by a source-scan test (=0, empty or true now compare). New golden 16 is the sharp Fill+Line rectangle as E1a lowers it, with independent checks that the moves match the program and every burn lands inside the rectangle at 0 and 30 degrees. Goldens 01-15 are byte-identical. 371 Rust; battery 10/10 killed (2 controls). OWNER: a release-build Generate check in next. The degenerate-geometry skips stay parked (Parking Lot)."
  - date: 2026-09-27
    item: "Release v0.8.31 (tag 7756b62, CI Build + CI green, macOS arm64/x64 + Linux AppImage/deb). Carries everything merged since v0.8.30: the stop spine and the single-reset fence, S1, S1b, S2, S3, engine-arm and engine-leadin, E1a, E2, E3, E5, cut-vs-screen, and canvas display. Lee chose to publish over a private test build and lifted the wedge release gate (DECISIONS amended 2026-09-27). The notes name the wedge as open, say Pause stops the job, and say the beam cannot be confirmed dark. Gate at tag: 1133 JS, 360 Rust, tsc, prettier, clippy and fmt clean, lint 0 errors. NOTHING in it has run on the owner's machine: the owner cards in next are the first hardware contact."
  - date: 2026-09-26
    item: "Safety engine lead-in: relay kerf-safety-engine-leadin (Standard, 3 files). Razor PASS after one tests-only fix pass: 0 CRITICAL; W1 (the four moved_to updates were untested) closed by T-L6/T-L7. A fuzz of 1500 random programs (~506k burning G1s) found 0 invariant violations. Every line path now starts with a G0 to its entry point and then a mode line, whatever the lead-in or first-segment length. Every burning vector G1 goes through one writer that refuses a move under one motor step (0.0125 mm per axis, as written, measured against the last written position so skips cannot accumulate). A mask fill now ends with M5. This closes the pre-existing stray burn line (lead-in plus a pill shape after a mask fill; the not-cut case) and the stationary cut-power dwell at rounded-rectangle corners. Golden 04 gained exactly one M5; the other 15 are byte-identical. 360 Rust; battery 27/27 killed. Raster and TypeScript emitters are not yet covered (Parking Lot). OWNER: card steps in next. Use lead-in and lead-out on outer cuts only; on a hole both burn into the part."
  - date: 2026-09-26
    item: "Safety S3: relay kerf-safety-s3 (Standard, 14 files under waiver). Razor WARNING, 0 CRITICAL: W1 and W2 are pre-existing threat-model gaps, queued as S3c 'motion trust'. The fix pass closed a NaN fail-open. Jen CONCERNS were applied on safety-visibility grounds: refusals now visible on screen, #999 contrast, offset copy. Battery 40/40 killed, plus 4 Jen-pass mutants and the 3 UI mutants re-killed at the final tree. Jogs are clipped to the bed and refused until the bed is confirmed (kerf-f1), and a confirmation is remembered per machine (port plus $3/$23/$100/$101/$130/$131). One jog at a time. A jog needs a fresh, idle, machine-frame position, and is refused during a job. A stale status shows 'Stale' in grey and never green; a new connection starts stale (Jen C3 on S1). The material test mirrors Y on origin-top machines. Position Laser uses the machine frame (moved from S5, coordinator option c). Set Origin records WCO=MPos only from a fresh machine position, else the offset is unknown and jogTo refuses. G21 on every $J=. 1070 JS. The origin-top Y mapping for Position Laser (`-y`) is unverified on hardware. The first real Position Laser on an origin-top machine is a watch-it-move test, laser isolated, before any burn. S1's must-ship-with-S3 condition is met by this relay."
  - date: 2026-09-26
    item: "Safety engine-arm: relay kerf-safety-engine-arm (Complex by file count, one batch under waiver: 2 code files and 15 regenerated goldens). Razor WARNING: 0 CRITICAL, 2 WARNING (both pre-existing engine defects, queued as the next relay), 5 NOTE; the fix pass was comment-only. Every M3/M4 mode line the Rust engine emits now carries S0, and positive S rides only on G1 words that carry X or Y. The classifier proved the 15 goldens changed only 63 mode lines to S0 (166 across the 24-program matrix), with 0 rejects and no G1 gaining or losing S. 353 Rust; battery 16/16 killed. On stock GRBL 1.1 the old mode line lit a stationary beam only on M3 fill scan lines with overscan; the owner's vendor fork is unqualified. After a fill, the perimeter cut on the same layer now starts from a brief stop; under constant power (M3) its start corner will show more burn than before. OWNER: card steps in next."
  - date: 2026-09-25
    item: "Canvas display: relay kerf-refresh-canvas-display (Standard, 15 files). Razor: 0 CRITICAL, 1 WARNING + 6 NOTE. W1 (the Viewport half had no regression tests) was fixed with tests only; the re-check's RW1 (the camera mutant was not equivalent) was fixed with Razor's test. N2 fix: a throwing Texture.from marks the image failed. Battery 15/15 killed. F1: the bed, grid and existing objects draw on the first paint. F2: the rulers survive a grid toggle. F3: rotated text and images draw in place, and 0° un-rotates. F4: a flipped image stays flipped when moved, and template text carries its frame. F5: images appear once decoded; a failed image shows a crossed-box placeholder (textureCache.ts). F6: handle, rotate-circle, pen-close and node hit sizes are screen pixels at every zoom. F7: the node editor respects rotation. New renderHelpers.ts and textureCache.ts. 994 JS. Behavioral PASS (F1-F7 live; the session branch fails F1/F6). Jen PASS with 2 pre-existing CONCERNs. OWNER: the desktop file-open and Restore image check (bullet in next); the decode path was exercised only in Chromium, not the WebKit webview."
  - date: 2026-09-25
    item: "Safety S1b: relay kerf-safety-s1b (Standard, 5 files over two roots, one commit under a waiver). Razor PASS: 0 CRITICAL, 0 WARNING, 8 NOTE; 81 covered, 5 partial, 0 missing. Buffered start now checks the readback flag: serial_stream_job takes laserModeVerified (a plain bool; a missing key is rejected by Tauri, so it fails closed) and refuses before any serial I/O unless the app has read $32=1 back. It never writes $32=1 itself. Per-line mode (the default) still has no Rust gate until S4a. NOT MET: power scale (S4b); a 0x18 does not clear the flag (S4a); of relay-plan D2 only item 2 is delivered. E5's Razor N8 (the ok-only $32=1 gate) is closed by deleting the write. PIN 3 replaced by S1b-T2; O3 retired, with O2 re-proved by S1b-M7. 349 Rust / 956 JS; battery 8/8 killed (re-run independently by Razor). OWNER HARDWARE TEST: none possible (buffered is unreachable without devtools); evidence is Rust and TS tests only."
  - date: 2026-09-25
    item: "Safety S2: relay kerf-safety-s2 (Standard, 5 files). The Pause button is untouched, per Lee 2026-09-25 ('Leave the pause button for now'). Razor PASS: 0 CRITICAL, 0 WARNING, 3 NOTE; 76/76 requirements covered. The material-test generator moved, unchanged, into src/lib/machine/materialTestGcode.ts. Every M3/M4 mode line it and the label generator emit is now S0, and positive S appears only on G1 motion words, so the material test never arms a stationary beam. The border follows the chosen power mode instead of a forced M3. 978 JS tests; battery 7/7 killed. OWNER: burn the material-test card (bullet in next). Stock GRBL makes M3 S0 dark; the owner's vendor fork is unqualified until the card is burned."
  - date: 2026-09-25
    item: "Evidence E5: relay kerf-evidence-e5 (Standard, sim and tests only). Razor: 0 CRITICAL, 1 WARNING (wedge arming documented and pinned), 2 NOTE fixes; re-check CLOSED. The GRBL simulator now has: a settings table with a stock-formatted $$ dump; `$32` meaning non-zero equals laser mode; non-finite values answering error:2; a reject fault (error:3) and an ignore fault (ok, not applied), so the START ruling's ack-without-apply failure can be represented; and a one-shot laser-switch wedge (arms at parse, no ok for any unacknowledged line until 0x18). It has Stock and Captured127 profiles (planner 127, Bf 65535). The A: field models the capture's observed pattern and is NOT a beam signal (DECISIONS 2026-09-25). The 3 sim_integration tests run the real run_pump, run_buffered_pump and send_byte_inner against the wedge. 345 sim tests; battery 15/15 killed. No production Rust changed."
  - date: 2026-09-25
    item: "Evidence E3: relay kerf-evidence-e3 (Standard). Decision (B) per the coordinator under Lee's 2026-09-25 delegation. Razor: 0 CRITICAL, 2 WARNING (fixed; re-check CLOSED). The spindle-drop check now runs during jobs, fed from all four status paths. Each positive-to-0 transition prints a grey info line with the time, the last job line sent, S and F. Every job ends with a tally, 'N of M status reports during Run showed spindle 0', printed even at 0 of N, with the first and last report. In buffered mode the last-line field is marked approximate. The check can never throw into send(). The old 'laser may have stopped firing' wording is gone (status-only ruling 2026-09-10). 903 JS tests. OWNER (E4 card): note the wall-clock time of any laser-dark moment and copy the tally and nearby drop lines. A zero tally means no reported drop, never that the beam fired."
  - date: 2026-09-25
    item: "Evidence E2: relay kerf-evidence-e2 (Standard). Razor raised 0 CRITICAL, 2 WARNING (fixed; re-check CLOSED): the active coordinate system was unchecked, and eight safety gates were unpinned. `scripts/probe-grbl.py` was rewritten fail-closed, with `scripts/test_probe_grbl.py` (52 tests against a scripted fake controller) and `docs/qualification-card.md`. CLI contract: `--case` is required. `--pause` is retired (exit 2). Preflight refuses powered cases unless `$32=1` reads back, `$30`/`$130`/`$131` are present, `--smax` <= `$30`, the box fits, the offset is zero (`$#` G54/G92, else the status WCO), and `$G` reports G54 active. Every motion case needs `--home` ($22=1). hold-m4/stop-m4 refuse feeds above 600 mm/min and reps > 1. A controller that answers `?` is not reset at startup. Every fault, Ctrl-C, dead port or exception sends 0x18 first. The RESULT line is written last, by the main thread. Exit codes 0/1/2/3. OWNER: runs the card; nothing here was run against hardware."
  - date: 2026-09-25
    item: "Evidence E1a — relay kerf-evidence-e1a (Ted+Razor; the first review found 1 CRITICAL, fixed, and the re-check CLOSED it). A sharp-cornered rectangle on a Fill+Line layer used to be silently skipped by the engine (`; unknown layer mode`). It now gets a closed 4-corner contour, lowered to maskFill plus a cut outline. A new invariant, `assertNoFillLine`, makes any fillLine object that reaches the engine a loud error instead. The CRITICAL: lowering to `fill` would have burned up to 6.7 mm outside the cut line on a rotated rectangle, because the Rust fill arm scans the rotated AABB. maskFill measured 0 mm spill at 0/30/90/180 degrees (Rust scratch probe). 849 JS tests; battery 14/14 killed. OWNER CARD (E4): a Fill+Line rectangle burned on scrap shows a filled interior and a cut outline."
  - date: 2026-09-25
    item: "Safety S1: relay kerf-safety-s1 (Standard). Razor raised 3 WARNING (fixed; re-check CLOSED). Jen raised 7 CONCERN (6 applied, C3 owned by S3), and a bounded design-fix check came back CLOSED. START, main FRAME, and the material-test Send and Frame now all go through one admission, `canStartJob(state, ext?)`. The laser-mode flag is set only by a `$32=1` readback that was not overtaken by a settings write: every settings write is detected in `send()` (GRBL-normalized) and invalidated on both sides; a console `$$` re-verifies; a failed readback or a disconnect clears the flag. Material-test refusals are no longer silent: an in-dialog alert plus disabled buttons driven by the same gate. 871 JS tests; batteries 18 + 7 + 3 killed. NOT MET: the power-scale half of the 2026-09-10 START ruling (S4b). MUST SHIP WITH S3: on origin-top machines every material test is refused until S3 mirrors the grid. (Met: kerf-safety-s3 shipped 2026-09-26.) OWNER HARDWARE TEST: a live `$$` still carries `$32=1`; Enable Laser Mode shows enabled only after its readback."
  - date: 2026-09-25
    item: "Cut vs screen: relay kerf-refresh-cut-vs-screen (Complex; Razor 0 CRITICAL, missing F5/F1 tests added in the fix pass, re-check CLOSED; behavioral all 9 steps PASS; Jen 1 concern, pre-existing). F1: nested groups render to any depth with the cut's own per-leaf visibility, so traced letters with holes are visible. F2: SVG arcs are tessellated to 0.05 mm in real millimetres whatever the units. F3: a dropped PNG uses its embedded DPI. F4: SVG export keeps image and text flips. F5: flipped or rotated text is cut and converted as drawn. F6: layer reorder carries group children. F7: Ctrl+Z after a reorder undoes the reorder instead of moving objects onto another layer's power and speed. 886 JS tests. NOT MET for rotated text and images on the canvas (drawn off their box) or flipped images after a move: R2 canvas-display owns those."
  - date: 2026-09-24
    item: "Fence single-reset — relay kerf-fence-single-reset (Ted+Razor PASS after one fix pass; 0 CRITICAL, W1 closed). Replaces kerf-fence-reopen's detect-and-re-send: a new submit lock makes the admission check and the job line's write(2) atomic against the stop's admission close (close_admission requires the held guard; flush/tcdrain stays outside). One stop, one 0x18; the in-flight re-send, resend-failed state, refused: in-flight* contracts and the TS STOP re-arm are deleted. Also: the $32=1 pump now publishes the reset banner it consumes. Ordering tests O1-O4, U1/U2, one-reset-per-stop check; M1-M9 and X2 killed by named assertions. 836 JS / 329 Rust. Not in a release; owner hardware test pending."
  - date: 2026-09-24
    item: "RF-15 fence wiring — relay kerf-fence-reopen (Ted+Razor PASS, 0 CRITICAL / 0 WARNING / 4 NOTE). Batch 1.1's backend admission fence now guards both production send paths: the job epoch travels with every job line, the authoritative permit check runs under the command lock, a line caught in flight across STOP gets one more realtime 0x18 from the backend (no hold, no M5, no ack wait), a failed re-send closes admission and keeps STOP live with a physical-stop instruction, and TS has a distinct refusal contract never read as complete or disconnected. Also RF-8 (buffered outcome defaults to unknown), serial_job_end and the stop's Idle as compare-and-swaps, RF-11 test through the real connect body. 842 JS / 326 Rust, 40/40 mutants killed. Not in a release; owner hardware test pending."
  - date: 2026-08-06
    item: "Comprehensive Remediation — v0.8.25 (6 phases, 10 relays, each Ted+Razor). Two-audit foundation: Jul 10 (23 findings, Fable+Opus) + Aug 5 (183 findings, 6 Fable readers). Plan: `.claude/plans/kerf-comprehensive-remediation.md`, critic-reviewed (Fable, 9 PASS/4 CONCERN/1 FAIL, all must-fixes folded). PHASE 1 SAFETY: shared jobStream.ts extraction (JobActionBar/FRAME/MaterialTestDialog unified streaming loop with abort contract), pause deadlock fixed (realtime 0x9E replaces line-based M5/M3 in Hold — the F13 hazard), e-stop hardened (retry 0x18, M5 gate narrowed to idle/run), disconnect calls emergencyStop when job active (Rust defense-in-depth: job_active parameter), material-test bounds hard-gated, connect re-entrancy coalesced, START/FRAME gate unified, pump ceiling (MAX_PUMP_LINES=1000). PHASE 2 CUT CORRECTNESS: rotated maskFill hole-burn fixed (2D gap detection + full rotated coords), overscan symmetry under rotation, shared to_grbl_coords helper (3→1), lead-in winding-aware (signed-area, not fixed perpendicular), s_min floor in fill/offsetFill, fill AABB guard, flood segment reversal, Y-centering (+0.5 interval), head-position tracking aligned, group duplication re-IDs children (all 3 sites), boolean/offset rotation on paths, offsetPaths zeroes rotation, coalesced fill bakes child rotations, ellipse+rounded-rect fill routing (synthesizeFillContour), grouped images flatten, offsetFill compounds route through maskFill. PHASE 3 DATA INTEGRITY: atomic save (tmp+rename, fs:allow-rename), parseAndValidateProject, PDF vector import (OPS.constructPath + v5 stroke color), image onerror + PNG chunk guard, autoSave path.join, per-path .bak, SVG skip tracking, SVG export rotation, isDirty on layer/material/lineOverlay edits, MaterialLibrary inline save form (window.prompt no-op replaced), import validation, convertTextToPath error surfacing. PHASE 4 UI: shortcut shift-guards (Ctrl+Shift+C/A), SettingsDialog re-sync, GrblSettingsDialog expanded sync, PowerCurveEditor stable default, imageAdjustments field preservation, CommandPalette undo parity, Welcome Guide dirty guard, scalePartial group clamp, flipObjects group mirroring, dirty-marking depth, textureCache leak, VID fix, CSS color-mix. PHASE 5 ENGINE ROBUSTNESS: limits.rs (interval floor, raster/move/trace caps, env overrides), generate_gcode→Result (Limit fails loudly, Geometry skips), grayscale validation, dither error propagation, sim semicolon-comment fix, unknown obj_type warning. PHASE 6 CI: production Vite build in PR CI, prettier+cargo-fmt checks, concurrency groups, 5-file version assertion, shortcut dispatch tests, start_point_from_corner table test. Stats: 24 commits, 93 files, +5623/−1239. Tests 628→709 TS + 169→213 Rust = 922 total. Base: v0.8.24."
  - date: 2026-07-04
    item: "Hardening Program Phase 1 — GRBL simulator + test spine (test-only, merged to master, no installer; 3 relays, each Ted+Razor). The keystone: makes the streaming stack CI-testable without the owner's laser, attacking the program's #1 bottleneck (every release queued on hardware verification). RELAY 1A — GRBL 1.1 simulator (src-tauri/src/sim/grbl.rs, #[cfg(any(test, feature=sim))], excluded from release builds): implements serialport::SerialPort and plugs into the EXISTING CommandChannel seam (the writer/reader/realtime are three try_clone'd handles of one controller — so the sim's GRBL 'brain' is shared via Arc<Mutex> across clones, mirroring the MockPort pattern). Two-stage RX(128B budget)→planner(depth 15) buffer with `ok` emitted at planner-ACCEPT not execution (what makes Phase-2 character-counting meaningful); line protocol (banner/ok/status/!/~/$H/$X/realtime bytes); deterministic logical-tick timing (no wall-clock). Strict-hold invariant: records a violation when an M3/M4/M5 spindle/laser line completes while in Hold — precisely the F13 spindle-sync deadlock the Phase-2 abort volley must avoid by using realtime 0x18, never a line-based M5 (Razor recommended narrowing from 'any line' to the M-code hazard; Ted narrowed it + added a benign-motion-line regression test, empirically re-proved test fail-first). Razor PASS: shared-brain deadlock-safety, no-false-negative hold pin, and pump-compatibility (Read returns TimedOut-not-Ok(0), bytes_to_read feeds available_now, \\n-framed lines classify) all traced sound. RELAY 1B — fault-injection API (drop-ok / error:N / unsolicited ALARM / silence / EOF / write-fail, composing with the planner/tick model) + a sim_integration test module driving the REAL serial command bodies (drain_startup_banner, run_pump, disconnect_inner, send_byte_inner) over a misbehaving simulated GRBL. Every streaming failure mode now exercised in CI: banner, ack, dropped-ok idle-stall, liveness expiry, error/ALARM/banner terminals, e-stop realtime bypass, and the HEADLINE wedged_pump_estop_then_disconnect_tears_down_cleanly — proves that if the future pump wedges, the user's STOP's realtime 0x18 still reaches the controller BEFORE disconnect blocks on the command lock (Razor: non-tautological — fails if send_byte_inner grew a command-lock dependency — and strictly stronger than the existing MockPort test). FINDING (Razor-confirmed): a WRITE failure never surfaces as PumpFailure::Io (that's read-error-only today; a probe-write failure is Disconnected, a line-write failure is a plain Err(String)) — folded into the Phase-2 plan so the new pump defines its own write-failure→JobEvent mapping. RELAY 1C — golden G-code corpus (8 fixtures: rect cut, compound-holes-inner-first, fill, fillLine-mixed [line input first → A4b partition reorders], image engrave, 30° rotated [rotation math hand-verified], multi-layer first-appearance priority, origin-bottom vs origin-top) captured through the REAL generate_gcode/generate_image_gcode Tauri command path and stored as committed src-tauri/tests/golden/*.gcode (dependency-free; KERF_UPDATE_GOLDEN=1 regenerates for Phase-4 deliberate diffs; CI guards the var is unset so the corpus can't silently no-op) + 10 gcode_gen unit tests (exact-value lead-in/out, overcut, rotation-about-center, offsetFill ring-shrink) + optimizer property battery (no-panic on empty/degenerate/duplicate/collinear/deep-nested inputs, PERMUTATION-SAFETY [output is exactly the input reordered — no dropped=un-cut-part, no duplicated=double-cut], inner-first rank monotonicity over all nested pairs). Razor PASS_WITH_WARNINGS: the mutation experiment is the proof — perturbing the generator turned 7 goldens RED with precise diffs, then restored green; production logic byte-identical (all edits inside #[cfg(test)]); permutation guard is a real bijection check. Two safety-class findings VERIFIED/dispositioned: image-engrave FRAGMENT lacks an M5/M2 footer but the ASSEMBLED job always ends with explicit M5+M2 via gcodeGen.ts assembleGcode (fast-path that would ship a bare fragment was removed v0.8.15) → VERIFIED SAFE, beam commanded off at every job end; fillLine crosses intra-row gaps with G1 S0 (laser-off but at feed rate not a G0 rapid) → safe, Phase-4 efficiency item. No reachable OOB in the ~67 optimizer index sites under the adversarial battery — no production fix needed. Rust 117→169 tests; clippy --all-targets + both build variants (with/without the sim feature) green throughout. Base: v0.8.24."
  - date: 2026-07-02
    item: "Hardening & Efficiency Program launched + Phase 0 'deck clearing' — v0.8.24 (this session; program plan critic-reviewed 10 PASS/6 CONCERN/0 FAIL with all 6 must-fixes folded; Phase 0 via direct Ted+Razor, PASS_WITH_WARNINGS with all findings applied). THE PROGRAM (plan: .claude/plans/kerf-hardening-program.md; built on a 3-agent exploration of TS health / Rust health / performance): 7 phases, ~11-14 relays. Ph1 GRBL SIMULATOR (test-only keystone — virtual GRBL 1.1 implementing SerialPort behind the existing CommandChannel seam, two-stage RX/planner buffer, fault injection; makes the whole streaming stack CI-testable, attacking the #1 bottleneck: owner-hardware-gated verification) → Ph2 CHARACTER-COUNTING STREAMING (the burn-quality fix: today's per-line send-and-wait never keeps GRBL's 128B RX full so the head starves on dense curves; job moves to a Rust pump w/ 127-byte window accounting, Tauri Channel events, F13-order abort volley [! → settle → realtime 0x18 → conditional M5 — the critic caught the draft re-creating the documented F13 deadlock], pause/resume re-plumbed off the line-based F16 wraps, $32=1 hard-gated at job_start in buffered mode, PumpFlight registered, Status events feed the DRO; ships behind streamingMode toggle, perLine default until owner A/B — which doubles as the FIRST MEASUREMENT of the starvation premise) → Ph3 EFFICIENCY (moves[] binary envelope via ipc::Response w/ named JSON fallback, Rust image-hash cache killing repeated base64 uploads, JobPreview Path2D + stop-rAF-while-paused, drag-path objectsById fix, React.lazy dialogs + manualChunks) → Ph4 GEOMETRY DEBT (winding hygiene, offsetFill/Clipper2 gate D2, kerfOffset-on-fillLine) → Ph5 UI STRUCTURE (ModalShell, 5 focus-trap gaps, component tests, characterization-first toolHandler rule) → Ph6 ADOPTION (gate D3: docs, Windows CI untested-beta). Only TWO owner laser sessions in the whole program (post-Ph2 ~30-45min, post-Ph4 ~15min); every other phase ships on CI evidence. PHASE 0 SHIPPED (v0.8.24, zero machine-behavior changes): devtools REMOVED from release builds (Cargo.toml:22 hard-enabled it in every build — confirmed defect); tokio full→[rt-multi-thread,macros]; 6 unused npm deps removed (5× @radix-ui + dxf-parser, −47 packages, verified zero imports); scripts/bump-version.mjs syncing all 5 version files (package.json/tauri.conf/Cargo.toml/both locks — kills the recurring drift, v0.8.21 shipped with locks at 0.8.18) + CI version-drift assertion; advisory npm/cargo audit CI steps (continue-on-error, install step hardened + pinned per Razor); CI clippy tightened to --all-targets (16 pre-existing test-code clippy errors paid down; one 297-line fn relocation Razor-verified byte-identical); lint 52→37 warnings (15 mechanical fixes, each traced safe; react-hooks family left per config's documented intent); gcode_gen.rs:845 clone→move + gcodeGen.ts countLines dedup (Razor independently traced semantics identical — cut-affecting file, zero behavior change); ROADMAP body rewritten (May-era shipped checklists → History note; Razor caught 2 unshipped DXF items [layer mapping, SPLINE] being silently dropped — restored to Tier 2 gaps; scan-angle struck as shipped); docs/test-card.md v1 (scripted 10-min owner hardware pass, wording verified against actual serial.rs/connection.ts console output). Razor confirmations: no test weakened by the clippy fixes (each assertion traced), Zustand Error-185 clean on all touched files, bump script's Cargo.lock anchor can't match kerf-* dep names. OWNER: nothing hardware-gated in this release; v0.8.24 is also the CUMULATIVE build for the still-pending v0.8.21-23 hardware vetting — use the new test card. Base: v0.8.23."
  - date: 2026-06-28
    item: "Cut-order inner-first fix — v0.8.23 (relay kerf-cut-order; Ted + Razor PASS). Owner: parts get cut FREE of the stock before their interior cuts finish, so the freed piece shifts and is damaged; the 'Inner First' layer toggle did nothing. Root-caused to FIVE compounding bugs (traced against code): (1) `cut_inner_first` was NEVER read — `optimizer::sort_inner_first` ran unconditionally (`commands/gcode.rs:110,125`); (2) THE CORE BUG — per layer the flow was `sort_inner_first` THEN `optimize_cut_order_from` (a from-scratch greedy nearest-neighbor, `optimizer.rs:5-44`), so NN re-sorted by travel distance and DISCARDED the inner-first order (whichever start point was nearest the head went first, hole or perimeter); (3) a single imported shape's sub-contours (holes as sub-paths of ONE CutObject) were never reordered; (4) containment was axis-aligned-bbox-only, computed post-kerf — wrong for rotated/irregular shapes; (5) the correct algorithm already existed as dead code (`multi_criteria_sort`). Owner chose 'LAYER ORDER WINS' (within-layer fix only, no cross-layer reordering — structurally safe since `gcodeGen.ts` already calls `generate_gcode` once per layer). FIX (Rust-only, all gated by `cut_inner_first`, default true): new `order_inner_first_nn` bands objects by LONGEST-PATH RANK in the containment DAG (a plain container-COUNT isn't monotone — a straddling third object can tie an inner with its outer; longest-path rank guarantees rank(inner) > rank(container) on every edge), with NN only WITHIN a rank band (so travel optimization can never reorder a nested pair); real geometric containment via even-odd `point_in_polygon` + a rotated-AABB pre-filter (A's full bbox ⊆ B's bbox — provably zero false-negatives for true containment) and a GUARANTEED-INTERIOR representative point (area centroid, else a scanline-midpoint with a half-open edge rule); `order_paths_inner_first` orders a single object's holes before its perimeter in the `\"line\"` emit arm only (maskFill even-odd/letter-counters + offsetFill untouched); toggle wired at both line sites (off → pure NN; homogeneous branch keeps its `is_line_mode` guard so pure-fill layers stay pure NN). Reuses `gcode_gen`'s now-`pub(crate)` `object_to_path`/`rotate_segment` so containment geometry == the geometry actually cut. REVIEW: Razor PASS — independently PROVED the safety-critical properties (rank is genuine longest-path & monotone; the AABB filter has zero false-negatives; `guaranteed_interior_point` is provably strictly inside any simple polygon; even-odd PiP half-open rule correct; A4b fill-before-line + F7 per-layer order intact; maskFill/offsetFill untouched). 2 WARNING (hardening) folded: a documented invariant on `build_object_outline` (outer = largest-area sub-path) and a `partial_overlap_no_false_containment_cycle` test that locks the AABB filter's cycle-prevention role (asserts equal rank for two intersecting rects — fails if the filter is removed). Tests Rust 104→117 (incl. inner-first-survives-NN, sub-contour hole-before-perimeter, toggle on/off, rotated + concave-outer containment, three-level nesting, straddle-no-tie, layer-order-preserved, degenerate rep-point), JS 628; tsc/build clean, zero NEW clippy (16 pre-existing in untouched files). OWNER HARDWARE TEST (the real gate): cut a part with interior holes + an outer perimeter on ONE Cut layer — every hole must cut before the outline and the part must stay anchored until the final boundary cut; repeat with a rotated part and a one-shape-with-holes import; toggle 'Inner First' OFF and confirm plain nearest-neighbor returns. NOT done (owner-scoped-out): cross-layer 'freeing-cut-last' guarantee. Base: v0.8.22."
  - date: 2026-06-28
    item: "v0.8.21 release + image-trace artifact fix (relay kerf-trace-artifacts; Ted + Razor PASS + Jen PASS). RELEASE: the post-v0.8.20 first-Start-freeze (bda068f) + SVG implicit-lineto (f840618) fixes had been committed to master but never tagged, so CI never built installers — the owner was running v0.8.20 binaries that predated the first-fire fix by one commit ('first fire still not working'). Cut v0.8.21 (tag → build.yml → action-gh-release auto-publishes .dmg/.AppImage/.deb) and fixed version drift: Cargo.lock + package-lock.json had silently fallen to 0.8.18 while package.json/tauri.conf.json/Cargo.toml were 0.8.20 — all five now agree at 0.8.21. TRACE FIX: clean black-on-white PNGs traced with spurious interior 'shading'/small cuts. Root-caused (Plan-agent + critic, ground-truthed against pinned vtracer 0.6.5 / visioncortex 0.8.10) to THREE bugs: (1) interior WHITE pinholes were never despeckled — remove_small_components flood-fills only foreground black, and in vtracer ColorMode::Binary each enclosed white speck becomes a hole subpath inside the black cluster's CompoundPath, which parsePathD splits into its own DesignObject → a real cut; (2) the Step-8 output filter judged contours by to_svg_string().len() > 20 (SVG STRING LENGTH), not geometric area; (3) the dialog preview traced at preview_scale 0.25 while commit ran 1.0, so pixel-count thresholds removed ~16× more (in original px) at preview — the preview was systematically cleaner than the cut, hiding artifacts until the burn. FIXES: new fill_small_holes (border-flood marks exterior, fills interior holes smaller than filter_speckle², floored at 1, gated to non-sketch modes incl. the trace_transparency carve-out, preserves letter counters — verified by a counter-preservation test); shoelace compound_outer_area filter replacing the length heuristic (handles PathI32/PathF64/Spline + empty); adaptive preview scale (s = min(1, 1600/longSide); full-res for normal art, COMMIT ALWAYS UNCAPPED) with scale-normalized filter_speckle/ignore_area/hole thresholds for true WYSIWYG; path_count now sums compound subpaths (contours), so the badge signals artifact spikes; enlarged (360px) + zoomable trace preview reusing the DitherPreviewDialog pattern (zoom −/%/+/Fit, top-left transform-origin + overflow:auto so zoomed corners are reachable, structured contours·resolution info strip). REVIEW: Razor PASS after one WARNING fixed (ignore_area_scaled missing its .max(1) floor → both area filters silently no-op'd on the 'detailed' preset for >1600px images; the cut path at s=1.0 was always correct) + 4 NOTES (N3 sketch/transparency guard tightened; rest accepted); React Error 185 clean (zoom is all local useState). Jen PASS — 7 design concerns ALL applied (zoom-control parity with DitherPreviewDialog, structured info panel, var(--danger)/var(--border)/var(--font-mono) tokens, not-allowed cursors, low-zoom wrap). Tests: Rust 96→104 (fill_small_holes unit, e2e pinhole vs counter, scale parity, shoelace+Spline+empty, contour-count, sketch guard, ignore_area floor), JS 628; tsc --noEmit / build clean, no new clippy. OWNER HARDWARE TEST (the real gate): trace a clean black-on-white PNG with 'auto', zoom the preview to confirm no interior speckle, confirm an O/e counter still cuts its hole, then burn. KNOWN-OPEN (separate, scoped out): SVG path-coordinate drift (awaiting a sample Inkscape file); the import transform/relative-coord code audited clean, so it needs a reproducing file. Base: v0.8.20."
  - date: 2026-06-24
    item: "First-Start freeze fix — v0.8.18 (this session; root-cause audit + 3 independent code probes + owner hardware-confirmation, then direct Ted+Razor). The recurring 'first Start of the session freezes a fraction of a second into the initial travel move; Stop→Home→Start then works' bug — finally root-caused. The owner's diagnostic data killed the obvious theories: it reproduced with generate→Start ALONE (no Frame, no Home), so Frame/Home were red herrings; the only thing that cured it was the first Stop, which sends 0x18. ROOT CAUSE: `connect()` never soft-resets GRBL, so on serial adapters that don't reset the MCU on port-open (no DTR pulse) the controller begins the session in stale parser/modal state; the first job stream desyncs and the streaming pump (`run_pump` in serial_pump.rs) WEDGES on a lost `ok` — because while waiting for a line's terminal it sends `?` liveness probes, and EVERY `<…>` status reply reset its silence timer (serial_pump.rs ~138-139/163-165), so a missing `ok` made it wait forever holding the command lock (head frozen, laser off — looks 'paused'). The first Stop's 0x18 was the session's first clean reset, which is why the 2nd Start always worked. Verified by a root-cause audit + 4 cold probes: probe REFUTED the initial 'a status poll steals the ok via lock contention' theory (the command mutex + try_lock serialize poll vs send — they can't overlap), and CONFIRMED the real mechanism (read_status_bounded discards non-status lines incl. `ok`; run_pump's liveness resets on status replies → infinite wait; serial_get_status try_lock vs serial_send blocking lock; Stop resets, Home doesn't). Prior 'first-Start' patches missed it: v0.8.9 gated ALARM (machine is Idle here), v0.8.14 drained the connect BANNER (a misread-abort where the head never moves — different failure). FIX, three parts: (1) `connect()` sends 0x18 + a 2000ms settle BEFORE `$$`, so every session starts on a clean known GRBL state (standard UGS/LaserGRBL practice; the `$$` drain consumes the post-reset banner; on $22=1 machines the resulting Alarm is already handled by the v0.8.9 gate — owner homes to clear); covers both manual connect + autoConnect (one path). (2) `run_pump` gains an idle-stall detector: `parse_machine_state` reads the leading token of `<State|…>`; after DEFAULT_IDLE_STALL_TICKS=3 consecutive Idle replies with no terminal it returns PumpFailure::Disconnected (same caller path as a liveness timeout) so the job stops laser-OFF instead of wedging; `Run` and any non-status line reset the counter, so a legitimately-slow line is never aborted (the v0.8.17 continuous sweep stays in Run throughout each row). Threshold is owner-tunable (the WS6 item). (3) JobActionBar's disconnect/stall branch now calls disconnect() AFTER the existing M5+softReset safety volley, so the port is torn down and a reconnect (which now 0x18-resets) starts clean — was: left the port open → 'port busy' on reconnect. REVIEW: Razor PASS — traced the laser-OFF path (M5 fires before setJobRunning(false) on the stall branch), confirmed the 3-tick≈3s threshold (the pump's port timeout is 1000ms) won't false-trip a healthy cut, the continuous-sweep, or short fill lines (the counter only accumulates when `ok` is genuinely absent), and verified the connect 0x18 lands before drain_classified+$$ with the banner consumed. New Rust tests: `run_pump_stalls_on_idle_status_without_ok` (3 Idle replies, no ok → stall) and `run_pump_waits_through_run_status` (Run replies + ok → Ok, not aborted). Rust 94→96 tests, JS connection suite +1; tsc --noEmit / cargo clippy -D warnings / build all clean. OWNER TEST (the real gate, hardware): connect (watch the console for 'Soft reset on connect') → home → Start — the job should run on the FIRST attempt now, no freeze. Base: v0.8.17."
  - date: 2026-06-24
    item: "Engraving evenness + UX bundle — v0.8.17 (this session; research-backed, not a formal relay — direct Ted+Razor on a critic-grade research report). HEADLINE: the fix for the owner's edge/feature over-burn ('deep around the letters', whole-image edges deeper than centre). Deep-research pipeline `~/marvin/research/laser-raster-fill-evenness-20260624/` (39 sources, 4-critic adversarial pass, PASS) diagnosed TWO simultaneous root causes: (1) `scan_mask_to_gcode` (mask_fill.rs) fired PER CONTIGUOUS RUN — G0 rapid in, accel-overscan, engrave, M5, decel-overscan, repeated per run with a G0 between runs — so every interior feature boundary (gap between letters) got a stop/restart whose slow accel/decel deposited extra energy at both edges (plus a documented GRBL G0→G1 firmware-pause burn at each run entry); (2) `$32=0` — Kerf only WARNED, never set it — makes M4 a literal no-op: GRBL gates velocity-power scaling (effective_S = S × v_current/v_programmed, in stepper.c) on BITFLAG_LASER_MODE, so with $32=0 M4 ≡ M3 AND the laser can fire during G0. That is exactly the owner's 'M4 barely perceptible' observation. THREE LEVERS shipped: (L2, the structural fix) rewrote scan_mask_to_gcode to a CONTINUOUS PER-ROW SWEEP — one G0 lead-in per row, the power command (M3/M4) emitted ONCE, then a single constant-velocity sweep with S modulated at run boundaries (S=s_max over filled runs, S0 across gaps), no M5 and no interior G0; the head never decelerates at an interior boundary. Forward + reverse (bidirectional) rows, scanning_offset, grayscale per-pixel S + reverse-pixel indexing (the F4 fix), rotation, origin_top, and the moves[] preview array all preserved. (L1) `$32=1` ENFORCEMENT: a real machineConnection.enableLaserMode() that sends $32=1 and reads back, surfaced as a red 'Enable Laser Mode' banner+button in MachinePanel when connected && !grblLaserMode (plus a small confirmed indicator when on), and the job-gen warning widened to fire for ANY raster/fill job at $32=0 (was: only M4 layers). (L3) OVERSCAN from kinematics: new src/lib/machine/overscan.ts computeOverscan = clamp(1.2 · (speed/60)² / (2 · $120), 3, 50) mm with a NaN/zero guard and an accelX=300 fallback when $120 unknown — replaces the flat 5mm default (which was 8× undersized at the new 200mm/s ceiling); applied to fill/fillLine/maskFill/offsetFill at G-code generation. REVIEW: Razor PASS (0 CRITICAL/WARNING) — it INDEPENDENTLY recomputed the regenerated golden-snapshot coordinates in Python (incl. the 45° rotation case) and confirmed every one exact, and traced forward+reverse rows, the gap-transit S0, and grayscale reverse-pixel indexing; 3 NOTEs (misleading test name, overscan NaN guard, widen $32 warning) all CLOSED. New regression test `continuous_sweep_two_runs_no_interior_g0` asserts the fix (1 G0/row, 0 M5, gap = G1+S0, both runs S=s_max). RESOLVES the WS5 engrave-evenness item and supersedes its 'maybe flip to M3' hypothesis (M4 is correct; the problem was $32 + firing structure). ALSO BUNDLED THIS SESSION (the four field-reported items from the morning): (a) DRAG-OVERLAY Files-gate — dragging the right-drawer knobs/sliders no longer raises the full-window 'drop to import' overlay (App.tsx onDragOver/onDrop now gate on dataTransfer.types including 'Files', so internal/text/element drags are ignored — also kills the overlay during a layer reorder); (b) ENGRAVE SPEED caps at the X-axis max feed ($110) rather than min(X,Y), since raster engraving sweeps on X — engraving can now reach the owner's wanted ~12000 mm/min if the firmware's X feed allows; cuts keep the conservative both-axes cap; (c) CONSISTENT COLLAPSE ARROWS — every collapsible section now shows ▶ when collapsed / ▼ when expanded (was: the shared CollapsibleSection showed ▲/▼, so 'Positioning' pointed the wrong way and confused the owner into thinking the jog controls were gone); the Positioning section stays collapsed-by-default per owner preference; (d) TOP-LEVEL HOME button added to the laser-control action row (next to Fire) for one-click homing without expanding Positioning (disabled when not connected / job running / $22=0, with an explanatory tooltip). Tests: Rust 93→94; JS +12 across speedScale/overscan/gcodeGen + the drag guard. tsc --noEmit / cargo clippy -D warnings / build all clean. OWNER TEST BURN is the real gate (this changes the actual engraving G-code): Enable Laser Mode, then re-burn the white-on-black letters + a solid fill and confirm the surface is flat with edges no deeper than the centre; spot-check Save/export and the drag fix too. Base: v0.8.16."
  - date: 2026-06-23
    item: "Sidebar UX rebuild — v0.8.16 (relay kerf-sidebar-rebuild; Phase 3 — the FINAL software phase of the cut-reliability/UX revamp, plan gentle-humming-steele.md). Rebuilt the right sidebar from a two-zone box (scrollable Layers/Materials/Properties + a fixed MachinePanel capped at 40%) into a WORKFLOW-WEIGHTED THREE-REGION layout, because Jen's audit found the sidebar fought the operator's actual loop (active-layer Power/Speed were 3 clicks deep; START/FRAME/STOP buried in the capped panel). NEW LAYOUT: (1) pinned-top ActiveLayerStrip (new component) — always-visible Power slider + bare Speed field for the active layer; (2) scrollable middle reordered to the job flow Layers → Machine → Materials → Properties (40% cap deleted; jog moved into a collapse-by-default 'Positioning' section); (3) pinned-bottom JobActionBar (new component) — START/FRAME/PAUSE/STOP + progress, always reachable. The entire job-control surface (the 3 handlers + FRAME + canStartJob gate + progress + elapsed timer) was MOVED OUT of MachinePanel into JobActionBar as a verbatim unit; CollapsibleSection was promoted from App.tsx into its own file; legibility pass (layer-row power/speed VALUES → text-primary with muted units, 'Cut Layers'/'Machine' headers → text-primary, collapsible-header hover states, header padding unified 8px 12px, --panel-width 280→300). REVIEW: Razor PASS — 0 CRITICAL; the #1 risk (React Error 185) cleared on every new useStore site (ActiveLayerStrip reads layers+activeLayerIndex as separate selectors and derives the active layer OUTSIDE the selector; JobActionBar reads only scalars/whole-objects/stable-fns and passes individual scalars to canStartJob — no new-object selector anywhere); handler MOVE verified verbatim against master (logic + gate identical, no dangling refs after MachinePanel shed ~416 lines); the 13 re-pointed machineJobLoop tests + gcodeFailureLoud exercise the REAL job loop (not stubs); 1 WARNING (pre-existing jobProgress stale closure in the elapsed-time display) + 1 NOTE (missing speed-change test) both CLOSED in the fix pass (call-time getState; real speed test added). Jen design review PASS — 3 CONCERNs applied: the strip's full SpeedInput was too wide so its speed control became a bare number+mm/min field (Power keeps its 0-100 slider); START got a 1px success-color border so it reads as the primary action over bordered FRAME; the active-layer color swatch got an inset hairline so a black Layer-0 still shows. Tests 592→597 JS; tsc --noEmit / lint 0 errors / npm run build all clean; no Rust changes. OWNER VISUAL PASS (only a live view confirms): the strip reads as a compact HUD not a third mini-panel; START draws the eye first; black Layer-0 swatch is visible; strip+bar stay pinned when the window is short; collapsible-header hover works. The device-name overflow fix shipped earlier in v0.8.15, not here. Base: v0.8.15."
  - date: 2026-06-23
    item: "Strict layer-order + device fix — v0.8.15 (relay kerf-layer-order; Phase 2 of the cut-reliability/UX revamp). WS2 — STRICT G-CODE LAYER-ORDER for ALL operation types + a risky-order warning. Root cause (specialist-diagnosed): the VECTOR path already sorted by layer array position, but the RASTER-IMAGE path ran on a separate pipeline and mergeGcodeResults([imageResult, vectorResult]) emitted ALL images FIRST, ignoring layer position; plus a `?? 0` orphan fallback silently sorted unknown-layer objects to the front. Fix (interleave in JS, ZERO Rust ordering changes — both engines still produce self-framed fragments): new generateImageGcodeByLayer keys per-image results by layer array position; toCutObjects output is bucketed by layer position; generate_gcode is called once per layer-position group; new assembleGcode replaces mergeGcodeResults — it strips each fragment's own preamble/footer (via machine-readable `; KERF:PREAMBLE_END` / `; KERF:FOOTER_BEGIN` sentinels added to gcode_gen.rs + image_gcode_gen.rs, with a bounded-line search so a body line can't collide) and emits exactly ONE document preamble + ONE footer (M2/return-home) + an `M5 ; laser off at layer seam` between EVERY fragment. Ordering: ascending layer position; within a tie, image fragment(s) before the vector fragment. RISKY-ORDER WARNING: one non-blocking addConsoleLine at generation when a line-mode layer position precedes a later fill/fillLine/image position (a Cut emitting before an Engrave that follows → part freed before engraving — the owner's exact 'cut before engrave' surprise); warn only, never reorders. ORPHAN robustness: unknown-layerIndex objects clamp-to-END + warn (was: emitted first). DEVICE-NAME OVERFLOW: the serial-port <select> lacked min-width:0, so a long device name expanded its intrinsic width and pushed the Connect button off-screen (owner had to scroll to find Connect); fixed with min-width:0 + option text trimmed to the port name (portType → title tooltip) + Connect min-width/flex-shrink pinned. REVIEW: Razor PASS — all 10 plan requirements COVERED; 0 CRITICAL; 3 WARNINGs ALL CLOSED in the 2.5 fix pass: (1) image-only jobs were missing M2+return-home (a single-fragment fast path returned the image engine's fragment as-is — the image engine never emits M2; the OLD code supplied M2 via the empty vector fragment) → removed the fast path so EVERY job (incl. image-only) always strips-and-reassembles with one docPreamble+docFooter; (2) stripFraming first-match could drop body data if a line equalled a sentinel → bounded the search (preamble within first 12 lines, footer within last 8); (3) groupBuf orphan key `?? 0` was inconsistent with clamp-to-end → keyed on the resolved layer.index. LASER-SAFETY verified: assembled program has exactly one G21/one G90/one trailing M2 + M5 at every seam, no mid-stream M2 (a blocking framing-lock test asserts this). React Error 185-safe (device fix uses local useState, no store selector). Tests 574→592 JS (18 new WS2: ordering both directions, framing-lock, image-only/no-image clean assembly, orphan, risky-warn fire/no-fire, same-layer tie; 4 existing strengthened for per-layer bucketing) + 93 Rust (F9 preamble test still green after sentinels); tsc --noEmit / lint 0 errors / cargo clippy -D warnings clean. DEFERRED: WS6 interrupt-recovery (hardware), WS3 sidebar, WS5 engrave-evenness burn. Base: v0.8.14."
  - date: 2026-06-23
    item: "Cut reliability Phase 1a — v0.8.14 (relay kerf-keepawake-firststart). First of the phased cut-reliability/UX revamp (plan gentle-humming-steele.md, critic-reviewed, 6 workstreams). Shipped the two software-completable reliability fixes that stop cuts from dying mid-job. WS1 — FIRST-START NO-MOVE: root cause (specialist-diagnosed) was serial.rs's GRBL startup-banner read loop hitting `Err(_) => break` on a read-timeout WITHOUT clearing the channel's `pending` buffer; the stale partial-line fragment then concatenated into the FIRST Start command's response, which the pump misread as a reset banner and aborted (laser didn't move). Stop+Start worked only because Stop's soft-reset flushed the buffer. Fix: extracted the loop into `pub(crate) fn drain_startup_banner(&mut CommandChannel) -> String` that clears `pending` on EVERY exit path (Ok(0) EOF, Err timeout, and the Grbl-line break) — closing both the bug and a sibling Ok(0) gap Razor flagged; serial_connect calls it where the inline loop was (byte-identical banner result). WS4 — KEEP-AWAKE DURING JOBS: a sleeping computer paused the serial stream and halted a cut (owner hit this); Kerf now holds an OS sleep-inhibitor for the full duration of any running job. Added keepawake =0.6.0 (pinned; verified maintained, native per-OS RAII guard — macOS IOKit power assertion, Linux logind+ScreenSaver, Windows SetThreadExecutionState; no subprocess to leak). New src-tauri/src/commands/power.rs: KeepAwakeState(Mutex<Option<KeepAwake>>) + idempotent keep_awake_acquire/keep_awake_release (acquire returns Err on failure, never panics). New src/lib/machine/keepAwake.ts: ONE app-lifetime useStore.subscribe on the scalar jobRunning (a SEPARATE listener from connection.ts:118 so a disconnect-driven jobRunning=false still releases), edge-triggered acquire(false→true)/release(true→false), both invokes .catch-swallowed so an assertion failure can't break a job; installed once at startup in main.tsx. The single subscription covers BOTH jobRunning writers (main job MachinePanel + material-test MaterialTestDialog). REVIEW: Razor PASS — all 14 plan requirements COVERED; React Error 185-safe (full-state subscribe, no new-object selector — the rule that's crashed the app 3×); laser-safe (zero G-code/motion/laser in the keep-awake path; Rust commands return Err not panic); idempotent acquire/release with no leak (all 5 jobRunning→false sites release via the one subscription). One WARNING (WS1 test was a shadow copy of the loop) + one NOTE (Ok(0) gap) both closed in the fix pass via the drain_startup_banner extraction. Tests 91→93 Rust (2 new WS1, incl. the re-pointed production-calling test) + 567→574 JS (7 new keepAwake); tsc --noEmit / lint 0 errors / cargo clippy -D warnings all clean. OWNER HARDWARE SMOKE (the only thing automation can't cover): (1) connect laser → Start ONCE → laser moves on first attempt; (2) start a job, `pmset -g assertions` shows a Kerf sleep-assertion during the job and none after Stop/complete. DEFERRED to later phases: WS6 interrupt-recovery (needs hardware to tune the stall deadline), WS2 layer-order, WS3 sidebar, WS5 engrave-evenness burn. Base: v0.8.13."
  - date: 2026-06-23
    item: "Viewport Tools — v0.8.13 (relay kerf-viewport-tools). Bundled the three viewport asks from the 2026-06-21 triage into one release. (a) MEASURE TOOL (src/lib/measure.ts, 159 lines + tools/toolHandler.ts): point-to-point distance + angle (measureDistance / measureAngleDeg, screen-Y negated so angle is math-CCW), a live formatMeasureLabel readout ('12.3 mm  ·  45.0°'), and ellipse/circle hole-diameter (ellipseDiameter → 'Ø 12.0 mm' for a circle, '12.0 × 8.0 mm' for an ellipse; documented v1 limitation: uses local transform w/h, so a ROTATED ellipse reads its local axes). Snapping via findNearestSnapPoint / snapThresholdMm to object anchors/edges/centers. Toolbar entry + keyboard shortcut + Viewport overlay render. (b) PAN/HAND TOOL (Issue 4): first-class Hand tool in the toolbar plus hold-Spacebar transient pan over the Pixi stage. (c) LIVE CURSOR-MM READOUT: StatusBar.tsx renders the world cursor position, fed by Viewport setCursorPosition (rounded to 0.01 mm). RELEASE-CLOSE (power-failure recovery 2026-06-23): the implementation commit 40843b2 had been left as a bare feat: with no version bump — recovered and released here. Verification caught a real build-breaker: measure.test.ts imported formatMeasureLabel but never used it (TS6133 under noUnusedLocals), which would have FAILED the tag-triggered Mac/Linux build (build.yml runs tsc && vite build) — i.e. an empty release. Fixed correctly by adding the missing formatMeasureLabel unit test rather than deleting the import (the function ships live at Viewport.tsx:554). Also fixed long-standing tauri.conf.json version drift: it had sat at 0.8.10 through v0.8.11 and v0.8.12, so every built app under-reported its version — now bumped with the rest to 0.8.13. Verified green: tsc --noEmit clean, lint 0 errors, 567 JS tests across 40 files pass; Rust untouched since v0.8.12 (the change is frontend-only). Owner test (not previously smoke-tested): pick Measure → click two points for distance+angle, hover a circle for diameter; pick Hand or hold Space to pan; confirm the status-bar mm readout tracks the cursor. Base: v0.8.12."
  - date: 2026-06-23
    item: "Speed control — v0.8.12 (relay kerf-speed-cap). Two fixes for Issue 6 ('not enough granularity near the low end, too high a max'). (1) Log-scale slider: the per-layer speed slider was linear (min=1 max=20000), so the engraving-critical 100–1000 mm/min band was a sliver of travel. Extracted into a shared SpeedInput component (src/components/panels/SpeedInput.tsx) backed by a new pure speedScale.ts library (sliderPosToSpeed / speedToSliderPos / clampSpeed / effectiveMaxSpeed). Slider pos 0–1000 maps via log interpolation; both the layer speed and the Fill+Line line-overlay speed now use SpeedInput — eliminating the byte-identical duplicated code. React Error 185 guard: SpeedInput reads grblMaxFeedRateX and grblMaxFeedRateY as TWO SEPARATE scalar useStore selectors, never a single object selector. (2) Machine-derived speed cap: $110/$111 (GRBL max feed rate X/Y) were previously parsed and discarded. Now captured into store fields grblMaxFeedRateX / grblMaxFeedRateY (default 0 = unknown) and logged on connect. SpeedInput derives the effective cap via effectiveMaxSpeed(mx, my) — both >0: min(X,Y); otherwise 30,000 mm/min fallback. MaterialTestDialog Speed Min/Max also capped (raw number inputs, no slider). Stored speeds above cap are not mutated: the number field shows the stored value and clamps on next edit. Tests 510→549 JS (speedScale pure suite + 5 new queryGrblSettings tests); tsc/build/lint clean. Owner smoke test required (hardware path): connect laser, confirm 'Max feed rate X=… Y=…' in console, confirm slider cap tightens. Base: v0.8.11."
  - date: 2026-06-23
    item: "Save fix — v0.8.11 (relay kerf-save-fix). Day-one mis-permissioning in Tauri ACL: fs:allow-write only grants the low-level write-to-handle command (not write_text_file), so every save/export/autosave the app performed was denied by the ACL before touching the filesystem — silently, via unhandled rejection or swallowed catch{}. Save, Save As, SVG export, G-code export, and crash-recovery autosave were all dead since the initial commit; masked because drag-drop import bypasses the fs plugin (FileReader API). Fix A: replaced capability grants with the correct command set: fs:allow-write-text-file, fs:allow-read-text-file, fs:allow-read-file, fs:allow-stat, fs:allow-remove, fs:allow-mkdir, fs:allow-exists, plus fs:scope-home-recursive (deliberate broad scope — sole-user desktop tool, owner decision 2026-06-22; narrower runtime-persisted dialog scope deferred post-v0.9) and fs:scope-appdata-recursive. Fix B (error surfacing + data-loss correctness): saveToPath wraps writeTextFile in try/catch and returns a boolean — on failure surfaces via F26 pattern (setStatusMessage + addConsoleLine error) and does NOT clear dirty; saveProject/saveProjectAs only addRecentFile + clearRecoveryFile on confirmed success (clearing recovery after a failed save would destroy the safety net for unsaved work); saveProject properly awaits and returns saveProjectAs's boolean when no projectPath set; checkUnsavedChanges aborts New/Open if user picks Save but the save fails (was: always proceeded and discarded unsaved work); exportSvg and exportGcode wrapped with try/catch + F26 on failure, success info-line only on confirmed write; writeBakIfMissing console.warns on failure (no toast, best-effort); autoSave mkdir before first write, console.error on failure, interval kept alive on error. Also: saveToPath now calls ensureTauri() before accessing fsModule (was: silently returned false for Ctrl+S before any dialog-backed operation had primed the module cache — diagnosed during test authoring). CLAUDE.md stale store path corrected. Tests 497→510 JS (13 new: saveToPath success/failure, recovery-not-cleared on failed save, checkUnsavedChanges abort, exportSvg/exportGcode error+success, regression guard asserting fs:allow-write-text-file in the capability file); tsc/build clean. Owner smoke test required (not hardware-affecting): Ctrl+S → confirm .kerf on disk → Open Recent → export SVG + G-code → wait 60s force-quit → recovery offer on relaunch. Base: v0.8.10. ROADMAP base in this worktree diverges from master (stale lineage); reconcile at merge."
  - date: 2026-06-22
    item: "Resize/rotation interaction rework (relay kerf-resize-rotation; released as v0.8.10; owner visual drag-pass recommended). Owner reported the on-canvas resize/rotation 'not functioning as intended'; a thorough audit confirmed a real INTERACTION bug (data was correct — preview==cut): resizing a ROTATED object scaled in SCREEN axes — handles sat on the screen-axis AABB of the rotated shape and the drag delta was applied in screen space, so the handle didn't track the cursor and the shape sheared. A Plan-agent designed the fix and the critic ground-truthed it (preview==cut verified TRUE across all four rotation sites; axis-aligned byte-identical via a rot≠0 gate; scope split sound; scalePartial/undo untouched), catching a phantom `originalRotation` variable and a '90° square' test that — being square — never actually exercised the bug. Implemented: a shared pure `orientedHandlePoints` helper (geometry/index.ts) drives handle RENDER (Viewport) + HIT-TEST (toolHandler) on the rotated rectangle for a single selection (multi-select keeps the screen-axis union box — no single local frame exists for mixed rotations); a new local-axis resize branch in handleResizeMove (gated selectedIds.length===1 && rot!==0; reads rot from the originalTransforms snapshot; clamps half-extents before solving the opposite-corner anchor; aspect-lock on local deltas) transforms the drag into the object's local frame and re-derives the center so the opposite edge stays screen-fixed — with scalePartial's contract UNCHANGED, so preview==cut holds by construction (the new AABB center IS the cut's rotation center, proven for primitive AND points-bearing/path objects). Also R2 hover/directional/rotate cursors (Error-185-safe, written via direct DOM not a store selector; grabbing during an active rotate), R3 a live rotation-angle readout (gated to the rotate handle), and R4 multi-select rotation orbiting the group center (cumulative angle from snapshot, not the per-tick delta, to avoid drift). Razor PASS (0 CRITICAL/WARNING, 9/9 coverage; cut pipeline confirmed untouched; the 30×10@45° local-axis test is non-tautological — fails against the old screen-axis code; +a rotated-PATH resize preview==cut test added). Jen PASS (2 minor concerns applied: readout CSS tokens, grabbing cursor). Tests 487→497 JS, tsc/build clean; Rust untouched. The math/hit-test are unit-tested on real code paths; the on-canvas drag/cursor interaction needs the owner's visual pass."
  - date: 2026-06-21
    item: "v0.8.9 — two field-reported bug fixes (relay kerf-v0.8.9-bugfixes; Ted + Razor PASS, 487 JS tests, tsc/build clean). (1) SAFETY — first-Start-into-ALARM: machines with homing enabled ($22=1) boot into GRBL Alarm/locked, but connect() hard-set machineState 'idle' and canStartJob had no alarm precondition, so the first Start streamed the preamble (units + M3 laser-enable + dwell) into the locked controller — the laser briefly energized at the parked head (scorch risk) — then the first G0/G1 was refused (error:9) and the job aborted; pressing Home cleared the alarm and the 2nd Start worked (regenerate was incidental — homing trips the stale-gate). Fixed: canStartJob refuses when machineState==='alarm' ('Home ($H)/Unlock ($X) first'), the same term gates FRAME, and connect() now queries the real machine state after settings (bounded via Rust try_lock + 2-tick cap, non-fatal try/catch — can't hang connect) instead of assuming idle. Deliberately does NOT auto-fire $H/$X (head motion / unlock is a user safety decision; the existing alarm panel keeps the explicit buttons). (2) UI — slider drag hijack: each layer row is `draggable` for reorder and the power/speed sliders live inside it, so a longer slider drag escalated into native HTML5 drag-and-drop of the whole row ('dragging like an image'); fixed by bailing the row's onDragStart when the drag originates on an INPUT/SELECT/TEXTAREA (reorder via header/body unchanged). Affected all sliders; surfaced now because Phase A/B added more. Razor PASS (0 CRITICAL/WARNING, 1 harmless NOTE; verified the connect status-read is non-blocking and the alarm gate never auto-clears). Also this session: a thorough resize/rotation AUDIT (owner reported it 'not functioning as intended') — root cause = rotated-object resize operates in screen axes not the object's local axes (headline) + no hover/rotate cursor feedback; full findings feed the resize/rotation rework now at the top of `next`."
  - date: 2026-06-21
    item: "Even-engraving / firing-pattern fix — Phase B of the fill overhaul (relay kerf-evenness-phase-b; released as v0.8.8; physical re-burn recommended). Owner burned the v0.8.6/v0.8.7 maskFill engrave and reported the fill SURFACE was uneven (not flat — interior-vs-edge depth / ridge-zipper) and asked whether the firing pattern needed attention. DIAGNOSED FIRST (owner's call) via a two-track pass — a code + real-G-code trace of how maskFill fires, plus sourced firing-pattern research (saved under ~/marvin/research/laser-engrave-fill-firing-pattern-holes-20260620/). Finding: the cause is constant-power (M3) firing through accel/decel (energy/mm = power÷velocity spikes wherever the head isn't at steady feed — every row reversal, and ENTIRE short slant rows that never reach speed) plus a bidirectional zipper (scanningOffset defaulted 0) — NOT the absence of cross-hatch, which the original Phase B had as its lead and which the diagnosis demoted to optional polish. The plan critic then ground-truthed the build: M4 dynamic power is ALREADY fully wired in maskFill (power_cmd derives from layer.powerMode; mask_fill.rs:301 already emits M4 when powerMode=variable), so B1 was over-scoped — the actual fix is a DEFAULT FLIP, not an engine rewrite (this saved reopening correct cut-firing code). Implemented: engrave/fill layers default to powerMode 'variable' (M4) so GRBL holds energy/mm constant through ramps; M3 kept selectable; verified the load path does NOT rewrite saved layers' powerMode (older files missing it safely map to M3); a $32=0+M4 warning fires at job-generation (not just connect — connect state goes stale); overscan default 2.5→5mm with a 30mm cap; evenness knobs (interval/overscan/bidirectional/scanningOffset/scanAngle/powerMode M3-M4) surfaced in the LayerPanel for fill/fillLine; and a right-sidebar rework (owner UI request) — MaterialLibrary + PropertiesPanel made collapsible (collapsed by default), MachinePanel cap 50→40%, and crucially the LayerPanel's own maxHeight:50% cap LIFTED (Jen caught that the collapsibles alone only half-delivered the 'more room to adjust knobs' ask). Razor PASS (0 CRITICAL/WARNING; the saved-project powerMode data-integrity invariant verified by tracing loadProject, not just trusting the test); Jen CONCERNS → all 3 applied (lift height cap, persistent panel border, CollapsibleSection de-dupe) + a folded load-path regression test. Tests 89→91 Rust + 474→483 JS; tsc/clippy -D warnings/build clean. Deferred: cross-hatch (B4, only if a post-M4 re-burn still shows grain), offsetFill/Clipper2 compound-correctness, Fix-2 winding hygiene (Phase C). The M4 firing change is cut-affecting — a physical re-burn of the same letter is the only true confirmation of the even surface."
  - date: 2026-06-21
    item: "Fill+Line keystone — Phase A of the fill overhaul (relay kerf-fillline-phase-a; released as v0.8.7; physical verify recommended). Owner chose keystone-first (2026-06-21): rebuild the layer model before the parity work so the latter lands on the right foundation. Replaced Kerf's general subLayers[] N-pass stack with a first-class `fillLine` layer mode carrying SEPARATE fill + lineOverlay settings (fill burns light, outline cuts through at its own power/speed) — the LightBurn-idiomatic shape. This STRUCTURALLY retires the parked known-limitation (grouped/traced fill coalesced to one maskFill object dropped the layer's other sub-layer passes): a fillLine layer now emits BOTH a fill (maskFill/fill) CutObject AND a perimeter line CutObject for the same geometry, including on the coalesced maskFill drain, with the line emitted independent of fill success. Critic-caught FAILs folded pre-implementation: (1) the .bak backup gate was pinned formatVersion < 2, but every existing sub-layer file is already v2 — a v2→v3 migration would have written NO backup, making the lossy pathological-stack collapse silent permanent data loss; widened both gates (fileOps/index.ts) to < KERF_FORMAT_VERSION. (2) the Rust optimizer (commands/gcode.rs) grouped CutObjects by layer_index and derived group mode from the first object, so a fillLine layer's fill + line (same layer_index) would interleave under nearest-neighbor — a perimeter could cut before its fill finished and shift the part; fixed by partitioning each layer group fill-ish-before-line (no-op for existing single-mode layers). Save migration v2→v3 (migrateSubLayersToFillLine): clean [fill,line]→fillLine, single-sub flatten, pathological 3+/two-fills collapse-to-fillLine + console.warn (now .bak-recoverable); SubLayer type + the 4 sub-layer store actions removed; gcodeStale tests ported to updateLineOverlay. LayerPanel: SubLayerRow + Add-Sub-Layer/preset buttons removed, 'Fill+Line' mode option + a 'Line Pass' subsection (power/min-power/speed/passes with slider+number controls matching the panel). Plan critic-reviewed (CONCERN → 6 must-fixes folded incl. the 2 FAILs); Razor PASS (0 CRITICAL/WARNING, 15/15 coverage, no Zustand Error-185, all 4 gates independently re-run green); Jen CONCERNS → 2 applied (Line Pass sliders + Min Power row). Tests 86→89 Rust + 451→474 JS; tsc/clippy -D warnings/build all clean. Phases B (even-engraving parity — cross-hatch in maskFill + UI surfacing; per-pass angle already works) and C (Fix-2 winding hygiene) deferred to follow-on relays; offsetFill/Clipper2 compound-correctness deferred (no new dep). Review follow-ups: extract the Rust fill-before-line partition into a shared pub(crate) fn (ordering test currently mirrors it); decide whether fillLine perimeter honors kerfOffset."
  - date: 2026-06-21
    item: "Version consolidation (owner decision) — v0.8.6 / v0.8.7 / v0.8.8 plus the previously-unreleased hole-aware mask-fill were squashed back into a single v0.8.6 release to regain version-number headroom before the next 0.8 push. All commits since the v0.8.5 tag were collapsed into one squashed commit (master force-pushed); the v0.8.6/0.8.7/0.8.8 git tags + GitHub releases were deleted and re-cut as one fresh v0.8.6 (CI-built .dmg/.AppImage/.deb). Pre-squash master tip preserved at the local backup ref backup/pre-squash-20260621 (= old 40567c1) for recovery. Zero code change vs the old master tip — verified the squashed commit diffs only the version strings (0.8.8→0.8.6 in package.json / tauri.conf.json / Cargo.toml / Cargo.lock kerf entry; package-lock was already 0.8.6) and this ROADMAP. The detailed per-feature shipped entries below are retained as the work log; their original v0.8.7 / v0.8.8 version labels are now historical (those releases were folded into v0.8.6)."
  - date: 2026-06-20
    item: "Hole-aware bitmap-mask fill — Phases 0-2 (relay kerf-maskfill-p0-p2; released in the consolidated v0.8.6; physical verify recommended). Fixes TWO visible symptoms with ONE root cause: traced/filled letters were auto-routed to offsetFill (winding-dependent concentric rings), which (1) filled letter counters so the inside of an O / hole in an e burned ~2× through, and (2) dropped one whole thin concave stroke per glyph (H right vertical, N left) when the inward offset self-intersected and remove_self_intersections kept only the larger loop. Diagnosed from source + a deep /research pass on how LightBurn / MeerK40t / Rayforge / LaserGRBL / K40 Whisperer do it — the universal answer is compute the fill region as outer-minus-holes and apply ONE even-odd rule across all contours at once (a counter stays unburned because its two edges flip the scanline parity). Implemented as a tiny-skia even-odd bitmap MASK scanned by the EXISTING image raster engine (reuse, not a new active-edge-table): a pixel mask has no winding dependence (dropout gone), no thin-stroke ring collapse (dropout gone), and native even-odd holes (over-burn gone). Phase 0: tiny-skia 0.12 behind a fail-fast even-odd probe; extracted the image scanner's inner loop into ONE shared scan_mask_to_gcode (binary + grayscale) that BOTH the image-engrave command and mask fill now use — no duplicate scan loop. Phase 1: group-aware fill coalesces a glyph's contours into one CutObject (union bbox feeding the optimizer), including the PDF-import grouping-before-split fix. Phase 2: maskFill dispatch arm; retired the fill→offsetFill auto-route for closed shapes (rectangles keep the AABB fast path); removed the now-moot double-energy warning. Quality story worth keeping: plan critic-reviewed (0 FAIL, 5 must-fixes folded pre-implementation). Razor first returned SPEC_GAP (the scanner extraction had been deferred — required now, since reuse-not-duplicate is the whole reason this architecture beat the vector AET); the delta re-review then caught a CRITICAL the green tests missed — the extraction had introduced a grayscale bidirectional reverse-row regression (used the run's start index where the F4 fix needs the end). Circuit-breaker independent root-cause audit confirmed it was a single isolated line in an otherwise byte-faithful extraction and that the real defect was a false-green test net (two tests asserted any X≥4, satisfied by the forward row alone; the 'golden' test asserted no byte-identity). Fixed with the one-token change PLUS exact-X reverse-row characterization tests in both scanner layers (fail-first proven) and a frozen byte-identity golden snapshot. A separate tsc-only build break (a widened CutMode left buildCutLayer's sub.mode typed string) was caught by the production gate and fixed. Tests 70→86 Rust + 451 JS; tsc/build/lint all clean, full vite build green. Deferred to later PRs: Phase 3 even-engraving parity (interval/overscan/bidi-offset surfaced + cross-hatch + per-pass angle), Phase 4 offset-fill compound correctness (Clipper2-as-a-unit), Phase 5 Fix-2 winding hygiene. Research report + implementation brief: ~/marvin/research/laser-engrave-fill-firing-pattern-holes-20260620/report.md. KNOWN LIMITATION (parked by owner as a design item, not a bug to patch): grouped/traced fill shapes are coalesced into one maskFill object, so sub-layer passes on that layer (e.g. a Fill+Line cut-out) are currently dropped — deferred pending the sub-layers → Fill+Line layer-mode rethink. Does-less, never does-wrong; surfaced by the final pre-merge review."
  - date: 2026-06-20
    item: "Machine-limit / motor-protection hardening (relay kerf-machine-limits) — released as v0.8.8; shipped without on-hardware verification per owner decision (sole user, off-Mac). Closes the failure mode that breaks hardware (head crashing the frame / steppers grinding from out-of-travel moves). Audit found the START gate already blocks out-of-bounds designs (true extents over moves[]), so this pass closes the paths that bypass it. Native-first: lean on GRBL soft limits ($20) as the firmware backstop, with Kerf-side guards as the PRIMARY protection for the large switchless ($22=0) population. Seven workstreams: (A) read $20/$21/$22, track homed-this-session, derive softLimitsActive ($20 && $22 && homed — the ONLY 'protected' signal; $20=1 alone never reads safe), three-state banner + guided switch-aware enable/disable (warns the $22=1 power-on-homing-lockout consequence, requires a limit-switch affirmation, reversible); (B) parse WCO from status + surface work-offset warning + honest Set Origin/Clear-offset (warn-only — the $23 machine-space sign math was deliberately deferred as a coin-flip without 2-config hardware); (C) FRAME reuses START's extracted isWithinBounds; (D) jog travel-clamp + alarm refusal (skips clamp on unverified/WPos machines to avoid mis-clamp); (E) workspaceVerified (set only when $130/$131 actually written) blocks START/FRAME against the fictional 500×300 default, with a first-class confirm-bed-size escape hatch; (F) mid-job ALARM auto-stops the job via the send()-response/unsolicited path (the status poll is suspended during jobs); (G) Home button gated on $22. Plan critic-reviewed (CONCERN → 7 fixes folded incl. the false-safety banner, switchless handling, F-trigger correction, fail-closed gate). Razor PASS after a SPEC_GAP (the guided enable/disable flow was missing) + 2 WARNINGs (FRAME unverified-bed gate, jog WPos mis-clamp) were fixed and a focused re-review confirmed the mid-job ALARM auto-stop fires on both paths with no leak. Jen: 5 cosmetic concerns applied (incl. distinguishing the two amber warning states for safety legibility). Tests 408→448 JS (all pure-logic; $23 sign correctness is hardware-only, out of scope), tsc/build clean. No Zustand Error-185 selectors in the new MachinePanel UI."
  - date: 2026-06-20
    item: "Speed unit → mm/min canonical + S-Value Max ($30) calibration (relay kerf-speed-mmmin) — released as v0.8.7; shipped without on-hardware verification per owner decision (sole user, off-Mac). Root cause (verified on real hardware, not a bug): Kerf stored speed in mm/s, so typing LightBurn's proven 480 mm/min ran the head at 480 mm/s = 28,800 mm/min — 60× too fast and therefore 1/60th the energy per mm (energy/mm = power÷speed), which read as both 'too fast' and 'too weak'. Hard-switched the canonical unit to mm/min everywhere: removed the input ×60 at the three boundary sites (vector gcode_gen, image_gcode_gen, MaterialTest) while deliberately KEEPING the output-side /60 in the time estimator (operates on mm/min moves for accel math — a trap two independent readers tripped on); ×60'd all defaults (DEFAULT_LAYERS, ~18 material presets, sub-layer seeds, and the two hardcoded store addSubLayer/addSubLayers speed:20 defaults the plan-critic caught as a 60×-too-slow char/fire risk), relabelled all UI + G-code comments mm/s→mm/min, raised input ranges. Saved-file safety is the spine: KERF_FORMAT_VERSION 1→2 with the load-time migration restructured into PER-STEP version gates (geometry bake stays <1 so it never re-runs and re-corrupts v1 files; new guarded, can-not-throw migrateSpeedToMmMin runs <2 and ×60s layer/sub-layer/material speeds; formatVersion stamped only after it returns; one-time .bak of the original bytes on first migrating save; speed forward-incompat documented). S-Value Max surfaced: persisted to localStorage and hydrated at store-init (closes the silent default-1000 4×-overpower window before connect), firmware $30 still wins on connect (logs the diff), new editable MachinePanel field, and the GRBL dialog now syncs the store on $30/$32 writes with a laser-correct label. Tests 392→408 JS + 67→70 Rust (incl. the explicit 480 mm/min → F480 LightBurn-parity case, migration double-convert/skip guards, and a rebuilt non-tautological geometry-gate test proven by gate-widening). Plan critic-reviewed (CONCERN → 5 must-fixes folded pre-implementation). Razor PASS after fixing 3 WARNINGs it caught (image-engrave time estimate was 60× off post-switch, silently disabling the >30min job warning; two stale mm/s G-code comments; one tautological test). Jen: 3 cosmetic concerns applied."
  - date: 2026-06-18
    item: "Layer-change root-cause fix + fluid movement + top-left origin defaults (relay kerf-layer-snap-defaults): moving a traced group (or a nested letter) to another layer now actually propagates. The earlier c70b37a recursion collected child ids correctly, but the shared writers updateObjects/updateObject mapped only the TOP-LEVEL objects array, silently dropping every nested partial — so letters kept their engrave color on canvas AND the cut preview still engraved them (each leaf is rendered/gcoded by its own stroke/layerIndex). Both writers now route through one recursive applyPartialsDeep (reference-identity-preserving for unchanged subtrees; applies a partial ONLY to explicitly-mapped ids, so it never cascades a group's write onto children — drag/rotate/scale hot path provably unaffected); moveObjectsToLayer's id-collector made unbounded-depth to match. Grid snapping now defaults OFF (fluid movement; Snap toggle retained in View menu / status bar) and new projects default to origin top-left + start-corner top-left (load fallbacks deliberately left at bottomLeft/false so existing saved projects load at the origin they were designed with — only fresh sessions get the new default). Tests 383→392 JS (incl. a non-tautological initial-defaults assertion). Razor PASS (0 CRITICAL/WARNING/SPEC_GAPS; 2 NOTE, 1 fixed). Plan critic-reviewed (CONCERN → 3 must-fixes folded pre-implementation: fixed both shallow writers not just the plural, recursive collector, corrected test-sweep enumeration)."
  - date: 2026-06-14
    item: "Fortification W4 — re-audit fixes + editing correctness (relay kerf-fortify-w4-editing, W4a: originTop serialization, rotated image binary Y, locked images, MaterialTest S-value/errors, powerScale images, power_min vector; W4b: F28/F29/F30 — booleans on rotated shapes with hole preservation, flip mirrors geometry, rotation-aware align/distribute/marquee). Tests 351→369 JS. Razor PASS_WITH_WARNINGS (0 CRITICAL)."
  - date: 2026-06-14
    item: "Fortification W3b — machine robustness + work-loss prevention (relay kerf-fortify-w3b-robustness, F18/F19/F26 from the cut-path audit): serial port gated to one sender during active jobs — Console, Set Origin, and Material Test blocked while streaming (was: unguarded concurrent sends including G92 mid-job); job-complete now waits for machine Idle state, status regex handles WPos/$10=0 machines and Hold/Door substates, poll interval cleanup prevents stacking on disconnect (was: complete on last-ack with head still moving, WPos machines showed no position, poll leaked); Open-Recent checks unsaved changes, crash recovery has no arbitrary 24h expiry, corrupt project files surface errors (was: one-click work loss, overnight recovery deleted, corrupt files silent no-op). Tests 340→351 JS. Razor PASS."
  - date: 2026-06-14
    item: "Fortification W3a — G-code safety + machine interlocks (relay kerf-fortify-w3a-safety, F8/F9/F10/F11/F16 from the cut-path audit): offsetFill turns laser off between concentric rings (was: single M3 before all rings — G0 rapids fired the laser with $32=0); image G-code includes its own G21/G90/M5 preamble (was: emitted before the vector preamble, inheriting stale modal state); scan angle rotates the scan direction within the shape with full corner coverage (was: rotated the AABB — 45° on a square missed corners); locked objects now included in G-code with info message (was: silently excluded); pause sends M5 to prevent beam dwell, Frame prepends M5, e-stop reports honestly on send failure. Tests 338→340 JS, 53→56 Rust. Razor PASS_WITH_WARNINGS (0 CRITICAL, 2 WARNING: M3/M4 resume awareness, missing F16 unit tests)."
  - date: 2026-06-14
    item: "Fortification W2b — import fidelity (relay kerf-fortify-w2b-imports, F21/F22/F23/F25/tokenizer/F7-carryover from the cut-path audit): PDF imports at correct physical size regardless of render DPI (was: 156% at 150 DPI); PNG reads embedded pHYs DPI metadata (was: hardcoded 96 DPI — 300 DPI scans imported 3.1× too large); rotated SVG rect/ellipse import as path objects preserving their geometry (was: collapsed to axis-aligned AABB — 45° rect became a square); DXF Y-axis flipped to match screen coordinates, $INSUNITS scaling applied, LWPOLYLINE bulge converted to arc points, unsupported entities surfaced (was: mirrored, unscaled, chords, silent drops); SVG arc tessellation adapts to radius for smooth curves at any scale (was: fixed 11.25°/seg); SVGO concatenated arc-flag parsing fixed; Z-after-number tokenizer infinite loop fixed; containment-based inner-first replaces area heuristic for cut ordering. Tests 319→338 JS, 49→53 Rust. Razor PASS_WITH_WARNINGS (0 CRITICAL, 2 WARNING)."
  - date: 2026-06-14
    item: "Fortification W2a — G-code pipeline correctness (relay kerf-fortify-w2a-gcode, F3/F4/F5/F6/F7 from the cut-path audit): fill mode on non-rectangular shapes auto-routes to offset fill with a warning (was: scanned the AABB — an ellipse burned a solid rectangle); grayscale bidirectional reverse rows now place pixels at correct X positions (was: offset by the full run width, burning left of the image); image rotation and mirror transforms now reach the G-code (was: rotation accepted but unused, mirror never sent — back-of-acrylic workflow burned unmirrored); kerf offset direction is winding-independent with correct miter scaling at corners, and applies to rect/ellipse (was: direction inverted for CW winding, corners under-offset ~29%, primitives bypassed); cut ordering respects user-set layer sequence (was: fills always before cuts regardless of layer order). Known deferred: containment-based inner-first (area heuristic retained). Tests 308→319 JS, 43→49 Rust. Razor PASS_WITH_WARNINGS (0 CRITICAL, 2 WARNING)."
  - date: 2026-06-14
    item: "v0.7.1 — macOS 12 compatibility (deployment target 10.13, WebGL force, CSP unsafe-eval, safari15 build target, error boundary), layer-object discoverability (Properties panel layer dropdown, LayerPanel object counts + objects list, shared moveObjectsToLayer action, keyboard 1-6 stroke fix), group resize (scalePartial recurses into children), device origin top-left (negated G-code Y for machines homing top-left, preview match, bounds check). Tested on physical laser — cutting confirmed. Two Zustand useShallow selector infinite-loop fixes (React Error 185)."
  - date: 2026-06-12
    item: "Fortification W1c — cut geometry fidelity (relay kerf-fortify-w1-geometry, F2/F20/F12 from the cut-path audit): curves now cut as curves — bezier paths adaptively sampled to a 0.05mm chord tolerance at G-code time, closing segments included (was: handles stripped, every curve cut as straight chords — a 4-anchor circle cut as a diamond); compound SVG paths (donuts, text glyphs, traced shapes) import as grouped per-contour objects via an in-parser state-preserving subpath split, so cuts contain no bridge segments through the workpiece (legacy concatenated imports: re-import to repair — boundaries aren't recoverable); the silent JS G-code fallback is deleted per decision — Rust-engine failure now surfaces loudly and blocks START/FRAME instead of cutting degraded physics; svgExport flattens groups (compound imports no longer vanish on export) and serializes closing curves. Known Wave-2 handoffs: fill mode scans per-object bboxes, so split compound shapes receive 2x energy in hole regions (warned at generation) until hole-aware fill (F3); kerf direction on split hole rings is winding-dependent until F6. Tests 270→308 JS. Plan critic-looped 3 rounds; Razor PASS, fixture tripwire mutation-verified."
  - date: 2026-06-11
    item: "Fortification W1b — path positioning (relay kerf-fortify-w1-position, F1 from the cut-path audit): imported/traced artwork can now actually be moved — drag, nudge, numeric X/Y, paste, align, distribute, arrays, auto-nest, and group-move all move path/line geometry on screen AND in the cut (was: transform-only writes that neither renderer nor G-code read; a day-one defect masked for primitives, with silent model corruption on every attempt). Pure move/scale invariant helpers (transform bbox ≡ anchors-only points bbox) wired through every writer including undo closures; group child points made group-local with ONE shared compose function for Viewport+G-code; resize joins the invariant (incl. rotated paths + zero-target clamp); versioned load-time migration repairs corrupted project/recovery files through a single wrapper over all four loaders, preserving exactly what the user saw (nested legacy groups rebased by composed world origin). Tests 180→270 JS. Plan critic-looped 3 rounds (11 blocking corrections); Razor PASS + delta re-review PASS, mutation checks verified empirically."
  - date: 2026-06-11
    item: "Fortification W1a — machine-control trust spine (relay kerf-fortify-w1-machine, from the 2026-06-09 cut-path audit): GRBL streaming now survives real jobs — wait-for-terminal read pump with per-second liveness probing replaces the 1s-timeout-treated-as-ack that desynced any cut segment >1s (RX-overflow/dropped-character risk with laser firing); all serial commands async with a dedicated non-blocking realtime port handle (e-stop can never queue behind an in-flight line; resequenced hold→reset→verified-M5); persistent reader ends swallowed ALARMs, ALARM now a recognized terminal that stops jobs without an error volley; classified pre-write drain kills the stale-ack class; autoConnect reads $30/$32/$120-131 identically to manual connect (was: silent defaults — 4x overpower risk on $30=255 machines); stale-G-code gate completed (layer/sub-layer/workspace/start-corner/S-max/undo/z-order edits all stale, START+FRAME block until regenerate) and pre-flight+Frame validate true G-code extents from moves[] (rotation/overscan/lead-in included; Frame Y-flip bug fixed, empty-moves guarded). Tests 127→180 JS + 25→43 Rust. Plan critic-looped 3 rounds (18 folded corrections); Razor PASS + delta re-review PASS with empirical mutation testing."
  - date: 2026-06-06
    item: "Code-refresh Phase 3b — SVG-parser dedup via delete-only (relay kerf-refresh-p3b-components): the duplication existed only because svgImport.ts's importSvgContent parser was dead code (the dialog's parser is the live one). Deleted the dead parser + its 17-symbol exclusive call-graph (−535 lines), kept parsePathD + chain; live import path byte-identical. Zero behavior change. Scope chosen via a 3-round critic loop that caught an inverted premise (round 1), a false-confidence characterization-test input + barrel landmine (round 2), then the proportionality insight that delete-only reaches the same end-state as full extraction at zero risk (round 3). Full lib-extraction deferred."
  - date: 2026-06-06
    item: "Code-refresh Phase 3a — store/logic refactors (relay kerf-refresh-p3a-store): unified object/selection mutation through one applyObjects helper in a new leaf storeHelpers.ts (structurally prevents the selectedSet-desync class), deduped the undo image-strip machinery (pushObjectsUndo), collapsed the four boolean ops (runBoolean) and four z-order actions (withZOrder). Behavior-preserving — proven by 16 new characterization tests (z-order had zero coverage before), which Razor mutation-tested to confirm non-tautological. 127 JS tests."
  - date: 2026-06-06
    item: "Code-refresh Phase 2 — cleanups (relay kerf-refresh-p2-cleanups): removed dead code (optimize_cut_order, previewProgress, setObjects, getActiveHandle, Toolbar icon, importDxfContent dup); ARCHITECTURE.md doc-sync (offsetFill 3rd mode, pdfImport.ts, store field count); shared machine-state display constants (MachinePanel now colors check/door/home/sleep); paste IDs via generateId; typed the pdf.js ref; added eslint + prettier with a passing lint gate (0 errors, 51 warnings as a tracked backlog). Behavior-preserving."
  - date: 2026-06-06
    item: "Code-refresh Phase 1 — correctness + safety net (relay kerf-refresh-p1-correctness): D4 loadProject leaked the prior project's undo stack / G-code / path; D5 convertToPath distorted rounded-rect corners (spurious bezier handles on straight edges); D6 svgExport dropped rotation; D7 parsePathD smooth-curve reflection used a stale control point. Plus first-ever regression coverage for the two biggest untested files (gcode_gen.rs Y-flip/perforation/tabs/lead-in, toolHandler geometry helpers), connection.ts GRBL parsing/auto-disconnect/e-stop, and the undo image-strip invariant. 46 new tests (111 JS + 25 Rust)."
  - date: 2026-06-05
    item: "Bugfix (code-refresh audit, relay kerf-bugfix-d1-d3) — D2 group rotation now composed into children in G-code AND preview (was silently dropped; cut-affecting); D1 selectedSet kept in sync with selectedIds (was stale, broke hit-testing); D3 group children re-render live during transform. Known limitations: asymmetric path with its OWN rotation inside a rotated group has a bounded few-mm pivot offset (preview==cut, not a mismatch); group RESIZE not propagating to children is a separate deferred bug."
  - date: 2026-06-01
    item: v0.6 — Variable Text + Auto-Nesting — template serialization, CSV merge, skyline bin-packing; plus perf pass (drag/pan/render loop), competitive polish (preset quick-apply, connection state, frame promotion, job timer, layer shortcuts, error guidance), code-health refactor (released as v0.6.0)
  - date: 2026-05-19
    item: v0.5 — Advanced Engraving — power curve editor, newsprint dither, dither preview, offset fill, flood fill, multi-criteria cut ordering, start corner, PDF import
  - date: 2026-05-18
    item: v0.4 — Production-Ready Core — layer reorder, power scale, scan angle, auto-save, onboarding, production audit (27 tests, ARIA, Pixi cache, undo fix)
  - date: 2026-05-15
    item: Phase 1-3 — Drag-drop import, SVG layer mapping, image import dialog, trace preprocessing pipeline, connection auto-detect, job progress
  - date: 2026-05-15
    item: Phase 4 (partial) — Keyboard shortcut overlay, zoom presets, security hardening, animated cut preview (play/pause/scrub/speed), object snap guides (edge/center alignment)
  - date: 2026-05-14
    item: CI/CD — GitHub Actions build pipeline, .dmg/.deb/.AppImage releases
  - date: 2026-02-22
    item: Safety hardening — emergency stop, GRBL settings, S-value scaling, pre-flight checks
  - date: 2026-02-22
    item: Optimizer ordering, DXF ARC import, text tool placement, rotated fill engraving
  - date: 2026-02-20
    item: Initial CAD/CAM core — G-code engine, engraving pipeline, image tracing (vtracer)
---

# Kerf v2 — Roadmap

Free, open-source laser cutter app. Import your design, organize it
onto layers, connect your laser, and send. Three steps, zero friction.

## Philosophy

**Do fewer things perfectly.** Every OSS laser tool that tried to
replicate LightBurn's breadth either died (LaserWeb, 2018) or became
a cluttered mess. Kerf's advantage is focus: a clean workflow for
people who design in other tools and need to get that design onto
material with a laser.

**The core loop:**

```
Import (SVG/PNG/DXF) → Trace if raster → Assign to layers → Preview → Send
```

**Not building:** parametric CAD, AI generation, 3D modeling, CNC
milling, or anything that dilutes the core loop. The drawing tools
that exist (rectangle, ellipse, pen, text) stay for quick additions
-- they don't need to become Illustrator.

## Gap Analysis vs LightBurn (May 2026)

LightBurn ($99 Core / $199 Pro) is the commercial benchmark. Their moat
is not any single feature but 14 years of integration polish. Kerf's
moat is free, modern stack, cross-platform, focused.

**Architecture-complete (data model ready, UI needs work):**
Overcut, lead-in/out, overscan, bidirectional, cross-hatch, scanning
offset, tabs, kerf offset, perforation, sub-layers, material library,
dithering (6 algorithms + grayscale), image adjustments, node editing,
Boolean ops, array tools.

**Tier 1 gaps (workflow-blocking) — all closed, v0.4:**

- ~~Animated cut preview~~ (v0.4 — can't verify order before burning material)
- ~~Object snapping~~ (v0.4 — snap to edges/centers of other objects)
- ~~Auto-read workspace from GRBL $130/$131~~ (v0.4)
- ~~Recent files + auto-save recovery~~ (v0.4)
- ~~Layer reorder~~ (v0.4 — controls cut sequence, safety-critical)

**Tier 2 gaps (productivity/quality):**

- ~~Offset Fill mode~~ (v0.5)
- ~~Scan angle + rotation between passes~~ (v0.7 — F10, LayerPanel scanAngle/angleIncrement)
- ~~Cut planner: multi-criteria ordering, flood fill, choose corner~~ (v0.5)
- ~~Power Scale per shape~~ (v0.4)
- ~~Grayscale power curve~~ (v0.5)
- ~~PDF import~~ (v0.5, raster; vector extraction pending)
- Material library UX (export/share/merge, ship defaults)
- DXF layer mapping (every DXF entity still imports flat onto `activeLayerIndex`,
  no per-DXF-layer/color mapping) + SPLINE entity support (LWPOLYLINE bulge
  arcs shipped in F23; true SPLINE was never handled) — never shipped

**Tier 3 gaps (advanced/pro — post-v0.5):**

- Camera system (overlay + calibration + print-and-cut)
- Variable text / serialization (CSV merge, serial numbers)
- Rotary axis (chuck + roller, Y-axis substitution)
- Multiple machine profiles
- Text on path
- Auto-nesting (bin-packing)
- Network streaming

**Quality/polish gap:**

- Feedback density (state communication throughout UI)
- Error recovery (guided resolution from GRBL alarms, USB disconnect)
- Documentation (zero user-facing docs currently)
- Onboarding (no first-launch guide)
- Time estimation accuracy (doesn't account for acceleration curves)

## Competitive Position

Based on landscape research (May 2026):

| Tool      | Status                 | Stack                        | Laser-first?     |
| --------- | ---------------------- | ---------------------------- | ---------------- |
| LightBurn | Commercial ($104-$209) | Native C++                   | Yes              |
| Rayforge  | Active (201 stars)     | Python/GTK4                  | Yes              |
| LaserGRBL | Active                 | C#/.NET, Windows-only        | Raster only      |
| MeerK40t  | Maintenance mode       | Python/wxPython              | Yes, K40-focused |
| LaserWeb4 | Dead since 2018        | JS/Electron                  | Was              |
| bCNC      | Active (1.7k stars)    | Python/Tkinter               | No (CNC)         |
| Candle    | Active (1.6k stars)    | C++/Qt                       | No (CNC)         |
| **Kerf**  | **Active**             | **Rust/Tauri/React/Pixi.js** | **Yes**          |

Kerf's stack (Tauri + Pixi.js) is the only modern native-performance
architecture in the OSS space. Rayforge is the nearest competitor but
GTK4 feels non-native on macOS. Everyone else is either dead,
CNC-first, platform-locked, or maintenance-mode.

**The gap nobody has filled:** a laser app that feels like a real
macOS/Windows/Linux app, not a hobby project. That's the opportunity.

---

## History

The roadmap used to track Phase 1 (Import & Trace), Phase 2 (Layer Workflow),
Phase 3 (Send & Control), and v0.4 (Production-Ready Core) here as detailed
sub-numbered checklists. All four shipped, long ago — the checkboxes just
never got ticked as the work landed, so the lists sat there as dozens of
stale `[ ] ` items contradicting this file's own frontmatter. Nearly
everything on them is done; the two known exceptions (DXF layer mapping and
SPLINE entity support, from the old 1c "DXF Import Cleanup" list) never
shipped and are carried forward as a Tier 2 gap above. With that carve-out
noted, the checklists are retired in favor of a pointer:

**The authoritative shipped history lives in this file's YAML frontmatter**
(the `shipped:` list at the top) — one dated entry per relay, with root-cause
detail, the fix, and the review verdict (Razor/Jen PASS, test counts). If you
want to know when object snapping landed or what the cut-order fix actually
changed, that's where the real record is. This body only tracks what's
_upcoming_.

---

## v0.5 — Advanced Engraving (Shipped 2026-05-19)

_Make photo/image engraving competitive with LightBurn output quality._

- [x] Offset Fill mode (concentric paths following shape contour)
- [x] Flood Fill (proximity-based non-sequential scanning)
- [x] Grayscale power curve editor (non-linear per-shade mapping)
- [x] Newsprint / halftone dithering algorithm
- [x] Image engraving preview (show dither result before sending)
- [x] Cut planner: multi-criteria ordering (layer → group → priority)
- [x] Cut planner: choose corner (consistent start point)
- [x] PDF import (raster via pdf.js; vector extraction planned for v0.6)

---

## v0.6 — Production Features (Shipped 2026-06-01 as v0.6.0)

_Shipped the first two milestone items. Camera, rotary, and the
remaining items moved to v0.7 and v0.8._

- [x] Variable text / serialization (serial numbers, CSV merge, template workflow)
- [x] Auto-nesting (skyline bin-packing for material efficiency)

Also landed in this release: a performance pass on the
drag/pan/render loop (batched updates, dirty tracking, object map,
content-hash reflow) and competitive polish (preset quick-apply,
connection state, frame promotion, job timer, layer shortcuts,
guided error recovery), plus a code-health refactor.

---

## v0.7 — Fortification (Current; v0.7.0 = Wave 1, released 2026-06-12)

_Reliability over features: the 2026-06-09 cut-path audit found 31 defects between
"design on screen" and "laser moves." Four waves, each critic-looped + Razor-gated._

- [x] Wave 1 — trust spine: streaming protocol, e-stop isolation, autoConnect settings,
      stale-G-code gate (W1a); path positioning + corrupt-file migration (W1b); curve
      sampling, compound-path splitting, JS-fallback deletion (W1c) — **v0.7.0**
- [x] Wave 2a — G-code pipeline: fill-shape interim (F3), grayscale-bidi (F4), image
      rotation/mirror (F5), kerf direction/winding/primitives (F6), cut ordering (F7)
- [x] Wave 2b — import fidelity: SVG rotated primitives (F22), DXF Y-flip/units/bulge (F23),
      PDF/image DPI (F21), sampler flatness hardening (F25), tokenizer loop,
      containment-based inner-first (F7 carryover)
- [x] Wave 3a — G-code safety + interlocks: offsetFill per-ring M5 (F8), image preamble (F9),
      scan angle rotated boundaries (F10), locked objects included (F11), pause/frame/e-stop
      safety (F16)
- [x] Wave 3b — robustness + work-loss: single-sender gate (F18), state truth (F19),
      work-loss cluster (F26)
- [x] Wave 4 — re-audit fixes (originTop, rotated image Y, locked images, MaterialTest,
      powerScale images, power_min) + editing correctness: booleans (F28), flip (F29),
      rotation-aware bounds (F30)
- [x] Final re-audit + production pass — PASSED 2026-06-15 (0 blockers, 8 LOW residuals)

---

## v0.8 — Fortification (Released 2026-06-15)

_Reliability over features: the 2026-06-09 cut-path audit found 31 defects between
"design on screen" and "laser moves." Four waves, 9 relays, 36 total fixes.
Final production audit PASSED with 0 blockers. Tests 127→369 JS, 25→56 Rust._

---

## Hardening & Efficiency Program (2026-07)

_Full plan: plan file not found (searched 2026-09-25). Seven phases, ~11-14
relays, current tracked work. Thesis: the project's real bottleneck isn't
code, it's hardware-gated verification — every release queues on Lee's laser
time. The keystone is a GRBL simulator that makes the streaming stack
CI-testable, so only TWO owner laser sessions are needed for the whole
program._

- **Phase 0 — Deck clearing.** Goal: mechanical backlog + release hygiene —
  devtools out of release builds, tokio feature trim, dead npm deps removed,
  a version-sync script + CI drift guard, two one-liner cleanups, a timeboxed
  lint burn-down, and this ROADMAP rewrite. Risk: minimal. Laser time: none.
- **Phase 1 — GRBL simulator + test spine.** Goal: a two-stage-buffer GRBL
  simulator (RX buffer → line parser → planner queue) with fault injection,
  plugged into the existing `Box<dyn SerialPort>` seam, plus a golden
  G-code snapshot corpus so the generator and the streaming stack are both
  CI-provable for the first time. Risk: low — test-only, no production path
  touched. Laser time: none.
- **Phase 2 — Streaming rework + recovery UX.** Goal: replace the
  one-line-per-round-trip send loop with GRBL character-counting flow
  control (keeps the 128-byte RX buffer full — the fix for dense-segment
  engrave stutter), re-plumb pause/resume around the laser-off contract, and
  hard-gate `$32` laser mode at job start instead of warn-only. Risk:
  HIGHEST in the program — this changes real machine behavior, and the
  abort volley must preserve the F13 fix's realtime-`!` → settle →
  realtime-`0x18` ordering exactly, or it recreates the beam-dwell deadlock
  that ordering was built to prevent. Laser time: **owner session #1**
  (~30-45 min) — dense-engrave A/B (old vs new streaming), pause/resume/stop,
  a deliberate bad-line abort, stall-threshold tuning, transcript capture.
- **Phase 3 — Efficiency: IPC + preview + interaction + bundle.** Goal: stop
  shipping `moves[]` as a parallel heap-string JSON array over IPC, cache
  decoded images by hash instead of re-sending base64 on every regenerate,
  stop the JobPreview rAF loop from redrawing every move every frame, and
  code-split the ~13 eagerly-bundled dialogs. Risk: low-medium, gated on
  emitted G-code staying byte-identical to Phase 1's goldens. Laser time:
  none.
- **Phase 4 — Geometry correctness debt.** Goal: fix the long-standing Fill
  Phase C winding-hygiene carry-over and offsetFill's compound-shape
  correctness (decides whether Clipper2 becomes a dependency), plus the
  kerf-offset-on-fillLine-perimeter design. Risk: medium-high — this phase
  _deliberately_ changes cut output, so the safety net is a reviewed
  golden-diff plus new fixtures pinning the corrected behavior, not
  byte-identical goldens. Laser time: **owner session #2** (~15 min) — scrap
  cuts of the fill/offset fixtures.
- **Phase 5 — UI structure, a11y, component tests.** Goal: fix the 5 dialogs
  missing focus-trap/escape handling, decide on a shared ModalShell across
  the ~16 hand-rolled overlays, add component tests for the biggest
  untested surfaces (MaterialTestDialog, PropertiesPanel, PowerCurveEditor,
  the PDF import path), and characterize `toolHandler.ts` before ever
  splitting it. Risk: low. Laser time: none.
- **Phase 6 — Adoption.** Goal: README + user quickstart/troubleshooting
  docs, a Windows CI build target, community preset-sharing groundwork.
  Enters only on Lee's go (gate D3) and is severable from the rest of the
  program. Risk: low code risk, but the Windows target ships as an
  untested beta — there's no Windows hardware in this program to verify
  serial/COM/DTR behavior against. Laser time: none.

**Decision gates:**

| Gate | When          | Question                                           | Default                                                                                             |
| ---- | ------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| D1   | Phase 2A      | Ship the sim as a hidden connectable demo port?    | Yes (cheap; attacks the bottleneck)                                                                 |
| D1c  | Phase 2 ship  | Default streaming mode at release                  | `perLine` (unproven pump never ships as a laser's default); flip to `buffered` post-session-#1      |
| D1b  | End Phase 3   | Remove the `perLine` legacy path?                  | Yes, iff session #1 passed AND the A/B showed the buffered win; keep it if A/B showed no difference |
| D2   | Phase 4 entry | Clipper2 dependency; kerfOffset-on-fillLine design | Lee + architect call                                                                                |
| D3   | Phase 6 entry | Public-adoption push?                              | Deferred until Lee says go                                                                          |
| D4   | Post-program  | v0.9 Camera & Rotary                               | Deferred; hardware unconfirmed                                                                      |

---

## v0.9 — Camera & Rotary (Parked — decision-gated)

Gate D4: only enters planning after Lee confirms the camera/rotary hardware.

- [ ] Camera alignment (USB webcam, calibration wizard, overlay)
- [ ] Print-and-cut registration (two-point alignment)
- [ ] Rotary axis support (chuck + roller, Y-axis substitution)

---

## v1.0 — Profiles, Text & Community (Parked — decision-gated)

Gate D3: only enters planning once the Hardening & Efficiency Program reaches
Phase 6 and Lee green-lights a public-adoption push.

- [ ] Multiple machine profiles (switch between setups)
- [ ] Text on path (arbitrary curve following)
- [ ] Community material library (online preset sharing)

---

## What We're NOT Building

These are deliberate exclusions, not oversights:

- **Full CAD/parametric design** — use Illustrator/Figma/Inkscape
- **AI-generated designs** — gimmick, not workflow
- **3D modeling or simulation** — laser cutting is 2D
- **CNC milling support** — different tool, different workflow
- **Multi-firmware support** — GRBL only, do it well
- **Built-in font rendering** — trace from PNG instead

## Architecture

```
┌─────────────────────────────────────┐
│  React + Pixi.js (frontend)        │
│  Zustand store, Tailwind CSS       │
│  Canvas rendering, UI panels       │
├─────────────────────────────────────┤
│  Tauri IPC bridge                   │
├─────────────────────────────────────┤
│  Rust backend                       │
│  - Serial/GRBL communication        │
│  - G-code generation + optimizer    │
│  - Image tracing (vtracer)          │
│  - Dithering engine                 │
│  - File I/O                         │
└─────────────────────────────────────┘
```

## Parking Lot — every deferral, one index

This is the single entry point for named-but-unscheduled work.

Rule: a deferral is recorded here or it does not exist. The detailed sections below are kept
verbatim and are not to be edited into summaries — this index points at them.

- **An alarm that ends a job sends no stop (open decision, 2026-12-31).** See item 1 of
  `### Deferred from wave 1 and the owner round (2026-12-31)` below.
- **Cmd+Q from the macOS menu asks first, unproven on a Mac (2026-12-31).** See item 2 of the same section.
- **Wave 1 and owner-round leftovers (2026-12-31)**: machine and safety, Machine Settings, kerf, import,
  saving, layers, windows and test gaps. See the same section.
- **Job time estimates run short (Lee, 2026-12-15)**: "the time estimates are inaccurate. They're often
  underestimating how long these are actually going to take." Seen on the BAG shop-sign engrave boards. The
  known gap is in the quality list above (no acceleration curves in the estimator); the estimator's /60 on
  mm/min moves is protected (v0.8.7 note). Fix wants real job timings against estimates first.
- **Open-source packaging (Lee, 2026-12-15, wants to start the week of 2026-12-21)**: the repo is already public
  (github.com/ToastedandTripping/kerf, MIT). Lee: "package up and open source the project ... maybe people will
  contribute their own time and effort and even improve the product themselves". Owed: user-facing README and
  install docs (the quality list says zero user docs today), a contributing guide, issue templates, release
  binaries people can download, and a pass for anything personal or SSC-specific in the tree.
- **Deferred from kerf-canvas-moves (2026-12-26)**: (1) a Snap to Objects switch in the View menu, after
  UI polish A10; holding Cmd or Ctrl during a drag covers it until then. (2) Scrolling and pinch behaviour on a
  trackpad (closed 2026-12-31, kerf-own-trackpad, owner check owed). (3) Space pressing a focused button
  (closed 2026-12-31, kerf-access-first).
  The review's leftovers: see `### Deferred from kerf-canvas-moves (2026-12-26)` below.
- **Turned, angled and curved fills can burn the wrong area (2026-12-26)**: four engine faults found by reading
  while the canvas tint was built (closed 2026-12-31, kerf-turned-tint: the fill burns inside the outline,
  pinned by golden 17; owner check owed). See `### Deferred from kerf-layer-colours (2026-12-26)` below.
- **Canvas tint and selection leftovers**: grouped outlines with holes show no tint, and other display items. See
  `### Deferred from kerf-layer-colours (2026-12-26)` below.
- **STOP leftovers (B1a, B1b, B2, B3 and the first click)**: the first click unproven on the Mac, no guard on file dialogs
  yet, and stop and reconnect notes. See `### Deferred from kerf-stop-reachability (2026-12-26)` below.
- **File > New and console leftovers**: saved speeds not repaired, and others (items 1, a file's bed carried
  on as verified, and 5, the recovery file after Don't Save, closed 2026-12-31). See
  `### Deferred from kerf-files-first (2026-12-26)` below.
- **Import leftovers**: SVG features ignored without a word, alarm not counted as busy, and window polish
  (item 6, one file at a time, closed 2026-12-31). See
  `### Deferred from kerf-import-first and kerf-import-polish (2026-12-27)` below.
- **npm audit findings before the next release (2026-12-31)**: shipped packages show 0 advisories;
  development tools show 2 critical and 8 high, to be named again before a release. See
  `### Deferred: npm audit findings (2026-12-27)` below.
- **Number box, preset and undo leftovers**: numbers already saved are not repaired, and others (item 1: the
  Material Test, QR and Nesting boxes are closed 2026-12-31; the Properties boxes still store every key as it
  is typed). See `### Deferred from kerf-layers-first and kerf-preset-pick (2026-12-27)` below.
- **pdfjs loading task never destroyed (Razor N2 on the v0.8.32 security fold)** (closed 2026-12-31,
  kerf-w1-pdf).
- **No test exercises real pdfjs (Razor N3)**: the unit suite mocks pdfjs-dist. The evidence for the
  operator-list format Kerf decodes is two browser runs that are not committed: the v5/v6 comparison of
  2026-11-27, and one turned page with a stamp, imported as lines on 2026-12-31. A committed fixture PDF with a browser test would pin it.
- **v0.9 — Camera & Rotary** — parked behind gate D4 (hardware unconfirmed). See
  `## v0.9 — Camera & Rotary (Parked — decision-gated)` above.
- **v1.0 — Profiles, Text & Community** — parked behind gate D3. See
  `## v1.0 — Profiles, Text & Community (Parked — decision-gated)` above.
- **Deliberate exclusions** — see `## What We're NOT Building` above.
- **Phase 2 (character-counting streaming rework)** — designed, not started; blocked on owner
  hardware verification. See `## Hardening & Efficiency Program (2026-07)` above.
- **Gate D2 — Clipper2 dependency + kerf-offset-on-fillLine (Phase 4 entry)** — undecided;
  "Lee + architect call". See the gate table in `## Hardening & Efficiency Program (2026-07)`.
- **Absence-inference defaults across the file and FFI boundaries** — five named sites where a missing
  field is read as a decision rather than as missing. Two produced real defects on 2026-09-10 (the
  `lineOverlay` power-mode inference, in both directions). The one that matters most is unfixed:
  `fileOps/index.ts:617-620` and `:652-655` default a missing sub-layer `power` to **100** — absence
  meaning full power on a 40W laser, reachable only from a file Kerf did not write. Also `fillOrder ||
  "sequential"`, defaulted independently on BOTH sides of the FFI, which is the same two-sided-default
  shape that produced this week's defect. Contrast case worth copying: Rust `CutLayer.power_mode`
  (`gcode_gen.rs:61`) has no `serde(default)` and fails deserialization rather than guessing. Deliberately
  NOT folded into the M4 relay — a fifth absence-inference fix smuggled into a batch about power modes is
  how the first four came to be written that way. Source: Razor review 3, `~/marvin/state/relay/kerf-m4-default-razor-review-3.md`.
- **`Min Pwr` reaches no G-code on any vector path; the real control is `$31`, which Kerf does not own** —
  traced 2026-09-10, confirmed by Razor. `s_min` has exactly one consumer (`s_max.max(s_min)`), `ScanLineParams`
  has no `s_min` field at all, and `FillParams.s_min` is hardcoded `0.0` at every non-test call site. With the
  W4 clamp in place `effective_s_max == s_max` unconditionally, so `powerMin` affects nothing from
  `generate_gcode` on line, fill, offsetFill or fillLine, in either power mode. It is live only for image
  raster (the grayscale ramp). The field is presented in the UI as a live setting. GRBL's actual minimum-power
  control under dynamic scaling is `$31`; `$31` appears nowhere in `src/`. This is the assumed remedy for M4
  under-powering short segments, so it is load-bearing for the perforation question — belongs with the
  `$30`/`$32` settings work in the plan's Phase 2, gated on reading what the controller actually reports.
- **Cross-object scan merging for duplicated engrave pieces** — when identical pieces are
  copy-pasted side by side, each copy is a separate `CutObject` with its own raster scan,
  lead-in/lead-out, and mode command. Merging same-layer engrave objects into one shared mask
  would produce a single continuous sweep across all copies, with the rapid-gap optimization
  (v0.8.30 Relay B) handling the whitespace between copies automatically. The dominant
  efficiency win for batch production of engraved signs/parts. Owner-reported 2026-09-20:
  three copies of an engrave+cut design produce three sequential engraving passes instead of
  one continuous sweep. Independent of the remediation program; can land anytime after
  Relay B. Natural home: a scan-region scheduler that composites same-layer CutObjects
  before calling `scan_mask_to_gcode`.
- **Code refresh 2026-09-22 — declined or not scheduled this pass** (report: `.refresh/2026-09-22.md`,
  gitignored; ledger `~/.claude/code-refresh-ledger.json`). Bucket B, worthwhile, not selected:
  move the live SVG importer out of `SvgImportDialog.tsx` into `lib/fileOps` (lib-11/ui-8, done:
  `svgDocument.ts`); one
  file-type dispatch for File>Open and drag-drop (lib-14); one bounds/rotate-about-centre helper set
  (lib-12/core-16 remainder); dedup `scan_mask_to_gcode`'s duplicated ramp and identical fallbacks
  (rust-engine-7, after the safety program). Declined with reasons: toolHandler.ts split (after its bug
  fixes), hard-coded colours, rounded SVG unit literals, DXF arc policies, engine geometry-primitive
  dedup (golden-byte risk), CSP `unsafe-eval` (macOS 12 shaders, unverifiable here), bulk lint warnings.
- **pdf.js 5.7 → 6.2.108+ (GHSA-hq66-cqwq-w95j, JS execution on a malicious PDF)** (shipped in v0.8.32) — exposure low
  (Kerf uses `getDocument` only, no viewer; CSP `script-src 'self'`). The constructPath test net now
  exists (3205960). Major-version bump with an import regression check.
- **pixi.js 8.16 → 8.21 (transitive `@xmldom/xmldom` high advisories)** (the advisories closed in v0.8.32 by
  xmldom 0.8.15) — browser build uses DOMParser,
  so exposure is minimal; do after the canvas-display relay, which adds the first renderer tests.
- **Relay branches strand unless someone merges them** — twice now (refresh/2026-08-05, 23 commits; the
  Phase 1 stack, 23 commits, merged 2026-09-22). Relay close should merge into the session branch or
  say plainly that it did not. Process, not code.
- **Centerline tracing** — requires a different algorithm (medial axis / skeleton), not achievable
  through vtracer. Deferred from the Phase 3A color tracing relay (stateless-jingling-lark plan).
- **Custom font upload / system font picker** — Phase 2A bundles 4 fonts; a full font picker is
  out of scope. Deferred from the text tool relay (stateless-jingling-lark plan).
- **Rich text formatting (bold, italic, mixed sizes)** — deferred; the text tool ships with
  single-weight fonts and uniform styling. Deferred from the text tool relay.
- **Laser-stops-firing root cause** — distinct from the laser-switch wedge. Head keeps moving but
  laser goes dark mid-job. Reported twice 2026-09-14, once 2026-09-16. No console data captured
  before 2026-09-16. Phase 1 of stateless-jingling-lark adds a spindle-drop diagnostic to catch
  it automatically; root cause investigation blocked on that data.
- **SVG path-coordinate drift repro** — open since 2026-06-21, unreproduced; awaiting a sample
  Inkscape SVG. Import/transform code audited clean (`.claude/DECISIONS.md` → Evidence
  corrections).
- **CRITICAL: Pause-then-stop double failure (2026-09-02, Lee hardware test)** — Pressing pause
  stopped the laser initially, but after a 2-3 second delay the laser came back on. Pressing
  stop then did NOT stop it. Forced to use the emergency stop (e-stop). Two independent safety
  controls failed in sequence. Likely relevant to Phase 2A streaming/hold behavior (the 0x9E
  spindle-stop override and hold state management). Must be investigated before any release.
  **DIAGNOSED 2026-09-05 — see `### Deferred from the 2026-09-05 pause/stop investigation` below.**
- **CRITICAL: Laser-switch wedge — controller stops acking after `M3`/`M4` (2026-09-05, Lee
  hardware test)** — intermittent; mid-job the controller stops acking every line command while
  still answering `?` with `Idle`, until a soft reset. Surfaces as `terminal lost: GRBL reported
  Idle 3 consecutive times with no ok`. Reproducer committed (`scripts/probe-grbl.py`); blocked
  on the owner's trace log. See `### Deferred from the 2026-09-05 pause/stop investigation` below.
- **1.x follow-up: phase policy for manual writes (including the `$X`/`ALARM:3`
  `surfaceUnsolicited` disarm of a re-armed `unknown`)** (deferred from relay
  `kerf-fence-reopen`, RF-15, 2026-09-24). `None`-epoch writes (console, Test Fire's
  `M3 S…`/`G4 P0.5`/`M5`, settings) are not phase-gated by design, so they can reach the
  controller after STOP. A console send drained during a stop's observation window drops the
  reset banner and pushes that stop to Unknown. After an `in-flight-unreset` the app holds STOP
  live, but a manual write that drains GRBL's `ALARM:3` clears `jobRunning` and greys STOP out
  while Rust is still Unknown; reconnect is then the only recovery (the drain-timeout `unknown`
  has always shared this). The `ALARM:3`-after-`0x18` behaviour comes from GRBL source and is not
  verified in this tree.
  (Amended 2026-09-24, `kerf-fence-single-reset`: the `in-flight-unreset` state described above
  no longer exists; the drain-timeout `unknown` exposure described alongside it remains.)
- **The stop's Step 5 flush is a `tcdrain`** (deferred from `kerf-fence-reopen`, critic A12).
  This is the "blocking output drain from realtime submission" PLAN 1.1 asked to remove. It
  predates this relay. The in-flight re-send's copy of it is gone (`kerf-fence-single-reset`);
  the stop's own remains parked. A wedged-but-present adapter (`POLLOUT` reported, URBs no
  longer completing) is the same pathology for the stop's `tcdrain` and for a writer parked in
  `write(2)` under the `submit` lock; the lock does not widen that exposure, but both belong to
  this item. The next batch that touches the stop picks it up.
- **RF-16 remainder** (deferred from `kerf-fence-reopen`): `connection.abortJob`'s stale comment
  and its zero callers (`connection.ts`).
- **Tauri scripted-port smoke (HIGH)** (deferred from `kerf-fence-reopen`; the undelivered batch
  0.1 item). An in-app selectable scripted port under `sim` is the only end-to-end check of IPC
  queue ordering (critic pre-mortem #3). `sim` today compiles only `src/sim`, and
  `serial_connect` always opens a real port.
- **Buffered-mode owner test of the RF-15 fence** (deferred from `kerf-fence-reopen`): stays
  behind gate D1c. Buffered mode is opt-in behind a devtools-only switch.
- **Stop result wording when a late in-flight re-send fails** (Razor N2, `kerf-fence-reopen`,
  2026-09-24) (closed 2026-09-24, kerf-fence-single-reset: the re-send it described was
  removed). See `### Deferred from kerf-fence-reopen (2026-09-24)` below.
- **Fence model epoch fidelity in the TS trace harness** (Razor N4, `kerf-fence-reopen`,
  2026-09-24). See `### Deferred from kerf-fence-reopen (2026-09-24)` below.
- **REGRESSION (Lee, 2026-09-24): the first-Start-of-session bug is back** — the first job after
  connecting fails, now surfacing as a disconnect. Touches charter gate 1. See `### Deferred from kerf-fence-single-reset (2026-09-24)` below.
- **Disconnect / reconnect often hangs** (Lee, 2026-09-24). See `### Deferred from kerf-fence-single-reset (2026-09-24)` below. (A likely cause was fixed 2026-12-26 by kerf-stop-reachability-b1b: an old disconnect could close a newer connection. Stays open until steps 6, 21 and 22 of the v0.8.33 card pass.)
- **Golden `stop_result_fixture.json` still carries `inFlightWrite`** (Razor N3). See `### Deferred from kerf-fence-single-reset (2026-09-24)` below.
- **Admission close can still be written inline, bypassing `close_admission`** (Razor N8). See `### Deferred from kerf-fence-single-reset (2026-09-24)` below.
- **`close_admission`'s held-lock test assertion also passes on a poisoned lock** (Razor N9). See `### Deferred from kerf-fence-single-reset (2026-09-24)` below.
- **A non-zero layer scan angle makes fill and maskFill burn outside the shape** (closed 2026-12-31, kerf-turned-tint, owner check owed) (Razor W1 on E1a; Rust). See `### Deferred from kerf-evidence-e1a (2026-09-25)` below.
- **Two more Rust comment-and-skip sites should become errors** (`gcode_gen.rs:897-906`, `:1198-1203`); belongs with astra 2.6 bounded generation. See `### Deferred from kerf-evidence-e1a (2026-09-25)` below.
- **Kerf offset is never applied to Fill+Line perimeters**; parked under Gate D2 ("Lee + architect call"). See `### Deferred from kerf-evidence-e1a (2026-09-25)` below.
- **The per-line and buffered paths filter job lines differently** (`jobStream.ts:326` vs `serial.rs:825-830`); harmless today, a lead. See `### Deferred from kerf-evidence-e1a (2026-09-25)` below.
- **The owner qualification session (astra 3.2)**: Lee runs it; the E plans only make it runnable. See `### Deferred from kerf-evidence-e1a (2026-09-25)` below.
- **Production-body stop verification against the simulator** (relay-plan D2); goes with the next batch that touches the stop. See `### Deferred from kerf-evidence-e1a (2026-09-25)` below.
- **Move the committed probe log out of the public tree, and the controller-model comment at `probe-grbl.py:53`** (decision `kerf-d12`). See `### Deferred from kerf-evidence-e1a (2026-09-25)` below.
- **Any change to the stop, fence or submit lock** stays out of the evidence batches (DECISIONS 2026-09-24). See `### Deferred from kerf-evidence-e1a (2026-09-25)` below.
- **WPos/MPos conversion and WCO-aware jog envelopes** (astra 2.5 proper). See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **`$23` sign inference and automatic homing/unlock**: never. See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **Astra 2.3 (release envelope → corrections) and 2.6 (bounded generation)**; 2.3 waits on `kerf-d9`. See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **Any change to the stop, reset, fence or submit lock** stays out of the safety-gate batches (DECISIONS 2026-09-24 pin). See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **`$31` / Min Pwr** (decision `kerf-d11`). See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **The Fire button is a powered door outside the admission** (MachinePanel stationary-beam fire). See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **Material test `exceedsWorkspace` is a third bounds copy** (UI hint, can disagree with the gate). See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **Stale status still shows green Idle/Ready** (Jen C3 on S1). OWNED BY S3; must not ship without it. See `### Deferred from kerf-safety-s1 (2026-09-25)` below. (shipped 2026-09-26, kerf-safety-s3)
- **A malformed `gcodeResult` in the store crashes the job bar** (S1 behavioral evaluator, synthetic injection). See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **Material-test button enablement checks the grid outline; the click checks the full program** (Razor N11; fails safe). See `### Deferred from kerf-safety-s1 (2026-09-25)` below.
- **Flip on a group, or on a rotated rect or ellipse, does nothing on screen or in the cut** (closed 2026-12-31, kerf-w1-arrange) See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **`ungroupSelected` drops a rotated group's rotation** (closed 2026-12-31, kerf-w1-arrange) See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **A group's own `visible` flag is ignored by both the cut and (after refresh-cut-vs-screen F1) the canvas** See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **Text layout width mismatch between Pixi and opentype** See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **SVG arcs as cubic handles instead of polylines** See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **Layers panel counts, select-by-layer and the Properties layer badge read top-level objects only** (the counts closed 2026-12-31, kerf-w1-layer-panel; select-by-layer and the badge remain) See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **Already-imported SVG arcs keep their old coarse tessellation** See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **Converted-text counters draw as a stacked lighter fill, not holes, on a Fill layer** (Jen C1 on cut-vs-screen; pre-existing; NOT in R2 canvas-display's plan, unowned) See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **On about 6-10% of page loads the canvas never draws** (R1 behavioral evaluator; also on the S1 branch; pre-existing) See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **A text-tool click creates the text box and immediately loses it** (R1 behavioral evaluator; pre-existing) See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **Every wheel zoom logs a passive-event-listener console error** (R1 behavioral evaluator; pre-existing) See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below. (closed 2026-12-27, kerf-canvas-moves: the wheel listener is native and non-passive)
- **Canvas render cost with large nested groups** (Razor W4). Composition runs per leaf per render; about 110-129 ms per redraw at 2,000 contours in a benchmark. Browser median was unchanged, but p90 roughly doubled on a loaded machine. OWNER PERF STEP: re-measure on an idle machine See `### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)` below.
- **Probe contract changed (E2)** — the Tooling paragraph under the 2026-09-05 deferred section describes the pre-E2 probe; the current contract is in docs/qualification-card.md. See `### Deferred from kerf-evidence-e2 (2026-09-25)` below.
- **Wedge diagnostic "plain command while wedged" retired (E2)** — the probe no longer writes a line before its reset; if session A needs that datum, it needs a new plan that writes the probe line with output isolated only. See `### Deferred from kerf-evidence-e2 (2026-09-25)` below.
- **Stop and hold at job feed (E2)** — the probe's hold-m4/stop-m4 refuse feeds above 600 mm/min so the event lands inside a 20 mm segment; astra 3.2 steps 8-9 "then admitted job feed" needs a longer segment and a larger checked region, in a new plan. See `### Deferred from kerf-evidence-e2 (2026-09-25)` below.
- **Spindle-drop evidence now recorded during jobs (E3)** — before E3 the diagnostic ran only when no job was running (polling is suspended during jobs). Kerf's own G-code commands spindle 0 at every scan-line end and path transit, and on the owner's controller Run+FS:0,0 also appeared when the queue emptied (capture 2026-09-14, five repetitions of one M4 program). So drops print at info with time and last line sent, and every job ends with a tally ("N of M status reports during Run showed spindle 0"). Evidence to correlate, not a failure signal; blind to a beam that goes dark while S stays > 0.
- **Sim A: refresh cycle not modelled (E5)** — the captured controller reports A: only on override-refresh reports; the sim emits it on every report. See `### Deferred from kerf-evidence-e5 (2026-09-25)` below.
- **Sim wedge: $ lines still ack (E5)** — unknown on hardware; revisit when session A captures the wedge. See `### Deferred from kerf-evidence-e5 (2026-09-25)` below.
- **Sim: setting writes accepted in every state (E5)** — stock refuses $N=V with error:8 outside Idle/Alarm and error:2 on a bad number; the sim acks writes in every state and rejects only non-finite numbers (error:2), acking other non-numeric values without applying them. See `### Deferred from kerf-evidence-e5 (2026-09-25)` below.
- **Sim: 0x18 always stops the beam (E5)** — DECISIONS 2026-09-05 records a 0x18 that did not (2026-09-02); no fixture models it. See `### Deferred from kerf-evidence-e5 (2026-09-25)` below.
- **Engine arms every real job with positive S on standalone mode lines (S2 Deferral 1): X1-class on every M3 layer.** A stationary beam at every path start on any layer set to M3. QUEUED as the batch after S3 (coordinator, 2026-09-25, under Lee's technical delegation): plan `.claude/plans/kerf-safety-engine-arm.md`, with golden-regeneration discipline. It is in today's build v0.8.30. On stock GRBL 1.1 (source-traced by the planner), the mode line lights a stationary beam only when the previous motion was a G1. In the engine that happens at one site: fill scan lines with overscan above 0, so every M3 fill layer dots every scan line. The other seven sites follow a G0 and are dark on stock. The owner's vendor fork is unqualified at all eight. See `### Deferred from kerf-safety-s2 (2026-09-25)` below. (shipped 2026-09-26, kerf-safety-engine-arm)
- **Pause during the drain window is reported as an alarm or a completion, not cancelled (S2 Deferral 2).** (closed 2026-12-31, kerf-w1-job-end) This is today's Pause button. Owner: `.claude/plans/pause-resume-future.md`. See `### Deferred from kerf-safety-s2 (2026-09-25)` below.
- **Dead hold-wait with a stale comment in jobStream.ts (S2 Deferral 3).** Owner: the pause/resume plan. See `### Deferred from kerf-safety-s2 (2026-09-25)` below.
- **Test card step 6 instructs a Resume that does not exist (S2 Deferral 4).** Owner: the pause/resume plan. See `### Deferred from kerf-safety-s2 (2026-09-25)` below.
- **Material-test cut presets default to M3 (S2 Deferral 5).** (closed 2026-12-31, kerf-own-material-like-cut: the mode comes from the Cut layer) This sits against the 2026-09-10 M4 ruling; it is a product call. See `### Deferred from kerf-safety-s2 (2026-09-25)` below.
- **Material-test labels vanish silently when the font fails to load (S2 Deferral 6).** See `### Deferred from kerf-safety-s2 (2026-09-25)` below.
- **Material-test invariant gaps (Razor N1, N2 on S2).** I2 checks for an X/Y word, not for displacement, and some label G1s are shorter than one step. The I4 count is satisfied by label mode lines alone. See `### Deferred from kerf-safety-s2 (2026-09-25)` below.
- **Image texture refresh on in-place `imageData` replacement** — the texture cache is keyed by object id, and `contentHash` samples only the first 50 characters of the data URL, so an image replaced under the same id would not redraw. No current writer does this. Source: refresh-canvas-display.md F5 Risk. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **JobPreview screen-pixel sizes not unit-audited** — the canvas-2D line widths, dash lengths and head-marker radii in `JobPreview.tsx` divide by zoom and were outside the core-6 sweep. Source: refresh-canvas-display.md F6. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **core-16 remainder: rotated-rectangle math still copied in `getSelectionBBox` and `hitTest`** — collapse to `computeAABB` / `orientedHandlePoints` when a fix next touches either; `getSelectionBBox` has tests at toolHandler.test.ts:74-120. Source: refresh-canvas-display.md Intent. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **core-17 remainder: `renderObject`, `renderTextObject` and `contentHash` have no tests** — `new Text()` cannot run under jsdom, and `renderObject` belonged to the cut-vs-screen relay. Source: refresh-canvas-display.md core-17 note. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **A pending texture load can settle as its replacement (Razor N1)** — the pending mark is per id, not per load, so after an eviction an old load can fill the new request. Harmless while an id's imageData never changes in-app; shares a root with the id-only keying above. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **Fast Refresh of Viewport.tsx loses the canvas (Razor N3, dev only, pre-existing)** — the init cleanup destroys the live app after a synchronous re-setup. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **Each image decode redraws every Graphics (Razor N4)** — opening a file with N images costs N full redraw passes; accepted by the spec, noted for large files. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **Node mode draws the transform handles and rotate circle over the anchors (Jen C1, pre-existing)** — same glyph as anchors; the rotate circle sits 17 px from a Bézier dot at 100%. F7 makes it visible. Follow-up: suppress handles when the node tool is active. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **Text blurs and stair-steps at 400% zoom (Jen C2, pre-existing)** — Pixi Text resolution. See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below.
- **Rulers sit 24 px (about 6 mm at 100%) off the canvas (behavioral, Jen, pre-existing)** See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below. (closed by kerf-canvas-after, 7aa0141, owner check owed)
- **Canvas pre-existing defects seen in R2's behavioral run** — the `]` rotate shortcut does nothing; curved pen points draw as straight lines; Rotate 90 on a multi-selection turns each object about its own centre (objects can overlap); a multi-object rotate shows no live angle readout; at 25% zoom a 4 mm square dragged from its centre resizes instead of moving; the canvas stays dead on some loads (1 of about 55 on R2, 3 of about 13 on the session branch). See `### Deferred from kerf-refresh-canvas-display (2026-09-25)` below. (Corrected 2026-12-27: the `]` key works. It was bound on 2026-09-29 by kerf-refresh-editing-shortcuts, `src/lib/shortcuts.ts`, and a test in `editCommands.test.tsx` presses it. The other items stand.)
- **A refused buffered START is followed by an emergency stop** — `jobStream.ts` routes any non-`refused:` `Err` through `emergencyStop` while `jobRunning` is true, so a laser-mode refusal that wrote nothing still sends `0x18`. Harmless and rare (the door refuses first), but noisy: the operator sees `<label> failed: $32=1 not verified …` followed by `STOP: 0x18 sent` for a job that never started, which a field report should not read as a fault. It is the same path the old `$32=1 gate failed` took. See `### Deferred from kerf-safety-s1b (2026-09-25)` below.
- **A settings write can race a buffered START to the wire (S1/S1b X5 residual)** — the settings dialog and the MachinePanel soft-limit buttons are not `jobRunning`-guarded, so a write whose invoke lands after the stream's can take the `command` lock first; the console is excluded (`Console.tsx:188`). Owner: S4a (native snapshot); its S4a-M7 test should drive one of these doors. See `### Deferred from kerf-safety-s1b (2026-09-25)` below. (closed 2026-12-31, kerf-w1-machine-panel and kerf-own-settings-quiet: both wait during a job)
- **The drain discards a STOP's reset banner without recording it (Razor N8 on S1b)** — without the `$32=1` step the window is marginally wider; worst case a false "unconfirmed, use the physical stop" message after 3 s, with the reset already sent. Removing the redundant second drain is not purely cosmetic. See `### Deferred from kerf-safety-s1b (2026-09-25)` below.
- **Pre-existing: lead-in plus a degenerate first segment emits no G0 and no mode line (Razor W2 on engine-arm): stray burn line.** A line layer with lead-in > 0 and a rounded rectangle whose corner radius is at least half its width. After a mask fill (no M5) the first G1 burns a straight line from the fill's end to the shape at layer power; after M5 the shape is silently not cut. In v0.8.30. QUEUED NEXT (coordinator, 2026-09-26): plan `.claude/plans/kerf-safety-engine-leadin.md`. Workaround told to Lee: no lead-in on rounded shapes. See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below. (shipped 2026-09-26, kerf-safety-engine-leadin)
- **Pre-existing: zero-length G1s with positive S (Razor W1 on engine-arm).** Rounded rectangles on a line layer emit 5 zero-displacement `G1 … S` per path per pass; under M3 on stock GRBL that is a stationary cut-power dwell at the corners. Folded into the lead-in relay above. See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below. (shipped 2026-09-26, kerf-safety-engine-leadin)
- **Engine-arm test notes (Razor N3, N4).** T4's empty-change guard is checked across both sets together, not per set (one-line fix: `assert!(g >= 1 && m >= 1)`); T4 and T5 can collide if all ignored tests run at once (the documented procedure runs them by name). See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below.
- **A verified bed can drift from what was verified.** Four ways, and in each the jog envelope and START bounds use a size or frame nobody verified:  - `loadProject` and SettingsDialog write the workspace size while `workspaceVerified` stays true.  - A console `$130=`/`$131=` write leaves the bed verified at the pre-write size until reconnect, because S1 W3 does no full parse on a console `$$`.  - `originTop` is a per-project field (`store/index.ts:507`, `?? false`) while the remembered bed is per machine, so opening a pre-`originTop` project on an origin-top machine flips the envelope to `[0, H]`.   Recommend S4b, which already edits both store files. See `### Deferred from kerf-safety-s3 (2026-09-26)` below. (2026-12-31: the first and third closed by kerf-w1-open-project and kerf-w1-freeze; the console `$130=`/`$131=` write remains.)
- **Material-test FRAME traces a box 3 mm off the card's border.** (closed 2026-12-31, kerf-w1-material-test) The frame spans `[10, 10 + total]`, the border `[7, 7 + total]`, on both axes when the border is on. Pre-existing; mirrored consistently by S3. See `### Deferred from kerf-safety-s3 (2026-09-26)` below.
- **On a bottom-left-origin machine the material-test labels engrave mirror-image.** `textToGcode` adds y-down glyph geometry to a y-up program. This is read from the code, not seen on a burn. Origin-top machines are correct after S3. See `### Deferred from kerf-safety-s3 (2026-09-26)` below.
- **A START within one poll of a jog acknowledgement is admitted.** `jogPending` is invisible to `canStartJob`, so the first job line can meet the controller mid-jog (`error:9` on stock GRBL), and the stream aborts with `0x18`. The beam is off throughout. This is critic advisory (core 6), not folded. See `### Deferred from kerf-safety-s3 (2026-09-26)` below.
- **A work offset changed from the console goes undetected until the next `WCO:`.** A console-typed `G92`, `G10 L20` or `G54`-`G59` leaves Kerf's recorded work offset stale for up to one `WCO:` interval (2.5-7.5 s), so `jogTo` can accept work-coordinate targets against the old offset. S3-M32 covers only the Set Origin button. The G92.1 button only over-refuses. Source: S3 critic re-check (c), 2026-09-25. See `### Deferred from kerf-safety-s3 (2026-09-26)` below.
- **Jog envelope trusts that machine position 0 is the bed corner (Razor W1 on S3, pre-existing).** Connect resets the board, which zeroes the position wherever the head is; on an unhomed machine (or after `$X` instead of `$H`) an accepted, clipped jog can still cross the physical edge. On the owner's controller ($21=1) a limit switch alarms rather than colliding silently. QUEUED as S3c 'motion trust' (coordinator 2026-09-26, after the lead-in relay): jog requires $H since connect when $22=1; the $22=0 behaviour is Lee's open decision. See `### Deferred from kerf-safety-s3 (2026-09-26)` below. (shipped in v0.8.32, kerf-safety-motion-trust)
- **A jog clicked within about 250 ms of Home is clipped against the pre-home position and runs after homing (Razor W2 on S3, pre-existing).** It can drive into the home-side frame. QUEUED as S3c: a motion-in-flight flag set by Home and console motion. See `### Deferred from kerf-safety-s3 (2026-09-26)` below. (shipped in v0.8.32, kerf-safety-motion-trust)
- **Bed-size confirm has no upper bound (Razor N7 on S3).** A 3000-for-300 typo is remembered per machine. See `### Deferred from kerf-safety-s3 (2026-09-26)` below.
- **Keyboard Tab never leaves the body (Jen, pre-existing).** The new Confirm button's focus ring is unreachable by keyboard. See `### Deferred from kerf-safety-s3 (2026-09-26)` below.
- **`--accent-danger` token does not exist (Jen fix pass on S3).** The bed alert uses `var(--danger)` (#E24A4A, the value Jen gave); add the named token or confirm `--danger`. See `### Deferred from kerf-safety-s3 (2026-09-26)` below.
- **A lead-out on a rounded rectangle is silently dropped, and so is an overcut on a pill.** The closing duplicate makes the last segment zero (`:527`, `:1371`), and the lead-out guard skips it (`:858`). So no `object_to_path` rounded rectangle ever gets its lead-out. A pill's zero first segment skips the overcut the same way (`:826`). Both are dark, so this is feature loss, not a hazard. The fix is to take the direction from the first and last real segments. It changes output for every rounded rectangle with a lead-out, so it needs its own batch and a regeneration. (engine-leadin Deferral) See `### Deferred from kerf-safety-engine-leadin (2026-09-26)` below.
- **Lead-in and lead-out on a hole (an inner cut) burn into the finished part, a straight stub of the lead length, or a diagonal chord when overcut is also set (geometry program, DECISIONS 2026-09-10).** Workaround until the geometry program lands: use lead-in and lead-out on outer cuts only. (engine-leadin Deferral 2) See `### Deferred from kerf-safety-engine-leadin (2026-09-26)` below.
- **`object_to_path` emits duplicate points** (each arc's first point, `:1434-1452`, and the last arc's end). This batch neutralises them at the emitter. Making the source duplicate-free would change offsetFill rings and the optimizer's containment geometry (`optimizer.rs:304`, `:328`), so it belongs with the deferred geometry program (DECISIONS 2026-09-10) and E1b's `object_to_path` work. (engine-leadin Deferral) See `### Deferred from kerf-safety-engine-leadin (2026-09-26)` below.
- **Inward offsetting keeps duplicated vertices un-offset** (`offset.rs:40-43`). Every inner ring of a shape with duplicates (a pill's TS contour on an offsetFill layer, `gcodeGen.ts:395`) keeps points on the outer outline, which burns spikes from the inner rings back to the edge. This batch removes only the zero-length `G1`s. Geometry program. (engine-leadin Deferral) See `### Deferred from kerf-safety-engine-leadin (2026-09-26)` below.
- **Raster sub-step pixels.** `MIN_SCAN_INTERVAL_MM = 0.01` (`limits.rs:18`) is below one step at 80 steps/mm. A one-pixel run at that interval is an empty block, which under M3 is a stationary sync. The fix is in `mask_fill.rs` (merge the run, or clamp the interval to a step), and it touches image output. (engine-leadin Deferral) See `### Deferred from kerf-safety-engine-leadin (2026-09-26)` below.
- **The step size is hard-coded** to the owner's controller. Reading `$100`/`$101` at START, beside the existing `$30`/`$32` readback, and passing it to generation would generalise it. (engine-leadin Deferral) See `### Deferred from kerf-safety-engine-leadin (2026-09-26)` below.
- **The TS-side emitters are not audited for this class:** the material test and text labels (`materialTestGcode.ts`, `textGcode.ts`), and FRAME. Their W2/W1 exposure is unmeasured. (engine-leadin Deferral) See `### Deferred from kerf-safety-engine-leadin (2026-09-26)` below.
- **Razor N-notes on engine-leadin.** Battery journal records no baseline test count (req 103 PARTIAL); a run can end up to one step short of its written end (N3). See `### Deferred from kerf-safety-engine-leadin (2026-09-26)` below.
- **The `fill` arm stops the head at every scan line.** Every scan line is `M5` then `{mode}`, a state change that forces a planner sync (`gcode.c:944-947`). So the head decelerates to zero at each scan boundary, and overscan buys nothing on the `fill` arm (`gcode_gen.rs:302-323`). The raster scanner already solved this: one hoisted mode line with no mid-row `M5` (`mask_fill.rs:384-427`). Fixing it changes motion and burn output, so it needs its own batch and a golden regeneration. (engine-arm Deferral) See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below.
- **Perforation and tab restarts stop the head at every dash** (`M5` at `:693` and `:775`, then the mode line at D and E). Under M3, each dash start gets an acceleration burn. This is a quality item of the same class as 1. (engine-arm Deferral) See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below.
- **The Fire button is dark on stock GRBL after any job.** `MachinePanel.tsx:902` sends `M3 S${sVal}`, then `G4 P0.5`. Every job ends `G0 X0 Y0 ; return home` (`gcode_gen.rs:1293`, `gcodeGen.ts:859`), which leaves the parser `G0`-modal. In laser mode that makes `M3 S…` sync at zero power (`gcode.c:869-873`, `:932-934`). Fire is a legitimate stationary use under the 2026-09-10 ruling. Owner check first: does Fire mark after a completed job, and before any job? The likely fix is a `G1`-modal set before the `M3`. Not changed here. (engine-arm Deferral) See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below.
- **G re-arms after F.** `laser_on` stays false after the overcut re-arm (`:826-828`), so a redundant mode line follows, and after this batch it forces the stop in Risks 2(b). The fix is one line (`laser_on = true;` after the F push), but it removes a line from output, so it belongs with 1. (engine-arm Deferral) See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below.
- **The TS mocks of engine output still show positive mode lines** (`gcodeGen.test.ts:548`, `:580`, "Mirrors the real engine output shape"). No assertion depends on it. Refresh them when that file is next edited. (engine-arm Deferral) See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below.
- **maskFill hands the next object an enabled spindle** (no `M5` at the end of the scanner, `mask_fill.rs:384-389`; golden 04 lines 9-33). This is safe only because `$32=1` suppresses `G0` output and START enforces `$32=1` (`canStartJob.ts:167-175`). Record it, so a future path that runs with `$32=0` (a material test, FRAME, a console-sent file) is checked against it. (engine-arm Deferral) See `### Deferred from kerf-safety-engine-arm (2026-09-26)` below. (CLOSED for vector fragments 2026-09-26 by kerf-safety-engine-leadin: a mask fill now ends M5; still open for image output, which relies on the footer M5.)

- **Rust comment-and-skip sites: five, not two** (supersedes the scope of the E1a line above, which stays verbatim). E1b took `object_to_path`'s unknown-type half; four degenerate-geometry sites and the point-less `path` stay with astra 2.6 bounded generation. See `### Deferred from kerf-evidence-e1b (2026-09-27)` below.
- **`Layer.mode` is not validated when a project loads** (`fileOps/index.ts:40`, `:634`). Since E1b an unknown mode fails at Generate with a named error; validating at load would say so earlier. TS lead, not scheduled. See `### Deferred from kerf-evidence-e1b (2026-09-27)` below.
- **A layer with `passes: 0` still omits its objects silently (Razor N1 on E1b).** The unknown-mode Err sits inside the per-pass loop, so zero passes returns Ok with nothing cut, in every mode. The UI clamps passes to at least 1; a project file can still carry 0. See `### Deferred from kerf-evidence-e1b (2026-09-27)` below.
- **E1b test notes (Razor N2-N6).** T6's edge-reach check pools the fill and the overlay; T6 reads a bare M3/M4 as S0 (true only via the S0 pin); the README Regenerating lead-in reads as a fragment; T12 can be dodged by a rustfmt-wrapped reader; the IPC deserialisation path is untested. See `### Deferred from kerf-evidence-e1b (2026-09-27)` below.
- **Frame qualification (S3e): an enforced per-machine "frame qualified" refusal.** The motion-trust plan claims no frame correctness. Whether jogs refuse on unqualified machines until S3e ships is for Lee (it touches the 2026-09-10 full-feature ruling). See `### Deferred from kerf-safety-motion-trust (2026-09-29)` below.
- **Motion-trust residuals (planned 2026-09-29):** `$22=0` attestation; jobs/FRAME/material test do not require homing; no alarm-code discrimination; console motion unclipped by policy; WPos-only controllers lose jogging; a protocol barrier (`G4 P0`) if the timing barrier fails qualification. See `### Deferred from kerf-safety-motion-trust (2026-09-29)` below.
- **Node-tool keys fire from side-panel fields** — `handleViewportKeyDown` runs before the input/textarea guard in `useKeyboardShortcuts` (`src/lib/shortcuts.ts`), so with the Node tool active and a node selected, Backspace in a panel number field deletes the node; fix is moving the input guard above that call. Found 2026-09-22 (refresh-editing-shortcuts plan), not in that group's findings.
- **`formatTime` shows "1m 60s"** — `constants.formatTime` applies `Math.ceil` to the seconds remainder, so 119.5 s renders "1m 60s" and 3599.2 s "59m 60s"; shown in MachinePanel's time estimate and JobActionBar's completion message (JobActionBar is remediation-frozen). Found 2026-09-22 while scoping ui-11.
- **Alt+V (Paste in Place) on macOS — unverified** — Option+V yields `e.key === "√"` on macOS, so the `key === "v"` match may never fire there; `e.code === "KeyV"` would fix it. Needs a Mac to confirm before changing. Raised 2026-09-22 (refresh-editing-shortcuts plan).
- **Remaining triplicated commands (rest of ui-2)** — Select All, Convert to Path, z-order and zoom are still hand-written in MenuBar, CommandPalette and `shortcuts.ts` (and Viewport's context-menu Delete bypasses `editCommands.ts`, correctly but separately); fold them into `src/lib/editCommands.ts` when next touched. Deferred 2026-09-22, refresh-editing-shortcuts scope.
- **Shape/text creation uses hand-built undo (second half of core-5)** — `toolHandler.ts` shape and text creation push delta `add` commands via `pushCommand` while every other object mutation uses `withUndo`; harmless today (undo removes, redo re-appends a last-positioned object) but a second undo model. Deferred 2026-09-22, refresh-editing-shortcuts scope.
- **Three duration formatters (ui-11, dropped)** — `constants.formatTime`, JobPreview's `m:ss` playback clock and DitherPreviewDialog's private `formatTime` render the same estimate differently; not a one-function swap (the shared helper carries the "1m 60s" bug above, JobPreview's clock format is deliberate, JobActionBar's 4th variant is frozen). DitherPreviewDialog also redeclares `ZOOM_STEPS` and re-inlines `computeFitZoomIndex`. Dropped from refresh-editing-shortcuts 2026-09-22.
- **Speed fields commit on every keystroke** — clearing the Speed box in the layer strip or LayerPanel shows 1 at once and the next digits append ("1600" when "600" was meant); commit-on-blur for both speed fields is the UX fix. Parity was kept deliberately in refresh-editing-shortcuts F9, 2026-09-22. (closed 2026-12-27, kerf-layers-first, owner check owed)
- **Editing-and-shortcuts review and evaluation leftovers** (test gaps, focus-contract edges, palette and paste polish, Escape timing in other dialogs, and a corrected plan expectation for pen cancel). See `### Deferred from kerf-refresh-editing-shortcuts (2026-09-29)` below.
- **UI polish TB1: STOP reachability and stop-outcome reporting** (batches B1a, B1b, B2 and B3 merged 2026-12-26 and 27, owner check owed; B4, the file dialog guard, is not built) — before those batches: every open dialog's backdrop covers STOP and its first click only closes the dialog, there is no Stop key, and a failed or unconfirmed stop shows only in the closed console (P8, P43, P68). Plan and critic after kerf-safety-motion-trust merges. See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB1.
- **UI polish TB2: SVG import interpretation** (merged 2026-12-27 as kerf-import-first, owner check owed) — before that: red and black outlines map to the Engrave fill layer, Illustrator class colours and inherited paint miss the mapping, `<use>` clones vanish uncounted, and unitless Illustrator files import at about 75% with no size shown (P17-P20). See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB2.
- **UI polish TB3, CORRECTNESS BUG: S-Curve and Posterize power-curve presets invert a raster engrave (follow-on plan owed)** (shipped in v0.8.32) — both presets map black to 0% power (`PowerCurveEditor.tsx:9-31` against the engine identity at `image_gcode_gen.rs:534-552`), and the editor opens blank; saved projects keep their points. See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB3.
- **UI polish TB4: machine-write guards for S4a and S4b** — one-click `$20=0` with no confirm or job guard, Machine Settings sending `$$` and `$I` mid-job, an editable `$30` that diverges from the controller while connected, and the mid-job origin checkbox (P62, P63, P65, P71). See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB4. (2026-12-31: the job guard, the quiet window and the read-only `$30` are done; `$20=0` still has no confirm and the origin checkbox still changes mid-job.)
- **UI polish TB5: default layer and layer-assignment defaults (waits on Lee's D3)** — new projects start on Engrave (fill), so drawn shapes and DXFs fill-engrave; images default to the active layer; the layer strip ignores the selection (P24, P40, P41). See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB5. (2026-12-31: the dropped-picture window now starts on the first fill layer.)
- **UI polish TB6: job outcome, job label and Preview regeneration (follow-on plan owed)** — "Job complete" shows the estimate for 3 s, other endings are console-only, FRAME and a job look identical while running, Preview opens an old toolpath after an edit, and Generate and Preview vanish when Machine is collapsed (P10, P11, P29, P69). See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB6.
- **UI polish TB7: alarm recovery, origin and machine copy (follow-on plan owed)** — the alarm banner offers Home on machines without homing, recovery advice has four verb orders, Set Origin speaks machine terms, offline Generate reports `$32` as disabled on an unread machine, and no-port Connect does nothing visible (P47, P58, P59, P64, P66). After motion-trust merges. See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB7. (2026-12-31: the alarm box's Home is off when homing is off, and the box names one way out, by kerf-own-origin-question and kerf-ownj-machine; the connect and job-end lines still name Home and Unlock in two orders, and the rest stands.)
- **UI polish TB8: status and console feedback lifetimes (follow-on plan owed)** — every status clears after 3 s whatever its level, and the closed console gives no sign that a warning or error arrived (P13, P14). See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB8.
- **UI polish TB9: keyboard reach, commands and the modal contract (follow-on plan owed)** — Tab never leaves the body outside dialogs, Alt+T is advertised and unbound, the menubar cannot be walked, cut order needs a mouse, File > Open on an SVG asks to save, and GRBL Settings and onboarding ignore Escape (P3, P16, P39, P42-P46, P55, P56). See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB9. (2026-12-31: Machine Settings closes on Escape; the welcome screen still does not. Tab now moves between the controls of Properties; from any other button it still steps the selected shape.)
- **UI polish TB10: canvas behaviour (follow-on plan owed)** — Fit on an empty project does not fit the bed, an object past the bed looks normal until START refuses, right-click on an unselected object does nothing, and the Position tool gives no cue and stays armed (P30-P33, O20). See `.claude/plans/kerf-ui-polish.md` → `## Follow-on plans (Track B)`, TB10.
- **UI polish A7 carried findings (Jen C2-C4, C6, A8/A12 colour map)** — no mid-job reason for alarm or stale on the bar, time left growing through hold and door, refusal copy with dashes, PAUSE still tan under the Pause-stays ruling, and the shared state colours still tan. See `### Deferred from kerf-ui-polish-a7 (2026-10-05)`.
- **UI polish A1 carried findings (Jen C4-C6, Razor notes)** — SPEED unit clipping with no owner, the Machine header ring offset, tan surviving beyond the planned list and a tan Fire border in A12's plan that the one-blue ruling forbids, plus three test-coverage notes. See `### Deferred from kerf-ui-polish-a1 (2026-10-04)`. (2026-12-31: the SPEED unit clipping is closed by kerf-w1j-panels.)
- **UI polish TB6: Export G-code writes a stale result without warning** — `exportGcode` (`fileOps/index.ts:469-489`) checks only that a result exists, so a file exported after an edit carries the older program. Pre-existing; a file, not a laser path in Kerf. See `### Deferred from kerf-power-curve-presets (2026-10-05)`.
- **UI polish A4 carried from TB3 (Jen C3, C4)** — the power-curve editor's axis gutter, tick placement, inset and devicePixelRatio, and its tan curve and chips against the one-blue ruling; A4 must add `powerCurveEditor.test.tsx` to its files because `CURVE_STROKE` is tan and drives T3. See `### Deferred from kerf-power-curve-presets (2026-10-05)`.
- **Lead: START and FRAME bounds take no work offset** (closed 2026-12-31, kerf-w1-work-origin, owner check owed) — `canStartJob`'s gate state has no offset field (`canStartJob.ts:123-140`), so with a G92 origin set a design inside the bed in work coordinates may run shifted by the offset (operator critic finding 9). Verify, then route to the safety program beside the WCO-aware jog envelopes (astra 2.5). See `.claude/plans/kerf-ui-polish.md` → TB7.
- **Lead: PDF import may fail in the Tauri webviews (UI polish P72)** — the modern `pdfjs-dist` 5.7 build calls `Map.prototype.getOrInsertComputed` and failed in Chrome 143; the legacy build polyfills it. Owner check is step 2 of the editing-shortcuts desktop check; a fix joins the pdf.js 6.2 upgrade line above. See `.claude/plans/kerf-ui-polish.md` → `## Routed out`.
- **Canvas head-position marker (UI polish O19)** — a new feature whose mapping rests on the unverified origin-top Y flip (S3 card step 6) and on S3e; drawing a guessed head is worse than none. See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **Interface size setting, 100/115/130% (UI polish A21)** — a new preference plus the `core:webview:allow-set-webview-zoom` capability; revisit after the Track A type floor lands if bench reading is still hard. See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **Colour Preview moves by layer (UI polish V/W)** — needs a layer index on every move across IPC, in `gcodeGen.ts` and the engine (frozen, goldens); Track A's neutral palette removes the contradiction meanwhile. See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **DXF colour-to-layer mapping dialog (UI polish W12)** (overtaken 2026-12-27 by kerf-import-first: a DXF now opens the import window, one row per layer and colour) — a new import step; DXF keeps going to the active layer, whose default is TB5's D3. See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **Offset new imports away from existing work (UI polish W20)** — SVG artboard coordinates may be deliberate for registering to material, so Lee's view comes first. See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **Light/dark toggle in the preview wells (UI polish V H2)** — a new control; revisit if white-stroke art turns out to be common after the light wells land. See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **Move "Origin top-left" into Machine Settings (UI polish W17)** — Track A gives it its own labelled row in the Machine panel; the per-project storage problem stays parked with S4b. See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **UI polish, declined with reasons** — no key or palette row starts motion or a burn (A4: Start, Frame and Home stay deliberate clicks; Stop gets a key in TB1); START and FRAME stay visible while running, shrunk to 56 px (O4); "Stale" keeps its name, the reviewed S3/Jen C3 wording (O12); the separate Generate button stays (W7). See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **UI polish "also seen", not elevated** — hiding the grid also hides both rulers (`Rulers.tsx:183-206`); the measure readout is the Custom 5 layer yellow with no background; label case differs across menu, palette and ? sheet; there is no tooltip component (the dead `--shadow-tooltip` is deleted in A1). See `.claude/plans/kerf-ui-polish.md` → `## Deferrals`.
- **Motion-trust review and evaluation leftovers (2026-10-02):** unpinned edge tests, a WPos-only controller showing a misleading MOTION reason, a poll that can briefly undo provisional MOTION, the battery journal not naming failing tests, and other notes. See `### Deferred from kerf-safety-motion-trust review (2026-10-02)` below.
- **Native stop joiner can report an earlier stop's result as its own** — the joiner waits at most 3 s (`serial.rs:1403-1408`) then `take()`s `last_stop` (`:1409-1413`), which no stop clears and which lives for the app's whole run (`serial_session.rs:202`, `:237`); an owner whose 3 s banner wait runs out (`serial.rs:1504`) outlasts a near-simultaneous joiner, which then returns the previous stop's outcome, and the reply carries no operation id. UI polish TB1 withholds "Stopped" in TS instead (an episode shows its least-confirmed answer; it is never confirmed if any other Kerf request was reserved between the press and the last answer, if anything but a fenced job or jog line was in flight at the press, on connection 0, or at or below the epoch floor), relying on the fact that every production caller of `serial_stop_inner` runs inside one of five commands TS tracks, pinned by `stopIdentityScan.test.ts`. The native fix (an operation id in the reply, or a joiner that accepts only a result written after it joined) edits the stop and needs its own plan. See `.claude/plans/kerf-stop-reachability.md` → Diagnosis 4 and Design D.
- **Work ahead of `serial_stop` on a STOP press** — `setJobRunning(false)` runs before `emergencyStop()` (`JobActionBar.tsx:110-112`, `jobStream.ts:55-56`), so keep-awake posts `keep_awake_release` first (`keepAwake.ts:59-63`), and `emergencyStop` writes the store twice before dispatch (`connection.ts:962-963`). Microseconds, and the release runs in `spawn_blocking`, so TB1 keeps both byte-identical; moving them after the dispatch is a stop-path change for a plan with a native timing measurement. See `.claude/plans/kerf-stop-reachability.md` → Diagnosis 4.
- **START after an unconfirmed or failed stop is refused only in the closed console** — native leaves phase Unknown (`serial.rs:1493`, `:1569`) so `serial_job_begin` refuses (`:1617-1622`) and `beginJobSession` prints the reason to the console (`jobSession.ts:57-63`). Belongs with UI polish TB6 or TB7 (a visible refusal). See `.claude/plans/kerf-stop-reachability.md` → Diagnosis 5.
- **Whether a native file dialog or a native select menu takes STOP's input** — UI polish TB1 B4 opens a native dialog only when the machine is proven idle with nothing in flight and admits no job or motion while one is open, so no Kerf motion runs under one; whether the window still takes STOP's clicks and the Stop keys while one is open (owner check D-5), and whether an open select menu swallows them (D-8), is unverified platform behaviour. See `.claude/plans/kerf-stop-reachability.md` → Diagnosis 8, Design C and Design G.
- **File dialogs wait for Unlock after an alarm** — GRBL's locked Alarm and its unknown state both store as `alarm` (`machineStatus.ts:100`, `:107`), so TB1 B4 refuses file dialogs in both; keeping the raw reported state in the store would let a reported Alarm, where the controller is locked, allow them. See `.claude/plans/kerf-stop-reachability.md` → Design G and R12.
- **A tracked machine command that never settles withholds "Stopped" and file dialogs until restart** — TB1's activity ledger holds every in-flight Kerf request that can write to the controller in one set and never forgets one (`activityLedger.ts`), which is the safe direction; a native liveness probe could bound it. Recovery is physical stop first, then save, then restart. See `.claude/plans/kerf-stop-reachability.md` → R11.
- **No error boundary below the app root** — a render error anywhere in the sidebar replaces the whole app with the crash screen (`main.tsx:13-75`, moved to `AppErrorBoundary.tsx` by TB1); TB1 gives that screen a STOP and keeps the Stop keys alive, but a boundary that keeps the job bar itself rendering is unbuilt (see also the parked malformed-`gcodeResult` job-bar crash). See `.claude/plans/kerf-stop-reachability.md` → Design C.
- **Raised STOP over a dialog corner on small windows** — at the 1000 × 600 minimum (`tauri.conf.json:18-19`) every dialog wider than about 400 px reaches the 300 px sidebar, so STOP can sit over its bottom-right corner; TB1's browser check lists each overlap. If a primary button is under STOP, ModalShell (UI polish TB9) keeps panels clear of the job bar. See `.claude/plans/kerf-stop-reachability.md` → Design A.
- **Screen readers and STOP under a modal** — `aria-modal` can hide STOP from a screen reader while a dialog is open; the Stop keys are the non-pointer path. The outcome line is one always-mounted assertive `role="status"` region, and whether WebKit announces it from outside an open modal is unverified. See `.claude/plans/kerf-stop-reachability.md` → Design F.
- **UI polish TB1, declined with reasons** — Escape alone as the Stop key (it closes dialogs, so closing Preferences would end a job); Ctrl+Shift+. as the second chord (Microsoft's Bopomofo IME claims Ctrl+Shift+symbol); a STOP inside every dialog (it changes the shell's Tab order owned by TB9 and misses five surfaces); a palette row for Stop (slower than the keys or the button); raising STOP only in motion states (reachability would depend on Kerf classifying an uncertain state); a dismiss button or auto-hide timer for the outcome line (it clears on the next stop, job, send or connection); a composition veto on the Stop keys (it suppressed only chords the input method had not taken); a native operation id in TB1 (a native change; TS infers identity from the commands it tracks). See `.claude/plans/kerf-stop-reachability.md` → Design.
- **Fire does not look at its own M5's answer** — the Fire button awaits `M3 S…`, `G4 P0.5` and `M5` (`MachinePanel.tsx:1204-1206`) and ignores what each returns, so an `error:` reply or a refusal on the `M5` passes silently; UI polish TB1 tracks Kerf's commanded output and refuses file dialogs and the welcome guide until a clean `M5` (an acknowledged `M5` with nothing else running), but Fire itself still says nothing. Belongs with UI polish TB4 (machine-write guards) or TB7 (machine copy). See `.claude/plans/kerf-stop-reachability.md` → Diagnosis 10. (closed 2026-12-31, kerf-w1-machine-panel: a Fire whose `M5` gets no `ok` is followed by a stop)
- **The Tauri bridge can send one command twice, and the first copy can outlive its promise** — `tauri-2.10.2/scripts/ipc-protocol.js:59-68` re-sends a message over `postMessage` when the custom-protocol request or its response fails, without cancelling the first, so a STOP can send two resets and an M3 can land after its promise settled; UI polish TB1 cannot prevent it, so its bridge watch observes every fallback and keeps output maybe-on and "Stopped" withheld for the rest of the session. A native execution id or completion signal would let a later plan bound that window. A platform or native follow-up; it touches the single-reset ruling. See `.claude/plans/kerf-stop-reachability.md` → Diagnosis 4.

### Deferred from kerf-stop-reachability (2026-12-26)

From the reports and reviews of batches b1a, b1b, b2 and b3.

1. **First click from behind another app (Mac).** Built by kerf-stop-first-click, unproven until step 4 of the v0.8.33 card passes; do not claim before then that one click always stops. Left over: if a webview ever reported no focus while its window had it, every control but STOP, PAUSE and the keys would be dead, so run the behind-another-app steps on Linux and Windows before shipping there. A mouse clock ahead of the page's could let an activating click through (review W3, item 2). An open native select, a slider and a colour picker have not been tried from behind.
2. **File dialogs are not guarded (batch B4, not built).** The ledger's blocking calls (`tryBeginBlocking`, `blockingEnd`, `idleProven`) and `stopBlocksDialogs` have no callers in the app. The bridge-fallback banner now asks the person not to open or save files while connected; B4 would enforce it. B4 also needs a way to tell the person to press STOP after a `$C`, and shorter text for a stop pressed under a dialog.
3. **A buffered job's STOP always reads as not confirmed**, because the long request is still in flight at the press. Per-line is the default.
4. **Native joiner (RN5).** With three overlapping stops and two failed writes, a joined stop can count as sent when it was not. It belongs with the native joiner line in the index. The comment at `serial.rs:445-448` about a clean disconnect sending no reset is out of date.
5. **Reconnect wording and results.** "The laser didn't let go of the last connection" also shows for a slow first connect. A connect that a Disconnect overtook resolves as a success, so `autoConnect()` returns true with nothing connected.
6. **An ordinary Disconnect reads like an emergency** in the console ("Emergency stop initiated").
7. **Stop keys.** The crash screen shows nothing new when a Stop key is pressed. A chord held while disconnected stops as soon as the machine connects. Another key going up during a hold can send a second stop.
8. **The panel above the job bar can still move** Home, jog and Fire when its own content changes, such as an alarm box appearing.
9. **On the Mac, unseen:** whether the answer's words fit their box in the system font, and whether VoiceOver reads the answer from behind an open window.

### Deferred from kerf-files-first (2026-12-26)

1. **New carries on the last opened file's bed as verified.** Opening a file writes its bed size and leaves the bed marked verified, and New then keeps both. Same root as the "verified bed can drift" line in the index (S4b). A way to keep the controller's own reported bed is described in the relay report.
2. **Projects already saved with multiplied speeds are not repaired.** Kerf warns above 36000 mm/min and never divides, because power or passes may have been raised to suit. Slower multiplied speeds get no warning.
3. **Saved presets live only in the open project.** They need a store of their own.
4. **New does not reset the active layer**, so the first shape after New lands on the last layer used (TB5).
5. **New after Don't Save leaves the recovery file**, so the discarded work is offered again at the next launch.
6. **The Welcome Guide opens after a lost connection**, when the machine's state is unknown (TB1 B4).
7. **Console.** Selecting text at the bottom during a busy job is hard, a command sent while scrolled up shows no reply, and the Clear button is under 24 px.

### Deferred from kerf-import-first and kerf-import-polish (2026-12-27)

1. **SVG features ignored without a word:** dashes, markers, skew, CSS `transform` and a nested `svg`'s own offset. A dashed line in a group named cut is cut as a solid line.
2. **Alarm does not count as busy**, so an import window can open while the state is alarm. Counting it would refuse every import until the machine is homed. It needs a ruling.
3. **Near-white is not white.** An unstroked `#fefefe` shape starts on Engrave. The row shows it.
4. **DXF position.** A file is mirrored about its page only when it uses POLYLINE. The same drawing exported with LWPOLYLINE is mirrored about its own shapes and can land elsewhere.
5. **DXF engraving.** Each outline fills by itself, so a hole would burn solid. That is why an engrave layer starts on Score.
6. **One file at a time.** The others in a drop are named, not queued.
7. **Window polish:** the message when a job closes the window is cut off in the status line, notes are not read out as the window opens, one Fill+Line layer widens every list, the font warning has its own yellow, and some colours are named by code.
8. **Large files** were not timed. A traced image with a colour per path would give one list per colour.
9. **The Mac webview** has not shown the picture or taken a real drag of files.

### Deferred from kerf-canvas-moves (2026-12-26)

Closed by kerf-canvas-after: the canvas's own rule for the Stop keys, the two missing rows in the shortcut sheet, and the tied swipe that locked the wheel.

1. **A flat shape already in a saved project is still cut.** Only drawing a new one is stopped.
2. **Rulers:** a vertical label that would run under the corner square is left out.
3. **The command palette and the shortcut sheet can open during a drag**, and grouping from the palette then loses the move's undo step.
4. **Shift while rotating slowly can stick at 0.** Each move rounds its own small turn to 15 degrees.
5. **A pinch that starts within 150 ms of a sideways swipe** is ignored.
6. **Pen handles have no drag threshold.**
7. **Cost per move on large files** was not measured. The box list of all other shapes is rebuilt on every move.

### Deferred from kerf-layer-colours (2026-12-26)

Engine faults, read from the code and older than this branch. Generate a program and look before relying on any of them. A fix must change `solidBurn` in `layerDisplayColor.ts` and its tests in the same change, because no test notices otherwise.

1. **A sharp rectangle turned on a Fill layer burns the wrong area.** The engine scans a box that is not the rectangle (`gcode_gen.rs`, the `fill` arm). Turned 90 degrees, it burns as if it had not been turned.
2. **A scan angle turns the burned shape itself** for everything rastered. Joins the scan angle line already in the index.
3. **A turned ellipse in a group burns unturned** (`gcodeGen.ts`).
4. **Curved fills are clipped to the box round their anchor points**, so a pill drawn with few points can burn with flat ends.

Display items:

5. **Outlines that touch inside a group show no tint** (a letter and its hole). The full answer is one picture per group with the engine's own fill rule. Until then Properties says "Burns as one filled area. Open Preview to see it."
6. **A path that crosses itself** is tinted by the canvas's own rule, which can differ from the burn.
7. **Handles, node anchors and the marquee are still blue**, which is also the Cut colour.
8. **A layer colour the person picks is not checked** for contrast. A black layer draws black.
9. **The bed outline** is not one pixel at every zoom, and the Stroke box in Properties now shows only in SVG export.
10. **Cost was counted, not timed:** each settled zoom redraws every vector shape once, and selected shapes are stroked twice.

### Deferred from kerf-layers-first and kerf-preset-pick (2026-12-27)

1. **The Material Test window still limits every key as it is typed**, and that window burns material. It is the first one to move to `NumberField`. Number boxes in other windows and panels have not been audited.
2. **Numbers and presets already saved are not repaired or flagged.** Nothing can tell a mistyped 13 from a meant one, so the release notes ask people to check.
3. **A Fill+Line preset does not carry its outline pass**, so a layer with none gets the default 100% at 1200 mm/min.
4. **One press can be lost.** Storing Passes above 1 on a fill layer adds a row, so a press on a button below it may miss.
5. **The recording covers requests to the generators**, not the finished program.
6. **Ctrl+Y does not redo from inside the layer panel or strip.** Cmd or Ctrl+Shift+Z does.
7. **The sliders in the layer panel and strip have no spoken names.**
8. **On the Mac, unseen:** where the line beside a box lands, and whether Cmd+Z reaches a focused box or slider.
9. **Double click guard.** Quick presses on a list whose rows vanish remove only the first row. A tap straight after a touch scroll at the same spot can be dropped once. A button reused for another job, as Connect and Disconnect are, still takes the second click, so give any new motion button its own `key`.

### Deferred: npm audit findings (2026-12-27)

Shipped packages now show 0 advisories (2026-12-31, with papaparse raised to 5.7.2). Development tools show 2 critical and 8 high, which are not in the app people install. **Owed before a release:** run the audit again and name them. The development tools are their own job with a full test run, because the update moves the build tools.

### Deferred from the 2026-09-05 pause/stop investigation

Verbatim record of what the 2026-09-05 session established. Two defects, both owner-confirmed on
hardware, both blocking release. Neither is fixed; no code changed beyond adding the reproducer.

**Defect 1 — the pause volley re-arms the beam.** Root cause, traced to source (gnea/grbl
`protocol.c`, `config.h`) and confirmed on the owner's machine:

1. `DISABLE_LASER_DURING_HOLD` is **default-enabled** in stock GRBL 1.1. With `$32=1` the
   firmware raises its OWN spindle-stop override the moment a feed hold completes — the laser
   is already off before Kerf does anything.
2. `0x9E` is `EXEC_SPINDLE_OVR_STOP`, a **toggle**, not an "off" command. Arriving while the
   firmware's override is already active, it takes the `SPINDLE_STOP_OVR_RESTORE` branch,
   emits `[MSG:Restoring spindle]`, and **re-energizes the beam**. Kerf sends exactly the byte
   that undoes the protection the firmware just applied.
3. The v0.8.28 fix (62c7c36) polls `getStatusReport()` for `Hold:0` before sending `0x9E`, max
   3s. That poll **can never succeed during a job**: `serial_get_status` `try_lock`s the command
   lock, which the buffered pump holds for the whole job and the per-line pump holds for the
   whole pause (the in-flight line's `ok` never arrives in Hold). Every poll returns the
   Ok-typed empty sentinel, the loop spins to the 3s cap, warns, and fires the toggle anyway.
   That is the owner's observed 2-3 second delay, exactly.
4. Its commit message's premise — "GRBL ignores 0x9E during Hold:1" — is **not what the source
   says**. The only gate is `sys.state == STATE_HOLD`, true from the moment `!` lands.
5. Why it was invisible in review: `src-tauri/src/sim/grbl.rs` models `0x9E` as unconditional
   "clear spindle" and does not model the firmware's automatic laser-off at hold-complete. Every
   green test certifies a protocol the real controller does not run. The TS test for the v0.8.28
   fix mocks `getStatusReport`, so it never meets the lock.
6. Owner-confirmed 2026-09-05: both `WARNING: Machine did not reach full Hold within 3s` and
   `[MSG:Restoring spindle]` appear in the console on a real pause.
7. Visibility depends on power mode: under `M4` the beam is dark whenever the head is stationary,
   so the re-arm is invisible; under `M3` (the default for a fresh layer, and the mode of the
   2026-09-02 test) the beam relights on the parked head. This is why a later `M4` pause test
   "passed".

Fix direction (designed, NOT implemented): stop sending `0x9E` blind — read the `A:` accessory
field of the status report (`A:S` = spindle output energized) and send the byte only if the beam
is still on after hold-complete; move the hold check off the command lock so it can observe the
machine; correct the simulator to model the toggle and the automatic hold-off so the tests fail
the way the hardware did; make `emergencyStop` verify via the same flag rather than assume.

**Defect 2 — the laser-switch wedge.** Intermittent, hardware-confirmed, NOT diagnosed. The
controller stops acking line commands after an `M3`/`M4` while still answering `?` with `Idle`;
Kerf's idle-stall detector (`DEFAULT_IDLE_STALL_TICKS = 3`) correctly reports `terminal lost` and
fires the safety volley, which is also unacked, until `0x18` recovers it. Observed console
sequence: `G0 X33.840 Y-248.913` ok → `G1 X33.840 Y-248.913 F12000 S0` ok → `M4 S400` **no ok** →
watchdog → `M5` no ok → soft reset → recovered. Ruled out by console probes on 2026-09-05: the
failing coordinate itself (both `G0` and `G1` to it ack and move when sent standalone), and a
laser command arriving mid-move with status polling active (a slow `G1` crawl with `M4 S20` sent
in flight acked cleanly and did not fire the beam). Same-spot-twice then not-at-all across runs
rules out both a cable fault and a deterministic bad line; the trigger is timing-dependent.
Suspects remaining: the zero-length `G1 …F… S0` immediately preceding the laser switch, and a
laser switch arriving while a **rapid** (`G0`, not `G1`) is still in flight. Kerf should also
learn to recover from a lost ack (compare machine position against the last command's target and
resend only if it never arrived) rather than aborting the job — designed, not implemented.

**Controller identity (2026-09-05).** The owner's machine is a **vendor GRBL fork**, not stock:
`[VER:1.1f.20220810:]`, vendor string "CV master-release 3.0.4", `[OPT:VHL,127,65536]` — a
**127-block planner and a 65536-byte RX buffer**, versus stock GRBL's 15 and 128. Two
consequences: (a) stock-GRBL source is evidence about intent, never proof about this machine's
behaviour — the wedge is not a stock behaviour; (b) **Phase 2A's premise is questionable on this
hardware** — a 127-block planner means per-line streaming already keeps this controller fed, so
the stutter buffered mode was built to cure may not exist here. The Phase 2A A/B test (gate D1c)
should record this before buffered is considered for default.

**Tooling.** `scripts/probe-grbl.py` (committed 2026-09-05) drives the controller through eight
laser-switch sequences at job speed with the laser capped at 1%, repeats each, and writes a
timestamped wire trace. It reproduces Kerf's exact per-line protocol including the 1Hz `?` probe
and the 3-strike idle-stall rule, records whether the controller still answers `?` while wedged,
and recovers with `0x18` between variants. Smoke-tested against a pty fake in both healthy and
wedging modes. **Awaiting the owner's trace log — that log is the input to the fix plan.**

**Minor, unrelated, found in passing:** the Machine panel's "Laser mode ($32=1) — M4 dynamic
power active" (`MachinePanel.tsx:617`) describes the *machine's capability*, while the G-code
console warning describes the *layer's* power mode. Read together they look contradictory. Reword
the sidebar to say the machine supports M4, not that M4 is in use.

### Deferred from kerf-fence-reopen (2026-09-24)

Why deferred: both are Razor NOTEs on a PASS review; neither is a safety hole in the shipped state, and the relay was scoped to wiring the fence. Verbatim from `~/marvin/state/relay/kerf-fence-reopen-razor-review-b1.md`:

**N2 (NOTE), `src-tauri/src/commands/serial.rs` stop result branch (b) vs `resend_reset_after_in_flight`: the message can be wrong in one window.** After the writer drops `command`, the stop's `try_lock` banner read races the writer's realtime re-send. If the stop reads banner #1 and confirms before a FAILING re-send calls `mark_resend_failed`, the result is `Confirmed` and carries "reset re-sent after it". That is false: the re-send then fails, and phase goes to Unknown (plain store, so admission stays closed). The TS stream separately reports `in-flight-unreset` with the physical-stop line, so the operator ends up correctly instructed and the state is safe. Two things follow. First, the Confirmed message is untrue in that window. Second, the module doc's "the re-send can never reset an idle controller" is loose: a successful re-send can land microseconds after the stop's CAS to Idle. That second reset is harmless, because the first 0x18 already reset the controller. The window needs a realtime write to fail right after one succeeded (for example a USB pull). R8a covers the mark-before-CAS ordering only. Informational; no change required for this batch.

**N4 (NOTE), `src/lib/machine/__tests__/serialTraceHarness.ts` model fidelity.** The fence model allocates a fresh job id per `serial_job_begin` (`++_jobEpoch`), and its `serial_stop` returns `epochAfter === epochBefore`. Rust's `serial_job_begin_inner` returns the connection epoch, which repeats across consecutive normally ended jobs and increments only on connect, a confirmed stop or disconnect. No current test depends on the difference. It is not a production hole either: `beginJobSession` serialises producers, and per-line sends are awaited. But a future TS test of "a previous job's stale line is refused after a normal end" would pass in the model and fail against Rust. Worth a comment in the model.

### Deferred from kerf-fence-single-reset (2026-09-24)

Why deferred: the two regressions were reported by Lee mid-relay and need a reproduction with console text before any fix; the three Razor NOTEs are outside the relay's scope or would be a refactor, not a fix-pass item.

**First-Start-of-session bug is back (Lee, 2026-09-24, this session).** Lee reported it and, asked which bug, confirmed "First Start of a session" (not the laser-switch wedge, not Test Fire). This is the bug the v0.8.18 shipped entry records: connect() never soft-reset GRBL, the first job desynced and the pump wedged; the fix was connect sending 0x18 + a 2000 ms settle before `$$`, the run_pump idle-stall detector (which turns a wedge into a disconnect), and JobActionBar disconnecting after a stall. Since that fix, a recurrence would surface as a disconnect on the first job, which is how Lee describes it. Not yet captured: which build, when first seen, and the console text. I believe, from the relay record (not verified against a recurrence), that the 2026-09-22 stop spine and the 2026-09-24 fence relays both touch the stop/reset/admission path the v0.8.18 fix leans on (connect reset, banner drain); that is a lead, not a finding.

**Disconnect / reconnect often hangs (Lee, 2026-09-24, this session).** Lee's words: "the disconnect/reconnect pathway often gets hung up." Not yet captured: which step hangs, build, console text. Leads from the tree, unverified against a recurrence: disconnect routes through `serial_stop` when a job is active and then waits for the command lock behind any running pump; the stop's Step 5 flush is a blocking `tcdrain` (A12, parked above); connect sends 0x18 plus a 2 s settle before `$$`; the v0.8.18 entry records an earlier "port busy" on reconnect.

Verbatim from `~/marvin/state/relay/kerf-fence-single-reset-razor-review-b1.md`:

### N3 (NOTE). The golden `src-tauri/tests/golden/stop_result_fixture.json` still carries `"inFlightWrite": false`.
It is out of scope for this relay (golden files untouched), and no test reads it. `b1_stop_result_fixture_round_trip` builds its variants inline, despite `ARCHITECTURE.md:194` saying the file is "round-tripped in serial.rs tests", and serde ignores the unknown field. It now documents a field the backend no longer emits. Park it for the next batch that may touch goldens.

**N8 (NOTE).** The pin holds only while the close goes through `close_admission`. X2i writes `phase` and `admitted_job` inline after a take-and-drop, and it passes all 329 tests, because both fields are `pub(crate)` and nothing forces the stop to use the helper. This is no longer the "narrow a guard's scope and ship green" regression W1 described: it requires deleting the helper call, and review would see that. Making `phase`/`admitted_job` writable only through `SerialSession` methods would close it, but tests poke those fields directly, so that is a refactor and not a fix-pass item.

**N9 (NOTE, test-only).** `try_lock().is_err()` is also true when `submit` is poisoned and not held (`TryLockError::Poisoned`), so after a writer panic the assertion cannot catch a barrier-shaped caller. Production is unaffected (the assertion is `cfg(test)`, and the guard parameter still documents the contract). `matches!(self.submit.try_lock(), Err(TryLockError::WouldBlock))` would be exact.

### Deferred from kerf-evidence-e1a (2026-09-25)

**Why these are here:** the parent plan's seven Out-of-scope lines (`~/marvin/state/audits/gap-2026-09-24/kerf/PLAN-silent-drop-and-evidence.md` §Out of scope, written by the first E batch to close), plus one Razor WARNING that was left unfixed because it is out of scope.

- **Scan angle spills the fill (Razor W1, 2026-09-25).** The Rust fill arm scans `R(+r)*AABB(R(-r)*shape)` with the layer scan angle folded into `r` (`gcode_gen.rs:925-970`). Measured by probe: an unrotated sharp rectangle on a Fill+Line layer at scan angle 45 burns up to 14.6 mm outside the rectangle in `fill`. The maskFill arm also rotates the shape itself by the layer angle, and burns 7.9 mm outside at 45. The test `f10_fill_scan_angle_covers_full_area` asserts the expansion instead of forbidding it. Scan angle and angle increment are live LayerPanel controls. The fix is in Rust. Until then, Fill and Fill+Line layers with a non-zero scan angle can engrave outside their shape.
- Converting the other two comment-and-skip sites (`gcode_gen.rs:897-906`, `:1198-1203`) to errors belongs with astra 2.6 bounded generation.
- Kerf offset is never applied to fillLine perimeters (`gcodeGen.ts:416-478` handles line mode only). This is Gate D2 (DECISIONS: Gate D2 is explicitly a "Lee + architect call") and astra 2.3.
- The per-line and buffered paths filter job lines differently (`jobStream.ts:326` vs `serial.rs:825-830`). It is harmless today; treat it as a lead.
- The owner session itself (astra 3.2): Lee runs it. The plan only makes it runnable.
- Production-body stop verification against the simulator (relay-plan D2) goes with the next batch that touches the stop.
- Moving the committed probe log out of the public tree, and the existing controller-model comment at `probe-grbl.py:53` (decision `kerf-d12`).
- Any change to the stop, fence or submit lock is out (DECISIONS 2026-09-24).

### Deferred from kerf-safety-s1 (2026-09-25)

**Why these are here:** the first five are the parent plan's Out-of-scope lines (`~/marvin/state/audits/gap-2026-09-24/kerf/PLAN-safety-gate-class.md` §Out of scope). S1's plan named the Fire button and `exceedsWorkspace` lines. The last three were found in review and not fixed in S1.

- WPos/MPos conversion and WCO-aware jog envelopes (astra 2.5 proper). This needs a live frame map from an owner session.
- `$23` sign inference and automatic homing/unlock: never.
- Astra 2.3 (release envelope → corrections) and 2.6 (bounded generation): 2.3 waits on decision `kerf-d9`.
- Any change to the stop, reset, fence or submit lock (DECISIONS 2026-09-24 pin).
- `$31` / Min Pwr (decision `kerf-d11`).
- **The Fire button is a powered door outside the admission.** `MachinePanel.tsx` Fire (`M3 S…`, `G4 P0.5`, `M5`) fires the beam stationary for focus and test, by design (M3 is for the stationary beam, DECISIONS 2026-09-10). Its gating is not unified with the four job doors, and it has no laser-mode, bed or stale check. It needs its own review.
- **Material test `exceedsWorkspace` is a third bounds copy.** `MaterialTestDialog.tsx` keeps it as a UI hint that can disagree with the gate. The gate decides.
- **Stale status shows a green Idle and Ready** (Jen C3, 2026-09-25). While `statusStale` is true, MachinePanel and StatusBar still show a fresh green "Idle" and "Ready" while START's title says stale. The screen says safe when Kerf does not know. **Owned by S3** (coordinator, 2026-09-25): fold it into S3's scope at lift. S1 and S3 ship in the same build, so no build reaches Lee with green-while-stale unless he has been told.
- **A malformed `gcodeResult` crashes the job bar.** The S1 behavioral evaluator injected a malformed result through the store and blanked the UI. The injection was synthetic and no production path is known to produce one, but the job bar has no guard. Noted 2026-09-25.
- **Material-test enablement and the click can disagree at the edge** (Razor N11). The disabled state checks the grid outline's extents, while the click-time gate checks the full grid program. When they disagree the click refuses, so it fails safe.

### Deferred from kerf-refresh-cut-vs-screen (2026-09-25)

**Why these are here:** the plan's `## Deferrals`, verbatim (the first seven), then five items found in review and not fixed in this relay.

- **Flip on a group, or on a rotated rect or ellipse, does nothing on screen or in the cut** — `flipObjects` stores a negative scaleX/scaleY on these (geometryActions.ts `flipObjects`, single-select rect/ellipse/group branch and the multi-select branches), but no renderer, cut path or composition reads it (`composeGroupChild` treats scale as a sign-only flag it does not composite; `CutObject` has no scale). Every trace is a group, so mirroring a traced logo for reverse engraving silently does nothing. Found by code reading 2026-09-22 (refresh-cut-vs-screen), not browser-confirmed.
- **`ungroupSelected` drops a rotated group's rotation** — children land unrotated at their stored offsets; documented in code as pre-existing (geometryActions.ts `ungroupSelected`), not indexed until now. Noted 2026-09-22 (refresh-cut-vs-screen).
- **A group's own `visible` flag is ignored by both the cut and (after refresh-cut-vs-screen F1) the canvas** — both decide visibility per leaf; no UI sets a group's `visible` today, so this is latent. If an object-visibility toggle is ever added, it must propagate to descendants or both consumers must learn ancestor visibility. Noted 2026-09-22.
- **Text layout width mismatch between Pixi and opentype** — the canvas draws text with Pixi's metrics while the cut (and Convert to Path) lays glyphs out with opentype's advances, so cut text can sit a font-metric off from the drawn text; mirrored text (F5) inherits the same offset about the box centre. Pre-existing; noted 2026-09-22 (refresh-cut-vs-screen).
- **SVG arcs as cubic handles instead of polylines** — rejected in refresh-cut-vs-screen F2 because `pointsBBox` is anchors-only; revisit once bounding boxes account for curve extrema, which would also stop tessellated arcs faceting when scaled up inside Kerf. Noted 2026-09-22.
- **Layers panel counts, select-by-layer and the Properties layer badge read top-level objects only** — `selectByLayer` (store/index.ts), the Layers panel's per-layer object list, count and selected-highlight (LayerPanel.tsx), and the Properties panel's layer indicator (PropertiesPanel.tsx) all filter top-level `objects`; grouped children on another layer are honoured by the cut and (after refresh-cut-vs-screen F1) the canvas but never listed, so hiding a layer can remove half a group that the panel shows under no layer. Selection is top-level by design, so this is a listing gap, not a cut defect. Noted 2026-09-22.
- **Already-imported SVG arcs keep their old coarse tessellation** — F2 fixes import only; affected objects are repaired by re-importing the source SVG, and nothing marks which objects came from arcs. Noted 2026-09-22 (refresh-cut-vs-screen).
- **Converted-text counters draw as a stacked lighter fill, not holes, on a Fill layer** (Jen C1 on cut-vs-screen; pre-existing; NOT in R2 canvas-display's plan, unowned).
- **On about 6-10% of page loads the canvas never draws** (R1 behavioral evaluator; also on the S1 branch; pre-existing).
- **A text-tool click creates the text box and immediately loses it** (R1 behavioral evaluator; pre-existing).
- **Every wheel zoom logs a passive-event-listener console error** (R1 behavioral evaluator; pre-existing).
- **Canvas render cost with large nested groups** (Razor W4). Composition runs per leaf per render; about 110-129 ms per redraw at 2,000 contours in a benchmark. Browser median was unchanged, but p90 roughly doubled on a loaded machine. OWNER PERF STEP: re-measure on an idle machine.

**Owner desktop-app test (Tauri-only), from the plan:**
1. Trace an image of the word BOB and open the G-code preview. The canvas and the preview show the same letters, holes included (F1).
2. File > Import Image and drag-drop of the same 600-DPI PNG produce the same size (F3).
3. Flipped text engraved on scrap reads mirrored, and rotated text engraves as one rotated line (F5).
4. After reordering layers, a traced group's G-code uses the group's layer power and speed (F6). Then make any edit, reorder, and press Ctrl+Z. Regenerate: the S and F values still match each object's layer (F7).

### Deferred from kerf-evidence-e2 (2026-09-25)

**Why these are here:** the E2 plan's Stage 3.5 obligations, verbatim.

- **Probe contract changed (E2)** — the Tooling paragraph under the 2026-09-05 deferred section describes the pre-E2 probe; the current contract is in docs/qualification-card.md.
- **Wedge diagnostic "plain command while wedged" retired (E2)** — the probe no longer writes a line before its reset; if session A needs that datum, it needs a new plan that writes the probe line with output isolated only.
- **Stop and hold at job feed (E2)** — the probe's hold-m4/stop-m4 refuse feeds above 600 mm/min so the event lands inside a 20 mm segment; astra 3.2 steps 8-9 "then admitted job feed" needs a longer segment and a larger checked region, in a new plan.

### Deferred from kerf-evidence-e5 (2026-09-25)

**Why these are here:** the E5 plan's four Stage 3.5 lines (the third updated to what the fix pass actually made the sim do), plus Razor N8.

- **Sim A: refresh cycle not modelled (E5)** — the captured controller reports A: only on override-refresh reports; the sim emits it on every report.
- **Sim wedge: $ lines still ack (E5)** — unknown on hardware; revisit when session A captures the wedge.
- **Sim: setting writes accepted in every state (E5)** — stock refuses $N=V with error:8 outside Idle/Alarm and error:2 on a bad number; the sim acks writes in every state and rejects only non-finite numbers (error:2), acking other non-numeric values without applying them. The buffered job writes $32=1 first, possibly while a previous job drains.
- **Sim: 0x18 always stops the beam (E5)** — DECISIONS 2026-09-05 records a 0x18 that did not (2026-09-02); no fixture models it.
- **The Rust `$32=1` gate accepts on `ok` alone and never reads back (Razor N8 on E5)** — `serial.rs` buffered-start gate; half of the pin "START refuses until laser mode and power scale are written and read back matching" is unmet for buffered jobs. E5 makes the ack-without-apply failure representable (ignore fault), but no test drives the gate with it. Candidate owner: safety S1b ("Buffered START checks laser mode instead of writing it") or relay-plan D2. (shipped 2026-09-25, kerf-safety-s1b: the write is deleted and the buffered start refuses unless the readback-set flag is true)
- **Working pause/resume on the owner's controller** (Lee, 2026-09-25: "Leave the pause button for now but ensure we have a plan to make it function in the future.") Plan: `.claude/plans/pause-resume-future.md`. BLOCKED on a DECISIONS amendment: the status-only evidence ruling makes a dark hold unqualifiable. See `### Deferred: working pause/resume (Lee, 2026-09-25)` below.

### Deferred: working pause/resume (Lee, 2026-09-25)

Lee, 2026-09-25, relayed by the coordinator: "Leave the pause button for now but ensure we have a plan to make it function in the future." The Pause button is unchanged; it still stops the job with no resume. The forward plan is `.claude/plans/pause-resume-future.md` (documentation only, no code). It covers:
- what stock GRBL 1.1 and the owner's vendor fork are evidenced to support for hold and resume;
- why Pause falls back to a stop today;
- what Kerf would change (never send `0x9E` again; hold only on all-M4 jobs first; any non-zero power reading, restore message or timeout during a hold ends in the existing immediate `0x18` stop);
- a staged hardware qualification (a scrap witness card with a deliberate control burn, and an optical sensor as the step up);
- the risks.

**Blocker:** the 2026-09-10 status-only evidence ruling ("Hardware evidence for this program is status-only; optical shutdown cannot be qualified …") makes a dark hold unqualifiable. It needs Lee's amendment before this plan can run. The 2026-09-10 pause ruling's "effectively permanent for now" lifts once that amendment is made. Capture evidence: under M3, `0x9E` gives `[MSG:Restoring spindle]` and the reported power returns on a parked head (capture lines 869-872). Under M4 the same sequence reports 0 throughout (lines 916-934). `~` has never been sent to this controller under capture.

### Deferred from kerf-safety-s2 (2026-09-25)

**Why these are here:** the S2 plan's six Deferrals, verbatim, plus Razor's N1 and N2. Deferrals 2 to 4 are also carried in `.claude/plans/pause-resume-future.md`, which owns them.

1. **The engine arms every job with positive S on standalone mode lines. This is an X1-class hazard on every M3 layer of every real job.**
   - Where: `src-tauri/src/engine/gcode_gen.rs:303, 595, 632, 708, 747, 827, 858, 1104`.
   - What happens: on a layer set to M3, the beam fires with the head stationary at every path start. It is the same class S2 closes for the material test.
   - It needs **its own batch**. The engine is remediation-frozen, and the golden fixtures change, so it needs `env -u KERF_UPDATE_GOLDEN` discipline: regenerate once, deliberately, reviewing every changed golden line as a mode-line `S0`.
   - The close report raises it to the coordinator as a gap in the parent plan.
2. **Pause during the drain window is reported as an alarm or a completion, not as cancelled.**
   - Owner: `.claude/plans/pause-resume-future.md`.
   - This is today's behaviour of the unchanged Pause button: `pauseJob` (`jobStream.ts:47-57`) never calls `stopActiveSession()`.
   - The one-line fix: `pauseJob` calls `stopActiveSession()` fire-and-forget before `store.setJobRunning(false)`, in `handleStop`'s B3 order and with its comment (`JobActionBar.tsx:106-111`).
   - Its mutant, in the style of the critic's S2-M8: delete that call. It must go red on a test that seeds a real session via `beginJobSession` (with `serial_job_begin` mocked to return `1`), clicks Pause, and asserts `getActiveSession()?.cancelled === true`.
   - The existing `pauseJob` tests (`machineJobLoop.test.tsx:716-775`) stay green: with no active session, `stopActiveSession` returns at once.
3. **Dead hold-wait with a stale comment.**
   - Owner: `pause-resume-future.md`.
   - `jobStream.ts:348-354` can never see `"hold"` while `jobRunning` is true, and its comment cites an `emergencyStop` re-poll that B4 removed. It should be fixed or deleted with the pause work.
4. **Owner test card step 6 ("Pause / resume", `docs/test-card.md:57-63`) instructs a Resume that does not exist.**
   - Owner: `pause-resume-future.md`, which rewrites it when the button's behaviour is settled.
5. **The material-test cut presets default to M3** (`MaterialTestDialog.tsx:46`, `:76`). This sits against the 2026-09-10 M4 ruling ("not for cutting"). It is a product call.
6. **Labels vanish silently when the font fails to load.** `textToGcode` returns `[]` (`textGcode.ts:82`, `:85`), so the card burns with no labels and no warning.
7. **Material-test invariant gaps (Razor N1, N2 on S2).**
   - N1: invariant I2 checks that a powered G1 carries an X or Y word, not that the head moves. A zero-length powered G1 survives, and a probe found 13 and 16 label G1s shorter than one step at 80 steps/mm. Under GRBL M3 those may briefly hold a lit beam on a stationary head (from stock-source memory, not verified here). This predates S2 and is M3-only, the class parked with the M3 presets. The owner card now includes an M3 Quick Cut burn.
   - N2: the I4 mode-line count is satisfied by the label mode lines alone, so deleting every cell mode line survives. This fails safe: the cells then run under M5 and do not burn.

### Deferred from kerf-safety-s1b (2026-09-25)

**Why these are here:** the S1b plan's two Stage 3.5 lines verbatim, plus Razor N8 on S1b.

- **A refused buffered START is followed by an emergency stop** — `jobStream.ts` routes any non-`refused:` `Err` through `emergencyStop` while `jobRunning` is true, so a laser-mode refusal that wrote nothing still sends `0x18`. Harmless and rare (the door refuses first), but noisy: the operator sees `<label> failed: $32=1 not verified …` followed by `STOP: 0x18 sent` for a job that never started, which a field report should not read as a fault. It is the same path the old `$32=1 gate failed` took.
- **A settings write can race a buffered START to the wire (S1/S1b X5 residual)** — the settings dialog and the MachinePanel soft-limit buttons are not `jobRunning`-guarded, so a write whose invoke lands after the stream's can take the `command` lock first; the console is excluded (`Console.tsx:188`). Owner: S4a (native snapshot); its S4a-M7 test should drive one of these doors.
- **The drain discards a STOP's reset banner without recording it (Razor N8 on S1b)** — without the `$32=1` step the window is marginally wider; worst case a false "unconfirmed, use the physical stop" message after 3 s, with the reset already sent. Removing the redundant second drain is not purely cosmetic.

### Deferred from kerf-refresh-canvas-display (2026-09-25)

**Why these are here:** the plan's four Deferrals verbatim (first four), plus Razor N1, N3 and N4, Jen C1 and C2, and the behavioral run's pre-existing findings.

- **Image texture refresh on in-place `imageData` replacement** — the texture cache is keyed by object id, and `contentHash` samples only the first 50 characters of the data URL, so an image replaced under the same id would not redraw. No current writer does this. Source: refresh-canvas-display.md F5 Risk.
- **JobPreview screen-pixel sizes not unit-audited** — the canvas-2D line widths, dash lengths and head-marker radii in `JobPreview.tsx` divide by zoom and were outside the core-6 sweep. Source: refresh-canvas-display.md F6.
- **core-16 remainder: rotated-rectangle math still copied in `getSelectionBBox` and `hitTest`** — collapse to `computeAABB` / `orientedHandlePoints` when a fix next touches either; `getSelectionBBox` has tests at toolHandler.test.ts:74-120. Source: refresh-canvas-display.md Intent.
- **core-17 remainder: `renderObject`, `renderTextObject` and `contentHash` have no tests** — `new Text()` cannot run under jsdom, and `renderObject` belonged to the cut-vs-screen relay. Source: refresh-canvas-display.md core-17 note.
- **A pending texture load can settle as its replacement (Razor N1)** — the pending mark is per id, not per load, so after an eviction an old load can fill the new request. Harmless while an id's imageData never changes in-app; shares a root with the id-only keying above.
- **Fast Refresh of Viewport.tsx loses the canvas (Razor N3, dev only, pre-existing)** — the init cleanup destroys the live app after a synchronous re-setup.
- **Each image decode redraws every Graphics (Razor N4)** — opening a file with N images costs N full redraw passes; accepted by the spec, noted for large files.
- **Node mode draws the transform handles and rotate circle over the anchors (Jen C1, pre-existing)** — same glyph as anchors; the rotate circle sits 17 px from a Bézier dot at 100%. F7 makes it visible. Follow-up: suppress handles when the node tool is active.
- **Text blurs and stair-steps at 400% zoom (Jen C2, pre-existing)** — Pixi Text resolution.
- **Rulers sit 24 px (about 6 mm at 100%) off the canvas (behavioral, Jen, pre-existing)**
- **Canvas pre-existing defects seen in R2's behavioral run** — the `]` rotate shortcut does nothing; curved pen points draw as straight lines; Rotate 90 on a multi-selection turns each object about its own centre (objects can overlap); a multi-object rotate shows no live angle readout; at 25% zoom a 4 mm square dragged from its centre resizes instead of moving; the canvas stays dead on some loads (1 of about 55 on R2, 3 of about 13 on the session branch). (Corrected 2026-12-27: the `]` key works; it was bound on 2026-09-29.)

### Deferred from kerf-safety-engine-arm (2026-09-26)

**Why these are here:** Razor W1, W2, N3 and N4 on engine-arm, and the plan's six Deferrals verbatim.

- **Pre-existing: lead-in plus a degenerate first segment emits no G0 and no mode line (Razor W2 on engine-arm): stray burn line.** A line layer with lead-in > 0 and a rounded rectangle whose corner radius is at least half its width. After a mask fill (no M5) the first G1 burns a straight line from the fill's end to the shape at layer power; after M5 the shape is silently not cut. In v0.8.30. QUEUED NEXT (coordinator, 2026-09-26): plan `.claude/plans/kerf-safety-engine-leadin.md`. Workaround told to Lee: no lead-in on rounded shapes.
- **Pre-existing: zero-length G1s with positive S (Razor W1 on engine-arm).** Rounded rectangles on a line layer emit 5 zero-displacement `G1 … S` per path per pass; under M3 on stock GRBL that is a stationary cut-power dwell at the corners. Folded into the lead-in relay above.
- **Engine-arm test notes (Razor N3, N4).** T4's empty-change guard is checked across both sets together, not per set (one-line fix: `assert!(g >= 1 && m >= 1)`); T4 and T5 can collide if all ignored tests run at once (the documented procedure runs them by name).

1. **The `fill` arm stops the head at every scan line.** Every scan line is `M5` then `{mode}`, a state change that forces a planner sync (`gcode.c:944-947`). So the head decelerates to zero at each scan boundary, and overscan buys nothing on the `fill` arm (`gcode_gen.rs:302-323`). The raster scanner already solved this: one hoisted mode line with no mid-row `M5` (`mask_fill.rs:384-427`). Fixing it changes motion and burn output, so it needs its own batch and a golden regeneration.
2. **Perforation and tab restarts stop the head at every dash** (`M5` at `:693` and `:775`, then the mode line at D and E). Under M3, each dash start gets an acceleration burn. This is a quality item of the same class as 1.
3. **The Fire button is dark on stock GRBL after any job.** `MachinePanel.tsx:902` sends `M3 S${sVal}`, then `G4 P0.5`. Every job ends `G0 X0 Y0 ; return home` (`gcode_gen.rs:1293`, `gcodeGen.ts:859`), which leaves the parser `G0`-modal. In laser mode that makes `M3 S…` sync at zero power (`gcode.c:869-873`, `:932-934`). Fire is a legitimate stationary use under the 2026-09-10 ruling. Owner check first: does Fire mark after a completed job, and before any job? The likely fix is a `G1`-modal set before the `M3`. Not changed here.
4. **G re-arms after F.** `laser_on` stays false after the overcut re-arm (`:826-828`), so a redundant mode line follows, and after this batch it forces the stop in Risks 2(b). The fix is one line (`laser_on = true;` after the F push), but it removes a line from output, so it belongs with 1.
5. **The TS mocks of engine output still show positive mode lines** (`gcodeGen.test.ts:548`, `:580`, "Mirrors the real engine output shape"). No assertion depends on it. Refresh them when that file is next edited.
6. **maskFill hands the next object an enabled spindle** (no `M5` at the end of the scanner, `mask_fill.rs:384-389`; golden 04 lines 9-33). This is safe only because `$32=1` suppresses `G0` output and START enforces `$32=1` (`canStartJob.ts:167-175`). Record it, so a future path that runs with `$32=0` (a material test, FRAME, a console-sent file) is checked against it.

### Owner card: kerf-safety-engine-arm (2026-09-26)

Verbatim from the plan. Nothing here is claimed by the relay.

1. **Release build, not hardware:** in the Tauri app, set a layer to Constant (M3), draw a rectangle, Generate, and export or view the G-code. Every `M3` line reads `S0`. Repeat with Variable (M4).
2. **Control (proves the card can show a dot).** On scrap card, at the power used below, send from the console: `G1 F1000 S0` at the current position (this sets `G1` modal), `M3 S100`, `G4 P0.3`, `M5`.
   - A dot must appear. That is the stationary beam the engine used to command on the `fill` arm.
   - If no dot appears, the card cannot show the defect at this power: raise the power one step and repeat. Stop if it never marks.
3. **M3 piece** (new build). One layer set to Constant (M3), line mode, 10% power, a speed that marks without cutting: a 20 mm square plus a 40 mm perforated line (cut 3 / skip 2). A second layer set to Constant (M3), Fill, on a 10 × 10 mm rectangle, interval 1 mm, overscan 2 mm. Look for dots at:
   - the square's start corner;
   - the start of every perforation dash;
   - both ends of every fill scan line, just inside the overscan.
   Pass: no dot at any of them, beyond the marking the line itself makes.
4. **M4 piece:** the same design with both layers set to Variable (M4). Pass: same as step 3. This is the default path, and on stock firmware it was already dark.
5. **Fill+Line, what changed (the card and the close report both carry this sentence, Fold note 4):** "After a fill, the perimeter cut on the same layer now starts from a brief stop; under constant power (M3) its start corner will show more burn than before."
   - **5a, M4 (the default):** a rectangle on a Fill+Line layer set to Variable (M4). The perimeter should start cleanly after the fill. A brief pause at its start corner is expected. Pass: no extra mark at the start corner.
   - **5b, M3:** the same rectangle with the layer set to Constant (M3). Expect a heavier start corner than on a v0.8.30 burn of the same design. This is an **observation, not a pass/fail**. Extra energy at an M3 start is constant power's acceleration burn, which the 2026-09-10 ruling already covers ("constant power (M3) exists for the stationary beam, not for cutting"). It is the same effect every other M3 path start already has. Lee notes what he sees. A mark he judges unacceptable is a question for the ruling, not a defect in this batch.
6. **Optional, Lee's call:** repeat step 3 on the current release (v0.8.30), for a before/after pair on one card. It runs the old behaviour deliberately, at 10% on card, under the same precautions.
7. **Only if Lee through-cuts on M3:** one M3 through-cut, checking that the start and close point is still cut through. If the fork had been lighting the old mode line, it was adding an accidental pierce at the start.

### Deferred from kerf-safety-s3 (2026-09-26)

**Why these are here:** the S3 plan's five Parking Lot lines verbatim, plus Razor W1, W2 and N7, and Jen's notes.

1. **A verified bed can drift from what was verified.** Four ways, and in each the jog envelope and START bounds use a size or frame nobody verified:
   - `loadProject` and SettingsDialog write the workspace size while `workspaceVerified` stays true.
   - A console `$130=`/`$131=` write leaves the bed verified at the pre-write size until reconnect, because S1 W3 does no full parse on a console `$$`.
   - `originTop` is a per-project field (`store/index.ts:507`, `?? false`) while the remembered bed is per machine, so opening a pre-`originTop` project on an origin-top machine flips the envelope to `[0, H]`.

   Recommend S4b, which already edits both store files.
2. **Material-test FRAME traces a box 3 mm off the card's border.** The frame spans `[10, 10 + total]`, the border `[7, 7 + total]`, on both axes when the border is on. Pre-existing; mirrored consistently by S3.
3. **On a bottom-left-origin machine the material-test labels engrave mirror-image.** `textToGcode` adds y-down glyph geometry to a y-up program. This is read from the code, not seen on a burn. Origin-top machines are correct after S3.
4. **A START within one poll of a jog acknowledgement is admitted.** `jogPending` is invisible to `canStartJob`, so the first job line can meet the controller mid-jog (`error:9` on stock GRBL), and the stream aborts with `0x18`. The beam is off throughout. This is critic advisory (core 6), not folded.
5. **A work offset changed from the console goes undetected until the next `WCO:`.** A console-typed `G92`, `G10 L20` or `G54`-`G59` leaves Kerf's recorded work offset stale for up to one `WCO:` interval (2.5-7.5 s), so `jogTo` can accept work-coordinate targets against the old offset. S3-M32 covers only the Set Origin button. The G92.1 button only over-refuses. Source: S3 critic re-check (c), 2026-09-25.

- **Jog envelope trusts that machine position 0 is the bed corner (Razor W1 on S3, pre-existing).** Connect resets the board, which zeroes the position wherever the head is; on an unhomed machine (or after `$X` instead of `$H`) an accepted, clipped jog can still cross the physical edge. On the owner's controller ($21=1) a limit switch alarms rather than colliding silently. QUEUED as S3c 'motion trust' (coordinator 2026-09-26, after the lead-in relay): jog requires $H since connect when $22=1; the $22=0 behaviour is Lee's open decision.
- **A jog clicked within about 250 ms of Home is clipped against the pre-home position and runs after homing (Razor W2 on S3, pre-existing).** It can drive into the home-side frame. QUEUED as S3c: a motion-in-flight flag set by Home and console motion.
- **Bed-size confirm has no upper bound (Razor N7 on S3).** A 3000-for-300 typo is remembered per machine.
- **Keyboard Tab never leaves the body (Jen, pre-existing).** The new Confirm button's focus ring is unreachable by keyboard.
- **`--accent-danger` token does not exist (Jen fix pass on S3).** The bed alert uses `var(--danger)` (#E24A4A, the value Jen gave); add the named token or confirm `--danger`.

### Owner card: kerf-safety-s3 (2026-09-26)

Verbatim from the plan; run steps 1, 2 and 6 after $H (Razor W1). Nothing here is claimed by the relay.

**Hardware-only (named, not skipped; goes on the owner's next card via evidence E4; laser isolated for every motion check):**
1. Near each edge, 1 mm jogs in X and Y move 1 mm the pressed way, and a jog at the edge is refused.
2. Five fast clicks toward an edge move at most to the edge.
3. The material test and its frame land near home in the back-left, inside the bed.
4. The engraved labels read upright, not mirrored.
5. A reconnect does not ask for the bed size (the controller reports `$130/$131`).
6. **Position Laser, watch-it-move before any burn.** Laser isolated. Click a point well inside the drawn bed: the head moves to that point on the bed and not past home. Then click near each drawn edge. Then press Set Origin somewhere else and click again: the click is refused with the work-offset reason.

### Deferred from kerf-safety-engine-leadin (2026-09-26)

**Why these are here:** the plan's seven Deferrals verbatim, plus Razor's notes.

1. **A lead-out on a rounded rectangle is silently dropped, and so is an overcut on a pill.**
   - The closing duplicate makes the last segment zero (`:527`, `:1371`), and the lead-out guard skips it (`:858`). So no `object_to_path` rounded rectangle ever gets its lead-out.
   - A pill's zero first segment skips the overcut the same way (`:826`).
   - Both are dark, so this is feature loss, not a hazard. The fix is to take the direction from the first and last real segments. It changes output for every rounded rectangle with a lead-out, so it needs its own batch and a regeneration.
2. **Lead-in and lead-out do not know which side is waste. On a hole, both mark the part** (re-scoped per fold 5).
   - **Lead-in:** the entry point uses the **outward** normal (`:546-579`, moved verbatim into `lead_in_point`). On a hole, outward is into the part, so the lead-in `G1` burns `lead_in` mm into the part.
   - **Lead-out:** the target is a straight extension of the last edge past the end (`:859-860`), which is outside the polygon on any convex closed path. On a hole, that is `lead_out` mm into the part.
   - **Overcut:** after an overcut the head is at the overcut end (`:846-847`), so the lead-out `G1` becomes a diagonal chord from there to the extension point. The overcut changes the scar's shape, not whether it exists.
   - **Route:** the geometry program, under DECISIONS 2026-09-10 ("Kerf compensation expands holes without accounting for which side is waste"). This is the same blindness. It is not this batch's class, and fixing it changes output for every program with a lead-in or lead-out (golden 12, `line_perf_overcut_leadout`).
   - **Parking Lot line, with the material outcome named:** "Lead-in and lead-out on a hole (an inner cut) burn into the finished part, a straight stub of the lead length, or a diagonal chord when overcut is also set. Workaround until the geometry program lands: use lead-in and lead-out on outer cuts only."
   - Found by reading, and confirmed by the critic's trace. No golden or fixture checks this geometry, and it needs an owner check when it is fixed.
3. **`object_to_path` emits duplicate points** (each arc's first point, `:1434-1452`, and the last arc's end). This batch neutralises them at the emitter. Making the source duplicate-free would change offsetFill rings and the optimizer's containment geometry (`optimizer.rs:304`, `:328`), so it belongs with the deferred geometry program (DECISIONS 2026-09-10) and E1b's `object_to_path` work.
4. **Inward offsetting keeps duplicated vertices un-offset** (`offset.rs:40-43`). Every inner ring of a shape with duplicates (a pill's TS contour on an offsetFill layer, `gcodeGen.ts:395`) keeps points on the outer outline, which burns spikes from the inner rings back to the edge. This batch removes only the zero-length `G1`s. Geometry program.
5. **Raster sub-step pixels.** `MIN_SCAN_INTERVAL_MM = 0.01` (`limits.rs:18`) is below one step at 80 steps/mm. A one-pixel run at that interval is an empty block, which under M3 is a stationary sync. The fix is in `mask_fill.rs` (merge the run, or clamp the interval to a step), and it touches image output.
6. **The step size is hard-coded** to the owner's controller. Reading `$100`/`$101` at START, beside the existing `$30`/`$32` readback, and passing it to generation would generalise it.
7. **The TS-side emitters are not audited for this class:** the material test and text labels (`materialTestGcode.ts`, `textGcode.ts`), and FRAME. Their W2/W1 exposure is unmeasured.

- **Razor N-notes on engine-leadin.** Battery journal records no baseline test count (req 103 PARTIAL); a run can end up to one step short of its written end (N3).

### Owner card: kerf-safety-engine-leadin (2026-09-26)

Verbatim from the plan. Nothing here is claimed by the relay.

These steps go on the owner hardware card in ROADMAP `next` at Stage 3.5. The relay claims none of them.
- Under DECISIONS 2026-09-10, as amended 2026-09-25, evidence is a witness burn on scrap card with a control burn beside it. It qualifies only emission above the card's marking threshold, at the power, dwell, mode and controller tested.
- Lee runs every step at the machine, with fire precautions in place.

1. **In the app, no laser.** Draw a 10×20 mm rectangle with corner radius 5 on a line layer set to Constant (M3), with Lead-in 3. Generate, and view or export the G-code. Its cut section starts with a `G0` line, then `M3 S0`, then `G1` lines. Repeat with Variable (M4); it starts `G0`, then `M4 S0`.
2. **Control (proves the card can show a dot).** On scrap card, at the power used below, send from the console: `G1 F1000 S0`, `M3 S100`, `G4 P0.3`, `M5`. A dot must appear. If none does, raise the power one step and repeat. Stop if it never marks.
3. **The not-cut case (W2), M3.** Use the 10×20 r5 rectangle from step 1, 10% power, a speed that marks without cutting, and Lead-in 3.
   - **Pass:** the whole rounded outline marks, plus a short 3 mm lead-in stub.
   - On v0.8.30 this shape would be skipped (the head traverses without marking).
4. **The corner dwell case (W1), M3.** A 30×20 mm rectangle with corner radius 3, same settings, no lead-in.
   - Look at the four points where each straight edge meets its arc, and at the start point.
   - **Pass:** no darker dot at any of them beyond the line's own marking.
   - Those points are where the old program stopped the head with the beam at cut power.
5. **Fill+Line, M3 then M4.** The rectangle from step 4 on a Fill+Line layer with Lead-in 3.
   - **Pass:** no mark runs from the end of the fill to the start of the outline.
   - A brief stop before the outline starts is expected (engine-arm's plain-words sentence already covers it).
6. **Repeat steps 3-5 on Variable (M4),** the default. Pass criteria are the same.
7. **Optional, Lee's call:** repeat steps 3-4 on v0.8.30, for a before/after pair on one card. That runs the old behaviour deliberately, at 10% on card, under the same precautions.

**Workaround line for the card (not a test, fold 5):** "Use lead-in and lead-out on outer cuts only. On a hole (an inner cut), both currently burn into the finished part: a straight stub, or a diagonal chord when overcut is also set. This holds until the geometry program fixes which side is waste."

### Deferred from kerf-evidence-e1b (2026-09-27)

**Why these are here:** the plan's Stage 3.5 obligations verbatim, plus Razor's notes.

1. **Rust comment-and-skip sites: five, not two.** This replaces the scope of the E1a line (`ROADMAP` "Two more Rust comment-and-skip sites"), which stays verbatim. The five were:
   - the `fill` arm's non-rectangular-paths skip (`gcode_gen.rs`, the fill arm);
   - maskFill degenerate mask;
   - maskFill all-background mask;
   - maskFill scan error;
   - `object_to_path`'s stderr-only fallback. **E1b took its unknown-type half** (the guard at the top of the object loop). What stays parked is a **point-less `path`**, which becomes an empty path skipped with no G-code trace by the line arm and the offsetFill arm.

   Why E1b did not take the four that remain:
   - E1a assigned these sites to astra 2.6 bounded generation.
   - The three maskFill sites and the point-less `path` handle an object that exists but yields nothing burnable, or failed rasterisation. `generate_gcode`'s contract skips degenerate geometry per object by design, and making an invisible sliver fail the whole job is a behaviour call that belongs to 2.6.
   - The `fill`-arm skip is the closest to E1b's class (a real shape left uncut), reachable from a `fill`-layer rectangle carrying a non-4-point or open path. The arm's own comment says the fix is TS routing to maskFill, as E1a did for `fillLine`. A Rust error alone would refuse the job with no route to a cut.
2. **`Layer.mode` is not validated when a project loads** (`fileOps/index.ts:40`, `:634`). After E1b an unknown mode fails at Generate with a named error; validating at load would tell the operator earlier. A TS lead, not scheduled.
3. **The scan-angle fill spill (Razor W1 on E1a)** stays parked as written. E1b fixes nothing there, and no E1b test asserts anything at a non-zero scan angle (T6 runs at scan angle 0).
4. **Razor N1 (E1b): `passes: 0`.** The unknown-mode Err sits inside the per-pass loop, so a layer with `passes: 0` still returns Ok with the object silently omitted. This is pre-existing and applies to every mode. The UI clamps passes to at least 1, but a project file can carry 0. The new `generate_gcode` doc comment's "never returned" overclaims this case. The fix is either a guard that refuses `passes < 1` at the command boundary or a clamp at load; it is a small relay of its own.
5. **Razor N2-N6 (E1b), test notes:**
   - T6's edge-reach check pools the fill and the line overlay, so fill coverage at 30 degrees is not pinned on its own.
   - T6 treats an M3/M4 with no S word as S0, which holds only because the S0 pin is enforced elsewhere.
   - The README "Regenerating" lead-in reads as a fragment.
   - T12 can be dodged by a rustfmt-wrapped reader line.
   - The IPC deserialisation path is not exercised; the owner release-build check in `next` is the end-to-end proof.

### Deferred from kerf-safety-motion-trust (2026-09-29)

**Why these are here:** plan `.claude/plans/kerf-safety-motion-trust.md` (revision 2) indexes its deferrals at plan time (critic round 1, F7). The plan supersedes S3c revision 5, which Lee held on 2026-09-29 for a combined fix.

1. **S3e, frame qualification.** A per-machine "frame qualified" state, keyed by the S3 bed key (port plus `$3/$23/$100/$101/$130/$131`). Jogs refuse until its card passes. It carries S3c revision 5's frame steps and the round-5 containment requirements: an independently verified physical stop, and scale and travel qualified before the test. The motion-trust plan makes no claim that a jog cannot reach the frame on a mis-framed machine. Whether jogs should refuse on every unqualified machine until S3e ships conflicts with Lee's 2026-09-10 full-feature ruling, so that goes to Lee.
2. **Attestation for `$22=0` machines.** It needs a motion-free current-session window, an unambiguous physical corner and direction, the hazard shown before confirming, and hardware qualification. Until then, `$22=0` refuses jogs.
3. **Jobs, FRAME and the material test do not require homing** (`canStartJob`, S4c). Jobs are in the motion ledger only for observation.
4. **No alarm-code discrimination.** Every alarm revokes trust, including soft-limit alarm 2.
5. **Console motion stays unclipped by policy.** It is counted, and refused on a stale connection or a malformed payload, but not bounded.
6. **`$10` WPos-only controllers lose jogging** (fail closed).
7. **A protocol-level barrier** (for example `G4 P0` synchronisation), if card step 4 disqualifies the timing-based observation barrier on the owner's controller.

### Deferred from kerf-refresh-editing-shortcuts (2026-09-29)

**Why these are here:** review notes, behavioural-evaluation concerns and fix-pass leftovers from this relay. The plan's own seven deferral lines are in the index above, verbatim.

1. **Test gaps (Razor):**
   - b1 N2: the dev-only hidden-modal warning is not exercised by any unit test (jsdom has no `checkVisibility`); it was verified in the browser only, twice.
   - b1 N10: the test named "the palette closes before running it" pins closed-after, not the order. No current action reads the palette's open state, so the order has no observable effect today; the name overclaims.
   - fix2 N3: the source scan checks that every `aria-modal` file calls `useFocusTrap`, not that the ref sits on the modal root.
2. **Focus-contract edges (Razor fix2 re-check):**
   - The central Tab fallback contains focus in the first `aria-modal` root in the document, not the topmost. It only matters when two modals are stacked, which no current flow does except the PDF-to-image handoff, where the older one is closing.
   - (Closed in this relay, fix5.) The ? sheet drew a 2px accent focus ring round its whole frame when it took programmatic focus; a CSS rule now suppresses it on a programmatically focused non-interactive dialog root.
3. **Escape timing in other dialogs (Ted, b1):** the ? sheet and the palette needed `stopImmediatePropagation` on the Escape they consume, because the global handler runs after React commits the close and also deselects. Every other dialog that closes on Escape through its own window or document listener (useEscapeClose and similar) probably has the same effect: closing Nesting or Preferences with Escape may also deselect. Pre-existing, some of those dialogs are frozen; needs a per-dialog check.
4. **Speed not re-clamped when the cap drops (behavioural CONCERN):** the strip clamps a typed Speed to the connected machine's max feed, but a stored speed above a newly lowered cap is not re-clamped until it is edited. Related: the keystroke-clamp line above (b2 N4, LayerPanel parity kept on purpose).
5. **Palette and paste polish (behavioural CONCERNs):**
   - The command palette has no Copy, Cut, Paste or Paste in Place rows.
   - Ten rapid Ctrl+V presses stack every copy on the same +10 mm spot (no cascading offset).
   - The View menu shows no snap state; only the status-bar dot does (per Jen's spec there is no checked state for Toggle Snap or Toggle Grid today; parity rule).
   - At 375 px wide the ? sheet is cut off on the right and the palette (fixed 480 px) is clipped on both sides. Desktop app; noted only.
6. **Plan expectation corrected, not a defect (F5):** the plan said a half-drawn pen path is discarded when the palette switches tool. It is kept as an open path once it has two points: `cancelPen` commits two or more points by design, and the V key and Escape do the same. The palette now has parity with both, which was the fix's goal. A one-point pen is discarded.
7. **Jen Stage 3 CONCERNs not acted on in this relay:**
   - Onboarding's Next button: the focus ring on the accent fill reads as a double border.
   - Pre-existing menu label wrap: Align Bottom and Frame Selection wrap in their menus.
   - At 375 px the ? sheet scrolls horizontally and the palette overflows (desktop app, low weight; also item 5 above).

### Deferred from kerf-safety-motion-trust review (2026-10-02)

**Why these are here:** Razor's NOTEs across the three batches, the behavioural evaluation and Jen that were not taken in the relay. The plan's own seven deferrals are in `### Deferred from kerf-safety-motion-trust (2026-09-29)` above. P70 (the jog-pad Home key live mid-job, routed from the UI polish plan) shipped in this relay.

1. **Test gaps (Razor):**
   - B1 R1: the read-site source scan's handling of `//` and `/* */` comments. B1 R2: the test helper's `try_lock` can collide. It fails only, never passes wrongly.
   - B2+B3 N5: a wait-until-blocked probe instead of the 50 ms settle in the N4 STOP-ordering tests. N6: T-C3's suite-wide `invoke` interception blames later tests in files that never reset their mock.
   - B4 RN1: no test evicts or clears the remembered console line mid-click. This is moot since fix2: the flash reads `jog()`'s own outcome and no longer reads the console.
   - The mutation-battery journal records no failing-test names, so a "kill" by a timed-out test cannot be told from a real kill (Razor B2+B3 N4; T-C6 now has an explicit 60 s timeout).
2. **Behaviour notes (Razor B2+B3):**
   - N7: a status poll already in flight can briefly undo the provisional MOTION display. Native still refuses, so this is a display glitch only.
   - N8: a `$10` WPos-only controller shows a MOTION reason forever. Plan deferral 6 (WPos-only controllers lose jogging) covers the cause; the reason text could name `$10` sooner.
3. **Panel notes (Razor B4):**
   - N5: make the trust fields in `JogGateState` required, so tsc enforces the wiring.
   - N8: a malformed refusal in the middle of a per-line job sends no stop. This is pre-existing and unreachable with generated G-code.
   - RN2: a malformed refusal that stopped matching the parser would get the old "controller no longer accepting" wording. It still ends cancelled with no stop, and the pinned native text would catch a native-side change.
   - Re-check 2: the module-level `lastSendFailure` can show another send's "Send failed" text if two sends fail within the same few microtask ticks on a dead port. Cosmetic; both lines stay in the console.
4. **Layout (Jen Stage 3):** at 1280x800 the Machine panel is clipped in every state. `scrollIntoView` after Confirm bed size was parked, not required.
5. **Behavioural side finding:** the app reconnects by itself on load when it remembers a port. This is pre-existing and noted for the connection-lifetime work.

### Deferred from kerf-ui-polish-a1 (2026-10-04)

Carried from Jen's Stage 3 review (`~/marvin/state/relay/kerf-ui-polish-a1-jen-review.md`) and Razor's review and re-check (`~/marvin/state/relay/kerf-ui-polish-a1-razor-review.md`). None was caused by A1; each goes into the named batch's brief.

- **Jen C4 (A6):** the SPEED row's "mm/min" unit clips in the right panel, and no batch owns it. The fix needs `min-width: 0` on both the wrapper and the range input; either alone does nothing.
- **Jen C5 (A12, A2):** the Machine header's focus ring is clipped and needs a -3px offset; the checkbox row needs 24px.
- **Jen C6 (every later batch):** tan (`--accent-warm`) survives in many files beyond the polish plan's list. A12's plan adds a tan Fire border, which the one-blue ruling (DECISIONS, 2026-10-02) forbids. Correct A12's brief before dispatch.
- **Razor N (A1 test):** `tokenContrast.test.ts` parses only the first `:root` block, so a token redefined in a later `:root` escapes it. The base, focus and disabled rules are checked only through their radio half, and src has no radios, so dropping the checkbox half would go undetected. The checked radio's inner ring is untested.
- **Razor N (walker, A12):** `contrast-walk.js` cannot read `color-mix()` colours, so it misreads the tinted MachinePanel action buttons.
- **Pre-existing behaviour seen by the evaluator (TB9):** the app captures Tab for "Cycle objects", so Tab cannot move between buttons; Machine Settings ignores Escape; after closing a menu with Escape, the next menu click is sometimes ignored.
### Deferred from kerf-power-curve-presets (2026-10-05)

Closed by this relay, with the race shipped as tb3-guard: **A generation that finishes after an edit publishes an outdated result as current** (indexed 2026-10-04, owner TB6). It is closed, together with project replacement, supersession and post-publication input changes. (shipped 2026-10-05, kerf-power-curve-presets)

Carried forward:
- **Export G-code writes a stale result without warning (TB6).** `exportGcode` (`fileOps/index.ts:469-489`) checks only that a result exists. Found while re-verifying the TB3 plan.
- **TB6 also keeps** the Preview regeneration and job-outcome work, and the removal of the 15 now-redundant staleness raisers.
- **Jen C3 (A4).** The axis labels and plot are misplaced: the y title sits inside the plot, "128" is off its data position, the canvas overflows its frame by 4px, the corner handles clip, the ticks are 9px mono, and nothing is scaled for 2x. Fix: a label gutter, ticks at their data coordinates (11px sans, tabular figures), an 8px inset through the mapping functions, and a canvas scaled by devicePixelRatio.
- **Jen C4 (A4).** The editor breaks the one-blue ruling. The curve and handles go to `--accent`, the thumbnail to `--text-secondary`, the chips to Segmented, and Apply to `--accent-strong`; the file must grep clean of tan. A4 must add `powerCurveEditor.test.tsx`, because `CURVE_STROKE` is tan and drives T3.
- **Battery (Ted, deferred idea).** The mutation battery keeps no test output for killed mutants. A `capture_on_kill` option would let a kill be checked against a named assertion without a wrapper command. That is marvin tooling, out of scope here.
- **Razor N (reopen).** A reopen draws twice, once with the previous points; the final frame is correct.

### Owner card: kerf-power-curve-presets (2026-10-05)

Owner only, in the release build. Status-only evidence (DECISIONS 2026-09-10, as amended). The card file `docs/owner-cards/tb3-legacy-s-curve.kerf` has one output layer, Engrave (layer 1 in the UI). It inherits Kerf's defaults of 0.5 mm overscan and bidirectional scanning (Razor N). From the plan, verbatim:

- **Owner card** (`next`; Lee runs it, owner only, in the release build). Evidence is the visible mark on the material, and nothing about the beam beyond it (status-only ruling, DECISIONS 2026-09-10 as amended):
  - **Setup:**
    - scrap card (the recipe's material, and no other), on the bed with nothing under it that can burn;
    - the extraction or air assist the owner normally uses;
    - the machine's physical power switch or E-stop within reach;
    - the owner stays at the machine for the whole run.
  - **The recipe** (fixed; confirm every value on screen before each job):
    - material: scrap card;
    - image: a 40 × 10 mm black-to-white horizontal gradient;
    - power mode: Variable (M4); Max power 15%; Min power 0;
    - speed 3000 mm/min;
    - dither: Grayscale; interval 0.1 mm;
    - image adjustments neutral: brightness 0, contrast 0, gamma 1.0, invert off, background removal off;
    - passes: 1; only this layer enabled for output.

    The single permitted adjustment: if step 1 leaves no visible mark at all, raise Max power to 20%, regenerate, frame, and repeat once. Never above 20%, never slower than 3000 mm/min, and nothing else changes. If 20% still leaves no mark, record INCONCLUSIVE and stop. The material test is not part of this card.
  - **Frame first:** press FRAME and watch the head trace the bounding box.
  - **Before every burn:** press Generate after the last Apply, and make no edit while it generates. The guard marks such a result stale, but the card does not lean on it. Confirm that the button reads "Generate G-code", not "Regenerate G-code", before going on. Then press FRAME and watch the head trace the bounding box.
  - **Worst cases this card guards against:** a flame on the material; marking outside the framed box; marking that continues after the job ends; Kerf not responding to STOP.
  - **Before the card:**
    - identify, by tracing the wiring, the switch or plug that removes power from the laser module itself (expected: the machine's main power inlet, which feeds the controller and the module). If it cannot be identified with confidence, do not run the card;
    - have a fire extinguisher or fire blanket within reach;
    - the owner stays at the machine for every burn.
  - **Abort procedure:** on any worst case, press STOP, then cut the laser-module supply identified above. Kerf cannot confirm the beam is off; only that physical disconnect does. Note what happened, and do not re-run until it is understood.
  - **Steps:**
    1. Select the new S-Curve, then press Apply. Engrave. Pass: the black end is darkest, the white end unmarked, and darkness falls smoothly between them.
    2. The same, with Posterize. Pass: three distinct bands from dark to light, and the white end unmarked.
    3. **Legacy check, bounded.** Open `docs/owner-cards/tb3-legacy-s-curve.kerf`, which the relay commits with exactly the fixed recipe (15% Max power, 3000 mm/min, the other values above, and the old S-Curve points) on one 40 × 10 mm gradient, on one raster layer. If step 1 needed 20%, use 20% here too; that is the only allowed change. Do not open an arbitrary older project for this step. Before generating, re-check every recipe value on screen against the list above; if any differs, stop and do not run. Do not re-pick the preset. Generate, frame, engrave. Pass: it burns the old way (the white end darkest). That confirms nothing was migrated.
  - **Outcome:** PASSED, FAILED (a fix relay), or INCONCLUSIVE (any abort).

### Deferred from kerf-ui-polish-a7 (2026-10-05)

Carried from Jen's Stage 3 review (`~/marvin/state/relay/kerf-ui-polish-a7-jen-review.md`), the behavioural evaluation and Razor's re-checks (`~/marvin/state/relay/kerf-ui-polish-a7-razor-review.md`). None was caused by A7.

- **Jen C2 (TB7): a mid-job alarm or stale reason line.** STOP turns red, but the bar never says why. The line should be styled like the door line. The wording is TB7's, because a stored `alarm` can also mean an unknown state (`machineStatus.ts:107`).
- **Jen C2, a second find (TB7): copy that breaks the status-only ruling.** `jobStream.ts:250`, `:268`, `:437` and `:448` say "laser already off", which the status-only evidence ruling (2026-09-10) does not allow Kerf to claim.
- **Jen C3 (TB6): elapsed time and the time-left estimate.** Elapsed should count run time only, and the time-left estimate should freeze through hold, door and stale. Today time left grows during a hold. That is pre-existing, and A7 leaves it because the timer and its arithmetic are protected.
- **Jen C4 (TB7): refusal wording.** The refusal reasons shown on the bar come verbatim from `canStartJob.ts:194`, `:202` and `:207`, two of them with "--". Rewrite every reason that shares that line as two short sentences with no dash, for example "Design changed. Regenerate G-code."
- **Jen C6 (the Pause plan): PAUSE is still tan.** That conflicts with the one-blue ruling (2026-10-02), but the ruling that the Pause button stays as it is (2026-09-25) protects it. When PAUSE does change, it becomes a neutral secondary button and never blue, because today it stops the job just as STOP does (`jobStream.ts:47-57`).
- **Jen note (A8, A12): the shared state-colour map.** It still makes hold and door tan. That will clash with A8's amber status-bar tint and with A7's amber progress bar.
- **Razor notes (owner desktop check):**
  - STOP's 104px floor has 2.1px to spare in the worst font (DejaVu, in hold), and `fit.mjs` at `~/marvin/state/relay/kerf-ui-polish-a7/fit.mjs` guards it.
  - When the machine is disconnected, the job is running and status is stale, the progress fill goes grey while the status reads "Disconnected". Both are greys.
  - The "Not in the G-code" caption misses one orphan-layer case that only a corrupt or hand-edited file can produce.

### Owner card: kerf-safety-motion-trust (2026-10-02)

Behaviour and barrier qualification. It makes no frame claims; those are S3e. Hardware evidence is status-only (DECISIONS 2026-09-10 as amended). Lee runs every step.

**Read first.** Kerf trusts a Home only while the motors stay locked between moves. This controller read `$1=250`: it releases the motors 250 ms after each move. The same capture shows `$20=0` (soft limits off). If the head is pushed by hand between Home and a jog, Kerf clips the jog from a position that is now wrong, and the machine may not stop it at the frame (soft limits are off; hard limits, `$21=1`, stop it only at ends that have a switch). The risk is a crash into the frame, not fire. Do not move the head by hand after Home; if it was moved, Home again. Step 0 removes the risk.

Motion from other sources (a second client, a pendant, a controller button) is detected only through status frames, which arrive about every 250 ms. Kerf re-observes before the next jog when a frame shows movement. But a jog pressed within one 250 ms poll of an external move is still admitted from the old position, and a move that happens and ends between two polls at the same reported position cannot be seen.

**Prerequisites.**
- The panel shows `$21=1` (hard limits) and `$13=0` (mm). Otherwise do not run the card; record it as INCONCLUSIVE.
- Laser power isolated.
- Test the controller's power switch once before the card: switching it off stops a slow console-free Home within 1 s. Record it.

**Correction, 2026-11-27:** the panel arrows jog at F1000, not F100 (`connection.ts:812` defaults the feed to 1000 and `MachinePanel.tsx:217` passes none), so a 1 mm arrow move is far shorter than 0.6 s. The clearance rules stand; docs/owner-cards/v0.8.32.md states the true speed.

**Motion rules.** Every motion on this card is Home, or a relative 1 mm move at F100: Home is bounded by the hard-limit switches, and a 1 mm move at F100 lasts 0.6 s. Before any relative move, measure at least 10 mm of clearance **on both sides** of that axis with a ruler. There are no absolute moves and no Position Laser on this card.

**Steps.**
0. **Motors stay powered** (DECISIONS 2026-09-29, operating constraint). From the console send `$1=255`, then `$$`, and confirm it reads `$1=255`. Leave the machine idle for ten minutes and touch each motor. Warm is fine. If one is too hot to hold, send `$1=250`, record it, and keep the Read-first rule above.
1. Connect. The arrows are disabled with the Home reason.
2. Home. While homing, press an arrow: it is refused, and nothing moves afterwards.
3. After Home, jog +X 1 mm and −X 1 mm, then +Y 1 mm and −Y 1 mm. Each moves 1 mm, and the panel position changes by 1.000 each time.
4. **Barrier qualification.** Before the first press, measure at least 60 mm of clearance on +X (20 mm of travel, times 2 as a scale margin, plus 20 mm), and at least 20 mm on −X. Then press +X 1 mm twenty times back-to-back, as fast as the arrows allow. Kerf admits each only after its observation. Afterwards the panel X equals the start + 20.000 within 0.01. Twenty −X presses then return it. An arrow press that Kerf refused shows the MOTION reason (or its hold note); it does not queue a move.
5. From the console, send `$J=G21 G91 X1 F100`, then press an arrow at once. It is refused until the head stops and the barrier observes.
6. From the console, send `$J=G21 G91 X1 F20` (a 3 s move), then press STOP mid-move. The arrows show the Home reason. Unlock (`$X`): still the Home reason until Home.
7. Unplug USB and reconnect. The Home reason shows until Home.
8. **Probe-timeout restore** (Razor N4; pinned in tests, hardware-only here). After step 4, leave the machine connected and idle for five minutes, then run any short job of at least two minutes at zero power, or with the laser isolated. There must be no "Connection lost" and no liveness disconnect. A barrier that left the reader's 500 ms probe timeout in place would halve every pump tick and trip liveness early.

**Outcomes.**
- **PASSED:** all steps pass. W1/W2 are closed as scoped, and `OBSERVE_QUIESCE_MS` is qualified at its value on this controller.
- **FAILED:** a fix relay. Step 4 failing means the barrier's assumption is false on this controller. Admission then stays enforced, but the barrier is disqualified; the ROADMAP records it, and a follow-up plan raises the quiesce time or adds a protocol barrier (plan deferral 7, `G4 P0`).
- Frame correctness is S3e.

### Deferred from kerf-access-first (2026-12-26)

- **Turning off or remapping single-letter keys (WCAG 2.1.4).** Needs a setting, so it is its own job.
- **One table for every shortcut**, with Mac symbols and Option keys matched by position (Option+V types a
  different character on a Mac, so Paste in Place may not answer there). Goes with UI polish A10.
- **Tab still steps through shapes while a button has focus**, until the Tab ruling in the access plan (AX7a).
- **Menu and palette commands still act while Preview covers the canvas** (Edit > Delete and the like). This
  change stops stray keys, not a command picked by name.
- **Shortcut list rows** (`ShortcutOverlay.tsx`, owned by another change): "Escape: let go of the focused
  button" and "Space: press the focused button".

### Deferred from wave 1 and the owner round (2026-12-31)

From the join notes, the design reviews and the owner-round plan, checked against the code on 2026-12-31. Several
rest on a review's reading and have not been reproduced.

Machine and safety:

1. **An alarm that ends a job sends no stop (open decision).** Kerf relies on the controller dropping its
   queued moves. That is stock GRBL behaviour and unproven on the owner's controller. Either one stop after any
   alarm that ends a job, or an owner check. Plan it with the wedge work.
2. **Cmd+Q from the macOS menu asks first, and no Mac has shown it.** Steps 9 and 43 of the v0.8.34 card are the
   proof. Quit from the Dock, logging out and shutting down do not ask; the stop at exit covers them.
   From its review: an error while swapping the menu would stop Kerf starting (no reachable case found), and no
   test covers the shortcut or the full menu.
3. **The stop at exit sends nothing** after a stop whose reset could not be written, or after a console move
   that followed an unconfirmed stop.
4. **One needless reset at exit** after a console `M3` before a job, on a controller that reports work position
   only, or after a failed homing from the lock.
5. **A homed `G92` can hide an origin stored with `G10` before homing.** It needs a `G10` typed in the console.
6. **A restart in a job's last idle wait** can go unseen for about 2.5 s on a machine that does not home, and
   START can pass in that gap.
7. **Kerf restarted mid-sitting forgets a set origin.** Say so in the release note.
8. **An alarm report whose number was lost, then a STOP:** START may home, as the Home button would.
9. **A controller that prints boot text** could use a tighter "may have been an alarm" rule. Today START asks
   for Home.
10. **A project with another bed or origin, opened while disconnected and then connected (needs the owner):**
    whose setup wins? Recommended: the machine's.
11. **The status poll can take a cut-off report as fresh.** A job's own reads already refuse one.
12. **A cable pulled just as START is pressed** reads as a person's stop ("Machine not connected").
13. **A buffered job's "event sink failed" ending can send two resets.**
14. **A write that fails after the drain** loses the lines the drain read.
15. **Jogging still reads `grblHoming`**, not the three-valued homing setting the job doors use.
16. **"The controller restarted by itself" is said only when it interrupts a homing.**
17. **Two START lines name the wrong thing:** after a refused Material Test with no design open it reads
    "Generate G-code first", and in an alarm with an origin question it names two buttons that are off.

Machine Settings:

18. **A read-back is copied into Kerf before the reply is known to be whole**, so a cut number could be kept.
19. **After a save cut off by a STOP**, only reopening or Refresh picks up the saved acceleration, and Enable
    Laser Mode can bring START back first.
20. **A console write queued behind Home** can be counted as done before the window's read.

Kerf, import and geometry:

21. **Shapes smaller than the kerf** are reported only in the console, and only on Inside layers. Add them to
    the "Not in the G-code" line. Part of the geometry program.
22. **The kerf line on Off does not say which side to choose.**
23. **A keyboard undo to Off can hold START for one press.**
24. **Intersection of shapes that do not touch removes both.**
25. **An empty DXF opens as "Import SVG".**
26. **Unreadable DPI text reads as empty** in the picture window.
27. **Loose DXF shapes on the printed sheet still import.** Only block placements there are left out.
28. **The DXF block limit counts shapes, not points.**
29. **SVG `translate (10 5)`, with a space before the bracket, is ignored without a word.**
30. **Dropped files can land on top of one another.** Side-by-side landing needs the owner.
31. **The menu's picture import has no window**, so no choice of place and no off-bed warning.
32. **A 410.25 mm bed warns falsely** that a bed-sized picture reaches past it.
33. **A comma CSV with uneven rows** in its first ten and evenly recurring `;`, `|` or tab can split into other
    columns. The window's preview shows it. No test pins the guess.

Saving:

34. **Closing with unsaved work does not ask.** Only a running job does.
35. **A kept recovery file from a newer Kerf is never offered again**, even after updating. Fix before file
    format 5 ships.
36. **While `recovery.kerf` cannot be written**, each autosave makes another kept copy.

Layers and windows:

37. **Layer-order warnings:** Score before Cut round a hole in the scored border warns needlessly, and the
    advice should say the outermost outline that cuts through.
38. **Group Power Scale:** the mixed-power warning can name the wrong power, and two negative scales from a
    hand-edited file multiply to a positive one.
39. **QR Generate or Nest pressed by keyboard** can use up the START hold a layer box left.
40. **The closing strip pushes the page down 44 px.** Lay it over the canvas.
41. **The closing strip gives up at 5 s and the job bar at 7 s.** Use one number.
42. **At 600 px tall the Material Test form is sliced**, and the work-origin box is tall.
43. **The Material Test note beside a box says "press Send again" while Send is off.**
44. **A lost Ctrl key-up** makes a trackpad pinch count as Ctrl with scroll. It still zooms, about four times
    slower.
45. **End sounds:** a job that ends as a test sound finishes may lose its own (not reproduced), and Play works
    during a job.
46. **Layer words:** "Bidir", "Perf" and "Interval" need plain names, and opening Cut's settings leaves the
    strip on Engrave.
47. **Menu words and keys:** "Boolean Union", "Rotate 90 CW" and "Align H-Center" need plain names, and Up and
    Down do not move between rows.
48. **Wording:** a damaged preset file shows a raw program error, and older messages still use dashes.
49. **Blue:** QR and Nesting mark the chosen option like a main button, and Console and Preview use `--accent` for
    words.

Alarm box and Set Origin:

50. **A `$H` or `$X` that was refused or never sent still drops the alarm's number**, so the box gives no cause.
51. **After a STOP that could not be sent, the box says the machine is locked.** Nobody has confirmed that.
52. **With a stale status on a machine that does not home, Set Origin is off and no line says why.** Its title
    does.

Sidebar:

53. **A minus in a Properties box with a lower limit ends on a number nobody typed**: -20 in Power Scale gives 10. The
    limit is applied at each key and belongs at the end of the entry. It shows in the box and is one undo step.
54. **A 0 in W or H with proportions kept flattens a rectangle, picture or text for good**, until undone.
55. **Materials:** imported presets land below Kerf's own, out of sight; search does not look at names; a closed
    section does not say that an import waits for an answer.

Test gaps:

56. **Mutants not written:** zero is zero in any unit (origin memory), an old Idle clearing `moving`, and the
    trackpad recovery code. In the origin tests, let one report without an offset come first. One half of a
    native-facts test was never added to the native gate's list.

Design review of 2026-12-31, second pass (none blocks a release):

57. **The work-origin box comes and goes around a STOP.** It shows until the machine has reported its origin
    again, holds 0.7 s, then closes, and the jog pad, Home and Fire move about 80 px each time. Joins the line on the
    panel above the job bar (stop reachability, 8). Keep its room, or hold the buttons below it for a moment.
58. **The picture window shows two of six layers at 600 px tall**, and nothing suggests there are more.
59. **The bed corner sentence is not true on a machine that does not home.** There, zero is where the head was
    when it connected.
60. **At 600 px tall the alarm box's buttons start below the visible part.** Scroll the box into view once when an
    alarm starts.
61. **A gap where Home was in the work-origin box.** Put Home last in the row.
62. **"Enable soft limits" is 20 px tall with 9 px text.** Use 11 px and at least 24 px.
63. **Two warning colours, one above the other:** the soft-limits box is tan and the work-origin box amber.
64. **Two kinds of arrow in the sidebar.** Use the thin chevron everywhere.

## Reference

- Repo: github.com/ToastedandTripping/kerf (public, master branch)
- Stack: Tauri v2 / React 18 / Pixi.js 8 / Rust / Zustand
- License: MIT (done — see `LICENSE`)
- Research: landscape analysis conducted May 2026
