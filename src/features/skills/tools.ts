// The skill tools: load_skill loads the body of a skill listed in the system prompt (and lists the files of its folder,
// which file tools reach at /skills/<name>/), run_skill_script runs one of its scripts in the sandbox. They run entirely
// in the browser; nothing is sent out
import type { Skill } from '../../lib/db/schema';
import { skillBlock } from '../../lib/skills/skill';
import { cleanSkillPath, type SkillFile } from '../../lib/skills/files';
import { skillPath } from '../../lib/model-path';
import { t as tm } from '../../lib/messages';
import { cleanFileName, extOf, fileMime, isTextMime, pathKey } from '../../lib/paths';
import { MAX_FILE_BYTES, MAX_FILE_CHARS } from '../../lib/db/files';
import { RUN_TIMEOUT_MS, stoppedText, type ScriptJob, type ScriptResult, type Stopped } from '../../lib/sandbox/client';
import type { Tool } from '../../lib/tools/types';
import { t } from './messages';
import { TranslatedError } from '../../lib/i18n';

export const LOAD_SKILL = 'load_skill';

/** Files of a skill listed at once at most (load_skill's result) */
const LISTED_FILES = 50;

/** The skills there are, for a call that names one there is not */
const unknownSkill = (name: string, names: string[]) =>
  new TranslatedError(() => (names.length ? tm('modelPath.unknownSkill', { name, names: names.join(', ') }) : tm('modelPath.noSkills', { name })));

/** files: a skill's files (none for a built-in one) */
export function makeSkillTool(list: Pick<Skill, 'id' | 'name' | 'body'>[], files: (skillId: string) => Promise<SkillFile[]>): Tool<{ name: string }> {
  const names = list.map((s) => s.name);
  return {
    name: LOAD_SKILL,
    label: t('tool.load'),
    description: 'Load the full instructions of a skill listed under "Skills" in the system prompt.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', enum: names, description: 'The skill name exactly as listed.' } },
      required: ['name']
    },
    risk: 'read',
    summarize: (i) => i.name,
    prepare(raw) {
      const name = (raw as { name?: unknown })?.name;
      if (typeof name !== 'string' || !name) throw new TranslatedError(() => t('tool.missingName'));
      return { name };
    },
    async execute({ name }) {
      const s = list.find((x) => x.name === name);
      if (!s) throw unknownSkill(name, names);
      const own = await files(s.id);
      // After the instructions, so the model knows what the skill has, at the paths file tools take
      const lines = own.slice(0, LISTED_FILES).map((f) => `- ${skillPath(s.name, f.path)} (${isTextMime(f.mime) ? '' : `binary: ${f.mime}, `}${f.bytes} bytes)`);
      const more = own.length > LISTED_FILES ? `\n[${own.length - LISTED_FILES} more; list_files with the pattern "${skillPath(s.name, '**')}" lists them all]` : '';
      const listed = own.length ? `\n\nFiles in ${skillPath(s.name, '')} (${own.length}; read with read_file, change with edit_file, run a .js with run_skill_script):\n${lines.join('\n')}${more}` : '';
      return { content: skillBlock(s) + listed, details: { name: s.name, chars: s.body.length } };
    }
  };
}

const obj = (raw: unknown) => (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {});

/** The skill a call names, among those the tools reach */
function skillOf(deps: ScriptDeps, name: string): Pick<Skill, 'id' | 'name'> {
  const s = deps.skills.find((x) => x.name === name);
  if (s) return s;
  throw unknownSkill(name, deps.skills.map((x) => x.name));
}

/** skill and path as a call gives them: path cleaned inside the skill's folder */
function scriptOf(r: Record<string, unknown>): { skill: string; path: string } {
  const skill = typeof r.skill === 'string' ? r.skill : '';
  if (!skill) throw new TranslatedError(() => t('tool.missingName'));
  const raw = typeof r.path === 'string' ? r.path.trim() : '';
  if (!raw) throw new TranslatedError(() => t('tool.missingPath'));
  return { skill, path: cleanSkillPath(raw) };
}

const SKILL_PARAM = (names: string[]) => ({ type: 'string', enum: names, description: 'The skill, as loaded in this conversation.' });

export const RUN_SKILL_SCRIPT = 'run_skill_script';

/** Where a script finds its skill's files (read-only), and where it starts and writes (the working folder's files given) */
const SKILL_ROOT = '/skill';
const WORK = '/work';
/** Characters of stdout (its start) and of stderr (its end, where errors are) given back to the model */
const STDOUT_CHARS = 8000;
const STDERR_CHARS = 4000;
/** Files written by one run offered for saving at most, and working-folder files given to it */
const MAX_SAVED = 50;
const MAX_INPUTS = 10;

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
  saved?: string[];
  /** The user chose not to save the files it wrote */
  declined?: boolean;
}

