// Conversation list, the displayed conversation, and its messages.
// A new chat is an "unsaved conversation (draft)", with the id it keeps when it is saved on the first send.
import { batch, computed, effect, signal, type Signal } from '@preact/signals';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
import { pathToLeaf, resolveLeaf } from '../lib/chat/tree';
import { titleFrom } from '../lib/chat/title';
import { accountInUse, defaultModel, visibleModels } from './models';
import { mainView, showToast, sidebarOpen, sidebarTab } from './ui';
import { registerRoute, setHash as setRouteHash } from './router';
import { keyInfos, vaultStatusKnown } from './keys';
import { t } from './messages';
import { keepData } from './keep-data';
import { draftOf, dropDraft, moveDraft } from './drafts';
import { registerHeldData } from './lifecycle';
import { isRecord, messageOf } from '../lib/parse';

export const conversations = signal<Conversation[]>([]);
/**
 * ID of the open saved conversation (null means a draft). It changes as soon as one is chosen: what needs no message
 * (the list's selection, the header, the input box) follows it at once, while its messages are read
 */
export const currentId = signal<string | null>(null);
/** ID of the conversation whose messages `messages` holds: the open one, or until its first messages are read, the one before */
export const shownId = signal<string | null>(null);
/** Messages of the shown conversation: its whole tree, or while the rest is read, the latest of its path (`messagesLoaded`) */
export const messages = signal<MessageRecord[]>([]);
/** `messages` holds every message of the shown conversation */
const complete = signal(true);
/** Every message of the open conversation is read: what needs its whole history waits for this (`whenMessagesLoaded`) */
export const messagesLoaded = computed(() => shownId.value === currentId.value && complete.value);

function makeDraft(temporary: boolean): Conversation {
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

export const draft = signal<Conversation>(makeDraft(false));

// The draft's model is filled in when the model list arrives later, and, once the key status is known, a new chat that
// landed on a provider without a usable key switches to one that can be used right away (the default is chosen before
// keys are known at startup)
effect(() => {
  const known = vaultStatusKnown.value;
  void keyInfos.value;
  if (!visibleModels.value.length) return;
  const d = draft.peek();
  if (d.modelId && !(known && currentId.peek() === null && !accountInUse(d.providerId))) return;
  const m = defaultModel();
  if (!m.modelId || (d.modelId && (m.providerId === d.providerId || !accountInUse(m.providerId)))) return;
  draft.value = { ...d, providerId: m.providerId, modelId: m.modelId };
});

export const isDraft = computed(() => currentId.value === null);
/** The displayed conversation (including a draft; always present) */
export const currentConv = computed<Conversation>(() => (currentId.value ? conversations.value.find((c) => c.id === currentId.value) : undefined) ?? draft.value);

/** What waits in the open conversation's input box */
export const currentDraft = computed(() => draftOf(currentConv.value.id));

/** The open conversation's messages by id */
export const messagesById = computed(() => new Map(messages.value.map((m) => [m.id, m])));

/** The leaf of the shown conversation: the path and what is made from it follow it, not every change to the list */
const shownLeaf = computed(() => {
  const id = shownId.value;
  return id ? (conversations.value.find((c) => c.id === id)?.currentLeafId ?? null) : null;
});

/** The path on screen: the shown conversation's (the latest part of it while the rest is read) */
export const shownPath = computed<MessageRecord[]>(() => (shownId.value ? pathToLeaf(messagesById.value, shownLeaf.value) : []));

/** The open conversation's path, once all its messages are read (empty until then) */
export const currentPath = computed<MessageRecord[]>(() => (messagesLoaded.value ? shownPath.value : []));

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
  conversations.value = sortConversations(await repo.listConversations());
}

/**
 * Show a new chat. It takes the place of the one not yet saved, and what was typed and attached there goes with it (a
 * temporary chat turned on or off, a new chat chosen again after looking at another)
 */
