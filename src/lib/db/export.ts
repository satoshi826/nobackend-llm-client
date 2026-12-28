// Backups: export and import. A backup is one JSON document, or, when it holds bytes (files other than text, skills'
// files), a zip of those bytes, each an entry of its own, and that document (backup.json) after them. Neither side builds the whole
// file as one string: the JSON is written a row at a time into a Blob, and a row's bytes go to the zip before the next row is read.
// API keys are never included.
import { db, type Conversation, type MessageRecord, type Skill } from './schema';
import { FRONTMATTER_MAX, validateSkill } from '../skills/skill';
import { DATA_TABLES, type CleanedRows } from './data-tables';
import type { Attachment, Pointed, SavedChatOptions } from './schema';
import type { Part } from '../providers/types';
import { t } from './messages';
import { cleanFolderName, extOf, pathFits } from '../paths';
import { blobOutput, isZip, unzip, ZipError, ZipTooLargeError, ZipWriter, type ZipOutput } from '../zip';
import { ensureCatalog, folderPath } from './catalog';
import { importWorkDir } from './files';
import { featureFields } from './message-cleaners';
import { finiteOf, isOneOf, isRecord, stringOf, stringsOf } from '../parse';

export const EXPORT_FORMAT = 'nobackend-llm-client/export';
/**
 * The backup format's version. Raise it when what a backup holds changes, and add a backup of the new version to
 * backups/ (backups.test.ts): every version the app has written stays readable
 */
export const EXPORT_VERSION = 12;
/** The JSON document's name in a zip backup */
export const BACKUP_ENTRY = 'backup.json';
/**
 * What a zip backup may hold, so a crafted one fails at once instead of stalling the tab: its entries (one per content
 * of a file that is not text, or of a skill's file), and the bytes its deflated entries open to in memory (this app
 * stores entries as they are: deflated ones come from a backup zipped again by another tool)
 */
export const BACKUP_ZIP_LIMITS = { entries: 500_000, bytes: 512 * 1024 ** 2 };

/**
 * A conversation as a backup holds it: its working folder by its path ('todo-app/'), which outlives the folder's id, and
 * without the messages not sent yet, as without what the input box holds
 */
export type ExportedConversation = Omit<Conversation, 'workDirId' | 'waiting'> & { workDir?: string };

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  conversations: ExportedConversation[];
  messages: MessageRecord[];
  /** Since v3 */
  skills?: Skill[];
  /** Rows of registered data tables, by table key (folders since v10, files, skillFiles) */
  [table: string]: unknown;
  settings: { key: string; value: unknown }[];
}

/** Text gathered into a Blob a part at a time (the browser may keep a large Blob out of memory; a string it cannot) */
class TextBlob {
  private parts: Blob[] = [];
  private pending: string[] = [];
  private chars = 0;
  write(s: string) {
    this.pending.push(s);
    this.chars += s.length;
    if (this.chars >= 1 << 22) this.flush();
  }
  private flush() {
    this.parts.push(new Blob(this.pending));
    this.pending = [];
    this.chars = 0;
  }
  blob(type: string): Blob {
    this.flush();
    return new Blob(this.parts, { type });
  }
}

/**
 * A backup file of everything in this browser: JSON (application/json), or a zip (application/zip) when it holds
 * bytes. includeBinary: files other than text too (without them, they are left out whole). output: where the zip is
 * written, each file's bytes copied there as it is read, for a file may change before the zip is saved (bytes.ts).
 * Without one the zip takes the Blobs as they are stored: copies of them all would not fit in a phone's memory
 */
