import Dexie, { type Table } from 'dexie';
import type { ChatMessage, ModelInfo, ProviderError } from '../providers/types';
import type { UsageRecord } from '../usage';
import type { FetchLogEntry } from '../fetch-log';
import { tableWritten } from './changes';
import { noteDbEvent, watchedIndexedDB } from './db-log';
import type { FileNode, Node, Stamp } from '../vfs/types';
import type { Version } from '../vfs/versions';

export type { SavedBy, Stamp } from '../vfs/types';

/** A conversation. A feature declares the fields it stores on it itself (`declare module`) */
export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  currentLeafId: string | null;
  providerId: string;
  modelId: string;
  pinned: 0 | 1;
  tags: string[];
  /**
   * The working folder, by its id (a folder of the Files tab: it follows renames and moves): made with the
   * conversation's first folder or file. The model reads and writes only inside it (features/files/state/workdir.ts);
   * the files in it keep the conversation they were made in (FileRecord.conversationId). A folder that is gone leaves
   * the conversation with none
   */
  workDirId?: string;
  /** Temporary chat. Conversations with true are never written to the DB (memory only) */
  temporary?: boolean;
  /** What was chosen in the chat's options (state/chat-options.ts); a field left out is the default */
  options?: SavedChatOptions;
  /**
   * Messages the user sent that are not in the conversation yet, in order: sent while an answer was being written, they
   * wait for it (state/waiting.ts). Kept with the conversation, so what was typed outlives a reload
   */
  waiting?: Draft[];
}

/** A file waiting in the input box to go with the next message */
export interface PendingAttachment {
  fileId: string;
  name: string;
  /** Known once it is read */
  mime?: string;
  bytes?: number;
  /** Longer than is sent whole (the rest is read with read_file) */
  long?: boolean;
  reading?: boolean;
}

/** A message not sent yet: what the input box holds */
export interface Draft {
  readonly text: string;
  readonly attachments: readonly PendingAttachment[];
  /** Objects of a scene's file the message is about, by their paths of names */
  readonly pointed?: { readonly fileId: string; readonly objects: string[] };
  /** The skills picked for it */
  readonly skills?: readonly Pick<Skill, 'id' | 'name'>[];
}

/** A chat's options as they are stored and backed up */
export interface SavedChatOptions {
  /** Tool groups (by their provider's id) and tools (by name) turned off */
  off?: string[];
  /** Tools were asked for where they are off by default (state/chat-options.ts toolsHeldBack) */
  tools?: true;
  maxTokens?: number;
  reasoningEffort?: string;
  resendReasoning?: boolean;
}

export type MessageStatus = 'streaming' | 'done' | 'error' | 'aborted';

/** Why an answer failed (a ProviderError as stored; kind is a ProviderErrorKind, or another word in records of older versions) */
export type MessageError = Pick<ProviderError, 'message' | 'hint' | 'detail' | 'status'> & { kind: string };

/** How a task ended, and when; startedAt: none when it never ran; lost: the app was closed or reloaded where it could not go on */
export interface TaskEnd {
  how: 'done' | 'failed' | 'stopped' | 'lost';
  startedAt?: number;
  at: number;
  /** Why it failed */
  error?: MessageError;
  /** The model stopped it: it is not told again */
  byModel?: true;
}

/**
 * A task: work that goes on for minutes apart from any answer (state/tasks.ts). Stored at each step it can go on from
 * after a reload. One whose card is a message is gone once it ends: how it ended is its card's (MessageRecord.task). One
 * a tool call started stays with how it ended (call), as long as its conversation: its answer may still be written then.
 * One the user started from a file is no conversation's: it stays with how it ended (from) until the user puts it away.
 * A feature declares the fields it stores on its kind of task itself (`declare module`)
 */
export interface TaskRecord {
  id: string;
  kind: string;
  /** None for one started from a file, but where that file is a temporary chat's, which takes both with it */
  conversationId?: string;
  /** The message that is its card, or the answer whose call started it */
  messageId?: string;
  /** The tool call that started it, with its number in the conversation, and how it ended and whether the user said not now, as a card's (MessageRecord.task) */
  call?: { id: string; n: number; ended?: TaskEnd; later?: true };
  /** The file the user started it from, which shows it, and how it ended. No model is told of it */
  from?: { fileId: string; ended?: TaskEnd };
  createdAt: number;
  /** None while it waits to run */
  startedAt?: number;
  /** The id of the file it makes, chosen before it runs: once that file is stored, the work is done */
  fileId: string;
}

