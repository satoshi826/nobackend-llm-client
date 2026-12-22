// Leaving old tool results out of what is sent. Once the messages a request sends pass a threshold of the model's
// context, the results of earlier turns' calls that the same call gets again (reading, listing, searching) are sent as
// a short note instead, all of them at once: the start of what is sent changes once, then stays the same until the
// threshold is passed again (a prompt cache serves it). Which results are left out follows from the history alone, so
// every request after a prune is built the same. The stored messages and what the user sees keep the results
import type { ChatMessage, Part } from '../providers/types';
import { partTokens } from './context';

const repeatable = new Set<string>();

/**
 * Tools whose result the same call gets again (reading a file, a search, a page): an old one may be left out, as the
 * model can make the call again. Not one whose result is the only record of what it did (a write, a fetch that saved
 * a file, an image made) or what the model goes on following (a skill's instructions)
 */
export function registerRepeatable(...names: string[]) {
  for (const n of names) repeatable.add(n);
}

/** The questions whose turns are never pruned, from the last: the one being answered and the one before it */
const KEEP_TURNS = 2;
/** The threshold at most: what every request costs grows with it, whatever the context length */
const MAX_THRESHOLD = 100_000;
/** A prune is made only when it saves at least this share of the threshold: a smaller one changes the start for little */
const MIN_SAVING = 0.25;

/** Tokens of the messages past which old results are left out: half the input budget, at most MAX_THRESHOLD */
export const pruneThreshold = (budget: number | null): number => Math.min(MAX_THRESHOLD, Math.floor((budget ?? Infinity) / 2));

type ToolPart = Extract<Part, { type: 'tool' }>;

const outputOf = (p: ToolPart) => (typeof p.modelOutput === 'string' ? p.modelOutput : JSON.stringify(p.modelOutput ?? ''));

/** What a left-out result is sent as */
function stub(p: ToolPart): string {
  const images = p.modelMedia?.length ? ` and ${p.modelMedia.length === 1 ? 'an image' : `${p.modelMedia.length} images`}` : '';
  return `[Left out to keep the conversation short: this result (${outputOf(p).length} characters${images}). Call ${p.name} again if you need it; what it reads may have changed since.]`;
}

/** A result that may be left out, and is worth it */
const prunable = (p: Part): p is ToolPart => p.type === 'tool' && p.state === 'output-available' && repeatable.has(p.name) && (outputOf(p).length > stub(p).length || !!p.modelMedia?.length);

/** The call with its result left out; what the app told with it stays, as it is told once */
const leftOut = (p: ToolPart): ToolPart => ({ ...p, modelOutput: stub(p), modelMedia: undefined });

/** A message's tokens (as messageTokens counts them), those of its text, and those it would no longer send with its results left out */
export function measure(m: ChatMessage): { tokens: number; text: number; saving: number } {
  let tokens = 4;
  let text = 0;
  let saving = 0;
  for (const p of m.parts) {
    const n = partTokens(p);
    tokens += n;
    if (p.type === 'text') text += n;
    if (prunable(p)) saving += Math.max(0, n - partTokens(leftOut(p)));
  }
  return { tokens, text, saving };
}

/** The message with its results left out */
export const pruned = (m: ChatMessage): ChatMessage => (m.parts.some(prunable) ? { ...m, parts: m.parts.map((p) => (prunable(p) ? leftOut(p) : p)) } : m);

/**
 * Where old results stop being left out: the results in messages before this index are. Each question's request is
 * gone through in order, as it was sent: when its messages (with what was left out by then) pass the threshold, the
 * results of every turn but the last KEEP_TURNS are left out, if that saves enough
 */
export function pruneUntil(messages: { role: ChatMessage['role']; tokens: number; saving: number }[], threshold: number): number {
  let tokens = 0;
  // Each question's index with the savings of the messages before it; the same for where leaving out stops
  let saved = 0;
  const questions: { at: number; saved: number }[] = [];
  let until = { at: 0, saved: 0 };
  for (const [i, m] of messages.entries()) {
    tokens += m.tokens;
    if (m.role === 'user') {
      questions.push({ at: i, saved });
      const to = questions.at(-KEEP_TURNS);
      if (to && tokens - until.saved > threshold && to.saved - until.saved >= threshold * MIN_SAVING) until = to;
    }
    saved += m.saving;
  }
  return until.at;
}
