// Changes to paths in storage (one at a time: catalog.ts withTakenPaths): moving a folder with what it holds; and
// (development only, goes before the first release) giving conversations from before working folders one, by the
// folder's id.
import { db, type Conversation } from './schema';
import { seal } from './sealed';
import { allFiles, catalogSpace, folderAt, isTemporary, tree, userFs, withTakenPaths, type FileEntry } from './catalog';
import { makeFolder, putFile } from './files';
import { oldWorkDir } from './convert';
import { baseName, fitPath, folderNameFor, folderOf, freeFolder, isInside, pathKey } from '../paths';

/**
 * Give folder `from` ('a/b/') the path `to` ('c/'): its own entry changes, and everything inside it follows (its
 * folders and files keep their dates). The folders above `to` are made where they are not there. Refused (false) when
 * there is no such folder, or something else has the path `to`; throws (fitPath) when a path inside it would be too
 * deep or too long. Call it inside withTakenPaths
 */
export async function moveFolder(from: string, to: string): Promise<boolean> {
  const dir = folderAt(from);
  if (!dir) return false;
  const inside = [dir, ...tree.descendants(dir.id)];
  for (const n of inside) fitPath(to + tree.pathOf(n.id).slice(from.length));
  const there = tree.at(to);
  if ((there && there.id !== dir.id) || catalogSpace.ownerOf(pathKey(to.slice(0, -1)))) return false;
  const parent = folderOf(to.slice(0, -1));
  const above = parent ? await makeFolder(parent, isTemporary(dir.id)) : null;
  await userFs.commit([{ op: 'put', node: { ...dir, parent: above, name: baseName(to.slice(0, -1)) } }]);
  return true;
}

/**
 * Development only (goes before the first release): conversations stored with their working folder's path take the
 * folder's id instead (the folder made when nothing is in it). Returns the conversations it changed
 */
export async function convertWorkDirs(convs: Conversation[]): Promise<Conversation[]> {
  const changed: Conversation[] = [];
  await withTakenPaths(async () => {
    for (const c of convs) {
      const dir = oldWorkDir(c);
      if (dir === undefined || c.temporary) continue;
      const { workDir: _w, ...rest } = c as Conversation & { workDir?: string };
      const next: Conversation = { ...rest, ...(dir ? { workDirId: await makeFolder(dir) } : {}) };
      await db().conversations.put(await seal('conversations', next));
      changed.push(next);
    }
  });
  return changed;
}

/**
 * Development only (goes before the first release): give each stored conversation that has files, and no working
 * folder, one. When all its files sit in one top folder that holds nothing else, that folder is it, and nothing moves;
 * else they move into a folder named after the first of them (relative paths between them keep their shape). Images
 * stay where they are. Its files move first, then it is saved. Returns the conversations it changed
 */
export async function moveIntoWorkDirs(convs: Conversation[]): Promise<Conversation[]> {
  const changed: Conversation[] = [];
  await withTakenPaths(async () => {
    // Each conversation's files, gathered once (a conversation's moves change only its own files' paths)
    const byConversation = new Map<string, FileEntry[]>();
    for (const f of allFiles()) {
      if (!f.conversationId || isTemporary(f.id) || f.kind !== 'text') continue;
      const list = byConversation.get(f.conversationId);
      if (list) list.push(f);
      else byConversation.set(f.conversationId, [f]);
    }
    for (const c of convs) {
      if (c.workDirId || c.temporary) continue;
      const files = byConversation.get(c.id)?.sort((a, b) => a.createdAt - b.createdAt);
      if (!files) continue;
      const mine = new Set(files.map((f) => f.id));
      const top = files[0].path.slice(0, files[0].path.indexOf('/') + 1);
      const topOf = (p: string) => p.slice(0, p.indexOf('/') + 1);
      const ownTop =
        !!top &&
        files.every((f) => pathKey(topOf(f.path)) === pathKey(top)) &&
        allFiles().every((f) => mine.has(f.id) || !isInside(f.path, top));
      const folder = ownTop ? top : freeFolder(folderNameFor(files[0].path, c.createdAt), catalogSpace);
      if (!ownTop) for (const f of files) await putFile({ ...f, path: folder + f.path });
      const next = { ...c, workDirId: await makeFolder(folder) };
      await db().conversations.put(await seal('conversations', next));
      changed.push(next);
    }
  });
  return changed;
}
