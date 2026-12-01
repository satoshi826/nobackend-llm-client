// Where the Files tab's files and folders are kept: a store of /user (lib/vfs/store.ts), chosen at build time
// (`#file-store`, vite.config.ts): the browser's database (file-store.web.ts), or in the desktop app a folder on disk
// (file-store.desktop.ts). What sits above it is the same for every store: the filesystem and the catalog
// (catalog.ts), the files of temporary chats (memory only), making thumbnails, and the rules on paths (files.ts,
// paths.ts). Conversations, messages, settings and skills are not in it.
import { TranslatedError } from '../i18n';
import { t } from './messages';

/** Why a write was refused: what it would replace changed outside the app since the app read it */
export const changedOutside = (path: string) => new TranslatedError(() => t('files.changedOutside', { path }));
