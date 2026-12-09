// run_javascript: run JavaScript as Node would, in a sandbox worker (or on the sandbox page, for code that needs the
// DOM): code given inline as `node -e` runs it, or a .js file by its path as `node <path>` runs it. It starts in the
// working folder at /user/<folder> (with none yet, in an empty /tmp), with every file a model reaches: the folder's,
// the skills' at /skills/<name>/ and the conversation's other files at /attachments/ (read-only where file tools may
// not write without asking: lib/model-path.ts READ_ONLY_TOPS); then the files it wrote in the working folder are
// offered to the user to save. Pure definition: storage comes in through ScriptDeps
import type { FileEntry } from '../../lib/db/catalog';
import { cleanFileName, extOf, fileMime, isTextMime, pathKey } from '../../lib/paths';
import { attachmentPath, READ_ONLY_TOPS, resolveModelPath, skillPath, userPath } from '../../lib/model-path';
import { MAX_FILE_BYTES, MAX_FILE_CHARS } from '../../lib/db/files';
import { stoppedText, type SandboxReach, type ScriptJob, type ScriptResult, type SiteAnswer, type Stopped } from '../../lib/sandbox/client';
import type { Tool } from '../../lib/tools/types';
import { formatBytes, formatNumber, TranslatedError } from '../../lib/i18n';
import { outsideNames, type FolderEntry, type OutsideFiles, type SitesAsked, type SkillFolders } from './tools';
import { ALLOWED_SITES, blockedText, REFETCH_NOTE } from './tools/context';
import { t } from './messages';
import { scaled } from '../../lib/tools/caps';
import { RUN_JAVASCRIPT } from './tools/names';

export { RUN_JAVASCRIPT };

/** A script path that names no file: the next step names the shell's commands */
const noScript = (path: string) => new TranslatedError(() => t('shell.scriptNoFile', { path }));

/** Where a run starts in a conversation with no working folder yet: an empty folder, which is not kept */
const NO_FOLDER_CWD = '/tmp';
/**
 * Characters of stdout and of stderr given back to the model, for a large context (lib/tools/caps.ts): their start and
 * their end, stdout's start the larger part (what it is), stderr's end (the error that stopped it)
 */
const STDOUT_CHARS = 8000;
const STDERR_CHARS = 4000;
/** Files written by one run offered for saving at most */
const MAX_SAVED = 50;
/** The files given to a run at most: they are read and decrypted on every run */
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
  /** Sites not allowed that it asked for, and what the user answered */
  sites?: SitesAsked;
}

export interface ScriptDeps {
  /** The working folder as it is now ('todo-app/'; '' before its first file) */
  workDir(): string;
  /** The files in the working folder */
  list(): Promise<FolderEntry[]>;
  /** A working-folder file's text, else its bytes (undefined when there is no such file) */
  read(path: string): Promise<string | Blob | undefined>;
  /** The conversation's files outside the working folder, as they are now */
  attachments(): OutsideFiles;
  /** Such a file's text, else its bytes */
  data(f: FileEntry): Promise<string | Blob>;
  skills: Pick<SkillFolders, 'list' | 'files' | 'read'>;
  /** The libraries these sources require (lib/sandbox/libraries.ts), and the names of all there are */
  libraries(sources: string[]): Promise<Record<string, string>>;
  libraryNames: string[];
  /** What its run reaches (Settings → Running code), as its description tells */
  reach: SandboxReach;
  /** A GET its site refuses (CORS) is fetched again through the app (a build with a relay) */
  refetch: boolean;
  /** dom: on the sandbox page, with document and DOMParser */
  run(job: ScriptJob, o: { dom: boolean; signal: AbortSignal }): Promise<ScriptResult>;
  /** Ask the user, on the call's card, about sites not allowed that the run asked for, and do as they answer: their answer, or null when stopped */
  askSites(toolCallId: string, hosts: string[], signal: AbortSignal): Promise<SiteAnswer | null>;
  /** Ask the user, on the call's card, which files to save: the paths chosen, or null (declined, or stopped) */
  ask(toolCallId: string, files: ScriptOutputFile[], printed: ScriptPrinted, signal: AbortSignal): Promise<string[] | null>;
  /** Save files in the working folder, a text or bytes of a type: each one's path and whether it replaced a file, or why it was not saved */
  save(files: ({ path: string; text: string } | { path: string; data: Blob; mime: string })[]): Promise<({ path: string; replaced: boolean } | { path: string; error: string })[]>;
  /** The share of the full output caps the model's results get (lib/tools/caps.ts) */
  scale: number;
}

