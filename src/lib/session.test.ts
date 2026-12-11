// The shell's tree as a conversation's model reaches it, with each file's relation, and a command line's changes
// checked against the table: allowed, asked, or refused with the next step in the shell's commands.
import { describe, expect, it } from 'vitest';
import { checkChanges, MAX_CHANGES, sessionTree, type Reach } from './session';
import type { ShellChange } from './sandbox/shell';
import { Tree } from './vfs/tree';
import type { DirNode, FileNode, Node } from './vfs/types';
import type { PathContext } from './model-path';

const dir = (id: string, name: string, parent: string | null = null): DirNode => ({ id, parent, name, kind: 'dir', createdAt: 1, updatedAt: 1, attrs: {} });
const file = (id: string, name: string, parent: string | null = null): FileNode => ({ id, parent, name, kind: 'file', createdAt: 1, updatedAt: 5, attrs: {}, mime: 'text/plain', bytes: 3, current: { at: 5, by: 'model' } });
const treeOf = (nodes: Node[]) => {
  const t = new Tree();
  t.put(nodes);
  return t;
};

/** A working folder trip/ (a.md, img/), another folder, a user skill and a built-in one, an own and an attached file */
function reach(workDir: string | null = 'w'): Reach {
  return {
    user: { tree: treeOf([dir('w', 'trip'), file('a', 'a.md', 'w'), dir('img', 'img', 'w'), dir('o', 'other'), file('x', 'x.md', 'o'), file('p', 'photo.png'), file('s', 'spec.pdf', 'o')]), workDir },
    skills: { tree: treeOf([dir('k', 'brand'), file('k1', 'SKILL.md', 'k'), dir('kd', 'assets', 'k'), file('k2', 'logo.svg', 'kd'), dir('b', 'skill-creator'), file('b1', 'SKILL.md', 'b')]), builtin: new Set(['skill-creator']) },
    attachments: [
      { name: 'photo.png', own: true, node: file('p', 'photo.png') },
      { name: 'spec.pdf', own: false, node: file('s', 'spec.pdf', 'o') }
    ]
  };
}
const ctx = (workDir = 'trip/'): PathContext => ({
  workDir,
  skills: [
    { name: 'brand', builtin: false },
    { name: 'skill-creator', builtin: true }
  ],
  attachments: [
    { id: 'p', name: 'photo.png', own: true },
    { id: 's', name: 'spec.pdf', own: false }
  ],
  moved: []
});
const data = new Uint8Array([104, 105]);

describe('the shell tree', () => {
  it('holds the working folder, the skills, /attachments and /tmp, each file with its relation as ls -l shows it', () => {
    const t = sessionTree(reach());
    expect(t.cwd).toBe('/user/trip');
    expect(t.entries.map((e) => `${e.path} ${e.owner} ${e.mode.toString(8)}${e.note ? ` (${e.note})` : ''}`)).toEqual([
      '/ root 555',
      '/user root 555',
      '/user/trip work 755',
      '/user/trip/a.md work 644',
      '/user/trip/img work 755',
      '/skills root 755',
      '/skills/brand skill 755',
      '/skills/brand/SKILL.md skill 644',
      '/skills/brand/assets skill 755',
      '/skills/brand/assets/logo.svg skill 644',
      '/skills/skill-creator builtin 555',
      '/skills/skill-creator/SKILL.md builtin 444 (read-only)',
      '/attachments root 555',
      '/attachments/photo.png chat 444 (from this chat: move it into the working folder to change it)',
      '/attachments/spec.pdf other 444 (attached from elsewhere: read-only, copy it to change it)',
      '/tmp root 1777'
    ]);
    // Never another folder of the Files tab; a file's time is when it last changed
    expect(t.entries.some((e) => e.path.includes('other'))).toBe(false);
    expect(t.entries.find((e) => e.id === 'a')?.mtime).toBe(5);
    expect(sessionTree(reach(null)).cwd).toBe('/user');
  });
});

