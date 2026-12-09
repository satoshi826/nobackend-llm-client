// The working folder: the one folder a conversation's model reads and writes, its file tools (which also reach the
// skills' folders, as the skills feature gives them, and the conversation's other files at /attachments/) and
// run_javascript, and loading the data
import * as fdb from '../../../lib/db/files';
import { convertWorkDirs, moveIntoWorkDirs } from '../../../lib/db/paths';
import { allFolders, atPath, catalogFile, ensureCatalog, filesIn, folderAt, folderPath, withTakenPaths, type FileEntry, type TextEntry } from '../../../lib/db/catalog';
import { changedOutside } from '../../../lib/db/file-store';
import { attachmentsOf, fileUses, modelPathOf } from './attachments';
import { cleanFileName, cleanFolderName, extOf, extOfMime, fileMime, fitPath, freeFolder, freePath, isInside, isTextMime, textMimeFromName, pathFree, pathKey, type PathSpace } from '../../../lib/paths';
import { newId } from '../../../lib/db/repo';
import type { Conversation, MessageRecord, Origin } from '../../../lib/db/schema';
import { conversations, currentId, draft, updateConversation, writingOf } from '../../../state/conversations';
import { filesVersion } from '../../../state/stored';
import { computed } from '@preact/signals';
import { registerDataLoader } from '../../../state/lifecycle';
import { defineFeatureSettings, pickLegacy } from '../../../state/feature-settings';
import { contributedDynamicTools, contributedTools, registerToolProvider } from '../../../state/tool-registry';
import { filesNote, makeFileTools, MAX_MATCHES, NO_FOLDER_NOTE, outsideNames, RUN_JAVASCRIPT, type Match, type SkillFolders } from '../tools';
import { makeRunJavaScriptTool } from '../script';
import { askToSave } from './saving';
import { askSites } from './sites';
import { sandboxReach, takeOnce } from '../../../state/sandbox-sites';
import { attachmentPath, resolveModelPath, skillPath, userPath, workRelation } from '../../../lib/model-path';
import { checkAccess, type FileOp } from '../../../lib/file-access';
import { loadedSkills } from '../../../lib/skills/skill';
import type { ToolProviderContext } from '../../../state/tool-registry';
import type { Tool } from '../../../lib/tools/types';
import { t } from '../messages';
import { t as tm } from '../../../lib/messages';
import { fetchFromWeb } from '../../../state/fetch-page';
import { checkFetch } from '../../../state/fetch-check';
import type { Fetched } from '../../../lib/fetcher/protocol';
import { SANDBOX_REFETCH } from '../../../lib/fetcher/config';
import { settings } from '../../../state/settings';
import { inspectPage, runJavaScript, runScript, type SandboxReach } from '../../../lib/sandbox/client';
import { librariesFor, libraryNames } from '../../../lib/sandbox/libraries';
import { catalogLoads, fileList, refreshFiles, textOf } from './lists';
import { deletedFiles, deleteFiles } from './manage';
import { pageOf } from './pages';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { showToast } from '../../../state/ui';
import { noFile, noSkillFile, notText } from '../tools/variant';
import { resultScale } from '../../../lib/tools/caps';

