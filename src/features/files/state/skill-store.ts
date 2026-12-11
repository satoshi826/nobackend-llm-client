// The skills as a store of the filesystem (/skills): each skill a folder at the top, named as the skill, with its
// SKILL.md and its files in it, over the skills' folders the skills feature gives (SkillFolders). The skills keep their
// own shape (a skill and its files by path), so a node's id is made from its path ('skill:<name>/<path>', a folder's
// with a closing '/'), the same in every listing until the file is renamed, and a folder is there only while a file is
// in it. A change is made through SkillFolders, which checks a skill as the Skills settings do; one at a time, so a
// commit stops at the first that fails.
import { baseName, folderOf } from '../../../lib/paths';
import type { Node, NodeId } from '../../../lib/vfs/types';
import { takenOut, type Store } from '../../../lib/vfs/store';
import type { SkillFolders } from '../tools';

const PREFIX = 'skill:';
/** The id of a skill's file or folder ('x', 'a/b.md' → 'skill:x/a/b.md'; a folder's path ends in '/') */
export const skillNodeId = (skill: string, inner: string): NodeId => `${PREFIX}${skill}/${inner}`;
/** A skill's file or folder by its id: the skill and the path inside its folder */
function placeOf(id: NodeId): { skill: string; inner: string } {
  const rest = id.slice(PREFIX.length);
  const i = rest.indexOf('/');
  return { skill: rest.slice(0, i), inner: rest.slice(i + 1) };
}

export function skillStore(f: SkillFolders): Store {
  return {
    async list() {
      const nodes = new Map<NodeId, Node>();
      for (const s of f.list()) {
        const at = s.updatedAt;
        const dir = (inner: string): NodeId => {
          const id = skillNodeId(s.name, inner);
          if (!nodes.has(id)) {
            const up = folderOf(inner.slice(0, -1));
            nodes.set(id, { id, parent: inner ? dir(up) : null, name: inner ? baseName(inner.slice(0, -1)) : s.name, kind: 'dir', createdAt: at, updatedAt: at, attrs: {} });
          }
          return id;
        };
        dir('');
        for (const file of f.files(s.name)) {
          const id = skillNodeId(s.name, file.path);
          nodes.set(id, { id, parent: dir(folderOf(file.path)), name: baseName(file.path), kind: 'file', createdAt: at, updatedAt: at, attrs: {}, mime: file.mime, bytes: file.bytes, current: { at, by: 'user' } });
        }
      }
      return [...nodes.values()];
    },
    async read(id, slot) {
      const { skill, inner } = placeOf(id);
      return slot === 'current' ? f.read(skill, inner) : undefined;
    },
    async readTexts(ids) {
      const out = new Map<NodeId, string>();
      for (const id of ids) {
        const c = await this.read(id, 'current', '');
        out.set(id, typeof c === 'string' ? c : '');
      }
      return out;
    },
    /**
     * A put with a content writes the file at the node's place; one without is the node's new entry (a file of the
     * skill moved within it); a remove takes the files out (a folder goes with its last file), as does the trash, which
   * skills do not keep
     */
    async commit(ops) {
      for (const op of ops) {
        if (op.op !== 'put') {
          for (const id of takenOut(op)) if (!id.endsWith('/')) await f.remove(placeOf(id).skill, placeOf(id).inner);
          continue;
        }
        const n = op.node;
        if (n.kind === 'dir') continue;
        const to = placeOf(`${n.parent}${n.name}`);
        const content = op.contents?.current;
        if (content !== undefined) {
          await f.write(to.skill, to.inner, content);
          continue;
        }
        const from = placeOf(n.id);
        if (from.skill !== to.skill) throw new Error(`${n.id} moves out of its skill`);
        if (from.inner !== to.inner) await f.move(from.skill, from.inner, to.inner);
      }
    },
    watch: () => () => {},
    caps: { atomic: false, emptyDirs: false }
  };
}
