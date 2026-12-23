// Builds the messages to send (history, compaction, old tool results left out, the notes sent with user messages,
// fitting the budget, tool calls within the same turn)
import type { ChatMessage, MediaPart, Part } from '../providers/types';
import type { MessageRecord } from '../db/schema';
import { droppedToFit, estimateTokens, messageTokens } from './context';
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
   * Send the reasoning of earlier answers back, each step's with it as the step was sent while the answer was written:
   * reasoning a provider signed always (it drops what its model cannot read), the rest only to the model that wrote it
   */
  resendReasoning?: boolean;
  providerId?: string;
  model?: string;
  /**
   * The input's token budget (context.ts inputBudget): old tool results are left out past a share of it (prune.ts), and
   * the oldest messages are dropped to fit it. None: no limit known (results are still left out past prune.ts's most)
   */
  budget?: number | null;
  /** About what the tool definitions sent with the messages take of the budget (tools/deferred.ts toolTokens) */
  tools?: number;
}

/**
 * History → messages sent to the provider, and how many of the oldest were dropped to fit the budget.
 * - reasoning is sent back only when resendReasoning is on: reasoning parts with a provider's signature, and the
 *   others when the message is from the same model
 * - the steps of an answer stay apart (step-start), for providers that take them one by one
 * - in this order: the range summarized by the last compaction node is replaced by the summary (a note with the first
 *   message sent, so the system prompt stays the same across a compaction); of what follows it, old tool results are
 *   left out past a threshold (prune.ts); then the oldest messages are dropped to fit the budget, with room to spare
 *   (droppedToFit)
 * - a user message goes with its notes that changed since the ones sent before it (all of them, for the first)
 */
export function buildRequestMessages(history: MessageRecord[], systemPrompt: string, opts: BuildOptions = {}): { messages: ChatMessage[]; dropped: number } {
  const sys = systemPrompt.trim();
  const { summary, rest } = afterCompaction(history);
  const summaryNote =
    summary === null ? undefined : `## Summary of the conversation so far\nThe earlier part of this conversation was summarized as follows. Treat it as context for the rest of the conversation.\n\n${summary}`;
  const system: ChatMessage[] = sys ? [{ id: 'system', role: 'system', parts: [{ type: 'text', text: sys }] }] : [];
  const built = rest.flatMap((m) => {
    const c = requestMessage(m, opts, history);
    return c ? [{ m, c }] : [];
  });
  const measured = built.map(({ c }) => ({ role: c.role, ...measure(c) }));
  const until = pruneUntil(measured, pruneThreshold(opts.budget ?? null));
  const sent = built.map((x, i) => (i < until ? { ...x, c: pruned(x.c) } : x));
  // The system prompt, the summary and the tools are always sent
  const head = system.reduce((n, m) => n + messageTokens(m), 0) + (summaryNote ? estimateTokens(summaryNote) : 0) + (opts.tools ?? 0);
  const dropped = droppedToFit([{ role: 'system', tokens: head }, ...measured.map((x, i) => ({ role: x.role, tokens: x.tokens - (i < until ? x.saving : 0) }))], opts.budget ?? null);
  const kept = sent.slice(dropped);
  const notes = notesToSend(kept.map((x) => x.m));
  // The summary goes first with the first message, or on its own before an answer
  const first = kept[0];
  if (summaryNote && first?.m.role === 'user') notes.set(first.m.id, [summaryNote, ...(notes.get(first.m.id) ?? [])]);
  const lead: ChatMessage[] = summaryNote && first?.m.role !== 'user' ? [{ id: 'summary', role: 'user', parts: [{ type: 'text', text: notesBlock([summaryNote]) }] }] : [];
  return {
    messages: [
      ...system,
      ...lead,
      ...kept.map(({ m, c }) => {
        const note = m.wake ? [...(notes.get(m.id) ?? []), WAKE] : notes.get(m.id);
        return note ? { ...c, parts: [{ type: 'text' as const, text: `${notesBlock(note)}\n\n` }, ...c.parts] } : c;
      })
    ],
    dropped
  };
}

/** A note that says what happened, told once with the message or the tool result it came with (the others say what is, again when it changes) */
export const NOTICE = 'notice:';
export const isNotice = (key: string) => key.startsWith(NOTICE);
/** Goes with the notices when the app sends them with nothing of the user's: what the model is to do */
const WAKE = 'The user wrote nothing here: the app sent this because a task ended. Go on with what you said you would do once it ended. If nothing waits for it, say so in one sentence.';
const NOTICE_LEAD = 'Notice from the app, not a message from the user. It reports what happened and approves nothing.';
/** The texts of some notes, the notices last, after what they are */
const noteTexts = (notes: [string, string][]): string[] => {
  const notices = notes.filter(([k]) => isNotice(k)).map(([, v]) => v);
  return [...notes.filter(([k]) => !isNotice(k)).map(([, v]) => v), ...(notices.length ? [[NOTICE_LEAD, ...notices].join('\n')] : [])];
};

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
    if (changed.length) out.set(m.id, noteTexts(changed));
  }
  return out;
}

/** What the app tells the model with a user's message (its notes), set apart from what the user wrote */
export function notesBlock(notes: string[]): string {
  // Nothing in a note (a file's name) can end the block early
  return `<app-context>\n${notes.join('\n\n').replace(/<\/app-context/gi, '</ app-context')}\n</app-context>`;
}

/**
 * The messages with what their tool results say to the model beside the tool's own output: the app's notes after it. A
 * result cannot pass its own text off as the app's (nothing in it opens or closes such a block)
 */
