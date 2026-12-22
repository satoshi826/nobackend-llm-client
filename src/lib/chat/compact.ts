// Conversation compaction (replaces the older part with a summary).
// - The original history is never deleted. A compaction node is put into the conversation tree above the last question and replaced by the summary only when sending (runner.buildRequestMessages)
// - The most recent exchanges are kept verbatim, not summarized (their details are the most likely to be needed)
// - If there was a previous compaction, re-summarize "previous summary + the conversation since"
import type { MessageRecord } from '../db/schema';
import type { ChatMessage, Part } from '../providers/types';
import { getLang, LANG_ENGLISH_NAMES } from '../i18n';
import { estimateTokens, inputBudget } from './context';
import { afterCompaction, isNotice, notesBlock, notesToSend, requestMessage } from './request';
import { measure, pruneThreshold, pruneUntil } from './prune';
import { completeText, type ExtractOptions } from './extract';
import { t as tc } from './messages';

/** Number of most recent messages kept without summarizing */
export const KEEP_RECENT = 4;

export interface CompactionPlan {
  /** Previous summary to include in the new one (if any) */
  previousSummary: string | null;
  /** Messages to summarize this time */
  toSummarize: MessageRecord[];
  /** Messages kept verbatim after them */
  kept: number;
  /** Everything up to (and including) this message is replaced by the summary */
  coversUntilId: string;
  /**
   * Where the summary node goes: above the last question, so every answer and version of it (a regenerated
   * answer, an edited question) comes after the summary
   */
  parentId: string | null;
}

/** Decide the compaction range from path (root → tail). null if the conversation is not long enough to compact */
export function planCompaction(path: MessageRecord[], keepRecent = KEEP_RECENT): CompactionPlan | null {
  const last = path.findLast((m) => m.compaction)?.compaction;
  const previousSummary = last?.summary ?? null;
  const start = last ? path.findIndex((m) => m.id === last.coversUntilId) + 1 : 0;
  const candidates = path.slice(start).filter((m) => m.wake || (!m.compaction && m.parts.some((p) => p.type === 'text' && p.text.trim())));
  if (candidates.length <= keepRecent) return null;
  // The boundary, moved back so the kept part starts with a message the user wrote
  const cut = candidates.findLastIndex((m, i) => i <= candidates.length - keepRecent && m.role === 'user' && !m.wake);
  if (cut <= 0) return null;
  const toSummarize = candidates.slice(0, cut);
  const covered = toSummarize.at(-1);
  // The kept part starts with a user message, so the last question is after the summarized range
  const lastQuestion = path.findLast((m) => m.role === 'user');
  if (!covered || !lastQuestion) return null;
  return { previousSummary, toSummarize, kept: candidates.length - cut, coversUntilId: covered.id, parentId: lastQuestion.parentId };
}

/**
 * How a summary is written. In English like every prompt (the request is the same in every UI language); the summary is
 * written in the conversation's language, the UI language when that is unclear (the user reads it too)
 */
const summaryForm = () => `Write in the language of the conversation (if unclear, in ${LANG_ENGLISH_NAMES[getLang()]}), mainly as bullet points, under these headings in that language:

## Goal and topic
## Key facts and assumptions (names, numbers, conditions, the user's preferences and constraints)
## Decisions and conclusions
## Open points and next steps
## Most recent flow

- Write nothing that is not in the conversation.
- Keep exactly what may be needed exactly later: code, commands, settings, file names, URLs.
- Output only the summary, with no preamble.`;

/** The summarizing instruction, for a model given the conversation as a transcript */
export const summaryInstruction = (): string =>
  `You summarize a conversation so that it can go on from the summary alone, without losing anything needed to continue it.\n${summaryForm()}`;

/**
 * The message that asks the chat's own model for the summary, after the conversation (path) as the chat sends it, so the
 * request starts with the chat's last one and reads it from the prompt cache. It names where the summary stops: before
 * the first question kept
 */
export function summaryAsk(plan: CompactionPlan, path: MessageRecord[]): MessageRecord {
  const after = path.slice(path.findIndex((m) => m.id === plan.coversUntilId) + 1);
  const kept = after.find((m) => m.role === 'user');
  const start = kept ? kept.parts.map((p) => (p.type === 'text' ? p.text : '')).join('').trim().slice(0, 100) : '';
  const until = start ? ` up to the user's message that begins ${JSON.stringify(start)} (not included: it and everything after it stay as they are)` : '';
  const last = path.at(-1);
  return {
    id: 'summary-ask',
    conversationId: last?.conversationId ?? '',
    parentId: last?.id ?? null,
    role: 'user',
    createdAt: Date.now(),
    status: 'done',
    parts: [
      {
        type: 'text',
        text: notesBlock([
          `The app asks for a summary of this conversation${until}, with the summary of an earlier part if there is one, to be sent in place of it, so that the conversation can go on from the summary alone, without losing anything needed to continue it. Call no tool.\n${summaryForm()}`
        ])
      }
    ]
  };
}

