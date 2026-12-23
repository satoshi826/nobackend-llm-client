// Reply suggestions after an answer
import { signal } from '@preact/signals';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
import { getPreset } from '../lib/providers/registry';
import { SUGGESTIONS } from '../lib/providers/presets/define';
import { generateSuggestions } from '../lib/chat/suggest';
import { vaultTransport as transport } from '../lib/vault/client';
import { settings } from './settings';
import { authFor } from './keys';
import { accountInUse, modelOf, providerById } from './models';
import { saveMessage } from './conversations';
import { connectionSettingsOf, parseModelRef, providerOptionsFor, recordUsage } from './request-helpers';

/** The answers whose reply suggestions are being generated, one per conversation, by conversation id */
const suggesting = signal<ReadonlyMap<string, { answer: string; ctrl: AbortController }>>(new Map());
export const isSuggesting = (m: MessageRecord): boolean => suggesting.value.get(m.conversationId)?.answer === m.id;

/** Cancel a conversation's in-progress reply suggestions (on send, or when the user starts typing) */
export function cancelSuggestions(convId: string) {
  const s = suggesting.peek().get(convId);
  if (!s) return;
  s.ctrl.abort();
  suggesting.value = new Map([...suggesting.peek()].filter(([id]) => id !== convId));
}

/** After an answer, generate reply suggestions and save them on the answer (shows nothing on failure) */
export async function suggestReplies(conv: Conversation, final: MessageRecord, history: MessageRecord[]) {
  const s = settings.value;
  if (!s.replySuggestions || final.status !== 'done') return;
  if (!final.parts.some((p) => p.type === 'text' && p.text.trim())) return;
  const chosen = parseModelRef(s.suggestionModel);
  if (!chosen && connectionSettingsOf(conv.providerId)[SUGGESTIONS] === false) return;
  const ref = chosen ?? { providerId: conv.providerId, modelId: conv.modelId };
  const cfg = providerById(ref.providerId);
  if (!cfg || !ref.modelId || !accountInUse(cfg.id)) return;
  cancelSuggestions(conv.id);
  const ctrl = new AbortController();
  suggesting.value = new Map(suggesting.peek()).set(conv.id, { answer: final.id, ctrl });
  try {
    const list = await generateSuggestions([...history, final], Math.max(1, s.suggestionTurns), Math.max(1, s.suggestionCount), {
      provider: cfg,
      preset: getPreset(cfg.id),
      auth: authFor(cfg.id),
      transport,
      model: ref.modelId,
      efforts: modelOf(ref.providerId, ref.modelId)?.capabilities.reasoningEffort,
      providerOptions: providerOptionsFor(cfg.id, 'summary'),
      signal: ctrl.signal,
      onUsage: (usage, costUsd) => recordUsage({ id: repo.newId(), conversationId: conv.id, providerId: cfg.id, model: ref.modelId, kind: 'suggest', usage, costUsd, temporary: conv.temporary })
    });
    if (ctrl.signal.aborted || !list.length) return;
    await saveMessage({ ...((await repo.getMessage(final.id)) ?? final), suggestions: list });
  } catch {
    /* Reply suggestions are only an aid, so failures are not reported */
  } finally {
    if (suggesting.peek().get(conv.id)?.ctrl === ctrl) cancelSuggestions(conv.id);
  }
}
