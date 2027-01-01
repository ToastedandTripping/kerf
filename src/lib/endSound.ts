/**
 * endSound.ts -- a short sound when a job ends.
 *
 * Two sounds, told apart by rhythm and by pitch: two rising notes for a finished
 * job, three low notes for one that needs a look. Neither says anything about the
 * beam.
 *
 * - Nothing here is awaited by a caller and nothing here throws or rejects. A
 *   machine without sound, or one that blocks it, is silent.
 * - WebKit lets a page make sound only after a press, so the first press in the
 *   window readies the audio. It is suspended again whenever nothing plays.
 * - A sound that cannot start soon, or that is cut off, is dropped. A late one would
 *   describe a machine that has moved on.
 */

import { useStore } from "../app/store";
import type { StreamJobResult } from "./machine/jobStream";

export type EndTone = "finished" | "needsYou";

const END_SOUND_KEY = "kerf-end-sound";

/** On unless it was switched off. A missing or damaged value is on. */
export function readEndSound(): boolean {
  try {
    return localStorage.getItem(END_SOUND_KEY) !== "off";
  } catch {
    // localStorage unavailable (private browsing, disabled storage) — use the default
    return true;
  }
}

export function saveEndSound(on: boolean): void {
  try {
    localStorage.setItem(END_SOUND_KEY, on ? "on" : "off");
  } catch {
    // localStorage unavailable (private browsing, disabled storage) — non-critical, ignore
  }
}

/** The jobs that burn. FRAME is silent, however it ends. */
const SOUNDED_LABELS = ["Job", "Material test"];

/** How a job reads that a person's own stop ended. The names do not say who ended it. */
const STOPPED_STATES: StreamJobResult["endState"][] = ["cancelled", "aborted", "alarm"];

/** Silence is only for a job that a person ended. Every other end that is not a finished
 *  job needs a look, an error or an unknown end beside a person's stop included. */
function toneFor(
  endState: StreamJobResult["endState"],
  byPerson: boolean,
  idleSeen: boolean
): EndTone | null {
  // "complete" can also mean that Kerf stopped waiting for the machine to stop.
  if (endState === "complete") return idleSeen ? "finished" : "needsYou";
  return byPerson && STOPPED_STATES.includes(endState) ? null : "needsYou";
}

/** Called once as a job ends, after its session has. `byPerson`: a person ended it, and
 *  nothing else that went wrong is known. `idleSeen`: the machine said Idle after the
 *  last line. */
export function endSound(
  label: string,
  endState: StreamJobResult["endState"],
  byPerson: boolean,
  idleSeen: boolean
): void {
  if (!SOUNDED_LABELS.includes(label)) return;
  const tone = toneFor(endState, byPerson, idleSeen);
  if (tone !== null && readEndSound()) playEndTone(tone);
}

/** Each note's start and pitch, in seconds and Hz. */
const NOTES: Record<EndTone, { at: number; hz: number }[]> = {
  finished: [
    { at: 0, hz: 660 },
    { at: 0.16, hz: 880 },
  ],
  needsYou: [
    { at: 0, hz: 330 },
    { at: 0.24, hz: 330 },
    { at: 0.48, hz: 330 },
  ],
};
const NOTE_SECS = 0.14;
const LOUDNESS = 0.25;
/** The rise and fall of a note, so that it does not click. */
const EDGE_SECS = 0.015;

const TOO_LATE_MS = 1500;
/** How much longer than its notes a sound may last. */
const SLACK_MS = 300;

let audio: AudioContext | null = null;
/** Sounds asked for and not yet over. */
let busy = 0;

function getAudio(): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  if (audio === null || audio.state === "closed") audio = new AudioContext();
  return audio;
}

/** Let go of the sound device, unless something plays. */
async function rest(ctx: AudioContext): Promise<void> {
  try {
    if (busy === 0) await ctx.suspend();
  } catch {
    // It stays as it is.
  }
}

/** Play one sound now, whatever the setting says. */
export function playEndTone(tone: EndTone): void {
  try {
    const ctx = getAudio();
    if (!ctx) return;
    const asked = Date.now();
    const awake = ctx.resume();
    busy++;
    const volumes: GainNode[] = [];
    let limit: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    /** The sound has ended, or is dropped: no note of it can be heard after this. */
    const over = () => {
      if (ended) return;
      ended = true;
      busy--;
      clearTimeout(limit);
      ctx.removeEventListener("statechange", dropIfStopped);
      for (const volume of volumes) volume.disconnect();
      void rest(ctx);
    };
    const dropIfStopped = () => {
      if (ctx.state !== "running") over();
    };
    awake
      .then(() => {
        if (Date.now() - asked > TOO_LATE_MS || ctx.state !== "running") return over();
        const notes = NOTES[tone];
        // A sound the system interrupts would go on whenever the audio next runs.
        ctx.addEventListener("statechange", dropIfStopped);
        const lasts = notes[notes.length - 1].at + NOTE_SECS;
        limit = setTimeout(over, lasts * 1000 + SLACK_MS);
        notes.forEach(({ at, hz }, i) => {
          const from = ctx.currentTime + 0.02 + at;
          const until = from + NOTE_SECS;
          const volume = ctx.createGain();
          volumes.push(volume);
          volume.gain.setValueAtTime(0, from);
          volume.gain.linearRampToValueAtTime(LOUDNESS, from + EDGE_SECS);
          volume.gain.setValueAtTime(LOUDNESS, until - EDGE_SECS);
          volume.gain.linearRampToValueAtTime(0, until);
          volume.connect(ctx.destination);
          const note = ctx.createOscillator();
          note.frequency.value = hz;
          note.connect(volume);
          if (i === notes.length - 1) note.onended = over;
          note.start(from);
          note.stop(until);
        });
      })
      .catch(over);
  } catch {
    // No sound on this machine — the job's words say how it ended.
  }
}

const PRESSES = ["pointerdown", "click", "keydown"] as const;

/** Ready the audio on a press, and stop listening once that has worked. */
function readyOnPress(): void {
  try {
    const ctx = getAudio();
    if (!ctx) return;
    ctx
      .resume()
      .then(() => {
        for (const type of PRESSES) window.removeEventListener(type, onPress, true);
        void rest(ctx);
      })
      .catch(() => {});
  } catch {
    // No sound on this machine.
  }
}

/** After the press has been dealt with: this listener is older than the Stop keys', and
 *  nothing may run ahead of a STOP. Not during a job, where a press may be on the STOP button
 *  and its click still to come: the press on START came before. */
function onPress(): void {
  if (useStore.getState().jobRunning) return;
  setTimeout(readyOnPress, 0);
}

// On load, so that the press which brings Kerf forward counts too.
if (typeof window !== "undefined") {
  for (const type of PRESSES) {
    window.addEventListener(type, onPress, { capture: true, passive: true });
  }
}