/** A stored message. A feature declares the fields it stores on it itself (`declare module`) */
export interface MessageRecord extends ChatMessage {
  conversationId: string;
  parentId: string | null;
  groupId?: string;
  createdAt: number;
  status: MessageStatus;
  error?: MessageError;
  /** Compaction node: the conversation up to coversUntilId is replaced by summary when sending */
  compaction?: { summary: string; coversUntilId: string; count: number; model?: string; auto?: boolean };
  /** The message is the card of a task: which one, of which kind (n: its number in the conversation, never used again), and how it ended once it has (later: the user, asked whether the model goes on from there, said not now) */
  task?: { id: string; kind: string; n: number; ended?: TaskEnd; later?: true };
  /** A user message with nothing of the user's: the notices of tasks that ended, which the model goes on from. Who started it: the user's press, or the app itself (state/go-on.ts) */
  wake?: 'pressed' | 'itself';
  /** Reply suggestions (made after an answer) */
  suggestions?: string[];
  /** Skills the user picked in the input box (body saved as of sending, so regeneration sends the same content) */
  skills?: { name: string; body: string }[];
  /** Files the user attached (text saved as of sending, so regeneration sends the same content) */
  attachments?: Attachment[];
  /** What the user pointed at in a scene ("this" in the text) */
  pointed?: Pointed;
  /**
   * What the app told the model with this user message of the state it worked in (the working folder's files, the
   * skills, the date), by what told it, as it was when an answer to it was last started; each is sent again with a
   * later message only when it changed (lib/chat/request.ts). What happened (a task ended) is told among them once.
   * With a compaction node: what goes with its summary
   */
  notes?: Record<string, string>;
}

/**
 * A file attached to a user message (its name is its path then), sent as it was sent first: by the same path, and an
 * image or a PDF as the version then (so the start of what is sent stays the same)
 */
export type Attachment = {
  fileId: string;
  name: string;
  mime: string;
  /** Its path in the conversation's working folder when it was sent (/user/…); else it goes by its name under /attachments/ */
  path?: string;
  /** Its content's version when it was sent (the time of its current stamp); none: the current one */
  version?: number;
} & (
  /** A text file or a PDF: its text as of sending (maybe only the beginning), what a model that takes no PDF reads */
  | { text: string; /** Length of the whole text; larger than text.length when only the beginning is sent */ totalChars: number }
  /** Any other file: sent by its id (an image to a model that sees, else its name, type and size) */
  | { bytes: number }
);

/** Objects of a scene's file, by their paths of names ("Table/Vase"); the file named as an Attachment is */
export interface Pointed {
  fileId: string;
  name: string;
  path?: string;
  objects: string[];
}

/** Where a file came from: made in a chat (by a model, or a page saving its data), the user's device, or the web */
export type Origin = { kind: 'made' } | { kind: 'upload' } | { kind: 'web'; url: string };

// What the app keeps on a file's node beside what the filesystem knows
declare module '../vfs/types' {
  interface NodeAttrs {
    /** Where it came from: whether it is content from outside */
    origin?: Origin;
    /** The conversation it was made in or brought into (the file outlives it) */
    conversationId?: string;
    /** The answer that shows it (images and videos a chat made) */
    messageId?: string;
    /** A text file's: the version (its current stamp's time) its thumbnail is a picture of */
    thumbOf?: number;
  }
}

/**
 * A file of any type with its path, without its content (lists never load contents), as the Files tab's functions
 * take and give it (lib/db/files.ts): documents a model wrote, images and videos a chat made, files the user brought
 * in, data a page saved. It is kept as a node of /user (NodeRecord)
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
  /** The version before the current one, kept for undo */
  previous?: Stamp;
  /** Text files only: the current text's first PREVIEW_CHARS characters, for cards and name search */
  preview?: string;
  /**
   * Text files only: the version (its current stamp's time) its thumbnail is a picture of (an HTML page's view, for its
   * card); one of an earlier version is not its picture
   */
  thumbOf?: number;
}

