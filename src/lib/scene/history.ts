// Undo and redo over values never changed in place. An edit under way (a slider or the gizmo dragged) is a step of
// its own: further edits with its key join it, commit ends it, and cancel puts back what was there before it began.

export interface History<T> {
  past: readonly T[];
  present: T;
  future: readonly T[];
  /** The edit under way: its key, and the history before it began */
  step: { key: string; before: History<T> } | null;
}

/** Steps kept to undo */
const LIMIT = 200;

export const startHistory = <T>(present: T): History<T> => ({ past: [], present, future: [], step: null });

/** The history after an edit. With the key of the edit under way it joins that one; any other edit ends it */
export function record<T>(h: History<T>, next: T, key: string | null = null): History<T> {
  if (next === h.present) return h;
  if (key !== null && key === h.step?.key) return { ...h, present: next };
  const base = commit(h);
  return { past: [...base.past, base.present].slice(-LIMIT), present: next, future: [], step: key === null ? null : { key, before: base } };
}

/** The present changed without a step to undo (what is selected): undo goes back past it */
export const replace = <T>(h: History<T>, present: T): History<T> => (present === h.present ? h : { ...h, present });

/** The edit under way ended (a drag let go): it stays, one step */
export const commit = <T>(h: History<T>): History<T> => (h.step === null ? h : { ...h, step: null });

/** The edit under way taken back (Esc during a drag), as if it had not begun */
export const cancel = <T>(h: History<T>): History<T> => h.step?.before ?? h;

export function undo<T>(h: History<T>): History<T> {
  const base = commit(h);
  const previous = base.past[base.past.length - 1];
  if (previous === undefined) return base;
  return { past: base.past.slice(0, -1), present: previous, future: [base.present, ...base.future], step: null };
}

export function redo<T>(h: History<T>): History<T> {
  const base = commit(h);
  const next = base.future[0];
  if (next === undefined) return base;
  return { past: [...base.past, base.present], present: next, future: base.future.slice(1), step: null };
}
