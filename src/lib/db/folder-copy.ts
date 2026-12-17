// A copy of the app's data in the folder the user picked for the files (Settings → Files), or backs them up to
// (folder-backup.ts), so that everything comes back when the browser deletes the site's data: every table but the
// models' list (fetched again) and the fetch log (a log of what went out, not data to bring back), with the files'
// contents but the thumbnails (drawn again), as the database stores the rows (with a passphrase, encrypted, with the
// data key wrapped by the passphrase as the database keeps it). Never an API key: the key vault keeps those.
// The rows are grouped into files, so that a change writes only its group again: a conversation with its messages, a
// skill with its files, a content kept in the database, a file's versions, a content a version keeps, a month of the
// usage log, the files' records, the files in the trash, the settings.
// One database writes it: app.json names it, and another one stops writing there once it finds itself not named.
import type { DataKey } from '../crypto/data';
import { BACKUP_SETTING, FOLDER_SETTING } from './file-store';
import * as repo from './repo';
import { pack, unpack } from './row-json';
import { db } from './schema';
import { isOneOf, isRecord } from '../parse';
import { currentDataKey, DATA_KEY_SETTING } from './sealed';

/** The folder of the copy, in the picked folder (a dot folder: the Files tab does not list it, a model cannot reach it) */
export const COPY_DIR = '.nobackend-llm-client';
/** In the copy's folder of a backup folder: what the backup wrote of the files (folder-backup.ts); no group of the copy */
export const BACKUP_LIST = 'backup.json';
const FORMAT = 'nobackend-llm-client/folder-copy';
/** Raise when what the copy holds changes: a copy of another version is written again whole */
const VERSION = 2;
/** The setting naming this database as the copy's writer; of this browser only (`here:`), so neither copied nor backed up */
const WRITER_SETTING = 'here:copyWriter';

const TABLES = ['conversations', 'messages', 'skills', 'skillFiles', 'settings', 'nodes', 'fileData', 'versions', 'versionData', 'trash', 'usage'] as const;
type CopyTable = (typeof TABLES)[number];
/** A row as the database stores it (encrypted, with a passphrase): put back as it is, so only its key is checked */
type StoredRow = Record<string, unknown>;

/** What app.json says */
export interface CopyInfo {
  writer: string;
  /** When it was last written */
  at: number;
}

const month = (at: number) => new Date(at).toISOString().slice(0, 7);
/** Settings of this browser only: the picked folder's handle (not JSON), the writer */
const copiedSetting = (key: string) => !key.startsWith('here:');

/** The group a row (as the database stores it) is kept in, or null when it is not copied */
export function groupOf(table: string, row: object): string | null {
  const field = (k: string) => String(isRecord(row) ? row[k] : undefined);
  switch (table) {
    case 'conversations':
      return `conversations/${field('id')}`;
    case 'messages':
      return `conversations/${field('conversationId')}`;
    case 'skills':
      return `skills/${field('id')}`;
    case 'skillFiles':
      return `skills/${field('skillId')}`;
    case 'settings':
      return copiedSetting(field('key')) ? 'settings' : null;
    case 'nodes':
      return 'files';
    case 'trash':
      return 'trash';
    case 'fileData':
      return field('id').endsWith(':thumb') ? null : `contents/${field('id')}`;
    case 'versions':
      return `versions/${field('fileId')}`;
    case 'versionData':
      return `kept/${field('id')}`;
    case 'usage':
      return `usage/${month(Number(isRecord(row) ? row.at : undefined))}`;
    default:
      return null;
  }
}

/** A group's rows by table, as the database stores them now */
async function rowsOf(group: string): Promise<Record<string, object[]>> {
  const d = db();
  const [kind = '', id = ''] = group.split(/\/(.*)/s);
  const one = <T>(row: T | undefined) => (row ? [row] : []);
  switch (kind) {
    case 'conversations':
      return { conversations: one(await d.conversations.get(id)), messages: await d.messages.where('conversationId').equals(id).toArray() };
    case 'skills':
      return { skills: one(await d.skills.get(id)), skillFiles: await d.skillFiles.where('skillId').equals(id).toArray() };
    case 'settings':
      return { settings: (await d.settings.toArray()).filter((r) => copiedSetting(r.key)) };
    case 'files':
      return { nodes: await d.nodes.toArray() };
    case 'trash':
      return { trash: await d.trash.toArray() };
    case 'contents':
      return { fileData: one(await d.fileData.get(id)) };
    case 'versions':
      return { versions: await d.versions.where('fileId').equals(id).toArray() };
    case 'kept':
      return { versionData: one(await d.versionData.get(id)) };
    case 'usage': {
      // A month as YYYY-MM, which Date reads as its first moment in UTC
      const from = new Date(id);
      const to = new Date(from);
      to.setUTCMonth(from.getUTCMonth() + 1);
      return { usage: await d.usage.where('at').between(from.getTime(), to.getTime()).toArray() };
    }
    default:
      return {};
  }
}

