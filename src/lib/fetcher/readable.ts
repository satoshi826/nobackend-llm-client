// An address as the user reads it, in the fetch page's question and in the app's log of fetches.

/**
 * Percent-escapes as the user reads them: each run decoded to its characters, but those that would hide or blur what is
 * sent stay escaped: controls, invisible and direction-changing characters, white space other than a space, and the
 * characters that split an address (/ ? # & = + %). A run that is not UTF-8 stays as it is
 */
export function readable(s: string): string {
  return s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    let text: string;
    try {
      text = decodeURIComponent(run);
    } catch {
      return run;
    }
    // Code point by code point: each is kept or escaped on its own
    return Array.from(text, (c) => (/[\p{L}\p{M}\p{N}\p{P}\p{S} ]/u.test(c) && !/[/?#&=+%]/.test(c) ? c : encodeURIComponent(c).toUpperCase())).join('');
  });
}
