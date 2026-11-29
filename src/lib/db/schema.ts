import Dexie, { type Table } from 'dexie';
import type { ChatMessage, ModelInfo, ProviderError } from '../providers/types';
import type { UsageRecord } from '../usage';
import { sealedFromBase64, type Sealed, type SealedChunks } from '../crypto/data';
import { fromBase64 } from '../base64';

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  currentLeafId: string | null;
  providerId: string;
  modelId: string;
  systemPrompt: string;
  webSearch: 'off' | 'auto' | 'on';
  pinned: 0 | 1;
  tags: string[];
  /**
   * The working folder ('todo-app/'): made with the conversation's first file. The model reads and writes only inside
   * it (features/files/state/workdir.ts); the files in it keep the conversation they were made in (FileRecord.conversationId)
   */
  workDir?: string;
  /** Temporary chat. Conversations with true are never written to the DB (memory only) */
  temporary?: boolean;
  /** Image mode: messages sent from the input box are image prompts */
  imageMode?: boolean;
  /** Image model chosen for this conversation in image mode ("provider|model"; none = the default) */
  imageModel?: string;
  /** Video mode: messages sent from the input box are video prompts (turning it on turns image mode off, and back) */
  videoMode?: boolean;
  /** Video model chosen for this conversation in video mode ("provider|model"; none = the default) */
  videoModel?: string;
}

/** An image a request was made from, and what it was used as */
export interface ImageReference {
  fileId: string;
  /** content: what to draw from (sent in this order; a prompt names them by number); style: how to draw it */
  role: 'content' | 'style';
}

/**
 * Settings some models take beyond the shared ones, by what they do (each provider sends them in its own words); a
 * request holds only those the user changed from the model's default
 */
export interface ImageExtras {
  /** Denoising steps */
  steps?: number;
  /** How closely the image follows the prompt (CFG scale, guidance scale) */
  guidance?: number;
  /** The output's quality level, in the provider's words (low, medium, high, ...) */
  quality?: string;
  /** opaque or transparent */
  background?: string;
  /** 0–100: how little a JPEG or WebP is compressed */
  compression?: number;
  /** The model works the prompt over before drawing (Venice's prompt optimization, NanoGPT's prompt expansion) */
  promptRewrite?: boolean;
  /** How strictly the provider filters what it makes (OpenAI: auto, low) */
  moderation?: string;
  /** How closely the result keeps the details of the reference images (OpenAI: low, high) */
  fidelity?: string;
}

/** What an image request asks for (saved on the user message so it can be regenerated) */
export interface ImageParams {
  op: 'generate' | 'upscale' | 'remove-bg';
  providerId: string;
  /** Image model (generate) */
  model: string;
  prompt: string;
  /** Quality tags added to the prompt when it is sent (the model family's recommended ones, when the user keeps them on) */
  qualityTags?: { text: string; at: 'start' | 'end' };
  negativePrompt?: string;
  /** The model's size (ImageSize.id); requests saved before it have only the aspect ratio and resolution */
  size?: string;
  /** The size's aspect ratio and tier, kept with it for the providers that send them and for display */
  aspectRatio?: string;
  resolution?: string;
  variants: number;
  style?: string;
  /** Fixed seed; undefined means random */
  seed?: number;
  enhancePrompt?: boolean;
  safeMode: boolean;
  format: 'webp' | 'png' | 'jpeg';
  /** Source image (upscale / remove-bg): a stored file */
  sourceFileId?: string;
  scale?: 2 | 4;
  /** Images a generation is made from (left out when none) */
  references?: ImageReference[];
  /** 0–1: how far the result may move from the content references, for models that take it */
  strength?: number;
  /** 0.1–1: how strongly the style references apply, for models that take it */
  styleStrength?: number;
  /** The model's own settings the user changed (left out when none) */
  extra?: ImageExtras;
}

