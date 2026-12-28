// An address as the user reads it, in the fetch page's question and in the app's log of fetches.

const SHOWN = /[\p{L}\p{M}\p{N}\p{P}\p{S} ]/u;
/** Drawn as nothing (U+2800: the blank Braille pattern), or splitting an address */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\u2800/?#&=+%]/u;

/**
 * Percent-escapes as the user reads them: each run decoded to its characters, but those that would hide or blur what is
 * sent stay escaped: controls, invisible and direction-changing characters (those among the letters, marks and symbols
 * too), white space other than a single space between two characters, and the characters that split an address
 * (/ ? # & = + %). A run that is not UTF-8 stays as it is
 */
export function readable(s: string): string {
  return s.replace(/(?:%[0-9a-f]{2})+/gi, (run, at: number) => {
    let text: string;
    try {
      text = decodeURIComponent(run);
    } catch {
      return run;
    }
    const chars = Array.from(text);
    /** Whether something other than a space stands beside the i-th character, on both sides (outside the run, what the address has there) */
    const between = (i: number) => [chars[i - 1] ?? s[at - 1], chars[i + 1] ?? s[at + run.length]].every((c) => c !== undefined && c !== ' ');
    // Code point by code point: each is kept or escaped on its own
    return chars.map((c, i) => (SHOWN.test(c) && !HIDDEN.test(c) && (c !== ' ' || between(i)) ? c : encodeURIComponent(c).toUpperCase())).join('');
  });
}
