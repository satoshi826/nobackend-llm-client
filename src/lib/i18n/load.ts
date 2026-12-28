// The UI text in Japanese and in Chinese, loaded for the language shown. A build moves each messages.ts's Japanese
// and Chinese tables into a chunk per language (vite.config.ts languageChunksPlugin) and puts texts() in their place;
// English stays in each messages.ts, as text a model reads is in English whatever the UI language. loadLanguage()
// fills the tables before the language is used. The dev server and tests keep every table in its messages.ts, and
// have nothing to fill.
import { loadTwice } from '../load-twice';
import type { Lang } from '.';

type Moved = Exclude<Lang, 'en'>;
type Tables = Record<string, Record<string, string>>;
const loaded: Partial<Record<Moved, Tables>> = {};
const tables: Record<Moved, Map<string, Record<string, string>>> = { ja: new Map(), zh: new Map() };

/** A messages.ts's table in a language, by the file's path: filled once the language has loaded */
export function texts(lang: Moved, file: string): Record<string, string> {
  const table = { ...loaded[lang]?.[file] };
  tables[lang].set(file, table);
  return table;
}

/** Loads a language's text (English is always there) */
export async function loadLanguage(lang: Lang): Promise<void> {
  if (lang === 'en' || loaded[lang]) return;
  const all: Tables = (await loadTwice(() => (lang === 'ja' ? import('virtual:language/ja') : import('virtual:language/zh')))).default;
  loaded[lang] = all;
  for (const [file, table] of tables[lang]) Object.assign(table, all[file]);
}
