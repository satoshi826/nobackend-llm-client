// Skill list, editing (with the skill's files), import/export, the skills attached to the next send, each skill's
// folder as file tools reach it (/skills/<name>/, given to the files feature), and what skills contribute to a reply
// (load_skill, and the catalog in the note sent with the user's message)
import { computed, signal } from '@preact/signals';
import * as repo from '../../lib/db/repo';
import { deleteSkill, listSkillFiles, listSkills, putSkill, readSkillFileData, type SkillFileEntry, type SkillFileWrite } from '../../lib/db/skills';
import { textBytes, type Skill } from '../../lib/db/schema';
import { serializeSkillMd, skillCatalog, skillMdFor, validateSkill, type SkillDraft } from '../../lib/skills/skill';
import { cleanSkillPath, SKILL_MD, type SkillFile } from '../../lib/skills/files';
import { contentMime, extOf, isTextMime, pathKey, textMimeFromName } from '../../lib/paths';
import type { PackageFile, SkillPackage } from '../../lib/skills/package';
import { BUILTIN_NAMES, BUILTIN_SKILLS, loadBuiltinBodies, type BuiltinFile, type BuiltinSkill } from '../../lib/skills/builtin';
import { defineFeatureSettings } from '../../state/feature-settings';
import { fieldsOf, stringsOf } from '../../lib/parse';
import { currentConv, currentDraft } from '../../state/conversations';
import { changeDraft, changeDrafts, type Draft, type SendExtras } from '../../state/drafts';
import { codeLanguages, settings } from '../../state/settings';
import { registerDataLoader, registerHeldData } from '../../state/lifecycle';
import { keepData } from '../../state/keep-data';
import { registerToolProvider } from '../../state/tool-registry';
import { makeSkillTool } from './tools';
import { provideSkillFolders } from '../files';
import { t } from './messages';
import { t as tm } from '../../lib/messages';
import { TranslatedError } from '../../lib/i18n';

/** Skills created by the user (and the model) */
export const skills = signal<Skill[]>([]);
/** Each user skill's files, by skill id: what the tools offer depends on them */
const filesBySkill = signal<Record<string, SkillFile[]>>({});
/** A skill's files, as lists show them: a built-in one's are the app's own texts */
export const filesOf = (id: string): SkillFile[] =>
  builtinFilesOf(id)?.map(({ path, text }) => ({ path, mime: textMimeFromName(path), bytes: textBytes(text) })) ?? filesBySkill.value[id] ?? [];
/** Whether the built-in skills' bodies and files are loaded: they are once the first screen is there, before a reply is made */
const bodiesLoaded = signal(false);
/** Load the built-in skills' bodies and files (once the first screen is there: registered below) */
export async function loadBuiltinSkillBodies() {
  await loadBuiltinBodies();
  bodiesLoaded.value = true;
}
registerDataLoader(loadBuiltinSkillBodies, { later: true });
const builtinId = (b: BuiltinSkill) => `builtin:${b.name}`;
/** A built-in skill's files (none until they are loaded, as its body); undefined for a user's skill */
export function builtinFilesOf(id: string): readonly BuiltinFile[] | undefined {
  const b = BUILTIN_SKILLS.find((x) => builtinId(x) === id);
  return b && (bodiesLoaded.value ? b.files : []);
}
/** Built-in skills, with the setting each needs */
const BUILTINS = BUILTIN_SKILLS.map((b): Skill & { needs?: 'pageApi' } => ({
  id: builtinId(b),
  name: b.name,
  // Getters: the text follows the current language
  get description() {
    return b.description;
  },
  get body() {
    // Read with the signal, so that what shows a body shows it again once it is loaded
    return bodiesLoaded.value ? b.body : '';
  },
  modelInvocable: true,
  createdAt: 0,
  updatedAt: 0,
  builtin: true,
  ...(b.needs ? { needs: b.needs } : {})
}));
/** Built-in skills offered (including ones turned off): those whose setting is on */
export const builtinSkills = computed((): Skill[] => BUILTINS.filter((b) => !b.needs || settings.value[b.needs]));
/** Built-in skills that are turned off */
export const skillSettings = defineFeatureSettings('skills', (v) => ({ disabledBuiltinSkills: stringsOf(fieldsOf(v).disabledBuiltinSkills) }));
/** Usable skills (enabled built-ins + user skills) */
export const allSkills = computed(() => [...builtinSkills.value.filter((s) => !skillSettings.value.value.disabledBuiltinSkills.includes(s.name)), ...skills.value]);
/** Skills the model can choose from the list */
export const modelSkills = computed(() => allSkills.value.filter((s) => s.modelInvocable));
/** The skills picked for a message, as they are now; one that is gone since is left out */
const picked = (list: Draft['skills'] = []): Skill[] => list.flatMap(({ id }) => allSkills.value.find((s) => s.id === id) ?? []);
/** The same while the draft's text changes */
const attachedNow = computed(() => currentDraft.value.skills);
/** Skills attached to the open conversation's next message */
export const attachedSkills = computed(() => picked(attachedNow.value));
/** A skill that can no longer be used leaves the input boxes */
const unattach = (id: string) => changeDrafts((d) => (d.skills?.some((s) => s.id === id) ? { ...d, skills: d.skills.filter((s) => s.id !== id) } : d));