export interface ScriptDeps {
  /** The skills whose scripts the model may run: those loaded in the conversation that have files */
  skills: Pick<Skill, 'id' | 'name'>[];
  files(skillId: string): Promise<SkillFile[]>;
  /** A text file's text, else its bytes (undefined when there is no such file) */
  read(skillId: string, path: string): Promise<string | Blob | undefined>;
  /** A file of the conversation by path or id: its path as the model sees it, and its text or bytes (undefined: no such file) */
  input(ref: string): Promise<{ name: string; data: string | Blob } | undefined>;
  /** The libraries these sources require (lib/sandbox/libraries.ts), and the names of all there are */
  libraries(sources: string[]): Promise<Record<string, string>>;
  libraryNames: string[];
  run(job: ScriptJob, signal: AbortSignal): Promise<ScriptResult>;
  /** Which of these working-folder paths a file there has */
  existing(paths: string[]): Promise<Set<string>>;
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

/**
 * run_skill_script: run a JavaScript file of a loaded skill as Node would, in a sandbox worker, then offer the files
 * it wrote to the user to save in the working folder
 */
export function makeRunSkillScriptTool(deps: ScriptDeps): Tool<{ skill: string; path: string; args: string[]; file_ids: string[] }> {
  const libs = deps.libraryNames.length ? `, the libraries ${deps.libraryNames.join(', ')} by name` : '';
  return {
    name: RUN_SKILL_SCRIPT,
    label: t('tool.runScript'),
    description: `Run a JavaScript file of a skill loaded in this conversation, as \`node <path> <args>\` would, in an isolated sandbox with no network and no access to this app, and get back its exit code, what it printed (stdout, stderr) and the files it wrote. It has process (argv, exit, exitCode, env, stdout/stderr.write), console, timers, __dirname, __filename and require or import of fs (sync, callback and promise forms), path, util${libs} and the skill's own .js and .json files by relative path; no other packages, no child processes. Only JavaScript runs here: a .py or .sh script cannot. The skill's files are at ${SKILL_ROOT}/<path> (read-only). The script starts in ${WORK}: the working-folder files given in file_ids are there at their paths, and the files it writes under ${WORK} are offered to the user to save in the working folder at the same paths (the result says what was saved). It is stopped after ${RUN_TIMEOUT_MS / 1000} seconds: then you get what it printed until then, and the files it wrote are discarded.`,
    parameters: {
      type: 'object',
      properties: {
        skill: SKILL_PARAM(deps.skills.map((s) => s.name)),
        path: { type: 'string', description: 'The script\'s path inside the skill\'s folder, e.g. "scripts/fill.js".' },
        args: { type: 'array', items: { type: 'string' }, description: 'Optional. Its command-line arguments (process.argv.slice(2)).' },
        file_ids: { type: 'array', items: { type: 'string' }, description: `Optional. Paths or ids of working-folder files to give it, at most ${MAX_INPUTS}: each is at ${WORK}/<its path>.` }
      },
      required: ['skill', 'path']
    },
    risk: 'exec',
    summarize: (i) => [`${i.skill}/${i.path}`, ...i.args].join(' '),
    prepare(raw) {
      const r = obj(raw);
      const { skill, path } = scriptOf(r);
      if (!isScript(path)) throw new TranslatedError(() => t('script.notJs', { path }));
      const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
      return { skill, path, args: strings(r.args), file_ids: strings(r.file_ids).filter((x) => x.trim()).slice(0, MAX_INPUTS) };
    },
    async execute(i, ctx) {
      const s = skillOf(deps, i.skill);
      const list = await deps.files(s.id);
      const main = list.find((f) => pathKey(f.path) === pathKey(i.path));
      if (!main) throw new TranslatedError(() => t('tool.noFile', { skill: s.name, path: i.path }));
      const files: Record<string, string | Uint8Array> = {};
      const sources: string[] = [];
      for (const f of list) {
        const data = await deps.read(s.id, f.path);
        if (data === undefined) continue;
        files[`${SKILL_ROOT}/${f.path}`] = typeof data === 'string' ? data : new Uint8Array(await data.arrayBuffer());
        if (typeof data === 'string' && /\.[cm]?js$/i.test(f.path)) sources.push(data);
      }
      for (const ref of i.file_ids) {
        const f = await deps.input(ref);
        if (!f) throw new TranslatedError(() => t('script.noInput', { ref }));
        files[`${WORK}/${f.name}`] = typeof f.data === 'string' ? f.data : new Uint8Array(await f.data.arrayBuffer());
      }
      const job: ScriptJob = { main: `${SKILL_ROOT}/${main.path}`, args: i.args, cwd: WORK, files, readOnly: [SKILL_ROOT], libraries: await deps.libraries(sources), libraryNames: deps.libraryNames };
      const r = await deps.run(job, ctx.signal);
      const printed: ScriptPrinted = { code: r.code, stdout: clip(r.stdout, r.stdoutChars, STDOUT_CHARS, 'stdout'), stderr: clip(r.stderr, r.stderrChars, STDERR_CHARS, 'stderr', true) };
      const output = [`stdout:\n${printed.stdout || '(nothing)'}`, ...(printed.stderr ? [`stderr:\n${printed.stderr}`] : [])];
      // Stopped, or the sandbox failed: what it printed until then; what it wrote may be half done, so it is dropped
      if (r.stopped || r.error) {
        const why = r.stopped ? stoppedText(r.stopped) : r.error;
        return {
          content: [`${main.path} of the skill "${s.name}" did not finish: ${why} What it printed until then:`, ...output, 'Files it wrote, if any, were discarded.'].join('\n'),
          isError: true,
          details: { stdout: printed.stdout, stderr: printed.stderr, ...(r.stopped ? { stopped: r.stopped } : { error: r.error }) } satisfies ScriptDetails
        };
      }

      const out = [`Ran ${main.path} of the skill "${s.name}": exit code ${r.code}.`, ...output];
      const details: ScriptDetails = { ...printed };
      // What it wrote under the working directory, as working-folder files: a text, or bytes of the type its name and
      // bytes say, within a file's limit
      const wrote = await Promise.all(
        Object.entries(r.written)
          .filter(([p]) => p.startsWith(`${WORK}/`))
          .map(async ([p, v]) => {
            const path = cleanFileName(p.slice(WORK.length + 1), 'txt');
            const bytes = typeof v === 'string' ? new TextEncoder().encode(v) : v;
            const text = asText(v);
            const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
            const mime = await fileMime(path, blob);
            return { path, bytes: bytes.length, ...(text !== null && isTextMime(mime) ? { text } : { data: blob.slice(0, blob.size, mime), mime }) };
          })
      );
      if (!wrote.length) out.push(`It wrote no files in ${WORK}.`);
      else {
        const fits = (f: (typeof wrote)[number]) => ('text' in f ? f.text!.length <= MAX_FILE_CHARS : f.bytes <= MAX_FILE_BYTES);
        const offered = wrote.filter(fits).slice(0, MAX_SAVED);
        const why = (f: (typeof wrote)[number]) => (fits(f) ? `more than ${MAX_SAVED} files` : 'too large for a file');
        const left = wrote.filter((f) => !offered.some((o) => o.path === f.path));
        out.push(`It wrote ${wrote.length === 1 ? '1 file' : `${wrote.length} files`} in ${WORK}: ${wrote.map((f) => `${f.path} (${f.bytes} bytes)`).join(', ')}.`);
        if (left.length) out.push(`Not offered for saving: ${left.map((f) => `${f.path} (${why(f)})`).join(', ')}.`);
        if (offered.length) {
          const existing = await deps.existing(offered.map((f) => f.path));
          const chosen = await deps.ask(ctx.toolCallId, offered.map((f) => ({ path: f.path, bytes: f.bytes, replaces: existing.has(f.path) })), printed, ctx.signal);
          if (!chosen?.length) {
            details.declined = true;
            out.push('The user chose not to save them in the working folder.');
          } else {
            const saved = await deps.save(
              offered.filter((f) => chosen.includes(f.path)).map((f) => ('text' in f ? { path: f.path, text: f.text! } : { path: f.path, data: f.data!, mime: f.mime! })),
              s.name
            );
            details.saved = saved.flatMap((x) => ('error' in x ? [] : [x.path]));
            const ok = saved.flatMap((x) => ('error' in x ? [] : [`${JSON.stringify(x.path)} (${x.replaced ? 'replaced it' : 'new'})`]));
            const failed = saved.flatMap((x) => ('error' in x ? [`${JSON.stringify(x.path)}: ${x.error}`] : []));
            const unchosen = offered.filter((f) => !chosen.includes(f.path)).map((f) => JSON.stringify(f.path));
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
