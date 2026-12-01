// Builds the messages to send (history, compaction, old tool results left out, the notes sent with user messages,
// fitting the budget, tool calls within the same turn)
import type { ChatMessage, MediaPart, Part } from '../providers/types';
import type { MessageRecord } from '../db/schema';
import { droppedToFit, messageTokens } from './context';
import { measure, pruned, pruneThreshold, pruneUntil } from './prune';

/**
 * A feature's change to what is sent for one stored message (e.g. images become a short note,
 * attached files and skills are put before the text). Transforms run in registration order. history: the messages
 * the request is built from (the message alone for an estimate), for what depends on the whole conversation (the
 * paths its files go by)
 */
export type MessageTransform = (m: MessageRecord, parts: Part[], history: readonly MessageRecord[]) => Part[];
const transforms: MessageTransform[] = [];

export function registerMessageTransform(t: MessageTransform) {
  if (!transforms.includes(t)) transforms.push(t);
}

/** What the model of a request takes as itself: images (it sees), PDFs as documents (its provider reads them) */
export interface MediaCaps {
  vision: boolean;
  pdf: boolean;
}

/**
 * Fills a stored file's media part for a request (its data), or turns it into what goes in its place: a feature that
 * stores files registers it. Returns the media parts to send (one per PDF page shown as an image) and the text sent
 * with them
 */
export type MediaResolver = (m: MediaPart & { fileId: string }, caps: MediaCaps) => Promise<{ media: MediaPart[]; text?: string }>;
let mediaResolver: MediaResolver | null = null;

export function registerMediaResolver(r: MediaResolver) {
  mediaResolver = r;
}

/**
 * The messages of a request with their media parts (in a message, or in a tool's result) filled for this model, or
 * replaced by their text. Stored messages are not changed
 */
export async function resolveMedia(messages: ChatMessage[], caps: MediaCaps): Promise<ChatMessage[]> {
  const resolve = async (m: MediaPart): Promise<{ media: MediaPart[]; text?: string }> => {
    // A picture with no file goes as it is to a model that sees
    if (m.fileId === undefined) return m.data && caps.vision ? { media: [m] } : { media: [], text: m.text };
    return mediaResolver ? mediaResolver({ ...m, fileId: m.fileId }, caps) : { media: [], text: m.text };
  };
  const hasMedia = (p: Part) => p.type === 'media' || (p.type === 'tool' && !!p.modelMedia?.length);
  return Promise.all(
    messages.map(async (msg) => {
      if (!msg.parts.some(hasMedia)) return msg;
      const parts: Part[] = [];
      // What is said with a file (its path, or what goes in its place) stands apart from the text after it: adapters
      // join a message's text parts as they are, pieces of one text
      let saidFile = false;
      const text = (t: string) => (saidFile ? `\n\n${t}` : t);
      for (const p of msg.parts) {
        if (p.type === 'media') {
          const r = await resolve(p);
          parts.push(...r.media, ...(r.text ? [{ type: 'text' as const, text: text(r.text) }] : []));
          saidFile ||= !!r.text;
        } else if (p.type === 'text') {
          parts.push({ ...p, text: text(p.text) });
          saidFile = false;
        } else if (p.type === 'tool' && p.modelMedia?.length) {
          const got = await Promise.all(p.modelMedia.map(resolve));
          const notes = got.flatMap((r) => (r.text ? [r.text] : []));
          const output = typeof p.modelOutput === 'string' && notes.length ? [p.modelOutput, ...notes].join('\n\n') : p.modelOutput;
          parts.push({ ...p, modelOutput: output, modelMedia: got.flatMap((r) => r.media) });
        } else parts.push(p);
      }
      return { ...msg, parts };
    })
  );
}

/** The files a stored message shows the model as themselves (a feature's: attached images and PDFs), before its text */
export type MessageMedia = (m: MessageRecord, history: readonly MessageRecord[]) => MediaPart[];
const mediaSources: MessageMedia[] = [];

