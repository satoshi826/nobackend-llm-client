// Which files of the folders a line reaches a script brings in by importing them, found from its text before it runs,
// for the approval card: static imports, require() and import() of a name written out, and what those files import in turn
import { resolvePath } from '../src/lib/shell/args';
import type { CodeFile, CodeScript } from './shell-protocol';

const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
const inside = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);

const JS_IMPORT = /\b(?:import|export)\b[\w\s{},*$]*?\bfrom\s*(['"])([^'"\n]+)\1|\bimport\s*(['"])([^'"\n]+)\3|\b(?:import|require)\s*\(\s*(['"])([^'"\n]+)\5/g;
/** A name worked out as the code runs, or code made there */
const JS_LATER = /\b(?:import|require)\s*\(\s*(?!\s|(['"])[^'"\n]+\1\s*[,)])|\beval\s*\(|\bnew\s+Function\b|\bcreateRequire\b/;
const PY_LATER = /\b(?:importlib|__import__|runpy)\b|\bsys\.path\b|\b(?:exec|eval)\s*\(/;

/** The files a node file's import may name, in the order node looks (sandbox/node.js's resolveFile) */
const jsFiles = (at: string) => [at, `${at}.js`, `${at}.cjs`, `${at}.json`, `${at}/index.js`, `${at}/index.json`];

function jsImports(text: string, dir: string): string[][] {
  return [...text.matchAll(JS_IMPORT)].flatMap((m) => {
    const name = m[2] ?? m[4] ?? m[6] ?? '';
    return /^(?:\.{0,2}\/|\.{1,2}$)/.test(name) ? [jsFiles(resolvePath(dir, name))] : [];
  });
}

/** A Python module's files: its packages' own on the way, then itself */
function pyFiles(home: string, module: string): string[][] {
  const parts = module.split('.');
  return parts.map((_, i) => {
    const at = inside(home, parts.slice(0, i + 1).join('/'));
    return [`${at}/__init__.py`, `${at}.py`];
  });
}

function pyImports(text: string, dir: string, home: string): string[][] {
  const out: string[][] = [];
  for (const [, list = ''] of text.matchAll(/^[ \t]*import[ \t]+([^\n#;]+)/gm))
    for (const one of list.split(',')) {
      const [module = ''] = one.trim().split(/\s/);
      if (/^[\w.]+$/.test(module)) out.push(...pyFiles(home, module));
    }
  for (const [, dots = '', module = '', many, one = ''] of text.matchAll(/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(?:\(([^)]*)\)|([^\n#;]+))/gm)) {
    let base = home;
    if (dots) {
      base = dir;
      for (let i = 1; i < dots.length; i++) base = parentOf(base);
      out.push([`${base}/__init__.py`]);
    }
    if (module) out.push(...pyFiles(base, module));
    // Each name may be a module of the package
    const from = module ? inside(base, module.replace(/\./g, '/')) : base;
    for (const name of (many ?? one).replace(/#.*/g, '').split(',')) {
      const [n = ''] = name.trim().split(/\s/);
      if (/^\w+$/.test(n)) out.push([`${from}/${n}/__init__.py`, `${from}/${n}.py`]);
    }
  }
  return out;
}

/** The files a script may import from */
export interface ImportsAt {
  /** Where the line stands */
  cwd: string;
  isFile: (path: string) => Promise<boolean>;
  /** A file's text as the user is shown it; undefined when it is not text */
  textAt: (path: string) => Promise<string | undefined>;
}

/**
 * The files of code a script brings in, with their text, and whether it may bring in more that only running it tells
 * (importsMore). What a file reads as data, a .json it imports too, is not looked for
 */
export async function importsOf({ cwd, isFile, textAt }: ImportsAt, s: CodeScript): Promise<Pick<CodeScript, 'imports' | 'importsMore'>> {
  if (s.text === undefined || s.kind === 'shell') return {};
  const node = s.argv[0] === 'node';
  const home = s.path !== undefined && s.kind === 'file' ? parentOf(s.path) : cwd;
  const found = new Map<string, CodeFile>();
  let more = false;
  const todo = [{ text: s.text, dir: s.path === undefined ? cwd : parentOf(s.path) }];
  for (let at = todo.pop(); at; at = todo.pop()) {
    more ||= (node ? JS_LATER : PY_LATER).test(at.text);
    for (const candidates of node ? jsImports(at.text, at.dir) : pyImports(at.text, at.dir, home)) {
      let path: string | undefined;
      for (const c of candidates) if (path === undefined && (await isFile(c))) path = c;
      if (path === undefined || path === s.path || found.has(path) || path.endsWith('.json')) continue;
      const text = await textAt(path);
      found.set(path, { path, ...(text === undefined ? {} : { text }) });
      if (text !== undefined) todo.push({ text, dir: parentOf(path) });
    }
  }
  const imports = [...found.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  return { ...(imports.length ? { imports } : {}), ...(more ? { importsMore: true as const } : {}) };
}