export async function setBuiltinEnabled(name: string, on: boolean) {
  const cur = skillSettings.value.value.disabledBuiltinSkills.filter((n) => n !== name);
  await skillSettings.save({ disabledBuiltinSkills: on ? cur : [...cur, name] });
  const b = BUILTIN_SKILLS.find((x) => x.name === name);
  if (b && !on) unattach(builtinId(b));
}

export async function loadSkills() {
  const list = await listSkills();
  filesBySkill.value = Object.fromEntries(await Promise.all(list.map(async (s) => [s.id, await skillFileList(s.id)] as const)));
  skills.value = list;
}

const byName = (a: Skill, b: Skill) => a.name.localeCompare(b.name);

/**
 * Create (no id) or update. Throws on a duplicate name or invalid content.
 * by: 'model' when a model made it, writing its SKILL.md (marked only when new).
 * files: they become the skill's files (left out: its files stay as they are).
 * draft.frontmatter left out keeps the skill's own
 */
export async function saveSkill(draft: SkillDraft, id?: string, by?: 'model', files?: SkillFileWrite[]): Promise<Skill> {
  const d: SkillDraft = { name: draft.name.trim(), description: draft.description.trim(), body: draft.body, modelInvocable: draft.modelInvocable };
  if (validateSkill(d)) throw new TranslatedError(() => validateSkill(d) ?? '');
  if (BUILTIN_NAMES.has(d.name)) throw new TranslatedError(() => t('state.builtinName', { name: d.name }));
  if (skills.value.some((s) => s.name === d.name && s.id !== id)) throw new TranslatedError(() => t('state.duplicate', { name: d.name }));
  const prev = id ? skills.value.find((s) => s.id === id) : undefined;
  const now = Date.now();
  const createdBy = prev ? prev.createdBy : by;
  const frontmatter = draft.frontmatter ?? prev?.frontmatter;
  const s: Skill = { id: prev?.id ?? repo.newId(), createdAt: prev?.createdAt ?? now, updatedAt: now, ...d, ...(createdBy ? { createdBy } : {}), ...(frontmatter ? { frontmatter } : {}) };
  await putSkill(s, files);
  if (files) filesBySkill.value = { ...filesBySkill.value, [s.id]: await skillFileList(s.id) };
  skills.value = [...skills.value.filter((x) => x.id !== s.id), s].sort(byName);
  void keepData();
  return s;
}

export async function setModelInvocable(id: string, on: boolean) {
  const s = skills.value.find((x) => x.id === id);
  if (s) await saveSkill({ ...s, modelInvocable: on }, id);
}

export async function removeSkill(id: string) {
  await deleteSkill(id);
  const { [id]: _, ...rest } = filesBySkill.value;
  filesBySkill.value = rest;
  skills.value = skills.value.filter((s) => s.id !== id);
  unattach(id);
}

// ---- A skill's files ----

/** A user skill's files as stored: their paths inside its folder, types and sizes */
export async function skillFileList(skillId: string): Promise<SkillFile[]> {
  return (await listSkillFiles(skillId)).map(({ path, mime, bytes }) => ({ path, mime, bytes }));
}

/**
 * A file of a skill by its path inside the skill's folder (compared as paths are: lib/paths.ts): its text for a text
 * file (isTextMime), else its bytes; undefined when the skill has no such file. Throws on a path that leaves the folder
 */
