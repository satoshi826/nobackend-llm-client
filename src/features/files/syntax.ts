// Checking what a model writes for syntax errors, so it hears of a broken script or JSON file in the result of the
// write rather than when the page fails later. JSON is parsed here; JavaScript (a .js / .mjs / .cjs file, the inline
// scripts of an HTML page) is parsed on a sandbox page, which runs none of it (the app's CSP compiles no code, and the
// browser reports a script's syntax error with its line, and its column but in WebKit).
import { parseOnPage } from '../../lib/sandbox/client';
import { extOf } from '../../lib/paths';
import { messageOf } from '../../lib/parse';
import type { Parsed, ParseScript } from '../../../sandbox/shell-protocol';

export type { Parsed };

export interface SyntaxProblem {
  /** 1-based, in the file; absent when the place is not known (JSON nested too deep for the scanner) */
  line?: number;
  /** Absent also when the browser does not tell it (WebKit) */
  col?: number;
  message: string;
  /** In an inline script of an HTML page */
  inline?: boolean;
}

/** A script to parse, and where it starts in the file (1-based) */
export interface Script extends ParseScript {
  line: number;
  col: number;
}

/** Parses scripts in the sandbox, in order (the inline scripts of a page share its globals, as on the page) */
export type ParseScripts = (scripts: ParseScript[]) => Promise<Parsed[]>;

/** Characters after the start of `text` up to `at`, as a line and column (1-based) */
function lineCol(text: string, at: number): { line: number; col: number } {
  const before = text.slice(0, at);
  const nl = before.lastIndexOf('\n');
  return { line: before.split('\n').length, col: at - nl };
}

/** Where the scanner found JSON text wrong */
class JsonError extends Error {
  readonly at: number;
  constructor(at: number, message: string) {
    super(message);
    this.at = at;
  }
}

/**
 * Where JSON text goes wrong, and how: JSON.parse says so in a different way in every browser, often without a
 * place (V8 then quotes the whole text), so a small scanner finds the first error once JSON.parse has refused it
 */
function jsonErrorAt(text: string): { at: number; message: string } | undefined {
  let i = 0;
  const fail = (message: string): never => {
    throw new JsonError(i, message);
  };
  const ws = () => {
    while (i < text.length && ' \t\n\r'.includes(text.charAt(i))) i++;
  };
  const literal = /true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const string = () => {
    for (i++; i < text.length; i++) {
      const c = text.charAt(i);
      if (c === '"') return void i++;
      if (c === '\\') {
        if (!/^(["\\/bfnrt]|u[0-9a-fA-F]{4})/.test(text.slice(i + 1, i + 6))) fail('Bad escape in a string');
        i += text.charAt(i + 1) === 'u' ? 5 : 1;
      } else if (c < ' ') fail('Line break or control character in a string');
    }
    fail('Unterminated string');
  };
  const items = (close: string, item: () => void) => {
    i++;
    ws();
    if (text.charAt(i) === close) return void i++;
    for (;;) {
      item();
      ws();
      if (text.charAt(i) === close) return void i++;
      if (text.charAt(i) !== ',') fail(`Expected ',' or '${close}'`);
      i++;
    }
  };
  const value = (): void => {
    ws();
    const c = text.charAt(i);
    if (c === '{')
      return items('}', () => {
        ws();
        if (text.charAt(i) !== '"') fail('Expected a property name in double quotes');
        string();
        ws();
        if (text.charAt(i) !== ':') fail("Expected ':' after a property name");
        i++;
        value();
      });
    if (c === '[') return items(']', value);
    if (c === '"') return string();
    literal.lastIndex = i;
    const m = literal.exec(text);
    if (m) return void (i += m[0].length);
    fail(i >= text.length ? 'Unexpected end of the text' : `Unexpected ${JSON.stringify(c)}`);
  };
  try {
    value();
    ws();
    if (i < text.length) fail('Unexpected text after the JSON value');
  } catch (e) {
    // Nesting too deep for the scanner: JSON.parse's own message, without a place
    return e instanceof JsonError ? { at: e.at, message: e.message } : undefined;
  }
  return undefined;
}

/** The first error in JSON text, with its line and column */
export function jsonProblem(text: string): SyntaxProblem | undefined {
  try {
    JSON.parse(text);
    return undefined;
  } catch (e) {
    const found = jsonErrorAt(text);
    return found ? { ...lineCol(text, found.at), message: found.message } : { message: messageOf(e).slice(0, 200) };
  }
}

/** Script types a browser runs as JavaScript (no type is one) */
const JS_TYPES = /^((text|application)\/(x-)?(java|ecma)script|text\/jscript|text\/livescript)$/i;

/** The inline scripts of an HTML page that the browser would run, with where their text starts */
export function inlineScripts(html: string): Script[] {
  const out: Script[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const [tag, attrs = '', code = ''] = m;
    if (/\bsrc\s*=/i.test(attrs) || !code.trim()) continue;
    const type = /\btype\s*=\s*["']?([^"'\s>]*)/i.exec(attrs)?.[1] ?? '';
    const module = type.toLowerCase() === 'module';
    if (!module && type && !JS_TYPES.test(type)) continue;
    out.push({ code, kind: module ? 'module' : 'script', ...lineCol(html, m.index + tag.indexOf('>') + 1) });
  }
  return out;
}

/** A position in a script as a position in its file */
const inFile = (s: Script, p: NonNullable<Parsed>) => (p.line === 1 ? { line: s.line, col: p.col && s.col + p.col - 1 } : { line: s.line + p.line - 1, col: p.col });

/**
 * The first syntax error in a file a model wrote, for the kinds checked (.json, .js, .mjs, .cjs, and the inline
 * scripts of .html); undefined when there is none, or the file is of another kind. A .mjs file is a module and a .cjs
 * file CommonJS, as Node loads them; a .js file may be loaded either way: it is fine when it parses as a script or as a
 * module (the error told is the module's when it has import or export statements)
 */
export async function syntaxProblem(path: string, text: string, parse: ParseScripts): Promise<SyntaxProblem | undefined> {
  const ext = extOf(path);
  if (ext === 'json') return jsonProblem(text);
  const whole = { code: text, line: 1, col: 1 };
  if (ext === 'mjs' || ext === 'cjs') {
    const scripts: Script[] = [{ ...whole, kind: ext === 'mjs' ? 'module' : 'commonjs' }];
    return first(scripts, await parse(scripts));
  }
  if (ext === 'js') {
    const [script, mod] = await parse([
      { ...whole, kind: 'script' },
      { ...whole, kind: 'module' }
    ]);
    if (!script || !mod) return undefined;
    const p = /^\s*(import|export)\b/m.test(text) ? mod : script;
    return { line: p.line, col: p.col, message: p.message };
  }
  if (ext === 'html' || ext === 'htm') {
    const scripts = inlineScripts(text);
    if (!scripts.length) return undefined;
    const found = first(scripts, await parse(scripts));
    return found && { ...found, inline: true };
  }
  return undefined;
}

function first(scripts: Script[], parsed: Parsed[]): SyntaxProblem | undefined {
  for (const [i, p] of parsed.entries()) {
    const s = scripts[i];
    if (p && s) return { ...inFile(s, p), message: p.message };
  }
  return undefined;
}

/** Parse scripts in the sandbox (on a page of its own); none found wrong when the sandbox does not answer */
export const parseInSandbox: ParseScripts = async (scripts) => {
  try {
    const parsed = await parseOnPage(scripts);
    if (parsed) return parsed;
  } catch {
    // Told as no problem: the check is a help, and the file is saved either way
  }
  return scripts.map(() => null);
};