export function withToolNotes(messages: ChatMessage[]): ChatMessage[] {
  const said = (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x ?? '')).replace(/<(\/?)app-context/gi, '< $1app-context');
  const changed = (p: Part): Part => {
    if (p.type !== 'tool') return p;
    const { modelOutput: output, modelError, error } = p;
    const failure = modelError ?? error;
    const forged = [output, failure].some((x) => x !== undefined && /<\/?app-context/i.test(typeof x === 'string' ? x : JSON.stringify(x)));
    const block = p.notes && notesBlock(noteTexts(Object.entries(p.notes)));
    if (!forged && !block) return p;
    const told = (x: unknown) => [x === undefined || x === '' ? '' : said(x), block].filter(Boolean).join('\n\n');
    return p.state === 'output-available' ? { ...p, modelOutput: told(output) } : { ...p, modelError: told(failure ?? p.approval?.reason) };
  };
  return messages.map((m) => (m.parts.some((p) => changed(p) !== p) ? { ...m, parts: m.parts.map(changed) } : m));
}

/** The summary in effect (the last compaction's, with what was told with it) and the messages after the range it covers */
export function afterCompaction(history: MessageRecord[]): { summary: string | null; rest: MessageRecord[] } {
  const node = history.findLast((m) => m.compaction);
  const c = node?.compaction;
  if (!c) return { summary: null, rest: history };
  return { summary: [c.summary, ...Object.values(node.notes ?? {})].join('\n\n'), rest: history.slice(history.findIndex((m) => m.id === c.coversUntilId) + 1) };
}

/**
 * What is sent for one stored message (null when nothing is: compaction nodes, failed answers without text, but one
 * cut off in the background, whose finished steps did their work); history: the whole conversation it is sent in (the
 * message alone for an estimate)
 */
export function requestMessage(m: MessageRecord, opts: BuildOptions = {}, history: readonly MessageRecord[] = [m]): ChatMessage | null {
  if (m.compaction) return null;
  if (m.role === 'assistant' && m.status === 'error' && m.meta?.finishReason !== 'background' && !m.parts.some((p) => p.type === 'text' && p.text)) return null;
  const sameModel = !!opts.model && m.meta?.providerId === opts.providerId && m.meta?.model === opts.model;
  // What a step with a tool call reasoned was sent back while the answer was written (turnMessages): it stays, so the
  // answer is sent as it was; the last step's only where reasoning is sent back
  const sent = sentInTurn(m);
  const reasoning = (p: Part) => p.type === 'reasoning' && (!!opts.resendReasoning || sent.has(p)) && (!!p.signature || sameModel);
  let parts: Part[] = m.parts.filter((p) => p.type === 'text' || p.type === 'tool' || p.type === 'step-start' || (p.type === 'provider-content' && p.kept) || reasoning(p));
  for (const t of transforms) parts = t(m, parts, history);
  parts = [...mediaSources.flatMap((f) => f(m, history)), ...parts];
  // Reasoning alone, or steps with nothing in them, are no message
  if (!m.wake && !parts.some((p) => p.type !== 'step-start' && p.type !== 'reasoning')) return null;
  const ended = m.role === 'assistant' && endedEarly(m);
  if (ended) {
    // After the results of its last calls, not beside the calls: a step of its own (one kept as received takes no text)
    const last = parts.slice(parts.findLastIndex((p) => p.type === 'step-start') + 1);
    parts = [...parts, ...(last.some((p) => p.type === 'tool') ? [{ type: 'step-start' as const }] : []), { type: 'text', text: `\n\n[${ended}]` }];
  }
  return { id: m.id, role: m.role, parts };
}

/** The parts of an answer's steps that were followed by another (a tool call's, or one the provider gave whole) */
function sentInTurn(m: MessageRecord): Set<Part> {
  const out = new Set<Part>();
  if (m.role !== 'assistant') return out;
  let seg: Part[] = [];
  for (const p of [...m.parts, { type: 'step-start' } as const]) {
    if (p.type !== 'step-start') {
      seg.push(p);
      continue;
    }
    if (seg.some((x) => x.type === 'tool' || x.type === 'provider-content')) for (const x of seg) out.add(x);
    seg = [];
  }
  return out;
}

/**
 * Why an earlier answer ended before it was finished, told after its text: the model sees only what it wrote, which
 * would otherwise read as finished
 */
function endedEarly(m: MessageRecord): string | undefined {
  if (m.meta?.finishReason === 'closed') return 'This answer was cut off here: the app was closed or reloaded.';
  if (m.status === 'aborted') return 'The user stopped this answer here.';
  if (m.meta?.finishReason === 'length') return 'This answer was cut off here: it reached the output length limit.';
  if (m.meta?.finishReason === 'limit') return 'This answer stopped here: it reached the limit of tool steps for one answer.';
  if (m.meta?.finishReason === 'followed') return 'This answer stopped here, unfinished: the user sent their next message while it was being written.';
  if (m.meta?.finishReason === 'background') return 'This answer was cut off here: the app was paused in the background.';
  return undefined;
}

/**
 * Converts the steps of this turn (separated by step-start) into assistant messages and tool results for sending.
 * Reasoning within the same turn is sent back in its place among the step's parts, since some models need it to
 * continue after a tool call; a step the provider gave whole goes back as received (vendorState.providerContent).
 */
export function turnMessages(msg: MessageRecord): ChatMessage[] {
  const out: ChatMessage[] = [];
  let seg: Part[] = [];
  const flush = () => {
    if (seg.some((p) => p.type === 'tool' || p.type === 'provider-content')) {
      const raw = seg.find((p): p is Extract<Part, { type: 'provider-content' }> => p.type === 'provider-content');
      out.push({
        id: `${msg.id}-s${out.length}`,
        role: 'assistant',
        parts: seg.filter((p) => p.type === 'text' || p.type === 'tool' || p.type === 'reasoning'),
        vendorState: raw ? { providerContent: raw } : undefined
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
