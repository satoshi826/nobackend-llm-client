// What the file tools share: the path argument, and (toolContext) finding, reading and saving the files a
// path names, bound to one conversation's deps
import type { FileEntry } from '../../../lib/db/catalog';
import { MAX_FILE_CHARS } from '../../../lib/db/files';
import { baseName, isTextMime, pathKey } from '../../../lib/paths';
import { attachmentPath, resolveModelPath, skillPath, userPath, type ModelPath, type PathContext, type PathFor } from '../../../lib/model-path';
import { allows, type FileOp, type Relation, type Verdict } from '../../../lib/file-access';
import { SKILL_MD, type SkillFile } from '../../../lib/skills/files';
import { parseSkillMd, skillMdFor } from '../../../lib/skills/skill';
import { TranslatedError } from '../../../lib/i18n';
import type { SandboxReach, SiteAnswer } from '../../../lib/sandbox/client';
import type { Tool } from '../../../lib/tools/types';
import { string, type Args } from '../../../lib/tools/args';
import { t } from '../messages';
import type { FileToolDeps, FileToolDetails, OutsideFiles, PlannedChange, SkillFolders } from './types';
import type { CodeLanguage } from '../../../lib/sandbox/shell';

export const details = (f: FileEntry): FileToolDetails => ({ fileId: f.id, name: f.path });
/** A number given as a whole one, at least `min` (undefined: none given) */
export const int = (v: number | undefined, min: number) => (v === undefined ? undefined : Math.max(min, Math.floor(v)));
/** A path from the top (/user/…, /skills/…, /attachments/…) */
export const isAbsolute = (raw: string) => /^\s*[\\/]/.test(raw);
export const isSkillMd = (path: string) => pathKey(path) === pathKey(SKILL_MD);

// Refusals that name the next step, in the shell's commands
export const noFile = (path: string) => new TranslatedError(() => t('shell.noFile', { path }));
export const notText = (name: string, mime: string) => new TranslatedError(() => t('shell.notText', { name, mime }));
export const noSkillFile = (skill: string, inner: string) => new TranslatedError(() => t('shell.noSkillFile', { path: skillPath(skill, inner), dir: skillPath(skill, '').slice(0, -1) }));

/** Words in a list: "a", "a or b", "a, b or c" */
export const inWords = (xs: string[], last: 'and' | 'or') => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} ${last} ${xs.at(-1)}` : (xs[0] ?? ''));

/**
 * The sites the sandbox reaches on Ask, as a tool's description tells them: not the list itself, so allowing a site
 * leaves what was sent before as it was (a prompt cache keeps serving it); a blocked site is told in the result
 */
export const ALLOWED_SITES = 'only the sites the user allows (the library CDNs, such as cdn.jsdelivr.net, unpkg.com and esm.sh, at first)';

/** What a run or a page gets of a site that refuses the sandbox, in a build with a relay (lib/sandbox/client.ts, refetchThrough) */
export const REFETCH_NOTE = " A GET to an https site that refuses browsers (CORS) is fetched again through the app's fetch page, which asks the user while the request waits.";

/** What a request to a site not allowed gets, and what the user is asked (the sandbox on Ask) */
export const ASKED_SITES = 'a request to another site fails, its error saying so, and the user is asked whether to allow the site: once, always, or all sites from then on';

/** How code in each language reaches the web, as a tool's description tells it */
const REQUESTS: Record<CodeLanguage, string> = { javascript: "node's fetch", python: "Python's requests, urllib or pyodide.http.open_url" };

/**
 * How the commands of these languages (python3, node), and curl, reach the web in a bash line, as the sandbox's network
 * lets them (Settings → Running code); with models' use of the web off (Settings → Web), curl is not there and their
 * code reaches nothing. refetch: a GET a site refuses is fetched again through the app
 */
export function codeReach(languages: CodeLanguage[], reach: SandboxReach, refetch: boolean): string {
  if (reach === 'webOff') return languages.length ? ' The code has no network: the user turned off your use of the web (Settings → Web).' : '';
  if (reach === 'none') return ' They have no network (Settings → Running code).';
  const how = `${inWords([...languages.map((l) => REQUESTS[l]), 'curl'], 'and')} ${languages.length ? 'reach' : 'reaches'}`;
  const again = refetch ? REFETCH_NOTE : '';
  if (reach === 'web') return ` ${how} any https address; a failed request's error says why.${again}`;
  return ` ${how} only the sites the user allows (the library CDNs at first); ${ASKED_SITES}, after the line: the result says which, and the line runs again to reach it.${again}`;
}

