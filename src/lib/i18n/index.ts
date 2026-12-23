// Localization (Japanese, English, Simplified Chinese). No dependencies.
//
// Each folder keeps its own messages next to its code (messages.ts):
//
//   export const t = defineMessages(
//     { save: '保存', deleted: '{name} を削除しました' },               // Japanese: the reference, defines the keys
//     { en: { save: 'Save', deleted: 'Deleted {name}' }, zh: { save: '保存', deleted: '已删除 {name}' } }
//   );
//   t('deleted', { name: f.name })
//
// TypeScript checks that every language has exactly the same keys. The current language is a plain
// module variable (lib/ stays UI-independent); the app re-renders from its root when it changes.

export type Lang = 'ja' | 'en' | 'zh';
export const LANGS: readonly Lang[] = ['ja', 'en', 'zh'];
/** Names shown in the language picker (each in its own language) */
export const LANG_NAMES: Record<Lang, string> = { ja: '日本語', en: 'English', zh: '简体中文' };
/** Names in English, for prompts that ask a model to answer in the UI language (prompts are in English) */
export const LANG_ENGLISH_NAMES: Record<Lang, string> = { ja: 'Japanese', en: 'English', zh: 'Simplified Chinese' };

let current: Lang = 'ja';

/**
 * Called whenever text is produced (t() and the formatters). The app installs a tracker that reads its
 * language signal, so every component that renders text subscribes to the language and updates when it
 * changes (signal-aware components skip re-renders that only come from their parent).
 */
let track: () => void = () => {};
export function setLanguageTracker(fn: () => void) {
  track = fn;
}

export function getLang(): Lang {
  return current;
}

export function setLang(l: Lang) {
  current = l;
}

/** The best language for the browser's preferences (falls back to English) */
export function detectLang(preferred: readonly string[] = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : []): Lang {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split('-')[0];
    if (base === 'ja') return 'ja';
    if (base === 'zh') return 'zh';
    if (base === 'en') return 'en';
  }
  return 'en';
}

export type Params = Record<string, string | number>;

/** Replace {name} placeholders (unknown ones are left as they are) */
export function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

export type Translate<K extends string> = (key: K, params?: Params) => string;

export function defineMessages<K extends string>(ja: Record<K, string>, others: { en: Record<K, string>; zh: Record<K, string> }): Translate<K> {
  return (key, params) => {
    track();
    return interpolate((current === 'ja' ? ja : others[current])[key] ?? ja[key] ?? key, params);
  };
}

/** fn's result with English as the language (text a model reads is in English whatever the UI language) */
export function inEnglish<T>(fn: () => T): T {
  const was = current;
  current = 'en';
  try {
    return fn();
  } finally {
    current = was;
  }
}

/**
 * An error both the user and a model read (a tool's): its message is in the UI language, `english` is the same text
 * in English, for the model. `text` makes the message, and is called once in each language unless `english` is given
 * (an error whose message was made before, with what it says in English)
 */
export class TranslatedError extends Error {
  readonly english: string;
  constructor(text: () => string, english = inEnglish(text)) {
    super(text());
    this.english = english;
  }
}

/** BCP 47 locale for Intl formatting */
export function locale(l: Lang = current): string {
  track();
  return { ja: 'ja-JP', en: 'en-US', zh: 'zh-CN' }[l];
}

// Creating an Intl formatter is far slower than using one (tens of µs against under 1 µs), and lists format
// one value per row: formatters are kept per kind, locale and options
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const listFormats = new Map<string, Intl.ListFormat>();
function formatter<F>(kept: Map<string, F>, opts: object | undefined, make: (loc: string) => F): F {
  const loc = locale();
  const key = `${loc}|${opts ? JSON.stringify(opts) : ''}`;
  let f = kept.get(key);
  if (!f) kept.set(key, (f = make(loc)));
  return f;
}

export function formatNumber(n: number, opts?: Intl.NumberFormatOptions): string {
  return formatter(numberFormats, opts, (loc) => new Intl.NumberFormat(loc, opts)).format(n);
}

/**
 * An amount in US dollars, written the same way everywhere: cents from $1 up ($12.34), two significant digits below
 * ($0.50, $0.012, $0.00042), and $0 for nothing
 */
export function formatUsd(n: number): string {
  if (n === 0) return '$0';
  return `$${formatNumber(n, n >= 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { minimumSignificantDigits: 2, maximumSignificantDigits: 2 })}`;
}

/** A size in bytes: B, KB, MB with one decimal, GB with one decimal */
export function formatBytes(n: number): string {
  if (n < 1024) return `${formatNumber(n)} B`;
  // The unit follows the shown value, so 1,048,575 bytes is 1.0 MB and not 1,024 KB
  if (Math.round(n / 1024) < 1024) return `${formatNumber(Math.round(n / 1024))} KB`;
  const one = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  if (Math.round(n / 1024 ** 2 * 10) / 10 < 1024) return `${formatNumber(n / 1024 ** 2, one)} MB`;
  return `${formatNumber(n / 1024 ** 3, one)} GB`;
}

/** A model's context length in tokens, short: 8K, 128K, 1M, 1.5M ('' when unknown) */
export function formatContextLength(n?: number): string {
  if (!n) return '';
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M` : `${Math.round(n / 1000)}K`;
}

export function formatDate(ts: number | Date, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  return formatter(dateFormats, opts, (loc) => new Intl.DateTimeFormat(loc, opts)).format(ts);
}

export function formatDateTime(ts: number | Date, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }): string {
  return formatDate(ts, opts);
}

export function formatTime(ts: number | Date): string {
  return formatDate(ts, { hour: '2-digit', minute: '2-digit' });
}

/** When something last changed, in a list: the time today, else the date */
export function formatChanged(ts: number): string {
  return new Date(ts).toDateString() === new Date().toDateString() ? formatTime(ts) : formatDate(ts, { year: 'numeric', month: 'numeric', day: 'numeric' });
}

/** Join a list the way the language does ("A, B and C" / "A、B、C") */
export function formatList(items: string[]): string {
  return formatter(listFormats, undefined, (loc) => new Intl.ListFormat(loc, { style: 'short', type: 'conjunction' })).format(items);
}

/** Join whole sentences the way the language does (a space in English, nothing in Japanese and Chinese) */
export function sentences(...xs: (string | false | null | undefined)[]): string {
  return xs.filter(Boolean).join(getLang() === 'en' ? ' ' : '');
}
