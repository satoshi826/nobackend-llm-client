// Repository layer. Temporary chat conversations are kept in memory only and never written to IndexedDB.
// With a passphrase, the content of conversations, messages and skills is stored encrypted (sealed.ts).
import type { Table } from 'dexie';
import { db, type Conversation, type MessageRecord, type ModelRecord, type StoredRow } from './schema';
import type { UsageRecord } from '../usage';
import { MAX_FETCH_LOG, type FetchLogEntry } from '../fetch-log';
import { openValue, seal, sealValue, unseal } from './sealed';
import type { DataKey } from '../crypto/data';
import { DATA_TABLES } from './data-tables';
import { contentCount } from './contents';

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
  const stored = await Promise.all((await db().conversations.orderBy('updatedAt').reverse().toArray()).map((c) => unseal(c)));
  return [...memConversations.values(), ...stored].sort((a, b) => b.pinned - a.pinned || b.updatedAt - a.updatedAt);
}

export async function getConversation(id: string): Promise<Conversation | undefined> {
  const mem = memConversations.get(id);
  if (mem) return mem;
  const c = await db().conversations.get(id);
  return c ? unseal(c) : undefined;
}

export async function putConversation(c: Conversation): Promise<void> {
  if (c.temporary) {
    temporaryIds.add(c.id);
    memConversations.set(c.id, c);
    return;
  }
  await db().conversations.put(await seal('conversations', c));
}

/** Delete a conversation and its messages; withItems: also the images and files made in it (see countMadeIn) */
export async function deleteConversation(id: string, withItems = false): Promise<void> {
  if (memConversations.delete(id)) {
    for (const [k, m] of memMessages) if (m.conversationId === id) memMessages.delete(k);
    for (const t of DATA_TABLES) await t.onConversationDeleted?.(id, { temporary: true, withItems });
    return;
  }
  await db().transaction('rw', db().conversations, db().messages, async () => {
    await db().messages.where('conversationId').equals(id).delete();
    await db().conversations.delete(id);
  });
  for (const t of DATA_TABLES) await t.onConversationDeleted?.(id, { temporary: false, withItems });
  for (const [k, m] of searchIndex) if (m.conversationId === id) searchIndex.delete(k);
  searchOrder = null;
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
  return Promise.all((await db().messages.where('conversationId').equals(conversationId).toArray()).map((m) => unseal(m)));
}

/**
 * The last `n` messages on the path to `leafId` with the other versions beside each (the messages under the same
 * parent), and whether they are all of the conversation's: what opening a long conversation reads first. Versions of
 * the first message are left out (a message without a parent is not in the parent index)
 */
export async function listHead(conversationId: string, leafId: string, n: number): Promise<{ messages: MessageRecord[]; all: boolean }> {
  if (memConversations.has(conversationId)) return { messages: await listMessages(conversationId), all: true };
  const { rows, count } = await db().transaction('r', db().messages, async () => {
    const path = new Map<string, StoredRow<'messages'>>();
    let id: string | null = leafId;
    while (id && path.size < n && !path.has(id)) {
      const m: StoredRow<'messages'> | undefined = await db().messages.get(id);
      if (m?.conversationId !== conversationId) break;
      path.set(m.id, m);
      id = m.parentId;
    }
    const parents = [...new Set([...path.values()].flatMap((m) => (m.parentId ? [m.parentId] : [])))];
    const beside = parents.length ? await db().messages.where('parentId').anyOf(parents).toArray() : [];
    for (const m of beside) path.set(m.id, m);
    return { rows: [...path.values()], count: await db().messages.where('conversationId').equals(conversationId).count() };
  });
  return { messages: await Promise.all(rows.map((m) => unseal(m))), all: rows.length === count };
}

