// A second copy, in localStorage, of what is costly to make again and small to keep: skills (their SKILL.md and text
// files), settings and saved prompts; and a marker of how much was stored. Browsers clear a site's IndexedDB without
// telling it (Chrome when space runs low, which leaves localStorage; a damaged database, recreated empty), and the
// marker then tells the app that the database it finds empty held data, and the copy brings those back.
// The copy holds the rows as the database stores them: with a passphrase, encrypted, with the data key wrapped by the
// passphrase as the database keeps it. Never an API key (the key vault keeps those), never a conversation or a file.
import { fromBase64, toBase64 } from '../base64';
import type { DataKey } from '../crypto/data';
import { isTextMime } from '../paths';
import { openStored } from './bytes';
import * as repo from './repo';
import { db, databaseName, type SavedPrompt, type SettingRecord, type Skill, type SkillFileRecord } from './schema';
import { DATA_KEY_SETTING, openValue, unseal } from './sealed';
import { putSkill } from './skills';

export type MirrorPart = 'settings' | 'prompts' | 'skills';

/** The part of the copy each table's rows go into */
export const MIRRORED_TABLES: Readonly<Record<string, MirrorPart>> = { settings: 'settings', prompts: 'prompts', skills: 'skills', skillFiles: 'skills' };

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
  prompts: number;
}

/** How much was stored, and when it last changed */
export interface Marker extends Counts {
  at: number;
}

/** A file of a skill not in the copy: not text, or among the largest when the copy was over its limit */
export type LeftOut =
  | { skillId: string; file: string; why: 'binary' | 'size' }
  /** A whole skill (its name is stored plain, with a passphrase too) */
  | { skillId: string; name: string; why: 'size' };

interface SettingsCopy {
  /** The data key wrapped with the passphrase (with one): what the rows' encrypted fields open with */
  dataKey?: unknown;
  rows: SettingRecord[];
}
interface PromptsCopy {
  rows: SavedPrompt[];
}
interface SkillsCopy {
  skills: Skill[];
  files: SkillFileRecord[];
  left: LeftOut[];
}

const keyOf = (what: string) => `${databaseName()}:${what}`;
const partKey = (part: MirrorPart) => keyOf(`mirror:${part}`);

/** localStorage, or null where the browser has none or refuses it */
function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A value read back, or null when it is not there or cannot be read */
export function readStored<T>(what: string): T | null {
  try {
    const s = storage()?.getItem(keyOf(what));
    return s ? (JSON.parse(s) as T) : null;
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

// ---- Rows as JSON: bytes (encrypted fields, file contents) as base64 ----
async function pack(v: unknown): Promise<unknown> {
  if (v instanceof Uint8Array) return { $bytes: toBase64(v) };
  if (v instanceof Blob) return { $blob: toBase64(await v.arrayBuffer()), type: v.type };
  if (Array.isArray(v)) return Promise.all(v.map(pack));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = await pack(x);
    return out;
  }
  return v;
}

function unpack(v: unknown): any {
  if (Array.isArray(v)) return v.map(unpack);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.$bytes === 'string') return fromBase64(o.$bytes);
    if (typeof o.$blob === 'string') return new Blob([fromBase64(o.$blob)], { type: String(o.type ?? '') });
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, unpack(x)]));
  }
  return v;
}

const packed = async (v: unknown) => JSON.stringify(await pack(v));

// ---- Writing the copy ----
async function settingsCopy(): Promise<string> {
  const rows = await db().settings.toArray();
  const wrapped = (rows.find((r) => r.key === DATA_KEY_SETTING)?.value as { wrapped?: unknown } | null | undefined)?.wrapped;
  return packed({ ...(wrapped ? { dataKey: wrapped } : {}), rows: rows.filter((r) => copiedSetting(r.key)) } satisfies SettingsCopy);
}

const promptsCopy = async (): Promise<string> => packed({ rows: await db().prompts.toArray() } satisfies PromptsCopy);

/**
 * The skills and their text files, in at most `room` characters: the largest files are left out first, then the
 * largest skills. Reading a file's type needs the data key with a passphrase (DataLockedError while locked)
 */
