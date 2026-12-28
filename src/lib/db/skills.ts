// Skill storage with its files: a skill's record (skills) and its files (skillFiles: bytes at paths inside the skill's
// folder). A file's bytes are read only when they are needed.
import { db, type Skill, type SkillFileRecord } from './schema';
import { inMemory, typedBytes } from './bytes';
import type { DataTable } from './data-tables';
import { cleanSkillPath, MAX_SKILL_FILE_BYTES, skillFilesProblem, type SkillFile } from '../skills/files';
import { baseName, pathKey } from '../paths';
import { TranslatedError } from '../i18n';
import { isRecord } from '../parse';

/** A stored file of a skill, as lists show it */
export interface SkillFileEntry extends SkillFile {
  id: string;
}

/** A file a skill is saved with: one it has (by id, maybe at a new path), or new bytes */
export type SkillFileWrite = { id: string; path: string } | { path: string; mime: string; data: Blob };

/** Skills by name */
export const listSkills = (): Promise<Skill[]> => db().skills.orderBy('name').toArray();

const entryOf = (r: SkillFileRecord): SkillFileEntry => ({ id: r.id, path: r.path, mime: r.mime, bytes: r.bytes });

/** A skill's files, by path (their bytes stay unread) */
export async function listSkillFiles(skillId: string): Promise<SkillFileEntry[]> {
  const rows = await db().skillFiles.where('skillId').equals(skillId).toArray();
  return rows.map(entryOf).sort((a, b) => a.path.localeCompare(b.path));
}

/** A stored file's bytes, typed by its type; undefined when there is no such file */
export async function readSkillFileData(id: string): Promise<Blob | undefined> {
  const r = await db().skillFiles.get(id);
  return r && typedBytes(await inMemory(r.data), r.mime);
}

/**
 * Save a skill; with files, they become its files (the ones it had and the list leaves out are deleted), all in one
 * transaction. Throws when the files cannot be one skill's (lib/skills/files.ts)
 */
export async function putSkill(s: Skill, files?: SkillFileWrite[]): Promise<void> {
  if (!files) {
    await db().skills.put(s);
    return;
  }
  const had = new Map((await db().skillFiles.where('skillId').equals(s.id).toArray()).map((r) => [r.id, r]));
  const next: SkillFileRecord[] = [];
  // Only new and moved files are written: a file kept where it was stays as stored
  const changed: SkillFileRecord[] = [];
  for (const f of files) {
    const path = cleanSkillPath(f.path);
    if ('id' in f) {
      const old = had.get(f.id);
      if (!old) continue;
      if (old.path === path) next.push(old);
      else changed.push({ ...old, path, data: await inMemory(old.data) });
    } else changed.push({ id: crypto.randomUUID(), skillId: s.id, path, mime: f.mime, bytes: f.data.size, data: await inMemory(f.data) });
  }
  next.push(...changed);
  const problem = skillFilesProblem(next);
  if (problem) throw new TranslatedError(() => skillFilesProblem(next) ?? problem);
  const keep = new Set(next.map((r) => r.id));
  const gone = [...had.keys()].filter((id) => !keep.has(id));
  await db().transaction('rw', db().skills, db().skillFiles, async () => {
    await db().skills.put(s);
    if (gone.length) await db().skillFiles.bulkDelete(gone);
    if (changed.length) await db().skillFiles.bulkPut(changed);
  });
}

/** Delete a skill and its files */
export async function deleteSkill(id: string): Promise<void> {
  await db().transaction('rw', db().skills, db().skillFiles, async () => {
    await db().skillFiles.where('skillId').equals(id).delete();
    await db().skills.delete(id);
  });
}

// ---- Backups ----
export interface ExportedSkillFile {
  id: string;
  skillId: string;
  path: string;
  mime: string;
  /** The bytes (in a backup file: an entry of its zip) */
  data: Blob;
}

async function* exportSkillFiles(): AsyncGenerator<ExportedSkillFile> {
  for (const id of await db().skillFiles.toCollection().primaryKeys()) {
    const r = await db().skillFiles.get(id);
    if (!r) continue;
    // A File, so the zip entry it becomes is named with its extension
    yield { id: r.id, skillId: r.skillId, path: r.path, mime: r.mime, data: new File([r.data], baseName(r.path), { type: r.mime }) };
  }
}

/** Add files whose skill is here and that it does not have yet (by id or by path), as long as the skill's limits allow */
async function importSkillFiles(list: ExportedSkillFile[]): Promise<number> {
  let n = 0;
  const bySkill = new Map<string, ExportedSkillFile[]>();
  for (const f of list) bySkill.set(f.skillId, [...(bySkill.get(f.skillId) ?? []), f]);
  for (const [skillId, files] of bySkill) {
    if (!(await db().skills.get(skillId))) continue;
    const have: { path: string; bytes: number }[] = await listSkillFiles(skillId);
    const rows: SkillFileRecord[] = [];
    for (const f of files) {
      if (await db().skillFiles.get(f.id)) continue;
      const next = [...have, { path: f.path, bytes: f.data.size }];
      if (have.some((h) => pathKey(h.path) === pathKey(f.path)) || skillFilesProblem(next)) continue;
      have.push({ path: f.path, bytes: f.data.size });
      rows.push({ id: f.id, skillId, path: f.path, mime: f.mime, bytes: f.data.size, data: await inMemory(f.data) });
    }
    await db().skillFiles.bulkPut(rows);
    n += rows.length;
  }
  return n;
}

const cleanPath = (raw: string): string | undefined => {
  try {
    return cleanSkillPath(raw);
  } catch {
    return undefined;
  }
};

export const skillFilesTable: DataTable<ExportedSkillFile> = {
  key: 'skillFiles',
  exportRows: () => exportSkillFiles(),
  clean: (raw, { files }) =>
    (Array.isArray(raw) ? raw : []).flatMap((f: unknown): ExportedSkillFile[] => {
      if (!isRecord(f) || typeof f.id !== 'string' || typeof f.skillId !== 'string' || typeof f.path !== 'string' || typeof f.mime !== 'string' || !isRecord(f.data) || typeof f.data.file !== 'string') return [];
      const path = cleanPath(f.path);
      const data = files.get(f.data.file);
      return path && data && data.size <= MAX_SKILL_FILE_BYTES ? [{ id: f.id, skillId: f.skillId, path, mime: f.mime.slice(0, 100), data }] : [];
    }),
  importRows: (rows) => importSkillFiles(rows)
};
