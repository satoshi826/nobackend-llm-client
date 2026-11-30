// run_skill_script: run a skill's JavaScript file as Node would, in a sandbox worker, with the skill's folder at
// /skills/<name> (read-only) and the working folder at /user/<folder> (where it starts), then offer the files it wrote
// there to the user to save. Pure definition: storage comes in through ScriptDeps
import { cleanFileName, extOf, fileMime, isTextMime, pathKey } from '../../lib/paths';
import { isSkillPath, resolveModelPath, skillPath, userPath } from '../../lib/model-path';
import { MAX_FILE_BYTES, MAX_FILE_CHARS } from '../../lib/db/files';
import { RUN_TIMEOUT_MS, stoppedText, type ScriptJob, type ScriptResult, type Stopped } from '../../lib/sandbox/client';
import type { Tool } from '../../lib/tools/types';
import { formatBytes, formatNumber, TranslatedError } from '../../lib/i18n';
import type { FolderEntry, SkillFolders } from './tools';
import { t } from './messages';

export const RUN_SKILL_SCRIPT = 'run_skill_script';

/** Where nothing may be written: every skill's folder */
const SKILLS_ROOT = '/skills';
/** Characters of stdout (its start) and of stderr (its end, where errors are) given back to the model */
const STDOUT_CHARS = 8000;
const STDERR_CHARS = 4000;
/** Files written by one run offered for saving at most */
const MAX_SAVED = 50;
/** The working folder given to a run at most: a larger one is read and decrypted on every run */
export const MAX_MOUNT_FILES = 1000;
export const MAX_MOUNT_BYTES = 50 * 1024 * 1024;

const isScript = (path: string) => ['js', 'cjs', 'mjs'].includes(extOf(path));

/** A file a script wrote that may be saved in the working folder */
export interface ScriptOutputFile {
  /** Its path in the working folder */
  path: string;
  bytes: number;
  /** A file of the working folder has this path: saving gives it this content */
  replaces: boolean;
}

/** What a run printed, as the card shows it (cut as the model gets it) */
export interface ScriptPrinted {
  code: number;
  stdout: string;
  stderr: string;
}

/** What the card of a run shows once it ended */
export interface ScriptDetails extends Partial<ScriptPrinted> {
  /** It was stopped before it ended: what it printed is what it printed until then, and what it wrote is dropped */
  stopped?: Stopped;
  /** The sandbox failed */
  error?: string;
  /** Paths in the working folder */
  saved?: string[];
  /** The user chose not to save the files it wrote */
  declined?: boolean;
}

export interface ScriptDeps {
  /** The working folder as it is now ('todo-app/'; '' before its first file) */
  workDir(): string;
  /** The files in the working folder */
  list(): Promise<FolderEntry[]>;
  /** A working-folder file's text, else its bytes (undefined when there is no such file) */
  read(path: string): Promise<string | Blob | undefined>;
  skills: Pick<SkillFolders, 'list' | 'files' | 'read'>;
  /** The libraries these sources require (lib/sandbox/libraries.ts), and the names of all there are */
  libraries(sources: string[]): Promise<Record<string, string>>;
  libraryNames: string[];
  run(job: ScriptJob, signal: AbortSignal): Promise<ScriptResult>;
  /** Ask the user, on the call's card, which files to save: the paths chosen, or null (declined, or stopped) */
  ask(toolCallId: string, files: ScriptOutputFile[], printed: ScriptPrinted, signal: AbortSignal): Promise<string[] | null>;
  /**
   * Save files in the working folder (named `folder` when this makes it), a text or bytes of a type: each one's path
   * and whether it replaced a file, or why it was not saved
   */
  save(files: ({ path: string; text: string } | { path: string; data: Blob; mime: string })[], folder: string): Promise<({ path: string; replaced: boolean } | { path: string; error: string })[]>;
}

/** Text cut to `max` characters, keeping its start (or end), with a note on how much there was */
function clip(text: string, total: number, max: number, what: string, keepEnd = false): string {
  if (total <= max && text.length <= max) return text;
  return keepEnd ? `[the first ${total - max} characters of ${what} are left out]\n${text.slice(-max)}` : `${text.slice(0, max)}\n[${what} is cut at ${max} of its ${total} characters]`;
}

/** A file's bytes as text, when they are UTF-8 with no NUL (as a working-folder file can hold), else null */
function asText(v: string | Uint8Array): string | null {
  if (typeof v === 'string') return v;
  if (v.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(v);
  } catch {
    return null;
  }
}

const sandboxData = async (data: string | Blob) => (typeof data === 'string' ? data : new Uint8Array(await data.arrayBuffer()));

