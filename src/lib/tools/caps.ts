// How much one tool result may hold, by the model's context length: one result must not take the window of a model
// with a small context (a local one). Each tool's caps are set for a large context and scaled by resultScale; a result
// cut at its cap says how to get the rest.

/** A result holds at most this share of the context */
const SHARE = 1 / 8;
/** Tokens a result holds at the full caps (read_file's 20,000 characters: about 5,000) */
const FULL_TOKENS = 5_000;
/** The least share of the full caps, however small the context */
const LEAST = 0.1;

/** The share of its full caps a tool result gets for a model of this context length (not known: all of them) */
export function resultScale(contextLength?: number): number {
  return contextLength && contextLength > 0 ? Math.min(1, Math.max(LEAST, (contextLength * SHARE) / FULL_TOKENS)) : 1;
}

/** A cap set for a large context, scaled: at least `least` */
export const scaled = (full: number, scale: number, least = 1): number => Math.max(least, Math.floor(full * scale));

/** Characters of a data: URL or a run of base64 an error keeps (its start, which tells its type) */
const DATA_KEPT = 48;
/** A run of base64 this long is data, not words */
const BASE64_RUN = 200;

/**
 * An error's text with what tells the model nothing taken out: a long data: URL or run of base64 (a script's whole
 * source, which a failed import names) cut to its start with its length, and blob: URLs (names the browser makes) as
 * "blob:…"
 */
export function plainError(text: string): string {
  const cut = (s: string) => `${s.slice(0, DATA_KEPT)}… (${s.length.toLocaleString('en')} characters)`;
  return text
    .replace(/\bdata:[^\s'"`)<>]{120,}/g, cut)
    .replace(new RegExp(`[A-Za-z0-9+/]{${BASE64_RUN},}={0,2}`, 'g'), cut)
    .replace(/\bblob:[^\s'"`)<>]+/g, 'blob:…');
}