async function skillsCopy(room: number): Promise<string> {
  const skills = await Promise.all((await db().skills.toArray()).map(async (s) => ({ id: s.id, name: s.name, json: await packed(s) })));
  const files: { skillId: string; id: string; json: string }[] = [];
  const left: LeftOut[] = [];
  for (const row of await db().skillFiles.toArray()) {
    const { mime, bytes } = await unseal(row);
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
 * when a part cannot be read (DataLockedError while locked) or stored (localStorage full)
 */
export async function writeMirror(parts: Iterable<MirrorPart>) {
  const s = storage();
  if (!s) throw new Error('localStorage is not available');
  const want = new Set(parts);
  const next: Partial<Record<MirrorPart, string>> = {};
  if (want.has('settings')) next.settings = await settingsCopy();
  if (want.has('prompts')) next.prompts = await promptsCopy();
  const size = (p: MirrorPart) => next[p]?.length ?? s.getItem(partKey(p))?.length ?? 0;
  if (want.has('skills')) next.skills = await skillsCopy(MIRROR_LIMIT - size('settings') - size('prompts'));
  for (const [part, text] of Object.entries(next)) {
    // Unchanged: not written again (a write holds the page up while the browser takes it)
    if (s.getItem(partKey(part as MirrorPart)) !== text) s.setItem(partKey(part as MirrorPart), text);
  }
}

/** Removes the copy, the marker and what was recorded about the database (deleting all data) */
export function clearMirror() {
  const s = storage();
  for (const part of ['settings', 'prompts', 'skills'] as const) s?.removeItem(partKey(part));
  for (const what of ['marker', 'lost', 'created']) s?.removeItem(keyOf(what));
}

// ---- The marker ----
/** Rows stored now (counted, nothing read: a file by its current content's key, as a node does not show whether it is a folder) */
export async function storedCounts(): Promise<Counts> {
  const d = db();
  const [conversations, messages, skills, contents, prompts] = await Promise.all([d.conversations.count(), d.messages.count(), d.skills.count(), d.fileData.toCollection().primaryKeys(), d.prompts.count()]);
  const files = contents.filter((k) => String(k).endsWith(':current')).length;
  return { conversations, messages, skills, files, prompts };
}

export const countsTotal = (c: Counts) => c.conversations + c.messages + c.skills + c.files + c.prompts;

export async function writeMarker() {
  writeStored('marker', { ...(await storedCounts()), at: Date.now() } satisfies Marker);
}

// ---- What the copy holds ----
function readPart<T>(part: MirrorPart): T | null {
  try {
    const s = storage()?.getItem(partKey(part));
    return s ? (unpack(JSON.parse(s)) as T) : null;
  } catch {
    return null;
  }
}

export interface MirrorSummary {
  skills: number;
  files: number;
  left: number;
  prompts: number;
  settings: number;
  /** Encrypted with a passphrase: opening it needs that passphrase */
  sealed: boolean;
  /** Characters it takes in localStorage */
  size: number;
}

/** What the copy holds (counts only), or null when there is none */
export function mirrorSummary(): MirrorSummary | null {
  const s = storage();
  const raw = (['settings', 'prompts', 'skills'] as const).map((p) => s?.getItem(partKey(p)) ?? null);
  if (raw.every((r) => r === null)) return null;
  const settings = readPart<SettingsCopy>('settings');
  const skills = readPart<SkillsCopy>('skills');
  return {
    skills: skills?.skills.length ?? 0,
    files: skills?.files.length ?? 0,
    left: skills?.left.length ?? 0,
    prompts: readPart<PromptsCopy>('prompts')?.rows.length ?? 0,
    settings: settings?.rows.length ?? 0,
    sealed: !!settings?.dataKey,
    size: raw.reduce((n, r) => n + (r?.length ?? 0), 0)
  };
}

// ---- Bringing it back ----
export interface RestoreResult {
  skills: number;
  prompts: number;
  settings: number;
  /** Per skill restored without some of its files, its name and how many */
  partial: { name: string; files: number }[];
  /** Skills not restored: a skill of the same name is there, or it was over the copy's limit */
  skipped: string[];
}

/**
 * Writes the copy back into the database, each row stored as the database stores rows now (encrypted with the data
 * key in use, or plain). An encrypted copy opens with its own data key: openKey unwraps it (the key vault, with the
 * passphrase it was wrapped with). A skill whose name is taken is skipped
 */
export async function restoreMirror(openKey: (wrapped: unknown) => Promise<DataKey>): Promise<RestoreResult> {
  const settings = readPart<SettingsCopy>('settings');
  const prompts = readPart<PromptsCopy>('prompts');
  const skills = readPart<SkillsCopy>('skills');
  const key = settings?.dataKey ? await openKey(settings.dataKey) : null;
  const out: RestoreResult = { skills: 0, prompts: 0, settings: 0, partial: [], skipped: [] };

  for (const row of settings?.rows ?? []) {
    if (!copiedSetting(row.key)) continue;
    await repo.putSetting(row.key, await openValue(row, key));
    out.settings++;
  }
  for (const row of prompts?.rows ?? []) {
    await repo.putPrompt(await unseal(row, key));
    out.prompts++;
  }
  const left = skills?.left ?? [];
  for (const row of skills?.skills ?? []) {
    const skill = await unseal(row, key);
    if (await db().skills.where('name').equals(skill.name).count()) {
      out.skipped.push(skill.name);
      continue;
    }
    const files = await Promise.all(
      (skills?.files ?? [])
        .filter((f) => f.skillId === row.id)
        .map(async (f) => {
          const file = await unseal(f, key);
          return { path: file.path, mime: file.mime, data: await openStored(file.data, file.mime, key) };
        })
    );
    try {
      await putSkill(skill, files);
    } catch {
      out.skipped.push(skill.name);
      continue;
    }
    out.skills++;
    const missing = left.filter((l) => l.skillId === row.id && 'file' in l).length;
    if (missing) out.partial.push({ name: skill.name, files: missing });
  }
  for (const l of left) if ('name' in l) out.skipped.push(l.name);
  return out;
}

/**
 * Whether the database did not exist (a first start, or the browser deleted it), and what Chrome tells about data
 * it lost (non-standard: IDBVersionChangeEvent.dataLoss, "total" after it recreated a damaged database). Opens it
 * without creating it: creating it is left to Dexie, with its schema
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
      const { dataLoss, dataLossMessage } = e as IDBVersionChangeEvent & { dataLoss?: string; dataLossMessage?: string };
      out = { anew: true, ...(dataLoss && dataLoss !== 'none' ? { dataLoss, message: String(dataLossMessage ?? '').slice(0, 300) } : {}) };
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
