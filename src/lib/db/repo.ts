// Repository layer. Temporary chat conversations are kept in memory only and never written to IndexedDB.
import { db, type Conversation, type MessageRecord, type ModelRecord, type TaskRecord } from './schema';
import type { UsageRecord } from '../usage';
import { MAX_FETCH_LOG, type FetchLogEntry } from '../fetch-log';
import { DATA_TABLES } from './data-tables';
import { contentCount } from './contents';
import { clearDatabase } from './place';

const memConversations = new Map<string, Conversation>();
const memMessages = new Map<string, MessageRecord>();
/**
 * Every temporary conversation of this session, also after it is deleted: what is saved for it stays in memory, so
 * a message saved after its conversation went (a run ending late) never reaches the database
 */
const temporaryIds = new Set<string>();

export function newId(): string {
  return crypto.randomUUID();
}

// ---- conversations ----
export async function listConversations(): Promise<Conversation[]> {
  const stored = await db().conversations.orderBy('updatedAt').reverse().toArray();
  return [...memConversations.values(), ...stored].sort((a, b) => b.pinned - a.pinned || b.updatedAt - a.updatedAt);
}

export async function getConversation(id: string): Promise<Conversation | undefined> {
  const mem = memConversations.get(id);
  if (mem) return mem;
  return db().conversations.get(id);
}

/** A new conversation, saved with its first message: what was brought into it is kept where it is */
export async function addConversation(c: Conversation): Promise<void> {
  for (const t of DATA_TABLES) await t.onConversationAdded?.(c.id, { temporary: !!c.temporary });
  await putConversation(c);
}

/** Whether the new chat, not saved yet, is a temporary one now: what is saved for it before its first message (a task) stays in memory too */
export function setTemporary(id: string, temporary: boolean): void {
  if (temporary) temporaryIds.add(id);
  else temporaryIds.delete(id);
}

export async function putConversation(c: Conversation): Promise<void> {
  if (c.temporary) {
    temporaryIds.add(c.id);
    memConversations.set(c.id, c);
    return;
  }
  await db().conversations.put(c);
}

/** Delete a conversation and its messages; withItems: also the images and files made in it (see countMadeIn) */
export async function deleteConversation(id: string, withItems = false): Promise<void> {
  if (memConversations.delete(id)) {
    for (const [k, m] of memMessages) if (m.conversationId === id) memMessages.delete(k);
    for (const t of DATA_TABLES) await t.onConversationDeleted?.(id, { temporary: true, withItems });
    return;
  }
  await db().transaction('rw', db().conversations, db().messages, db().tasks, async () => {
    await db().messages.where('conversationId').equals(id).delete();
    await db().tasks.where('conversationId').equals(id).delete();
    await db().conversations.delete(id);
  });
  for (const [k, m] of searchIndex) if (m.conversationId === id) searchIndex.delete(k);
  searchOrder = null;
  for (const t of DATA_TABLES) await t.onConversationDeleted?.(id, { temporary: false, withItems });
}

/** Images and files made in or brought into a stored conversation, which deleting it can take along */
export async function countMadeIn(id: string): Promise<number> {
  if (memConversations.has(id)) return 0;
  let n = 0;
  for (const t of DATA_TABLES) n += (await t.countMadeIn?.(id)) ?? 0;
  return n;
}

// ---- messages ----
export async function listMessages(conversationId: string): Promise<MessageRecord[]> {
  if (memConversations.has(conversationId)) {
    return [...memMessages.values()].filter((m) => m.conversationId === conversationId);
  }
  return db().messages.where('conversationId').equals(conversationId).toArray();
}

/**
 * The last `n` messages on the path to `leafId` with the other versions beside each (the messages under the same
 * parent), and whether they are all of the conversation's: what opening a long conversation reads first. Versions of
 * the first message are left out (a message without a parent is not in the parent index)
 */
export async function listHead(conversationId: string, leafId: string, n: number): Promise<{ messages: MessageRecord[]; all: boolean }> {
  if (memConversations.has(conversationId)) return { messages: await listMessages(conversationId), all: true };
  const { rows, count } = await db().transaction('r', db().messages, async () => {
    const path = new Map<string, MessageRecord>();
    let id: string | null = leafId;
    while (id && path.size < n && !path.has(id)) {
      const m: MessageRecord | undefined = await db().messages.get(id);
      if (m?.conversationId !== conversationId) break;
      path.set(m.id, m);
      id = m.parentId;
    }
    const parents = [...new Set([...path.values()].flatMap((m) => (m.parentId ? [m.parentId] : [])))];
    const beside = parents.length ? await db().messages.where('parentId').anyOf(parents).toArray() : [];
    for (const m of beside) path.set(m.id, m);
    return { rows: [...path.values()], count: await db().messages.where('conversationId').equals(conversationId).count() };
  });
  return { messages: rows, all: rows.length === count };
}