/** Every group the database holds now */
async function allGroups(): Promise<Set<string>> {
  const d = db();
  const out = new Set(['settings', 'files', 'trash']);
  for (const id of await d.conversations.toCollection().primaryKeys()) out.add(`conversations/${id}`);
  for (const id of await d.messages.orderBy('conversationId').uniqueKeys()) out.add(`conversations/${id}`);
  for (const id of await d.skills.toCollection().primaryKeys()) out.add(`skills/${id}`);
  for (const id of await d.fileData.toCollection().primaryKeys()) if (!String(id).endsWith(':thumb')) out.add(`contents/${id}`);
  for (const id of await d.versions.orderBy('fileId').uniqueKeys()) out.add(`versions/${id}`);
  for (const id of await d.versionData.toCollection().primaryKeys()) out.add(`kept/${id}`);
  for (const at of await d.usage.orderBy('at').uniqueKeys()) out.add(`usage/${month(Number(at))}`);
  return out;
}

// ---- The folder ----
const fileOf = (group: string) => `${group.replaceAll(':', '.')}.json`;

async function dirAt(root: FileSystemDirectoryHandle, parts: string[], create: boolean): Promise<FileSystemDirectoryHandle | null> {
  let dir = root;
  for (const p of parts) {
    try {
      dir = await dir.getDirectoryHandle(p, { create });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') return null;
      throw e;
    }
  }
  return dir;
}

export async function readText(root: FileSystemDirectoryHandle, path: string): Promise<string | null> {
  const parts = path.split('/');
  const name = parts.pop();
  const dir = await dirAt(root, parts, false);
  if (!dir || !name) return null;
  try {
    return await (await (await dir.getFileHandle(name)).getFile()).text();
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotFoundError') return null;
    throw e;
  }
}

