// Changes to paths in storage (one at a time: catalog.ts withTakenPaths): moving a folder with what it holds.
import { catalogSpace, folderAt, isTemporary, tree, userFs } from './catalog';
import { makeFolder } from './files';
import { baseName, fitPath, folderOf, pathKey } from '../paths';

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
