/**
 * A7 — JobActionBar presentation. Pure helpers over the full state product,
 * then the PRODUCTION component with machine state injected through the store
 * (serial is Tauri-only).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { render, cleanup, act, fireEvent } from "@testing-library/react";
import { useStore } from "../../../app/store";
import type { AppState } from "../../../app/store";
import type { DesignObject } from "../../../app/types";
import { DEFAULT_LAYERS } from "../../../app/types";
import { canStartJob, jobChanged } from "../../../lib/machine/canStartJob";
import type { LastHoming } from "../../../lib/machine/homeBeforeJob";
import { JobActionBar } from "../JobActionBar";
import {
  HOMES_FIRST_LINE,
  homingLine,
  notStartedWords,
  stopPresentation,
  refusalLine,
  progressText,
  progressFill,
  exclusionCaption,
  stopOutcomeText,
  stopOutcomeParts,
  stopOutcomeTone,
  stopIsFromBeforeJob,
  STOP_BEFORE_JOB_LINE,
  motionButtonLook,
  JOB_BAR,
  STOP_LAYER_Z,
  STOP_TITLE,
  DOOR_LINE,
  type StoredMachineState,
} from "../jobBarPresentation";
import type { StopOutcomeView } from "../../../lib/machine/stopOutcome";
import { STOP_LAYER_Z as FAILSAFE_LAYER_Z } from "../../../lib/machine/stopFailsafe";

const STATES: StoredMachineState[] = ["idle", "run", "hold", "alarm", "door", "disconnected"];

function gcode(): NonNullable<AppState["gcodeResult"]> {
  return {
    gcode: "G1 X10 Y20\nG1 X50 Y80",
    moves: [
      { x: 10, y: 20, moveType: "cut", speed: 100, power: 50 },
      { x: 50, y: 80, moveType: "cut", speed: 100, power: 50 },
    ],
    totalDistance: 100,
    cutDistance: 100,
    travelDistance: 0,
    estimatedTimeSecs: 10,
    lineCount: 2,
  };
}

function seed(patch: Partial<AppState> = {}) {
  useStore.setState({
    objects: [],
    layers: DEFAULT_LAYERS,
    consoleLines: [],
    machineConnected: true,
    machineState: "idle",
    jobRunning: false,
    jobProgress: 0,
    gcodeResult: gcode(),
    gcodeStale: false,
    workspaceWidth: 500,
    workspaceHeight: 300,
    originTop: false,
    workspaceVerified: true,
    grblLaserMode: true,
    statusStale: false,
    motionPending: false,
    // Homing read as off: START refuses a machine whose homing is unread.
    homingSetting: "off",
    trustHomed: false,
    stopOutcome: null,
    ...patch,
  });
}

function outcome(patch: Partial<StopOutcomeView> = {}): StopOutcomeView {
  return {
    episode: 1,
    connId: 1,
    phase: "pending",
    overdue: false,
    fault: false,
    underDialog: false,
    ...patch,
  };
}

function path(id: string, layerIndex: number): DesignObject {
  return {
    id,
    type: "path",
    name: id,
    transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 },
    layerIndex,
    visible: true,
    locked: false,
    fill: null,
    stroke: "#000",
    strokeWidth: 1,
    opacity: 1,
  };
}

function stopButton(container: HTMLElement): HTMLButtonElement {
  const b = Array.from(container.querySelectorAll("button")).find((x) => x.textContent === "STOP");
  if (!b) throw new Error("no STOP");
  return b as HTMLButtonElement;
}

describe("stopPresentation over connected x job x state x stale x motion x stop", () => {
  for (const machineConnected of [false, true])
    for (const jobRunning of [false, true])
      for (const machineState of STATES)
        for (const statusStale of [false, true])
          for (const motionPending of [false, true])
            for (const stopUncertain of [false, true]) {
              const input = {
                machineConnected,
                jobRunning,
                machineState,
                statusStale,
                motionPending,
                stopUncertain,
              };
              it(JSON.stringify(input), () => {
                const p = stopPresentation(input);
                const disabled = !machineConnected; // JobActionBar's own disabled expression
                expect(p.style.opacity < 1).toBe(disabled);
                expect(p.style.cursor).toBe(disabled ? "not-allowed" : "pointer");
                const quiet = !jobRunning && !motionPending && !stopUncertain;
                if (disabled) expect(p.variant).toBe("disabled");
                else if (quiet && machineState === "idle" && !statusStale)
                  expect(p.variant).toBe("outline");
                else expect(p.variant).toBe("solid");
              });
            }

  it("outline and solid sizes and fills", () => {
    const o = stopPresentation({
      machineConnected: true,
      jobRunning: false,
      machineState: "idle",
      statusStale: false,
      motionPending: false,
      stopUncertain: false,
    });
    expect(o.style).toMatchObject({
      // Opaque, so a dialog's words cannot show through it.
      background: "var(--bg-panel)",
      border: "1px solid var(--danger-text)",
      color: "var(--danger-text)",
      fontSize: "var(--text-xl)",
      fontWeight: 700,
      flex: "1 1 0%",
      minWidth: "104px",
      height: "40px",
    });
    const s = stopPresentation({
      machineConnected: true,
      jobRunning: true,
      machineState: "run",
      statusStale: false,
      motionPending: false,
      stopUncertain: false,
    });
    expect(s.style).toMatchObject({
      background: "var(--danger-strong)",
      border: "1px solid var(--danger-text)",
      color: "#fff",
      fontSize: "var(--text-xl)",
      fontWeight: 700,
      flex: "1 1 0%",
      minWidth: "104px",
      height: "40px",
    });
  });
});

describe("homingLine: why the last job was not started, and what holds now", () => {
  const SHORT = "START and FRAME home first.";
  const LOCKED = "The machine is locked. Check it, then press Home in the Machine panel.";
  const last = (outcome: LastHoming["outcome"], patch: Partial<LastHoming> = {}): LastHoming => ({
    label: "Job",
    outcome,
    stoppedBy: null,
    ...patch,
  });
  const HAPPENED: [string, LastHoming][] = [
    ["alarm", last("alarm")],
    ["refused", last("refused")],
    ["not ready", last("notReady")],
    ["no answer", last("noAnswer")],
    ["restart", last("stopped", { stoppedBy: "restart" })],
    ["cut off", last("stopped", { stoppedBy: "other" })],
    ["changed", last("gate", { reason: jobChanged("START").reason, changed: true })],
    ["a gate that threw", last("gate")],
  ];
  const REFUSALS = [
    LOCKED,
    "The machine is locked. Check it, then press Unlock in the Machine panel.",
    "Machine not connected",
    "Machine status stale — waiting for a fresh status report",
    "Design changed -- regenerate G-code",
    "Kerf hasn't read if this machine homes. Press Home in the Machine panel, or reconnect.",
    "Your work origin was set before homing. In the Machine panel, press Home, then set it again.",
  ];

  it.each(HAPPENED)("%s: with what follows it is under 95 characters", (_n, was) => {
    for (const reason of REFUSALS) {
      const line = homingLine({ ok: false, reason }, false, was);
      // Null leaves the line to the refusal alone, whole.
      if (line === null) continue;
      expect(line.length).toBeLessThan(95);
      const namesTheWayOut =
        was.outcome === "noAnswer" || (was.outcome === "alarm" && reason === LOCKED);
      if (!namesTheWayOut) expect(line.endsWith(` ${reason}`)).toBe(true);
    }
    const homes = homingLine({ ok: true, homesFirst: true }, false, was)!;
    expect(homes.length).toBeLessThan(95);
    expect(homes.endsWith(` ${SHORT}`)).toBe(true);
    // Alone, it is the whole sentence.
    expect(homingLine({ ok: true }, false, was)).toBe(notStartedWords(was));
  });

  it("a restart leaves room for the lock and its way out", () => {
    const was = last("stopped", { stoppedBy: "restart" });
    expect(homingLine({ ok: false, reason: LOCKED }, false, was)).toBe(
      `The machine restarted. ${LOCKED}`
    );
  });

  const FAILED: [LastHoming, string, string][] = [
    [
      last("refused"),
      "The machine refused to home, so nothing was started.",
      "Homing was refused.",
    ],
    [
      last("notReady"),
      "The machine didn't report ready, so nothing was started.",
      "The machine didn't report ready.",
    ],
    [
      last("stopped", { stoppedBy: "restart" }),
      "The machine restarted while homing, so nothing was started.",
      "The machine restarted.",
    ],
  ];
  const HOME_AGAIN = "Press Home in the Machine panel.";

  it.each(FAILED)("%#: a failed homing says what to do, before a homing press too", (was, a, b) => {
    expect(notStartedWords(was)).toBe(`${a} ${HOME_AGAIN}`);
    const homes = homingLine({ ok: true, homesFirst: true }, false, was)!;
    expect(homes).toBe(`${b} ${HOME_AGAIN} ${SHORT}`);
    expect(homes.length).toBeLessThan(95);
  });

  it.each(FAILED)("%#: where the gate gives a reason, that is what says what to do", (was, a) => {
    const reason = "Generate G-code first";
    const line = homingLine({ ok: false, reason }, false, was)!;
    expect(line.endsWith(` ${reason}`)).toBe(true);
    expect(line).not.toContain(HOME_AGAIN);
    // The longer words, where there is room for them.
    if (`${a} ${reason}`.length < 95) expect(line).toBe(`${a} ${reason}`);
  });

  it("a gate that gave no reason leaves a true sentence", () => {
    expect(homingLine({ ok: true }, false, last("gate"))).toBe(
      "Kerf couldn't check the job, so nothing was started."
    );
  });

  it.each([
    ["gate", last("gate", { reason: "Machine is running — wait for Ready" })],
    ["locked", last("locked")],
    ["unread", last("unread")],
  ])("%s: the gate's reason shows only while the gate gives it", (_n, was) => {
    const reason = notStartedWords(was)!;
    expect(homingLine({ ok: false, reason }, false, was)).toBe(reason);
    expect(homingLine({ ok: false, reason: "Generate G-code first" }, false, was)).toBeNull();
    expect(homingLine({ ok: true }, false, was)).toBeNull();
    expect(homingLine({ ok: true, homesFirst: true }, false, was)).toBe(HOMES_FIRST_LINE);
  });
});

describe("refusalLine / progressText / progressFill / exclusionCaption", () => {
  it("refusal is the gate reason verbatim, only when refused and no job", () => {
    expect(refusalLine({ ok: false, reason: "Generate G-code first" }, false)).toBe(
      "Generate G-code first"
    );
    expect(refusalLine({ ok: false, reason: "Generate G-code first" }, true)).toBeNull();
    expect(refusalLine({ ok: true }, false)).toBeNull();
  });

  it("progress shows remaining only past 1%", () => {
    expect(progressText(6, 0.01)).toEqual({ elapsed: "0:06", remaining: null, percent: "1%" });
    expect(progressText(6, 0.42)).toEqual({ elapsed: "0:06", remaining: "0:08", percent: "42%" });
    expect(progressText(75, 0.5)).toEqual({ elapsed: "1:15", remaining: "1:15", percent: "50%" });
  });

  it("fill: stale grey first, then alarm red, hold and door amber, else blue", () => {
    for (const st of STATES) {
      expect(progressFill(st, true)).toBe("var(--text-secondary)");
      expect(progressFill(st, false)).toBe(
        st === "alarm"
          ? "var(--danger)"
          : st === "hold" || st === "door"
            ? "var(--warning)"
            : "var(--accent)"
      );
    }
  });

  it("the bar renders the stale and alarm fills", () => {
    seed({ jobRunning: true, machineState: "alarm", jobProgress: 0.3 });
    const { getByTestId, rerender } = render(<JobActionBar />);
    expect(getByTestId("job-progress-fill").style.background).toBe("var(--danger)");
    seed({ jobRunning: true, machineState: "run", statusStale: true, jobProgress: 0.3 });
    rerender(<JobActionBar />);
    expect(getByTestId("job-progress-fill").style.background).toBe("var(--text-secondary)");
    cleanup();
  });

  it("caption lists each excluded layer with its reason", () => {
    expect(
      exclusionCaption([
        { name: "Score", reason: "output off" },
        { name: "Custom 4", reason: "hidden" },
      ])
    ).toBe("Not in the G-code: Score (output off), Custom 4 (hidden)");
    expect(exclusionCaption([])).toBeNull();
  });
});

const PENDING_LINE =
  "Stopping. Kerf is sending a controller reset. If the laser is still running, press the machine's emergency stop button.";
const UNCERTAIN_LINE =
  "Kerf couldn't confirm the stop. Press the machine's emergency stop button now.";
const CONFIRMED_LINE =
  "Stopped. The controller was reset. Kerf can't see the laser itself, so check that it's off.";
const DIALOG_LINE =
  "A file dialog is still open over Kerf. Close it, then check the laser and the machine.";

/** The same answers as the job bar draws them: [headline, detail], instruction largest. */
const PENDING_PARTS = [
  "Stopping",
  "If the laser is still running, press the machine's emergency stop button.",
];
const UNCERTAIN_PARTS = [
  "Press the machine's emergency stop now.",
  "Kerf couldn't confirm the stop.",
];
const CONFIRMED_PARTS = [
  "Stopped. Check the laser.",
  "The controller was reset. Kerf can't see the laser itself.",
];
/** What the live region holds: headline, a space, detail. */
const UNCERTAIN_SHOWN = UNCERTAIN_PARTS.join(" ");