/** What came back for an image request (saved on the assistant message) */
export interface ImageResult {
  params: ImageParams;
  /** Seed actually used (when the request fixed one) */
  seed?: number;
  blurred?: boolean;
  /** Variants dropped by the provider's content policy */
  violations?: number;
  enhancedPrompt?: string;
  /** Alternatives the provider suggested after a content-policy rejection */
  suggestion?: { prompt?: string; model?: string };
  /** USD: as the provider reported it, else estimated from the model's prices */
  costUsd?: number;
  costEstimated?: boolean;
}

/** What a video request asks for (saved on the user message so it can be made again) */
export interface VideoParams {
  providerId: string;
  model: string;
  prompt: string;
  /** Seconds */
  duration: number;
  resolution?: string;
  aspectRatio?: string;
  /** With sound (models that make it on request) */
  audio?: boolean;
  /** The first frame: a stored image file */
  startFileId?: string;
}

/** A video job at the provider, kept while it runs so waiting can go on after a reload */
export interface VideoJob {
  id: string;
  /** A one-time keyless download address some providers hand out when the job is queued (Venice) */
  downloadUrl?: string;
}

/** What came back for a video request (saved on the assistant message; the video itself is a file part) */
export interface VideoResult {
  params: VideoParams;
  job?: VideoJob;
  /** USD: as the provider reported it, else the estimate shown before sending */
  costUsd?: number;
  costEstimated?: boolean;
  /** A model the provider suggested after a content-policy rejection */
  suggestedModel?: string;
}

export type MessageStatus = 'streaming' | 'done' | 'error' | 'aborted';

/** Why an answer failed (a ProviderError as stored; kind is a ProviderErrorKind, or another word in records of older versions) */
export type MessageError = Pick<ProviderError, 'message' | 'hint' | 'detail' | 'status'> & { kind: string };

export interface MessageRecord extends ChatMessage {
  conversationId: string;
  parentId: string | null;
  groupId?: string;
  createdAt: number;
  status: MessageStatus;
  error?: MessageError;
  /** Compaction node: the conversation up to coversUntilId is replaced by summary when sending */
  compaction?: { summary: string; coversUntilId: string; count: number; model?: string; auto?: boolean };
  /** Reply suggestions (made after an answer; encrypted along with the conversation) */
  suggestions?: string[];
  /** Video request (user message) */
  videoRequest?: VideoParams;
  /** Video result (assistant message) */
  video?: VideoResult;
  /** Image request (user message) */
  imageRequest?: ImageParams;
  /** Image result (assistant message); the images themselves are file parts pointing at stored files */
  image?: ImageResult;
  /** Skills the user picked in the input box (body saved as of sending, so regeneration sends the same content) */
  skills?: { name: string; body: string }[];
  /** Files the user attached (text saved as of sending, so regeneration sends the same content) */
  attachments?: Attachment[];
}

/** A file attached to a user message (its name is its path then) */
export type Attachment =
  /** A text file or a PDF: its text as of sending (maybe only the beginning), what a model that takes no PDF reads */
  | { fileId: string; name: string; mime: string; text: string; /** Length of the whole text; larger than text.length when only the beginning is sent */ totalChars: number }
  /** Any other file: sent by its id (an image to a model that sees, else its name, type and size) */
  | { fileId: string; name: string; mime: string; bytes: number };

/** Where a file came from: made in a chat (by a model, or a page saving its data), the user's device, or the web */
export type Origin = { kind: 'made' } | { kind: 'upload' } | { kind: 'web'; url: string };

/** Who saved a version of a file: a model, the user (editing, or a page of theirs saving its data), or an upload or a fetch */
export type SavedBy = 'model' | 'user' | 'upload';

/** When and by whom a version was saved */
export interface Stamp {
  at: number;
  by: SavedBy;
}

/**
 * A stored file of any type, without its content (lists never load contents): documents a model wrote, images and
 * videos a chat made, files the user brought in, data a page saved. With a passphrase everything but id,
 * conversationId and the times is encrypted
 */
