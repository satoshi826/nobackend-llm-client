// The working folder: the one folder a conversation's model reads and writes, its file tools (which also reach the
// skills' folders, as the skills feature gives them, and the conversation's other files at /attachments/) and
// the shell, the user's own runs of code on that shell (a Run button), and loading the data
import * as fdb from '../../../lib/db/files';
import { allFolders, atPath, catalogFile, ensureCatalog, filesIn, folderAt, folderPath, withTakenPaths, type FileEntry, type TextEntry } from '../../../lib/db/catalog';
import { changedOutside } from '../../../lib/db/file-store';
import { attachmentsOf, fileUses, modelPathOf } from './attachments';
import { cleanFileName, cleanFolderName, extOf, extOfMime, fileMime, fitPath, folderOf, freeFolder, freePath, isInside, isTextMime, pathFree, pathKey, textMimeFromName, type PathSpace } from '../../../lib/paths';
import { newId } from '../../../lib/db/repo';
import type { Conversation, MessageRecord, Origin } from '../../../lib/db/schema';
import { conversations, newChat, pathTo, updateConversation } from '../../../state/conversations';
import { filesVersion } from '../../../state/stored';
import { computed, effect } from '@preact/signals';
import { registerDataLoader } from '../../../state/lifecycle';
import { defineFeatureSettings } from '../../../state/feature-settings';
import { booleanOf, fieldsOf, messageOf } from '../../../lib/parse';
import { registerToolProvider } from '../../../state/tool-registry';
import { filesNote, makeFileTools, NO_FOLDER_NOTE, withoutFolder, pathContext, RUN_CODE, DELETE_FILES, type OutsideFiles, type PlannedChange, type SkillFolders } from '../tools';
import type { RunPlace } from '../../../lib/sandbox/shell';
import { askSites } from './sites';
import { askUser } from '../../../state/questions';
import { sceneNotesFor } from '../../../state/scene-notes';
import { sandboxReach, takeOnce } from '../../../state/sandbox-sites';
import { attachmentPath, resolveModelPath, skillPath, userPath, workRelation } from '../../../lib/model-path';
import { checkAccess, type FileOp } from '../../../lib/file-access';
import { pickedSkills } from '../../../lib/skills/skill';
import type { ToolProviderContext } from '../../../state/tool-registry';
import { t } from '../messages';
import { callChanges } from '../changes';
import { wrote } from '../../../state/runs';
import { t as tm } from '../../../lib/messages';
import { fetchFromWeb } from '../../../state/fetch-page';
import type { Fetched } from '../../../lib/fetcher/protocol';
import { SANDBOX_REFETCH } from '../../../lib/fetcher/config';
import { codeLanguages, modelNetwork, settings } from '../../../state/settings';
import { CODE_LANGUAGES } from '../../../../sandbox/shell-protocol';
import type { SandboxReach } from '../../../lib/sandbox/client';
import { installedPython, installPython } from '../../../lib/sandbox/python';
import { catalogLoads, fileList, refreshFiles, textOf } from './lists';
import { deletedFiles } from './deleted';
import { pageOf } from './pages';
import { standInApi } from './page-api';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { showToast } from '../../../state/toast';
import { noFile, noSkillFile, notText } from '../tools/context';
import { resultScale } from '../../../lib/tools/caps';

/** Choices of how many of its latest versions each file keeps */
export const VERSION_CHOICES = [2, 3, 5, 10, 20];

/**
 * Let chat models work on the files of their working folder (the file tools), check 3D models with preview_3d, and
 * how many of its latest versions each file keeps
 */
export const fileSettings = defineFeatureSettings('files', (v) => {
  const f = fieldsOf(v);
  return { fileTools: booleanOf(f.fileTools) ?? true, preview3d: booleanOf(f.preview3d) ?? true, versions: VERSION_CHOICES.find((n) => n === f.versions) ?? fdb.VERSIONS_KEPT };
});
effect(() => fdb.keepVersions(fileSettings.value.value.versions));

/** Keep this many of each file's latest versions; fewer than before lets the older ones go now */
export async function saveVersions(n: number): Promise<void> {
  const fewer = n < fileSettings.value.value.versions;
  await fileSettings.save({ versions: n });
  if (fewer) await fdb.trimVersions();
}

