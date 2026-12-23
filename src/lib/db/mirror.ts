// A second copy, in localStorage, of what is costly to make again and small to keep: skills (their SKILL.md and text
// files) and settings; and a marker of how much was stored. Browsers clear a site's IndexedDB without
// telling it (Chrome has, for reasons not known, and left localStorage; a damaged database is recreated empty), and the
// marker then tells the app that the database it finds empty held data, and the copy brings those back.
// The copy holds the rows as the database stores them. Never an API key (the key vault keeps those), never a
// conversation (conversation-copy.ts) or a file.
import { isTextMime } from '../paths';
import { db, databaseName, type SettingRecord, type SkillFileRecord } from './schema';
import { putSkill } from './skills';
import { cleanSkill } from './export';
import { pack, unpack } from './row-json';
import { fieldsOf, finiteOf, listOf, stringOf, stringsOf } from '../parse';
import { noteDbEvent, upgradeOf } from './db-log';

export type MirrorPart = 'settings' | 'skills';

/** The part of the copy each table's rows go into */
export const MIRRORED_TABLES: Readonly<Record<string, MirrorPart>> = { settings: 'settings', skills: 'skills', skillFiles: 'skills' };

/** What the copy may take in localStorage, its parts together (characters) */
export const MIRROR_LIMIT = 1_000_000;

/** Settings that are copied: the core settings, features' settings and screen preferences; not caches or the background picture */
const copiedSetting = (key: string) => key === 'settings' || key.startsWith('settings:') || key.startsWith('ui:');

/** Rows counted by the marker */
export interface Counts {
  conversations: number;
  messages: number;
  skills: number;
  files: number;
}

/** Counts as stored: null unless each is a number */
export function countsOf(v: unknown): Counts | null {
  const f = fieldsOf(v);
  const [conversations, messages, skills, files] = [f.conversations, f.messages, f.skills, f.files].map(finiteOf);
  return conversations === undefined || messages === undefined || skills === undefined || files === undefined ? null : { conversations, messages, skills, files };
}

/** How much was stored, and when it last changed */
export interface Marker extends Counts {
  at: number;
}

/** A marker as stored: null unless it has its counts and time */
export function markerOf(v: unknown): Marker | null {
  const counts = countsOf(v);
  const at = finiteOf(fieldsOf(v).at);
  return counts && at !== undefined ? { ...counts, at } : null;
}

/** A file of a skill not in the copy: not text, or among the largest when the copy was over its limit */
export type LeftOut =
  | { skillId: string; file: string; why: 'binary' | 'size' }
  /** A whole skill */
  | { skillId: string; name: string; why: 'size' };

interface SettingsCopy {
  rows: SettingRecord[];
}
interface SkillsCopy {
  /** Each skill as stored, parsed when it is restored (cleanSkill), as a backup's are */
  skills: { id: string; row: unknown }[];
  files: SkillFileRecord[];
  left: LeftOut[];
}

const keyOf = (what: string) => `${databaseName()}:${what}`;
const partKey = (part: MirrorPart) => keyOf(`mirror:${part}`);

