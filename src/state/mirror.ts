// The copies of skills, settings and conversations kept in localStorage, and the marker of how much was stored
// (lib/db/mirror.ts, lib/db/conversation-copy.ts). Written in the tab that uses the data, a few seconds after the data
// changes (gathered: a localStorage write holds the page up), and when the page is hidden; a conversation's copy only
// when its rows changed, and not while it is being answered (the ones not written yet are kept for the next start).
// At start, an empty database that the marker says held data is a loss: it is told to the user, with the copy to
// restore, until restored or declined, and the copy is not written over meanwhile.
import { fieldsOf, finiteOf, listOf, messageOf, stringOf, stringsOf } from '../lib/parse';
import { signal } from '@preact/signals';
import { onTableWrite } from '../lib/db/changes';
import { clearMirror, countsOf, countsTotal, markerOf, MIRRORED_TABLES, mirrorSummary, mirrorSummaryOf, readStored, restoreMirror, restoreResultOf, storedCounts, writeMarker, writeMirror, writeStored, type Counts, type Marker, type MirrorPart, type MirrorSummary, type RestoreResult } from '../lib/db/mirror';
import { clearConversationCopy, conversationOf, copiedConversations, restoreConversationCopy, writeConversationCopy } from '../lib/db/conversation-copy';
import { kindsOf, leaveMarks, removeMarks, surveyStorage, type StorageKind } from '../lib/db/storage-marks';
import { appendLog, dbEventOf, readLog, setLogBuild, type DbEvent } from '../lib/db/db-log';
import { databaseName, db } from '../lib/db/schema';
import { noteError } from '../lib/error-log';
import { registerDataLoader } from './lifecycle';
import { tabState } from './tab';
import { APP_BUILD } from './version';

setLogBuild(APP_BUILD.commit);

/** The database was found empty while the marker said it held data */
export interface Loss {
  at: number;
  /** What the marker said was stored */
  before: Counts;
  /** What the copy held then (null: there was none) */
  copy: MirrorSummary | null;
  /** Conversations the copy held then */
  conversations: number;
  /** The copy was restored: what came back (told once, then closed) */
  restored?: Restored;
}

/** What came back from the copies */
export type Restored = RestoreResult & { conversations: number };

function restoredOf(v: unknown): Restored | null {
  const r = restoreResultOf(v);
  return r && { ...r, conversations: finiteOf(fieldsOf(v).conversations) ?? 0 };
}

/** A loss as stored: null unless it has its time and counts */
function lossOf(v: unknown): Loss | null {
  const f = fieldsOf(v);
  const at = finiteOf(f.at);
  const before = countsOf(f.before);
  if (at === undefined || !before) return null;
  const restored = restoredOf(f.restored);
  return { at, before, copy: mirrorSummaryOf(f.copy), conversations: finiteOf(f.conversations) ?? 0, ...(restored ? { restored } : {}) };
}

/** Kept in localStorage until the user restores the copy or declines it, so a reload still tells it */
export const loss = signal<Loss | null>(null);

/** When the browser last deleted the data while the app was open (diagnostics) */
export interface Cleared {
  at: number;
}
function clearedOf(v: unknown): Cleared | null {
  const at = finiteOf(fieldsOf(v).at);
  return at === undefined ? null : { at };
}

/** When the database was last made anew, and what Chrome said it lost (diagnostics) */
export interface Created {
  at: number;
  dataLoss?: string;
  message?: string;
}
function createdOf(v: unknown): Created | null {
  const f = fieldsOf(v);
  const at = finiteOf(f.at);
  if (at === undefined) return null;
  const dataLoss = stringOf(f.dataLoss);
  const message = stringOf(f.message);
  return { at, ...(dataLoss === undefined ? {} : { dataLoss }), ...(message === undefined ? {} : { message }) };
}