/**
 * Keep what was fetched, as it is, in the conversation's working folder (so its tools can reach it): a text file as
 * text (its beginning, when it is too long), anything else as its bytes, at a free path: `to` (its path in the folder;
 * makes: the folder this makes when there is none), else the name the address gives. Throws when it cannot be saved
 */
async function saveFetched(r: Fetched, conv: Conversation, to?: { path: string; makes?: string }): Promise<FileEntry> {
  const name = to?.path ?? r.name;
  const data = new Blob([r.data]);
  const mime = await fileMime(name, data, r.mime);
  const whole = isTextMime(mime) ? await data.text() : undefined;
  const text = whole?.slice(0, fdb.MAX_FILE_CHARS);
  const base = { id: newId(), mime, origin: { kind: 'web' as const, url: r.url }, by: 'upload' as const, conversationId: conv.id };
  const file = await inWorkDir(conv.id, to?.makes ?? '', async (dir, space) => {
    const path = freePath(fitPath(cleanFileName(dir + name, text === undefined ? extOfMime(mime) : 'txt'), userPath), space);
    // Under the name the address gave too: what changes only as the user sees it is not written here, unseen
    checkAccess(workRelation(path.slice(dir.length)), 'write', userPath(path), { canAsk: false });
    if (text !== undefined) return fdb.createFile(fdb.newFile({ ...base, path, text }), text, !!conv.temporary);
    return fdb.createBytes({ ...base, path }, data, !!conv.temporary);
  });
  if (whole && whole.length > fdb.MAX_FILE_CHARS) showToast(t('import.truncated', { name: r.name, n: formatNumber(fdb.MAX_FILE_CHARS) }), 'error');
  return file;
}

/** A conversation's working folder as the screen shows it: its path ('todo-app/'), none yet, or none since it was deleted */
export type ShownWorkDir = { kind: 'folder'; path: string } | { kind: 'none' } | { kind: 'deleted' };

/**
 * A conversation's working folder for the screen, drawn again as the catalog loads and folders change; undefined while
 * the catalog, which tells its folder from a deleted one, loads
 */
export function shownWorkDir(conv: Conversation): ShownWorkDir | undefined {
  void filesVersion.value;
  if (!conv.workDirId) return { kind: 'none' };
  if (!catalogLoads.value) return undefined;
  const path = folderPath(conv.workDirId);
  return path ? { kind: 'folder', path } : { kind: 'deleted' };
}

/** The conversations that work in each folder (by its id), the most recently changed first */
const chatsByFolder = computed(() => {
  const by = new Map<string, Conversation[]>();
  for (const c of conversations.value) {
    if (!c.workDirId) continue;
    const list = by.get(c.workDirId);
    if (list) list.push(c);
    else by.set(c.workDirId, [c]);
  }
  for (const list of by.values()) list.sort((a, b) => b.updatedAt - a.updatedAt);
  return by;
});

const NO_CHATS: Conversation[] = [];

/**
 * The conversations that work in the folder at `path` ('notes/'), the most recently changed first; of the temporary
 * chats only `open`, the open conversation (the others are left behind), as the conversation chooser lists them
 */
export function chatsInFolder(path: string, open: string): Conversation[] {
  void filesVersion.value;
  void catalogLoads.value;
  const all = chatsByFolder.value.get(folderAt(path)?.id ?? '') ?? NO_CHATS;
  return all.some((c) => c.temporary && c.id !== open) ? all.filter((c) => !c.temporary || c.id === open) : all;
}

/** A folder a chat can be given: its path ('a/b/'), and when it was last used (changed, or a chat working in it was) */
export interface WorkDirChoice {
  path: string;
  used: number;
}

/** The folders a chat can be given (any of the Files tab's), the most recently used first, as the catalog loads and folders change */
export const workDirChoices = computed((): WorkDirChoice[] => {
  void filesVersion.value;
  void catalogLoads.value;
  const used = new Map<string, number>();
  for (const [id, chats] of chatsByFolder.value) {
    const path = folderPath(id);
    const [latest] = chats;
    if (path && latest) used.set(path, latest.updatedAt);
  }
  return allFolders()
    .map((f) => ({ path: f.path, used: Math.max(f.updatedAt, used.get(f.path) ?? 0) }))
    .sort((a, b) => b.used - a.used || a.path.localeCompare(b.path));
});

