// A conversation's model in the shell (the bash tool). Its tree: what lib/model-path.ts lets the model see, from the
// mounts (/user/<working folder>/ of the Files tab's tree, /skills/ of the skills' store, /attachments/ the view of the
// conversation's files outside its working folder, /tmp/ memory for one run), each file with its relation to the
// conversation as ls -l and stat show it. And the changes a command line made there (lib/sandbox/shell.ts), each
// checked against lib/file-access.ts's table: all allowed, some asked (the user sees them all first), or one refused
// with the next step in the shell's commands; then sorted by the store each is made in. Pure: reads and changes nothing.
import type { ShellChange, ShellEntry } from './sandbox/shell';
import { accessNote, cellOf, type Relation } from './file-access';
import { resolveModelMove, resolveModelPath, workRelation, type PathContext, type Verdict } from './model-path';
import { TranslatedError } from './i18n';
import { t } from './messages';
import { MOUNTS } from './vfs/mounts';
import type { Tree } from './vfs/tree';
import type { FileNode, Node, NodeId } from './vfs/types';
import { SKILL_MD } from './skills/files';
import { pathKey } from './vfs/names';

/** What the conversation's model reaches, mount by mount */
export interface Reach {
  /** The Files tab's tree, and the conversation's working folder in it (null: none yet) */
  user: { tree: Tree; workDir: NodeId | null };
  /** The skills' store: each skill a folder at its top (named as the skill), with its files and folders in it */
  skills: { tree: Tree; builtin: ReadonlySet<string> };
  /** The conversation's files outside its working folder, by their names in /attachments/ (own: made or uploaded in it) */
  attachments: readonly { name: string; own: boolean; node: FileNode }[];
}

/** Where a node of the tree is: which mount, and (for one that is not a top) its relation to the conversation */
export type Place =
  | { mount: 'top' }
  | { mount: 'user'; relation?: 'work' | 'agentsMd' }
  | { mount: 'skills'; skill?: string; inner: string; relation?: 'skill' | 'skillMd' | 'builtin' }
  | { mount: 'attachments'; relation: 'own' | 'attached' };

export interface SessionTree {
  /** Every file and folder the shell reaches, '/' first, each folder before what is in it */
  entries: ShellEntry[];
  /** Where a line starts: the working folder, else /user */
  cwd: string;
  /** Folders whose contents last one run */
  scratch: string[];
  /** Each entry's place, by id */
  places: Map<string, Place>;
  /** The working folder's path in the shell ('/user/trip'), or none */
  workDir: string | null;
}

/** ls -l's owner column: a file's relation to the conversation in a word */
const OWNER: Record<Relation, string> = { work: 'work', agentsMd: 'work', own: 'chat', attached: 'other', skill: 'skill', skillMd: 'skill', builtin: 'builtin' };
/** The ids of the tops and of what only leads to the working folder, which no store keeps */
const TOP = (path: string) => `:${path}`;
const top = (path: string) => path.replace(/\/$/, '');

/** The tree a run of the shell is given */
export function sessionTree(r: Reach): SessionTree {
  const entries: ShellEntry[] = [];
  const places = new Map<string, Place>();
  const add = (e: ShellEntry, place: Place) => {
    entries.push(e);
    places.set(e.id, place);
  };
  const dir = (id: string, path: string, mode: number, owner: string, mtime = 0): ShellEntry => ({ id, path, kind: 'dir', size: 0, mtime, mode, owner });
  const file = (id: string, path: string, rel: Relation, n: { bytes: number; updatedAt: number }): ShellEntry => {
    const note = accessNote(rel);
    return { id, path, kind: 'file', size: n.bytes, mtime: n.updatedAt, mode: writable(rel) ? 0o644 : 0o444, owner: OWNER[rel], ...(note ? { note } : {}) };
  };
  const { tree: user, workDir } = r.user;
  const work = workDir !== null && user.get(workDir)?.kind === 'dir' ? workDir : null;
  add(dir(TOP('/'), '/', 0o555, 'root'), { mount: 'top' });
  add(dir(TOP('/user'), top(MOUNTS.user), work ? 0o555 : 0o755, 'root'), { mount: 'top' });
  let cwd = top(MOUNTS.user);
  if (work) {
    // The folders that lead to the working folder show only the way to it
    const chain: Node[] = [];
    for (let n = user.get(work); n; n = n.parent === null ? undefined : user.get(n.parent)) chain.unshift(n);
    for (const n of chain.slice(0, -1)) add(dir(n.id, MOUNTS.user + top(user.pathOf(n.id)), 0o555, 'root', n.updatedAt), { mount: 'user' });
    cwd = MOUNTS.user + top(user.pathOf(work));
    add(dir(work, cwd, 0o755, 'work', user.get(work)!.updatedAt), { mount: 'user', relation: 'work' });
    walk(user, work, (n, path) => {
      const relation = n.kind === 'dir' ? 'work' : workRelation(path);
      add(n.kind === 'dir' ? dir(n.id, MOUNTS.user + top(path), 0o755, 'work', n.updatedAt) : file(n.id, MOUNTS.user + path, relation, n), { mount: 'user', relation });
    });
  }
  add(dir(TOP('/skills'), top(MOUNTS.skills), 0o755, 'root'), { mount: 'top' });
  for (const s of r.skills.tree.children(null)) {
    if (s.kind !== 'dir') continue;
    const builtin = r.skills.builtin.has(s.name);
    const skill = s.name;
    add(dir(s.id, MOUNTS.skills + skill, builtin ? 0o555 : 0o755, builtin ? 'builtin' : 'skill', s.updatedAt), { mount: 'skills', skill, inner: '', relation: builtin ? 'builtin' : 'skill' });
    walk(r.skills.tree, s.id, (n, path) => {
      const inner = path.slice(skill.length + 1);
      const relation = builtin ? 'builtin' : pathKey(inner) === pathKey(SKILL_MD) ? 'skillMd' : 'skill';
      const at = MOUNTS.skills + path;
      add(n.kind === 'dir' ? dir(n.id, top(at), builtin ? 0o555 : 0o755, OWNER[relation], n.updatedAt) : file(n.id, at, relation, n), { mount: 'skills', skill, inner: top(inner), relation });
    });
  }
  add(dir(TOP('/attachments'), top(MOUNTS.attachments), 0o555, 'root'), { mount: 'top' });
  for (const a of r.attachments) {
    const relation = a.own ? 'own' : 'attached';
    add(file(a.node.id, MOUNTS.attachments + a.name, relation, a.node), { mount: 'attachments', relation });
  }
  add({ ...dir(TOP('/tmp'), top(MOUNTS.tmp), 0o1777, 'root') }, { mount: 'top' });
  return { entries, cwd, scratch: [top(MOUNTS.tmp)], places, workDir: work ? cwd : null };
}