/** localStorage, or null where the browser has none or refuses it */
export function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A value read back, or null when it is not there or cannot be read */
export function readStored(what: string): unknown {
  try {
    const s = storage()?.getItem(keyOf(what));
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

/** Stores a value (null removes it); throws when the browser refuses it (full, or no storage) */
export function writeStored(what: string, value: unknown) {
  const s = storage();
  if (!s) throw new Error('localStorage is not available');
  if (value === null) s.removeItem(keyOf(what));
  else s.setItem(keyOf(what), JSON.stringify(value));
}

/** What the copy takes in localStorage now (characters) */
export const mirrorSize = (): number => (['settings', 'skills'] as const).reduce((n, p) => n + (storage()?.getItem(partKey(p))?.length ?? 0), 0);

const packed = async (v: unknown) => JSON.stringify(await pack(v));

// ---- Writing the copy ----
async function settingsCopy(): Promise<string> {
  const rows = await db().settings.toArray();
  return packed({ rows: rows.filter((r) => copiedSetting(r.key)) });
}

/** The skills and their text files, in at most `room` characters: the largest files are left out first, then the largest skills */
async function skillsCopy(room: number): Promise<string> {
  const skills = await Promise.all((await db().skills.toArray()).map(async (s) => ({ id: s.id, name: s.name, json: await packed(s) })));
  const files: { skillId: string; id: string; json: string }[] = [];
  const left: LeftOut[] = [];
  for (const row of await db().skillFiles.toArray()) {
    const { mime, bytes } = row;
    if (!isTextMime(mime)) left.push({ skillId: row.skillId, file: row.id, why: 'binary' });
    // Its base64 alone would not fit: not read at all
    else if ((bytes * 4) / 3 > room) left.push({ skillId: row.skillId, file: row.id, why: 'size' });
    else files.push({ skillId: row.skillId, id: row.id, json: await packed(row) });
  }
  const join = () => `{"skills":[${skills.map((s) => s.json).join(',')}],"files":[${files.map((f) => f.json).join(',')}],"left":${JSON.stringify(left)}}`;
  let out = join();
  while (out.length > room && (files.length || skills.length)) {
    const largest = <T extends { json: string }>(list: T[]) => list.reduce((a, b) => (b.json.length > a.json.length ? b : a));
    if (files.length) {
      const f = largest(files);
      files.splice(files.indexOf(f), 1);
      left.push({ skillId: f.skillId, file: f.id, why: 'size' });
    } else {
      const s = largest(skills);
      skills.splice(skills.indexOf(s), 1);
      left.push({ skillId: s.id, name: s.name, why: 'size' });
    }
    out = join();
  }
  return out;
}

/**
 * Writes the given parts of the copy again from the database (the parts not given are kept as they are). Throws
 * when a part cannot be stored (localStorage full)
 */
export async function writeMirror(parts: Iterable<MirrorPart>) {
  const s = storage();
  if (!s) throw new Error('localStorage is not available');
  const want = new Set(parts);
  const next: Partial<Record<MirrorPart, string>> = {};
  if (want.has('settings')) next.settings = await settingsCopy();
  const size = (p: MirrorPart) => next[p]?.length ?? s.getItem(partKey(p))?.length ?? 0;
  if (want.has('skills')) next.skills = await skillsCopy(MIRROR_LIMIT - size('settings'));
  for (const part of ['settings', 'skills'] as const) {
    const text = next[part];
    // Unchanged: not written again (a write holds the page up while the browser takes it)
    if (text !== undefined && s.getItem(partKey(part)) !== text) s.setItem(partKey(part), text);
  }
}

/** Removes the copy, the marker and what was recorded about the database (deleting all data) */
export function clearMirror() {
  const s = storage();
  for (const part of ['settings', 'skills'] as const) s?.removeItem(partKey(part));
  for (const what of ['marker', 'lost', 'created']) s?.removeItem(keyOf(what));
}

// ---- The marker ----
/** Rows stored now (counted, nothing read: a file by its current content's key, as a node does not show whether it is a folder) */
export async function storedCounts(): Promise<Counts> {
  const d = db();
  const [conversations, messages, skills, contents] = await Promise.all([d.conversations.count(), d.messages.count(), d.skills.count(), d.fileData.toCollection().primaryKeys()]);
  const files = contents.filter((k) => String(k).endsWith(':current')).length;
  return { conversations, messages, skills, files };
}

export const countsTotal = (c: Counts) => c.conversations + c.messages + c.skills + c.files;

export async function writeMarker() {
  writeStored('marker', { ...(await storedCounts()), at: Date.now() } satisfies Marker);
}

// ---- What the copy holds ----
function readPart(part: MirrorPart): unknown {
  try {
    const s = storage()?.getItem(partKey(part));
    return s ? unpack(JSON.parse(s)) : null;
  } catch {
    return null;
  }
}

// The copy is read back from outside the database: each row is parsed as a stored row, and one that is not is left out

function settingRowOf(v: unknown): SettingRecord[] {
  const f = fieldsOf(v);
  const key = stringOf(f.key);
  return key === undefined ? [] : [{ key, value: f.value }];
}

function skillRowOf(v: unknown): { id: string; row: unknown }[] {
  const id = stringOf(fieldsOf(v).id);
  return id === undefined ? [] : [{ id, row: v }];
}

function skillFileRowOf(v: unknown): SkillFileRecord[] {
  const f = fieldsOf(v);
  const [id, skillId, path, mime] = [stringOf(f.id), stringOf(f.skillId), stringOf(f.path), stringOf(f.mime)];
  const data = f.data;
  return id === undefined || skillId === undefined || path === undefined || mime === undefined || !(data instanceof Blob) ? [] : [{ id, skillId, path, mime, bytes: data.size, data }];
}

function leftOutOf(v: unknown): LeftOut[] {
  const f = fieldsOf(v);
  const skillId = stringOf(f.skillId);
  if (skillId === undefined) return [];
  const [file, name] = [stringOf(f.file), stringOf(f.name)];
  if (file !== undefined && (f.why === 'binary' || f.why === 'size')) return [{ skillId, file, why: f.why }];
  return name !== undefined && f.why === 'size' ? [{ skillId, name, why: 'size' }] : [];
}

function settingsCopyOf(v: unknown): SettingsCopy {
  const f = fieldsOf(v);
  return { rows: listOf(f.rows).flatMap(settingRowOf) };
}

function skillsCopyOf(v: unknown): SkillsCopy {
  const f = fieldsOf(v);
  return { skills: listOf(f.skills).flatMap(skillRowOf), files: listOf(f.files).flatMap(skillFileRowOf), left: listOf(f.left).flatMap(leftOutOf) };
}

export interface MirrorSummary {
  skills: number;
  files: number;
  left: number;
  settings: number;
  /** Characters it takes in localStorage */
  size: number;
}

/** A summary as stored: null unless each count is a number */
export function mirrorSummaryOf(v: unknown): MirrorSummary | null {
  const f = fieldsOf(v);
  const [skills, files, left, settings, size] = [f.skills, f.files, f.left, f.settings, f.size].map(finiteOf);
  if (skills === undefined || files === undefined || left === undefined || settings === undefined || size === undefined) return null;
  return { skills, files, left, settings, size };
}

/** What the copy holds (counts only), or null when there is none */
export function mirrorSummary(): MirrorSummary | null {
  const s = storage();
  const raw = (['settings', 'skills'] as const).map((p) => s?.getItem(partKey(p)) ?? null);
  if (raw.every((r) => r === null)) return null;
  const settings = settingsCopyOf(readPart('settings'));
  const skills = skillsCopyOf(readPart('skills'));
  return {
    skills: skills.skills.length,
    files: skills.files.length,
    left: skills.left.length,
    settings: settings.rows.length,
    size: raw.reduce((n, r) => n + (r?.length ?? 0), 0)
  };
}

// ---- Bringing it back ----
export interface RestoreResult {
  skills: number;
  settings: number;
  /** Per skill restored without some of its files, its name and how many */
  partial: { name: string; files: number }[];
  /** Skills not restored: a skill of the same name is there, or it was over the copy's limit */
  skipped: string[];
}

/** A result as stored: null unless it has its counts */
export function restoreResultOf(v: unknown): RestoreResult | null {
  const f = fieldsOf(v);
  const skills = finiteOf(f.skills);
  const settings = finiteOf(f.settings);
  if (skills === undefined || settings === undefined) return null;
  const partial = listOf(f.partial).flatMap((x) => {
    const p = fieldsOf(x);
    const name = stringOf(p.name);
    const files = finiteOf(p.files);
    return name === undefined || files === undefined ? [] : [{ name, files }];
  });
  return { skills, settings, partial, skipped: stringsOf(f.skipped) };
}

/** Writes the copy back into the database. A skill whose name is taken is skipped */
export async function restoreMirror(): Promise<RestoreResult> {
  const settings = settingsCopyOf(readPart('settings'));
  const skills = skillsCopyOf(readPart('skills'));
  const out: RestoreResult = { skills: 0, settings: 0, partial: [], skipped: [] };

  for (const row of settings.rows) {
    if (!copiedSetting(row.key)) continue;
    await db().settings.put(row);
    out.settings++;
  }
  const left = skills.left;
  for (const { id, row } of skills.skills) {
    // The copy is read from outside the database: its rows are parsed, as a backup's are
    const skill = cleanSkill(row);
    if (!skill) continue;
    if (await db().skills.where('name').equals(skill.name).count()) {
      out.skipped.push(skill.name);
      continue;
    }
    const files = skills.files.filter((f) => f.skillId === id).map(({ path, mime, data }) => ({ path, mime, data }));
    try {
      await putSkill(skill, files);
    } catch {
      out.skipped.push(skill.name);
      continue;
    }
    out.skills++;
    const missing = left.filter((l) => l.skillId === id && 'file' in l).length;
    if (missing) out.partial.push({ name: skill.name, files: missing });
  }
  for (const l of left) if ('name' in l) out.skipped.push(l.name);
  return out;
}

/**
 * Whether the database did not exist (a first start, or the browser deleted it), and what Chrome tells about data
 * it lost (non-standard: IDBVersionChangeEvent.dataLoss, "total" after it recreated a damaged database). Opens it
 * without creating it: creating it is left to Dexie, with its schema. Looks in the site's default storage, wherever the
 * database is now (place.ts): what became of that storage is what it tells
 */
export function openedAnew(name = databaseName()): Promise<{ anew: boolean; dataLoss?: string; message?: string }> {
  return new Promise((resolve) => {
    let out: { anew: boolean; dataLoss?: string; message?: string } = { anew: false };
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(name);
    } catch {
      resolve(out);
      return;
    }
    req.onupgradeneeded = (e) => {
      const seen = upgradeOf(e);
      noteDbEvent(name, { ...seen, by: 'check' });
      out = { anew: true, ...(seen.dataLoss ? { dataLoss: seen.dataLoss, message: seen.message } : {}) };
      req.transaction?.abort();
    };
    req.onsuccess = () => {
      req.result.close();
      resolve(out);
    };
    req.onerror = (e) => {
      // The abort above: the database stays uncreated
      e.preventDefault();
      resolve(out);
    };
    req.onblocked = () => resolve(out);
  });
}
