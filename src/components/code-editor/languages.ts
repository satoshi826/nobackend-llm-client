// The language a file's extension stands for in the code editor: its name, and its support, loaded when a file of it
// is first shown
import type { LanguageSupport } from '@codemirror/language';

interface Language {
  name: string;
  load(): Promise<LanguageSupport>;
}

const javascript = (name: string, o: { jsx?: boolean; typescript?: boolean }): Language => ({ name, load: () => import('@codemirror/lang-javascript').then((m) => m.javascript(o)) });
const html: Language = { name: 'HTML', load: () => import('@codemirror/lang-html').then((m) => m.html()) };
const xml = (name: string): Language => ({ name, load: () => import('@codemirror/lang-xml').then((m) => m.xml()) });
const markdown: Language = { name: 'Markdown', load: () => import('@codemirror/lang-markdown').then((m) => m.markdown()) };

const LANGUAGES: Record<string, Language> = {
  js: javascript('JavaScript', {}),
  mjs: javascript('JavaScript', {}),
  cjs: javascript('JavaScript', {}),
  jsx: javascript('JSX', { jsx: true }),
  ts: javascript('TypeScript', { typescript: true }),
  mts: javascript('TypeScript', { typescript: true }),
  cts: javascript('TypeScript', { typescript: true }),
  tsx: javascript('TSX', { jsx: true, typescript: true }),
  html,
  htm: html,
  svg: xml('SVG'),
  xml: xml('XML'),
  css: { name: 'CSS', load: () => import('@codemirror/lang-css').then((m) => m.css()) },
  json: { name: 'JSON', load: () => import('@codemirror/lang-json').then((m) => m.json()) },
  md: markdown,
  markdown,
  py: { name: 'Python', load: () => import('@codemirror/lang-python').then((m) => m.python()) }
};

const known = (ext: string) => (Object.hasOwn(LANGUAGES, ext) ? LANGUAGES[ext] : null);

/** The language of a file's extension (lower case), loaded; null for one shown as plain text */
export function loadLanguage(ext: string): Promise<LanguageSupport> | null {
  return known(ext)?.load() ?? null;
}

/** What a file's extension is called: its language's name, else the extension itself; null with none */
export function languageName(ext: string): string | null {
  return known(ext)?.name ?? (ext ? ext.toUpperCase() : null);
}
