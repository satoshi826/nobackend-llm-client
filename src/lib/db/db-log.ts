// Short logs in localStorage of what happened to the database, so a loss can be traced afterwards (diagnostics):
// each open that made or upgraded it (with what Chrome says it lost), each delete asked for, and each time another
// context replaced it or the browser closed it while open; and which build ran at each start. Times, versions and
// counts only. Kept apart from the copy (mirror.ts): restoring or declining it leaves them as they are.
import { fieldsOf, finiteOf, isOneOf, listOf, stringOf } from '../parse';
import { storageOf } from './place';

/** Entries kept per log: the newest */
const KEEP = { events: 20, starts: 10, losses: 5 } as const;
export type LogName = keyof typeof KEEP;
const LOG_NAMES: readonly LogName[] = ['events', 'starts', 'losses'];

/** The build the events are noted under (set once at start: lib/ does not read the app's build) */
let build = '';
export function setLogBuild(commit: string) {
  build = commit;
}

const logKey = (dbName: string, log: LogName) => `${dbName}:log:${log}`;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A log's entries as stored, oldest first (not parsed: each reader parses its own) */
export function readLog(dbName: string, log: LogName): readonly unknown[] {
  try {
    return listOf(JSON.parse(storage()?.getItem(logKey(dbName, log)) ?? '[]'));
  } catch {
    return [];
  }
}

/** Adds an entry, dropping the oldest past the limit. Never throws: a log that cannot be written is left out */
export function appendLog(dbName: string, log: LogName, entry: object) {
  try {
    storage()?.setItem(logKey(dbName, log), JSON.stringify([...readLog(dbName, log), entry].slice(-KEEP[log])));
  } catch {
    /* full or no storage */
  }
}

/** Removes every log (all data is being deleted) */
export function clearLogs(dbName: string) {
  try {
    for (const log of LOG_NAMES) storage()?.removeItem(logKey(dbName, log));
  } catch {
    /* no storage */
  }
}

// ---- Database events ----
/**
 * created/upgraded: an open made the database (from version 0) or upgraded it; deleted: a delete was asked for;
 * replaced: another context upgraded or deleted it while this one had it open (to: null for a delete); closed: the
 * browser closed it from outside; moved/moveFailed: a start moved it to its storage bucket, or could not (place.ts)
 */
const KINDS = ['created', 'upgraded', 'deleted', 'replaced', 'closed', 'moved', 'moveFailed'] as const;
/** Who: the app's database code (dexie), or the check at start that opens it without creating it (check) */
const BY = ['dexie', 'check'] as const;
/** Where: the top page, a frame, or a worker */
const WHERE = ['page', 'frame', 'worker'] as const;

export interface DbEvent {
  at: number;
  kind: (typeof KINDS)[number];
  by: (typeof BY)[number];
  where: (typeof WHERE)[number];
  /** The build that saw it ('' when not known) */
  build: string;
  from?: number;
  to?: number | null;
  /** Chrome's IDBVersionChangeEvent.dataLoss when not "none", and its message (moveFailed: the error's) */
  dataLoss?: string;
  message?: string;
}

function whereNow(): DbEvent['where'] {
  if (typeof document === 'undefined') return 'worker';
  try {
    return window.top === window ? 'page' : 'frame';
  } catch {
    return 'frame';
  }
}

/** What an upgradeneeded event tells: versions and Chrome's data loss (non-standard fields) */
export function upgradeOf(e: Event): Pick<DbEvent, 'kind' | 'from' | 'to' | 'dataLoss' | 'message'> {
  const f = fieldsOf(e);
  const from = finiteOf(f.oldVersion) ?? 0;
  const to = finiteOf(f.newVersion) ?? null;
  const dataLoss = stringOf(f.dataLoss);
  const lost = dataLoss && dataLoss !== 'none' ? { dataLoss, message: (stringOf(f.dataLossMessage) ?? '').slice(0, 300) } : {};
  return { kind: from === 0 ? 'created' : 'upgraded', from, to, ...lost };
}

export function noteDbEvent(dbName: string, e: Pick<DbEvent, 'kind'> & Partial<Omit<DbEvent, 'at' | 'build' | 'where'>>) {
  appendLog(dbName, 'events', { by: 'dexie', ...e, at: Date.now(), build, where: whereNow() } satisfies DbEvent);
}

export function dbEventOf(v: unknown): DbEvent | null {
  const f = fieldsOf(v);
  const at = finiteOf(f.at);
  if (at === undefined || !isOneOf(KINDS, f.kind) || !isOneOf(BY, f.by) || !isOneOf(WHERE, f.where)) return null;
  const from = finiteOf(f.from);
  const to = f.to === null ? null : finiteOf(f.to);
  const dataLoss = stringOf(f.dataLoss);
  const message = stringOf(f.message);
  return {
    at,
    kind: f.kind,
    by: f.by,
    where: f.where,
    build: stringOf(f.build) ?? '',
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(dataLoss === undefined ? {} : { dataLoss }),
    ...(message === undefined ? {} : { message })
  };
}

/**
 * IndexedDB as the app's database code uses it, in the place each database is (place.ts), noting each open that makes or upgrades a database and each delete
 * (whichever code asks for them)
 */
export function watchedIndexedDB(): Pick<IDBFactory, 'open' | 'deleteDatabase' | 'cmp' | 'databases'> {
  return {
    open(name, version) {
      const req = storageOf(name).open(name, version);
      req.addEventListener('upgradeneeded', (e) => noteDbEvent(name, upgradeOf(e)));
      return req;
    },
    deleteDatabase(name) {
      noteDbEvent(name, { kind: 'deleted' });
      return storageOf(name).deleteDatabase(name);
    },
    cmp: (a, b) => indexedDB.cmp(a, b),
    databases: () => indexedDB.databases()
  };
}