export function startNewChat(temporary = false) {
  opening = null;
  const before = draft.peek().id;
  const unsaved = !conversations.peek().some((c) => c.id === before);
  batch(() => {
    currentId.value = null;
    shownId.value = null;
    messages.value = [];
    complete.value = true;
    draft.value = makeDraft(temporary);
    if (unsaved) moveDraft(before, draft.value.id);
    sidebarOpen.value = false;
    mainView.value = { kind: 'chat' };
    sidebarTab.value = 'chats';
  });
  setHash(null);
}

/**
 * Messages being written (status 'streaming'), newer than their saved copy: reopening their conversation shows these.
 * Each is the writer's own object, which it keeps changing: what keeps one copies it (`copyOf`)
 */
export const liveMessages = new Map<string, MessageRecord>();

/**
 * Each message being written, as it grows: only that message's view reads it, so `messages` (and the lists, the path
 * and the context meter made from it) change when a message starts or ends, not with every piece of text
 */
const writing = new Map<string, Signal<MessageRecord>>();
export const writingOf = (id: string): Signal<MessageRecord> | undefined => writing.get(id);

/** A message is no longer written (it ended, also while another conversation was open, or its run failed) */
export function endWriting(id: string) {
  liveMessages.delete(id);
  writing.delete(id);
}

/**
 * Take updates of messages: the ones still being written go to their own signal; the others (one that started or
 * ended, or any other change) are returned, for `messages`
 */
export function takeWriting(updates: Map<string, MessageRecord>): Map<string, MessageRecord> {
  const settled = new Map<string, MessageRecord>();
  for (const [id, m] of updates) {
    const live = writing.get(id);
    if (live && m.status === 'streaming') {
      live.value = m;
      continue;
    }
    settled.set(id, m);
    if (m.status === 'streaming') writing.set(id, signal(m));
    else writing.delete(id);
  }
  return settled;
}

/**
 * A copy of a message as it is now, to show or keep while its writer goes on changing it: a part that did not change
 * since it was last shown stays the same object, so what shows it is not drawn again
 */
function copyOf(m: MessageRecord): MessageRecord {
  const before = (writing.get(m.id)?.peek() ?? messagesById.peek().get(m.id))?.parts;
  return { ...m, parts: m.parts.map((p, i) => (before?.[i] && sameFields(before[i], p) ? before[i] : { ...p })) };
}

/** Messages being written whose changes wait for the next frame: copied and shown then, once however often they changed */
const pending = new Map<string, MessageRecord>();
let pendingFrame = 0;
function flushPending() {
  pendingFrame = 0;
  if (!pending.size) return;
  const ups = new Map([...pending].map(([id, m]) => [id, copyOf(m)]));
  pending.clear();
  batch(() => {
    const settled = takeWriting(ups);
    if (settled.size) messages.value = messages.value.map((m) => settled.get(m.id) ?? m);
  });
}

/**
 * Show a message without saving it: added to the open conversation, or in place of its older copy there. A message
 * being written is kept in memory until it ends, and its changes are shown once per frame; any other change at once
 */
export function showMessage(m: MessageRecord) {
  const streaming = m.status === 'streaming';
  if (streaming) liveMessages.set(m.id, m);
  if (m.conversationId === opening?.id) opening.changed.set(m.id, copyOf(m));
  if (m.conversationId === shownId.value) {
    const shown = messagesById.value.has(m.id);
    if (shown && streaming) {
      pending.set(m.id, m);
      if (!pendingFrame) pendingFrame = requestAnimationFrame(flushPending);
      return;
    }
    pending.delete(m.id);
    const copy = copyOf(m);
    messages.value = shown ? messages.value.map((x) => (x.id === copy.id ? copy : x)) : [...messages.value, copy];
  }
  if (!streaming) endWriting(m.id);
}

