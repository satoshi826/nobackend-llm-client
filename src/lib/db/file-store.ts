// Where the Files tab's files and folders are kept: a store of /user (lib/vfs/store.ts), chosen at build time
// (`#file-store`, vite.config.ts): on the web the browser's database or a folder the user picked (file-store.web.ts),
// in the desktop app its Files folder on disk (file-store.desktop.ts). What sits above it is the same for every store: the filesystem and the catalog
// (catalog.ts), the files of temporary chats (memory only), making thumbnails, and the rules on paths (files.ts,
// paths.ts). Conversations, messages, settings and skills are not in it.
import { TranslatedError } from '../i18n';
import { t } from './messages';

/** Why a write was refused: what it would replace changed outside the app since the app read it */
export const changedOutside = (path: string) => new TranslatedError(() => t('files.changedOutside', { path }));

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
  /** Keeps the files in the browser's database again from the next start, reading them from the folder now */
  useBrowser(onProgress?: (done: number, total: number) => void): Promise<void>;
  /** Whether the app may use the picked folder now, and hearing when that changes */
  access(): FolderAccess;
  onAccess(fn: (a: FolderAccess) => void): () => void;
  /** Asks the user for leave to use the picked folder (from a click); true once given */
  allow(): Promise<boolean>;
  /** The picked folder the files are kept in (null: the browser's database), once the files were first listed */
  picked(): FileSystemDirectoryHandle | null;
}
