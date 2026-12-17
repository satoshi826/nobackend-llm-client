// The filesystem's nodes: every file and folder is a node with an id that stays through renames, moves and changes of
// content, and one entry: the folder it is in (parent) and its name there. Paths are not stored; they are worked out
// from the entries (tree.ts). A content is kept apart from its node, by node id and slot (store.ts), and each version
// of it apart again (versions.ts).

export type NodeId = string;

/** Who saved a version: a model, the user (editing, or a page of theirs saving its data), an upload or a fetch, or something outside the app */
export type SavedBy = 'model' | 'user' | 'upload' | 'outside';

/** When and by whom a version was saved */
export interface Stamp {
  /** When; also the version's name among its file's (no two of a file's versions share one) */
  at: number;
  by: SavedBy;
}

/** What a client keeps about a node beside what the filesystem knows: added by declaration merging (`declare module`) */
// oxlint-disable-next-line typescript/no-empty-object-type -- filled by the clients that keep attributes
export interface NodeAttrs {}

interface NodeBase {
  id: NodeId;
  /** The folder it is in; null: the top of its store */
  parent: NodeId | null;
  /** Its name in that folder (NFC, its case kept; names compare with case folded: names.ts) */
  name: string;
  createdAt: number;
  updatedAt: number;
  attrs: NodeAttrs;
}

export interface DirNode extends NodeBase {
  kind: 'dir';
}

export interface FileNode extends NodeBase {
  kind: 'file';
  /** Its type; whether it is text is told by the type alone */
  mime: string;
  /** The current content's size in bytes (a text's in UTF-8) */
  bytes: number;
  current: Stamp;
  /** The version before the current one, kept for undo (versions.ts) */
  previous?: Stamp;
  /** Text only: the current text's first characters, for lists and name search */
  preview?: string;
}

export type Node = DirNode | FileNode;

/**
 * What changed: nodes new or changed (their content or their entry; held: those of them kept in memory only), nodes
 * removed, or everything (forgotten, to be loaded again)
 */
export type VfsEvent = { kind: 'put'; nodes: Node[]; held: NodeId[] } | { kind: 'removed'; ids: NodeId[] } | { kind: 'reset' };

/** Why the filesystem refused: POSIX names, put into words by its clients (a worker passes on the code and subject) */
/** EAGAIN: a node changed after it was read, so nothing was made */
export type VfsCode = 'ENOENT' | 'EEXIST' | 'ENOTDIR' | 'EISDIR' | 'ENOTEMPTY' | 'EINVAL' | 'EROFS' | 'EAGAIN';

export class VfsError extends Error {
  readonly code: VfsCode;
  readonly subject: string;
  constructor(code: VfsCode, subject: string) {
    super(`${code}: ${subject}`);
    this.code = code;
    this.subject = subject;
  }
}