export async function getMessage(id: string): Promise<MessageRecord | undefined> {
  const mem = memMessages.get(id);
  if (mem) return mem;
  return db().messages.get(id);
}

/** Save a message; a temporary conversation's (its conversation saved before it) stays in memory */
export async function putMessage(m: MessageRecord): Promise<void> {
  if (temporaryIds.has(m.conversationId)) {
    memMessages.set(m.id, structuredClone(m));
    return;
  }
  const copy = structuredClone(m);
  // Search keeps the text it reads (a message saved while it reads them is the newer)
  searchIndex.set(copy.id, searchableOf(copy));
  searchOrder = null;
  await db().messages.put(copy);
}

// ---- tasks ----
/** The stored tasks. A temporary conversation's are kept by who runs them only (state/tasks.ts) */
export const listTasks = (): Promise<TaskRecord[]> => db().tasks.toArray();

/** Save how far a task is */
export async function saveTask(t: TaskRecord): Promise<void> {
  if (!temporaryIds.has(t.conversationId ?? '')) await db().tasks.put(t);
}

/** The row of a task goes */
export const removeTask = (id: string): Promise<void> => db().tasks.delete(id);

/** The number of a conversation's next task: above those of its cards and of its tasks that calls started (kept: a temporary conversation's) */
export async function nextTaskNumber(conversationId: string, kept: readonly TaskRecord[] = []): Promise<number> {
  const cards = (await listMessages(conversationId)).map((m) => m.task?.n ?? 0);
  const calls = [...kept, ...(await db().tasks.where('conversationId').equals(conversationId).toArray())].map((x) => x.call?.n ?? 0);
  return Math.max(0, ...cards, ...calls) + 1;
}

/** Save a task and the message that is its card, both or neither. The card as saved, with the task's number (its own when it has one) */
export async function addTask(t: TaskRecord, card: MessageRecord, kept: readonly TaskRecord[] = []): Promise<MessageRecord> {
  const save = async () => {
    const n = card.task?.n ?? (await nextTaskNumber(card.conversationId, kept));
    const m = { ...card, task: { id: t.id, kind: t.kind, n } };
    await saveTask(t);
    await putMessage(m);
    return m;
  };
  return temporaryIds.has(card.conversationId) ? save() : db().transaction('rw', db().tasks, db().messages, save);
}

/** A task ended: its row goes and its card changes, both or neither. The card as saved (undefined: its conversation is gone) */
export async function endTask(t: TaskRecord, change: (card: MessageRecord) => MessageRecord): Promise<MessageRecord | undefined> {
  const temporary = temporaryIds.has(t.conversationId ?? '');
  const save = async () => {
    if (!temporary) await removeTask(t.id);
    const card = await getMessage(t.messageId ?? '');
    if (!card) return undefined;
    const m = change(card);
    await putMessage(m);
    return m;
  };
  return temporary ? save() : db().transaction('rw', db().tasks, db().messages, save);
}

// ---- Full-text search, and the files messages attach ----
export interface SearchHit {
  conversationId: string;
  messageId: string;
  snippet: string;
}

/** A message as search and conversationsAttaching read it: its text parts, and the files it attaches */
interface Searchable {
  id: string;
  conversationId: string;
  createdAt: number;
  texts: string[];
  files: readonly string[];
}

/** The files of every message that attaches none: one array, so the index keeps no copy per message */
const NO_FILES: readonly string[] = [];

function searchableOf(m: MessageRecord): Searchable {
  return {
    id: m.id,
    conversationId: m.conversationId,
    createdAt: m.createdAt,
    texts: m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])),
    files: m.attachments?.length ? m.attachments.map((a) => a.fileId) : NO_FILES
  };
}

