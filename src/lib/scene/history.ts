// Undo and redo over values never changed in place. Edits made one after another with the same key (a slider
// dragged, an object dragged by the gizmo) become one step, so undo takes back the whole drag.

export interface History<T> {
  past: readonly T[];
  present: T;
  future: readonly T[];
  /** The key of the last edit, while further edits with it join its step */
  key: string | null;
}

/** Steps kept to undo */
const LIMIT = 200;

export const startHistory = <T>(present: T): History<T> => ({ past: [], present, future: [], key: null });

/** The history after an edit; with the key of the edit before, it joins that edit's step */
export function record<T>(h: History<T>, next: T, key: string | null = null): History<T> {
  if (next === h.present) return h;
  if (key !== null && key === h.key) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [], key };
}

/** Ends the step edits with the same key would join (a drag let go) */
export const settle = <T>(h: History<T>): History<T> => (h.key === null ? h : { ...h, key: null });

export function undo<T>(h: History<T>): History<T> {
  const previous = h.past[h.past.length - 1];
  if (previous === undefined) return h;
  return { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future], key: null };
}

export function redo<T>(h: History<T>): History<T> {
  const next = h.future[0];
  if (next === undefined) return h;
  return { past: [...h.past, h.present], present: next, future: h.future.slice(1), key: null };
}
