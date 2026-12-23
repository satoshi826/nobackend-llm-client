// Where a tree's nodes and their contents are kept: one store per mount (mounts.ts). The browser's database, a folder
// on disk (the desktop app's Files folder, or one the user picked in the browser) and memory are stores; the filesystem above them is the same for each.
import { messageOf } from '../parse';
import type { FileNode, Node, NodeId } from './types';

/** A file's contents: the current one, an image's or a video's thumbnail (the versions before are kept apart: versions.ts) */
export const SLOTS = ['current', 'thumb'] as const;
export type Slot = (typeof SLOTS)[number];
/** A content: a text, or bytes */
export type Content = string | Blob;
export type Contents = Partial<Record<Slot, Content>>;

/** A file put in the trash: its node as it was, its path then (from the top of its store), and when */
export interface Trashed {
  node: FileNode;
  path: string;
  at: number;
}

/**
 * One change to a store: a node new or changed (its record, its entry, or its contents: the slots given), nodes
 * removed with their contents, or files put in the trash (out of the tree, their contents kept; a store without one
 * removes them)
 */
export type StoreOp = { op: 'put'; node: Node; contents?: Contents } | { op: 'remove'; ids: NodeId[] } | { op: 'trash'; files: Trashed[] };

/** The nodes an op takes out of the tree (none for a put) */
export const takenOut = (op: StoreOp): NodeId[] => (op.op === 'remove' ? op.ids : op.op === 'trash' ? op.files.map((f) => f.node.id) : []);

/**
 * A commit stopped partway, in a store that makes its ops one after another (caps.atomic false): why (cause), and what
 * was made until then, which stays
 */
export class StoppedPartway extends Error {
  readonly made: StoreOp[];
  constructor(cause: unknown, made: StoreOp[]) {
    super(messageOf(cause), { cause });
    this.made = made;
  }
}

/** Nodes changed outside the app: added or changed (whole, as list gives them), and removed */
export interface OutsideChange {
  put: Node[];
  removed: NodeId[];
}

/** A folder the user opens outside the app, where a store keeps the files (the desktop app's Files folder, or one picked in the browser) */
export interface FilesFolder {
  /** Where it is, as the user knows it ('~/Documents/nobackend-llm-client'; in the browser, its name) */
  location(): Promise<string>;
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
 *   else its ops are made one after another, in an order in which none is in another's way, and the first that fails
 *   stops it: what was made until then stays, and is thrown with why (StoppedPartway), unless nothing was.
 * - The thumbnail belongs to the content it was made of: when the content changes outside the app, it is dropped (and
 *   the node's previous stamp: the version it replaced was not kept).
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
}