/**
 * Give a conversation that has no working folder (none yet, or its folder was deleted) the folder at `folder`
 * ('notes/'), as the user chose it. False, changing nothing, when it has one (a chat keeps its folder), when it is a
 * temporary chat, or when there is no such folder. Until then the chat's model reached no file under /user/; the
 * folder's files reach it in the note sent with its next message. A new chat not saved yet stays so, with its text
 */
export function giveWorkDir(conv: Conversation, folder: string): Promise<boolean> {
  // In the path queue: a reply making the chat's folder meanwhile goes before this or after it, never across it
  return withTakenPaths(async () => {
    const now = [...conversations.value, newChat.value].find((c) => c.id === conv.id);
    const dir = folderAt(folder);
    if (!now || now.temporary || folderPath(now.workDirId) || !dir) return false;
    await updateConversation({ workDirId: dir.id }, conv.id);
    return true;
  });
}

/** Whether the conversation is the new chat not saved yet: none of its messages names a file, so its folder may still change */
export const unsent = (conv: Conversation): boolean => newChat.value.id === conv.id;

/**
 * Take the working folder off the new chat not saved yet, as the user chose, so it can be given another or none; false,
 * changing nothing, for a saved chat (it keeps its folder)
 */
export function dropWorkDir(conv: Conversation): boolean {
  if (!unsent(conv) || !newChat.value.workDirId) return false;
  void updateConversation({ workDirId: undefined }, conv.id);
  return true;
}

/** The conversation's working folder as it is now ('todo-app/'; '' before its first file, or when it is gone) */
export function workDirOf(convId: string): string {
  return folderPath(conversations.value.find((x) => x.id === convId)?.workDirId);
}

/**
 * The conversation's working folder, made when it has none, named `name` (one level: the folder a model's
 * /user/<name>/ path makes), for what is saved in it next outside the path queue (images): its path ('cat-page/')
 */
export const claimWorkDir = (convId: string, name: string): Promise<string> => inWorkDir(convId, name, async (dir) => dir);

/**
 * Run `write` with the conversation's working folder and the paths in use, in one turn of the path queue. A
 * conversation that has none gets one, named `name` (one level: the folder a model's /user/<name>/ path makes), only
 * once `write` succeeded: a failed first save leaves no empty folder. Not one that another chat works in, even while
 * it is empty. Never one named after a file: with no name and no folder it is refused
 */
function inWorkDir<T>(convId: string, name: string, write: (dir: string, space: PathSpace) => Promise<T>): Promise<T> {
  return withTakenPaths(async (space) => {
    const had = workDirOf(convId);
    const theirs = conversations.value.flatMap((c) => (c.id !== convId && folderPath(c.workDirId) ? [pathKey(folderPath(c.workDirId))] : []));
    const used = (k: string) => theirs.some((d) => d.startsWith(k) || k.startsWith(d));
    const named = cleanFolderName(name.replace(/\/$/, '').replace(/[\\/]/g, '-'));
    if (!had && !named) throw new TranslatedError(() => tm('modelPath.noFolder'));
    const dir = had || freeFolder(named, space, used);
    const r = await write(dir, space);
    if (!had) await updateConversation({ workDirId: await fdb.makeFolder(dir, !!conversations.value.find((c) => c.id === convId)?.temporary) }, convId);
    return r;
  });
}

/**
 * A file written with content from outside the conversation (a copy of an upload or of a fetched file: origin) is
 * marked so, also one that was made here; a mark is never taken off
 */
async function marked<T extends { file: FileEntry }>(r: T, origin: Origin): Promise<T> {
  return origin.kind === 'made' || r.file.origin.kind !== 'made' ? r : { ...r, file: await fdb.putFile({ ...r.file, origin }) };
}

/**
 * The content a model last read of each text file another program changed (desktop: its Files folder), by that
 * content's time. While a file's current content is another program's, a model replaces it only after reading it:
 * else it would write over a change it never saw. edit_file reads the text it changes, so it passes
 */
const readByModel = new Map<string, number>();

/** A model read this file's current text */
const modelRead = (f: FileEntry) => void (f.current.by === 'outside' && readByModel.set(f.id, f.current.at));

/** Refused when another program changed this file since a model last read it */
function checkReadByModel(f: FileEntry) {
  if (f.current.by === 'outside' && readByModel.get(f.id) !== f.current.at) throw changedOutside(userPath(f.path));
}