/**
 * What the model is told of the sites a run or a tried page asked for that are not allowed, and of the user's answer;
 * again: what it does to reach them ('run it again')
 */
export function blockedText(hosts: string[], answer: SiteAnswer | null, again: string): string {
  const them = hosts.length > 1 ? 'them' : 'it';
  const not = `${inWords(hosts, 'and')} ${hosts.length > 1 ? 'are' : 'is'} not among the sites the sandbox may reach (Settings → Running code), so what asked for ${them} was blocked, and the user was asked whether to allow ${them}.`;
  if (answer === 'once') return `${not} The user allowed ${them} for the next run only: ${again} to reach ${them}.`;
  if (answer === 'always') return `${not} The user added ${them} to the allowed sites: ${again} to reach ${them}.`;
  if (answer === 'all') return `${not} The user allowed every https site from now on: ${again} to reach ${them}.`;
  return `${not} The user did not allow ${them}.`;
}

/** The model's paths as lib/model-path.ts takes them: the working folder, the skills, and the files outside the folder */
export const pathContext = (workDir: string, skills: Pick<SkillFolders, 'list'>, outside: OutsideFiles): PathContext => ({
  workDir,
  skills: skills.list(),
  attachments: outside.files.map((a) => ({ id: a.file.id, name: a.name, own: a.own })),
  moved: outside.moved
});

/** A skill's file by its path in the skill's folder, as paths compare */
export const skillFile = (skills: Pick<SkillFolders, 'files'>, skill: string, inner: string): SkillFile | undefined =>
  skills.files(skill).find((f) => pathKey(f.path) === pathKey(inner));

/** A text file of a skill's folder: its text ('' when it has none) */
export async function skillText(skills: Pick<SkillFolders, 'read'>, skill: string, path: string): Promise<string> {
  const data = await skills.read(skill, path);
  return typeof data === 'string' ? data : data ? data.text() : '';
}

/**
 * A text file's planned new text (path: as the model sees it). skillMd: the skill whose SKILL.md it is, shown by its
 * fields too, and refused when the new text would not make that skill
 */
export const textPlan = (path: string, before: string | null, after: string, skillMd?: string): PlannedChange =>
  skillMd ? { kind: 'text', path, before, after, skill: { before: before === null ? null : parseSkillMd(before), after: skillMdFor(skillMd, after) } } : { kind: 'text', path, before, after };

/** A file a tool found (path: as the model sees it): one of the Files tab (in the working folder, or one of the conversation's outside it), or one of a skill's folder */
export type Found = { store: 'work'; file: FileEntry; path: string } | { store: 'skill'; skill: string; file: SkillFile; path: string };

export const textFound = (f: Found) => (f.store === 'work' ? f.file.kind === 'text' : isTextMime(f.file.mime));

export type ToolContext = ReturnType<typeof toolContext>;

/**
 * What the file tools of one conversation share. skillLoaded: a skill is loaded in it, so its folder is something to
 * work on. scale: the share of their full caps its model's results get (lib/tools/caps.ts)
 */
