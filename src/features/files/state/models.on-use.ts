// 3D models (.glb, .gltf): the files one needs to be shown, and the picture of it its file's card keeps; the 3D view of
// one for the user, and its views for a model (lib/sandbox/view-3d.on-use.ts). Loaded when a model is first shown or
// checked
import * as fdb from '../../../lib/db/files';
import { atPath, catalogFile, ensureCatalog, type FileEntry } from '../../../lib/db/catalog';
import { folderOf, isInside } from '../../../lib/paths';
import { isRecord } from '../../../lib/parse';
import { orbitPage, viewModel, type ModelFiles, type ModelViews, type OrbitLabels } from '../../../lib/sandbox/view-3d.on-use';
import { isModel, type Side, type Style } from '../../../lib/sandbox/view-3d-options';

/** A model's 3D view in the preview, with the labels of its controls; it gives its file's card a picture of it */
export async function modelView(f: FileEntry, labels: OrbitLabels) {
  return orbitPage(await modelFilesOf(f), labels, () => modelPicture(f.id));
}

/** A model seen from `views` (none: only its numbers), for preview_3d */
export async function modelViews(f: FileEntry, o: { views: Side[]; style: Style; size: number }, signal: AbortSignal): Promise<ModelViews> {
  return viewModel(await modelFilesOf(f), o, signal);
}

/**
 * A model and the files it names (a .gltf's buffers and images, by their paths from it), keyed by their paths from the
 * model's folder: nothing else of the folder, and nothing outside `within` when given. A resource not there is left
 * out, and the 3D view says so
 */
export async function modelFilesOf(f: FileEntry, within?: string): Promise<ModelFiles> {
  await ensureCatalog();
  const dir = folderOf(f.path);
  const own = await fdb.readStored(f.id);
  const files: Record<string, string | Blob> = {};
  const name = f.path.slice(dir.length);
  if (own !== null) files[name] = own;
  if (/\.gltf$/i.test(f.path) && own !== null) {
    for (const uri of resourcesOf(typeof own === 'string' ? own : await own.text())) {
      const at = atPath(`${dir}${uri}`);
      if (!at || (within !== undefined && !isInside(at.path, within))) continue;
      const data = await fdb.readStored(at.id).catch(() => null);
      if (data !== null) files[uri] = data;
    }
  }
  return { path: name, files };
}

/** The relative paths a .gltf names (its buffers' and images' uri), decoded; none for a broken file */
export function resourcesOf(json: string): string[] {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return [];
  }
  if (!isRecord(v)) return [];
  const out = new Set<string>();
  for (const list of [v.buffers, v.images]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const uri = isRecord(item) && typeof item.uri === 'string' ? item.uri : '';
      if (!uri || /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(uri)) continue;
      let path: string;
      try {
        path = decodeURIComponent(uri);
      } catch {
        continue;
      }
      if (path.split('/').some((s) => s === '..' || s === '.' || s === '')) continue;
      out.add(path);
    }
  }
  return [...out];
}

/**
 * A picture of the model's current version kept as its file's (its front view), if it has none: so a card that shows
 * that version shows it, though no 3D view of it was opened
 */
export async function keepPicture(id: string): Promise<void> {
  const f = catalogFile(id);
  if (!f || !isModel(f.path) || fdb.hasPageThumb(f)) return;
  const version = f.current.at;
  const r = await modelViews(f, { views: ['front'], style: 'shaded', size: 384 }, new AbortController().signal);
  if (r.image) await fdb.setPageThumb(id, version, await createImageBitmap(r.image));
}

/** Where a picture of a model's view goes, for its file's card, while it has none of its current version */
function modelPicture(id: string): ((view: ImageBitmap) => void) | undefined {
  const f = catalogFile(id);
  if (!f || !isModel(f.path) || fdb.hasPageThumb(f)) return undefined;
  const version = f.current.at;
  return (view) => void fdb.setPageThumb(id, version, view).catch(() => {});
}
