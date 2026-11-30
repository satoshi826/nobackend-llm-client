// The working folder: the one folder a conversation's model reads and writes, its file tools (which also reach the
// skills' folders, as the skills feature gives them) and run_skill_script, and loading the data
import { effect } from '@preact/signals';
import * as fdb from '../../../lib/db/files';
import { moveIntoWorkDirs, renumberTakenPaths } from '../../../lib/db/paths';
import { atPath, catalogFile, ensureCatalog, withTakenPaths, type FileEntry, type TextEntry } from '../../../lib/db/catalog';
import { cleanFileName, cleanFolderName, extOf, extOfMime, fileMime, folderNameFor, freeFolder, freePath, isInside, isTextMime, textMimeFromName, pathFree, pathKey, type PathSpace } from '../../../lib/paths';
import { newId } from '../../../lib/db/repo';
import type { Conversation, MessageRecord } from '../../../lib/db/schema';
import { conversations, currentConv, updateConversation } from '../../../state/conversations';
import { registerDataLoader } from '../../../state/lifecycle';
import { defineFeatureSettings, pickLegacy } from '../../../state/feature-settings';
import { registerToolProvider } from '../../../state/tool-registry';
import { filesNote, makeFileTools, MAX_MATCHES, NO_FOLDER_NOTE, type Match, type SkillFolders } from '../tools';
import { makeRunSkillScriptTool } from '../script';
import { askToSave } from './saving';
import { userPath } from '../../../lib/model-path';
import { loadedSkills } from '../../../lib/skills/skill';
import type { ToolProviderContext } from '../../../state/tool-registry';
import type { Tool } from '../../../lib/tools/types';
import { t } from '../messages';
import { fetchFromWeb } from '../../../state/fetch-page';
import { checkFetch } from '../../../state/fetch-check';
import type { Fetched } from '../../../lib/fetcher/protocol';
import { PAGE_API, PAGE_WEB } from '../../../lib/fetcher/config';
import { inspectPage, runJavaScript, runScript } from '../../../lib/sandbox/client';
import { librariesFor, libraryNames } from '../../../lib/sandbox/libraries';
import { fileList, refreshFiles, textOf } from './lists';
import { deleteFiles } from './manage';
import { pageOf } from './pages';
import { formatNumber, TranslatedError } from '../../../lib/i18n';
import { showToast } from '../../../state/ui';
import { parseInSandbox, syntaxProblem } from '../syntax';

/** Let chat models work on the files of their working folder (the file tools) */
export const fileSettings = defineFeatureSettings('files', { fileTools: true }, { legacy: (old) => pickLegacy(old, { fileTools: true }) });

/**
 * Keep what was fetched, as it is, in the conversation's working folder (so its tools can reach it): a text file as
 * text (its beginning, when it is too long), anything else as its bytes, at a free path. Throws when it cannot be saved
 */
async function saveFetched(r: Fetched, conv: Conversation): Promise<FileEntry> {
  const data = new Blob([r.data]);
  const mime = await fileMime(r.name, data, r.mime);
  const whole = isTextMime(mime) ? await data.text() : undefined;
  const text = whole?.slice(0, fdb.MAX_FILE_CHARS);
  const base = { id: newId(), mime, origin: { kind: 'web' as const, url: r.url }, conversationId: conv.id };
  const file = await inWorkDir(conv.id, r.name, '', async (dir, space) => {
    const path = freePath(cleanFileName(dir + r.name, text === undefined ? extOfMime(mime) : 'txt'), space);
    if (text !== undefined) return fdb.createFile(fdb.newFile({ ...base, path, text, by: 'upload' }), text, !!conv.temporary);
    const now = Date.now();
    return fdb.createBytes({ ...base, path, createdAt: now, updatedAt: now, bytes: data.size, current: { at: now, by: 'upload' } }, data, !!conv.temporary);
  });
  if (whole && whole.length > fdb.MAX_FILE_CHARS) showToast(t('import.truncated', { name: r.name, n: formatNumber(fdb.MAX_FILE_CHARS) }), 'error');
  return file;
}