function sameFields(a: unknown, b: unknown): boolean {
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

/** Save a message and show it (a temporary conversation's stays in memory: the storage decides from its conversation) */
export async function saveMessage(m: MessageRecord) {
  await repo.putMessage(m);
  showMessage(m);
}

/** Messages read first when a conversation opens: the latest of its path, a page or two of the list */
const HEAD = 16;

/** A conversation whose messages are being read, with its messages shown meanwhile (newer than what the read finds) */
interface Opening {
  id: string;
  changed: Map<string, MessageRecord>;
  /** Its messages are all shown, or it was dropped */
  done: Promise<void>;
  finish(): void;
}
/** The conversation last chosen, while its messages are read: choosing another drops it */
let opening: Opening | null = null;

function beginOpening(id: string): Opening {
  let finish = () => {};
  const done = new Promise<void>((r) => (finish = r));
  return { id, changed: new Map(), done, finish };
}

/**
 * Open a conversation. What needs no message follows at once; what was shown stays until the latest of its messages
 * are read, which then show, and the rest is read after them
 */
export async function openConversation(id: string) {
  const pending = opening?.id === id ? opening : null;
  const load = pending || (shownId.value === id && complete.value) ? null : beginOpening(id);
  if (!pending) opening = load;
  batch(() => {
    currentId.value = id;
    sidebarOpen.value = false;
    mainView.value = { kind: 'chat' };
    sidebarTab.value = 'chats';
  });
  setHash(id);
  if (pending) return pending.done;
  if (!load) return;
  try {
    const leaf = conversations.value.find((c) => c.id === id)?.currentLeafId;
    const head = leaf ? await repo.listHead(id, leaf, HEAD) : { messages: [], all: false };
    if (opening !== load) return;
    if (head.messages.length) show(load, head.messages, head.all);
    if (!head.all) {
      const all = await repo.listMessages(id);
      if (opening !== load) return;
      show(load, all, true);
    }
  } finally {
    load.finish();
    if (opening === load) opening = null;
  }
  // Repair a leaf that points at a message that was never written (closed right as a reply started)
  const conv = conversations.value.find((c) => c.id === id);
  if (conv) {
    const leaf = resolveLeaf(messages.value, conv.currentLeafId);
    if (leaf !== conv.currentLeafId) await updateConversation({ currentLeafId: leaf }, id);
  }
}

/** A message as read with nothing here writing it: one still 'streaming' was cut off when the app was closed or reloaded */
const settledOf = (m: MessageRecord): MessageRecord => (m.status === 'streaming' ? { ...m, status: 'aborted', meta: { ...m.meta, finishReason: 'closed' } } : m);

/**
 * Show what was read of the conversation being opened. A copy in memory is newer than the one read: one shown since
 * its first messages showed, one changed while they were read, one being written
 */
function show(load: Opening, read: MessageRecord[], all: boolean) {
  const first = shownId.value !== load.id;
  const kept = first ? load.changed : messagesById.value;
  const newer = new Map(kept);
  for (const m of liveMessages.values()) if (m.conversationId === load.id && !newer.has(m.id)) newer.set(m.id, copyOf(m));
  const list = read.map((m) => newer.get(m.id) ?? settledOf(m));
  const ids = new Set(list.map((m) => m.id));
  for (const m of newer.values()) {
    if (m.conversationId !== load.id || ids.has(m.id)) continue;
    ids.add(m.id);
    list.push(m);
  }
  // `messages` holds each message's latest copy from here; one still written gets its own signal again with its next piece
  if (first) writing.clear();
  batch(() => {
    shownId.value = load.id;
    messages.value = list;
    complete.value = all;
  });
}

/** Wait until every message of the open conversation is read (at once when they are) */
export async function whenMessagesLoaded(): Promise<void> {
  while (!messagesLoaded.value && opening) await opening.done;
}

/** Every message of a conversation by id, open or not: from what is shown once all of it is read, else from storage */
export async function messagesOf(convId: string): Promise<Map<string, MessageRecord>> {
  if (opening?.id === convId) await opening.done;
  if (shownId.peek() === convId && complete.peek()) return messagesById.peek();
  const read = await repo.listMessages(convId);
  return new Map(
    read.map((m) => {
      const live = liveMessages.get(m.id);
      return [m.id, live ? copyOf(live) : settledOf(m)];
    })
  );
}

/** The whole path to a message of a conversation, open or not (messagesOf) */
export const pathTo = async (convId: string, leafId: string | null): Promise<MessageRecord[]> => pathToLeaf(await messagesOf(convId), leafId);

/** Change the conversation's settings (changes the draft if it is a draft) */
export async function updateConversation(patch: Partial<Conversation>, id: string | null = currentId.value) {
  if (!id) {
    draft.value = { ...draft.value, ...patch, id: draft.value.id };
    return;
  }
  const conv = conversations.value.find((c) => c.id === id);
  if (!conv) return;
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

/** The conversation as saved: a new chat (the open one, unless given) is saved with its first message, and stays open if it is */
export async function persistDraft(firstText: string, chat = currentConv.peek()): Promise<Conversation> {
  const saved = conversations.peek().find((c) => c.id === chat.id);
  if (saved) return saved;
  const now = Date.now();
  const conv: Conversation = { ...(draft.peek().id === chat.id ? draft.peek() : chat), title: titleFrom(firstText), createdAt: now, updatedAt: now };
  await repo.putConversation(conv);
  const open = currentId.peek() === null && draft.peek().id === conv.id;
  batch(() => {
    conversations.value = [conv, ...conversations.value];
    if (!open) return;
    currentId.value = conv.id;
    shownId.value = conv.id;
    messages.value = [];
    complete.value = true;
  });
  if (open) setHash(conv.id);
  if (!conv.temporary) void keepData();
  return conv;
}

/**
 * Delete a conversation: it leaves the list at once, in the same task as the call (so a press's motion shows it go),
 * then is deleted from storage; if that fails it comes back to the list and a toast says why. beforeRemove: e.g. stop
 * its running answer; withItems: also delete the images and files made in it
 */
export async function removeConversation(id: string, { beforeRemove, withItems = false }: { beforeRemove?(id: string): void; withItems?: boolean } = {}) {
  beforeRemove?.(id);
  const at = conversations.value.findIndex((c) => c.id === id);
  const removed = conversations.value[at];
  if (currentId.value === id) startNewChat();
  // A file or image of it may be open: back to the chat rather than show what is gone
  else if (withItems && mainView.value.kind !== 'chat') showChat();
  conversations.value = conversations.value.filter((c) => c.id !== id);
  try {
    await repo.deleteConversation(id, withItems);
  } catch (e) {
    if (removed && !conversations.value.some((c) => c.id === id)) conversations.value = [...conversations.value.slice(0, at), removed, ...conversations.value.slice(at)];
    showToast(messageOf(e), 'error');
    return;
  }
  dropDraft(id);
}

// ---- URL（#/c/<id>）----
function setHash(id: string | null) {
  const conv = id ? conversations.value.find((c) => c.id === id) : null;
  setRouteHash(conv && !conv.temporary ? `#/c/${id}` : '');
}

/** Show the chat again (the conversation that was open, or the draft) */
export function showChat() {
  batch(() => {
    mainView.value = { kind: 'chat' };
    sidebarTab.value = 'chats';
  });
  setHash(currentId.value);
}

// A new chat (the installed app's shortcut): the address of a new chat is none, so it is cleared as the chat opens
registerRoute({ pattern: /^#\/new$/, open: () => startNewChat() });
// No address: the new chat, as it was left when it is still the one open (Back to it from the Files tab)
registerRoute({ pattern: /^$/, open: () => (currentId.peek() === null ? showChat() : startNewChat()) });
registerRoute({
  pattern: /^#\/c\/([\w-]+)$/,
  open: async ([, id = '']) => {
    if (conversations.value.some((c) => c.id === id)) await openConversation(id);
  }
});

// The conversations' list and the shown conversation's messages (the others' are read when opened). The working
// folders were deleted with the files: none is named
registerHeldData(async () => {
  for (const { workDirId: _, ...c } of conversations.value) await repo.putConversation(c);
  if (conversations.value.some((c) => c.id === shownId.value)) for (const m of messages.value) await repo.putMessage(m);
});