describe("stopOutcomeParts", () => {
  it("is null with no stop to report", () => {
    expect(stopOutcomeParts(null)).toBeNull();
  });

  const parts: Array<[string, Partial<StopOutcomeView>, string[]]> = [
    ["pending", {}, PENDING_PARTS],
    ["confirmed", { phase: "confirmed" }, CONFIRMED_PARTS],
    ["uncertain", { phase: "uncertain" }, UNCERTAIN_PARTS],
    ["overdue", { overdue: true }, UNCERTAIN_PARTS],
    ["fault", { phase: "uncertain", fault: true }, UNCERTAIN_PARTS],
    ["fault on confirmed", { phase: "confirmed", fault: true }, UNCERTAIN_PARTS],
    ["overdue confirmed", { phase: "confirmed", overdue: true }, UNCERTAIN_PARTS],
  ];
  it.each(parts)("%s", (_name, patch, [headline, detail]) => {
    expect(stopOutcomeParts(outcome(patch))).toEqual({ headline, detail });
    expect(stopOutcomeParts(outcome({ ...patch, underDialog: true }))).toEqual({
      headline,
      detail: `${detail} ${DIALOG_LINE}`,
    });
  });

  it("no answer says the laser is off, and only a clean confirmation says Stopped", () => {
    for (const [, patch, shown] of parts) {
      const text = shown.join(" ");
      expect(text).not.toMatch(/\boff\b|safe/i);
      expect(text.includes("Stopped")).toBe(stopOutcomeTone(outcome(patch)) === "confirmed");
    }
  });
});