/** The conversation's working folder as it is now ('todo-app/'; '' before its first file) */
export function workDirOf(convId: string): string {
  return conversations.value.find((x) => x.id === convId)?.workDir ?? '';
}

/**
 * Run `write` with the conversation's working folder and the paths in use, in one turn of the path queue. A
 * conversation that has none gets one, named `name` (one level: the folder a model's /user/<name>/ path makes, or a
 * skill's name), else after the file that makes it
 * (`firstFile`), only once `write` succeeded: a failed first save leaves no empty folder. Not one that another chat
 * works in, even while it is empty
 */
function inWorkDir<T>(convId: string, firstFile: string, name: string, write: (dir: string, space: PathSpace) => Promise<T>): Promise<T> {
  return withTakenPaths(async (space) => {
    const had = workDirOf(convId);
    const used = (k: string) => conversations.value.some((c) => c.id !== convId && !!c.workDir && (pathKey(c.workDir).startsWith(k) || k.startsWith(pathKey(c.workDir))));
    const dir = had || freeFolder(cleanFolderName(name.replace(/\/$/, '').replace(/[\\/]/g, '-')) || folderNameFor(firstFile, Date.now()), space, used);
    const r = await write(dir, space);
    if (!had) await updateConversation({ workDir: dir }, convId);
    return r;
  });
}

/**
 * Write a text file at `path` (cleaned, relative to the working folder, which this makes when there is none: named
 * `folder`, else after the file), as write_file writes: one file per path, so a path the folder has gets the new text
 * (the one before stays for undo; the same text again saves nothing). Throws when a file that is not text, or a folder,
 * has the path
 */
function writeInWorkDir(conv: Conversation, path: string, text: string, folder = ''): Promise<{ file: TextEntry; replaced: boolean; unchanged?: boolean }> {
  return inWorkDir(conv.id, path, folder, async (d, space) => {
    const full = d + path;
    const at = atPath(full);
    if (at?.kind === 'text' && (await fdb.readText(at.id)) === text) return { file: at, replaced: true, unchanged: true };
    if (at?.kind === 'text') return { file: await fdb.setText(at.id, text, 'model'), replaced: true };
    // A file stays what it is: text is not written over bytes
    if (at) throw new TranslatedError(() => t('tool.notText', { name: path, mime: at.mime }));
    if (!pathFree(full, space)) throw new TranslatedError(() => t('tool.pathTaken', { name: path }));
    const f = fdb.newFile({ id: newId(), path: full, origin: { kind: 'made' }, text, by: 'model', conversationId: conv.id });
    return { file: await fdb.createFile(f, text, !!conv.temporary), replaced: false };
  });
}

/**
 * Write a file that is not text at `path` (relative to the working folder, made when there is none, named `folder`):
 * new, or the new bytes of a file of the same kind there (the ones before stay for undo). Throws when a text file or
 * a folder has the path
 */
function writeBytesInWorkDir(conv: Conversation, path: string, data: Blob, mime: string, folder = ''): Promise<{ file: FileEntry; replaced: boolean }> {
  return inWorkDir(conv.id, path, folder, async (d, space) => {
    const full = d + path;
    const at = atPath(full);
    // A file stays what it is: bytes are not written over a text, and a file keeps its type
    if (at && (at.kind === 'text' || at.mime !== mime)) throw new TranslatedError(() => t('tool.otherKind', { name: path, mime: at.mime }));
    if (at) return { file: await fdb.setBytes(at.id, data, 'model'), replaced: true };
    if (!pathFree(full, space)) throw new TranslatedError(() => t('tool.pathTaken', { name: path }));
    const now = Date.now();
    const rec = { id: newId(), path: full, mime, origin: { kind: 'made' as const }, conversationId: conv.id, createdAt: now, updatedAt: now, bytes: data.size, current: { at: now, by: 'model' as const } };
    return { file: await fdb.createBytes(rec, data, !!conv.temporary), replaced: false };
  });
}