/** Every node under a folder, each folder before what is in it, with its path in its tree */
function walk(tree: Tree, dir: NodeId, visit: (n: Node, path: string) => void) {
  for (const n of tree.children(dir).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    visit(n, tree.pathOf(n.id));
    if (n.kind === 'dir') walk(tree, n.id, visit);
  }
}

const writable = (rel: Relation) => ['allow', 'ask'].includes(cellOf(rel, 'write'));

/** Changes one command line may make at most: past them it is refused (the approval card lists every one) */
export const MAX_CHANGES = 1000;

/** A change to a skill's files, by the skill's name and paths inside its folder; a copy's content is the tree's file `of` */
export type SkillChange =
  | { op: 'write'; id: string; skill: string; inner: string; data: Uint8Array }
  | { op: 'copy'; id: string; skill: string; inner: string; of: string }
  | { op: 'move'; id: string; skill: string; from: string; to: string }
  | { op: 'remove'; id: string; skill: string; inner: string };

/** A command line's changes as the table took them: those to the Files tab's tree, those to skills, and whether the user is asked */
export interface Checked {
  verdict: Verdict;
  /** Changes of the Files tab's tree, by node (attachments' own files are its nodes) */
  user: ShellChange[];
  skills: SkillChange[];
  /** The folder made under /user ('trip/'), which becomes the conversation's working folder (it had none) */
  makes?: string;
}

/**
 * The changes a run made, checked against the table as the conversation's model may make them (ctx: its paths, with
 * shell: true so a refusal names commands): what each is, and whether the user is asked; else why none can be made
 */
