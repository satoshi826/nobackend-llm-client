// Stored files tell listeners when they change (any write, delete, import or forget), so lists that show them reload
// no matter which code changed them (state/stored.ts turns this into a signal). Every table tells which of them was
// written to (schema.ts), for the copy kept apart from the database (mirror.ts)
const listeners = new Set<() => void>();

export function onFilesChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function filesChanged() {
  for (const fn of listeners) fn();
}

const writeListeners = new Set<(table: string) => void>();

/** Called with a table's name each time rows of it are written or deleted, whatever code did it */
export function onTableWrite(fn: (table: string) => void): () => void {
  writeListeners.add(fn);
  return () => writeListeners.delete(fn);
}

export function tableWritten(table: string) {
  for (const fn of writeListeners) fn(table);
}
