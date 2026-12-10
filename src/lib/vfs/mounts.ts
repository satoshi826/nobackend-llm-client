// The mount table: which store keeps a path. One tree for everything a path names: /user the Files tab's store,
// /skills the skills' store, /attachments a view of a conversation's files kept elsewhere, /tmp memory for one
// command of the shell. What a model may see of it is lib/model-path.ts's; this decides only where a path is kept.
import type { Store } from './store';
import type { NodeId } from './types';

/** The mounts, by name: where each is in the tree */
export const MOUNTS = { user: '/user/', skills: '/skills/', attachments: '/attachments/', tmp: '/tmp/' } as const;
export type MountName = keyof typeof MOUNTS;
const isMountName = (s: string): s is MountName => Object.hasOwn(MOUNTS, s);

/** Names that point to nodes of other mounts (it keeps no node of its own) */
export interface View {
  entries(): readonly { name: string; target: NodeId }[];
}

export interface Mount {
  /** Where it is in the tree */
  at: string;
  /** What keeps its nodes; a view keeps none */
  source: { store: Store } | { view: View };
  /** What the mount itself allows, before any rule of its client: 'ro' refuses every change (EROFS) */
  mode: 'rw' | 'ro';
}

/**
 * The mount a path's parts are under ('/user/a/b.md' → user, ['a', 'b.md']), compared as names are (case folded);
 * undefined for a path under none (the top itself, or another name)
 */
export function mountOf(parts: readonly string[]): { mount: MountName; inner: string[] } | undefined {
  const [top = '', ...inner] = parts;
  const mount = top.toLowerCase();
  return isMountName(mount) ? { mount, inner } : undefined;
}

/** The table: the Files tab's store at /user, the skills' at /skills, a conversation's view at /attachments (read-only), memory at /tmp */
export function mountTable(o: { user: Store; skills: Store; attachments: View; tmp: Store }): Record<MountName, Mount> {
  return {
    user: { at: MOUNTS.user, source: { store: o.user }, mode: 'rw' },
    skills: { at: MOUNTS.skills, source: { store: o.skills }, mode: 'rw' },
    attachments: { at: MOUNTS.attachments, source: { view: o.attachments }, mode: 'ro' },
    tmp: { at: MOUNTS.tmp, source: { store: o.tmp }, mode: 'rw' }
  };
}
