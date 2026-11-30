// The paths a model names files by: /user/<working folder>/… for its conversation's working folder (a relative path
// starts there), /skills/<name>/… for a skill's folder (its SKILL.md and files), and /attachments/<name> for the
// conversation's files outside its working folder (attached, or made in it: an image generate_image made). Only this
// file decides which store a model's path names, so a path means the same file in every tool. Pure functions: a path
// that names nothing the model may use is refused with a TranslatedError that says what to name instead. A model never
// sees a file's id: the app keeps ids to itself.
import { TranslatedError } from './i18n';
import { t } from './messages';
import { cleanFolderName, extOf, pathKey } from './paths';
import { cleanSkillPath, SKILL_MD, skillNameProblem } from './skills/files';

const USER = '/user/';
const SKILLS = '/skills/';
const ATTACHMENTS = '/attachments/';

/** The file a model's path names */
export type ModelPath =
  /** inner: its path in the working folder; makes: the folder this write makes, the conversation having none yet */
  | { store: 'work'; inner: string; makes?: string }
  /** inner: its path in the skill's folder (SKILL_MD for the skill's body) */
  | { store: 'skill'; skill: string; inner: string }
  /** id: the file of the Files tab it is */
  | { store: 'attachment'; id: string };

/** A file of the conversation outside its working folder, by its name in /attachments/ (attachmentNames) */
export interface AttachmentName {
  id: string;
  name: string;
  /** Made or brought in by the conversation, and in no other chat's working folder: a move may take it into the working folder */
  movable: boolean;
}

interface PathContext {
  /** The conversation's working folder ('todo-app/'; '' before its first file) */
  workDir: string;
  /** The skills a model reaches */
  skills: readonly { name: string; builtin: boolean }[];
  /** The conversation's files outside its working folder */
  attachments: readonly AttachmentName[];
}

/**
 * What a path is used for: a write may make the working folder or a skill, a delete never removes a skill, a move
 * takes a file from where it is (as a delete does, but it may take an attachment made here into the working folder)
 */
export type PathUse = 'read' | 'write' | 'delete' | 'move';

/** The file a path names for a use: never one of /attachments/ for a write */
export type PathFor<U extends PathUse> = U extends 'write' ? Exclude<ModelPath, { store: 'attachment' }> : ModelPath;

/** The path a model sees for a file or folder of the Files tab ('todo-app/x.md' → '/user/todo-app/x.md') */
export const userPath = (path: string): string => USER + path;

/** The path a model sees for a file of a skill ('' for the skill's folder) */
export const skillPath = (skill: string, inner: string): string => `${SKILLS}${skill}/${inner}`;

/** The path a model sees for one of the conversation's files outside its working folder, by its name there */
export const attachmentPath = (name: string): string => ATTACHMENTS + name;

/**
 * The names under /attachments/ of files given by their own names (no folder), in the order they joined the
 * conversation: each its name, or "photo (2).png" for the second of a name, and so on, as paths compare. A file keeps
 * its name as later ones join, so give every file the conversation has had, and use those outside the working folder
 */