const isHigh = (c: number) => c >= 0xd800 && c < 0xdc00;
const isLow = (c: number) => c >= 0xdc00 && c < 0xe000;

/**
 * Text of `total` characters (its first and its last ones, when the sandbox kept only those) cut to `max`: its start
 * (the `head` share of them) and its end, with a line between saying how much was left out and how to see the rest. Each
 * part ends at a line break where that keeps three quarters of it, else between whole characters
 */
function clip(text: string, total: number, max: number, what: string, head: number): string {
  if (total <= max && text.length <= max) return text;
  let h = Math.ceil(max * head);
  const line = text.lastIndexOf('\n', h - 1) + 1;
  if (line >= h * 0.75) h = line;
  else if (isHigh(text.charCodeAt(h - 1))) h--;
  let t = Math.max(h, text.length - (max - Math.ceil(max * head)));
  const next = text.indexOf('\n', t) + 1;
  if (next > 0 && next - t <= (text.length - t) / 4) t = next;
  else if (isLow(text.charCodeAt(t))) t++;
  const start = text.slice(0, h);
  return `${start}${start && !start.endsWith('\n') ? '\n' : ''}[… ${total - h - (text.length - t)} characters of ${what} left out; print only the part you need, or a summary]\n${text.slice(t)}`;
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

/** What run_javascript runs: code given inline, or a file by its path as the model sees it */
export type RunInput = ({ code: string } | { path: string }) & { args: string[]; dom: boolean };

/** What a run of a file by its path runs, for its approval card: the file, with its text to read */
export interface PlannedScript {
  path: string;
  bytes: number;
  text(): Promise<string>;
}

/** A file a run gets, by its path in the run, read when it is given */
interface Mounted {
  path: string;
  bytes: number;
  read(): Promise<string | Blob | undefined>;
}

export function makeRunJavaScriptTool(deps: ScriptDeps): Tool<RunInput> {
  const libs = deps.libraryNames.length ? `, the libraries ${deps.libraryNames.join(', ')} by name` : '';
  const network =
    deps.reach === 'none'
      ? ''
      : deps.reach === 'web'
        ? " Its fetch reaches any https address, and an ES module can import a package from a CDN (import x from 'https://esm.sh/<package>')."
        : ` Its fetch and imports reach ${ALLOWED_SITES}, and an ES module can import a package from a CDN among them by its https address; a request to another site fails, and the user is asked whether to allow it.`;
  const refetched = deps.refetch && deps.reach !== 'none' ? REFETCH_NOTE : '';
  /**
   * A file to run, by the path the model gave: its path as the model sees it, the skill it is in, and its size and
   * text (undefined: there is no such file); else why it cannot run: not a .js, .cjs or .mjs file
   */
  const scriptPath = (raw: string) => {
    const outside = deps.attachments();
    const w = resolveModelPath(raw, { workDir: deps.workDir(), skills: deps.skills.list(), ...outsideNames(outside) }, 'read');
    const a = w.store === 'attachment' ? outside.files.find((x) => x.file.id === w.id)! : undefined;
    const path = w.store === 'work' ? userPath(deps.workDir() + w.inner) : w.store === 'skill' ? skillPath(w.skill, w.inner) : attachmentPath(a!.name);
    if (!isScript(path)) throw new TranslatedError(() => t('script.notJs', { path }));
    const file = async (): Promise<{ bytes: number; data: string | Blob } | undefined> => {
      if (a) return { bytes: a.file.bytes, data: await deps.data(a.file) };
      const entry = w.store === 'skill' ? deps.skills.files(w.skill).find((f) => pathKey(f.path) === pathKey(w.inner)) : w.store === 'work' ? (await deps.list()).find((e) => pathKey(e.path) === pathKey(w.inner)) : undefined;
      const data = entry && (w.store === 'skill' ? await deps.skills.read(w.skill, entry.path) : await deps.read(entry.path));
      return entry && data !== undefined ? { bytes: entry.bytes, data } : undefined;
    };
    return { path, skill: w.store === 'skill' ? w.skill : undefined, file };
  };
  return {
    name: RUN_JAVASCRIPT,
    label: t('script.label'),
    description: `Run JavaScript as Node runs it, in an isolated sandbox${deps.reach === 'none' ? ' with no network' : ''}: code inline as \`node -e\` runs it, or a .js file by its path as \`node <path> <args>\` does. Use it for exact arithmetic, statistics, date math and data processing instead of working them out in your head, to try code on a file, and to run a skill's scripts. It has Node's process, console, timers, fs, path, util and url${libs} by require or import, and .js and .json files by relative path; with dom: true, also document and DOMParser; no other packages or child processes.${network}${refetched} It starts in the working folder, with its files; /skills/<name>/ and /attachments/ are there too. What it writes in the working folder is offered to the user to save.`,
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'The JavaScript to run. Give code or path.' },
        path: { type: 'string', description: 'A .js file to run instead.' },
        args: { type: 'array', items: { type: 'string' }, description: 'Optional, with path: its command-line arguments (process.argv.slice(2)).' },
        dom: { type: 'boolean', description: 'Optional. true for document and DOMParser.' }
      }
    },
    risk: 'exec',
    // A file run by its path is shown as the file, its text one press away: code given inline is on the card itself
    async plan(i): Promise<PlannedScript | undefined> {
      if (!('path' in i)) return undefined;
      const f = await scriptPath(i.path).file();
      if (!f) throw noScript(i.path);
      return { path: i.path, bytes: f.bytes, text: async () => (typeof f.data === 'string' ? f.data : f.data.text()) };
    },
    summarize: (i) => ('code' in i ? (i.code.split('\n').find((l) => l.trim()) ?? '') : [i.path, ...i.args].join(' ')),
    prepare(raw) {
      const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const code = typeof r.code === 'string' && r.code.trim() ? r.code : '';
      const path = typeof r.path === 'string' ? r.path.trim() : '';
      if (!code === !path) throw new TranslatedError(() => t('script.codeOrPath'));
      const rest = { args: Array.isArray(r.args) ? r.args.filter((x): x is string => typeof x === 'string') : [], dom: r.dom === true };
      return code ? { code, ...rest } : { path: scriptPath(path).path, ...rest };
    },
    async execute(i, ctx) {
      const script = 'path' in i ? scriptPath(i.path) : undefined;
      // The working folder, where it starts
      const dir = deps.workDir();
      const cwd = dir ? userPath(dir).slice(0, -1) : NO_FOLDER_CWD;
      const listing = dir ? await deps.list() : [];
      const total = listing.reduce((n, e) => n + e.bytes, 0);
      if (listing.length > MAX_MOUNT_FILES || total > MAX_MOUNT_BYTES)
        throw new TranslatedError(() => t('script.folderTooBig', { files: formatNumber(listing.length), size: formatBytes(total), maxFiles: formatNumber(MAX_MOUNT_FILES), maxSize: formatBytes(MAX_MOUNT_BYTES) }));
      const mounted: Mounted[] = listing.map((e) => ({ path: `${cwd}/${e.path}`, bytes: e.bytes, read: () => deps.read(e.path) }));
      // Then the skills' files and the conversation's others, the script's own skill first and the rest smaller first,
      // as many as the run takes
      const others: Mounted[] = [
        ...deps.skills.list().flatMap((s) => deps.skills.files(s.name).map((f) => ({ path: skillPath(s.name, f.path), bytes: f.bytes, own: s.name === script?.skill, read: () => deps.skills.read(s.name, f.path) }))),
        ...deps.attachments().files.map((a) => ({ path: attachmentPath(a.name), bytes: a.file.bytes, own: false, read: () => deps.data(a.file) }))
      ].sort((a, b) => Number(b.own) - Number(a.own) || a.bytes - b.bytes);
      let bytes = total;
      const notGiven: string[] = [];
      for (const m of others) {
        if (mounted.length < MAX_MOUNT_FILES && bytes + m.bytes <= MAX_MOUNT_BYTES) {
          mounted.push(m);
          bytes += m.bytes;
        } else notGiven.push(m.path);
      }
      // The file as it is named among them (a path compares as paths do)
      const main = script && mounted.find((m) => pathKey(m.path) === pathKey(script.path))?.path;
      if (script && !main) throw noScript(script.path);
      const files: Record<string, string | Uint8Array> = {};
      const sources = 'code' in i ? [i.code] : [];
      for (const m of mounted) {
        const data = await m.read();
        if (data === undefined) continue;
        files[m.path] = await sandboxData(data);
        if (typeof data === 'string' && isScript(m.path)) sources.push(data);
      }
      const run = { args: i.args, cwd, files, readOnly: [...READ_ONLY_TOPS], libraries: await deps.libraries(sources), libraryNames: deps.libraryNames };
      const r = await deps.run('code' in i ? { code: i.code, ...run } : { main: main!, ...run }, { dom: i.dom, signal: ctx.signal });
      const what = main ?? 'The code';
      const sites = r.blocked && { hosts: r.blocked, answer: await deps.askSites(ctx.toolCallId, r.blocked, ctx.signal) };
      const blocked = sites ? [blockedText(sites.hosts, sites.answer, 'run it again')] : [];
      const printed: ScriptPrinted = {
        code: r.code,
        stdout: clip(r.stdout, r.stdoutChars, scaled(STDOUT_CHARS, deps.scale, 800), 'stdout', 2 / 3),
        stderr: clip(r.stderr, r.stderrChars, scaled(STDERR_CHARS, deps.scale, 400), 'stderr', 1 / 3)
      };
      const output = [`stdout:\n${printed.stdout || '(nothing)'}`, ...(printed.stderr ? [`stderr:\n${printed.stderr}`] : [])];
      const past = notGiven.length ? [`Not given to it, past the ${formatNumber(MAX_MOUNT_FILES)} files or ${formatBytes(MAX_MOUNT_BYTES)} a run gets: ${notGiven.join(', ')}.`] : [];
      // Stopped, or the sandbox failed: what it printed until then; what it wrote may be half done, so it is dropped
      if (r.stopped || r.error) {
        const why = r.stopped ? stoppedText(r.stopped) : r.error;
        return {
          content: [`${what} did not finish: ${why} What it printed until then:`, ...output, ...blocked, 'Files it wrote, if any, were discarded.', ...past].join('\n'),
          isError: true,
          details: { stdout: printed.stdout, stderr: printed.stderr, ...(r.stopped ? { stopped: r.stopped } : { error: r.error }), ...(sites ? { sites } : {}) } satisfies ScriptDetails
        };
      }

      const out = [`${main ? `Ran ${main}` : 'Ran the code'}: exit code ${r.code}.`, ...output, ...blocked, ...past];
      const details: ScriptDetails = { ...printed, ...(sites ? { sites } : {}) };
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
      /** A path of the working folder as the model sees it */
      const shown = (path: string) => JSON.stringify(userPath(deps.workDir() + path));
      if (!wrote.length) out.push(dir ? `It wrote no files in ${cwd}.` : 'It wrote no files.');
      else out.push(`It wrote ${wrote.length === 1 ? '1 file' : `${wrote.length} files`}: ${wrote.map((f) => `${cwd}/${f.path} (${f.bytes} bytes)`).join(', ')}.`);
      if (elsewhere.length) out.push(`Not offered for saving, being outside the working folder: ${elsewhere.join(', ')}.`);
      // Saved only into a working folder the model made by naming it. With none, a run that wrote files or failed (a
      // file it reads may be missing) is told where it ran and how the folder is made; one that only printed is not
      const noFolder = `there is no working folder yet, so it started in ${cwd}, an empty folder that is not kept. Write, copy or fetch its first file into /user/<folder>/<path> to make it, naming <folder> after what you are making, then run this again: it starts there, with the folder's files.`;
      if (!dir && wrote.length) out.push(`Not offered for saving: ${noFolder}`);
      else if (!dir && r.code !== 0) out.push(`If it failed because a file is missing: ${noFolder}`);
      else if (wrote.length) {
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
            const saved = await deps.save(offered.filter((f) => chosen.includes(f.path)).map((f) => ('text' in f ? { path: f.path, text: f.text! } : { path: f.path, data: f.data!, mime: f.mime! })));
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
