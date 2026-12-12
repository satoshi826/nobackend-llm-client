// The fonts on the device, for the conversation's text and code (Settings → 表示): the Local Font Access API lists
// them where the browser has it (Chromium on a computer); elsewhere the app's list of the fonts the systems come with
// is narrowed to those this device draws, measured on a canvas (no permission, no network)
import { fieldsOf, listOf, stringOf } from './parse';

export type FontKind = 'body' | 'code';

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;

/** The device's font families, asked of the browser (its permission the first time: call it in a press); none where it cannot list them */
export function localFonts(): (() => Promise<string[]>) | undefined {
  const query: unknown = Reflect.get(globalThis, 'queryLocalFonts');
  if (typeof query !== 'function') return undefined;
  return async () => familiesOf(listOf(await Reflect.apply(query, globalThis, [])));
}

/** One name per family (the API gives one entry per style), in the order of the language's alphabet */
export function familiesOf(fonts: readonly unknown[]): string[] {
  const names = new Set(fonts.map((f) => stringOf(fieldsOf(f).family)?.trim()).filter((n): n is string => !!n));
  return [...names].sort(byName);
}

/**
 * The fonts iOS / iPadOS, macOS, Windows, Android and common Linux systems come with, by the name a page asks for
 * them, for where the browser cannot list the device's: Japanese gothic and round faces and Latin faces (no Japanese
 * mincho); for code, monospaced ones (SF Mono only as the default's ui-monospace: browsers give it no name)
 */
export const BUILT_IN_FONTS: Record<FontKind, readonly string[]> = {
  body: [
    // iOS / iPadOS and macOS
    'Hiragino Sans',
    'Hiragino Maru Gothic ProN',
    'Helvetica Neue',
    'Avenir',
    'Avenir Next',
    'Futura',
    'Gill Sans',
    'Optima',
    'Charter',
    'Georgia',
    'Palatino',
    'Times New Roman',
    'American Typewriter',
    'Baskerville',
    'Didot',
    'Verdana',
    'Trebuchet MS',
    // macOS
    'Osaka',
    'YuGothic',
    'Toppan Bunkyu Gothic',
    'Tsukushi A Round Gothic',
    'Tsukushi B Round Gothic',
    'Lucida Grande',
    'Seravek',
    'PT Sans',
    'Rockwell',
    // Windows
    'Yu Gothic UI',
    'Yu Gothic',
    'Meiryo',
    'Meiryo UI',
    'MS PGothic',
    'BIZ UDPGothic',
    'Segoe UI',
    'Segoe UI Variable Text',
    'Calibri',
    'Cambria',
    'Candara',
    'Corbel',
    'Constantia',
    'Bahnschrift',
    'Sitka Text',
    'Palatino Linotype',
    'Tahoma',
    // Android
    'Roboto',
    'Noto Sans',
    'Noto Sans JP',
    'Noto Sans CJK JP',
    'Noto Serif',
    'SamsungOne',
    // Linux
    'DejaVu Sans',
    'DejaVu Serif',
    'Liberation Sans',
    'Liberation Serif',
    'Ubuntu',
    'Cantarell',
    'Open Sans',
    'Source Sans 3',
    'IPAexGothic',
    'IPAPGothic',
    'TakaoPGothic',
    'VL PGothic'
  ],
  code: [
    // iOS / iPadOS and macOS
    'Menlo',
    'Courier New',
    'Monaco',
    'Andale Mono',
    'PT Mono',
    'Osaka-Mono',
    // Windows
    'Consolas',
    'Cascadia Mono',
    'Cascadia Code',
    'Lucida Console',
    'BIZ UDGothic',
    'MS Gothic',
    // Android
    'Droid Sans Mono',
    'Roboto Mono',
    'Cutive Mono',
    // Linux
    'Noto Sans Mono',
    'DejaVu Sans Mono',
    'Liberation Mono',
    'Ubuntu Mono',
    'Source Code Pro',
    'Fira Mono',
    'JetBrains Mono',
    'Hack',
    'Inconsolata'
  ]
};

/**
 * How sample text is drawn in a font-family value: the box of a Latin line and of a Japanese one, each apart (two
 * monospaced fonts share their width, not their shapes; a Japanese glyph's box would hide a Latin one's)
 */
export type Measure = (fontFamily: string) => string;

const SAMPLES = ['mmmmmmmmmmlliiWW@#0Ogjpqy{}', '永あアぁ漢字ｍ'];
const GENERICS = ['serif', 'sans-serif', 'monospace'] as const;

/**
 * The candidates this device draws, in alphabetical order: one is drawn when the sample in it, before each generic
 * family, is drawn otherwise than in that family alone. A name the system only maps to a generic family (Android's
 * Arial, which is its sans-serif) is not a font of its own and is left out
 */
export function presentFonts(candidates: readonly string[], measure: Measure): string[] {
  const generic = GENERICS.map((g) => measure(g));
  const drawn = candidates.filter((f) => GENERICS.every((g, i) => measure(`${cssFamily(f)}, ${g}`) !== generic[i]));
  return [...new Set(drawn)].sort(byName);
}

/** Measures on a canvas of its own; none where the browser gives no canvas to draw on */
export function canvasMeasure(): Measure | undefined {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return undefined;
  return (family) => {
    ctx.font = `72px ${family}`;
    return SAMPLES.map((text) => {
      const m = ctx.measureText(text);
      return `${m.width} ${m.actualBoundingBoxLeft} ${m.actualBoundingBoxRight} ${m.actualBoundingBoxAscent} ${m.actualBoundingBoxDescent}`;
    }).join(' ');
  };
}

const folded = (s: string) => s.normalize('NFKC').toLowerCase();

/** The families whose name holds what was typed, case and width aside */
export function matchFamilies(families: readonly string[], query: string): readonly string[] {
  const q = folded(query.trim());
  return q ? families.filter((f) => folded(f).includes(q)) : families;
}

/** A family's name as a CSS font-family value: a string, so any name reads as one family and nothing else */
export const cssFamily = (family: string) => `"${family.replace(/\p{Cc}/gu, ' ').replace(/["\\]/g, '\\$&')}"`;