export async function exportBackup(includeBinary = false, output?: () => Promise<ZipOutput>): Promise<Blob> {
  const d = db();
  let zip: ZipWriter | undefined;
  let entries = 0;
  /** The row's Blobs, not in the zip yet */
  let media: { name: string; data: Blob }[] = [];
  // A Blob in a row (a file's or a skill file's bytes) becomes an entry of the zip, named in the row (a File's name
  // gives the entry its extension)
  const replacer = (_key: string, v: unknown) => {
    if (!(v instanceof Blob)) return v;
    const file = `media/${++entries}.${(v instanceof File && extOf(v.name)) || 'bin'}`;
    media.push({ name: file, data: v });
    return { file };
  };
  const json = new TextBlob();
  json.write(`{"format":${JSON.stringify(EXPORT_FORMAT)},"version":${EXPORT_VERSION},"exportedAt":${JSON.stringify(new Date().toISOString())}`);
  const list = async (key: string, rows: unknown[] | AsyncIterable<unknown>) => {
    json.write(`,${JSON.stringify(key)}:[`);
    let comma = '';
    for await (const r of rows) {
      json.write(comma + JSON.stringify(r, replacer));
      comma = ',';
      for (const { name, data } of media) {
        const bytes = output ? new Uint8Array(await data.arrayBuffer()) : data;
        zip ??= new ZipWriter(output ? await output() : blobOutput());
        await zip.add(name, bytes);
      }
      media = [];
    }
    json.write(']');
  };
  await ensureCatalog();
  const exported = ({ workDirId, waiting: _w, ...c }: Conversation): ExportedConversation => ({ ...c, ...(folderPath(workDirId) ? { workDir: folderPath(workDirId) } : {}) });
  await list('conversations', (await d.conversations.toArray()).map(exported));
  await list('messages', await d.messages.toArray());
  await list('skills', await d.skills.toArray());
  for (const table of DATA_TABLES) {
    await list(table.key, table.exportRows({ includeBinary }));
  }
  // Connection settings and keys are excluded (avoids attacks that swap baseUrl via import), and what holds for this
  // browser only (here:, a picked folder)
  await list('settings', (await d.settings.toArray()).filter((s) => !s.key.startsWith('here:')));
  json.write('}');
  const doc = json.blob('application/json');
  if (!zip) return doc;
  await zip.add(BACKUP_ENTRY, doc);
  return zip.close();
}

/** Read a backup file (JSON or zip), validate it, and merge it in (see importAll) */
export async function importBackup(file: Blob): Promise<ImportResult> {
  let files = new Map<string, Blob>();
  let doc: Blob | undefined = file;
  if (await isZip(file)) {
    try {
      files = await unzip(file, BACKUP_ZIP_LIMITS);
    } catch (e) {
      if (e instanceof ZipTooLargeError) throw new Error(t('export.tooLarge'));
      throw e instanceof ZipError ? new Error(t('export.badFormat')) : e;
    }
    doc = files.get(BACKUP_ENTRY);
    if (!doc) throw new Error(t('export.notBackup'));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await doc.text());
  } catch (e) {
    throw e instanceof SyntaxError ? new Error(t('export.notBackup')) : e;
  }
  return importAll(raw, files);
}

export interface ImportResult {
  conversations: number;
  messages: number;
  skills: number;
  skipped: number;
  /** Rows added per data table (e.g. { files: 3, skillFiles: 1 }) */
  tables: Record<string, number>;
}

/** A backup as it is brought in: its rows cleaned (its settings never are) */
export interface Backup {
  version: number;
  conversations: ExportedConversation[];
  messages: MessageRecord[];
  skills: Skill[];
  /** Rows of the registered data tables, in their order */
  tables: CleanedRows[];
}

