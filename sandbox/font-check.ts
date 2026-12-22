// Which fonts a text would really be drawn in: a browser draws in its default font, saying nothing, when it
// has none of the fonts named. Shared by the shell's node (canvas-library.ts) and rsvg-convert (svg-page.ts).

const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-.+|math|emoji|inherit|initial)$/i;
/** Latin, kana, a Han character and digits: a font that has none of these is told apart by nothing else here */
const SAMPLE = 'Hamburgefonstiv 0123 あア漢';

/** The families a font-family list names, unquoted */
export const familiesOf = (list: string) => list.split(',').map((f) => f.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean);

/**
 * The families of a list when the browser has none of them and the list names no generic one to fall back on, so its
 * default font draws the text; undefined when one of them is used. measure: a text's width in a font-family list
 */
export function missingFonts(list: string, measure: (families: string, text: string) => number): string[] | undefined {
  const families = familiesOf(list);
  if (!families.length || families.some((f) => GENERIC.test(f))) return undefined;
  const has = (f: string) => ['monospace', 'serif'].some((g) => measure(`"${f.replace(/["\\]/g, '')}", ${g}`, SAMPLE) !== measure(g, SAMPLE));
  return families.some(has) ? undefined : families;
}