export interface FileRecord {
  id: string;
  /** Its path in the whole app (lib/paths.ts): 'trip/notes.md'; a file in no folder is at the top: '20261127-160816.webp' */
  path: string;
  /** Its type. Whether it is text is isTextMime(mime): nothing else says so */
  mime: string;
  origin: Origin;
  /** The conversation it was made in or brought into (the file outlives it) */
  conversationId?: string;
  /** The answer that shows it (images and videos a chat made): deleting the file empties its slot there */
  messageId?: string;
  createdAt: number;
  updatedAt: number;
  /** The current content's size in bytes (a text's in UTF-8) */
  bytes: number;
  current: Stamp;
  /** The content before the last change, kept for undo */
  previous?: Stamp;
  /** Text files only: the current text's first PREVIEW_CHARS characters, for cards and name search */
  preview?: string;
}

/** Characters of a text file kept in its record, for cards and lists */
export const PREVIEW_CHARS = 300;

/** A text's size in UTF-8 bytes */
export const textBytes = (text: string): number => new TextEncoder().encode(text).length;

/** Rough stored size of a value: binary data as is, one byte per Latin-1 character and two per any other */
export function approxBytes(v: unknown): number {
  if (v == null) return 0;
  // oxlint-disable-next-line no-control-regex -- the range starts at U+0000 to cover every one-byte character
  if (typeof v === 'string') return /[^\u0000-\u00ff]/.test(v) ? v.length * 2 : v.length;
  if (typeof v !== 'object') return 8;
  if (v instanceof Blob) return v.size;
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return v.byteLength;
  let n = 0;
  for (const [k, x] of Object.entries(v)) n += k.length + approxBytes(x);
  return n;
}

/**
 * A file's content (`<fileId>:current`, or `<fileId>:previous` before its last change) or its thumbnail
 * (`<fileId>:thumb`). With a passphrase a text is encrypted with the record (enc), and bytes apart, in chunks
 */
export type FileData =
  /** A text file's version */
  | { id: string; fileId: string; text: string }
  /** Any other file's version, or a thumbnail */
  | { id: string; fileId: string; data: StoredBytes };

/** A row of the table before fileTexts (read only while stored data is converted; goes before release) */
export interface FileVersionText {
  id: string;
  fileId: string;
  text: string;
}

/** Skill (SKILL.md-compatible work instructions) */
export interface Skill {
  id: string;
  /** Lowercase letters, digits and hyphens. Unique */
  name: string;
  description: string;
  body: string;
  /** Whether the model may pick and load it from the list (if false, used only when the user picks it) */
  modelInvocable: boolean;
  createdAt: number;
  updatedAt: number;
  /** Skill created by the model via save_skill (omitted for user-created ones) */
  createdBy?: 'model';
  /** Front matter of its SKILL.md that the app does not use (license, allowed-tools, ...), kept for exporting it */
  frontmatter?: string;
  // Only built-in skills have the following (not stored)
  builtin?: boolean;
  /** Tools that become available only in conversations that loaded this skill */
  allowedTools?: string[];
}

/**
 * A file of a skill (scripts/fill.js, reference/forms.md), at a path inside the skill's folder (lib/skills/files.ts).
 * With a passphrase its path, type and size are encrypted (enc), and data holds its bytes encrypted apart
 */
export interface SkillFileRecord {
  id: string;
  skillId: string;
  path: string;
  mime: string;
  bytes: number;
  data: StoredBytes;
}

export interface SavedPrompt {
  id: string;
  name: string;
  content: string;
  updatedAt: number;
}

export interface SettingRecord {
  key: string;
  /** The value, or (a setting that holds the user's text, with a passphrase) enc instead */
  value?: unknown;
  enc?: Sealed;
}

/**
 * Development only, goes before the first release: bytes encrypted whole, as they were stored before they were
 * encrypted in chunks (SealedChunks). The ciphertext is kept as a Blob
 */
export interface SealedBytes {
  iv: Uint8Array<ArrayBuffer>;
  data: Blob;
}

/** Bytes as stored (lib/db/bytes.ts): plain, encrypted in chunks, or encrypted whole (development only) */
export type StoredBytes = Blob | SealedChunks | SealedBytes;

/**
 * A stored image or video in the table before files held every file (read only while stored data is converted: goes
 * before release). With a passphrase the bytes (enc), the thumbnail and the info (infoEnc) were encrypted
 */
