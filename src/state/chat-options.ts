// Options for one chat, chosen before it starts or along the way (header → ツール・出力): which tools the model is
// offered, how long an answer may be, how much the model thinks, and whether its earlier reasoning is sent back.
// A tool left out costs no tokens: neither it nor the notes that go with it are sent. Saved with the chat (and its
// backups); a new chat starts from the defaults.
import type { Conversation, SavedChatOptions } from '../lib/db/schema';
import type { ModelCapabilities, ModelInfo } from '../lib/providers/types';
import { getPreset, PRESETS } from '../lib/providers/registry';
import { settings } from './settings';
import { conversations, currentConv, updateConversation } from './conversations';

export interface ChatOptions {
  /** What is turned off: whole groups by their tool provider's id, single tools by name */
  off: ReadonlySet<string>;
  /** Tools are offered even where they are off by default (toolsHeldBack) */
  tools: boolean;
  /** The most an answer may be, in tokens (null: the model's own limit) */
  maxTokens: number | null;
  /** How much the model thinks, one of its levels ('none': not at all; null: its default) */
  reasoningEffort: string | null;
  /** Send the model's earlier reasoning back with the history (null: as the model needs, with Settings → チャット on) */
  resendReasoning: boolean | null;
}

export const DEFAULT_CHAT_OPTIONS: ChatOptions = { off: new Set(), tools: false, maxTokens: null, reasoningEffort: null, resendReasoning: null };

/** Options read from what a chat stored, kept while it stays the same */
const read = new WeakMap<SavedChatOptions, ChatOptions>();

export function chatOptionsOf(conv: Pick<Conversation, 'options'>): ChatOptions {
  const s = conv.options;
  if (!s) return DEFAULT_CHAT_OPTIONS;
  let o = read.get(s);
  if (!o) read.set(s, (o = { off: new Set(s.off), tools: !!s.tools, maxTokens: s.maxTokens ?? null, reasoningEffort: s.reasoningEffort ?? null, resendReasoning: s.resendReasoning ?? null }));
  return o;
}

/** Options as they are stored: only what differs from the defaults (none when nothing does) */
function saved(o: ChatOptions): SavedChatOptions | undefined {
  const s: SavedChatOptions = {
    ...(o.off.size ? { off: [...o.off] } : {}),
    ...(o.tools ? { tools: true as const } : {}),
    ...(o.maxTokens !== null ? { maxTokens: o.maxTokens } : {}),
    ...(o.reasoningEffort !== null ? { reasoningEffort: o.reasoningEffort } : {}),
    ...(o.resendReasoning !== null ? { resendReasoning: o.resendReasoning } : {})
  };
  return Object.keys(s).length ? s : undefined;
}

/**
 * What the reasoning of earlier answers is to a model: never: its provider takes none back; required: always sent;
 * helps: sent while Settings → チャット says so; undefined: of no use to it, so sent only when the chat asks for it
 */
export function earlierReasoningOf(providerId: string, modelId: string): 'never' | 'required' | 'helps' | undefined {
  const preset = getPreset(providerId);
  return preset.reasoningResend === 'never' ? 'never' : preset.earlierReasoning?.(modelId);
}

/** Whether a chat's request sends the reasoning of earlier answers back: as the model needs, unless the chat chose */
export function sendsReasoningBack(conv: Pick<Conversation, 'options'>, providerId: string, modelId: string): boolean {
  const need = earlierReasoningOf(providerId, modelId);
  if (need === 'never' || need === 'required') return need === 'required';
  return chatOptionsOf(conv).resendReasoning ?? (settings.value.resendReasoning && need === 'helps');
}

/** Levels from least to most, thinking turned off first: providers list theirs in any order */
export const EFFORT_NAMES = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const effortRank = (e: string) => {
  const i = EFFORT_NAMES.findIndex((x) => x === e);
  return i < 0 ? EFFORT_NAMES.length : i;
};

/**
 * The steps of a model's thinking control: its levels from least to most (off first, where it can be turned off), and
 * the one it takes when none is chosen, when its provider says (left undefined when that is not one of the levels)
 */
export function thinkingSteps(c: ModelCapabilities | undefined): { levels: string[]; default?: string } {
  const levels = [...new Set(c?.reasoningEffort ?? [])].sort((a, b) => effortRank(a) - effortRank(b));
  return { levels, ...(c?.defaultEffort && levels.includes(c.defaultEffort) ? { default: c.defaultEffort } : {}) };
}

/**
 * Why a model that can be sent tools is not, until its chat asks for them (null: it is sent them): its server refused
 * them, or its context is too short to share with them
 */
export function toolsHeldBack(m: ModelInfo | undefined): 'refused' | 'short' | null {
  if (!m?.capabilities.tools) return null;
  if (m.refusesTools) return 'refused';
  const from = PRESETS[m.providerId]?.toolsFromContext;
  return from && m.contextLength && m.contextLength < from ? 'short' : null;
}

/** Why this chat sends a model that can call tools none (null: it sends them): off by default, and not asked for */
export const toolsOff = (conv: Pick<Conversation, 'options'>, m: ModelInfo | undefined) => (chatOptionsOf(conv).tools ? null : toolsHeldBack(m));

/** Whether a tool is offered in this chat (neither it nor its group is turned off) */
export const toolOn = (o: ChatOptions, group: string, tool: string) => !o.off.has(group) && !o.off.has(tool);

/** Change a chat's options, saved with it (a new chat's when it is first sent); the open one's, unless one is named */
export function setChatOptions(patch: Partial<ChatOptions>, id?: string): Promise<void> {
  const conv = id ? conversations.value.find((c) => c.id === id) : currentConv.value;
  return updateConversation({ options: saved({ ...chatOptionsOf(conv ?? {}), ...patch }) }, id);
}