export function toolContext(deps: FileToolDeps, skillLoaded: boolean, scale = 1) {
  const hasFolder = !!deps.workDir();
  const outside = deps.attachments().files;
  const hasOutside = outside.length > 0;
  /** The relations of the files the tools have to work on now */
  const present: Relation[] = [
    ...(hasFolder ? (['work'] as const) : []),
    ...(skillLoaded ? (['skill', 'skillMd', 'builtin'] as const) : []),
    ...outside.map((a): Relation => (a.own ? 'own' : 'attached'))
  ];
  const ctx = (): PathContext => pathContext(deps.workDir(), deps.skills, deps.attachments());
  const where = <O extends FileOp>(raw: string, op: O, o?: { canAsk?: boolean }) => resolveModelPath(raw, ctx(), op, o);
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
  /**
   * A path parameter's description: with a working folder, the note on it says where paths start; with none, the
   * places a path names (the folder the first file makes, the skills, and the other files unless the path is written)
   */
  const pathParam = (what: string, written: boolean) =>
    hasFolder ? `${what}.` : `${what}: ${inWords([userPlace, '/skills/<name>/…', ...(hasOutside && !written ? ['/attachments/<name>'] : [])], 'or')}.`;
  const PATH = string({ description: pathParam("The file's path", false) });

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
      const a = deps.attachments().files.find((x) => x.file.id === w.id);
      if (!a) throw noFile(raw);
      return { store: 'work', file: a.file, path: attachmentPath(a.name) };
    }
    if (w.store === 'skill') {
      const path = skillPath(w.skill, w.inner);
      const f = skillFile(deps.skills, w.skill, w.inner);
      if (!f) throw noSkillFile(w.skill, w.inner);
      return { store: 'skill', skill: w.skill, file: f, path };
    }
    const rest = isAbsolute(raw) ? undefined : await withoutFolderName(w.inner);
    const f = (await deps.at(w.inner)) ?? (rest ? await deps.at(rest) : undefined);
    if (!f) throw noFile(raw);
    return { store: 'work', file: f, path: userPath(f.path) };
  }

  /** A text file's text */
  const textOf = async (found: Found): Promise<string> =>
    found.store === 'work' ? deps.text(found.file) : skillText(deps.skills, found.skill, found.file.path);

  /** A text file the model may change, with its text, else why not: it is not text, or there is no such file within reach */
  async function findText(raw: string): Promise<{ found: Found; text: string }> {
    const found = await find(raw, 'write');
    if (!textFound(found)) throw notText(found.path, found.file.mime);
    return { found, text: await textOf(found) };
  }

  /** The skill whose SKILL.md a file found is */
  const skillMdIn = (found: Found) => (found.store === 'skill' && isSkillMd(found.file.path) ? found.skill : undefined);

  /** Save a text file's new text; a skill's SKILL.md only when it still makes that skill */
  async function saveText(found: Found, next: string): Promise<{ bytes: number; card: FileToolDetails }> {
    if (next.length > MAX_FILE_CHARS) throw new TranslatedError(() => t('tool.fileTooBig'));
    if (found.store === 'work') {
      const u = await deps.update(found.file.id, next);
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
    return `\nSyntax error${p.inline ? ' in an inline script' : ''} at ${at}: ${p.message}. The file is saved as written: fix it.`;
  }

  return {
    deps,
    scale,
    /** The model's paths now, as the tools resolve them */
    ctx,
    hasFolder,
    hasOutside,
    /** Some file the tools have to work on lets a model do one of these (lib/file-access.ts) */
    offers: (...ops: FileOp[]) => present.some((r) => ops.some((op) => allows(r, op))),
    where,
    asks,
    workPath,
    pathOf,
    shown,
    userPlace,
    pathParam,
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

/**
 * A tool on the file a model names by its `path` argument for an operation: the path is required (an empty one is the
 * model's slip, told so it writes the call again, not saved as untitled.md) and checked against the table before the
 * user is asked (prepare takes the arguments with the path trimmed, and where it resolved), a write asks every time
 * where the table says so, and the tool's card names the path unless the tool says otherwise
 */
export function pathTool<A extends { path: string }, I extends { path: string }, P, O extends FileOp>(
  c: ToolContext,
  op: O,
  {
    args,
    prepare,
    ...tool
  }: Omit<Tool<I, P>, 'parameters' | 'prepare' | 'summarize'> & Partial<Pick<Tool<I, P>, 'summarize'>> & { args: Args<A>; prepare(a: A, w: PathFor<O>): I }
): Tool<I, P> {
  return {
    summarize: (i) => i.path,
    ...(op === 'write' ? { alwaysAsk: (i: I) => c.asks(() => c.where(i.path, 'write').verdict) } : {}),
    ...tool,
    parameters: args.schema,
    prepare(raw) {
      const a = args.parse(raw);
      const path = a.path.trim();
      if (!path) throw new TranslatedError(() => t('tool.missingPath'));
      return prepare({ ...a, path }, c.where(path, op));
    }
  };
}