export function registerMessageMedia(f: MessageMedia) {
  if (!mediaSources.includes(f)) mediaSources.push(f);
}

/** Join the text parts of a message into one text part (helper for transforms that prepend content) */
export function joinedText(parts: Part[]): string {
  return parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
}

export interface BuildOptions {
  /**
   * Send earlier reasoning back to the model: reasoning_content etc. only for messages from the same provider and model,
   * signed reasoning always (its provider drops what the model cannot read)
   */
  resendReasoning?: boolean;
  providerId?: string;
  model?: string;
  /**
   * The input's token budget (context.ts inputBudget): old tool results are left out past a share of it (prune.ts), and
   * the oldest messages are dropped to fit it. None: no limit known (results are still left out past prune.ts's most)
   */
  budget?: number | null;
}

/**
 * History → messages sent to the provider, and how many of the oldest were dropped to fit the budget.
 * - reasoning is sent back only when resendReasoning is on: reasoning parts with a provider's signature, and
 *   vendorState (reasoning_content etc.) when the message is from the same model
 * - the steps of an answer stay apart (step-start), for providers that take them one by one
 * - in this order: the range summarized by the last compaction node is replaced by the summary (appended to the system
 *   prompt, since some APIs dislike multiple system messages); of what follows it, old tool results are left out past
 *   a threshold (prune.ts); then the oldest messages are dropped while it does not fit the budget
 * - a user message goes with its notes that changed since the ones sent before it (all of them, for the first)
 */
export function buildRequestMessages(history: MessageRecord[], systemPrompt: string, opts: BuildOptions = {}): { messages: ChatMessage[]; dropped: number } {
  let sys = systemPrompt.trim();
  const { summary, rest } = afterCompaction(history);
  if (summary !== null) {
    const summaryBlock = `## Summary of the conversation so far\nThe earlier part of this conversation was summarized as follows. Treat it as context for the rest of the conversation.\n\n${summary}`;
    sys = sys ? `${sys}\n\n${summaryBlock}` : summaryBlock;
  }
  const system: ChatMessage[] = sys ? [{ id: 'system', role: 'system', parts: [{ type: 'text', text: sys }] }] : [];
  const built = rest.flatMap((m) => {
    const c = requestMessage(m, opts, history);
    return c ? [{ m, c }] : [];
  });
  const measured = built.map(({ c }) => ({ role: c.role, ...measure(c) }));
  const until = pruneUntil(measured, pruneThreshold(opts.budget ?? null));
  const sent = built.map((x, i) => (i < until ? { ...x, c: pruned(x.c) } : x));
  const dropped = droppedToFit(
    [...system.map((m) => ({ role: m.role, tokens: messageTokens(m) })), ...measured.map((x, i) => ({ role: x.role, tokens: x.tokens - (i < until ? x.saving : 0) }))],
    opts.budget ?? null
  );
  const kept = sent.slice(dropped);
  const notes = notesToSend(kept.map((x) => x.m));
  return {
    messages: [...system, ...kept.map(({ m, c }) => (notes.has(m.id) ? { ...c, parts: [{ type: 'text' as const, text: `${notesBlock(notes.get(m.id)!)}\n\n` }, ...c.parts] } : c))],
    dropped
  };
}

/**
 * For each user message among these (in order), its notes that differ from the ones before it, which go with it: the
 * first message with notes goes with all of them
 */
export function notesToSend(messages: readonly MessageRecord[]): Map<string, string[]> {
  const told = new Map<string, string>();
  const out = new Map<string, string[]>();
  for (const m of messages) {
    if (m.role !== 'user' || !m.notes) continue;
    const changed = Object.entries(m.notes).filter(([k, v]) => told.get(k) !== v);
    for (const [k, v] of changed) told.set(k, v);
    if (changed.length) out.set(m.id, changed.map(([, v]) => v));
  }
  return out;
}