export interface BlobRecord {
  id: string;
  conversationId?: string;
  messageId?: string;
  createdAt: number;
  mime: string;
  size: number;
  blob?: Blob;
  enc?: SealedBytes;
  thumb?: Blob | SealedBytes;
  info?: { path?: string; origin?: Origin };
  infoEnc?: Sealed;
}

export interface ModelRecord extends ModelInfo {
  fetchedAt: number;
}

export class AppDB extends Dexie {
  conversations!: Table<Conversation, string>;
  messages!: Table<MessageRecord, string>;
  blobs!: Table<BlobRecord, string>;
  prompts!: Table<SavedPrompt, string>;
  models!: Table<ModelRecord, [string, string]>;
  settings!: Table<SettingRecord, string>;
  skills!: Table<Skill, string>;
  skillFiles!: Table<SkillFileRecord, string>;
  usage!: Table<UsageRecord, string>;
  files!: Table<FileRecord, string>;
  fileVersions!: Table<FileVersionText, string>;
  fileData!: Table<FileData, string>;

  constructor(name = 'nobackend-llm-client') {
    super(name);
    this.version(1).stores({
      conversations: 'id, updatedAt, folderId, pinned, *tags',
      messages: 'id, conversationId, parentId, groupId, createdAt',
      blobs: 'id, hash',
      prompts: 'id, name, updatedAt',
      providers: 'id',
      models: '[providerId+id], providerId, fetchedAt',
      secrets: 'id',
      settings: 'key'
    });
    // v2: secrets removed since keys are kept by the key vault (a separate page). providers removed too since connections come from presets
    this.version(2).stores({ secrets: null, providers: null });
    // v5: images (blobs) indexed by conversation and time; the old hash index was never used
    this.version(5).stores({ blobs: 'id, conversationId, createdAt' });
    // v3: skills
    this.version(3).stores({ skills: 'id, name, updatedAt' });
    // v6: files (documents written by the model, files the user uploaded)
    this.version(6).stores({ files: 'id, updatedAt, conversationId, kind' });
    // v7: usage records indexed by conversation (the header shows each conversation's cost)
    this.version(7).stores({ usage: 'id, at, providerId, conversationId' });
    // v8: encrypted image bytes kept as Blobs (were ArrayBuffers, which every read of a record loaded into memory)
    // v9: earlier versions of a file in their own table (the file record keeps the current one). Records in the
    // old shape (all versions inside, possibly encrypted) are converted when the catalog loads: lib/db/convert.ts
    this.version(9).stores({ fileVersions: 'id, fileId' });
    // v10: conversations lose the folderId index (a field never used; folders now hold files, see workDir)
    this.version(10).stores({ conversations: 'id, updatedAt, pinned, *tags' });
    // v11: file texts in their own table (a file record is what lists show); the kind index goes (origin replaced it).
    // Stored records are converted once after unlock (lib/db/convert.ts), as they are encrypted
    this.version(11).stores({ files: 'id, updatedAt, conversationId', fileTexts: 'id, fileId' });
    // v12 (development only, goes before the first release): encrypted data as bytes (was base64 text). Only the
    // encoding changes, so this needs no key and runs even while the data is locked
    this.version(12).stores({}).upgrade(async (tx) => {
      type Old = { iv: string; ct: string };
      const isOld = (x: unknown): x is Old => typeof (x as Old | undefined)?.ct === 'string';
      for (const name of ['conversations', 'messages', 'prompts', 'skills', 'files', 'fileTexts', 'fileVersions']) {
        await tx
          .table(name)
          .toCollection()
          .modify((r: { enc?: unknown }) => {
            if (isOld(r.enc)) r.enc = sealedFromBase64(r.enc);
          });
      }
      await tx
        .table('blobs')
        .toCollection()
        .modify((r: { infoEnc?: unknown; enc?: { iv: unknown }; thumb?: unknown }) => {
          if (isOld(r.infoEnc)) r.infoEnc = sealedFromBase64(r.infoEnc);
          if (typeof r.enc?.iv === 'string') r.enc.iv = fromBase64(r.enc.iv);
          const thumb = r.thumb as { iv?: unknown } | undefined;
          if (thumb && !(thumb instanceof Blob) && typeof thumb.iv === 'string') thumb.iv = fromBase64(thumb.iv);
        });
    });
    // v13: a skill's files (SKILL.md's folder); a skill stored before has none
    this.version(13).stores({ skillFiles: 'id, skillId' });
    // v14 (development only, goes before the first release): every file's content in one table, images and videos
    // too. Texts move as they are (their ciphertext is bound to no table); the records of images (blobs) are
    // encrypted, so they move after unlock (lib/db/convert.ts). Dexie drops fileTexts only after this upgrade ran
    this.version(14)
      .stores({ fileData: 'id, fileId', fileTexts: null })
      .upgrade(async (tx) => {
        const rows = await tx.table('fileTexts').toArray();
        if (rows.length) await tx.table('fileData').bulkPut(rows);
      });
    this.version(8)
      .stores({ blobs: 'id, conversationId, createdAt' })
      .upgrade((tx) =>
        tx
          .table('blobs')
          .toCollection()
          .modify((r: { enc?: { iv: string; data: Blob | ArrayBuffer } }) => {
            if (r.enc && !(r.enc.data instanceof Blob)) r.enc = { iv: r.enc.iv, data: new Blob([r.enc.data]) };
          })
      );
    // v4: usage records (survive deleting conversations). Rebuilt from the usage of existing answers
    this.version(4)
      .stores({ usage: 'id, at, providerId' })
      .upgrade(async (tx) => {
        const rows: UsageRecord[] = [];
        await tx
          .table('messages')
          .filter((m: MessageRecord) => m.role === 'assistant' && !!(m.meta?.usage || m.meta?.costUsd !== undefined))
          .each((m: MessageRecord) => {
            const u = m.meta?.usage ?? {};
            rows.push({
              id: m.id,
              at: m.createdAt,
              providerId: m.meta?.providerId ?? '',
              model: m.meta?.model ?? '',
              kind: 'chat',
              inputTokens: u.inputTokens ?? 0,
              cachedInputTokens: u.cachedInputTokens ?? 0,
              outputTokens: u.outputTokens ?? 0,
              reasoningTokens: u.reasoningTokens ?? 0,
              ...(m.meta?.costUsd !== undefined ? { costUsd: m.meta.costUsd } : {})
            });
          });
        if (rows.length) await tx.table('usage').bulkPut(rows);
      });
  }
}