/** A start of the app (diagnostics: the first start of a new build shows next to a loss) */
export interface Start {
  at: number;
  version: string;
  commit: string;
  /** The Service Worker controlled the page (not on the first start after it was installed or replaced by force) */
  controlled: boolean;
  /** How long the start waited for a new Service Worker to finish installing (ms; left out: none was installing) */
  workerWait?: number;
  /** The browser's full version and the system's ('' where it does not say) */
  browser: string;
  /** How the page was opened: 'navigate' (the app opened), 'reload', 'back_forward' ('' when not known) */
  opened: string;
  /** The browser was not keeping the data then (persistent storage) */
  notKept: boolean;
  /** Storage whose mark was gone (lib/db/storage-marks.ts) */
  gone: StorageKind[];
}
function startOf(v: unknown): Start | null {
  const f = fieldsOf(v);
  const at = finiteOf(f.at);
  const version = stringOf(f.version);
  const commit = stringOf(f.commit);
  const workerWait = finiteOf(f.workerWait);
  if (at === undefined || version === undefined || commit === undefined) return null;
  return {
    at,
    version,
    commit,
    controlled: f.controlled === true,
    ...(workerWait === undefined ? {} : { workerWait }),
    browser: stringOf(f.browser) ?? '',
    opened: stringOf(f.opened) ?? '',
    notKept: f.notKept === true,
    gone: kindsOf(f.gone)
  };
}

/** A loss as the history keeps it: never cleared by restoring or declining the copy (diagnostics) */
export interface LossRecord {
  at: number;
  /** What the marker said was stored, and when it was last written */
  before: Counts;
  markerAt: number;
  /** The start before this one (null: none recorded), and the build and the browser running now */
  lastRun: Start | null;
  build: { version: string; commit: string };
  browser: string;
  /** Storage whose mark was still there, and whose was gone */
  kept: StorageKind[];
  gone: StorageKind[];
  /** The database did not exist at this start, and what Chrome said it lost then */
  anew: boolean;
  dataLoss?: string;
  message?: string;
}
function lossRecordOf(v: unknown): LossRecord | null {
  const f = fieldsOf(v);
  const at = finiteOf(f.at);
  const markerAt = finiteOf(f.markerAt);
  const before = countsOf(f.before);
  const b = fieldsOf(f.build);
  const version = stringOf(b.version);
  const commit = stringOf(b.commit);
  if (at === undefined || markerAt === undefined || !before || version === undefined || commit === undefined) return null;
  const dataLoss = stringOf(f.dataLoss);
  const message = stringOf(f.message);
  return {
    at,
    before,
    markerAt,
    lastRun: startOf(f.lastRun),
    build: { version, commit },
    browser: stringOf(f.browser) ?? '',
    kept: kindsOf(f.kept),
    gone: kindsOf(f.gone),
    anew: f.anew === true,
    ...(dataLoss === undefined ? {} : { dataLoss }),
    ...(message === undefined ? {} : { message })
  };
}

const WAIT_MS = 2000;
const ALL_PARTS: MirrorPart[] = ['settings', 'skills'];
const dirty = new Set<MirrorPart>();
let markerDirty = false;
/** Conversations whose copy is not written yet: kept in localStorage, so a reload does not lose one */
const PENDING = 'conversationCopyPending';
const pending = new Set(stringsOf(readStored(PENDING)));
/** The copy of conversations is checked against the database (at start, after an import or a whole table changed) */
let matchAll = false;
/** Conversations being answered: copied once the answer is there, so the copy never works beside it */
const answering = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let writing: Promise<void> = Promise.resolve();
let stopped = false;

/** A loss not yet restored or declined: the copy is kept as it is */
const holding = () => !!loss.value && !loss.value.restored;

declare global {
  interface Navigator {
    /** Chromium only: not in lib.dom */
    userAgentData?: { platform: string; brands: { brand: string; version: string }[]; getHighEntropyValues(hints: string[]): Promise<unknown> };
  }
}

/** The browser's full version and the system's, as Chromium tells them: an update of either shows between two starts */
async function browserVersion(): Promise<string> {
  const v = fieldsOf(await globalThis.navigator?.userAgentData?.getHighEntropyValues(['fullVersionList', 'platformVersion']));
  if (!v.fullVersionList) return '';
  const brands = listOf(v.fullVersionList).map(fieldsOf).filter((b) => !/not.*brand/i.test(String(b.brand)));
  return [...brands.map((b) => `${String(b.brand)} ${String(b.version)}`), `${String(v.platform)} ${String(v.platformVersion)}`].join(', ');
}

