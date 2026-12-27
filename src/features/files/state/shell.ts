// A conversation's shell (the bash tool's FileToolDeps.shell, and the user's own runs: workdir.ts runAsUser): the tree it
// reaches (lib/session.ts) from the mounts (the Files tab's tree, the skills' store, the view of /attachments/), a
// command line run on it in the sandbox (lib/sandbox/shell.ts) with the files it reads given as it reads them, and its
// changes checked against the table, shown on the approval card and made all at once against the versions the line read.
import * as fdb from '../../../lib/db/files';
import { catalogFile, ensureCatalog, tree as userTree, withTakenPaths } from '../../../lib/db/catalog';
import { newId } from '../../../lib/db/repo';
import type { Conversation, Origin } from '../../../lib/db/schema';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { t as tm } from '../../../lib/messages';
import { skillMdOf, type PathContext } from '../../../lib/model-path';
import { asText, baseName, contentMime, extOf, folderOf, freeFolder, isTextMime, textMimeFromName } from '../../../lib/paths';
import { runShell, type RunningTask, type ShellChange, type ShellEntry, type VideoJob } from '../../../lib/sandbox/shell';
import { stoppedText, type SandboxReach } from '../../../lib/sandbox/client';
import { checkChanges, sessionTree, type Checked, type SessionTree, type SkillChange } from '../../../lib/session';
import { StoppedPartway, takenOut, type StoreOp } from '../../../lib/vfs/store';
import { Tree } from '../../../lib/vfs/tree';
import { VfsError, type FileNode, type NodeId } from '../../../lib/vfs/types';
import { messageOf } from '../../../lib/parse';
import { conversations, updateConversation } from '../../../state/conversations';
import type { FileEntry } from '../../../lib/db/catalog';
import type { FileUses, OutsideFiles, PlannedChange, ShellCall, ShellOptions, SkillFolders } from '../tools';
import { attachmentsView } from './attachments';
import { followLine } from './running-lines';
import { skillNodeId, skillStore } from './skill-store';
import { changeOf, textPlan } from '../tools/context';
import { scaled } from '../../../lib/tools/caps';

/** What the shell keeps of a line's output for the model, for a large context (lib/tools/caps.ts): the start of stdout, the end of stderr (bytes) */
const STDOUT = 8000;
const STDERR = 2000;
const BUFFER = 50 * 1024 * 1024;

export interface ShellDeps {
  /** The conversation the line runs for (what it makes is made in it); none for a file's run in the Files tab */
  convId?: string;
  /** The folder of the Files tab the line starts in and reaches (a conversation's working folder); null: none */
  workDir(): NodeId | null;
  /** Whose changes they are: a model's line, or the user's own run */
  by: 'model' | 'user';
  attachments(): OutsideFiles;
  skills: SkillFolders;
  /** The model's paths now, as file tools resolve them */
  paths(): PathContext;
  usesOf(f: FileEntry): Promise<FileUses>;
  /** A model read this file's current text (it may then write over a change another program made) */
  read(f: FileEntry): void;
  /** Refused when another program changed this file since a model last read it */
  checkRead(f: FileEntry): void;
  /** These files were deleted: what still names them lets go of them */
  deleted(files: FileEntry[]): Promise<void>;
  /** The share of the full output caps the model's results get (lib/tools/caps.ts) */
  scale: number;
  /** The conversation's tasks its model started, as a line of it lists, starts and stops them (start and stop: what to say of it); none for the user's own run */
  tasks?: { running(): RunningTask[]; start(job: VideoJob, callId: string): Promise<string>; stop(n: number): Promise<string> };
  /** What a line whose code runs reaches (Settings → Running code), as it is when it runs */
  reach(): SandboxReach;
}