export async function readSkillFile(skillId: string, path: string): Promise<string | Blob | undefined> {
  const key = pathKey(cleanSkillPath(path));
  const own = builtinFilesOf(skillId);
  if (own) return own.find((x) => pathKey(x.path) === key)?.text;
  const f = (await listSkillFiles(skillId)).find((x) => pathKey(x.path) === key);
  const data = f && (await readSkillFileData(f.id));
  if (!f || !data) return undefined;
  return isTextMime(f.mime) ? data.text() : data;
}

// ---- Bringing skills in ----

/** What saving a skill brought in would change: the skill of the same name, and its files added, changed or removed */
export interface ImportReview {
  existing?: Skill;
  /** By path: whether each file of the package is new, different or the same as the existing skill's */
  status: Map<string, 'added' | 'changed' | 'same'>;
  removed: SkillFileEntry[];
}

/** Compare a skill brought in with the one of the same name (its files read to tell changed from the same) */
export async function reviewImport(pkg: SkillPackage): Promise<ImportReview> {
  const existing = skills.value.find((s) => s.name === pkg.draft.name);
  const had = existing ? await listSkillFiles(existing.id) : [];
  const byKey = new Map(had.map((f) => [pathKey(f.path), f]));
  const status = new Map<string, 'added' | 'changed' | 'same'>();
  for (const f of pkg.files) {
    const old = byKey.get(pathKey(f.path));
    byKey.delete(pathKey(f.path));
    status.set(f.path, await fileStatus(old, f));
  }
  return { existing, status, removed: [...byKey.values()] };
}

/** Whether a file is new to a skill, different from its file at the same path, or the same */
async function fileStatus(old: SkillFileEntry | undefined, f: PackageFile): Promise<'added' | 'changed' | 'same'> {
  if (!old) return 'added';
  return old.bytes === f.bytes && (await sameBytes(await readSkillFileData(old.id), f.data)) ? 'same' : 'changed';
}

async function sameBytes(a: Blob | undefined, b: Blob): Promise<boolean> {
  if (!a || a.size !== b.size) return false;
  const [x, y] = [new Uint8Array(await a.arrayBuffer()), new Uint8Array(await b.arrayBuffer())];
  return x.every((v, i) => v === y[i]);
}

/** Save a skill brought in: a new one, or the one of the same name replaced whole (its files too) */
export async function saveImported(pkg: SkillPackage): Promise<Skill> {
  const existing = skills.value.find((s) => s.name === pkg.draft.name);
  return saveSkill({ ...pkg.draft, frontmatter: pkg.draft.frontmatter ?? '' }, existing?.id, undefined, pkg.files.map(({ path, mime, data }) => ({ path, mime, data })));
}

async function skillFileData(f: { id: string; path: string }): Promise<Blob> {
  const data = await readSkillFileData(f.id);
  if (!data) throw new Error(`The data of ${f.path} is missing`);
  return data;
}