/** What the app tells the model with a user's message (its notes), set apart from what the user wrote */
export function notesBlock(notes: string[]): string {
  // Nothing in a note (a file's name) can end the block early
  return `<app-context>\n${notes.join('\n\n').replace(/<\/app-context/gi, '</ app-context')}\n</app-context>`;
}

/** The summary in effect (the last compaction's) and the messages after the range it covers */
export function afterCompaction(history: MessageRecord[]): { summary: string | null; rest: MessageRecord[] } {
  for (let i = history.length - 1; i >= 0; i--) {
    const c = history[i].compaction;
    if (c) return { summary: c.summary, rest: history.slice(history.findIndex((m) => m.id === c.coversUntilId) + 1) };
  }
  return { summary: null, rest: history };
}

/**
 * What is sent for one stored message (null when nothing is: compaction nodes, failed answers without text); history:
 * the whole conversation it is sent in (the message alone for an estimate)
 */
export function requestMessage(m: MessageRecord, opts: BuildOptions = {}, history: readonly MessageRecord[] = [m]): ChatMessage | null {
  if (m.compaction) return null;
  if (m.role === 'assistant' && m.status === 'error' && !m.parts.some((p) => p.type === 'text' && p.text)) return null;
  let parts: Part[] = m.parts.filter((p) => p.type === 'text' || p.type === 'tool' || p.type === 'step-start' || (opts.resendReasoning && signed(p)));
  for (const t of transforms) parts = t(m, parts, history);
  parts = [...mediaSources.flatMap((f) => f(m, history)), ...parts];
  // Reasoning alone, or steps with nothing in them, are no message
  if (!parts.some((p) => p.type !== 'step-start' && p.type !== 'reasoning')) return null;
  const ended = m.role === 'assistant' && endedEarly(m);
  if (ended) parts = [...parts, { type: 'text', text: `\n\n[${ended}]` }];
  const sameModel = !!opts.model && m.meta?.providerId === opts.providerId && m.meta?.model === opts.model;
  return { id: m.id, role: m.role, parts, vendorState: opts.resendReasoning && sameModel ? m.vendorState : undefined };
}

/**
 * Why an earlier answer ended before it was finished, told after its text: the model sees only what it wrote, which
 * would otherwise read as finished
 */
function endedEarly(m: MessageRecord): string | undefined {
  if (m.status === 'aborted') return 'The user stopped this answer here.';
  if (m.meta?.finishReason === 'length') return 'This answer was cut off here: it reached the output length limit.';
  if (m.meta?.finishReason === 'limit') return 'This answer stopped here: it reached the limit of tool steps for one answer.';
  return undefined;
}

/** Reasoning its provider signed, to be sent back to it unchanged */
const signed = (p: Part): boolean => p.type === 'reasoning' && !!p.signature;

/**
 * Converts the steps of this turn (separated by step-start) into assistant messages and tool results for sending.
 * Reasoning within the same turn is sent back, since some models need it to continue after a tool call: signed
 * reasoning in its place among the step's parts, the rest as vendorState.
 */
export function turnMessages(msg: MessageRecord): ChatMessage[] {
  const out: ChatMessage[] = [];
  let seg: Part[] = [];
  const flush = () => {
    if (seg.some((p) => p.type === 'tool' || p.type === 'provider-content')) {
      const raw = seg.find((p): p is Extract<Part, { type: 'provider-content' }> => p.type === 'provider-content');
      const reasoning = seg
        .filter((p) => p.type === 'reasoning')
        .map((p) => (p as { text: string }).text)
        .join('');
      out.push({
        id: `${msg.id}-s${out.length}`,
        role: 'assistant',
        parts: seg.filter((p) => p.type === 'text' || p.type === 'tool' || signed(p)),
        vendorState: reasoning || raw ? { ...(reasoning ? { reasoning_content: reasoning } : {}), ...(raw ? { providerContent: raw } : {}) } : undefined
      });
    }
    seg = [];
  };
  for (const p of msg.parts) {
    if (p.type === 'step-start') flush();
    else seg.push(p);
  }
  flush();
  return out;
}