/**
 * Write a text file at `path` (cleaned, relative to the working folder, which this makes when there is none: named
 * `folder`), as write_file writes: one file per path, so a path the folder has gets the new text
 * (the one before stays for undo; the same text again saves nothing), and a file of bytes there becomes a text file, as
 * on a disk. origin: where the text came from (a copy's). Throws when a folder has the path, and when another program
 * changed the file there since a model read it
 */
function writeInWorkDir(conv: Conversation, path: string, text: string, folder = '', origin: Origin = { kind: 'made' }): Promise<{ file: TextEntry; replaced: boolean; unchanged?: boolean }> {
  return inWorkDir(conv.id, folder, async (d, space) => {
    const full = fitPath(d + path, userPath);
    const had = atPath(full);
    if (had?.kind === 'text' && (await fdb.readText(had.id)) === text) return marked({ file: had, replaced: true, unchanged: true }, origin);
    // As it is now: that read may have heard of another program's change
    const at = atPath(full);
    if (at) {
      checkReadByModel(at);
      const file = at.kind === 'text' ? await fdb.setText(at.id, text, 'model') : await fdb.setContent(at.id, text, textMimeFromName(full), 'model');
      if (file.kind !== 'text') throw new Error(`${full} was not kept as a text`);
      return marked({ file, replaced: true }, origin);
    }
    if (!pathFree(full, space)) throw new TranslatedError(() => t('tool.pathTaken', { name: path }));
    const f = fdb.newFile({ id: newId(), path: full, origin, text, by: 'model', conversationId: conv.id });
    return { file: await fdb.createFile(f, text, !!conv.temporary), replaced: false };
  });
}

/**
 * Write a file that is not text at `path` (relative to the working folder, made when there is none, named `folder`):
 * new, or the new content of the file there, which becomes a file of `mime`, as on a disk (bytes before stay for undo).
 * origin: where the bytes came from (a copy's). Throws when a folder has the path, and when another program changed
 * the file there since a model read it
 */
function writeBytesInWorkDir(conv: Conversation, path: string, data: Blob, mime: string, folder = '', origin: Origin = { kind: 'made' }): Promise<{ file: FileEntry; replaced: boolean }> {
  return inWorkDir(conv.id, folder, async (d, space) => {
    const full = fitPath(d + path, userPath);
    const at = atPath(full);
    if (at) {
      checkReadByModel(at);
      return marked({ file: await fdb.setContent(at.id, data, mime, 'model'), replaced: true }, origin);
    }
    if (!pathFree(full, space)) throw new TranslatedError(() => t('tool.pathTaken', { name: path }));
    return { file: await fdb.createBytes({ id: newId(), path: full, mime, origin, by: 'model', conversationId: conv.id }, data, !!conv.temporary), replaced: false };
  });
}

/** A file in the working folder by its path there (as given, then with the extension a text file gets) */
async function inDirAt(dir: string, ref: string): Promise<FileEntry | undefined> {
  if (!dir) return undefined;
  await ensureCatalog();
  return atPath(dir + cleanFileName(ref, extOf(ref) || 'md'));
}

/** A file's text, or its bytes when it is not text */
const dataOf = async (f: FileEntry): Promise<string | Blob> => (f.kind === 'text' ? fdb.readText(f.id) : ((await fdb.readBytes(f.id)) ?? new Blob([], { type: f.mime })));

/**
 * The file a conversation's model names by a path for an operation, as file tools resolve it (history: its messages,
 * this answer's too), for other features' tools; refused as file tools refuse it (lib/model-path.ts)
 */
export async function conversationPath<O extends FileOp>(conv: Conversation, history: readonly MessageRecord[], raw: string, op: O, o?: { canAsk?: boolean }) {
  await ensureCatalog();
  return resolveModelPath(raw, pathContext(workDirOf(conv.id), skillsOf(history), attachmentsOf(conv.id, history)), op, o);
}

/**
 * The file of the Files tab a path in an answer's text names, as the model names files (history: the conversation's
 * messages); undefined when it names none (a skill's file is not one)
 */
