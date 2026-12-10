// Stored files tell listeners when they change (any write, delete, import or forget), so lists that show them reload
// no matter which code changed them (state/stored.ts turns this into a signal). Every table tells which of its rows
// were written or deleted (schema.ts), for the copies kept apart from the database (mirror.ts, folder-copy.ts)
const listeners = new Set<() => void>();

export function onFilesChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function filesChanged() {
  for (const fn of listeners) fn();
}

/** The rows written or deleted (as stored), or null when the whole table was */
export type WrittenRows = readonly object[] | null;

const writeListeners = new Set<(table: string, rows: WrittenRows) => void>();

/** Called with a table's name and its rows each time rows of it are written or deleted, whatever code did it */
export function onTableWrite(fn: (table: string, rows: WrittenRows) => void): () => void {
  writeListeners.add(fn);
  return () => writeListeners.delete(fn);
}

export function tableWritten(table: string, rows: WrittenRows) {
  for (const fn of writeListeners) fn(table, rows);
}