/** A file or folder of /user as stored (lib/vfs/types.ts Node) */
export type NodeRecord = Node;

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

/** A file's current content (`<fileId>:current`) or its thumbnail (`<fileId>:thumb`) */
export type FileData =
  /** A text file's content */
  | { id: string; fileId: string; text: string }
  /** Any other file's content, or a thumbnail */
  | { id: string; fileId: string; data: Blob };

/** A version of a file (lib/vfs/versions.ts), by `<fileId>:<at>` */
export interface VersionRecord extends Version {
  id: string;
}

/**
 * A content a version names, once by its key (its SHA-256: lib/vfs/version-rules.ts), kept from when it stops being a
 * file's current content
 */
export type VersionData = { id: string; text: string } | { id: string; data: Blob };

/**
 * A file of /user in the trash: its node as it was, its path then, and when it was put there (lib/db/trash.ts). Its
 * contents stay in fileData under its id
 */
export interface TrashRecord {
  id: string;
  at: number;
  path: string;
  node: FileNode;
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
  /** Skill created by the model, by writing its SKILL.md (omitted for user-created ones) */
  createdBy?: 'model';
  /** Front matter of its SKILL.md that the app does not use (license, allowed-tools, ...), kept for exporting it */
  frontmatter?: string;
  /** Only built-in skills have it (not stored) */
  builtin?: boolean;
}

/** A file of a skill (scripts/fill.js, reference/forms.md), at a path inside the skill's folder (lib/skills/files.ts) */
export interface SkillFileRecord {
  id: string;
  skillId: string;
  path: string;
  mime: string;
  bytes: number;
  data: Blob;
}

export interface SettingRecord {
  key: string;
  value: unknown;
}

export interface ModelRecord extends ModelInfo {
  fetchedAt: number;
}

/**
 * A file of the Python the user installed (lib/sandbox/python.ts): one of Pyodide's own, which the app ships, or a
 * package's wheel, kept when a Python first loads it. Plain, as public code, and checked against the sha256 the app
 * pins before it is kept
 */
export interface PythonFileRecord {
  /** Its file name, as Pyodide asks for it */
  name: string;
  data: Blob;
  /** The package it is the wheel of (its name in the lock file); none for Pyodide's own */
  package?: string;
  /** The package's version, or Pyodide's */
  version: string;
  at: number;
}

export class AppDB extends Dexie {
  conversations!: Table<Conversation, string>;
  messages!: Table<MessageRecord, string>;
  models!: Table<ModelRecord, [string, string]>;
  settings!: Table<SettingRecord, string>;
  skills!: Table<Skill, string>;
  skillFiles!: Table<SkillFileRecord, string>;
  usage!: Table<UsageRecord, string>;
  nodes!: Table<NodeRecord, string>;
  fileData!: Table<FileData, string>;
  versions!: Table<VersionRecord, string>;
  versionData!: Table<VersionData, string>;
  trash!: Table<TrashRecord, string>;
  fetchLog!: Table<FetchLogEntry, string>;
  python!: Table<PythonFileRecord, string>;
  tasks!: Table<TaskRecord, string>;

  constructor(name = 'nobackend-llm-client') {
    // Each open that makes or upgrades it, and each delete, is noted (db-log.ts). A write counts as done once it is
    // on the disk (Chrome otherwise reports it done before, and a crash or a reload right then can lose or damage it)
    super(name, { indexedDB: watchedIndexedDB(), chromeTransactionDurability: 'strict' });
    // One version: the app has no release whose data needs upgrading. Tables of earlier shapes go (null)
    this.version(21).stores({
      conversations: 'id, updatedAt, pinned, *tags',
      messages: 'id, conversationId, parentId, groupId, createdAt',
      models: '[providerId+id], providerId, fetchedAt',
      settings: 'key',
      skills: 'id, name, updatedAt',
      skillFiles: 'id, skillId',
      usage: 'id, at, providerId, conversationId',
      nodes: 'id',
      fileData: 'id, fileId',
      versions: 'id, fileId, key, thumb',
      versionData: 'id',
      trash: 'id, at',
      fetchLog: 'id, at',
      python: 'name',
      tasks: 'id, conversationId',
      blobs: null,
      files: null,
      fileVersions: null
    })
      // The one content kept before a file's last change, of the shape before versions: no version names it
      .upgrade((tx) => tx.table('fileData').filter((r: { id: string }) => r.id.endsWith(':previous')).delete());
  }
}