/**
 * Files run_skill_script made, saved in the conversation's working folder as write_file saves a text (the user agreed;
 * `folder` names the folder when this makes it): a text, or bytes of a type. For each, whether it replaced a file, or
 * why it was not saved (a file of the other kind or another type, or a folder, at its path)
 */
export async function saveInWorkDir(
  conv: Conversation,
  files: ({ path: string; text: string } | { path: string; data: Blob; mime: string })[],
  folder?: string
): Promise<({ path: string; replaced: boolean } | { path: string; error: string })[]> {
  const out: ({ path: string; replaced: boolean } | { path: string; error: string })[] = [];
  for (const f of files) {
    try {
      const r = 'text' in f ? await writeInWorkDir(conv, f.path, f.text, folder) : await writeBytesInWorkDir(conv, f.path, f.data, f.mime, folder);
      out.push({ path: f.path, replaced: r.replaced });
    } catch (e) {
      out.push({ path: f.path, error: e instanceof TranslatedError ? e.english : String(e) });
    }
  }
  return out;
}

/** Files attached to the conversation's messages: the model may read them, wherever they are */
function attachedIds(history: MessageRecord[]): Set<string> {
  return new Set(history.flatMap((m) => (m.attachments ?? []).map((a) => a.fileId)));
}

/** A file in the working folder by its path there (as given, then with the extension a text file gets) */
async function inDirAt(dir: string, ref: string): Promise<FileEntry | undefined> {
  if (!dir) return undefined;
  await fdb.listFiles();
  return atPath(dir + cleanFileName(ref, extOf(ref) || 'md'));
}

/** A file the model of a conversation may reach by its id: one in its working folder, or attached (else undefined) */
async function reachableById(convId: string, history: MessageRecord[], id: string): Promise<FileEntry | undefined> {
  const dir = workDirOf(convId);
  const f = await fdb.getFile(id);
  return f && ((dir && isInside(f.path, dir)) || attachedIds(history).has(f.id)) ? f : undefined;
}

/** A file the model of a conversation may reach: by id, or by path in its working folder (else undefined) */
async function readableFile(convId: string, history: MessageRecord[], ref: string): Promise<FileEntry | undefined> {
  return (await fdb.getFile(ref)) ? reachableById(convId, history, ref) : inDirAt(workDirOf(convId), ref);
}

/**
 * A file the conversation's model may move by its id (else undefined): one in its working folder, or one made in the
 * conversation while it lies in no other chat's working folder (that is theirs now)
 */
async function movableFile(convId: string, id: string): Promise<FileEntry | undefined> {
  const dir = workDirOf(convId);
  await ensureCatalog();
  const f = catalogFile(id);
  if (!f || (dir && isInside(f.path, dir))) return f;
  const others = conversations.value.some((c) => c.id !== convId && c.workDir && isInside(f.path, c.workDir));
  return f.conversationId === convId && !others ? f : undefined;
}

/**
 * Whether these messages show files made outside the working folder (an image or a video answer, generate_image's
 * card), which move_file may bring into the folder
 */
const showsMadeFiles = (msgs: MessageRecord[]) =>
  msgs.some((m) => m.parts.some((p) => p.type === 'file' || (p.type === 'tool' && !!(p.uiDetails as { fileIds?: string[] } | undefined)?.fileIds?.length)));

/**
 * A file this conversation's model may reach (in its working folder, or attached), for other features' tools: its path
 * as the model sees it, and its text, or the bytes of a file that is not text
 */
export async function conversationFile(conv: Conversation, history: MessageRecord[], ref: string): Promise<{ name: string; data: string | Blob } | undefined> {
  const f = await readableFile(conv.id, history, ref);
  const data = f && (f.kind === 'text' ? await fdb.readText(f.id) : await fdb.readBytes(f.id));
  return f && data !== null && data !== undefined ? { name: relativeTo(workDirOf(conv.id), f.path), data } : undefined;
}