export function buildTranscript(plan: CompactionPlan, maxTokens?: number | null): string {
  const lines: string[] = [];
  for (const m of plan.toSummarize) {
    const text = m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
    if (!m.wake) lines.push(`${m.role === 'user' ? '[User]' : '[Assistant]'}\n${text}`);
    // What the app told once would be forgotten with these messages
    const told = [m.notes, ...m.parts.map((p) => (p.type === 'tool' ? p.notes : undefined))].flatMap((n) => Object.entries(n ?? {}).flatMap(([k, v]) => (isNotice(k) ? [v] : [])));
    if (told.length) lines.push(`[App]\n${told.join('\n')}`);
  }
  let body = lines.join('\n\n');
  // If it may exceed the summarizing model's context length, cut the old end (the previous summary covers it, so older parts are the safest to lose)
  if (maxTokens && estimateTokens(body) > maxTokens) {
    while (lines.length > 1 && estimateTokens(lines.join('\n\n')) > maxTokens) lines.shift();
    body = '(Earlier messages left out: too long)\n\n' + lines.join('\n\n');
  }
  return (plan.previousSummary ? `# Summary so far\n${plan.previousSummary}\n\n# Conversation since then\n` : '# Conversation\n') + body;
}

export interface SummarizeOptions extends ExtractOptions {
  contextLength?: number;
}

/** Generate the summary (discard reasoning and collect only the text) */
export async function summarize(plan: CompactionPlan, o: SummarizeOptions): Promise<string> {
  const budget = inputBudget(o.contextLength, 4096);
  const instruction = summaryInstruction();
  const transcript = buildTranscript(plan, budget ? budget - estimateTokens(instruction) - 200 : null);
  const messages: ChatMessage[] = [
    { id: 's', role: 'system', parts: [{ type: 'text', text: instruction }] },
    { id: 'u', role: 'user', parts: [{ type: 'text', text: transcript }] }
  ];
  const out = await completeText(messages, o);
  if (!out) throw new Error(tc('summary.empty'));
  return out;
}

/**
 * Whether to compact before sending `tokens` of input (old results already left out: estimateRequest): once it reaches
 * the share of the context length set, or the input budget, past which the oldest messages would be dropped with no
 * summary of them, whichever comes first. Never without a known context length
 */
export function compactionDue(tokens: number, contextLength: number | null, budget: number | null, threshold: number): boolean {
  return !!contextLength && tokens >= Math.min(contextLength * threshold, budget ?? Infinity);
}

/** Estimated input tokens if the current path were sent (taking compaction into account), by where they come from */
export interface RequestEstimate {
  /** The system prompt: the user's instructions and the app's own note */
  instructions: number;
  /** What features tell the model with the user's messages (the working folder's files, the skills, the date) */
  notes: number;
  /** The last compaction's summary */
  summary: number;
  /** The messages' own text */
  messages: number;
  /** What features add to messages when sending (attached files, skills, notes for images) */
  attachments: number;
  /** Tool calls and their results (old results left out, as they are sent: prune.ts) */
  tools: number;
  /** Messages sent besides the system prompt */
  count: number;
  total: number;
}

const textTokens = (parts: Part[]) => parts.reduce((n, p) => n + (p.type === 'text' ? estimateTokens(p.text) : 0), 0);

type MessageEstimate = { role: MessageRecord['role']; messages: number; attachments: number; tools: number; saving: number } | null;
/**
 * Per stored message (records are replaced, never changed in place, so the object is the key): while a reply
 * streams, only the reply is counted again, not the whole conversation on every update
 */
const perMessage = new WeakMap<MessageRecord, MessageEstimate>();

function estimateMessage(m: MessageRecord): MessageEstimate {
  const known = perMessage.get(m);
  if (known !== undefined) return known;
  const sent = requestMessage(m);
  let e: MessageEstimate = null;
  if (sent) {
    // Sent without reasoning: what is not text is its tool calls
    const { tokens, text, saving } = measure(sent);
    const own = Math.min(text, textTokens(m.parts));
    e = { role: sent.role, messages: own + 4, attachments: text - own, tools: tokens - 4 - text, saving }; // + 4: the role etc. (as messageTokens)
  }
  perMessage.set(m, e);
  return e;
}

/** budget: the input's token budget (context.ts inputBudget), past a share of which old tool results are left out */
export function estimateRequest(path: MessageRecord[], system: string, budget: number | null): RequestEstimate {
  const e = { instructions: estimateTokens(system), notes: 0, summary: 0, messages: 0, attachments: 0, tools: 0, count: 0, total: 0 };
  const { summary, rest } = afterCompaction(path);
  if (summary !== null) e.summary = estimateTokens(summary);
  const sent = rest.flatMap((m) => estimateMessage(m) ?? []);
  const until = pruneUntil(
    sent.map((x) => ({ role: x.role, tokens: x.messages + x.attachments + x.tools, saving: x.saving })),
    pruneThreshold(budget)
  );
  sent.forEach((x, i) => {
    e.count++;
    e.messages += x.messages;
    e.attachments += x.attachments;
    e.tools += x.tools - (i < until ? x.saving : 0);
  });
  for (const notes of notesToSend(rest).values()) e.notes += estimateTokens(notesBlock(notes));
  e.total = e.instructions + e.notes + e.summary + e.messages + e.attachments + e.tools;
  return e;
}
