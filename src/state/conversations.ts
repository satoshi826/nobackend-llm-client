// The conversations and their messages: the list, the chat not saved yet, what is being written, and saving them all.
// A conversation is named by its id; which one is open is the screen's (state/screen/open.ts), which hears of every
// message that changes (onMessage).
import { batch, computed, effect, signal } from '@preact/signals';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
import { pathToLeaf } from '../lib/chat/tree';
import { titleFrom } from '../lib/chat/title';
import { accountInUse, defaultModel, visibleModels } from './models';
import { showToast } from './toast';
import { keyInfos, vaultStatusKnown } from './keys';
import { t } from './messages';
import { keepData } from './keep-data';
import { registerHeldData } from './lifecycle';
import { readCurrent } from './read-current';
import { messageOf } from '../lib/parse';

export const conversations = signal<Conversation[]>([]);

function makeChat(temporary: boolean): Conversation {
  const now = Date.now();
  const m = defaultModel();
  return {
    id: repo.newId(),
    title: t('conv.newChat'),
    createdAt: now,
    updatedAt: now,
    currentLeafId: null,
    providerId: m.providerId,
    modelId: m.modelId,
    pinned: 0,
    tags: [],
    temporary: temporary || undefined
  };
}

/** The chat not saved yet. It keeps its id when it is saved, with its first message, and another takes its place */
export const newChat = signal<Conversation>(makeChat(false));

// Its model is filled in when the model list arrives later, and, once the key status is known, a new chat that
// landed on a provider without a usable key switches to one that can be used right away (the default is chosen before
// keys are known at startup)
effect(() => {
  const known = vaultStatusKnown.value;
  void keyInfos.value;
  if (!visibleModels.value.length) return;
  const c = newChat.peek();
  if (c.modelId && !(known && !accountInUse(c.providerId))) return;
  const m = defaultModel();
  if (!m.modelId || (c.modelId && (m.providerId === c.providerId || !accountInUse(m.providerId)))) return;
  newChat.value = { ...c, providerId: m.providerId, modelId: m.modelId };
});

/** Start the new chat over. It is the same chat: what was typed and attached there stays with it */
export function resetNewChat(temporary: boolean) {
  const { id } = newChat.peek();
  repo.setTemporary(id, temporary);
  newChat.value = { ...makeChat(temporary), id };
}

function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort((a, b) => b.pinned - a.pinned || b.updatedAt - a.updatedAt);
}

export type { SearchHit } from '../lib/db/repo';
let titles = new Map<string, string>();
/**
 * Each conversation's title by id. The same Map until a title changes, is added or goes, so what shows titles is not
 * drawn again when a conversation only moves (a message sent in it)
 */
export const conversationTitles = computed(() => {
  const next = new Map(conversations.value.map((c) => [c.id, c.title]));
  if (next.size !== titles.size || [...next].some(([id, title]) => titles.get(id) !== title)) titles = next;
  return titles;
});

/** Messages whose text matches a search (the sidebar's search) */
export const searchMessages = (query: string, signal?: AbortSignal): Promise<repo.SearchHit[]> => repo.searchMessages(query, signal);

/** How many saved things (files, images) a chat made: they can go with it when it is deleted */
export const countMadeIn = (id: string): Promise<number> => repo.countMadeIn(id);

export async function loadConversations() {
  conversations.value = sortConversations(await readCurrent(() => conversations.peek(), repo.listConversations));
}

/** Messages being written (status 'streaming'), newer than their saved copy. Each is the writer's own object, which it keeps changing: what keeps one copies it */
export const liveMessages = new Map<string, MessageRecord>();

/** A message is no longer written (it ended, or its run failed) */
export const endWriting = (id: string) => void liveMessages.delete(id);

let told: ((m: MessageRecord) => void) | undefined;
/** Told of every message that changes, saved or not, and of one being written with each piece of it: what shows a conversation */
export const onMessage = (f: typeof told) => void (told = f);