/** A path as the model sees it: relative to the working folder (whole when outside it) */
const relativeTo = (dir: string, path: string) => (dir && isInside(path, dir) ? path.slice(dir.length) : path);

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
 * The skills' folders file tools and run_skill_script reach, given by the skills feature (provideSkillFolders): until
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
const listInWorkDir = async (dir: string) =>
  (await fdb.listFiles()).filter((f) => isInside(f.path, dir)).map((f) => ({ path: f.path.slice(dir.length), mime: f.mime, bytes: f.bytes }));

/**
 * The file tools of a conversation; messages: its history and the answer so far (a file it made or a skill it loaded
 * offers more of them)
 */
function fileTools(conv: Conversation, history: MessageRecord[], sees: boolean, messages: MessageRecord[]) {
  const dir = () => workDirOf(conv.id);
  /** A file the model may change: one in the working folder (one attached from outside is only read) */
  const inFolder = async (id: string) => {
    const f = await fdb.getFile(id);
    if (!f) throw new TranslatedError(() => t('tool.notFound'));
    if (!dir() || !isInside(f.path, dir())) throw new TranslatedError(() => t('tool.readOnly', { name: f.path }));
    if (f.kind !== 'text') throw new TranslatedError(() => t('tool.notText', { name: f.path, mime: f.mime }));
    return f;
  };
  const skillLoaded = [...loadedSkills(messages)].some((name) => skillFolders.list().some((s) => s.name === name));
  return makeFileTools(
    {
      workDir: dir,
      async fetch(url, signal) {
        const r = await fetchFromWeb(url, 'save', signal, await checkFetch(url, conv, history));
        const file = await saveFetched(r, conv);
        // Its own chunk (with DOMPurify), as when a page is read
        const { fileLinks } = await import('../../../lib/fetcher/page-text');
        return { file, links: fileLinks(r) };
      },
      write: (path, data, makes) => (typeof data === 'string' ? writeInWorkDir(conv, path, data, makes) : writeBytesInWorkDir(conv, path, data, data.type, makes)),
      byId: (id) => reachableById(conv.id, history, id),
      at: (path) => inDirAt(dir(), path),
      text: (f, previous) => (previous ? fdb.readText(f.id, 'previous') : textOf(f)),
      async bytes(f) {
        return (await fdb.readBytes(f.id)) ?? new Blob([], { type: f.mime });
      },
      async update(id, text, append) {
        return fdb.setText((await inFolder(id)).id, text, 'model', append);
      },
      list: async () => (dir() ? listInWorkDir(dir()) : []),
      async texts(pick) {
        const d = dir();
        const picked = d ? (await fdb.listFiles()).filter((f) => f.kind === 'text' && isInside(f.path, d) && pick(userPath(f.path))) : [];
        const texts = await fdb.readTexts(picked.map((f) => f.id));
        return Object.fromEntries(picked.map((f) => [userPath(f.path), texts.get(f.id) ?? '']));
      },
      search: searchTexts,
      async movable(id) {
        const f = await movableFile(conv.id, id);
        return f && { file: f, inFolder: !!dir() && isInside(f.path, dir()) };
      },
      move(id, to, makes) {
        return inWorkDir(conv.id, to, makes ?? '', async (dir, space) => {
          const full = dir + to;
          // Read inside the queue: an edit or a move waiting before this one is kept
          const f = await movableFile(conv.id, id);
          if (!f) throw new TranslatedError(() => t('tool.moveNotHere', { id }));
          if (!pathFree(full, space, id)) throw new TranslatedError(() => t('tool.moveTaken', { name: userPath(full) }));
          // A text file takes the type its new name says; any other keeps its own
          return fdb.putFile({ ...f, path: full, ...(f.kind === 'text' ? { mime: textMimeFromName(full) } : {}) });
        });
      },
      async remove(id) {
        const f = await fdb.getFile(id);
        if (!f || !dir() || !isInside(f.path, dir())) throw new TranslatedError(() => t('tool.readOnly', { name: f?.path ?? id }));
        await deleteFiles([id]);
      },
      async inspect(f, o, signal) {
        // Only what lies in the working folder, even when the page's site reaches above it
        const page = await pageOf(f, dir());
        const items = page.storage?.items() ?? {};
        // Its data as the user's preview has it (empty with o.freshStorage), but what it stores while being tried is not kept
        return inspectPage(await fdb.readText(f.id), { ...page, storage: { items: () => items, save: () => {} } }, { ...o, signal });
      },
      pathOf: (f) => (dir() && isInside(f.path, dir()) ? userPath(f.path) : undefined),
      syntax: (path, text) => syntaxProblem(path, text, parseInSandbox),
      skills: skillFolders
    },
    { madeFiles: showsMadeFiles(messages), skillLoaded, sees, ...(PAGE_API ? { pageApi: { web: PAGE_WEB } } : {}) }
  );
}

