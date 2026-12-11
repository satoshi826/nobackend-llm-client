// A store in memory: nothing is written anywhere, and everything is gone when the page closes (temporary chats; later
// /tmp for one command of the shell). It keeps no trash: a file put there is removed.
import { SLOTS, takenOut, type Content, type Slot, type Store } from './store';
import type { Node, NodeId } from './types';

export function memoryStore(): Store {
  const nodes = new Map<NodeId, Node>();
  const contents = new Map<string, Content>();
  const at = (id: NodeId, slot: Slot) => `${id}:${slot}`;
  return {
    list: async () => [...nodes.values()],
    async read(id, slot, mime) {
      const c = contents.get(at(id, slot));
      return c instanceof Blob && c.type !== mime && mime ? c.slice(0, c.size, mime) : c;
    },
    async readTexts(ids) {
      const out = new Map<NodeId, string>();
      for (const id of ids) {
        const c = contents.get(at(id, 'current'));
        out.set(id, typeof c === 'string' ? c : '');
      }
      return out;
    },
    async commit(ops) {
      for (const o of ops) {
        if (o.op === 'put') {
          nodes.set(o.node.id, o.node);
          for (const slot of SLOTS) {
            const c = o.contents?.[slot];
            if (c !== undefined) contents.set(at(o.node.id, slot), c);
          }
          continue;
        }
        for (const id of takenOut(o)) {
          nodes.delete(id);
          for (const slot of SLOTS) contents.delete(at(id, slot));
        }
      }
    },
    watch: () => () => {},
    caps: { atomic: true, emptyDirs: true }
  };
}