/** Validate the format, then merge (existing IDs are not overwritten, i.e. skipped). files: the zip's entries by name */
export async function importAll(raw: unknown, files: ReadonlyMap<string, Blob> = new Map()): Promise<ImportResult> {
  const f = validate(raw, files);
  const d = db();
  const res: ImportResult = { conversations: 0, messages: 0, skills: 0, skipped: 0, tables: {} };
  const stored = ({ workDir: _w, ...c }: ExportedConversation): Conversation => ({ ...c, temporary: undefined });
  const conversations = f.conversations.map(stored);
  const added = new Set<string>();
  await d.transaction('rw', [d.conversations, d.messages, d.skills], async () => {
    for (const c of conversations) {
      if (await d.conversations.get(c.id)) {
        res.skipped++;
        continue;
      }
      await d.conversations.put(c);
      added.add(c.id);
      res.conversations++;
    }
    for (const m of f.messages) {
      if (await d.messages.get(m.id)) {
        res.skipped++;
        continue;
      }
      await d.messages.put(m);
      res.messages++;
    }
    // Skill names are unique. If one with the same ID or name exists, keep the local one
    for (const s of f.skills) {
      if ((await d.skills.get(s.id)) || (await d.skills.where('name').equals(s.name).count())) {
        res.skipped++;
        continue;
      }
      await d.skills.put(s);
      res.skills++;
    }
  });
  for (const t of f.tables) if (t.rows.length) res.tables[t.key] = await t.add();
  // Working folders by the paths the backup names them by, once its folders and files are in (made when none is there)
  for (const c of f.conversations) {
    if (!c.workDir || !added.has(c.id)) continue;
    const workDirId = await importWorkDir(c.workDir);
    if (workDirId) await d.conversations.put({ ...stored(c), workDirId });
  }
  return res;
}

function cleanAttachments(x: unknown): Attachment[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = x.flatMap((a: unknown) => cleanAttachment(a) ?? []);
  return out.length ? out : undefined;
}

/** The path in the working folder a message's file was sent by */
const attachedPath = (x: unknown): { path?: string } => (typeof x === 'string' && x.startsWith('/user/') ? { path: x.slice(0, 1000) } : {});

function cleanAttachment(a: unknown): Attachment | undefined {
  if (!isRecord(a) || typeof a.fileId !== 'string' || typeof a.name !== 'string') return undefined;
  // Its version is not kept: the restored file's stamps are those of the restore
  const base = { fileId: a.fileId, name: a.name.slice(0, 200), ...attachedPath(a.path) };
  if (typeof a.text === 'string') return { ...base, mime: typeof a.mime === 'string' ? a.mime.slice(0, 120) : 'text/plain', text: a.text, totalChars: Number(a.totalChars) || a.text.length };
  return typeof a.mime === 'string' && Number(a.bytes) >= 0 ? { ...base, mime: a.mime.slice(0, 120), bytes: Number(a.bytes) } : undefined;
}

/** What a message pointed at in a scene, its file named as an attachment's is */
function cleanPointed(p: unknown): Pointed | undefined {
  if (!isRecord(p) || typeof p.fileId !== 'string' || typeof p.name !== 'string') return undefined;
  const objects = stringsOf(p.objects);
  return objects.length ? { fileId: p.fileId, name: p.name.slice(0, 200), ...attachedPath(p.path), objects } : undefined;
}

/** A conversation's working folder, cleaned: none when nothing is left of it or it is too deep or too long */
function cleanWorkDir(x: unknown): { workDir?: string } {
  const dir = typeof x === 'string' ? cleanFolderName(x) : '';
  return dir && pathFits(dir) ? { workDir: dir } : {};
}

