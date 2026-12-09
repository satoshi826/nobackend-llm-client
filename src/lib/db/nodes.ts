// A file of /user as the app's functions give it (a record with its path) and as it is kept (a node: an entry and
// attributes). Pure functions.
import type { FileRecord } from './schema';
import type { FileNode, NodeId } from '../vfs/types';

/** A file's node as its record, at its path */
export function recordOfNode(n: FileNode, path: string): FileRecord {
  const { origin = { kind: 'made' }, conversationId, messageId, thumbOf } = n.attrs;
  return {
    id: n.id,
    path,
    mime: n.mime,
    origin,
    ...(conversationId ? { conversationId } : {}),
    ...(messageId ? { messageId } : {}),
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    bytes: n.bytes,
    current: n.current,
    ...(n.previous ? { previous: n.previous } : {}),
    ...(n.preview !== undefined ? { preview: n.preview } : {}),
    ...(thumbOf !== undefined ? { thumbOf } : {})
  };
}

/** A record as the node it is kept as, in folder `parent` under `name` */
export function nodeOf(r: FileRecord, parent: NodeId | null, name: string): FileNode {
  return {
    id: r.id,
    parent,
    name,
    kind: 'file',
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    attrs: {
      origin: r.origin,
      ...(r.conversationId ? { conversationId: r.conversationId } : {}),
      ...(r.messageId ? { messageId: r.messageId } : {}),
      ...(r.thumbOf !== undefined ? { thumbOf: r.thumbOf } : {})
    },
    mime: r.mime,
    bytes: r.bytes,
    current: r.current,
    ...(r.previous ? { previous: r.previous } : {}),
    ...(r.preview !== undefined ? { preview: r.preview } : {})
  };
}
