/**
 * Layer edits that can be undone, in the same history as drawing.
 *
 * A step records only the keys its edit changed, never a copy of the layer
 * list, so an import or a reorder made in between survives its undo. Layers are
 * found by index, which holds because history runs last in, first out: a later
 * reorder is always undone before the edit under it.
 *
 * Writes go through the store's own layer writers, so an undo marks the project
 * unsaved and the G-code out of date like any other change. This file is their
 * only caller: a write from anywhere else would be left out of the history.
 */
import { useRef } from "react";
import { useStore } from "./index";
import type { Layer, LineOverlay } from "../types";
import type { Command } from "./storeTypes";

export interface LayerChange {
  index: number;
  partial: Partial<Layer>;
}

/** A key's value, and whether the layer had the key at all. */
interface Slot {
  had: boolean;
  value: unknown;
}

/** Layer index, then key, then the value on each side of the step. */
type Diff = Map<number, Map<keyof Layer, { from: Slot; to: Slot }>>;

/** The last step made with a token, which the next edit with it may join. */
let last: { token: object; command: Command; layers: Layer[]; diff: Diff } | null = null;

/** The token for edits that bring none, while `inOneStep` runs. */
let ambient: object | undefined;

/** Edits made inside `run` take `token`, for a control that cannot hand it down:
 *  a number box whose arrow key is held. */
export function inOneStep(token: object, run: () => void) {
  ambient = token;
  try {
    run();
  } finally {
    ambient = undefined;
  }
}

function slot(layer: Layer, key: keyof Layer): Slot {
  return { had: key in layer, value: layer[key] };
}

/** Puts one side of a step back. */
function restore(diff: Diff, side: "from" | "to") {
  for (const [index, keys] of diff) {
    const values: Partial<Record<keyof Layer, unknown>> = {};
    const absent: Array<keyof Layer> = [];
    for (const [key, entry] of keys) {
      values[key] = entry[side].value;
      if (!entry[side].had) absent.push(key);
    }
    useStore.getState().restoreLayer(index, values as Partial<Layer>, absent);
  }
}

/** Runs `write` and records what it changed as one step, or adds it to the step
 *  already made with the same token. */
function record(write: () => void, own?: object) {
  const token = own ?? ambient;
  // An open Properties edit goes into the history first, as for a reorder.
  useStore.getState().commitPropertyEdit();
  const before = useStore.getState().layers;
  write();
  const { layers: after, undoStack, redoStack } = useStore.getState();

  // Joins only while nothing else has happened since: no other step, no undo
  // and no other write to the layers.
  const joins =
    last !== null &&
    last.token === token &&
    last.layers === before &&
    last.command === undoStack[undoStack.length - 1] &&
    redoStack.length === 0;
  const diff: Diff = joins && last ? last.diff : new Map();

  let changed = false;
  for (const was of before) {
    const now = after.find((l) => l.index === was.index);
    if (!now || now === was) continue;
    const present = [...Object.keys(was), ...Object.keys(now)] as Array<keyof Layer>;
    for (const key of new Set(present)) {
      const from = slot(was, key);
      const to = slot(now, key);
      if (Object.is(from.value, to.value)) continue;
      let keys = diff.get(was.index);
      if (!keys) diff.set(was.index, (keys = new Map()));
      const entry = keys.get(key);
      if (entry) entry.to = to;
      else keys.set(key, { from, to });
      changed = true;
    }
  }

  if (joins && last) {
    last.layers = after;
    return;
  }
  if (!changed) return;
  const command: Command = {
    type: "layer-edit",
    undo: () => restore(diff, "from"),
    redo: () => restore(diff, "to"),
  };
  useStore.getState().pushCommand(command);
  last = token ? { token, command, layers: after, diff } : null;
}

/** Edits one or several layers as one step. */
export function editLayers(changes: LayerChange[], token?: object) {
  record(() => {
    for (const { index, partial } of changes) useStore.getState().updateLayer(index, partial);
  }, token);
}

export function editLayer(index: number, partial: Partial<Layer>, token?: object) {
  editLayers([{ index, partial }], token);
}

/** The same for a Fill+Line layer's outline pass. */
export function editOverlay(index: number, changes: Partial<LineOverlay>, token?: object) {
  record(() => useStore.getState().updateLineOverlay(index, changes), token);
}

/** A slider's token, so that one drag, or one stretch of focus, is one step.
 *  Spread `ends` on each slider. A press starts a new drag even where a slider
 *  takes no focus. */
export function useSliderToken() {
  const held = useRef<object | null>(null);
  const end = () => {
    held.current = null;
  };
  return {
    ends: { onPointerDown: end, onBlur: end },
    token: (): object => (held.current ??= {}),
  };
}

interface KeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** Which way through the history a key press asks to go, if it does. */
export function historyKey(e: KeyPress): "undo" | "redo" | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "z") return null;
  return e.shiftKey ? "redo" : "undo";
}

/** For the layer panel and the strip. The app's key handler leaves boxes,
 *  sliders and menus alone, so these take undo for themselves. */
export function handleHistoryKey(
  e: KeyPress & { preventDefault(): void; stopPropagation(): void }
) {
  const action = historyKey(e);
  // A dialog opened from inside the panel owns its keys.
  if (!action || document.querySelector('[aria-modal="true"]')) return;
  e.preventDefault();
  // One step: the app's handler must not take the same press from a button.
  e.stopPropagation();
  useStore.getState()[action]();
}