let _db: AppDB | null = null;
let dbName = 'nobackend-llm-client';
/**
 * Why this tab stopped using the database: another tab upgraded or deleted it (replaced), or the browser closed it from
 * outside, as it does when it deletes the site's data while the app is open (cleared)
 */
export type DatabaseStop = 'replaced' | 'cleared';
const stoppedListeners = new Set<(why: DatabaseStop) => void>();

/**
 * The database, opened on first use. When another tab upgrades it to a newer version (or deletes it), or the browser
 * closes it from outside, this tab closes it for good instead of letting Dexie open it again: code of the older version
 * must not write records of the old shape into the upgraded database, nor bring back what the upgrade removed, and
 * nothing is written into an empty database made in place of the one the browser deleted. onDatabaseStopped tells the
 * app
 */
export function db(): AppDB {
  if (!_db) {
    const d = new AppDB(dbName);
    // Runs before Dexie's own handler (newest first); false stops that one, which would open the database again
    const stop = (why: DatabaseStop) => {
      d.close({ disableAutoOpen: true });
      for (const fn of stoppedListeners) fn(why);
    };
    d.on('versionchange', (e) => {
      noteDbEvent(dbName, { kind: 'replaced', from: e.oldVersion, to: e.newVersion });
      stop('replaced');
      return false;
    });
    // The browser closed it from outside, as when it deletes the site's data: in place of Dexie's own handler, which
    // opens it again on the next use (an empty database where the deleted one was). Dexie's close event fires on any
    // close, the app's own too, so it cannot tell this one
    d.on('ready', () => {
      d.backendDB().onclose = () => {
        noteDbEvent(dbName, { kind: 'closed' });
        stop('cleared');
      };
    });
    // Every write and delete, of any code, tells which rows of which table it changed: a delete reads its rows first
    d.use({
      stack: 'dbcore',
      name: 'table-writes',
      create: (down) => ({
        ...down,
        transaction: (stores, mode, options) => {
          const tx = down.transaction(stores, mode, options);
          if (mode === 'readwrite') trackWrite(tx);
          return tx;
        },
        table: (name) => {
          const table = down.table(name);
          return {
            ...table,
            mutate: (req) =>
              (req.type === 'delete' ? table.getMany({ trans: req.trans, keys: req.keys }) : Dexie.Promise.resolve(req.type === 'deleteRange' ? null : req.values)).then((rows) =>
                table.mutate(req).then((res) => {
                  tableWritten(name, rows && rows.filter(Boolean));
                  return res;
                })
              )
          };
        }
      })
    });
    _db = d;
  }
  return _db;
}

/** Write transactions not yet committed (or failed) */
const openWrites = new Set<Promise<void>>();
function trackWrite(tx: unknown) {
  if (!(tx instanceof EventTarget)) return;
  const done = new Promise<void>((resolve) => {
    for (const ev of ['complete', 'abort', 'error']) tx.addEventListener(ev, () => resolve(), { once: true });
  });
  openWrites.add(done);
  void done.then(() => openWrites.delete(done));
}

/**
 * Waits for the writes under way to be committed, then closes the database for good in this tab: before a reload, so
 * the page going away does not cut a write off. Writes asked for after it fail
 */
export async function closeDatabaseCleanly() {
  while (openWrites.size) await Promise.all(openWrites);
  _db?.close({ disableAutoOpen: true });
}

/** Called when this tab can no longer use the database, and why (reload to go on) */
export function onDatabaseStopped(fn: (why: DatabaseStop) => void): () => void {
  stoppedListeners.add(fn);
  return () => stoppedListeners.delete(fn);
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