describe("motionButtonLook", () => {
  it("START is green and FRAME blue, and neither is lit beside a pending or unconfirmed stop", () => {
    expect(motionButtonLook("start", false)).toEqual({
      background: "rgba(74,226,138,0.2)",
      borderColor: "rgba(74,226,138,0.5)",
      color: "var(--success)",
    });
    expect(motionButtonLook("frame", false)).toEqual({
      background: "rgba(74,144,226,0.15)",
      borderColor: "var(--accent)",
      color: "var(--accent-text)",
    });
    for (const button of ["start", "frame"] as const) {
      expect(motionButtonLook(button, true)).toEqual({
        background: "transparent",
        borderColor: "var(--border-control)",
        color: "var(--text-secondary)",
      });
    }
  });
});

describe("stopOutcomeText", () => {
  it("is empty with no stop to report", () => {
    expect(stopOutcomeText(null)).toBe("");
  });

  const lines: Array<[string, Partial<StopOutcomeView>, string, string]> = [
    ["pending", {}, "pending", PENDING_LINE],
    ["confirmed", { phase: "confirmed" }, "confirmed", CONFIRMED_LINE],
    ["uncertain", { phase: "uncertain" }, "uncertain", UNCERTAIN_LINE],
    ["overdue", { overdue: true }, "uncertain", UNCERTAIN_LINE],
    ["fault", { phase: "uncertain", fault: true }, "uncertain", UNCERTAIN_LINE],
    // a view that contradicts itself claims nothing
    ["fault on confirmed", { phase: "confirmed", fault: true }, "uncertain", UNCERTAIN_LINE],
    ["overdue confirmed", { phase: "confirmed", overdue: true }, "uncertain", UNCERTAIN_LINE],
  ];
  it.each(lines)("%s", (_name, patch, tone, text) => {
    expect(stopOutcomeTone(outcome(patch))).toBe(tone);
    expect(stopOutcomeText(outcome(patch))).toBe(text);
    expect(stopOutcomeText(outcome({ ...patch, underDialog: true }))).toBe(
      `${text} ${DIALOG_LINE}`
    );
  });

  it("STOP's layer is the failsafe's", () => {
    expect(STOP_LAYER_Z).toBe(FAILSAFE_LAYER_Z);
    expect(STOP_LAYER_Z).toBe(1_000_000);
  });
});

