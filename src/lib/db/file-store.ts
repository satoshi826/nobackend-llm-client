// Where the Files tab's files and folders are kept: a store of /user (lib/vfs/store.ts), chosen at build time
// (`#file-store`, vite.config.ts): on the web the browser's database or a folder the user picked (file-store.web.ts),
// in the desktop app its Files folder on disk (file-store.desktop.ts). What sits above it is the same for every store: the filesystem and the catalog
// (catalog.ts), the files of temporary chats (memory only), making thumbnails, and the rules on paths (files.ts,
// paths.ts). Conversations, messages, settings and skills are not in it.
import { formatNumber, TranslatedError } from '../i18n';
import { MAX_FILE_BYTES } from '../paths';
import type { FileNode } from '../vfs/types';
import { t } from './messages';

/** Why a write was refused: what it would replace changed outside the app since the app read it */
export const changedOutside = (path: string) => new TranslatedError(() => t('files.changedOutside', { path }));

/**
 * Whether a file is larger than what comes in from outside may be: one another program put in the folder. The app lists
 * and moves it, and never reads it whole. One the app wrote itself (a video a chat made, a file of a backup) is read
 * whatever its size
 */
export const tooLargeToOpen = (f: Pick<FileNode, 'bytes' | 'current'>): boolean => f.current.by === 'outside' && f.bytes > MAX_FILE_BYTES;

/** Why a file's content was not read (tooLargeToOpen) */
export const tooLargeError = (path: string) => new TranslatedError(() => t('files.tooLarge', { path }));

/** The paths a message names at most; past that, how many there are */
const NAMED = 3;

/** Files as an error names them: every one, or the first few and how many in all */
export const namedPaths = (paths: readonly string[]): string =>
  paths.length > NAMED ? t('files.andMore', { paths: paths.slice(0, NAMED).join(', '), count: formatNumber(paths.length) }) : paths.join(', ');

/** Why files too large to open were not deleted: the trash would have to keep a content the app does not read */
export const tooLargeForTrash = (paths: readonly string[]) =>
  new TranslatedError(() => t('files.tooLargeForTrash', { paths: namedPaths(paths) }));

/** Whether the app may use the picked folder now: none (no folder), allowed, or waiting for the user's leave */
export type FolderAccess = 'none' | 'allowed' | 'needed';

/** The setting that holds the picked folder's handle (none: the browser's database); of this browser only, so not in backups */
export const FOLDER_SETTING = 'here:filesFolder';

/**
 * The setting that holds the folder the files are backed up to, where the browser forgets a folder's leave at every
 * start (folder-backup.ts), and when the last backup was made (null: none yet); of this browser only, so not in backups
 */
export const BACKUP_SETTING = 'here:backupFolder';

/** Choosing where the files are kept, where the user can (a browser that lets them pick a folder; the desktop app's are always its Files folder) */
export interface FolderChoice {
  /** Asks the user for a folder (null when they cancel) */
  pick(): Promise<FileSystemDirectoryHandle | null>;
  /** Keeps the files in that folder from the next start, writing them there now (refused when one is there at a file's path) */
  useFolder(handle: FileSystemDirectoryHandle, onProgress?: (done: number, total: number) => void): Promise<void>;
  /**
   * Keeps the files in the browser's database again from the next start, reading them from the folder now; the paths of
   * those left in the folder alone (tooLargeToOpen)
   */
  useBrowser(onProgress?: (done: number, total: number) => void): Promise<string[]>;
  /** Whether the app may use the picked folder now, and hearing when that changes */
  access(): FolderAccess;
  onAccess(fn: (a: FolderAccess) => void): () => void;
  /** Asks the user for leave to use the picked folder (from a click); true once given */
  allow(): Promise<boolean>;
  /** The picked folder the files are kept in (null: the browser's database), once the files were first listed */
  picked(): FileSystemDirectoryHandle | null;
}