/** Where `q` (lowercased) first shows in a message, with a little text around it */
function hitIn(m: Searchable, q: string): SearchHit | undefined {
  for (const text of m.texts) {
    const i = text.toLowerCase().indexOf(q);
    if (i < 0) continue;
    const start = Math.max(0, i - 20);
    // Strip Markdown syntax (table rules, headings, emphasis, etc.) for display
    const raw = text.slice(start, i + q.length + 40).replace(/\|?-{3,}\|?|[|#*`>]+/g, ' ');
    return { conversationId: m.conversationId, messageId: m.id, snippet: (start > 0 ? '…' : '') + raw.replace(/\s+/g, ' ').trim() };
  }
  return undefined;
}

/**
 * Full-text search over conversation text (case-insensitive substring match). Returns the first match per conversation,
 * newest first. signal: stops the scan once a newer search has started
 */
export async function searchMessages(query: string, signal?: AbortSignal, limit = 50): Promise<SearchHit[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits = new Map<string, SearchHit>();
  const consider = (m: Searchable) => {
    if (hits.has(m.conversationId)) return;
    const hit = hitIn(m, q);
    if (hit) hits.set(m.conversationId, hit);
  };
  for (const m of memMessages.values()) consider(searchableOf(m));
  await indexLoaded();
  searchOrder ??= [...searchIndex.values()].sort((a, b) => b.createdAt - a.createdAt);
  for (const m of searchOrder) {
    if (signal?.aborted || hits.size >= limit) break;
    consider(m);
  }
  return [...hits.values()];
}

/** The conversations whose messages attach a file, temporary ones too */
export async function conversationsAttaching(fileId: string): Promise<Set<string>> {
  const out = new Set<string>();
  const consider = (m: Searchable) => {
    if (m.files.includes(fileId)) out.add(m.conversationId);
  };
  for (const m of memMessages.values()) consider(searchableOf(m));
  await indexLoaded();
  for (const m of searchIndex.values()) consider(m);
  return out;
}

/** Every stored message is read the first time, and kept in memory */
function indexLoaded(): Promise<void> {
  searchLoad ??= loadSearchIndex().catch((e: unknown) => {
    searchLoad = null;
    throw e;
  });
  return searchLoad;
}

/** The stored messages for search and conversationsAttaching (searchable form only) */
const searchIndex = new Map<string, Searchable>();
/** searchIndex newest first; null after a change, sorted again by the next search */
let searchOrder: Searchable[] | null = null;
/** The first reading of every message, shared by the reads started while it runs */
let searchLoad: Promise<void> | null = null;

/** Read every stored message for the index, a batch at a time, letting the page draw and take input every 30 ms */
async function loadSearchIndex() {
  const rows = await db().messages.toArray();
  let since = performance.now();
  for (let i = 0; i < rows.length; i += 200) {
    // A message saved meanwhile is already there, newer
    for (const m of rows.slice(i, i + 200)) if (!searchIndex.has(m.id)) searchIndex.set(m.id, searchableOf(m));
    if (performance.now() - since > 30) {
      await new Promise((r) => setTimeout(r, 0));
      since = performance.now();
    }
  }
  searchOrder = null;
}

export function clearSearchCache() {
  searchIndex.clear();
  searchOrder = null;
  searchLoad = null;
}

// ---- usage ----
export const addUsage = (r: UsageRecord) => db().usage.put(r);
export const listUsage = (since: number | null) => (since === null ? db().usage.orderBy('at').toArray() : db().usage.where('at').aboveOrEqual(since).toArray());
export const clearUsage = () => db().usage.clear();
/** Usage of one conversation */
export const usageForConversation = (conversationId: string) => db().usage.where('conversationId').equals(conversationId).toArray();

// ---- fetch log ----
/** Log a fetch, unless it was for a temporary chat; only the latest MAX_FETCH_LOG are kept */
export async function addFetch(e: FetchLogEntry): Promise<void> {
  if (e.conversationId && temporaryIds.has(e.conversationId)) return;
  const log = db().fetchLog;
  await db().transaction('rw', log, async () => {
    await log.put(e);
    const over = (await log.count()) - MAX_FETCH_LOG;
    if (over > 0) await log.bulkDelete(await log.orderBy('at').limit(over).primaryKeys());
  });
}
/** The log, newest first */
export const listFetchLog = (): Promise<FetchLogEntry[]> => db().fetchLog.orderBy('at').reverse().toArray();
export const clearFetchLog = () => db().fetchLog.clear();

// ---- models cache ----
export async function replaceModels(providerId: string, models: Omit<ModelRecord, 'fetchedAt'>[]): Promise<void> {
  const now = Date.now();
  await db().transaction('rw', db().models, async () => {
    await db().models.where('providerId').equals(providerId).filter((m) => m.source === 'fetched').delete();
    await db().models.bulkPut(models.map((m) => ({ ...m, fetchedAt: now })));
  });
}
export const listAllModels = () => db().models.toArray();

// ---- settings ----
/** A setting as parse reads its stored value (parse(undefined) when there is none: its default) */
export async function getSetting<T>(key: string, parse: (v: unknown) => T): Promise<T> {
  return parse((await db().settings.get(key))?.value);
}
export const setSetting = (key: string, value: unknown) => db().settings.put({ key, value });

// ---- Delete everything ----
/** @returns whether nothing is left (clearDatabase) */
export async function wipeAll(): Promise<boolean> {
  memConversations.clear();
  memMessages.clear();
  const d = db();
  d.close();
  return clearDatabase(d.name);
}

/** Row counts per table (diagnostics; reads no content) */
export async function tableCounts(): Promise<Record<string, number>> {
  const d = db();
  const names = ['conversations', 'messages', 'nodes', 'fileData', 'versions', 'versionData', 'trash', 'skills', 'skillFiles', 'usage', 'fetchLog', 'models', 'tasks'] as const;
  const out: Record<string, number> = {};
  for (const n of names) out[n] = await (n === 'fileData' ? contentCount() : d.table(n).count());
  return out;
}