const dec = new TextDecoder();
const bytesOf = async (c: Uint8Array | string | Blob | null | undefined): Promise<Uint8Array> => {
  if (c === null || c === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  return typeof c === 'string' ? new TextEncoder().encode(c) : c instanceof Uint8Array ? c : new Uint8Array(await c.arrayBuffer());
};

export function shellOf(d: ShellDeps) {
  const limits = { stdout: scaled(STDOUT, d.scale, 800), stderr: scaled(STDERR, d.scale, 400), buffer: BUFFER };
  const conv = (): Conversation | undefined => conversations.value.find((c) => c.id === d.convId);
  return async function shell(line: string, { missing, code, shown, languages, curl, sees, signal, toolCallId, limitMs }: ShellOptions): Promise<ShellCall> {
    await ensureCatalog();
    const store = skillStore(d.skills);
    const skills = new Tree();
    skills.put(await store.list());
    const outside = d.attachments();
    const own = new Set(outside.files.filter((a) => a.own).map((a) => a.file.id));
    const st = sessionTree({
      user: { tree: userTree, workDir: d.workDir() },
      skills: { tree: skills, builtin: new Set(d.skills.list().flatMap((s) => (s.builtin ? [s.name] : []))) },
      attachments: attachmentsView(outside)
        .entries()
        .flatMap((e) => {
          const node = userTree.get(e.target);
          return node?.kind === 'file' ? [{ name: e.name, own: own.has(e.target), node }] : [];
        })
    });
    const entry = new Map(st.entries.map((e) => [e.id, e]));
    const inSkills = (id: string) => st.places.get(id)?.mount === 'skills';
    /** The current content of a file of the tree */
    const content = async (id: string): Promise<string | Blob | undefined> => (inSkills(id) ? store.read(id, 'current', '') : ((await fdb.readBytes(id)) ?? undefined));
    /** Its bytes: a text's encoded from the text as kept (made into bytes once, not through a Blob) */
    const bytes = async (id: string): Promise<Uint8Array> => bytesOf(inSkills(id) ? await store.read(id, 'current', '') : await fdb.readStored(id));
    const served = new Map<string, Uint8Array>();
    const running = toolCallId === undefined ? undefined : followLine(toolCallId);
    const r = await runShell(
      { line, cwd: st.cwd, env: { HOME: st.cwd, USER: 'user', PATH: '/bin' }, tty: true, tree: st.entries, scratch: st.scratch, missing, limits, code, ...(shown ? { shown } : {}), languages, curl, sees, ...(d.tasks ? { tasks: d.tasks.running() } : {}) },
      {
        async read(e: ShellEntry) {
          const f = catalogFile(e.id);
          if (f && fdb.tooLargeToOpen(f)) throw Object.assign(new Error(`File too large (${formatNumber(fdb.MAX_FILE_BYTES / 1024 / 1024)} MB at most)`), { code: 'EFBIG' });
          const data = await bytes(e.id);
          served.set(e.id, data);
          return data;
        },
        signal,
        reach: code === 'run' ? d.reach() : undefined,
        printed: running?.printed,
        conversationId: d.convId,
        limitMs
      }
    ).finally(() => running?.end());
    // What it read of files from outside the conversation makes its output data
    const outsideRead = r.read.flatMap((id) => {
      const e = entry.get(id);
      const kind = catalogFile(id)?.origin.kind;
      return e && kind && kind !== 'made' ? [e.path] : [];
    });
    const base = { code: r.code, stdout: r.stdout, stderr: r.stderr, cut: r.cut, outside: outsideRead, scripts: r.scripts, ...(r.reachesWeb ? { reachesWeb: true as const } : {}), ...(r.blocked ? { blocked: r.blocked } : {}), verdict: 'allow' as const, plans: [], apply: async () => ({ said: '', files: [] }) };
    if (r.error) return { ...base, stopped: r.error };
    // Cut off: what it changed until then is made as a whole line's changes are
    const stopped = r.stopped ? { stopped: stoppedText(r.stopped, r.limitMs, !!(r.stdout || r.stderr)), ...(r.stopped === 'time' ? { overMs: r.limitMs } : {}) } : {};
    if (r.stopped && !r.changes.length) return { ...base, ...stopped };
    const checked = checkChanges(r.changes, st, d.paths());
    if ('refused' in checked) return { ...base, ...stopped, refused: checked.refused };
    const before = async (id: string) => served.get(id) ?? bytes(id);
    return {
      ...base,
      ...stopped,
      verdict: checked.verdict,
      plans: await plansOf(r.changes, entryIn(entry), before, d.usesOf),
      ...(r.starts.length ? { startsTasks: true as const } : {}),
      async apply(callId) {
        const made = await apply(checked, st, { served, before, content, store }, d, conv());
        if (made.partway) return made;
        const said = [made.said];
        for (const n of r.stops) said.push((await d.tasks?.stop(n)) ?? '');
        if (callId) for (const job of r.starts) said.push((await d.tasks?.start(job, callId)) ?? '');
        return { ...made, said: said.filter(Boolean).join('\n') };
      }
    };
  };
}

/** A lookup of the tree the line ran on, for the ids its changes name, which are all in it */
const entryIn = (entries: Map<string, ShellEntry>) => (id: string): ShellEntry => {
  const e = entries.get(id);
  if (!e) throw new Error(`No ${id} in the tree the line ran on`);
  return e;
};

/** The approval card's view of each change (a folder made or removed shows no row: what is in it does) */
async function plansOf(changes: ShellChange[], entry: (id: string) => ShellEntry, before: (id: string) => Promise<Uint8Array>, usesOf: ShellDeps['usesOf']): Promise<PlannedChange[]> {
  const out: PlannedChange[] = [];
  const deletes: Extract<PlannedChange, { kind: 'delete' }>[] = [];
  const textOf = (id: string) => async () => dec.decode(await before(id));
  const isText = (path: string) => isTextMime(textMimeFromName(path));
  for (const c of changes) {
    if (c.op === 'mkdir') continue;
    if (c.op === 'create' || c.op === 'write') {
      const after = asText(c.data);
      const was = c.op === 'write' ? await before(c.id) : null;
      const old = was && (asText(was) ?? `[${was.length} bytes]`);
      out.push(after === undefined ? { kind: 'text', path: c.path, before: old, after: `[${c.data.length} bytes]`, bytes: c.data.length } : planText(c.path, old, after));
    } else if (c.op === 'copy') {
      const of = entry(c.of);
      out.push({ kind: 'copy', from: of.path, to: c.path, bytes: of.size, replaces: false, ...(isText(of.path) ? { text: textOf(c.of) } : {}) });
    } else if (c.op === 'move') {
      const e = entry(c.id);
      out.push({ kind: 'move', from: c.from, to: c.path, bytes: e.size, replaces: false, ...(e.kind === 'file' && isText(e.path) ? { text: textOf(c.id) } : {}) });
    } else {
      const e = entry(c.id);
      if (e.kind === 'dir') continue;
      const f = catalogFile(c.id);
      deletes.push({ kind: 'delete', path: c.path, bytes: e.size, ...(isText(e.path) ? { text: textOf(c.id) } : {}), ...(f ? { uses: await usesOf(f) } : {}) });
    }
  }
  // Deletes last, in the order of their paths (the line gives what is in a folder before the folder)
  return [...out, ...deletes.sort((a, b) => (a.path < b.path ? -1 : 1))];
}

/** A text's planned new content; a skill's SKILL.md shown by its fields too, unless it would not make the skill (then saving it fails) */
function planText(path: string, before: string | null, after: string): PlannedChange {
  try {
    return textPlan(path, before, after, skillMdOf(path));
  } catch {
    return textPlan(path, before, after);
  }
}

interface Got {
  served: Map<string, Uint8Array>;
  before(id: string): Promise<Uint8Array>;
  content(id: string): Promise<string | Blob | undefined>;
  store: ReturnType<typeof skillStore>;
}

/** Bytes a Blob takes: the same bytes, copied only when they are over shared memory */
const ownBuffer = (b: Uint8Array): Uint8Array<ArrayBuffer> => (b.buffer instanceof ArrayBuffer ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : b.slice());

/**
 * A content as a store keeps it at a name, as on a disk: what its bytes and the name say it is (lib/paths.ts
 * contentMime), a text as text and anything else as bytes of that type
 */
async function contentFor(name: string, data: Uint8Array | string | Blob): Promise<{ data: string | Blob; mime: string }> {
  const bytes = await bytesOf(data);
  const mime = contentMime(name, bytes);
  // A text type is given only to bytes that read as text
  const text = !isTextMime(mime) ? undefined : typeof data === 'string' ? data : asText(bytes);
  if (text !== undefined) return { data: text, mime };
  return { data: data instanceof Blob ? data.slice(0, data.size, mime) : new Blob([ownBuffer(bytes)], { type: mime }), mime };
}

/** What a line made, counted for the line said to the model */
type Counts = Record<'made' | 'written' | 'moved' | 'removed' | 'folders', number>;

/**
 * Make a line's changes: refused, with nothing made, when a file it read or changes changed since (the line runs
 * again), or when a file another program changed is written over unread. The disk of a folder of the user's may still
 * stop them partway: those made then stay, and are named
 */
async function apply(checked: Checked, st: SessionTree, got: Got, d: ShellDeps, conv: Conversation | undefined): ReturnType<ShellCall['apply']> {
  const entry = new Map(st.entries.map((e) => [e.id, e]));
  /** The version of each node of the Files tab the line read or changes, by its time when the line ran */
  const expect = new Map<NodeId, number>();
  const expects = (id: string) => {
    const e = entry.get(id);
    if (e && !id.startsWith(':') && st.places.get(id)?.mount !== 'skills' && st.places.get(id)?.mount !== 'top') expect.set(id, e.mtime);
  };
  for (const id of got.served.keys()) expects(id);
  const made = new Map<string, NodeId>();
  /** A node's id in the Files tab: the line's new nodes ('+…') get new ones */
  const idOf = (id: string): NodeId => {
    if (!id.startsWith('+')) return id;
    let n = made.get(id);
    if (!n) made.set(id, (n = newId()));
    return n;
  };
  /** A parent's: null for the top of /user */
  const parentOf = (id: string): NodeId | null => (id === `:${'/user'}` ? null : idOf(id));
  /** A file's content to copy, and where it came from (a copy keeps an upload's or a fetch's origin) */
  const source = async (id: string): Promise<{ data: string | Blob; origin: Origin }> => {
    const c = await got.content(id);
    if (c === undefined) throw new VfsError('EAGAIN', entry.get(id)?.path ?? id);
    return { data: c, origin: catalogFile(id)?.origin ?? { kind: 'made' } };
  };
  /** Where a content the line gave a file came from: the web, or a file from outside it read, held as it was; else made here */
  const originOf = (c: { data: Uint8Array; url?: string }): Origin => {
    if (c.url !== undefined) return { kind: 'web', url: c.url };
    for (const [id, data] of got.served) {
      const origin = catalogFile(id)?.origin;
      if (origin && origin.kind !== 'made' && data.length && data.length === c.data.length && data.every((x, i) => x === c.data[i])) return origin;
    }
    return { kind: 'made' };
  };
  let changes: fdb.NodeChange[] = [];
  let deleted: FileEntry[] = [];
  let workDir: NodeId | undefined;
  const counts: Counts = { made: 0, written: 0, moved: 0, removed: 0, folders: 0 };
  for (const c of checked.user) {
    if (c.op === 'mkdir') {
      const parent = parentOf(c.parent);
      let name = c.name;
      // The conversation's working folder: named as the model named it, numbered when the Files tab has one so named
      if (parent === null) name = (await withTakenPaths(async (space) => freeFolder(`${name}/`, space))).slice(0, -1);
      const id = idOf(c.id);
      if (parent === null) workDir = id;
      changes.push({ op: 'mkdir', id, parent, name });
      counts.folders++;
    } else if (c.op === 'create') {
      const { data, mime } = await contentFor(c.name, c.data);
      changes.push({ op: 'create', id: idOf(c.id), parent: parentOf(c.parent), name: c.name, data, mime, origin: originOf(c), conversationId: d.convId });
      counts.made++;
    } else if (c.op === 'copy') {
      expects(c.of);
      const s = await source(c.of);
      const { data, mime } = await contentFor(c.name, s.data);
      changes.push({ op: 'create', id: idOf(c.id), parent: parentOf(c.parent), name: c.name, data, mime, origin: s.origin, conversationId: d.convId });
      counts.made++;
    } else if (c.op === 'write') {
      expects(c.id);
      const f = catalogFile(c.id);
      if (!f) throw changed(entry.get(c.id)?.path ?? c.path);
      // Over a change another program made, only after the model read it (this line reading it counts)
      if (!got.served.has(c.id)) d.checkRead(f);
      const { data, mime } = await contentFor(c.path, c.data);
      changes.push({ op: 'write', id: c.id, data, mime, origin: originOf(c) });
      counts.written++;
    } else if (c.op === 'move') {
      expects(c.id);
      // A file of bytes under a name of another extension is what its bytes and that name say: of another type, or a
      // text (a text's type is its name's: lib/db/files.ts)
      const f = catalogFile(c.id);
      const as = f && f.kind !== 'text' && extOf(f.path) !== extOf(c.name) ? await contentFor(c.name, await bytesOf(await got.content(c.id))) : undefined;
      changes.push({ op: 'move', id: c.id, parent: parentOf(c.parent), name: c.name, ...(as && typeof as.data !== 'string' ? { mime: as.mime } : {}) });
      if (typeof as?.data === 'string') changes.push({ op: 'write', id: c.id, data: as.data, mime: as.mime });
      counts.moved++;
    } else {
      expects(c.id);
      changes.push({ op: 'remove', id: c.id });
      const f = catalogFile(c.id);
      if (f) deleted.push(f);
      if (entry.get(c.id)?.kind === 'file') counts.removed++;
    }
  }
  const skillOps = await skillOpsOf(checked, source, counts);
  // Checked here first too: the skills' store makes its changes one by one, before the Files tab's all at once
  for (const [id, at] of expect) if (userTree.get(id)?.updatedAt !== at) throw changed(entry.get(id)?.path ?? id);
  let partway: Error | undefined;
  let skillsMade = false;
  try {
    if (skillOps.length) await got.store.commit(skillOps);
    skillsMade = skillOps.length > 0;
    if (changes.length) await fdb.changeFiles(changes, { by: d.by, expect, temporary: !!conv?.temporary });
  } catch (e) {
    const why = refusalOf(e instanceof StoppedPartway ? e.cause : e);
    if (!(e instanceof StoppedPartway) && !skillsMade) throw why;
    partway = why;
    const made = new Set(e instanceof StoppedPartway ? e.made.flatMap((op) => (op.op === 'put' ? [op.node.id] : takenOut(op))) : []);
    changes = changes.filter((c) => made.has(c.id));
    deleted = deleted.filter((f) => made.has(f.id));
  }
  if (workDir && conv && !conv.workDirId && userTree.get(workDir)) await updateConversation({ workDirId: workDir }, conv.id);
  if (deleted.length) await d.deleted(deleted);
  for (const id of got.served.keys()) {
    const f = catalogFile(id);
    if (f) d.read(f);
  }
  const written = new Set(changes.flatMap((c) => (c.op === 'create' || c.op === 'write' ? [c.id] : [])));
  const files = [...written].flatMap((id) => catalogFile(id) ?? []).map(changeOf);
  return partway ? { said: named(changes, deleted, skillsMade ? checked.skills : [], entry), files, partway } : { said: said(counts), files };
}

/** Why the filesystem or a store refused, in words */
function refusalOf(e: unknown): Error {
  if (!(e instanceof VfsError)) return e instanceof Error ? e : new Error(messageOf(e));
  return e.code === 'EAGAIN' ? changed(`/user/${e.subject}`) : new TranslatedError(() => tm('shell.notHere', { path: `/user/${e.subject}` }));
}

/** The changes of a line stopped partway that were made, each named with where it is now, in a line for the model */
function named(changes: readonly fdb.NodeChange[], deleted: readonly FileEntry[], skills: readonly SkillChange[], entry: ReadonlyMap<string, ShellEntry>): string {
  const now = [...new Set(changes.flatMap((c) => (c.op === 'mkdir' || c.op === 'remove' ? [] : [c.id])))].map((id) => {
    const was = entry.get(id);
    const path = `/user/${userTree.pathOf(id)}`;
    // A new content is newer than the file the line read
    const what = !was ? ['made'] : [...(path === was.path ? [] : [`moved from ${was.path}`]), ...(userTree.get(id)?.updatedAt === was.mtime ? [] : ['changed'])];
    return `${path} (${what.join(', ')})`;
  });
  return [
    ...now,
    ...deleted.map((f) => `/user/${f.path} (deleted: the user can take it back from the trash)`),
    ...skills.map((c) => (c.op === 'move' ? `/skills/${c.skill}/${c.to} (moved from /skills/${c.skill}/${c.from})` : `/skills/${c.skill}/${c.inner} (${c.op === 'remove' ? 'deleted' : 'made or changed'})`))
  ].join('; ');
}

const changed = (path: string) => new TranslatedError(() => tm('shell.changedMeanwhile', { path }));

/** The skills' changes as the skills' store takes them, by the ids it gives (skill-store.ts) */
async function skillOpsOf(checked: Checked, source: (id: string) => Promise<{ data: string | Blob }>, counts: Counts): Promise<StoreOp[]> {
  const ops: StoreOp[] = [];
  const at = (skill: string, inner: string, id = skillNodeId(skill, inner)): FileNode => ({
    id,
    parent: skillNodeId(skill, folderOf(inner)),
    name: baseName(inner),
    kind: 'file',
    createdAt: 0,
    updatedAt: 0,
    attrs: {},
    mime: textMimeFromName(inner),
    bytes: 0,
    current: { at: 0, by: 'model' }
  });
  for (const c of checked.skills) {
    if (c.op === 'remove') {
      ops.push({ op: 'remove', ids: [skillNodeId(c.skill, c.inner)] });
      counts.removed++;
    } else if (c.op === 'move') {
      ops.push({ op: 'put', node: at(c.skill, c.to, skillNodeId(c.skill, c.from)) });
      counts.moved++;
    } else {
      const raw = c.op === 'copy' ? (await source(c.of)).data : c.data;
      const { data } = await contentFor(c.inner, raw);
      ops.push({ op: 'put', node: at(c.skill, c.inner), contents: { current: data } });
      counts.made++;
    }
  }
  return ops;
}

/** What a line made, in a line for the model; a move says once what it means for pages */
function said(n: Counts): string {
  const parts = [
    n.folders && `${n.folders} folder${n.folders > 1 ? 's' : ''} made`,
    n.made && `${n.made} file${n.made > 1 ? 's' : ''} made`,
    n.written && `${n.written} changed`,
    n.moved && `${n.moved} moved or renamed`,
    n.removed && `${n.removed} deleted`
  ].filter(Boolean);
  if (!parts.length) return '';
  return `[saved: ${parts.join(', ')}${n.moved ? '. Pages that refer to what moved by its old path need editing' : ''}]`;
}

