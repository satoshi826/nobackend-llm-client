// Where the Files tab's files are kept: every file's record (what lists show) and its contents. One store is built in,
// chosen at build time (`#file-store`, vite.config.ts): the browser's database (file-store.web.ts), or in the desktop
// app a folder on disk (file-store.desktop.ts). What sits above it is the same for every store: the catalog (catalog.ts), the files of temporary
// chats (memory only), making thumbnails, and the rules on paths (files.ts, paths.ts). Conversations, messages,
// settings and skills are not in it.
import type { DataKey } from '../crypto/data';
import type { FileRecord } from './schema';
import { TranslatedError } from '../i18n';
import { t } from './messages';

/** A file's contents: the current one, the one before its last change (for undo), an image's or a video's thumbnail */
export type Slot = 'current' | 'previous' | 'thumb';
/** Contents by slot: a text, or bytes */
export type Contents = Partial<Record<Slot, string | Blob>>;

/** Files changed outside the app: added or changed (whole records, as list gives them), and removed (ids) */
export interface OutsideChange {
  put: FileRecord[];
  removed: string[];
}

/** A folder the user opens outside the app, where a store keeps the files (the desktop app's Files folder) */
export interface FilesFolder {
  /** Where it is, as the user knows it ('~/Documents/nobackend-llm-client') */
  location(): Promise<string>;
  /** Show a file, or a folder ('a/b/'), in the system's file manager; the folder itself when no path is given */
  show(path?: string): Promise<void>;
}

/** Why a write was refused: what it would replace changed outside the app since the app read it */
export const changedOutside = (path: string) => new TranslatedError(() => t('files.changedOutside', { path }));

/**
 * What every store guarantees:
 * - Paths are the app's: the callers above choose free ones (catalog.ts withTakenPaths) and the store keeps what it is
 *   given. Files that come from outside keep one path, one file: of names equal under pathKey the store gives one, and
 *   none inside a path that is a file.
 * - A record it gives is whole and current: its path, type, size, times and stamps describe the content read for it,
 *   and a text file's carries its preview.
 * - A write never replaces what changed outside the app: over a content changed since the store gave it, or at a path
 *   a file from outside holds, it throws instead (changedOutside).
 * - The one before the last change and the thumbnail belong to the content they were kept with: when the content
 *   changes outside the app, both are dropped (and the record's previous stamp with them).
 */
export interface FileStore {
  /** Every stored file (the catalog reads them once per opening of the data, and again after it is reset) */
  list(): Promise<FileRecord[]>;
  /** A content: its text, or its bytes typed `mime`; undefined when there is none */
  read(id: string, slot: Slot, mime: string): Promise<string | Blob | undefined>;
  /** The current texts of several text files, by id, read together ('' for one with none) */
  readTexts(ids: string[]): Promise<Map<string, string>>;
  /**
   * Save a file's record with the contents given (the other slots stay as they are): a new file, a new content, or a
   * new path, to which its contents move. A stop halfway never leaves a record without its current content
   */
  write(f: FileRecord, contents: Contents): Promise<void>;
  /** Keep a thumbnail made after the file was saved (its record does not change) */
  saveThumb(id: string, thumb: Blob): Promise<void>;
  /** Give folder `from` ('a/b/') the name `to` ('c/'), with everything in it; moved: those files' records, with their new paths */
  moveFolder(from: string, to: string, moved: FileRecord[]): Promise<void>;
  /** Remove files with all their contents (where the store can, to where the user can get them back) */
  remove(ids: string[]): Promise<void>;
  /** Hear of changes made outside the app, from the listing on (a store nothing else changes never calls it); returns a stop */
  watch(changed: (c: OutsideChange) => void): () => void;
  /** Where the files are, for a store that keeps them in a folder of the user's (else none) */
  folder?: FilesFolder;
  /** Encrypt (to: a key) or decrypt (to: null) what it keeps; a store that keeps nothing under the data key has none */
  reseal?(from: DataKey | null, to: DataKey | null, onProgress?: (done: number, total: number) => void): Promise<void>;
}