export function attachmentNames(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const dot = extOf(name) ? name.length - extOf(name).length - 1 : name.length;
    let shown = name;
    for (let n = 2; taken.has(pathKey(shown)); n++) shown = `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
    taken.add(pathKey(shown));
    return shown;
  });
}

/** A raw path's parts (NFC, trimmed, `\` as `/`, without empty and '.' ones), and whether it starts at the top */
function partsOf(raw: string): { absolute: boolean; parts: string[] } {
  const s = raw.normalize('NFC').trim();
  return {
    absolute: /^[\\/]/.test(s),
    parts: s
      .split(/[\\/]/)
      .map((p) => p.trim())
      .filter((p) => p && p !== '.')
  };
}

/** Whether a path names something in /skills (writing there asks the user every time), as resolveModelPath reads it */
export function isSkillPath(raw: string): boolean {
  const { absolute, parts } = partsOf(raw);
  return absolute && parts[0]?.toLowerCase() === 'skills';
}

/** The skill a path names a file of ('/skills/x/a.js' → 'x'), as resolveModelPath reads it; else undefined */
export function skillOfPath(raw: string): string | undefined {
  const { absolute, parts } = partsOf(raw);
  return absolute && parts[0]?.toLowerCase() === 'skills' && parts.length > 2 ? parts[1] : undefined;
}

/** The skill whose SKILL.md a path names ('/skills/x/SKILL.md' → 'x'), as resolveModelPath reads it; else undefined */
export function skillMdOf(raw: string): string | undefined {
  const { absolute, parts } = partsOf(raw);
  return absolute && parts.length === 3 && parts[0].toLowerCase() === 'skills' && pathKey(parts[2]) === pathKey(SKILL_MD) ? parts[1] : undefined;
}

const escapes = (parts: string[]) => parts.some((p) => p === '..' || /^[a-z]:$/i.test(p));

/** inner's path in `dir` (cleaned, within the depth and length a Files tab path has), '' when it names `dir` itself */
const pathIn = (dir: string, inner: string[]) => (inner.length ? cleanSkillPath(dir + inner.join('/'), userPath).slice(dir.length) : '');

const noFolder = () => new TranslatedError(() => t('modelPath.noFolder'));
const isFolder = (path: string, folder: string) => new TranslatedError(() => t('modelPath.folder', { path, pattern: `${folder}**` }));
const outside = (path: string, dir: string) => new TranslatedError(() => (dir ? t('modelPath.outside', { path, dir: userPath(dir) }) : t('modelPath.outsideNoFolder', { path })));
const otherFolder = (path: string, dir: string) => new TranslatedError(() => t('modelPath.otherFolder', { path, dir: userPath(dir) }));
const escaping = (path: string) => new TranslatedError(() => t('modelPath.escapes', { path }));
/** A part of a glob that may match more than one name */
const WILD = /[*?{]/;

function inWorkDir(dir: string, inner: string[], raw: string): ModelPath {
  if (!dir) throw noFolder();
  const path = pathIn(dir, inner);
  if (!path) throw isFolder(raw, userPath(dir));
  return { store: 'work', inner: path };
}

/** rest: the parts after /user/. With no working folder yet, a write names the folder it makes, one level */
function inUser(rest: string[], dir: string, use: PathUse, raw: string): ModelPath {
  if (!dir) {
    const [folder = '', ...inner] = rest;
    const makes = use === 'write' ? cleanFolderName(folder) : '';
    const path = makes ? pathIn(makes, inner) : '';
    if (!path) throw noFolder();
    return { store: 'work', inner: path, makes };
  }
  // The folder's own parts, compared as paths are: no other folder under /user is reached, whether it exists or not
  const own = dir.slice(0, -1).split('/');
  if (rest.length < own.length || own.some((p, i) => pathKey(p) !== pathKey(rest[i]))) throw otherFolder(raw, dir);
  return inWorkDir(dir, rest.slice(own.length), raw);
}

/** rest: the parts after /attachments/: one name, read, copied, or moved into the working folder (one made here) */
function inAttachments(rest: string[], attachments: PathContext['attachments'], use: PathUse, raw: string): ModelPath {
  if (!rest.length) throw isFolder(raw, ATTACHMENTS);
  if (use === 'write' || use === 'delete') throw new TranslatedError(() => t('modelPath.attachmentReadOnly', { path: raw }));
  const a = attachments.find((x) => pathKey(x.name) === pathKey(rest.join('/')));
  if (!a) throw new TranslatedError(() => (attachments.length ? t('modelPath.noAttachment', { path: raw, pattern: `${ATTACHMENTS}*` }) : t('modelPath.noAttachments', { path: raw })));
  if (use === 'move' && !a.movable) throw new TranslatedError(() => t('modelPath.attachmentStays', { path: raw }));
  return { store: 'attachment', id: a.id };
}

/** rest: the parts after /skills/ */
function inSkills(rest: string[], skills: PathContext['skills'], use: PathUse, raw: string): ModelPath {
  const [name = '', ...inner] = rest;
  if (!name) throw isFolder(raw, SKILLS);
  const skill = skills.find((s) => s.name === name);
  if (!skill && use !== 'write') {
    const names = skills.map((s) => s.name).join(', ');
    throw new TranslatedError(() => (names ? t('modelPath.unknownSkill', { name, names }) : t('modelPath.noSkills', { name })));
  }
  if (skill?.builtin && use !== 'read') throw new TranslatedError(() => t('modelPath.builtin', { name }));
  if (!skill && skillNameProblem(name)) throw new TranslatedError(() => t('modelPath.badName', { name, problem: skillNameProblem(name) ?? '' }));
  const path = inner.length ? cleanSkillPath(inner.join('/'), (p) => skillPath(name, p)) : '';
  const body = pathKey(path) === pathKey(SKILL_MD);
  // A skill is made by writing its SKILL.md, and deleted only by the user
  if (!skill && !body) throw new TranslatedError(() => t('modelPath.newSkill', { name }));
  if ((use === 'delete' || use === 'move') && (!path || body)) throw new TranslatedError(() => t('modelPath.deleteSkill'));
  if (!path) throw isFolder(raw, skillPath(name, ''));
  return { store: 'skill', skill: name, inner: body ? SKILL_MD : path };
}

/**
 * The file a model's path names (absolute, or relative to the working folder), for a use. Refused: a path outside
 * /user, /skills and /attachments, a folder, a ".." or drive-letter part, a path too deep or long, any folder under
 * /user but the working folder (or any at all before it exists, except the one a write makes), a skill not in `skills`
 * (a write may make one by its SKILL.md, under a valid name), a write or delete in a built-in skill, a delete or move
 * of a skill's SKILL.md or folder, a name not in `attachments`, a write or delete there, and a move of one not
 * movable
 */
export function resolveModelPath<U extends PathUse>(raw: string, ctx: PathContext, use: U): PathFor<U>;
export function resolveModelPath(raw: string, ctx: PathContext, use: PathUse): ModelPath {
  if (!raw.trim()) throw new TranslatedError(() => t('modelPath.noPath'));
  const { absolute, parts } = partsOf(raw);
  if (escapes(parts)) throw escaping(raw);
  if (!absolute) return inWorkDir(ctx.workDir, parts, raw);
  const [top = '', ...rest] = parts;
  if (top.toLowerCase() === 'user') return inUser(rest, ctx.workDir, use, raw);
  if (top.toLowerCase() === 'skills') return inSkills(rest, ctx.skills, use, raw);
  if (top.toLowerCase() === 'attachments') return inAttachments(rest, ctx.attachments, use, raw);
  throw outside(raw, ctx.workDir);
}

/** What a glob looks through, and the glob over the paths a model sees there */
export interface ModelGlob {
  store: 'work' | 'skills' | 'attachments';
  glob: string;
}

/**
 * What a glob of list_files or search_files looks through, and the glob over the paths a model sees ('**\/*.js' in
 * 'todo-app/' → '/user/todo-app/**\/*.js'), to match against userPath / skillPath of each file: the working folder,
 * every skill for a glob in /skills, or the conversation's files outside the working folder for one in /attachments.
 * A list of the top ('/', '/*' or '/**') is of the top's folders, as `ls /` is, never their files. Refused as
 * resolveModelPath refuses: a glob outside those three (a search of the top too), a ".." part, and one under /user
 * naming another folder than the working folder, or any before it exists
 */
export function resolveModelGlob(raw: string, workDir: string, use: 'search'): ModelGlob;
export function resolveModelGlob(raw: string, workDir: string, use: 'list'): ModelGlob | { store: 'top' };
export function resolveModelGlob(raw: string, workDir: string, use: 'list' | 'search'): ModelGlob | { store: 'top' } {
  const { absolute, parts } = partsOf(raw);
  if (escapes(parts)) throw escaping(raw);
  if (absolute && use === 'list' && (!parts.length || (parts.length === 1 && /^\*\*?$/.test(parts[0])))) return { store: 'top' };
  if (!absolute) {
    if (!workDir) throw noFolder();
    return { store: 'work', glob: userPath(workDir) + (parts.join('/') || '**') };
  }
  const [top = '', ...rest] = parts;
  const glob = `/${parts.join('/')}`;
  if (top.toLowerCase() === 'skills') return { store: 'skills', glob };
  if (top.toLowerCase() === 'attachments') return { store: 'attachments', glob };
  if (top.toLowerCase() !== 'user') throw outside(raw, workDir);
  if (!workDir) throw noFolder();
  // The parts before a wildcard name the working folder's; the glob is matched against its files only anyway
  const own = workDir.slice(0, -1).split('/');
  const wild = rest.findIndex((p) => WILD.test(p));
  const named = rest.slice(0, wild < 0 ? own.length : Math.min(wild, own.length));
  if (named.some((p, i) => pathKey(p) !== pathKey(own[i]))) throw otherFolder(raw, workDir);
  return { store: 'work', glob };
}