/** A chat's options, cleaned: the fields of the right type (none when nothing is left) */
function cleanOptions(o: unknown): { options?: SavedChatOptions } {
  if (!isRecord(o)) return {};
  const off = stringsOf(o.off).map((s) => s.slice(0, 200));
  const maxTokens = num(o.maxTokens);
  const s: SavedChatOptions = {
    ...(off.length ? { off } : {}),
    ...(o.tools === true ? { tools: true as const } : {}),
    ...(maxTokens ? { maxTokens: Math.round(maxTokens) } : {}),
    ...(typeof o.reasoningEffort === 'string' && o.reasoningEffort ? { reasoningEffort: o.reasoningEffort.slice(0, 40) } : {}),
    ...(typeof o.resendReasoning === 'boolean' ? { resendReasoning: o.resendReasoning } : {})
  };
  return Object.keys(s).length ? { options: s } : {};
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** An address a source may link to (http and https only: no javascript: or data: links) */
function webUrl(v: unknown): v is string {
  if (typeof v !== 'string' || !/^https?:\/\//i.test(v)) return false;
  try {
    new URL(v);
    return true;
  } catch {
    return false;
  }
}

/**
 * What an answer shows: its text and reasoning, image and video file parts (the image or video itself may or may not
 * be in the file), its sources and the provider's own searches. Tool calls and their results are not kept: they carry
 * what a model or a page wrote for a model to read, and the app would send them back
 */
function cleanPart(p: unknown): Part | undefined {
  if (!isRecord(p)) return undefined;
  if ((p.type === 'text' || p.type === 'reasoning') && typeof p.text === 'string') return { type: p.type, text: p.text, state: 'done' };
  if (p.type === 'file' && typeof p.fileId === 'string' && typeof p.mimeType === 'string' && /^(image|video)\//.test(p.mimeType)) {
    const width = finiteOf(p.width);
    const height = finiteOf(p.height);
    const path = typeof p.path === 'string' && p.path.startsWith('/user/') ? { path: p.path.slice(0, 1000) } : {};
    return { type: 'file', fileId: p.fileId, name: typeof p.name === 'string' ? p.name : 'image', mimeType: p.mimeType, ...(width !== undefined && height !== undefined ? { width, height } : {}), ...path };
  }
  if (p.type === 'source' && webUrl(p.url)) return { type: 'source', url: p.url, title: stringOf(p.title)?.slice(0, 500), snippet: stringOf(p.snippet)?.slice(0, 1000) };
  if (p.type === 'server-tool' && typeof p.id === 'string' && typeof p.name === 'string')
    return { type: 'server-tool', id: p.id, name: p.name, query: stringOf(p.query)?.slice(0, 500), state: p.state === 'error' ? 'error' : 'done', resultCount: num(p.resultCount), error: stringOf(p.error)?.slice(0, 500) };
  return undefined;
}

/** The line under an answer: the model, its tokens and cost, and why it ended early */
function cleanMeta(x: unknown): MessageRecord['meta'] {
  if (!isRecord(x)) return undefined;
  const u = isRecord(x.usage) ? x.usage : undefined;
  return {
    providerId: stringOf(x.providerId),
    model: stringOf(x.model),
    usage: u && {
      inputTokens: num(u.inputTokens),
      cachedInputTokens: num(u.cachedInputTokens),
      outputTokens: num(u.outputTokens),
      reasoningTokens: num(u.reasoningTokens),
      webSearches: num(u.webSearches),
      outputMs: num(u.outputMs),
      priceFactor: num(u.priceFactor)
    },
    costUsd: num(x.costUsd),
    finishReason: stringOf(x.finishReason),
    truncated: num(x.truncated)
  };
}

function cleanConversation(c: unknown): ExportedConversation | undefined {
  if (!isRecord(c) || typeof c.id !== 'string' || typeof c.title !== 'string' || typeof c.createdAt !== 'number' || typeof c.updatedAt !== 'number') return undefined;
  return {
    id: c.id,
    title: c.title.slice(0, 500),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    currentLeafId: stringOf(c.currentLeafId) ?? null,
    providerId: stringOf(c.providerId) ?? '',
    modelId: stringOf(c.modelId) ?? '',
    pinned: c.pinned ? 1 : 0,
    tags: stringsOf(c.tags),
    ...cleanWorkDir(c.workDir),
    ...cleanOptions(c.options)
  };
}

/** A compaction node's summary and what it stands for */
function cleanCompaction(x: unknown): MessageRecord['compaction'] {
  if (!isRecord(x) || typeof x.summary !== 'string' || typeof x.coversUntilId !== 'string') return undefined;
  return { summary: x.summary, coversUntilId: x.coversUntilId, count: Number(x.count) || 0, model: stringOf(x.model), auto: x.auto === true || undefined };
}

const ROLES = ['user', 'assistant', 'system'] as const;
const WAKES = ['pressed', 'itself'] as const;

/** A message of one of the conversations brought in */
function cleanMessage(m: unknown, conversationIds: ReadonlySet<string>): MessageRecord | undefined {
  if (!isRecord(m) || typeof m.id !== 'string' || typeof m.conversationId !== 'string' || !conversationIds.has(m.conversationId) || !isOneOf(ROLES, m.role) || !Array.isArray(m.parts)) return undefined;
  const compaction = cleanCompaction(m.compaction);
  // Reject system messages other than compaction nodes (so instructions cannot be slipped into a conversation)
  if (m.role === 'system' && !compaction) return undefined;
  return {
    // Features' fields first: a feature cannot replace the core's
    ...featureFields(m),
    id: m.id,
    conversationId: m.conversationId,
    parentId: stringOf(m.parentId) ?? null,
    groupId: stringOf(m.groupId),
    createdAt: typeof m.createdAt === 'number' ? m.createdAt : Date.now(),
    role: m.role,
    parts: m.parts.flatMap((p: unknown) => cleanPart(p) ?? []),
    status: 'done',
    meta: cleanMeta(m.meta),
    compaction,
    // Without its notices: a file's text is not the app's word
    ...(m.role === 'user' && isOneOf(WAKES, m.wake) ? { wake: m.wake } : {}),
    skills: Array.isArray(m.skills) ? m.skills.flatMap((s: unknown) => (isRecord(s) && typeof s.name === 'string' && typeof s.body === 'string' ? [{ name: s.name, body: s.body }] : [])) : undefined,
    attachments: cleanAttachments(m.attachments),
    pointed: cleanPointed(m.pointed)
  };
}

/** A skill read from outside (a backup, the localStorage copy), or undefined when it is not one */
export function cleanSkill(s: unknown): Skill | undefined {
  if (!isRecord(s) || typeof s.id !== 'string' || typeof s.name !== 'string' || typeof s.description !== 'string' || typeof s.body !== 'string') return undefined;
  const skill: Skill = {
    id: s.id,
    name: s.name,
    description: s.description,
    body: s.body,
    modelInvocable: s.modelInvocable !== false,
    ...(s.createdBy === 'model' ? { createdBy: 'model' as const } : {}),
    ...(typeof s.frontmatter === 'string' && s.frontmatter.length <= FRONTMATTER_MAX ? { frontmatter: s.frontmatter } : {}),
    createdAt: typeof s.createdAt === 'number' ? s.createdAt : Date.now(),
    updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : Date.now()
  };
  return validateSkill(skill) ? undefined : skill;
}

export function validate(raw: unknown, files: ReadonlyMap<string, Blob> = new Map()): Backup {
  if (!isRecord(raw) || raw.format !== EXPORT_FORMAT) throw new Error(t('export.notBackup'));
  if (typeof raw.version !== 'number' || raw.version > EXPORT_VERSION) throw new Error(t('export.tooNew'));
  if (!Array.isArray(raw.conversations) || !Array.isArray(raw.messages)) throw new Error(t('export.badFormat'));
  const conversations = raw.conversations.flatMap((c: unknown) => cleanConversation(c) ?? []);
  const conversationIds = new Set(conversations.map((c) => c.id));
  const messages = raw.messages.flatMap((m: unknown) => cleanMessage(m, conversationIds) ?? []);
  const skills = (Array.isArray(raw.skills) ? raw.skills : []).flatMap((s: unknown) => cleanSkill(s) ?? []);
  const tables = DATA_TABLES.map((table) => table.cleanRows(raw[table.key], { conversationIds, files }));
  return { version: raw.version, conversations, messages, skills, tables };
}