export async function namedFile(conv: Conversation, history: readonly MessageRecord[], raw: string): Promise<FileEntry | undefined> {
  try {
    const w = await conversationPath(conv, history, raw, 'read');
    return w.store === 'attachment' ? catalogFile(w.id) : w.store === 'work' ? await inDirAt(workDirOf(conv.id), w.inner) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The file a conversation's model names by a path, as file tools read it (history: its messages, this answer's too),
 * for other features' tools: its path as the model sees it, its entry when it is a file of the Files tab (not a
 * skill's), and its text, or its bytes. Throws why there is none the model may read
 */
export async function conversationFile(conv: Conversation, history: readonly MessageRecord[], raw: string): Promise<{ path: string; file?: FileEntry; data: string | Blob }> {
  const w = await conversationPath(conv, history, raw, 'read');
  const dir = workDirOf(conv.id);
  if (w.store === 'skill') {
    const data = await skillFolders.read(w.skill, w.inner);
    if (data === undefined) throw noSkillFile(w.skill, w.inner);
    return { path: skillPath(w.skill, w.inner), data };
  }
  const f = w.store === 'attachment' ? catalogFile(w.id) : await inDirAt(dir, w.inner);
  if (!f) throw noFile(raw);
  return { path: modelPathOf(conv.id, history, f.id) ?? f.path, file: f, data: await dataOf(f) };
}

/**
 * The skills' folders file tools and the shell reach, given by the skills feature (provideSkillFolders): until
 * it does, none. Given, not imported: importing the skills feature here would register it before this one
 */
let skillFolders: SkillFolders = {
  list: () => [],
  files: () => [],
  read: async () => undefined,
  write: () => Promise.reject(new Error('No skills')),
  remove: () => Promise.reject(new Error('No skills')),
  move: () => Promise.reject(new Error('No skills'))
};
export const provideSkillFolders = (f: SkillFolders) => {
  skillFolders = f;
};

/**
 * The skills' folders a conversation's model reaches (history: its messages): the skills models may use, as its list of
 * skills tells it, and those the user picked in it
 */
function skillsOf(history: readonly MessageRecord[]): SkillFolders {
  const picked = pickedSkills(history);
  return { ...skillFolders, list: () => skillFolders.list().filter((s) => s.modelInvocable || picked.has(s.name)) };
}

/** The files in a working folder, at their paths inside it */
async function listInWorkDir(dir: string) {
  await ensureCatalog();
  return filesIn(dir).map((f) => ({ path: f.path.slice(dir.length), mime: f.mime, bytes: f.bytes }));
}

/** The file tools of a conversation; messages: its history and the answer so far (the files and skills they reach) */
function fileTools(ctx: ToolProviderContext, sees: boolean, messages: MessageRecord[]) {
  const { conv } = ctx;
  const scale = resultScale(ctx.model?.contextLength);
  const dir = () => workDirOf(conv.id);
  const attachments = () => attachmentsOf(conv.id, messages);
  /**
   * A file as it is now, checked again against the table for an operation the tool checked by its path (the user may
   * have moved or deleted it since): its relation to the conversation, else not found
   */
  function checked(f: FileEntry | undefined, op: FileOp): FileEntry {
    const inDir = !!f && !!dir() && isInside(f.path, dir());
    const a = f && !inDir ? attachments().files.find((x) => x.file.id === f.id) : undefined;
    if (!f || (!inDir && !a)) throw new TranslatedError(() => t('tool.notFound'));
    checkAccess(a ? (a.own ? 'own' : 'attached') : 'work', op, a ? attachmentPath(a.name) : userPath(f.path));
    return f;
  }
  const skills = skillsOf(messages);
  const tools = makeFileTools(
    {
      workDir: dir,
      async fetch(url, signal, to) {
        return saveFetched(await fetchFromWeb(url, 'save', { conversationId: conv.id, signal }), conv, to);
      },
      write: (path, data, makes, origin) => (typeof data === 'string' ? writeInWorkDir(conv, path, data, makes, origin) : writeBytesInWorkDir(conv, path, data, data.type, makes, origin)),
      attachments,
      at: (path) => inDirAt(dir(), path),
      async text(f, previous) {
        if (previous) {
          const c = f.previous && (await fdb.readVersion(f.id, f.previous.at));
          return typeof c === 'string' ? c : '';
        }
        const text = await textOf(f);
        modelRead(f);
        return text;
      },
      async update(id, text) {
        const f = checked(await fdb.getFile(id), 'write');
        if (f.kind !== 'text') throw notText(f.path, f.mime);
        return fdb.setText(id, text, 'model');
      },
      list: async () => (dir() ? listInWorkDir(dir()) : []),
      async inspect(f, { replies = [], storage, ...o }, signal) {
        // Only what lies in the working folder, even when the page's site reaches above it
        const page = await pageOf(f, dir());
        const items = storage ?? page.storage?.items() ?? {};
        const html = await fdb.readText(f.id);
        // With the setting on, as a page the user shows has nbl: a stand-in that calls no model
        const standIn = settings.value.pageApi ? standInApi(page, html, replies) : undefined;
        const { inspectPage } = await import('../../../lib/sandbox/inspect');
        // Its data as given, else as the user's preview has it; what it stores while being tried is not kept
        const r = await inspectPage(html, { ...page, storage: { items: () => items, save: () => {} }, ...(standIn ? { api: standIn.api } : {}) }, { ...o, reach: runReach(conv.id), signal, conversationId: conv.id });
        const unused = standIn?.unused();
        return standIn ? { ...r, nblCalls: standIn.calls, ...(unused ? { nblUnused: unused } : {}) } : r;
      },
      view3d: (f, o, signal) => import('./models.on-use').then((m) => m.modelViews(f, o, signal, dir() && isInside(f.path, dir()) ? dir() : folderOf(f.path))),
      askSites: (id, hosts, signal) => askSites(conv.id, id, hosts, signal),
      askUser: (id, questions, signal) => askUser(conv.id, id, questions, signal),
      picture: (id) => import('./models.on-use').then((m) => m.keepPicture(id)),
      pathOf: (f) => (dir() && isInside(f.path, dir()) ? userPath(f.path) : undefined),
      // The checks and the shell load the first time a reply uses them, not with the first screen
      async syntax(path, text) {
        const { parseInSandbox, syntaxProblem } = await import('../syntax');
        return syntaxProblem(path, text, parseInSandbox);
      },
      skills,
      async shell(line, o) {
        const [{ shellOf }, { renderTasks }] = await Promise.all([import('./shell'), import('./render')]);
        return shellOf({
          convId: conv.id,
          workDir: () => conversations.value.find((c) => c.id === conv.id)?.workDirId ?? null,
          by: 'model',
          attachments,
          skills,
          paths: () => pathContext(dir(), skills, attachments()),
          usesOf: (f) => fileUses(conv.id, f),
          read: modelRead,
          checkRead: checkReadByModel,
          // A temporary chat's files are gone for good, as they keep no trash
          deleted: (files) => deletedFiles(files, !!conv.temporary),
          scale,
          tasks: renderTasks(conv, ctx.messageId),
          reach: () => runReach(conv.id)
        })(line, o);
      },
      codePermission: () => settings.value.toolPermissions[RUN_CODE] ?? 'ask',
      codeLanguages: () => codeLanguages(settings.value),
      python: { installed: async () => !!(await installedPython()), install: installPython },
      deletesFreely: () => settings.value.toolPermissions[DELETE_FILES] === 'allow',
      webUse: () => settings.value.modelWeb,
      pageApi: () => settings.value.pageApi
    },
    { sees, refetch: SANDBOX_REFETCH, scale, preview3d: fileSettings.value.value.preview3d }
  );
  // What a call wrote is the running answer's until it ends (a scene open in the editor waits for it)
  return tools.map((tool) => ({
    ...tool,
    async execute(input: unknown, c: Parameters<typeof tool.execute>[1]) {
      const r = await tool.execute(input, c);
      wrote(conv.id, callChanges(tool.name, r.details).map((x) => x.fileId));
      return r;
    }
  }));
}

/**
 * What a model's run or tried page in the conversation `convId` reaches: as the network and models' use of the web
 * are now (the user may have answered a question since the reply began), with the sites allowed for this once
 */
const runReach = (convId: string): SandboxReach => sandboxReach(modelNetwork(settings.value), takeOnce(convId));

/** What a line the user ran did */
export interface UserRun {
  code: number;
  stdout: string;
  stderr: string;
  /** Sites not allowed that its code asked for */
  blocked?: string[];
  /** Why it changed nothing: it did not run to its end (and what the shell said), or it would change what it may not */
  unsaved?: { why: 'stopped'; detail: string } | { why: 'refused' } | { why: 'failed' | 'partway'; detail: string };
  /** The changes it made */
  changes: PlannedChange[];
}

const NO_OUTSIDE: OutsideFiles = { files: [], moved: [] };

/**
 * Run a line of the user's own (a Run button) at once, with no card: in a conversation (its working folder,
 * /attachments/ and /skills/, as its model's lines) or in a folder of the Files tab, with node and python3 whatever
 * models may run. Its changes are the user's, all made, but none when one would be asked about on a model's card (a
 * skill, an AGENTS.md, or a delete while deletes ask): code from a model's answer must not make those unseen. signal:
 * closing its output stops it
 */
export async function runAsUser(line: string, place: RunPlace, reach: SandboxReach, signal?: AbortSignal): Promise<UserRun> {
  const conv = 'conv' in place ? conversations.value.find((c) => c.id === place.conv) : undefined;
  const workDir = 'conv' in place ? (conv?.workDirId ?? null) : place.folder;
  const history = conv ? await pathTo(conv.id, conv.currentLeafId) : [];
  const outside = conv ? attachmentsOf(conv.id, history) : NO_OUTSIDE;
  const skills = skillsOf(history);
  const { shellOf } = await import('./shell');
  const r = await shellOf({
    convId: conv?.id,
    workDir: () => workDir,
    by: 'user',
    attachments: () => outside,
    skills,
    paths: () => pathContext(folderPath(workDir ?? undefined), skills, outside),
    usesOf: (f) => fileUses(conv?.id ?? '', f),
    read: () => {},
    checkRead: () => {},
    deleted: (files) => deletedFiles(files, !!conv?.temporary),
    scale: 1,
    reach: () => reach
  })(line, { missing: {}, code: 'run', languages: [...CODE_LANGUAGES], curl: false, sees: false, signal });
  const base = { code: r.code, stdout: r.stdout, stderr: r.stderr, ...(r.blocked ? { blocked: r.blocked } : {}), changes: [] };
  if (r.stopped) return { ...base, unsaved: { why: 'stopped', detail: r.stopped } };
  if (r.refused || r.verdict === 'ask' || (r.verdict === 'askDelete' && settings.value.toolPermissions[DELETE_FILES] !== 'allow')) return { ...base, unsaved: { why: 'refused' } };
  try {
    const { partway } = await r.apply();
    if (partway) return { ...base, unsaved: { why: 'partway', detail: partway.message } };
  } catch (e) {
    return { ...base, unsaved: { why: 'failed', detail: messageOf(e) } };
  }
  return { ...base, changes: r.plans };
}

/** Files of the working folder listed in its note at most (the rest are found with ls -R) */
const NOTE_FILES = 100;

/** The file tools for a reply (turn: the answer so far), when the settings let models use them */
const offered = (ctx: ToolProviderContext, turn?: MessageRecord) =>
  fileSettings.value.value.fileTools ? fileTools(ctx, !!ctx.model?.capabilities.vision, turn ? [...ctx.history, turn] : ctx.history) : [];

registerToolProvider({
  id: 'files',
  label: () => t('files'),
  // Made again for each step, so they reach the files and skills of the answer so far; their definitions stay the same
  tools: (ctx) => offered(ctx),
  dynamicTools: (ctx, turn) => offered(ctx, turn),
  withheld: ({ conv }) => (fileSettings.value.value.fileTools && !workDirOf(conv.id) ? withoutFolder(fileSettings.value.value.preview3d) : {}),
  note({ conv, history }) {
    const dir = workDirOf(conv.id);
    if (!fileSettings.value.value.fileTools) return undefined;
    if (!dir) return NO_FOLDER_NOTE;
    // The catalog is loaded before a reply starts (generation.ts waits for the data)
    const files = filesIn(dir).map((f) => ({ path: f.path.slice(dir.length), mime: f.mime }));
    const outside = attachmentsOf(conv.id, history).files;
    return filesNote(dir, files, { max: NOTE_FILES, outside: outside.length > 0 });
  }
});

// What the user changed in a scene of the working folder in the editor since the model last knew it, and what is
// selected there: told with the message sent (state/scene-notes.ts takes it at the send)
registerToolProvider({
  id: 'scene-edits',
  label: () => t('files'),
  note({ conv }) {
    const dir = workDirOf(conv.id);
    if (!dir || !fileSettings.value.value.fileTools) return undefined;
    const notes = sceneNotesFor(conv.id).flatMap((n) => (n.path.startsWith(dir) ? [n.note(n.path.slice(dir.length))] : [])).filter(Boolean);
    return notes.length ? notes.join('\n\n') : undefined;
  }
});

// Once the data can be read (and after an import), after the first screen: the catalog loads
registerDataLoader(
  async () => {
    await ensureCatalog();
    catalogLoads.value++;
    if (fileList.peek()) await refreshFiles();
  },
  { later: true }
);
