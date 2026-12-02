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