export function makeRunSkillScriptTool(deps: ScriptDeps): Tool<{ path: string; args: string[] }> {
  const libs = deps.libraryNames.length ? `, the libraries ${deps.libraryNames.join(', ')} by name` : '';
  const folder = deps.workDir();
  const starts = folder
    ? `The script starts in the working folder, ${userPath(folder).slice(0, -1)}, with all its files, so the paths it prints work with the file tools; the files it writes there are offered to the user to save (the result says what was saved).`
    : 'The script starts in /user/<skill name>, empty; the files it writes there are offered to the user to save, which makes that the working folder (the result says what was saved).';
  /** The skill a script path names: refused when it is not a skill's .js, .cjs or .mjs file */
  const scriptOf = (raw: string) => {
    if (!isSkillPath(raw)) throw new TranslatedError(() => t('script.notSkill', { path: raw }));
    const w = resolveModelPath(raw, { workDir: deps.workDir(), skills: deps.skills.list(), attachments: [] }, 'read');
    if (w.store !== 'skill') throw new TranslatedError(() => t('script.notSkill', { path: raw }));
    const path = skillPath(w.skill, w.inner);
    if (!isScript(w.inner)) throw new TranslatedError(() => t('script.notJs', { path }));
    return { skill: w.skill, inner: w.inner, path };
  };
  return {
    name: RUN_SKILL_SCRIPT,
    label: t('script.label'),
    description: `Run a skill's JavaScript file (/skills/<name>/….js) as \`node <path> <args>\` would, in an isolated sandbox with no network and no access to this app, and get back its exit code, what it printed (stdout, stderr) and the files it wrote. It has process (argv, exit, exitCode, env, stdout/stderr.write), console, timers, __dirname, __filename and require or import of fs (sync, callback and promise forms), path, util${libs} and the skill's own .js and .json files by relative path; no other packages, no child processes. Only JavaScript runs here: a .py or .sh script cannot. The skill's folder is at its path, read-only. ${starts} It is stopped after ${RUN_TIMEOUT_MS / 1000} seconds: then you get what it printed until then, and the files it wrote are discarded.`,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The script\'s path, e.g. "/skills/form-filler/scripts/fill.js".' },
        args: { type: 'array', items: { type: 'string' }, description: 'Optional. Its command-line arguments (process.argv.slice(2)).' }
      },
      required: ['path']
    },
    risk: 'exec',
    summarize: (i) => [i.path, ...i.args].join(' '),
    prepare(raw) {
      const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const path = typeof r.path === 'string' ? r.path.trim() : '';
      if (!path) throw new TranslatedError(() => t('tool.missingPath'));
      return { path: scriptOf(path).path, args: Array.isArray(r.args) ? r.args.filter((x): x is string => typeof x === 'string') : [] };
    },
    async execute(i, ctx) {
      const s = scriptOf(i.path);
      const own = deps.skills.files(s.skill);
      const main = own.find((f) => pathKey(f.path) === pathKey(s.inner));
      if (!main) throw new TranslatedError(() => t('tool.noSkillFile', { path: s.path, pattern: skillPath(s.skill, '**') }));
      const files: Record<string, string | Uint8Array> = {};
      const sources: string[] = [];
      for (const f of own) {
        const data = await deps.skills.read(s.skill, f.path);
        if (data === undefined) continue;
        files[skillPath(s.skill, f.path)] = await sandboxData(data);
        if (typeof data === 'string' && isScript(f.path)) sources.push(data);
      }
      // The whole working folder, where it starts (one named after the skill, empty, before there is one)
      const dir = deps.workDir();
      const cwd = userPath(dir || `${s.skill}/`).slice(0, -1);
      const listing = dir ? await deps.list() : [];
      const total = listing.reduce((n, e) => n + e.bytes, 0);
      if (listing.length > MAX_MOUNT_FILES || total > MAX_MOUNT_BYTES)
        throw new TranslatedError(() => t('script.folderTooBig', { files: formatNumber(listing.length), size: formatBytes(total), maxFiles: formatNumber(MAX_MOUNT_FILES), maxSize: formatBytes(MAX_MOUNT_BYTES) }));
      for (const e of listing) {
        const data = await deps.read(e.path);
        if (data !== undefined) files[`${cwd}/${e.path}`] = await sandboxData(data);
      }
      const job: ScriptJob = { main: s.path, args: i.args, cwd, files, readOnly: [SKILLS_ROOT], libraries: await deps.libraries(sources), libraryNames: deps.libraryNames };
      const r = await deps.run(job, ctx.signal);
      const printed: ScriptPrinted = { code: r.code, stdout: clip(r.stdout, r.stdoutChars, STDOUT_CHARS, 'stdout'), stderr: clip(r.stderr, r.stderrChars, STDERR_CHARS, 'stderr', true) };
      const output = [`stdout:\n${printed.stdout || '(nothing)'}`, ...(printed.stderr ? [`stderr:\n${printed.stderr}`] : [])];
      // Stopped, or the sandbox failed: what it printed until then; what it wrote may be half done, so it is dropped
      if (r.stopped || r.error) {
        const why = r.stopped ? stoppedText(r.stopped) : r.error;
        return {
          content: [`${s.path} did not finish: ${why} What it printed until then:`, ...output, 'Files it wrote, if any, were discarded.'].join('\n'),
          isError: true,
          details: { stdout: printed.stdout, stderr: printed.stderr, ...(r.stopped ? { stopped: r.stopped } : { error: r.error }) } satisfies ScriptDetails
        };
      }

      const out = [`Ran ${s.path}: exit code ${r.code}.`, ...output];
      const details: ScriptDetails = { ...printed };
      const written = Object.entries(r.written);
      const elsewhere = written.map(([p]) => p).filter((p) => !p.startsWith(`${cwd}/`));
      // What it wrote in the working folder, as its files: a text, or bytes of the type its name and bytes say, within
      // a file's limit
      const wrote = await Promise.all(
        written
          .filter(([p]) => p.startsWith(`${cwd}/`))
          .map(async ([p, v]) => {
            const path = cleanFileName(p.slice(cwd.length + 1), 'txt');
            const bytes = typeof v === 'string' ? new TextEncoder().encode(v) : v;
            const text = asText(v);
            const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
            const mime = await fileMime(path, blob);
            return { path, bytes: bytes.length, ...(text !== null && isTextMime(mime) ? { text } : { data: blob.slice(0, blob.size, mime), mime }) };
          })
      );
      /** A path of the working folder as the model sees it (the folder saving made, which may be named otherwise) */
      const shown = (path: string) => JSON.stringify(deps.workDir() ? userPath(deps.workDir() + path) : `${cwd}/${path}`);
      if (!wrote.length) out.push(`It wrote no files in ${cwd}.`);
      else out.push(`It wrote ${wrote.length === 1 ? '1 file' : `${wrote.length} files`}: ${wrote.map((f) => `${cwd}/${f.path} (${f.bytes} bytes)`).join(', ')}.`);
      if (elsewhere.length) out.push(`Not offered for saving, being outside the working folder: ${elsewhere.join(', ')}.`);
      if (wrote.length) {
        const fits = (f: (typeof wrote)[number]) => ('text' in f ? f.text!.length <= MAX_FILE_CHARS : f.bytes <= MAX_FILE_BYTES);
        const offered = wrote.filter(fits).slice(0, MAX_SAVED);
        const why = (f: (typeof wrote)[number]) => (fits(f) ? `more than ${MAX_SAVED} files` : 'too large for a file');
        const left = wrote.filter((f) => !offered.some((o) => o.path === f.path));
        if (left.length) out.push(`Not offered for saving: ${left.map((f) => `${cwd}/${f.path} (${why(f)})`).join(', ')}.`);
        if (offered.length) {
          const had = new Set(listing.map((e) => pathKey(e.path)));
          const chosen = await deps.ask(ctx.toolCallId, offered.map((f) => ({ path: f.path, bytes: f.bytes, replaces: had.has(pathKey(f.path)) })), printed, ctx.signal);
          if (!chosen?.length) {
            details.declined = true;
            out.push('The user chose not to save them in the working folder.');
          } else {
            const saved = await deps.save(
              offered.filter((f) => chosen.includes(f.path)).map((f) => ('text' in f ? { path: f.path, text: f.text! } : { path: f.path, data: f.data!, mime: f.mime! })),
              s.skill
            );
            details.saved = saved.flatMap((x) => ('error' in x ? [] : [x.path]));
            const ok = saved.flatMap((x) => ('error' in x ? [] : [`${shown(x.path)} (${x.replaced ? 'replaced it' : 'new'})`]));
            const failed = saved.flatMap((x) => ('error' in x ? [`${shown(x.path)}: ${x.error}`] : []));
            const unchosen = offered.filter((f) => !chosen.includes(f.path)).map((f) => shown(f.path));
            if (ok.length) out.push(`Saved in the working folder: ${ok.join(', ')}.`);
            if (unchosen.length) out.push(`The user chose not to save: ${unchosen.join(', ')}.`);
            if (failed.length) out.push(`Could not save: ${failed.join('; ')}.`);
          }
        }
      }
      return { content: out.join('\n'), isError: r.code !== 0, details };
    }
  };
}
