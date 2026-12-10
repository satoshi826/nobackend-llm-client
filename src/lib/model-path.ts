// The paths a model names files by: /user/<working folder>/… for its conversation's working folder (a relative path
// starts there), /skills/<name>/… for a skill's folder (its SKILL.md and files), and /attachments/<name> for the
// conversation's files outside its working folder (its own, made or uploaded in it, and those attached from
// elsewhere). The mount table (lib/vfs/mounts.ts) says which store keeps a path; only this file decides which paths a
// conversation's model sees, and each file's relation to the conversation, so a path means the same file in every
// tool; what may be done to it is lib/file-access.ts's table, asked here. Pure
// functions: a path that names nothing the model may use as asked is refused with a TranslatedError that says what to
// do instead. A model never sees a file's id: the app keeps ids to itself.
import { TranslatedError } from './i18n';
import { t } from './messages';
import { baseName, cleanFileName, cleanFolderName, extOf, pathKey } from './paths';
import { cleanSkillPath, SKILL_MD, skillNameProblem } from './skills/files';
import { cellOf, checkAccess, moveOp, RELATIONS, type FileOp } from './file-access';
import { MOUNTS, mountOf } from './vfs/mounts';

const { user: USER, skills: SKILLS, attachments: ATTACHMENTS } = MOUNTS;

/** The file a model's path names, and its relation to the conversation (lib/file-access.ts) */
export type ModelPath =
  /** inner: its path in the working folder; makes: the folder this write makes, the conversation having none yet */
  | { store: 'work'; relation: 'work' | 'agentsMd'; inner: string; makes?: string }
  /** inner: its path in the skill's folder (SKILL_MD for the skill's body, and for the skill's folder itself) */
  | { store: 'skill'; relation: 'skill' | 'skillMd' | 'builtin'; skill: string; inner: string }
  /** id: the file of the Files tab it is */
  | { store: 'attachment'; relation: 'own' | 'attached'; id: string };

/** A file of the conversation outside its working folder, by its name in /attachments/ (attachmentNames); own: the conversation's own */
export interface AttachmentName {
  id: string;
  name: string;
  own: boolean;
}

/** A name in /attachments/ whose file lies in the working folder now, and its path there as the model sees it (/user/…) */
export interface MovedName {
  name: string;
  path: string;
}

export interface PathContext {
  /** The conversation's working folder ('todo-app/'; '' before its first file) */
  workDir: string;
  /** The skills a model reaches */
  skills: readonly { name: string; builtin: boolean }[];
  /** The conversation's files outside its working folder */
  attachments: readonly AttachmentName[];
  /** The names of its files in the working folder now */
  moved: readonly MovedName[];
}

/** The file a path names for an operation: never one of /attachments/ for a write, nor outside the working folder for a page */
export type PathFor<O extends FileOp> = O extends 'write' ? Exclude<ModelPath, { store: 'attachment' }> : O extends 'page' ? Extract<ModelPath, { store: 'work' }> : ModelPath;
/** allow: as the tool's setting says; ask: the user is asked every time */
export type Verdict = 'allow' | 'ask';

/**
 * The tops run_javascript may not write in: those holding files the table lets no one write without asking. Not
 * /user for its AGENTS.md files: one file, not a place, and what a run writes there is saved only as the user ticks it
 */
export const READ_ONLY_TOPS: readonly string[] = [
  ...new Set(
    RELATIONS.filter((r) => r !== 'agentsMd' && cellOf(r, 'write') !== 'allow').map((r) => (r === 'work' ? USER : r === 'own' || r === 'attached' ? ATTACHMENTS : SKILLS).slice(0, -1))
  )
];

/** The instructions a folder keeps for the chats that work in it (the one at a working folder's top is sent with every reply) */
export const AGENTS_MD = 'AGENTS.md';

/**
 * A file of the working folder by its path there: an AGENTS.md (its name compared as paths are, after the extension a
 * text file's name gets when it has none), else a file like the rest
 */
export const workRelation = (path: string): 'work' | 'agentsMd' => (pathKey(baseName(cleanFileName(path))) === pathKey(AGENTS_MD) ? 'agentsMd' : 'work');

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

