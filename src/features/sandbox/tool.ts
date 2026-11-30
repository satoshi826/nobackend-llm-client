// run_javascript: lets a chat model run JavaScript in the sandbox (sandbox/sandbox.html) and read what it printed.
// No network and no access to the app; files of the conversation can be handed in, read-only.
import type { Tool } from '../../lib/tools/types';
import { RUN_TIMEOUT_MS, runJavaScript, runText } from '../../lib/sandbox/client';
import { t } from './messages';
import { TranslatedError } from '../../lib/i18n';

export const RUN_JAVASCRIPT = 'run_javascript';
/** Characters of output given back to the model */
const MAX_OUTPUT = 20_000;

export interface RunInput {
  code: string;
  /** Files to read as `files`, by path or id, as the model gave them */
  paths: string[];
  dom: boolean;
}

/**
 * A text file of the conversation by path or id, as file tools take them (undefined when there is none); throws a
 * TranslatedError that says what to name instead for a path out of reach
 */
export type FileReader = (path: string) => Promise<{ text: string } | undefined>;

export function makeRunJavaScriptTool(readFile: FileReader): Tool<RunInput> {
  return {
    name: RUN_JAVASCRIPT,
    get label() {
      return t('tool.label');
    },
    description: `Run JavaScript in an isolated sandbox and get back what it printed with console.log and the value it returned. Use it for exact arithmetic, statistics, date math and data processing instead of working them out in your head, and to try code on a file in the working folder (e.g. a scraper on an HTML page saved with fetch_file). The code runs as the body of an async function: use \`return\` for the result and \`await\` freely. Files named in paths are readable as \`files\` ({ [path as given]: text }); set dom to true when the code needs DOMParser (to parse HTML). There is no network and no access to the user's other files or this app, so put any other data the code needs into the code. It is stopped after ${RUN_TIMEOUT_MS / 1000} seconds, and you then get what it printed until then (with dom, nothing).`,
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'The JavaScript to run, as the body of an async function (end with `return value` to get a result back).' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Optional. Paths or ids of text files of the conversation to read as `files`, at most 10.' },
        dom: { type: 'boolean', description: 'Optional. true to have DOMParser and document (for parsing HTML); default false.' }
      },
      required: ['code']
    },
    risk: 'exec',
    summarize: (i) => i.code.split('\n').find((l) => l.trim()) ?? '',
    prepare(raw) {
      const r = (raw ?? {}) as { code?: unknown; paths?: unknown; dom?: unknown };
      const code = typeof r.code === 'string' ? r.code : '';
      if (!code.trim()) throw new TranslatedError(() => t('tool.noCode'));
      const paths = Array.isArray(r.paths) ? r.paths.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 10) : [];
      return { code, paths, dom: r.dom === true };
    },
    async execute(i, ctx) {
      const files: Record<string, string> = {};
      for (const path of i.paths) {
        const f = await readFile(path);
        if (!f) return { content: `No text file ${JSON.stringify(path)} in this conversation's working folder or attachments: list_files lists the folder's files.`, isError: true, details: { output: '', failed: true } };
        files[path] = f.text;
      }
      const r = await runJavaScript(i.code, { files, dom: i.dom, signal: ctx.signal });
      const text = runText(r) || '(no output)';
      return {
        content: text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n[output cut at ${MAX_OUTPUT} characters]` : text,
        isError: !!r.error,
        details: { output: text.slice(0, MAX_OUTPUT), failed: !!r.error }
      };
    }
  };
}