/** Writes a file (null removes it), whole or not at all: the browser keeps the write apart until it is closed */
export async function writeText(root: FileSystemDirectoryHandle, path: string, text: string | null) {
  const parts = path.split('/');
  const name = parts.pop();
  const dir = await dirAt(root, parts, text !== null);
  if (!dir || !name) return;
  if (text === null) {
    await dir.removeEntry(name).catch((e: unknown) => {
      if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e;
    });
    return;
  }
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  try {
    await w.write(text);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
}

/** The copy's files under it, by path from it */
async function listCopy(root: FileSystemDirectoryHandle): Promise<string[]> {
  const top = await dirAt(root, [COPY_DIR], false);
  const out: string[] = [];
  const walk = async (dir: FileSystemDirectoryHandle, at: string) => {
    for await (const h of dir.values()) {
      if (h.kind === 'directory') await walk(h, `${at}${h.name}/`);
      else if (h.name.endsWith('.json') && !['app.json', BACKUP_LIST].includes(`${at}${h.name}`)) out.push(`${at}${h.name}`);
    }
  };
  if (top) await walk(top, '');
  return out;
}

/** What app.json says, or null when the folder holds no copy (or one of another version, to be written again) */
export async function readCopyInfo(root: FileSystemDirectoryHandle): Promise<CopyInfo | null> {
  try {
    const o: unknown = JSON.parse((await readText(root, `${COPY_DIR}/app.json`)) ?? 'null');
    return isRecord(o) && o.format === FORMAT && o.version === VERSION && typeof o.writer === 'string' ? { writer: o.writer, at: Number(o.at) || 0 } : null;
  } catch {
    return null;
  }
}

/** Whether this database wrote the copy the folder holds */
export async function ownsCopy(root: FileSystemDirectoryHandle): Promise<boolean> {
  return (await readCopyInfo(root))?.writer === (await writerId());
}

/** This database's name as the copy's writer, made the first time it is asked for */
async function writerId(): Promise<string> {
  const had = (await db().settings.get(WRITER_SETTING))?.value;
  if (typeof had === 'string') return had;
  const id = crypto.randomUUID();
  await db().settings.put({ key: WRITER_SETTING, value: id });
  return id;
}

/**
 * Writes the given groups of the copy again from the database ('all': every group, and removes the files of groups
 * gone). A copy this database is not the writer of is left as it is ('other'), unless taking it over; a missing one is
 * written whole. Returns when it was written
 */
export async function writeCopy(root: FileSystemDirectoryHandle, groups: Iterable<string> | 'all', takeOver = false): Promise<{ at: number } | 'other'> {
  const writer = await writerId();
  const info = await readCopyInfo(root);
  if (info && info.writer !== writer && !takeOver) return 'other';
  const whole = groups === 'all' || !info || info.writer !== writer;
  const want = whole ? await allGroups() : new Set(groups);
  for (const group of want) {
    const rows = await rowsOf(group);
    const empty = Object.values(rows).every((r) => !r.length);
    await writeText(root, `${COPY_DIR}/${fileOf(group)}`, empty ? null : JSON.stringify({ rows: await pack(rows) }));
  }
  if (whole) {
    const kept = new Set([...want].map(fileOf));
    for (const path of await listCopy(root)) if (!kept.has(path)) await writeText(root, `${COPY_DIR}/${path}`, null);
  }
  const at = Date.now();
  await writeText(root, `${COPY_DIR}/app.json`, JSON.stringify({ format: FORMAT, version: VERSION, writer, at }));
  return { at };
}

/**
 * A copy read from a folder: its rows by table, the data key they are encrypted with, wrapped (none: plain), and
 * whether a backup wrote it (its rows then hold the files' contents, as the database kept them)
 */
export interface Copy {
  info: CopyInfo;
  rows: Partial<Record<CopyTable, StoredRow[]>>;
  wrapped: unknown;
  backup: boolean;
}

/** Reads the copy the folder holds (null: none) */
export async function readCopy(root: FileSystemDirectoryHandle, onProgress?: (done: number, total: number) => void): Promise<Copy | null> {
  const info = await readCopyInfo(root);
  if (!info) return null;
  const rows: Copy['rows'] = {};
  const paths = await listCopy(root);
  let done = 0;
  for (const path of paths) {
    const file: unknown = JSON.parse((await readText(root, `${COPY_DIR}/${path}`)) ?? '{}');
    const part = unpack(isRecord(file) ? file.rows : undefined);
    if (isRecord(part)) {
      for (const [t, list] of Object.entries(part)) {
        if (!isOneOf(TABLES, t) || !Array.isArray(list)) continue;
        const keyField = t === 'settings' ? 'key' : 'id';
        (rows[t] ??= []).push(...list.filter(isRecord).filter((r) => typeof r[keyField] === 'string'));
      }
    }
    onProgress?.(++done, paths.length);
  }
  const key = rows.settings?.find((r) => r.key === DATA_KEY_SETTING)?.value;
  const backup = (await readText(root, `${COPY_DIR}/${BACKUP_LIST}`)) !== null;
  return { info, rows, wrapped: isRecord(key) ? (key.wrapped ?? null) : null, backup };
}

/**
 * Puts a copy in place of what the database holds (but the models' list), each row stored as the database stores rows
 * now: opened with `from`, the copy's data key, and encrypted with the data key in use, or plain. Then the folder it
 * came from is the files' place, or the backup folder (as of the copy's last backup), and this database writes its
 * copy from now on
 */
export async function restoreCopy(root: FileSystemDirectoryHandle, copy: Copy, from: DataKey | null, place: 'files' | 'backup', onProgress?: (done: number, total: number) => void) {
  const d = db();
  const tables = TABLES.map((t) => d.table(t));
  const dataKey = await d.settings.get(DATA_KEY_SETTING);
  await d.transaction('rw', tables, async () => {
    for (const t of tables) await t.clear();
    for (const [t, rows] of Object.entries(copy.rows)) await d.table(t).bulkPut(t === 'settings' ? rows.filter((r) => r.key !== DATA_KEY_SETTING) : rows);
    if (dataKey) await d.settings.put(dataKey);
    await d.settings.put(place === 'files' ? { key: FOLDER_SETTING, value: root } : { key: BACKUP_SETTING, value: { folder: root, at: copy.info.at } });
  });
  const to = currentDataKey();
  if (from !== to) await repo.resealAll(from, to, onProgress);
  await writeCopy(root, 'all', true);
}

/** Removes the copy from the folder (all data is being deleted) */
export async function removeCopy(root: FileSystemDirectoryHandle) {
  await root.removeEntry(COPY_DIR, { recursive: true }).catch((e: unknown) => {
    if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e;
  });
}