/** A message changed. One being written is kept in memory until it ends, with no need to save it */
export function showMessage(m: MessageRecord) {
  if (m.status === 'streaming') liveMessages.set(m.id, m);
  else endWriting(m.id);
  told?.(m);
}

/** Save a message and show it (a temporary conversation's stays in memory: the storage decides from its conversation) */
export async function saveMessage(m: MessageRecord) {
  await repo.putMessage(m);
  showMessage(m);
}

/** A message as read with nothing here writing it: one still 'streaming' was cut off when the app was closed or reloaded */
export const settledOf = (m: MessageRecord): MessageRecord => (m.status === 'streaming' ? { ...m, status: 'aborted', meta: { ...m.meta, finishReason: 'closed' } } : m);

/** Every message of a conversation by id, as it is now */
export async function messagesOf(convId: string): Promise<Map<string, MessageRecord>> {
  const read = await repo.listMessages(convId);
  return new Map(
    read.map((m) => {
      const live = liveMessages.get(m.id);
      return [m.id, live ? { ...live, parts: live.parts.map((p) => ({ ...p })) } : settledOf(m)];
    })
  );
}

/** The whole path to a message of a conversation (messagesOf) */
export const pathTo = async (convId: string, leafId: string | null): Promise<MessageRecord[]> => pathToLeaf(await messagesOf(convId), leafId);

/** Change a conversation, or the new chat, which is saved with its first message */
export async function updateConversation(patch: Partial<Conversation>, id: string) {
  const conv = conversations.value.find((c) => c.id === id);
  if (!conv) {
    if (newChat.value.id === id) newChat.value = { ...newChat.value, ...patch };
    return;
  }
  const next = { ...conv, ...patch };
  conversations.value = conversations.value.map((c) => (c.id === id ? next : c));
  await repo.putConversation(next);
}

/** Something happened in a conversation (a reply ended): it moves up the list, in one change of it */
export function touchConversation(id: string) {
  const conv = conversations.value.find((c) => c.id === id);
  if (!conv) return;
  const next = { ...conv, updatedAt: Date.now() };
  conversations.value = sortConversations(conversations.value.map((c) => (c.id === id ? next : c)));
  void repo.putConversation(next);
}

/** The conversation as saved: a new one is, before its first message, whose text names it */
export async function saveConversation(chat: Conversation, firstText: string): Promise<Conversation> {
  const saved = conversations.peek().find((c) => c.id === chat.id);
  if (saved) return saved;
  const now = Date.now();
  const conv: Conversation = { ...(newChat.peek().id === chat.id ? newChat.peek() : chat), title: titleFrom(firstText), createdAt: now, updatedAt: now };
  await repo.addConversation(conv);
  batch(() => {
    conversations.value = [conv, ...conversations.value];
    if (newChat.peek().id === conv.id) newChat.value = makeChat(false);
  });
  if (!conv.temporary) void keepData();
  return conv;
}

/**
 * Delete a conversation: it leaves the list at once, in the same task as the call (so a press's motion shows it go),
 * then is deleted from storage; if that fails it comes back to the list and a toast says why (false). withItems: also
 * delete the images and files made in it
 */
export async function removeConversation(id: string, withItems = false): Promise<boolean> {
  const at = conversations.value.findIndex((c) => c.id === id);
  const removed = conversations.value[at];
  conversations.value = conversations.value.filter((c) => c.id !== id);
  try {
    await repo.deleteConversation(id, withItems);
    return true;
  } catch (e) {
    if (removed && !conversations.value.some((c) => c.id === id)) conversations.value = [...conversations.value.slice(0, at), removed, ...conversations.value.slice(at)];
    showToast(messageOf(e), 'error');
    return false;
  }
}

// The working folders were deleted with the files: none is named
registerHeldData(async () => {
  for (const { workDirId: _, ...c } of conversations.value) await repo.putConversation(c);
});