describe("JobActionBar (production component, state injected)", () => {
  beforeEach(() => {
    cleanup();
    seed();
  });
  afterEach(() => cleanup());

  it("STOP's DOM disabled and drawn opacity agree in every injected state", () => {
    for (const machineConnected of [false, true])
      for (const jobRunning of [false, true])
        for (const machineState of STATES)
          for (const statusStale of [false, true]) {
            cleanup();
            seed({ machineConnected, jobRunning, machineState, statusStale });
            const { container } = render(<JobActionBar />);
            const b = stopButton(container);
            expect(b.disabled).toBe(!machineConnected);
            expect(Number(getComputedStyle(b).opacity) < 1).toBe(b.disabled);
          }
  });

  /** Everything that decides a button's place, width and height. Colours are left out. */
  function geometry(container: HTMLElement): string[] {
    const row = stopButton(container).parentElement!;
    return Array.from(row.querySelectorAll("button")).map(({ style }) =>
      [
        style.flex,
        style.width,
        style.minWidth,
        style.height,
        style.padding,
        style.borderTopWidth,
        style.fontSize,
        style.fontWeight,
      ].join("|")
    );
  }

  it("every button in the row keeps one size in every state", () => {
    const { container } = render(<JobActionBar />);
    const idle = geometry(container);
    expect(idle).toHaveLength(4);
    const stops = [
      null,
      outcome(),
      outcome({ phase: "uncertain" }),
      outcome({ phase: "confirmed" }),
    ];
    for (const machineConnected of [false, true])
      for (const jobRunning of [false, true])
        for (const machineState of STATES)
          for (const statusStale of [false, true])
            for (const motionPending of [false, true])
              for (const stopOutcome of stops) {
                const state = {
                  machineConnected,
                  jobRunning,
                  machineState,
                  statusStale,
                  motionPending,
                  stopOutcome,
                };
                act(() => seed(state));
                expect(geometry(container), JSON.stringify(state)).toEqual(idle);
              }
  });

  it("STOP is 104px or more by 40; START 47, FRAME 49 and PAUSE 56px wide, each 32 tall", () => {
    const { container, getByText } = render(<JobActionBar />);
    const stop = stopButton(container).style;
    expect([stop.flex, stop.minWidth, stop.height]).toEqual(["1 1 0%", "104px", "40px"]);
    for (const [label, flex] of [
      ["START", "0 0 47px"],
      ["FRAME", "0 0 49px"],
      ["PAUSE", "0 0 56px"],
    ]) {
      const { style } = getByText(label) as HTMLButtonElement;
      expect(
        [style.flex, style.height, parseFloat(style.padding), style.whiteSpace],
        label
      ).toEqual([flex, "32px", 0, "nowrap"]);
    }
    // RESUME is the same button at the same width.
    act(() => seed({ jobRunning: true, machineState: "hold" }));
    expect((getByText("RESUME") as HTMLButtonElement).style.flex).toBe("0 0 56px");
  });

  it("a wrapped refusal keeps its dot on the first line", () => {
    seed({ gcodeResult: null });
    const { getByTestId } = render(<JobActionBar />);
    const line = getByTestId("job-refusal");
    expect(line.style.alignItems).toBe("flex-start");
    expect(line.style.lineHeight).toBe("16px");
    expect((line.firstElementChild as HTMLElement).style.marginTop).toBe("5px");
  });

  it("STOP carries its exact title and names its keys", () => {
    const { container } = render(<JobActionBar />);
    expect(stopButton(container).getAttribute("title")).toBe(STOP_TITLE);
    expect(STOP_TITLE).toBe(
      "Sends a controller reset (0x18). Keep the machine's own emergency stop within reach. Keyboard: Ctrl+. (⌘. on macOS) or Shift+Esc."
    );
    expect(stopButton(container).getAttribute("aria-keyshortcuts")).toBe(
      "Control+. Meta+. Shift+Escape"
    );
  });

  const variants: Array<[string, Partial<AppState>, string]> = [
    ["idle and quiet", {}, "outline"],
    ["motion pending", { motionPending: true }, "solid"],
    ["stop pending", { stopOutcome: outcome() }, "solid"],
    ["stop uncertain", { stopOutcome: outcome({ phase: "uncertain" }) }, "solid"],
    ["stop confirmed", { stopOutcome: outcome({ phase: "confirmed" }) }, "outline"],
  ];
  it.each(variants)("STOP is drawn for %s", (_name, patch, variant) => {
    seed(patch);
    const { container } = render(<JobActionBar />);
    expect(stopButton(container).getAttribute("data-stop-variant")).toBe(variant);
  });

  it("the outcome line's slot is always mounted at one height, empty with no stop", () => {
    const { getByTestId, rerender } = render(<JobActionBar />);
    const region = getByTestId("stop-outcome");
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("assertive");
    expect(region.getAttribute("aria-atomic")).toBe("true");
    expect(region.textContent).toBe("");
    expect(region.childElementCount).toBe(0);
    // Empty, it takes no click from whatever lies under it.
    expect(region.style.pointerEvents).toBe("none");
    const slot = region.getAttribute("style");
    expect(region.style.height).toBe("78px");

    for (const phase of ["pending", "confirmed", "uncertain"] as const) {
      act(() => useStore.setState({ stopOutcome: outcome({ phase }) }));
      rerender(<JobActionBar />);
      expect(getByTestId("stop-outcome")).toBe(region);
      expect(region.getAttribute("style"), phase).toBe(slot);
      expect((region.firstElementChild as HTMLElement).style.pointerEvents).toBe("auto");
    }
    expect(region.textContent).toBe(UNCERTAIN_SHOWN);
    expect(region.querySelector("button")).toBeNull();
    // A click on the line leaves focus where it was.
    expect(fireEvent.mouseDown(region.firstElementChild!)).toBe(false);

    act(() => useStore.setState({ stopOutcome: null }));
    expect(region.getAttribute("style")).toBe(slot);
    expect(region.textContent).toBe("");
  });

  it("each answer is drawn as a headline, then the rest, and keeps its whole sentence as a title", () => {
    const { getByTestId } = render(<JobActionBar />);
    const region = getByTestId("stop-outcome");
    const shown: Array<[Partial<StopOutcomeView>, string[], string]> = [
      [{}, PENDING_PARTS, PENDING_LINE],
      [{ phase: "confirmed" }, CONFIRMED_PARTS, CONFIRMED_LINE],
      [{ phase: "uncertain" }, UNCERTAIN_PARTS, UNCERTAIN_LINE],
      [{ overdue: true }, UNCERTAIN_PARTS, UNCERTAIN_LINE],
      [
        { phase: "confirmed", underDialog: true },
        [CONFIRMED_PARTS[0], `${CONFIRMED_PARTS[1]} ${DIALOG_LINE}`],
        `${CONFIRMED_LINE} ${DIALOG_LINE}`,
      ],
    ];
    for (const [patch, [headline, detail], whole] of shown) {
      act(() => useStore.setState({ stopOutcome: outcome(patch) }));
      const box = region.firstElementChild as HTMLElement;
      const h = box.querySelector<HTMLElement>("[data-stop-headline]")!;
      const d = box.querySelector<HTMLElement>("[data-stop-detail]")!;
      expect(h.textContent).toBe(headline);
      expect(d.textContent).toBe(detail);
      expect(region.textContent).toBe(`${headline} ${detail}`);
      expect(box.title).toBe(whole);
      // The instruction is the largest text; the rest is never larger.
      expect([h.style.fontSize, h.style.fontWeight, h.style.lineHeight]).toEqual([
        "var(--text-xl)",
        "700",
        "22px",
      ]);
      expect([d.style.fontSize, d.style.fontWeight, d.style.lineHeight]).toEqual([
        "var(--text-sm)",
        "600",
        "16px",
      ]);
      expect(h.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  /** The answer's box: tone, mark, fill, text colour, and everything that sizes or places it. */
  function answer(region: HTMLElement) {
    const box = region.firstElementChild as HTMLElement;
    const mark = box.querySelector<HTMLElement>("[data-stop-mark]")!;
    const text = box.querySelector<HTMLElement>("[data-stop-text]")!;
    return {
      tone: box.getAttribute("data-stop-tone"),
      mark: mark.getAttribute("data-stop-mark"),
      markHidden: mark.getAttribute("aria-hidden"),
      drawn: mark.firstElementChild?.tagName.toLowerCase(),
      fill: box.style.backgroundColor,
      color: box.style.color,
      place: [
        box.style.height,
        box.style.padding,
        box.style.borderWidth,
        box.style.borderStyle,
        box.style.display,
        box.style.alignItems,
        box.style.gap,
        mark.style.width,
        mark.style.height,
        mark.style.flexShrink,
        text.style.flex,
        text.style.maxHeight,
        text.style.overflowY,
      ].join("|"),
    };
  }

  it("a confirmed stop and an unconfirmed one differ in lightness and in mark, not in place", () => {
    const { getByTestId } = render(<JobActionBar />);
    const region = getByTestId("stop-outcome");
    const see = (patch: Partial<StopOutcomeView>) => {
      act(() => useStore.setState({ stopOutcome: outcome(patch) }));
      return answer(region);
    };
    const pending = see({});
    const confirmed = see({ phase: "confirmed" });
    const uncertain = see({ phase: "uncertain" });

    expect(pending).toMatchObject({ tone: "pending", mark: "pending", drawn: "span" });
    expect(pending).toMatchObject({ fill: "var(--bg-panel)", color: "var(--text-primary)" });
    // Dark box, light words, a hollow ring. Never a tick.
    expect(confirmed).toMatchObject({ tone: "confirmed", mark: "confirmed", drawn: "span" });
    expect(confirmed).toMatchObject({ fill: "var(--bg-input)", color: "var(--text-primary)" });
    // The one light box: dark words, a solid triangle.
    expect(uncertain).toMatchObject({ tone: "uncertain", mark: "uncertain", drawn: "svg" });
    expect(uncertain).toMatchObject({ fill: "var(--text-primary)", color: "var(--bg-app)" });
    expect(uncertain.fill).not.toBe(confirmed.fill);
    expect(uncertain.color).not.toBe(confirmed.color);

    for (const seen of [pending, confirmed, uncertain]) {
      expect(seen.markHidden).toBe("true");
      expect(seen.place).toBe(
        "78px|6px 10px|1px|solid|flex|center|8px|18px|18px|0|1 1 0%|64px|auto"
      );
    }
    // Every way of not knowing looks the same.
    for (const patch of [{ overdue: true }, { phase: "confirmed", fault: true }] as const) {
      expect(see(patch)).toEqual(uncertain);
    }
  });

  it("START and FRAME lose their colour while a stop is pending or unconfirmed, and still act", () => {
    const { getByText } = render(<JobActionBar />);
    const look = (label: string) => {
      const b = getByText(label) as HTMLButtonElement;
      return [b.style.color, b.style.background, b.style.opacity, String(b.disabled)]
        .join("|")
        .replace(/\s/g, "");
    };
    const lit = { START: look("START"), FRAME: look("FRAME") };
    expect(lit.START).toBe("var(--success)|rgba(74,226,138,0.2)|1|false");
    expect(lit.FRAME).toBe("var(--accent-text)|rgba(74,144,226,0.15)|1|false");
    for (const patch of [{}, { phase: "uncertain" }, { overdue: true }] as const) {
      act(() => useStore.setState({ stopOutcome: outcome(patch) }));
      for (const label of ["START", "FRAME"]) {
        expect(look(label), label).toBe("var(--text-secondary)|transparent|1|false");
      }
    }
    for (const stopOutcome of [outcome({ phase: "confirmed" }), null]) {
      act(() => useStore.setState({ stopOutcome }));
      expect(look("START")).toBe(lit.START);
      expect(look("FRAME")).toBe(lit.FRAME);
    }
  });

  it("PAUSE is drawn neutral, with a control's edge", () => {
    seed({ jobRunning: true, machineState: "run" });
    const { getByText } = render(<JobActionBar />);
    const { style } = getByText("PAUSE") as HTMLButtonElement;
    expect([style.background, style.color, style.opacity]).toEqual([
      "transparent",
      "var(--text-primary)",
      "1",
    ]);
    expect(getByText("PAUSE").getAttribute("style")).not.toMatch(/accent-warm|196, ?165, ?123/);
  });

  /** A layer list far longer than the slot. */
  function longExclusion(): Partial<AppState> {
    return {
      layers: DEFAULT_LAYERS.map((l) => ({
        ...l,
        name: `A layer with a very long name, number ${l.index}, left out of this job`,
        output: false,
      })),
      objects: DEFAULT_LAYERS.map((l) => path(`o${l.index}`, l.index)),
    };
  }

  /** Everything that gives a part its height, or lets its contents change it. */
  const SIZING = [
    "display",
    "flexDirection",
    "flex",
    "flexShrink",
    "boxSizing",
    "position",
    "height",
    "minHeight",
    "maxHeight",
    "margin",
    "marginTop",
    "marginBottom",
    "padding",
    "paddingTop",
    "paddingBottom",
    "borderTop",
    "borderBottom",
    "overflow",
  ] as const;

  /** Every part whose height decides the bar's: the bar, its three rows, and the live region. */
  function frame(bar: HTMLElement): string[] {
    const parts = [
      bar,
      ...(Array.from(bar.children) as HTMLElement[]),
      bar.querySelector<HTMLElement>('[data-testid="stop-outcome"]')!,
    ];
    return parts
      .map(
        (el) =>
          `${el.getAttribute("data-testid") ?? "row"} ${SIZING.map((name) => el.style[name]).join("|")} ${el.getAttribute("style")}`
      )
      .concat(`children ${bar.childElementCount}`);
  }

  /** What is inside a fixed part must be out of the flow or held to that part's height, and a
   *  text longer than its part must scroll there, so all of it can be reached. */
  function unbounded(bar: HTMLElement): string[] {
    const found: string[] = [];
    const slot = bar.querySelector<HTMLElement>('[data-testid="job-slot"]')!;
    for (const child of Array.from(slot.children) as HTMLElement[]) {
      const id = child.getAttribute("data-testid");
      if (id === "stop-outcome") continue;
      if (child.style.position !== "absolute") found.push(`${id} is in the flow`);
      if (parseInt(child.style.maxHeight) > JOB_BAR.slot || child.style.maxHeight === "")
        found.push(`${id} is not capped`);
      if (child.style.overflow !== "hidden" && child.style.overflowY !== "auto")
        found.push(`${id} can spill`);
    }
    const box = bar.querySelector<HTMLElement>("[data-stop-tone]");
    if (box) {
      const text = box.querySelector<HTMLElement>("[data-stop-text]")!;
      if (box.style.height !== `${JOB_BAR.slot}px`) found.push("the answer is not the slot's size");
      if (text.style.maxHeight !== "64px" || text.style.overflowY !== "auto")
        found.push("the answer's words can spill");
      if (box.title === "") found.push("the answer has no title");
    }
    const refusal = bar.querySelector<HTMLElement>('[data-testid="job-refusal"]');
    if (refusal) {
      if (refusal.style.maxHeight !== `${JOB_BAR.reason}px` || refusal.style.overflowY !== "auto")
        found.push("the refusal can spill");
      if (refusal.title !== refusal.textContent) found.push("the refusal has no title");
    }
    const before = bar.querySelector<HTMLElement>('[data-testid="job-stop-before"]');
    if (before) {
      if (before.style.maxHeight !== `${JOB_BAR.reason}px` || before.style.overflowY !== "auto")
        found.push("the earlier stop's line can spill");
      if (before.title === "") found.push("the earlier stop's line has no title");
    }
    const note = bar.querySelector<HTMLElement>('[data-testid="job-exclusion"]');
    if (note && note.title !== note.textContent) found.push("the note has no title");
    return found;
  }

  it("the bar's parts add up to its one height", () => {
    const { getByTestId } = render(<JobActionBar />);
    const bar = getByTestId("job-bar");
    expect(JOB_BAR.slotGap + JOB_BAR.slot + JOB_BAR.reasonGap + JOB_BAR.reason + JOB_BAR.row).toBe(
      JOB_BAR.height
    );
    expect(JOB_BAR.height).toBe(172);
    // The border is outside the 172px, and no part can be squeezed.
    expect([bar.style.height, bar.style.boxSizing, bar.style.flexShrink]).toEqual([
      "172px",
      "content-box",
      "0",
    ]);
    expect([bar.style.display, bar.style.flexDirection]).toEqual(["flex", "column"]);
    const [slot, reason, row] = Array.from(bar.children) as HTMLElement[];
    expect(bar.childElementCount).toBe(3);
    expect([slot.style.height, slot.style.marginTop, slot.style.marginBottom]).toEqual([
      "78px",
      "6px",
      "",
    ]);
    expect([reason.style.height, reason.style.marginTop, reason.style.marginBottom]).toEqual([
      "32px",
      "4px",
      "",
    ]);
    expect([row.style.height, row.style.padding]).toEqual(["52px", "6px 8px"]);
    for (const part of [slot, reason, row]) expect(part.style.flexShrink).toBe("0");
    expect(slot.getAttribute("data-testid")).toBe("job-slot");
    expect(reason.getAttribute("data-testid")).toBe("job-reason");
    expect(row).toBe(stopButton(bar).parentElement);
    // The reason's words sit on the buttons.
    expect(reason.style.alignItems).toBe("flex-end");
    // The slot is positioned for what is laid over it, and starts no stacking order.
    expect([slot.style.position, slot.style.zIndex, slot.style.overflow]).toEqual([
      "relative",
      "",
      "",
    ]);
  });

  it("the bar is one height in every state the row can be in, long texts included", () => {
    const { getByTestId } = render(<JobActionBar />);
    const bar = getByTestId("job-bar");
    const idle = frame(bar);
    expect(idle).toHaveLength(6);
    const stops = [
      null,
      outcome(),
      outcome({ phase: "uncertain" }),
      outcome({ phase: "confirmed" }),
      outcome({ underDialog: true }),
      outcome({ phase: "uncertain", underDialog: true }),
      outcome({ phase: "confirmed", underDialog: true }),
      outcome({ overdue: true }),
    ];
    const texts: Array<Partial<AppState>> = [
      {},
      { gcodeResult: null },
      { workspaceWidth: 20, jobProgress: 0.42 },
      { ...longExclusion(), jobProgress: 1 },
    ];
    const tenants = new Set<string>();
    let states = 0;
    for (const machineConnected of [false, true])
      for (const jobRunning of [false, true])
        for (const machineState of STATES)
          for (const statusStale of [false, true])
            for (const motionPending of [false, true])
              for (const stopOutcome of stops)
                for (const text of texts) {
                  const state = {
                    machineConnected,
                    jobRunning,
                    machineState,
                    statusStale,
                    motionPending,
                    stopOutcome,
                    ...text,
                  };
                  act(() => seed(state));
                  states++;
                  const label = JSON.stringify({ ...state, layers: undefined, objects: undefined });
                  expect(frame(bar), label).toEqual(idle);
                  expect(unbounded(bar), label).toEqual([]);
                  // One tenant in the slot at a time.
                  const inSlot = [
                    "[data-stop-tone]",
                    '[data-testid="job-progress"]',
                    '[data-testid="job-exclusion"]',
                  ].filter((q) => bar.querySelector(q) !== null);
                  expect(inSlot.length, label).toBeLessThanOrEqual(1);
                  tenants.add(
                    `${inSlot[0] ?? "empty"}${bar.querySelector('[data-testid="job-refusal"]') ? " + refusal" : ""}`
                  );
                }
    expect(states).toBe(2 * 2 * 6 * 2 * 2 * 8 * 4);
    // Not vacuous: every tenant was seen, with and without a refusal under it.
    expect([...tenants].sort()).toEqual(
      [
        "[data-stop-tone]",
        "[data-stop-tone] + refusal",
        '[data-testid="job-exclusion"]',
        '[data-testid="job-exclusion"] + refusal',
        '[data-testid="job-progress"]',
        "empty",
        "empty + refusal",
      ].sort()
    );
  }, 120_000);

  it("the check for a part that can spill reports one", () => {
    seed({ jobRunning: true, machineState: "run", gcodeResult: null });
    const { getByTestId } = render(<JobActionBar />);
    const bar = getByTestId("job-bar");
    expect(unbounded(bar)).toEqual([]);
    const progress = getByTestId("job-progress");
    progress.style.position = "";
    progress.style.maxHeight = "";
    progress.style.overflow = "";
    expect(unbounded(bar)).toEqual([
      "job-progress is in the flow",
      "job-progress is not capped",
      "job-progress can spill",
    ]);
  });

  it("the slot holds the answer, else progress, else the note, and progress is never spoken", () => {
    seed({ ...longExclusion(), jobRunning: true, machineState: "run", jobProgress: 0.3 });
    const { getByTestId, queryByTestId } = render(<JobActionBar />);
    const region = getByTestId("stop-outcome");
    const slot = getByTestId("job-slot");
    // Progress is the live region's sibling, not its child: inside, every tick would be read out.
    const progress = getByTestId("job-progress");
    expect(progress.parentElement).toBe(slot);
    expect(region.parentElement).toBe(slot);
    expect(region.contains(progress)).toBe(false);
    expect(region.textContent).toBe("");
    expect(progress.closest("[aria-live]")).toBeNull();
    expect(queryByTestId("job-exclusion")).toBeNull();
    // It sits at the bottom of the slot.
    expect([progress.style.position, parseFloat(progress.style.bottom)]).toEqual(["absolute", 0]);

    // An answer takes the slot from progress.
    act(() => useStore.setState({ stopOutcome: outcome() }));
    expect(queryByTestId("job-progress")).toBeNull();
    expect(region.textContent).toBe(PENDING_PARTS.join(" "));

    // With no job and no answer, the note has it, at the bottom, outside the live region.
    act(() => useStore.setState({ stopOutcome: null, jobRunning: false, machineState: "idle" }));
    const note = getByTestId("job-exclusion");
    expect(note.parentElement).toBe(slot);
    expect(region.contains(note)).toBe(false);
    expect([note.style.position, parseFloat(note.style.bottom)]).toEqual(["absolute", 0]);

    // And the answer takes it from the note.
    act(() => useStore.setState({ stopOutcome: outcome({ phase: "confirmed" }) }));
    expect(queryByTestId("job-exclusion")).toBeNull();
    expect(region.textContent).toBe(CONFIRMED_PARTS.join(" "));
  });

  it("stopIsFromBeforeJob: only a job, the same stop, and an answer or an overdue wait", () => {
    const settled = [
      outcome({ phase: "confirmed" }),
      outcome({ phase: "uncertain" }),
      outcome({ overdue: true }),
      outcome({ phase: "uncertain", fault: true }),
    ];
    for (const view of settled) {
      expect(stopIsFromBeforeJob(view, true, 1)).toBe(true);
      expect(stopIsFromBeforeJob(view, false, 1)).toBe(false);
      // Pressed since the job began, or no stop on show when it began.
      expect(stopIsFromBeforeJob(view, true, 0)).toBe(false);
      expect(stopIsFromBeforeJob(view, true, null)).toBe(false);
    }
    // Still waiting: it keeps the slot.
    expect(stopIsFromBeforeJob(outcome(), true, 1)).toBe(false);
    expect(stopIsFromBeforeJob(null, true, null)).toBe(false);
  });

  it("an unconfirmed stop from before a job gives the job the slot and stays on the reason line", () => {
    seed({ stopOutcome: outcome({ phase: "uncertain" }) });
    const { getByTestId, queryByTestId, getByText, queryByText } = render(<JobActionBar />);
    const bar = getByTestId("job-bar");
    const region = getByTestId("stop-outcome");
    const idle = frame(bar);
    expect(region.textContent).toBe(UNCERTAIN_SHOWN);
    expect(queryByTestId("job-stop-before")).toBeNull();

    // The job starts: progress has the slot, and the Door line with it.
    act(() => useStore.setState({ jobRunning: true, machineState: "door", jobProgress: 0.3 }));
    expect(getByTestId("job-progress")).toBeTruthy();
    expect(getByText(DOOR_LINE)).toBeTruthy();
    expect(region.textContent).toBe("");
    expect(region.childElementCount).toBe(0);
    const line = getByTestId("job-stop-before");
    expect(line.textContent).toBe(STOP_BEFORE_JOB_LINE);
    expect(line.textContent).toBe("Kerf couldn't confirm the stop before this job.");
    expect(line.title).toBe(UNCERTAIN_LINE);
    expect(line.parentElement).toBe(getByTestId("job-reason"));
    // Announced once already, when it was answered.
    expect(line.closest("[aria-live], [role='status']")).toBeNull();
    expect(frame(bar)).toEqual(idle);
    expect(unbounded(bar)).toEqual([]);
    expect(stopButton(bar).getAttribute("data-stop-variant")).toBe("solid");

    // A STOP pressed during the job is a new stop: it takes the slot, whatever its answer.
    for (const phase of ["pending", "uncertain", "confirmed"] as const) {
      act(() => useStore.setState({ stopOutcome: outcome({ episode: 2, phase }) }));
      expect(region.firstElementChild?.getAttribute("data-stop-tone")).toBe(phase);
      expect(queryByTestId("job-progress")).toBeNull();
      expect(queryByTestId("job-stop-before")).toBeNull();
      expect(frame(bar)).toEqual(idle);
    }

    // With the job over, the earlier answer is back in the slot.
    act(() => useStore.setState({ stopOutcome: outcome({ phase: "uncertain" }) }));
    expect(getByTestId("job-stop-before")).toBeTruthy();
    act(() => useStore.setState({ jobRunning: false, machineState: "idle" }));
    expect(region.textContent).toBe(UNCERTAIN_SHOWN);
    expect(queryByTestId("job-stop-before")).toBeNull();
    expect(queryByText(DOOR_LINE)).toBeNull();
    expect(frame(bar)).toEqual(idle);
  });

  it("a confirmed stop from before a job leaves no line, and a waiting one keeps the slot until overdue", () => {
    seed({ stopOutcome: outcome({ phase: "confirmed" }) });
    const { getByTestId, queryByTestId } = render(<JobActionBar />);
    const region = getByTestId("stop-outcome");
    act(() => useStore.setState({ jobRunning: true, machineState: "run" }));
    expect(getByTestId("job-progress")).toBeTruthy();
    expect(region.textContent).toBe("");
    expect(queryByTestId("job-stop-before")).toBeNull();

    act(() =>
      useStore.setState({ jobRunning: false, machineState: "idle", stopOutcome: outcome() })
    );
    act(() => useStore.setState({ jobRunning: true, machineState: "run" }));
    expect(region.textContent).toBe(PENDING_PARTS.join(" "));
    expect(queryByTestId("job-progress")).toBeNull();
    act(() => useStore.setState({ stopOutcome: outcome({ overdue: true }) }));
    expect(getByTestId("job-progress")).toBeTruthy();
    expect(getByTestId("job-stop-before").textContent).toBe(STOP_BEFORE_JOB_LINE);
    // A late confirmation of it: nothing left to say.
    act(() => useStore.setState({ stopOutcome: outcome({ phase: "confirmed" }) }));
    expect(getByTestId("job-progress")).toBeTruthy();
    expect(queryByTestId("job-stop-before")).toBeNull();
  });

  it("a long exclusion list is capped, so it cannot push STOP away", () => {
    seed({
      layers: DEFAULT_LAYERS.map((l) => (l.index === 1 ? { ...l, output: false } : l)),
      objects: [path("a", 1)],
    });
    const { getByTestId } = render(<JobActionBar />);
    const caption = getByTestId("job-exclusion");
    expect([caption.style.maxHeight, caption.style.overflowY]).toEqual(["64px", "auto"]);
  });

  it("the outcome line sits above the refusal line and the button row", () => {
    seed({ gcodeResult: null, stopOutcome: outcome() });
    const { getByTestId, getByText } = render(<JobActionBar />);
    const region = getByTestId("stop-outcome");
    for (const later of [getByTestId("job-refusal"), getByText("STOP")]) {
      expect(region.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  const refusals: Array<[string, Partial<AppState>]> = [
    ["not connected", { machineConnected: false }],
    ["stale status", { statusStale: true }],
    ["laser mode off", { grblLaserMode: false }],
    ["alarm", { machineState: "alarm" }],
    ["hold", { machineState: "hold" }],
    ["door", { machineState: "door" }],
    ["no gcode", { gcodeResult: null }],
    ["stale gcode", { gcodeStale: true }],
    ["bed unconfirmed", { workspaceVerified: false }],
    ["no moves", { gcodeResult: { ...gcode(), moves: [] } }],
    ["out of bounds", { workspaceWidth: 20 }],
  ];
  for (const [label, patch] of refusals) {
    it(`refusal line shows the gate reason when idle: ${label}`, () => {
      seed(patch);
      const reason = canStartJob(useStore.getState()).reason;
      expect(reason).toBeTruthy();
      const { getByTestId } = render(<JobActionBar />);
      const line = getByTestId("job-refusal");
      expect(line.getAttribute("role")).toBe("status");
      expect(line.textContent).toBe(reason);
    });
  }

  it("no refusal line when START can act, nor while a job runs", () => {
    const { queryByTestId, rerender } = render(<JobActionBar />);
    expect(queryByTestId("job-refusal")).toBeNull();
    seed({ jobRunning: true, machineState: "run" });
    rerender(<JobActionBar />);
    expect(queryByTestId("job-refusal")).toBeNull();
  });

  it("door line has the exact text while a job runs in door, and only then", () => {
    seed({ jobRunning: true, machineState: "door", jobProgress: 0.3 });
    const { getByText, queryByText, rerender } = render(<JobActionBar />);
    expect(getByText(DOOR_LINE).textContent).toBe("Controller reports Door. STOP ends the job.");
    seed({ jobRunning: true, machineState: "hold", jobProgress: 0.3 });
    rerender(<JobActionBar />);
    expect(queryByText(DOOR_LINE)).toBeNull();
    seed({ jobRunning: false, machineState: "door" });
    rerender(<JobActionBar />);
    expect(queryByText(DOOR_LINE)).toBeNull();
  });

  it("progress row reads elapsed, about remaining left, and percent", () => {
    seed({ jobRunning: true, machineState: "run", jobProgress: 0.42 });
    const { getByTestId } = render(<JobActionBar />);
    expect(getByTestId("job-progress-time").textContent).toBe("0:00 · about 0:00 left");
    expect(getByTestId("job-progress-percent").textContent).toBe("42%");
    expect(getByTestId("job-progress-fill").style.background).toBe("var(--accent)");
  });

  it("hold fills the bar amber", () => {
    seed({ jobRunning: true, machineState: "hold", jobProgress: 0.005 });
    const { getByTestId } = render(<JobActionBar />);
    expect(getByTestId("job-progress-time").textContent).toBe("0:00");
    expect(getByTestId("job-progress-fill").style.background).toBe("var(--warning)");
  });

  it("caption names excluded layers holding objects, hidden while a job runs", () => {
    seed({
      layers: DEFAULT_LAYERS.map((l) =>
        l.index === 1 ? { ...l, output: false } : l.index === 3 ? { ...l, visible: false } : l
      ),
      objects: [path("a", 1), path("b", 3), path("c", 0)],
    });
    const { getByTestId, queryByTestId, rerender } = render(<JobActionBar />);
    expect(getByTestId("job-exclusion").textContent).toBe(
      "Not in the G-code: Score (output off), Custom 4 (hidden)"
    );
    // Same layers and objects, now running: the caption goes.
    useStore.setState({ jobRunning: true, machineState: "run" });
    rerender(<JobActionBar />);
    expect(queryByTestId("job-exclusion")).toBeNull();
  });

  it("START and FRAME stay rendered and disabled while a job runs", () => {
    seed({ jobRunning: true, machineState: "run" });
    const { getByText } = render(<JobActionBar />);
    for (const label of ["START", "FRAME"]) {
      expect((getByText(label) as HTMLButtonElement).disabled).toBe(true);
    }
  });
});