/** The skill a path names a file of ('/skills/x/a.js' → 'x'), as resolveModelPath reads it; else undefined */
export function skillOfPath(raw: string): string | undefined {
  const { absolute, parts } = partsOf(raw);
  return absolute && parts[0]?.toLowerCase() === 'skills' && parts.length > 2 ? parts[1] : undefined;
}

/** The skill whose SKILL.md a path names ('/skills/x/SKILL.md' → 'x'), as resolveModelPath reads it; else undefined */
export function skillMdOf(raw: string): string | undefined {
  const { absolute, parts } = partsOf(raw);
  const [top, skill, file, ...more] = parts;
  return absolute && top?.toLowerCase() === 'skills' && file !== undefined && !more.length && pathKey(file) === pathKey(SKILL_MD) ? skill : undefined;
}

const escapes = (parts: string[]) => parts.some((p) => p === '..' || /^[a-z]:$/i.test(p));

/** inner's path in `dir` (cleaned, within the depth and length a Files tab path has), '' when it names `dir` itself */
const pathIn = (dir: string, inner: string[]) => (inner.length ? cleanSkillPath(dir + inner.join('/'), userPath).slice(dir.length) : '');

const noFolder = () => new TranslatedError(() => t('modelPath.noFolder'));
const isFolder = (folder: string) => new TranslatedError(() => t('modelPath.folder', { path: folder.replace(/\/$/, '') }));
const outside = (path: string, dir: string) => new TranslatedError(() => (dir ? t('modelPath.outside', { path, dir: userPath(dir) }) : t('modelPath.outsideNoFolder', { path })));
const otherFolder = (path: string, dir: string) => new TranslatedError(() => t('modelPath.otherFolder', { path, dir: userPath(dir) }));
const escaping = (path: string) => new TranslatedError(() => t('modelPath.escapes', { path }));

function inWorkDir(dir: string, inner: string[]): ModelPath {
  if (!dir) throw noFolder();
  const path = pathIn(dir, inner);
  if (!path) throw isFolder(userPath(dir));
  return { store: 'work', relation: workRelation(path), inner: path };
}

/** rest: the parts after /user/. With no working folder yet, a write names the folder it makes, one level */
function inUser(rest: string[], dir: string, op: FileOp, raw: string): ModelPath {
  if (!dir) {
    const [folder = '', ...inner] = rest;
    const makes = op === 'write' ? cleanFolderName(folder) : '';
    const path = makes ? pathIn(makes, inner) : '';
    if (!path) throw noFolder();
    return { store: 'work', relation: workRelation(path), inner: path, makes };
  }
  // The folder's own parts, compared as paths are: no other folder under /user is reached, whether it exists or not
  const own = dir.slice(0, -1).split('/');
  if (own.some((p, i) => rest[i] === undefined || pathKey(p) !== pathKey(rest[i]))) throw otherFolder(raw, dir);
  return inWorkDir(dir, rest.slice(own.length));
}

/** rest: the parts after /attachments/: one name the conversation has, nothing new */
function inAttachments(rest: string[], ctx: PathContext, op: FileOp, raw: string): ModelPath {
  if (!rest.length) throw isFolder(ATTACHMENTS);
  const named = (x: { name: string }) => pathKey(x.name) === pathKey(rest.join('/'));
  const a = ctx.attachments.find(named);
  if (a) return { store: 'attachment', relation: a.own ? 'own' : 'attached', id: a.id };
  // One file, one path: a file in the working folder now is named only there
  const moved = ctx.moved.find(named);
  if (moved) throw new TranslatedError(() => t('modelPath.inWorkDir', { path: raw, now: moved.path }));
  if (op === 'write') throw new TranslatedError(() => t('modelPath.attachmentsNew'));
  throw new TranslatedError(() => (ctx.attachments.length ? t('modelPath.noAttachment', { path: raw }) : t('modelPath.noAttachments', { path: raw })));
}