/** Download a skill: its SKILL.md alone, or with files a zip of its folder (named after it, as Claude's skills are) */
export async function downloadSkill(s: Skill) {
  const files = await listSkillFiles(s.id);
  const md = new Blob([serializeSkillMd(s)], { type: 'application/octet-stream' });
  const blob = files.length
    ? await (await import('../../lib/zip')).zip([{ name: `${s.name}/${SKILL_MD}`, data: md }, ...(await Promise.all(files.map(async (f) => ({ name: `${s.name}/${f.path}`, data: await skillFileData(f) }))))])
    : md;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = files.length ? `${s.name}.zip` : `${s.name}.SKILL.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Attach a skill to the open conversation's next message, or take it off */
export function toggleAttachedSkill({ id, name }: Skill) {
  changeDraft(currentConv.peek().id, ({ skills = [], ...d }) => ({ ...d, skills: skills.some((s) => s.id === id) ? skills.filter((s) => s.id !== id) : [...skills, { id, name }] }));
}

registerDataLoader(loadSkills);
// The skills themselves (their SKILL.md); their other files' contents are not held
registerHeldData(async () => {
  for (const s of skills.value) await putSkill(s);
});

/** The skills picked for a message, as it is sent (body saved as of sending) */
export function skillsOf(d: Draft): SendExtras {
  const list = picked(d.skills).map((s) => ({ name: s.name, body: s.body }));
  return list.length ? { skills: list } : {};
}

const fileList = async (id: string) => filesOf(id);

// ---- A skill's folder, as file tools reach it (/skills/<name>/…; paths here are inside the folder) ----

const skillNamed = (name: string) => allSkills.value.find((s) => s.name === name);

/** The files of a usable skill's folder: its SKILL.md (the skill itself, as written out), then its files */
function skillFolder(name: string): SkillFile[] {
  const s = skillNamed(name);
  return s ? [{ path: SKILL_MD, mime: 'text/markdown', bytes: textBytes(serializeSkillMd(s)) }, ...filesOf(s.id)] : [];
}

/** A file of a skill's folder: a text file's text (SKILL.md as written out), else its bytes; undefined when there is none */
async function readInSkill(name: string, path: string): Promise<string | Blob | undefined> {
  const s = skillNamed(name);
  if (!s) return undefined;
  return pathKey(path) === pathKey(SKILL_MD) ? serializeSkillMd(s) : readSkillFile(s.id, path);
}

/** A user skill by name, for a change to its folder other than its SKILL.md (made only by that) */
function userSkill(name: string): Skill {
  const s = skills.value.find((x) => x.name === name);
  if (!s) throw new TranslatedError(() => tm('modelPath.newSkill', { name }));
  return s;
}

/**
 * Write a file of a skill's folder for a model: SKILL.md (its text, read as skillMdFor reads it) saves the skill, made
 * when there is none (marked as the model's); any other path gets the data as its file, new or in place of the one
 * there, of the type it makes there, as on a disk: a text the type its name gives, bytes what they and the name say
 * (lib/paths.ts contentMime). Throws past a skill's limits (lib/skills/files.ts)
 */
async function writeInSkill(name: string, path: string, data: string | Blob): Promise<void> {
  if (pathKey(path) === pathKey(SKILL_MD)) {
    const d = skillMdFor(name, typeof data === 'string' ? data : await data.text());
    await saveSkill({ ...d, frontmatter: d.frontmatter ?? '' }, skills.value.find((s) => s.name === name)?.id, 'model');
    return;
  }
  const s = userSkill(name);
  const blob = typeof data === 'string' ? new Blob([data]) : data;
  const mime = typeof data === 'string' ? textMimeFromName(path) : contentMime(path, new Uint8Array(await data.arrayBuffer()));
  const others = (await listSkillFiles(s.id)).filter((f) => pathKey(f.path) !== pathKey(path));
  await saveSkill(s, s.id, undefined, [...others.map(({ id, path }) => ({ id, path })), { path, mime, data: blob.slice(0, blob.size, mime) }]);
}

/** Delete a file of a skill's folder (never its SKILL.md: lib/model-path.ts refuses that path) */
async function removeInSkill(name: string, path: string): Promise<void> {
  const s = userSkill(name);
  const kept = (await listSkillFiles(s.id)).filter((f) => pathKey(f.path) !== pathKey(path));
  await saveSkill(s, s.id, undefined, kept.map(({ id, path }) => ({ id, path })));
}

/**
 * Give a file of a skill's folder another path in it; under a name of another extension it takes the type it makes
 * there, as writeInSkill gives it
 */
async function moveInSkill(name: string, from: string, to: string): Promise<void> {
  const s = userSkill(name);
  const files: SkillFileWrite[] = [];
  for (const f of await listSkillFiles(s.id)) {
    if (pathKey(f.path) !== pathKey(from)) files.push({ id: f.id, path: f.path });
    else if (extOf(from) === extOf(to)) files.push({ id: f.id, path: to });
    else {
      const data = (await readSkillFileData(f.id)) ?? new Blob();
      const mime = isTextMime(f.mime) ? textMimeFromName(to) : contentMime(to, new Uint8Array(await data.arrayBuffer()));
      files.push({ path: to, mime, data: data.slice(0, data.size, mime) });
    }
  }
  await saveSkill(s, s.id, undefined, files);
}

provideSkillFolders({
  list: () => allSkills.value.map((s) => ({ name: s.name, builtin: !!s.builtin, modelInvocable: s.modelInvocable, updatedAt: s.updatedAt })),
  files: skillFolder,
  read: readInSkill,
  write: writeInSkill,
  remove: removeInSkill,
  move: moveInSkill
});

registerToolProvider({
  id: 'skills',
  label: () => t('tabLabel'),
  tools: () => (modelSkills.value.length ? [makeSkillTool(modelSkills.value, fileList, codeLanguages(settings.value))] : []),
  note: ({ model }) => (model?.capabilities.tools ? skillCatalog(modelSkills.value) || undefined : undefined)
});