describe('a command line’s changes', () => {
  const t = sessionTree(reach());
  const check = (changes: ShellChange[], c = ctx(), tree = t) => checkChanges(changes, tree, c);

  it('are allowed in the working folder, a folder moved or removed as one entry, an empty folder removed without asking', () => {
    expect(
      check([
        { op: 'mkdir', id: '+1', parent: 'w', name: 'drafts', path: '/user/trip/drafts' },
        { op: 'create', id: '+2', parent: '+1', name: 'b.md', path: '/user/trip/drafts/b.md', data },
        { op: 'move', id: 'img', parent: 'w', name: 'Images', path: '/user/trip/Images', from: '/user/trip/img' },
        { op: 'write', id: 'a', path: '/user/trip/a.md', data }
      ])
    ).toMatchObject({ verdict: 'allow', skills: [] });
    expect(check([{ op: 'remove', id: 'img', path: '/user/trip/img' }])).toMatchObject({ verdict: 'allow' });
  });

  it('ask for a delete (until the user lets deletes go), any change in a skill every time, and moving the conversation’s own file in from /attachments (which is allowed)', () => {
    expect(check([{ op: 'remove', id: 'a', path: '/user/trip/a.md' }])).toMatchObject({ verdict: 'askDelete' });
    expect(check([{ op: 'move', id: 'p', parent: 'w', name: 'photo.png', path: '/user/trip/photo.png', from: '/attachments/photo.png' }])).toMatchObject({ verdict: 'allow' });
    expect(check([{ op: 'remove', id: 'p', path: '/attachments/photo.png' }])).toMatchObject({ verdict: 'askDelete', user: [{ id: 'p' }] });
    // A line that also changes a skill asks every time
    expect(
      check([
        { op: 'remove', id: 'a', path: '/user/trip/a.md' },
        { op: 'copy', id: '+1', parent: 'kd', name: 'a.md', path: '/skills/brand/assets/a.md', of: 'a' }
      ])
    ).toMatchObject({ verdict: 'ask' });
    expect(check([{ op: 'create', id: '+1', parent: 'w', name: 'AGENTS.md', path: '/user/trip/AGENTS.md', data }, { op: 'remove', id: 'a', path: '/user/trip/a.md' }])).toMatchObject({ verdict: 'ask' });
    expect(check([{ op: 'copy', id: '+1', parent: 'kd', name: 'a.md', path: '/skills/brand/assets/a.md', of: 'a' }])).toMatchObject({
      verdict: 'ask',
      user: [],
      skills: [{ op: 'copy', skill: 'brand', inner: 'assets/a.md', of: 'a' }]
    });
    // A folder of a skill moves file by file, within it
    expect(check([{ op: 'move', id: 'kd', parent: 'k', name: 'img', path: '/skills/brand/img', from: '/skills/brand/assets' }])).toMatchObject({
      verdict: 'ask',
      skills: [{ op: 'move', id: 'k2', skill: 'brand', from: 'assets/logo.svg', to: 'img/logo.svg' }]
    });
  });

  it('are refused with the next step in commands: a file attached from elsewhere, the own file changed where it is, a built-in skill, outside the folder', () => {
    const refused = (changes: ShellChange[]) => {
      const r = check(changes);
      return 'refused' in r ? r.refused : undefined;
    };
    expect(refused([{ op: 'move', id: 's', parent: 'w', name: 'spec.pdf', path: '/user/trip/spec.pdf', from: '/attachments/spec.pdf' }])).toMatch(/read-only here: `cp` it into the working folder/);
    expect(refused([{ op: 'remove', id: 's', path: '/attachments/spec.pdf' }])).toMatch(/only the user can delete it, in the Files tab/);
    expect(refused([{ op: 'write', id: 'p', path: '/attachments/photo.png', data }])).toMatch(/`mv` it into the working folder \(mv, not cp/);
    expect(refused([{ op: 'write', id: 'b1', path: '/skills/skill-creator/SKILL.md', data }])).toMatch(/built-in skill/);
    expect(refused([{ op: 'remove', id: 'k1', path: '/skills/brand/SKILL.md' }])).toMatch(/Only the user renames or deletes a skill/);
    expect(refused([{ op: 'create', id: '+1', parent: ':/attachments', name: 'n.md', path: '/attachments/n.md', data }])).toMatch(/nothing new is written there/);
    expect(refused([{ op: 'mkdir', id: '+1', parent: ':/user', name: 'mine', path: '/user/mine' }])).toMatch(/outside this conversation's working folder/);
    expect(refused([{ op: 'move', id: 'a', parent: 'kd', name: 'a.md', path: '/skills/brand/assets/a.md', from: '/user/trip/a.md' }])).toMatch(/`cp` it \(then `rm` the original/);
    expect(refused(Array.from({ length: MAX_CHANGES + 1 }, (_, i) => ({ op: 'mkdir' as const, id: `+${i + 1}`, parent: 'w', name: `d${i}`, path: `/user/trip/d${i}` })))).toMatch(/Do it in parts/);
  });

  it('make the working folder when the conversation has none: one folder under /user, renamed in place later', () => {
    const none = sessionTree(reach(null));
    expect(
      check(
        [
          { op: 'mkdir', id: '+1', parent: ':/user', name: 'trip-plan', path: '/user/trip-plan' },
          { op: 'create', id: '+2', parent: '+1', name: 'a.md', path: '/user/trip-plan/a.md', data }
        ],
        ctx(''),
        none
      )
    ).toMatchObject({ verdict: 'allow', makes: 'trip-plan/' });
    expect(
      check(
        [
          { op: 'mkdir', id: '+1', parent: ':/user', name: 'a', path: '/user/a' },
          { op: 'mkdir', id: '+2', parent: ':/user', name: 'b', path: '/user/b' }
        ],
        ctx(''),
        none
      )
    ).toHaveProperty('refused', expect.stringMatching(/Only one folder can be made under \/user\//));
    expect(check([{ op: 'create', id: '+1', parent: ':/user', name: 'a.md', path: '/user/a.md', data }], ctx(''), none)).toHaveProperty('refused', expect.stringMatching(/no working folder yet/));
    // The working folder renamed where it is keeps being the conversation's; moved elsewhere it is refused
    expect(check([{ op: 'move', id: 'w', parent: ':/user', name: 'trip-blog', path: '/user/trip-blog', from: '/user/trip' }])).toMatchObject({ verdict: 'allow' });
    expect(check([{ op: 'move', id: 'w', parent: 'img', name: 'trip', path: '/user/trip/img/trip', from: '/user/trip' }])).toHaveProperty('refused');
  });
});
