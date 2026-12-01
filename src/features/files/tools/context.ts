// What the file tools share: reading the model's arguments, and (toolContext) finding, reading and saving the files a
// path names, bound to one conversation's deps
import type { FileEntry } from '../../../lib/db/catalog';
import { MAX_FILE_CHARS } from '../../../lib/db/files';
import { baseName, isTextMime, pathKey } from '../../../lib/paths';
import { attachmentPath, resolveModelMove, resolveModelPath, skillPath, userPath, type ModelPath, type PathContext, type Verdict } from '../../../lib/model-path';
import { allows, type FileOp, type Relation } from '../../../lib/file-access';
import { SKILL_MD, type SkillFile } from '../../../lib/skills/files';
import { parseSkillMd, skillMdFor } from '../../../lib/skills/skill';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { t } from '../messages';
import type { FileToolDeps, FileToolDetails, OutsideFiles, PlannedChange } from './types';

/** Characters accepted in one write call */
const MAX_WRITE = 200_000;

export const details = (f: FileEntry): FileToolDetails => ({ fileId: f.id, name: f.path });
export const str = (r: Record<string, unknown>, k: string) => (typeof r[k] === 'string' ? (r[k] as string) : '');
export const obj = (raw: unknown) => (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {});
export const int = (v: unknown, min: number) => (Number.isFinite(Number(v)) ? Math.max(min, Math.floor(Number(v))) : undefined);
/** A path from the top (/user/…, /skills/…, /attachments/…) */
export const isAbsolute = (raw: string) => /^\s*[\\/]/.test(raw);
export const isSkillMd = (path: string) => pathKey(path) === pathKey(SKILL_MD);

export function checkSize(text: string) {
  if (text.length > MAX_WRITE) throw new TranslatedError(() => t('tool.tooLong', { max: formatNumber(MAX_WRITE) }));
}

export function requirePath(r: Record<string, unknown>): string {
  const path = str(r, 'path').trim();
  if (!path) throw new TranslatedError(() => t('tool.missingPath'));
  return path;
}