/** Let chat models work on the files of their working folder (the file tools) */
export const fileSettings = defineFeatureSettings('files', { fileTools: true }, { legacy: (old) => pickLegacy(old, { fileTools: true }) });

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
  const base = { id: newId(), mime, origin: { kind: 'web' as const, url: r.url }, conversationId: conv.id };
  const file = await inWorkDir(conv.id, to?.makes ?? '', async (dir, space) => {
    const path = freePath(fitPath(cleanFileName(dir + name, text === undefined ? extOfMime(mime) : 'txt'), userPath), space);
    // Under the name the address gave too: what changes only as the user sees it is not written here, unseen
    checkAccess(workRelation(path.slice(dir.length)), 'write', userPath(path), { canAsk: false });
    if (text !== undefined) return fdb.createFile(fdb.newFile({ ...base, path, text, by: 'upload' }), text, !!conv.temporary);
    const now = Date.now();
    return fdb.createBytes({ ...base, path, createdAt: now, updatedAt: now, bytes: data.size, current: { at: now, by: 'upload' } }, data, !!conv.temporary);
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
 * The conversations that work in the folder at `path` ('notes/'), the most recently changed first; a temporary chat only
 * while it is the open one (the others are left behind), as the conversation chooser lists them
 */
export function chatsInFolder(path: string): Conversation[] {
  void filesVersion.value;
  void catalogLoads.value;
  const all = chatsByFolder.value.get(folderAt(path)?.id ?? '') ?? NO_CHATS;
  const open = currentId.value;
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
    if (path) used.set(path, chats[0].updatedAt);
  }
  return allFolders()
    .map((f) => ({ path: f.path, used: Math.max(f.updatedAt, used.get(f.path) ?? 0) }))
    .sort((a, b) => b.used - a.used || a.path.localeCompare(b.path));
});

/**
 * Give a conversation that has no working folder (none yet, or its folder was deleted) the folder at `folder`
 * ('notes/'), as the user chose it. False, changing nothing, when it has one (a chat keeps its folder), when it is a
 * temporary chat, or when there is no such folder. Until then the chat's model reached no file under /user/; the
 * folder's files reach it in the note sent with its next message. A new chat not saved yet stays a draft, with its text
 */
export function giveWorkDir(conv: Conversation, folder: string): Promise<boolean> {
  // In the path queue: a reply making the chat's folder meanwhile goes before this or after it, never across it
  return withTakenPaths(async () => {
    const saved = conversations.value.find((c) => c.id === conv.id);
    const now = saved ?? (draft.value.id === conv.id ? draft.value : undefined);
    const dir = folderAt(folder);
    if (!now || now.temporary || folderPath(now.workDirId) || !dir) return false;
    await updateConversation({ workDirId: dir.id }, saved ? conv.id : null);
    return true;
  });
}

/** Whether the conversation is the new chat not saved yet: none of its messages names a file, so its folder may still change */
export const unsent = (conv: Conversation): boolean => draft.value.id === conv.id && !conversations.value.some((c) => c.id === conv.id);

/**
 * Take the working folder off the new chat not saved yet, as the user chose, so it can be given another or none; false,
 * changing nothing, for a saved chat (it keeps its folder)
 */