/** What the browser says of this start; taken first, before the app makes any storage or registers the Service Worker */
export async function surveyStart() {
  const nav = globalThis.performance?.getEntriesByType?.('navigation')[0];
  const controlled = !!globalThis.navigator?.serviceWorker?.controller;
  const [storage, browser, persisted] = await Promise.all([surveyStorage(), browserVersion().catch(() => ''), globalThis.navigator?.storage?.persisted?.().catch(() => undefined)]);
  return { ...storage, controlled, browser, how: stringOf(fieldsOf(nav).type) ?? '', notKept: persisted === false };
}

/**
 * At start, before anything is written: records whether the database was made anew (and what Chrome says it lost),
 * and finds a loss
 */
export async function checkStoredData(survey: Awaited<ReturnType<typeof surveyStart>>, workerWait: number | null = null) {
  const name = databaseName();
  const { opened, browser, kept, gone, controlled, how, notKept } = survey;
  const build = { version: APP_BUILD.version, commit: APP_BUILD.commit };
  const lastRun = startOf(readLog(name, 'starts').at(-1));
  appendLog(name, 'starts', { at: Date.now(), ...build, controlled, ...(workerWait === null ? {} : { workerWait }), browser, opened: how, notKept, gone } satisfies Start);
  try {
    if (opened.anew) writeStored('created', { at: Date.now(), ...(opened.dataLoss ? { dataLoss: opened.dataLoss, message: opened.message } : {}) } satisfies Created);
    let found = lossOf(readStored('lost'));
    const marker = markerOf(readStored('marker'));
    if (!found && marker && countsTotal(marker) > 0 && countsTotal(await storedCounts()) === 0) {
      const { conversations, messages, skills, files } = marker;
      found = { at: Date.now(), before: { conversations, messages, skills, files }, copy: mirrorSummary(), conversations: copiedConversations().ids.length };
      writeStored('lost', found);
      appendLog(name, 'losses', {
        at: found.at,
        before: found.before,
        markerAt: marker.at,
        lastRun,
        build,
        browser,
        kept,
        gone,
        anew: opened.anew,
        ...(opened.dataLoss ? { dataLoss: opened.dataLoss, message: opened.message } : {})
      } satisfies LossRecord);
    }
    loss.value = found;
  } catch (e) {
    noteError({ source: 'mirror', message: messageOf(e) });
  }
}

/** Writes what changed, once the data has been still for a moment */
export function watchStoredData() {
  onTableWrite((table, rows) => {
    const part = MIRRORED_TABLES[table];
    if (part) dirty.add(part);
    if (table === 'conversations' || table === 'messages') {
      if (rows === null) matchAll = true;
      else {
        const before = pending.size;
        for (const row of rows) {
          const id = conversationOf(table, row);
          if (!id) continue;
          pending.add(id);
          if (table === 'messages') answering[fieldsOf(row).status === 'streaming' ? 'add' : 'delete'](id);
        }
        // Kept only when a conversation is added: a reply streaming into one message adds none
        if (pending.size !== before) keepPending();
      }
    }
    markerDirty = true;
    timer ??= setTimeout(() => void flush(), WAIT_MS);
  });
  // A tab closed right after a change still writes it
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && (timer !== undefined || pending.size)) void flush(true);
  });
}

function keepPending() {
  try {
    writeStored(PENDING, pending.size ? [...pending] : null);
  } catch {
    /* no localStorage: kept in memory only */
  }
}