export function checkChanges(changes: readonly ShellChange[], tree: SessionTree, ctx: PathContext): Checked | { refused: string } {
  if (changes.length > MAX_CHANGES) return { refused: inEnglish(() => t('shell.tooMany', { n: changes.length, max: MAX_CHANGES })) };
  const kinds = new Map<string, 'file' | 'dir'>(tree.entries.map((e) => [e.id, e.kind]));
  for (const c of changes) if (c.op === 'mkdir' || c.op === 'create' || c.op === 'copy') kinds.set(c.id, c.op === 'mkdir' ? 'dir' : 'file');
  // A skill whose SKILL.md this run makes takes its other files in the same run
  const made = changes.flatMap((c) => (c.op === 'create' || c.op === 'copy' ? [skillMdOf(c.path)] : [])).filter((s): s is string => !!s);
  const cx: PathContext = { ...ctx, shell: true, skills: [...ctx.skills, ...made.filter((n) => !ctx.skills.some((s) => s.name === n)).map((name) => ({ name, builtin: false }))] };
  const byPath = new Map(tree.entries.map((e) => [e.path, e]));
  const out: Checked = { verdict: 'allow', user: [], skills: [] };
  const ask = (v: Verdict) => {
    if (v === 'ask') out.verdict = 'ask';
  };
  try {
    for (const c of changes) {
      const place = tree.places.get(c.id);
      const inSkills = isUnder(c.path, MOUNTS.skills) || (c.op === 'move' && isUnder(c.from, MOUNTS.skills));
      if (c.op === 'mkdir') {
        // A skill keeps no empty folder: one is made with its first file
        if (isUnder(c.path, MOUNTS.skills)) continue;
        const w = resolveModelPath(`${c.path}/_`, cx, 'write');
        if (w.store === 'work' && w.makes) {
          if (out.makes && pathKey(out.makes) !== pathKey(w.makes)) throw new TranslatedError(() => t('shell.oneFolder', { dir: `${MOUNTS.user}${out.makes}` }));
          out.makes = w.makes;
        }
        out.user.push(c);
      } else if (c.op === 'create' || c.op === 'copy') {
        const w = resolveModelPath(c.path, cx, 'write');
        ask(w.verdict);
        if (w.store === 'skill') out.skills.push(c.op === 'create' ? { op: 'write', id: c.id, skill: w.skill, inner: w.inner, data: c.data } : { op: 'copy', id: c.id, skill: w.skill, inner: w.inner, of: c.of });
        else {
          if (w.makes) out.makes ??= w.makes;
          out.user.push(c);
        }
      } else if (c.op === 'write') {
        const w = resolveModelPath(c.path, cx, 'write');
        ask(w.verdict);
        if (w.store === 'skill') out.skills.push({ op: 'write', id: c.id, skill: w.skill, inner: w.inner, data: c.data });
        else out.user.push(c);
      } else if (c.op === 'remove') {
        if (kinds.get(c.id) === 'dir') {
          // An empty folder goes without asking: what was in it is removed by changes of its own, each checked.
          // A skill's folder is the skill itself
          if (place?.mount === 'skills' && place.skill && !place.inner) throw refusedSkill(c.path);
          if (place?.mount !== 'user' || place.relation !== 'work') throw refusedAt(c.path, cx);
          out.user.push(c);
          continue;
        }
        const w = resolveModelPath(c.path, cx, 'delete');
        ask(w.verdict);
        if (w.store === 'skill') out.skills.push({ op: 'remove', id: c.id, skill: w.skill, inner: w.inner });
        else out.user.push(c);
      } else if (kinds.get(c.id) === 'file') {
        const m = resolveModelMove(c.from, c.path, cx, false);
        ask(m.verdict);
        if (m.src.store === 'skill' && m.dest.store === 'skill') out.skills.push({ op: 'move', id: c.id, skill: m.src.skill, from: m.src.inner, to: m.dest.inner });
        else {
          if (m.dest.store === 'work' && m.dest.makes) out.makes ??= m.dest.makes;
          out.user.push(c);
        }
      } else if (inSkills) {
        // A folder of a skill: each file in it moves, within the skill
        if (place?.mount !== 'skills' || !place.skill || !place.inner) throw refusedSkill(c.from);
        for (const e of tree.entries) {
          if (e.kind !== 'file' || !e.path.startsWith(`${c.from}/`)) continue;
          const m = resolveModelMove(e.path, c.path + e.path.slice(c.from.length), cx, false);
          ask(m.verdict);
          if (m.src.store === 'skill' && m.dest.store === 'skill') out.skills.push({ op: 'move', id: e.id, skill: m.src.skill, from: m.src.inner, to: m.dest.inner });
        }
      } else {
        // A folder of the working folder, moved within it, each file in it as the table takes its own move; or the
        // working folder itself, renamed where it is
        if (place?.mount !== 'user' || place.relation !== 'work') throw refusedAt(c.from, cx);
        if (c.from === tree.workDir) {
          if (byPath.get(c.from.slice(0, c.from.lastIndexOf('/')))?.id !== c.parent) throw refusedAt(c.path, cx);
        } else {
          resolveModelPath(`${c.path}/_`, cx, 'write');
          for (const e of tree.entries) if (e.kind === 'file' && e.path.startsWith(`${c.from}/`)) ask(resolveModelMove(e.path, c.path + e.path.slice(c.from.length), cx, false).verdict);
        }
        out.user.push(c);
      }
    }
  } catch (e) {
    return { refused: e instanceof TranslatedError ? e.english : String((e as Error)?.message ?? e) };
  }
  return out;
}

const isUnder = (path: string, mount: string) => path === top(mount) || path.startsWith(mount);
/** The skill whose SKILL.md a path is ('/skills/x/SKILL.md' → 'x') */
function skillMdOf(path: string): string | undefined {
  const m = /^\/skills\/([^/]+)\/([^/]+)$/.exec(path);
  return m && pathKey(m[2]) === pathKey(SKILL_MD) ? m[1] : undefined;
}
const inEnglish = (text: () => string) => new TranslatedError(text).english;
/** Why nothing may be made or changed at a path no one's file is at (a top, or a folder leading to the working folder) */
function refusedAt(path: string, ctx: PathContext): TranslatedError {
  try {
    resolveModelPath(path === '/' ? '/x' : path, ctx, 'write');
  } catch (e) {
    if (e instanceof TranslatedError) return e;
  }
  return new TranslatedError(() => t('shell.notHere', { path }));
}
const refusedSkill = (path: string) => new TranslatedError(() => t('access.skillMd', { path }));