/** Words in a list: "a", "a or b", "a, b or c" */
export const inWords = (xs: string[], last: 'and' | 'or') => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} ${last} ${xs.at(-1)}` : (xs[0] ?? ''));

/** What lib/model-path.ts takes of the conversation's files outside its working folder */
export const outsideNames = (o: OutsideFiles): Pick<PathContext, 'attachments' | 'moved'> => ({
  attachments: o.files.map((a) => ({ id: a.file.id, name: a.name, own: a.own })),
  moved: o.moved
});

/** A file a tool found (path: as the model sees it): one of the Files tab (in the working folder, or one of the conversation's outside it), or one of a skill's folder */
export type Found = { store: 'work'; file: FileEntry; path: string } | { store: 'skill'; skill: string; file: SkillFile; path: string };

export const textFound = (f: Found) => (f.store === 'work' ? f.file.kind === 'text' : isTextMime(f.file.mime));

export type ToolContext = ReturnType<typeof toolContext>;

/** What the file tools of one conversation share. skillLoaded: a skill is loaded in it, so its folder is something to work on */
export function toolContext(deps: FileToolDeps, skillLoaded: boolean) {
  const hasFolder = !!deps.workDir();
  const outside = deps.attachments().files;
  const hasOutside = outside.length > 0;
  /** The relations of the files the tools have to work on now */
  const present: Relation[] = [
    ...(hasFolder ? (['work'] as const) : []),
    ...(skillLoaded ? (['skill', 'skillMd', 'builtin'] as const) : []),
    ...outside.map((a): Relation => (a.own ? 'own' : 'attached'))
  ];
  const ctx = (): PathContext => ({ workDir: deps.workDir(), skills: deps.skills.list(), ...outsideNames(deps.attachments()) });
  const where = <O extends FileOp>(raw: string, op: O, o?: { canAsk?: boolean }) => resolveModelPath(raw, ctx(), op, o);
  const whereMove = (from: string, to: string, copy: boolean) => resolveModelMove(from, to, ctx(), copy);
  /**
   * Whether a call asks the user every time, by what the table says of the paths it takes as they resolve now (one that
   * no longer resolves asks: its plan then fails, and nothing is asked)
   */
  const asks = (verdict: () => Verdict) => {
    try {
      return verdict() === 'ask';
    } catch {
      return true;
    }
  };
  /** A path of the working folder as the model sees it */
  const workPath = (path: string) => userPath(deps.workDir() + path);
  /** A file of the Files tab by the path the model sees: in the working folder, else at /attachments/ */
  const pathOf = (f: FileEntry) => {
    const name = deps.attachments().files.find((a) => a.file.id === f.id)?.name;
    return deps.pathOf(f) ?? (name !== undefined ? attachmentPath(name) : baseName(f.path));
  };
  /** How a result names a file of the Files tab */
  const shown = (f: FileEntry) => JSON.stringify(pathOf(f));
  /** The working folder as a path parameter names it: by its path, or the one the first file makes */
  const userPlace = `${hasFolder ? userPath(deps.workDir()) : '/user/<folder>/'}…`;
  /** How a path parameter says a path relative to the working folder, when there is one, with an example */
  const relative = (example: string) => (hasFolder ? `relative to the working folder (e.g. ${example}), or ` : '');
  /** The places a path parameter names: the working folder, the skills, and the other files unless the path is written */
  const places = (written: boolean) => inWords([userPlace, '/skills/<name>/…', ...(hasOutside && !written ? ['/attachments/<name>'] : [])], 'or');
  const PATH = { type: 'string', description: `The file's path: ${relative('"js/app.js"')}${places(false)}.` };

  /**
   * A relative path the model gave with the working folder's own name in front ("game/index.html" in "game/"), which
   * models often write: the path without it, or undefined when it has no such start, or the folder holds a folder of
   * that name (then it is meant)
   */
  async function withoutFolderName(path: string): Promise<string | undefined> {
    const dir = deps.workDir();
    const rest = path.slice(dir.length);
    if (!dir || !rest || pathKey(path.slice(0, dir.length)) !== pathKey(dir)) return undefined;
    return (await deps.list()).some((e) => pathKey(e.path).startsWith(pathKey(dir))) ? undefined : rest;
  }
  /** What a result says of a path taken without the folder's name */
  const takenAs = (path: string) => `\nPath taken as ${JSON.stringify(workPath(path))}: relative paths start in the working folder.`;

  /** A file the model may use for an operation, by its path (also relative with the folder's name in front), else why not */
  async function find(raw: string, op: FileOp): Promise<Found> {
    return found(where(raw, op), raw);
  }

  /** The file a path resolved to names, else why there is none */
  async function found(w: Extract<ModelPath, { store: 'work' }>, raw: string): Promise<Extract<Found, { store: 'work' }>>;
  async function found(w: ModelPath, raw: string): Promise<Found>;
  async function found(w: ModelPath, raw: string): Promise<Found> {
    if (w.store === 'attachment') {
      const a = deps.attachments().files.find((x) => x.file.id === w.id)!;
      return { store: 'work', file: a.file, path: attachmentPath(a.name) };
    }
    if (w.store === 'skill') {
      const path = skillPath(w.skill, w.inner);
      const f = deps.skills.files(w.skill).find((x) => pathKey(x.path) === pathKey(w.inner));
      if (!f) throw new TranslatedError(() => t('tool.noSkillFile', { path, pattern: skillPath(w.skill, '**') }));
      return { store: 'skill', skill: w.skill, file: f, path };
    }
    const rest = isAbsolute(raw) ? undefined : await withoutFolderName(w.inner);
    const f = (await deps.at(w.inner)) ?? (rest ? await deps.at(rest) : undefined);
    if (!f) throw new TranslatedError(() => t('tool.noFile', { path: raw }));
    return { store: 'work', file: f, path: userPath(f.path) };
  }

  /** A text file's text */
  const textOf = async (found: Found): Promise<string> =>
    found.store === 'work' ? deps.text(found.file) : (((await deps.skills.read(found.skill, found.file.path)) as string | undefined) ?? '');

  /** A text file the model may change, with its text, else why not: it is not text, or there is no such file within reach */
  async function findText(raw: string): Promise<{ found: Found; text: string }> {
    const found = await find(raw, 'write');
    if (!textFound(found)) throw new TranslatedError(() => t('tool.notText', { name: found.path, mime: found.file.mime }));
    return { found, text: await textOf(found) };
  }

  /**
   * A text file's planned new text (path: as the model sees it). skillMd: the skill whose SKILL.md it is, shown by its
   * fields too, and refused when the new text would not make that skill
   */
  const textPlan = (path: string, before: string | null, after: string, skillMd?: string): PlannedChange =>
    skillMd ? { kind: 'text', path, before, after, skill: { before: before === null ? null : parseSkillMd(before), after: skillMdFor(skillMd, after) } } : { kind: 'text', path, before, after };
  /** The skill whose SKILL.md a file found is */
  const skillMdIn = (found: Found) => (found.store === 'skill' && isSkillMd(found.file.path) ? found.skill : undefined);

  /** Save a text file's new text; a skill's SKILL.md only when it still makes that skill */
  async function saveText(found: Found, next: string, append?: boolean): Promise<{ bytes: number; card: FileToolDetails }> {
    if (next.length > MAX_FILE_CHARS) throw new TranslatedError(() => t('tool.fileTooBig'));
    if (found.store === 'work') {
      const u = await deps.update(found.file.id, next, append);
      return { bytes: u.bytes, card: details(u) };
    }
    if (isSkillMd(found.file.path)) skillMdFor(found.skill, next);
    await deps.skills.write(found.skill, found.file.path, next);
    return { bytes: new Blob([next]).size, card: { name: found.path } };
  }

  /** What a write tells the model about the file's syntax: the first error found, or nothing */
  async function syntaxNote(path: string, text: string): Promise<string> {
    const p = await deps.syntax(path, text);
    if (!p) return '';
    const at = `${path}${p.line ? `:${p.line}${p.col ? `:${p.col}` : ''}` : ''}`;
    return `\nSyntax error${p.inline ? ' in an inline script' : ''} at ${at}: ${p.message}. The file is saved as written: fix it, unless append_file adds the rest.`;
  }

  return {
    deps,
    hasFolder,
    hasOutside,
    /** Some file the tools have to work on lets a model do one of these (lib/file-access.ts) */
    offers: (...ops: FileOp[]) => present.some((r) => ops.some((op) => allows(r, op))),
    where,
    whereMove,
    asks,
    workPath,
    pathOf,
    shown,
    userPlace,
    relative,
    places,
    PATH,
    withoutFolderName,
    takenAs,
    find,
    found,
    textOf,
    findText,
    textPlan,
    skillMdIn,
    saveText,
    syntaxNote
  };
}