/** all: conversations being answered too (the page may be going away) */
function flush(all = false): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  writing = writing.then(async () => {
    // Another tab took the data over: it writes the copy now
    if (stopped || holding() || tabState.peek() !== 'active') return;
    const parts = [...dirty];
    dirty.clear();
    const marker = markerDirty;
    markerDirty = false;
    try {
      if (parts.length) await writeMirror(parts);
    } catch (e) {
      noteError({ source: 'mirror', message: messageOf(e) });
    }
    try {
      if (marker) await writeMarker();
    } catch (e) {
      noteError({ source: 'mirror', message: messageOf(e) });
    }
    const whole = matchAll;
    matchAll = false;
    const ids = new Set<string>();
    // One being answered waits, unless it was deleted meanwhile: it leaves the copy at once
    for (const id of pending) if (all || !answering.has(id) || !(await db().conversations.get(id))) ids.add(id);
    // Taken out before writing: a change made meanwhile is written next time
    for (const id of ids) pending.delete(id);
    try {
      if (whole || ids.size) await writeConversationCopy(ids);
      if (ids.size) keepPending();
    } catch (e) {
      for (const id of ids) pending.add(id);
      matchAll ||= whole;
      noteError({ source: 'mirror', message: messageOf(e) });
    }
  });
  return writing;
}

/** Writes what is waiting to be written now (before a reload) */
export const flushStoredData = () => (timer === undefined && !pending.size ? writing : flush(true));

/** How many conversations are stored, and how many of them have a copy (Settings), once what waits is written */
export async function conversationCoverage(): Promise<{ total: number; copied: number }> {
  await flushStoredData();
  return { total: (await storedCounts()).conversations, copied: copiedConversations().ids.length };
}

/** Everything once the data is loaded: at start, and after a backup is imported */
function writeAll() {
  for (const p of ALL_PARTS) dirty.add(p);
  markerDirty = true;
  matchAll = true;
  return flush();
}
registerDataLoader(writeAll, { later: true });
registerDataLoader(leaveMarks, { later: true });

/**
 * Puts the copy back into the database, then reloads, so every setting
 * and list takes it up; the notice then tells what came back
 */
export async function restoreCopy() {
  const restored: Restored = { ...(await restoreMirror()), conversations: (await restoreConversationCopy()).conversations };
  const lost = loss.value;
  if (lost) writeStored('lost', { ...lost, restored } satisfies Loss);
  location.reload();
}

/** The notice is closed (the copy declined, or what was restored seen): the copy follows the data again */
export function closeLoss() {
  try {
    writeStored('lost', null);
  } catch {
    /* no storage: nothing kept */
  }
  loss.value = null;
  void writeAll();
}

/**
 * The browser deleted the site's data while the app was open (schema.ts: it closed the database): when, for the
 * diagnostics, and nothing more is written from what this page still holds
 */
export function noteCleared() {
  stopped = true;
  clearTimeout(timer);
  try {
    writeStored('cleared', { at: Date.now() } satisfies Cleared);
  } catch {
    /* localStorage not available */
  }
}

/** All data is being deleted: no copy, no marker, and nothing written again before the reload */
export async function forgetStoredData() {
  stopped = true;
  clearTimeout(timer);
  // A write under way would put back what is removed here
  await writing;
  clearMirror();
  pending.clear();
  keepPending();
  clearConversationCopy();
  await removeMarks();
}

/**
 * For the diagnostics: the copy (counts and size), the marker, when the database was made anew or deleted while open,
 * and the logs: losses found, starts, and what happened to the database
 */
export function storedDataInfo(): {
  copy: MirrorSummary | null;
  marker: Marker | null;
  created: Created | null;
  cleared: Cleared | null;
  loss: Loss | null;
  losses: LossRecord[];
  starts: Start[];
  events: DbEvent[];
} {
  const name = databaseName();
  const parsed = <T>(log: Parameters<typeof readLog>[1], of: (v: unknown) => T | null) => readLog(name, log).flatMap((v) => of(v) ?? []);
  return {
    copy: mirrorSummary(),
    marker: markerOf(readStored('marker')),
    created: createdOf(readStored('created')),
    cleared: clearedOf(readStored('cleared')),
    loss: loss.value,
    losses: parsed('losses', lossRecordOf),
    starts: parsed('starts', startOf),
    events: parsed('events', dbEventOf)
  };
}
