// The pages' files: the builds of the CLI's page, the key vault and the fetch page (cli/build.ts), each in a folder of its
// name, served to its origin with the headers of its _headers
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import type { Answer } from './files.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.wasm': 'application/wasm'
};

interface Rule {
  paths: RegExp;
  headers: [string, string][];
}

/** A page's _headers (Cloudflare's format): each rule's paths, and the headers it adds */
function rulesOf(file: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    if (!line.startsWith(' ')) rules.push({ paths: new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`), headers: [] });
    else {
      const [, name = '', value = ''] = /^\s+([^:]+):\s*(.*)$/.exec(line) ?? [];
      rules.at(-1)?.headers.push([name, value]);
    }
  }
  return rules;
}

/** The app's origin shows the CLI's page (cli/page/), where its build puts it */
const APP_PAGE = '/cli/page/index.html';

/** The files of the pages built in `web`, by address; undefined when there are none */
export function siteOf(web: string): ((url: URL) => Promise<Answer>) | undefined {
  const pages = ['app', 'vault', 'fetch'];
  if (!pages.every((p) => existsSync(join(web, p, '_headers')))) return undefined;
  const rules = new Map(pages.map((p) => [p, rulesOf(join(web, p, '_headers'))]));
  return async (url) => {
    const page = url.hostname.split('.')[0] ?? '';
    const own = rules.get(page);
    if (!own) return { status: 404 };
    const root = join(web, page);
    const at = decodeURIComponent(url.pathname);
    const path = resolve(root, `.${page === 'app' && at === '/' ? APP_PAGE : at.endsWith('/') ? `${at}index.html` : at}`);
    const body = path.startsWith(root + sep) ? await readFile(path).catch(() => undefined) : undefined;
    if (!body) return { status: 404 };
    return { status: 200, headers: { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', ...Object.fromEntries(own.filter((r) => r.paths.test(at)).flatMap((r) => r.headers)) }, body };
  };
}