/**
 * run_skill_script, once a skill with files is loaded (in this answer too), whatever the file tools' setting says: it
 * runs any skill's script, in the working folder
 */
function scriptTools({ conv }: ToolProviderContext, messages: MessageRecord[]): Tool[] {
  const loaded = loadedSkills(messages);
  // A skill's folder lists its SKILL.md first: one with more has files
  if (!skillFolders.list().some((s) => loaded.has(s.name) && skillFolders.files(s.name).length > 1)) return [];
  const dir = () => workDirOf(conv.id);
  return [
    makeRunSkillScriptTool({
      workDir: dir,
      list: async () => (dir() ? listInWorkDir(dir()) : []),
      async read(path) {
        const f = atPath(dir() + path);
        const data = f && (f.kind === 'text' ? await fdb.readText(f.id) : await fdb.readBytes(f.id));
        return data ?? undefined;
      },
      skills: skillFolders,
      libraries: librariesFor,
      libraryNames: libraryNames(),
      run: runScript,
      ask: askToSave,
      save: (files, folder) => saveInWorkDir(conv, files, folder)
    })
  ];
}

/** Files of the working folder listed in the system prompt at most (the rest are found with list_files) */
const NOTE_FILES = 100;

/** The file tools for a reply (turn: the answer so far), when the settings let models use them */
const offered = ({ conv, history, model }: ToolProviderContext, turn?: MessageRecord) =>
  fileSettings.value.value.fileTools ? fileTools(conv, history, !!model?.capabilities.vision, turn ? [...history, turn] : history) : [];

registerToolProvider({
  id: 'files',
  label: () => t('files'),
  // Until the working folder exists only list_files, write_file, fetch_file, and move_file once the chat made files (in
  // this answer too); once a file made it, or a skill is loaded (in this answer too), all
  tools: (ctx) => offered(ctx),
  dynamicTools: (ctx, turn) => [...offered(ctx, turn), ...scriptTools(ctx, [...ctx.history, turn])],
  systemNote({ conv }) {
    const dir = workDirOf(conv.id);
    if (!fileSettings.value.value.fileTools) return undefined;
    if (!dir) return NO_FOLDER_NOTE;
    // The list is loaded with the conversation (below); while it loads, only the folder is named
    const files = fileList.value?.filter((f) => isInside(f.path, dir)).map((f) => ({ path: f.path.slice(dir.length), mime: f.mime, bytes: f.bytes })) ?? null;
    return filesNote(dir, files, NOTE_FILES);
  }
});

// The system note lists the working folder's files from the file list: loaded once a conversation with one is open
effect(() => {
  if (currentConv.value.workDir && !fileList.peek()) void refreshFiles();
});

// Once the data can be read (and after an import): the catalog loads (converting data in older shapes), conversations
// from before working folders get one (development only, goes before release), and paths two things share get a number
registerDataLoader(async () => {
  await fdb.listFiles();
  const moved = await moveIntoWorkDirs(conversations.value);
  if (moved.length) conversations.value = conversations.value.map((c) => moved.find((m) => m.id === c.id) ?? c);
  await renumberTakenPaths();
  if (fileList.peek()) await refreshFiles();
});