/** rest: the parts after /skills/ */
function inSkills(rest: string[], skills: PathContext['skills'], op: FileOp): ModelPath {
  const [name = '', ...inner] = rest;
  if (!name) throw isFolder(SKILLS);
  const skill = skills.find((s) => s.name === name);
  if (!skill && op !== 'write') {
    const names = skills.map((s) => s.name).join(', ');
    throw new TranslatedError(() => (names ? t('modelPath.unknownSkill', { name, names }) : t('modelPath.noSkills', { name })));
  }
  if (!skill && skillNameProblem(name)) throw new TranslatedError(() => t('modelPath.badName', { name, problem: skillNameProblem(name) ?? '' }));
  const path = inner.length ? cleanSkillPath(inner.join('/'), (p) => skillPath(name, p)) : '';
  // A skill is made by writing its SKILL.md
  if (!skill && pathKey(path) !== pathKey(SKILL_MD)) throw new TranslatedError(() => t('modelPath.newSkill', { name }));
  // The skill's folder is a folder, except to a delete: then it is the skill itself, as its SKILL.md is
  if (!path && op !== 'delete') throw isFolder(skillPath(name, ''));
  const body = !path || pathKey(path) === pathKey(SKILL_MD);
  return { store: 'skill', relation: skill?.builtin ? 'builtin' : body ? 'skillMd' : 'skill', skill: name, inner: body ? SKILL_MD : path };
}

/** The file a path names for an operation, before the table is asked */
function locate(raw: string, ctx: PathContext, op: FileOp): ModelPath {
  if (!raw.trim()) throw new TranslatedError(() => t('modelPath.noPath'));
  const { absolute, parts } = partsOf(raw);
  if (escapes(parts)) throw escaping(raw);
  if (!absolute) return inWorkDir(ctx.workDir, parts);
  const m = mountOf(parts);
  if (m?.mount === 'user') return inUser(m.inner, ctx.workDir, op, raw);
  if (m?.mount === 'skills') return inSkills(m.inner, ctx.skills, op);
  if (m?.mount === 'attachments') return inAttachments(m.inner, ctx, op, raw);
  throw outside(raw, ctx.workDir);
}

/**
 * The file a model's path names (absolute, or relative to the working folder) for an operation, and whether the user
 * is asked first (lib/file-access.ts). Refused: a path outside /user, /skills and /attachments, a folder, a ".." or
 * drive-letter part, a path too deep or long, any folder under /user but the working folder (or any at all before it
 * exists, except the one a write makes), a skill not in `skills` (a write may make one by its SKILL.md, under a valid
 * name), a name not in /attachments/ (one of a file now in the working folder told where it is), and whatever the
 * table refuses. canAsk: false for a tool that cannot show the change on an approval card
 */
export function resolveModelPath<O extends FileOp>(raw: string, ctx: PathContext, op: O, o?: { canAsk?: boolean }): PathFor<O> & { verdict: Verdict } {
  const w = locate(raw, ctx, op);
  const verdict = checkAccess(w.relation, op, raw, o);
  // Never thrown: locate refuses /attachments/ to a write, and the table a page outside the working folder
  if (!isPathFor(w, op)) throw new Error(`${raw} is not a path for ${op}`);
  return { ...w, verdict };
}

const isPathFor = <O extends FileOp>(w: ModelPath, op: O): w is PathFor<O> => (op === 'write' ? w.store !== 'attachment' : op === 'page' ? w.store === 'work' : true);

/**
 * A move of the file at `from` to the path `to`, and whether the user is asked first: what either side asks. Refused
 * as resolveModelPath refuses either path, and a move the table does not take (lib/file-access.ts moveOp)
 */
export function resolveModelMove(from: string, to: string, ctx: PathContext): { src: ModelPath; dest: PathFor<'write'>; verdict: Verdict } {
  const src = locate(from, ctx, 'read');
  const dest = resolveModelPath(to, ctx, 'write');
  const same = (src.store === 'work' && dest.store === 'work') || (src.store === 'skill' && dest.store === 'skill' && src.skill === dest.skill);
  const read = checkAccess(src.relation, moveOp(dest.relation, same, from), from);
  return { src, dest, verdict: read === 'ask' || dest.verdict === 'ask' ? 'ask' : 'allow' };
}

