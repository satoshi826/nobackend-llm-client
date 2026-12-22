// Context length management: when a conversation grows past the model's limit, drop the oldest messages before sending.
// Token counts are rough estimates (about 4 chars per token for ASCII, about 1 char per token for Japanese etc.).
import type { ChatMessage, Part } from '../providers/types';

export function estimateTokens(text: string): number {
  // The ASCII taken out by a regular expression: several times faster than going through the characters one by one,
  // which the context meter does for every message of a conversation when it opens
  const other = text.replace(/[\0-\x7f]+/g, '').length;
  return Math.ceil((text.length - other) / 4 + other);
}

/** Tokens of one part of a message (as messageTokens counts it) */
export function partTokens(p: Part): number {
  if (p.type === 'text' || p.type === 'reasoning') return estimateTokens(p.text);
  if (p.type === 'tool')
    return estimateTokens(p.argsText) + estimateTokens(typeof p.modelOutput === 'string' ? p.modelOutput : JSON.stringify(p.modelOutput ?? '')) + Object.values(p.notes ?? {}).reduce((n, x) => n + estimateTokens(x), 0);
  return 0;
}

export function messageTokens(m: ChatMessage): number {
  let n = 4; // overhead for the role etc.
  for (const p of m.parts) n += partTokens(p);
  return n;
}

/** Rough token budget for the input (reserves room for the output and keeps a 10% margin for estimation error) */
export function inputBudget(contextLength?: number, maxOutputTokens?: number): number | null {
  if (!contextLength || contextLength <= 0) return null;
  const reserve = Math.min(maxOutputTokens ?? 8192, Math.floor(contextLength * 0.3));
  return Math.floor((contextLength - reserve) * 0.9);
}

/** The share of the budget a request is brought down to when its oldest messages are dropped, so the turns after it drop none */
export const DROP_TO = 0.7;

/**
 * How many of the oldest messages after the system prompt to drop so that the messages (each with its tokens) fit the
 * budget. Each question's request is gone through in order, as it was sent: when one does not fit, its oldest messages
 * are dropped until it fits in DROP_TO of the budget, and on to a user message. So what is dropped moves only now and
 * then, at points the conversation alone sets, and the requests between start the same. The system prompt and the
 * last message are always kept
 */
export function droppedToFit(messages: { role: ChatMessage['role']; tokens: number }[], budget: number | null): number {
  if (budget === null) return 0;
  const system = messages[0]?.role === 'system' ? messages[0] : undefined;
  const rest = system ? messages.slice(1) : messages;
  let total = system?.tokens ?? 0;
  let dropped = 0;
  for (const [i, m] of rest.entries()) {
    total += m.tokens;
    if ((m.role !== 'user' && i < rest.length - 1) || total <= budget) continue;
    for (let next = rest[dropped]; dropped < i && next && (total > budget * DROP_TO || next.role !== 'user'); next = rest[dropped]) {
      total -= next.tokens;
      dropped++;
    }
  }
  return dropped;
}
