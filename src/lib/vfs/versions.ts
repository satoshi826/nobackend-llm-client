// A file's versions: each content a file held, kept apart from its store, each content once by its key (a hash of it).
// The current one lives where its store keeps it; a version's row names it too, so what refers to it (a conversation's
// change) can name it once it is replaced. Which are kept is decided by the filesystem (version-rules.ts): a file's
// latest few, as many as its limit says.
import type { Content } from './store';
import type { NodeId, Stamp } from './types';

/** One version of a file: when and by whom it was saved, its type and size, and the key of its content */
export interface Version extends Stamp {
  fileId: NodeId;
  mime: string;
  bytes: number;
  /** Its content's key ('' while the content is only where its store keeps the current one, not yet read) */
  key: string;
  /** The key of a picture of its view (an HTML page's, a 3D model's), when one was taken while it was the current one */
  thumb?: string;
}

/** Where versions and their contents are kept: the browser's database, or memory (a temporary chat's files) */
export interface VersionStore {
  /** A file's versions, in no order */
  list(fileId: NodeId): Promise<Version[]>;
  /** The key a content is kept under */
  key(content: Content): Promise<string>;
  /** Whether a content is kept under this key */
  has(key: string): Promise<boolean>;
  /** A kept content (bytes typed `mime`); undefined when there is none */
  read(key: string, mime: string): Promise<Content | undefined>;
  /** Put and remove rows, and keep contents (and pictures) by their keys, together; a content no row names any more goes */
  commit(c: { put: Version[]; remove: Version[]; contents: [string, Content][] }): Promise<void>;
  /** Every version of these files goes, with the contents no other version names */
  drop(fileIds: NodeId[]): Promise<void>;
}