let _db: AppDB | null = null;
let dbName = 'nobackend-llm-client';
const replacedListeners = new Set<() => void>();

/**
 * The database, opened on first use. When another tab upgrades it to a newer version (or deletes it), this tab closes
 * it for good instead of letting Dexie open it again: code of the older version must not write records of the old
 * shape into the upgraded database, nor bring back what the upgrade removed. onDatabaseReplaced tells the app
 */
export function db(): AppDB {
  if (!_db) {
    const d = new AppDB(dbName);
    // Runs before Dexie's own handler (newest first); false stops that one, which would open the database again
    d.on('versionchange', () => {
      d.close({ disableAutoOpen: true });
      for (const fn of replacedListeners) fn();
      return false;
    });
    _db = d;
  }
  return _db;
}

/** Called when another tab upgraded or deleted the database and this tab can no longer use it (reload to go on) */
export function onDatabaseReplaced(fn: () => void): () => void {
  replacedListeners.add(fn);
  return () => replacedListeners.delete(fn);
}

/** The database's name (also the name of the lock that lets one tab use it: state/tab.ts) */
export const databaseName = () => dbName;

/** Stop using the database for good in this tab (another tab took it over) */
export function closeDatabase() {
  _db?.close({ disableAutoOpen: true });
}

/** Use another database (perf mode keeps its generated data apart from the real one); call before the first db() */
export function setDatabaseName(name: string) {
  if (_db) throw new Error('The database is already open');
  dbName = name;
}