export function dropWorkDir(conv: Conversation): boolean {
  if (!unsent(conv) || !draft.value.workDirId) return false;
  void updateConversation({ workDirId: undefined }, null);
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
 * else it would write over a change it never saw. edit_file and append_file read the text they change, so they pass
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
 * (the one before stays for undo; the same text again saves nothing). origin: where the text came from (a copy's).
 * Throws when a file that is not text, or a folder, has the path, and when another program changed the file there
 * since a model read it
 */
function writeInWorkDir(conv: Conversation, path: string, text: string, folder = '', origin: Origin = { kind: 'made' }): Promise<{ file: TextEntry; replaced: boolean; unchanged?: boolean }> {
  return inWorkDir(conv.id, folder, async (d, space) => {
    const full = fitPath(d + path, userPath);
    const at = atPath(full);
    if (at?.kind === 'text' && (await fdb.readText(at.id)) === text) return marked({ file: at, replaced: true, unchanged: true }, origin);
    if (at?.kind === 'text') {
      checkReadByModel(at);
      return marked({ file: await fdb.setText(at.id, text, 'model'), replaced: true }, origin);
    }
    // A file stays what it is: text is not written over bytes
    if (at) throw notText(path, at.mime);
    if (!pathFree(full, space)) throw new TranslatedError(() => t('tool.pathTaken', { name: path }));
    const f = fdb.newFile({ id: newId(), path: full, origin, text, by: 'model', conversationId: conv.id });
    return { file: await fdb.createFile(f, text, !!conv.temporary), replaced: false };
  });
}

/**
 * Write a file that is not text at `path` (relative to the working folder, made when there is none, named `folder`):
 * new, or the new bytes of a file of the same kind there (the ones before stay for undo). origin: where the bytes
 * came from (a copy's). Throws when a text file or a folder has the path
 */
function writeBytesInWorkDir(conv: Conversation, path: string, data: Blob, mime: string, folder = '', origin: Origin = { kind: 'made' }): Promise<{ file: FileEntry; replaced: boolean }> {
  return inWorkDir(conv.id, folder, async (d, space) => {
    const full = fitPath(d + path, userPath);
    const at = atPath(full);
    // A file stays what it is: bytes are not written over a text, and a file keeps its type
    if (at && (at.kind === 'text' || at.mime !== mime)) throw new TranslatedError(() => t('tool.otherKind', { name: path, mime: at.mime }));
    if (at) return marked({ file: await fdb.setBytes(at.id, data, 'model'), replaced: true }, origin);
    if (!pathFree(full, space)) throw new TranslatedError(() => t('tool.pathTaken', { name: path }));
    const now = Date.now();
    const rec = { id: newId(), path: full, mime, origin, conversationId: conv.id, createdAt: now, updatedAt: now, bytes: data.size, current: { at: now, by: 'model' as const } };
    return { file: await fdb.createBytes(rec, data, !!conv.temporary), replaced: false };
  });
}

/**
 * Files run_javascript made, saved in the conversation's working folder as write_file saves a text (the user agreed):
 * a text, or bytes of a type. For each, whether it replaced a file, or why it was not saved (a file of the other kind
 * or another type, or a folder, at its path)
 */
export async function saveInWorkDir(conv: Conversation, files: ({ path: string; text: string } | { path: string; data: Blob; mime: string })[]): Promise<({ path: string; replaced: boolean } | { path: string; error: string })[]> {
  const out: ({ path: string; replaced: boolean } | { path: string; error: string })[] = [];
  for (const f of files) {
    try {
      const r = 'text' in f ? await writeInWorkDir(conv, f.path, f.text) : await writeBytesInWorkDir(conv, f.path, f.data, f.mime);
      out.push({ path: f.path, replaced: r.replaced });
    } catch (e) {
      out.push({ path: f.path, error: e instanceof TranslatedError ? e.english : String(e) });
    }
  }
  return out;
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
  return resolveModelPath(raw, { workDir: workDirOf(conv.id), skills: skillFolders.list(), ...outsideNames(attachmentsOf(conv.id, history)) }, op, o);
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
 * Lines of these texts (by path) that match a pattern from the model. It runs in a sandbox worker, stopped after
 * RUN_TIMEOUT_MS: a pattern that backtracks without end must not freeze the app
 */
async function searchTexts(pattern: string, ignoreCase: boolean, files: Record<string, string>): Promise<Match[]> {
  const code = `const re = new RegExp(${JSON.stringify(pattern)}, ${JSON.stringify(ignoreCase ? 'i' : '')});
const out = [];
for (const [path, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
  const lines = text.split('\\n');
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i])) continue;
    out.push({ path, line: i + 1, text: lines[i].slice(0, 2000) });
    if (out.length > ${MAX_MATCHES}) return out;
  }
}
return out;`;
  const r = await runJavaScript(code, { files });
  if (r.error || r.result === undefined) throw new TranslatedError(() => t('tool.searchFailed', { message: r.error ?? '' }));
  return JSON.parse(r.result) as Match[];
}

/**
 * The skills' folders file tools and run_javascript reach, given by the skills feature (provideSkillFolders): until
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

/** The files in a working folder, at their paths inside it */
async function listInWorkDir(dir: string) {
  await ensureCatalog();
  return filesIn(dir).map((f) => ({ path: f.path.slice(dir.length), mime: f.mime, bytes: f.bytes }));
}

/** The names of the tools a reply's model is offered now (as its answer so far makes them), as the runner sends them */
function toolsNow(ctx: ToolProviderContext): string[] {
  const turn = writingOf(ctx.messageId)?.value;
  return [...new Set([...contributedTools(ctx), ...(turn ? contributedDynamicTools(ctx, turn) : [])].map((x) => x.name))];
}

/**
 * The file tools of a conversation; messages: its history and the answer so far (a file it made or a skill it loaded
 * offers more of them)
 */
function fileTools(ctx: ToolProviderContext, sees: boolean, messages: MessageRecord[]) {
  const { conv, history } = ctx;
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
  const skillLoaded = [...loadedSkills(messages)].some((name) => skillFolders.list().some((s) => s.name === name));
  // As the tools' descriptions tell it, for the whole reply (a page is tried as runReach says)
  const reach = sandboxReach();
  return makeFileTools(
    {
      workDir: dir,
      async fetch(url, signal, to) {
        const r = await fetchFromWeb(url, 'save', signal, await checkFetch(url, conv, history));
        const file = await saveFetched(r, conv, to);
        // Its own chunk (with DOMPurify), as when a page is read
        const { fileLinks } = await import('../../../lib/fetcher/page-text');
        return { file, links: fileLinks(r) };
      },
      write: (path, data, makes, origin) => (typeof data === 'string' ? writeInWorkDir(conv, path, data, makes, origin) : writeBytesInWorkDir(conv, path, data, data.type, makes, origin)),
      attachments,
      at: (path) => inDirAt(dir(), path),
      async text(f, previous) {
        if (previous) return fdb.readText(f.id, 'previous');
        const text = await textOf(f);
        modelRead(f);
        return text;
      },
      async bytes(f) {
        return (await fdb.readBytes(f.id)) ?? new Blob([], { type: f.mime });
      },
      async update(id, text, append) {
        const f = checked(await fdb.getFile(id), 'write');
        if (f.kind !== 'text') throw notText(f.path, f.mime);
        return fdb.setText(id, text, 'model', append);
      },
      list: async () => (dir() ? listInWorkDir(dir()) : []),
      async texts(pick) {
        const d = dir();
        await ensureCatalog();
        const picked = d ? filesIn(d).filter((f) => f.kind === 'text' && pick(userPath(f.path))) : [];
        const texts = await fdb.readTexts(picked.map((f) => f.id));
        return Object.fromEntries(picked.map((f) => [userPath(f.path), texts.get(f.id) ?? '']));
      },
      search: searchTexts,
      move(id, to, makes) {
        return inWorkDir(conv.id, makes ?? '', async (dir, space) => {
          const full = fitPath(dir + to, userPath);
          // Read inside the queue: an edit or a move waiting before this one is kept
          const before = catalogFile(id);
          const f = checked(before, before && dir && isInside(before.path, dir) ? 'rename' : 'moveIn');
          if (!pathFree(full, space, id)) throw new TranslatedError(() => t('tool.moveTaken', { name: userPath(full) }));
          // A text file takes the type its new name says; any other keeps its own
          return fdb.putFile({ ...f, path: full, ...(f.kind === 'text' ? { mime: textMimeFromName(full) } : {}) });
        });
      },
      async remove(id) {
        checked(await fdb.getFile(id), 'delete');
        // An answer's slot that showed it is emptied
        await deleteFiles([id]);
      },
      usesOf: (f) => fileUses(conv.id, f),
      async inspect(f, o, signal) {
        // Only what lies in the working folder, even when the page's site reaches above it
        const page = await pageOf(f, dir());
        const items = page.storage?.items() ?? {};
        // Its data as the user's preview has it (empty with o.freshStorage), but what it stores while being tried is not kept
        return inspectPage(await fdb.readText(f.id), { ...page, storage: { items: () => items, save: () => {} } }, { ...o, reach: runReach(conv.id), signal });
      },
      askSites: (id, hosts, signal) => askSites(conv.id, id, hosts, signal),
      pathOf: (f) => (dir() && isInside(f.path, dir()) ? userPath(f.path) : undefined),
      // The checks and the shell load the first time a reply uses them, not with the first screen
      async syntax(path, text) {
        const { parseInSandbox, syntaxProblem } = await import('../syntax');
        return syntaxProblem(path, text, parseInSandbox);
      },
      skills: skillFolders,
      async shell(line, o) {
        const { shellOf } = await import('./shell');
        return shellOf({
          convId: conv.id,
          attachments,
          skills: skillFolders,
          paths: () => ({ workDir: dir(), skills: skillFolders.list(), ...outsideNames(attachments()) }),
          usesOf: (f) => fileUses(conv.id, f),
          read: modelRead,
          checkRead: checkReadByModel,
          deleted: deletedFiles,
          scale,
          reach: () => runReach(conv.id)
        })(line, o);
      },
      codePermission: () => settings.value.toolPermissions[RUN_JAVASCRIPT] ?? 'ask',
      toolNames: () => toolsNow(ctx)
    },
    { skillLoaded, sees, reach, refetch: SANDBOX_REFETCH, scale, pageApi: settings.value.pageApi }
  );
}

/**
 * What a run or a tried page of the conversation `convId` reaches: as the network is now (the user may have answered
 * a question since the reply began), with the sites allowed for this once
 */
const runReach = (convId: string): SandboxReach => sandboxReach(undefined, takeOnce(convId));

/**
 * run_javascript for a reply, for the sandbox feature to offer: it runs in the working folder as it is when it runs,
 * with the skills and the conversation's other files (this answer's too)
 */
export function javascriptTool({ conv, history, messageId, model }: ToolProviderContext): Tool {
  const dir = () => workDirOf(conv.id);
  // As its description tells it, for the whole reply
  const reach = sandboxReach();
  return makeRunJavaScriptTool({
    workDir: dir,
    list: async () => (dir() ? listInWorkDir(dir()) : []),
    async read(path) {
      const f = atPath(dir() + path);
      return f && dataOf(f);
    },
    attachments() {
      const turn = writingOf(messageId)?.value;
      return attachmentsOf(conv.id, turn ? [...history, turn] : history);
    },
    data: dataOf,
    skills: skillFolders,
    libraries: librariesFor,
    libraryNames: libraryNames(),
    reach,
    refetch: SANDBOX_REFETCH,
    run: (job, o) => runScript(job, { ...o, reach: runReach(conv.id) }),
    askSites: (id, hosts, signal) => askSites(conv.id, id, hosts, signal),
    ask: askToSave,
    save: (files) => saveInWorkDir(conv, files),
    scale: resultScale(model?.contextLength)
  });
}

/** Files of the working folder listed in its note at most (the rest are found with list_files) */
const NOTE_FILES = 100;

/** The file tools for a reply (turn: the answer so far), when the settings let models use them */
const offered = (ctx: ToolProviderContext, turn?: MessageRecord) =>
  fileSettings.value.value.fileTools ? fileTools(ctx, !!ctx.model?.capabilities.vision, turn ? [...ctx.history, turn] : ctx.history) : [];

registerToolProvider({
  id: 'files',
  label: () => t('files'),
  // As the files the chat has to work on now allow (the working folder, a loaded skill, files outside the folder; in
  // this answer too: makeFileTools)
  tools: (ctx) => offered(ctx),
  dynamicTools: (ctx, turn) => offered(ctx, turn),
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

// Once the data can be read (and after an import), after the first screen: the catalog loads (converting data in older
// shapes), conversations from before working folders were folders' ids, or from before working folders, get one
// (development only, goes before release)
registerDataLoader(
  async () => {
    await fdb.listFiles();
    for (const convert of [convertWorkDirs, moveIntoWorkDirs]) {
      const moved = await convert(conversations.value);
      if (moved.length) conversations.value = conversations.value.map((c) => moved.find((m) => m.id === c.id) ?? c);
    }
    catalogLoads.value++;
    if (fileList.peek()) await refreshFiles();
  },
  { later: true }
);
