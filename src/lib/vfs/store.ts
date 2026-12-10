// Where a tree's nodes and their contents are kept: one store per mount (mounts.ts). The browser's database, a folder
// on disk (the desktop app's Files folder, or one the user picked in the browser) and memory are stores; the filesystem above them is the same for each.
import type { DataKey } from '../crypto/data';
import type { Node, NodeId } from './types';

/** A file's contents: the current one, the one before its last change (for undo), an image's or a video's thumbnail */
export const SLOTS = ['current', 'previous', 'thumb'] as const;
export type Slot = (typeof SLOTS)[number];
/** A content: a text, or bytes */
export type Content = string | Blob;
export type Contents = Partial<Record<Slot, Content>>;

/** One change to a store: a node new or changed (its record, its entry, or its contents: the slots given), or nodes removed with their contents */
export type StoreOp = { op: 'put'; node: Node; contents?: Contents } | { op: 'remove'; ids: NodeId[] };

/** Nodes changed outside the app: added or changed (whole, as list gives them), and removed */
export interface OutsideChange {
  put: Node[];
  removed: NodeId[];
}

/** A folder the user opens outside the app, where a store keeps the files (the desktop app's Files folder, or one picked in the browser) */
export interface FilesFolder {
  /** Where it is, as the user knows it ('~/Documents/nobackend-llm-client'; in the browser, its name) */
  location(): Promise<string>;
  /** Removed files go to the system's Trash (else they are gone for good) */
  readonly trash: boolean;
  /** Show a file, or a folder ('a/b/'), in the system's file manager; the folder itself when no path is given. Where the app can (the desktop app) */
  show?(path?: string): Promise<void>;
}

/**
 * What every store guarantees:
 * - Entries are the filesystem's: it gives each node a parent and a name no other node in that folder has (names
 *   compared with case folded), and the store keeps what it is given. Nodes that come from outside keep that too.
 * - A node it gives is whole and current: a file's type, size, times and stamps describe the content read for it, and
 *   a text file's carries its preview.
 * - A commit never replaces what changed outside the app: over a content changed since the store gave it, or at a
 *   path a file from outside holds, it throws instead.
 * - A commit never leaves a file without its current content. Where caps.atomic, a commit is made whole or not at all;
 *   else its ops are made in order, and the first that fails stops it (and is thrown).
 * - The one before the last change and the thumbnail belong to the content they were kept with: when the content
 *   changes outside the app, both are dropped (and the node's previous stamp with them).
 */
export interface Store {
  /** Every node it keeps (read once per opening of the data, and again after a reset) */
  list(): Promise<Node[]>;
  /** A content: its text, or its bytes typed `mime`; undefined when there is none */
  read(id: NodeId, slot: Slot, mime: string): Promise<Content | undefined>;
  /** The current texts of several text files, by id, read together ('' for one with none) */
  readTexts(ids: NodeId[]): Promise<Map<NodeId, string>>;
  /** Make these changes (a put keeps the slots it does not give as they are) */
  commit(ops: StoreOp[]): Promise<void>;
  /** Hear of changes made outside the app, from the listing on (a store nothing else changes never calls it); returns a stop */
  watch(changed: (c: OutsideChange) => void): () => void;
  /** atomic: a commit is whole or nothing; emptyDirs: a folder with nothing in it is kept */
  readonly caps: { atomic: boolean; emptyDirs: boolean };
  /** Where the files are, for a store that keeps them in a folder of the user's (else none) */
  folder?: FilesFolder;
  /** Encrypt (to: a key) or decrypt (to: null) what it keeps; a store that keeps nothing under the data key has none */
  reseal?(from: DataKey | null, to: DataKey | null, onProgress?: (done: number, total: number) => void): Promise<void>;
}
