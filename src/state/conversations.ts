// Conversation list, the displayed conversation, and its messages.
// A new chat is an "unsaved conversation (draft)", with the id it keeps when it is saved on the first send.
import { batch, computed, effect, signal, type Signal } from '@preact/signals';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
import { pathToLeaf, resolveLeaf } from '../lib/chat/tree';
import { titleFrom } from '../lib/chat/title';
import { accountInUse, defaultModel, visibleModels } from './models';
import { mainView, sidebarOpen, sidebarTab } from './ui';
import { registerRoute, setHash as setRouteHash } from './router';
import { keyInfos, vaultStatusKnown } from './keys';
import { t } from './messages';
import { keepData } from './keep-data';
import { draftOf, dropDraft, moveDraft } from './drafts';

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

// When the model list arrives later, fill in the draft's model
effect(() => {
  const d = draft.peek();
  const vis = visibleModels.value;
  if (!d.modelId && vis.length) {
    const m = defaultModel();
    draft.value = { ...d, providerId: m.providerId, modelId: m.modelId };
  }
});

// Once the key status is known, a new chat that landed on a provider without a usable key
// switches to one that can be used right away (the default is chosen before keys are known at startup)
effect(() => {
  if (!vaultStatusKnown.value) return;
  void keyInfos.value;
  void visibleModels.value;
  const d = draft.peek();
  if (currentId.peek() !== null || accountInUse(d.providerId)) return;
  const m = defaultModel();
  if (m.modelId && m.providerId !== d.providerId && accountInUse(m.providerId)) draft.value = { ...d, providerId: m.providerId, modelId: m.modelId };
});

export const isDraft = computed(() => currentId.value === null);
/** The displayed conversation (including a draft; always present) */
export const currentConv = computed<Conversation>(() => (currentId.value ? conversations.value.find((c) => c.id === currentId.value) : undefined) ?? draft.value);

/** What waits in the open conversation's input box */
export const currentDraft = computed(() => draftOf(currentConv.value.id));

/** The open conversation's messages by id */
export const messagesById = computed(() => new Map(messages.value.map((m) => [m.id, m])));

/** The path on screen: the shown conversation's (the latest part of it while the rest is read) */
export const shownPath = computed<MessageRecord[]>(() => {
  const id = shownId.value;
  return id ? pathToLeaf(messagesById.value, conversations.value.find((c) => c.id === id)?.currentLeafId ?? null) : [];
});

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

/** Messages being written (status 'streaming'), newer than their saved copy: reopening their conversation shows these */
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

/** Changes to messages being written, shown once per frame */
const pending = new Map<string, MessageRecord>();
let pendingFrame = 0;
function flushPending() {
  pendingFrame = 0;
  if (!pending.size) return;
  const ups = new Map(pending);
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
  // The runner keeps changing the message it writes (each part's own fields): a part that did not change since it was
  // last shown stays the same object, so what shows it is not drawn again
  const before = liveMessages.get(m.id)?.parts;
  const copy = { ...m, parts: m.parts.map((p, i) => (before?.[i] && sameFields(before[i], p) ? before[i] : { ...p })) };
  if (copy.status === 'streaming') liveMessages.set(copy.id, copy);
  else endWriting(copy.id);
  if (copy.conversationId === opening?.id) opening.changed.set(copy.id, copy);
  if (copy.conversationId !== shownId.value) return;
  if (!messagesById.value.has(copy.id)) messages.value = [...messages.value, copy];
  else if (copy.status === 'streaming') {
    pending.set(copy.id, copy);
    if (!pendingFrame) pendingFrame = requestAnimationFrame(flushPending);
  } else {
    pending.delete(copy.id);
    messages.value = messages.value.map((x) => (x.id === copy.id ? copy : x));
  }
}

function sameFields(a: object, b: object): boolean {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => x[k] === y[k]);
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

/**
 * Show what was read of the conversation being opened. A copy in memory is newer than the one read: one shown since
 * its first messages showed, one changed while they were read, one being written; one left being written by a reload
 * is treated as stopped
 */
function show(load: Opening, read: MessageRecord[], all: boolean) {
  const first = shownId.value !== load.id;
  const kept = first ? load.changed : messagesById.value;
  const list = read.map((m) => kept.get(m.id) ?? liveMessages.get(m.id) ?? (m.status === 'streaming' ? { ...m, status: 'aborted' as const } : m));
  const ids = new Set(list.map((m) => m.id));
  for (const m of [...kept.values(), ...liveMessages.values()]) {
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

/**
 * The whole path to a message of a conversation, open or not (another may be opened while a reply starts): from what
 * is shown once all of it is read, else from storage
 */
export async function pathTo(convId: string, leafId: string | null): Promise<MessageRecord[]> {
  if (opening?.id === convId) await opening.done;
  if (shownId.value === convId && complete.value) return pathToLeaf(messagesById.value, leafId);
  const read = await repo.listMessages(convId);
  return pathToLeaf(new Map(read.map((m) => [m.id, liveMessages.get(m.id) ?? m])), leafId);
}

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

export function touchConversation(id: string) {
  conversations.value = sortConversations(conversations.value);
  void updateConversation({ updatedAt: Date.now() }, id);
}

/** If it is a draft, save it as a conversation */
export async function persistDraft(firstText: string): Promise<Conversation> {
  if (!isDraft.value) return currentConv.value;
  const now = Date.now();
  const conv: Conversation = { ...draft.value, title: titleFrom(firstText), createdAt: now, updatedAt: now };
  await repo.putConversation(conv);
  batch(() => {
    conversations.value = [conv, ...conversations.value];
    currentId.value = conv.id;
    shownId.value = conv.id;
    messages.value = [];
    complete.value = true;
  });
  setHash(conv.id);
  if (!conv.temporary) void keepData();
  return conv;
}

/** beforeRemove: e.g. stop its running answer; withItems: also delete the images and files made in it */
export async function removeConversation(id: string, { beforeRemove, withItems = false }: { beforeRemove?(id: string): void; withItems?: boolean } = {}) {
  beforeRemove?.(id);
  await repo.deleteConversation(id, withItems);
  dropDraft(id);
  if (currentId.value === id) startNewChat();
  // A file or image of it may be open: back to the chat rather than show what is gone
  else if (withItems && mainView.value.kind !== 'chat') showChat();
  conversations.value = conversations.value.filter((c) => c.id !== id);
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

registerRoute({
  pattern: /^#\/c\/([\w-]+)$/,
  open: async (m) => {
    if (conversations.value.some((c) => c.id === m[1])) await openConversation(m[1]);
  }
});