export async function getMessage(id: string): Promise<MessageRecord | undefined> {
  const mem = memMessages.get(id);
  if (mem) return mem;
  const m = await db().messages.get(id);
  return m ? unseal(m) : undefined;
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
  await db().messages.put(await seal('messages', copy));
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

/** Every stored message is read (decrypted with a passphrase) the first time, and kept in memory */
function indexLoaded(): Promise<void> {
  searchLoad ??= loadSearchIndex().catch((e: unknown) => {
    searchLoad = null;
    throw e;
  });
  return searchLoad;
}

/** The stored messages for search and conversationsAttaching (searchable form only). Gone on lock, since the whole page is reloaded */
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
    const opened = await Promise.all(rows.slice(i, i + 200).map((r) => unseal<MessageRecord>(r)));
    // A message saved meanwhile is already there, newer
    for (const m of opened) if (!searchIndex.has(m.id)) searchIndex.set(m.id, searchableOf(m));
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
  const row = await seal('fetchLog', e);
  const log = db().fetchLog;
  await db().transaction('rw', log, async () => {
    await log.put(row);
    const over = (await log.count()) - MAX_FETCH_LOG;
    if (over > 0) await log.bulkDelete(await log.orderBy('at').limit(over).primaryKeys());
  });
}
/** The log, newest first */
export const listFetchLog = async (): Promise<FetchLogEntry[]> => Promise.all((await db().fetchLog.orderBy('at').reverse().toArray()).map((r) => unseal(r)));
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

/**
 * Settings that hold the user's own text (the default instructions, image prompts) are stored encrypted with a
 * passphrase, like conversations, and so can be read only once unlocked; the rest stay readable before (language,
 * theme, the lock itself). These keys are resealed with the rest of the data
 */
const sealedSettingKeys = new Set<string>();
export function sealSettingKey(key: string) {
  sealedSettingKeys.add(key);
}
export async function getSealedSetting<T>(key: string, parse: (v: unknown) => T): Promise<T> {
  const r = await db().settings.get(key);
  return parse(r ? await openValue(r) : undefined);
}
export async function setSealedSetting(key: string, value: unknown) {
  await db().settings.put({ key, ...(await sealValue(value)) });
}
/** Stores a setting as its key is stored: encrypted with a passphrase when it holds the user's text, else plain */
export const putSetting = (key: string, value: unknown) => (sealedSettingKeys.has(key) ? setSealedSetting(key, value) : setSetting(key, value));
async function resealSettings(from: DataKey | null, to: DataKey | null) {
  for (const key of sealedSettingKeys) {
    const r = await db().settings.get(key);
    if (r) await db().settings.put({ key, ...(await sealValue(await openValue(r, from), to)) });
  }
}

// ---- Switching encryption on/off (setting / removing the passphrase) ----
/** Rewrite every row of a table in its new form (reseal gives it), a batch at a time */
async function resealRows<Row>(table: Table<Row, string>, reseal: (row: Row) => Promise<Row>, onProgress?: (done: number, total: number) => void): Promise<void> {
  const rows = await table.toArray();
  let done = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const out = [];
    for (const raw of rows.slice(i, i + 200)) out.push(await reseal(raw));
    await table.bulkPut(out);
    done += out.length;
    onProgress?.(done, rows.length);
  }
}

/**
 * Encrypt (to: a data key) or decrypt (to: null) all stored data in bulk.
 * from is the current key (to open already-encrypted data). If interrupted, running it again processes only the rest.
 */
export async function resealAll(from: DataKey | null, to: DataKey | null, onProgress?: (done: number, total: number) => void): Promise<void> {
  const d = db();
  await resealRows(d.conversations, async (r) => seal('conversations', await unseal(r, from), to), onProgress);
  await resealRows(d.messages, async (r) => seal('messages', await unseal(r, from), to), onProgress);
  await resealRows(d.skills, async (r) => seal('skills', await unseal(r, from), to), onProgress);
  await resealRows(d.fetchLog, async (r) => seal('fetchLog', await unseal(r, from), to), onProgress);
  for (const t of DATA_TABLES) await t.reseal?.(from, to, onProgress);
  await resealSettings(from, to);
  clearSearchCache();
}

// ---- Delete everything ----
export async function wipeAll(): Promise<void> {
  memConversations.clear();
  memMessages.clear();
  const d = db();
  d.close();
  await d.delete();
}

/** Row counts per table (diagnostics; reads no content) */
export async function tableCounts(): Promise<Record<string, number>> {
  const d = db();
  const names = ['conversations', 'messages', 'nodes', 'fileData', 'versions', 'versionData', 'trash', 'skills', 'skillFiles', 'usage', 'fetchLog', 'models'] as const;
  const out: Record<string, number> = {};
  for (const n of names) out[n] = await (n === 'fileData' ? contentCount() : d.table(n).count());
  return out;
}
