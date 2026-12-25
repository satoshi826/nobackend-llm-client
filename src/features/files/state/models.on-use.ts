// 3D models (.glb, .gltf): the files one needs to be shown, and the picture of it its file's card keeps; the 3D view of
// one for the user, and its views for a model (lib/sandbox/view-3d.on-use.ts). Loaded when a model is first shown or
// checked
import { effect, type ReadonlySignal } from '@preact/signals';
import * as fdb from '../../../lib/db/files';
import { atPath, catalogFile, ensureCatalog, isTemporary, type FileEntry } from '../../../lib/db/catalog';
import { newId } from '../../../lib/db/repo';
import { baseName, folderOf } from '../../../lib/paths';
import { isRecord } from '../../../lib/parse';
import { settledIn } from '../../../lib/sandbox/client';
import { lookAt, orbitPage, parseViewSaid, teller, viewModel, type ModelFiles, type ModelViews, type OrbitLook, type ViewSaid } from '../../../lib/sandbox/view-3d.on-use';
import type { Viewing } from '../../../lib/scene/view-light';
import { isModel, type Over, type ViewsAsked } from '../../../lib/sandbox/view-3d-options';

/** How long the light stays where it is before it is taken to rest, in ms */
const RESTS_MS = 150;

/**
 * A model's 3D view in the preview, which shows it as `viewing` says and tells `heard` what it says; with what lookAt
 * reads of its file
 */
export async function modelView(f: FileEntry, look: OrbitLook, viewing: ReadonlySignal<Viewing>, heard: (said: ViewSaid) => void) {
  const files = await modelFilesOf(f);
  const seen = await lookAt(files);
  const { own } = seen;
  const shown = await orbitPage(files, look, !!own.sun?.on, {
    tell: (send) => {
      const told = teller(own);
      let shown: Viewing['direction'];
      let resting: ReturnType<typeof setTimeout> | undefined;
      let compared: number | undefined;
      const compare = async (at: number | undefined) => {
        compared = at;
        const other = at === undefined ? null : await modelFilesOf(f, at).catch(() => ({ path: '', files: {} }));
        if (compared === at) send({ other });
      };
      const end = effect(() => {
        const now = viewing.value;
        clearTimeout(resting);
        // While the light is turned its sky is a small one, and the whole one follows once it rests
        const turning = now.direction !== shown && now.direction !== undefined;
        shown = now.direction;
        send(told(now, turning));
        if (now.compare?.at !== compared) void compare(now.compare?.at);
        if (turning) resting = setTimeout(() => send(told(now)), RESTS_MS);
      });
      return () => {
        clearTimeout(resting);
        compared = undefined;
        end();
        // Who waits for a picture of a view that is gone gets none
        heard({ type: 'picture', picture: null });
      };
    },
    hear: (raw) => {
      const said = parseViewSaid(raw);
      if (said) heard(said);
    }
  });
  return { ...shown, ...seen };
}

/** A picture the user made of a model's view, saved beside it under its name */
export function savePicture(f: FileEntry, picture: Blob): Promise<FileEntry> {
  const name = `${baseName(f.path).replace(/\.[^.]*$/, '')}.png`;
  return fdb.storeBytes({ id: newId(), mime: 'image/png', origin: { kind: 'made' }, folder: folderOf(f.path), name, ...(f.conversationId ? { conversationId: f.conversationId } : {}) }, picture, isTemporary(f.id));
}

/** A model as its views see it, or its lines over a picture (none of either: only its numbers), for preview_3d */
export async function modelViews(f: FileEntry, { over, ...asked }: ViewsAsked & { over?: Over<FileEntry> }, signal: AbortSignal): Promise<ModelViews> {
  const picture = over && (await fdb.readBytes(over.picture.id));
  if (picture === null) return { report: '', missing: [], error: 'the picture is not stored in this browser' };
  return viewModel(await modelFilesOf(f), { ...asked, ...(over && picture ? { over: { ...over, picture } } : {}) }, signal);
}

/**
 * A model and the files it names (a .gltf's buffers and images, by their paths from it), keyed by their paths from the
 * model's folder: nothing else of the folder. A resource not there is left out, and the 3D view says so. then: as they
 * were at that version of the model
 */
export async function modelFilesOf(f: FileEntry, then?: number): Promise<ModelFiles> {
  await ensureCatalog();
  const dir = folderOf(f.path);
  // JSON takes no byte order mark
  const read = async (id: string) => {
    // What a model names is written before it is
    const version = then === undefined ? undefined : (await fdb.listVersions(id)).find((v) => v.at <= then)?.at;
    const c = then === undefined ? await fdb.readStored(id) : version === undefined ? null : ((await fdb.readVersion(id, version)) ?? null);
    return typeof c === 'string' ? c.replace(/^\ufeff/, '') : c;
  };
  const own = await read(f.id);
  const files: Record<string, string | Blob> = {};
  const name = f.path.slice(dir.length);
  if (own !== null) files[name] = own;
  if (/\.gltf$/i.test(f.path) && own !== null) {
    for (const uri of resourcesOf(typeof own === 'string' ? own : await own.text())) {
      const at = atPath(`${dir}${uri}`);
      if (!at) continue;
      const data = await read(at.id).catch(() => null);
      if (data !== null) files[uri] = data;
    }
  }
  return { path: name, files };
}

/**
 * A .gltf the user changed, written back with the files it names beside it (made where they are not there): each
 * file's new content is a version of its own, or, with `amend`, takes the place of the one the user wrote since
 * `since` (the .gltf's last write). The files it names go first, so a reader of the .gltf finds them there; none is written when one is too large
 */
export async function saveGltf(f: FileEntry, json: string, resources: Record<string, Uint8Array>, amend: boolean, since: number): Promise<FileEntry> {
  await ensureCatalog();
  const dir = folderOf(f.path);
  const blobs = Object.entries(resources).map(([uri, bytes]) => ({ uri, bytes, blob: new Blob([bytes.slice().buffer], { type: mimeOfResource(uri) }) }));
  fdb.checkSize(f.path, json);
  for (const { uri, blob } of blobs) fdb.checkSize(`${dir}${uri}`, blob);
  for (const { uri, bytes, blob } of blobs) {
    const at = atPath(`${dir}${uri}`);
    const there = at && catalogFile(at.id);
    if (!at || !there) {
      await fdb.createBytes({ id: newId(), path: `${dir}${uri}`, mime: blob.type, origin: { kind: 'made' }, by: 'user', ...(f.conversationId ? { conversationId: f.conversationId } : {}) }, blob);
      continue;
    }
    const was = await fdb.readBytes(at.id);
    if (was && (await sameBytes(was, bytes))) continue;
    await fdb.setContent(at.id, blob, blob.type, 'user', amend && there.current.by === 'user' && there.current.at >= since);
  }
  return fdb.setContent(f.id, json, 'model/gltf+json', 'user', amend);
}

const mimeOfResource = (uri: string) => (/\.png$/i.test(uri) ? 'image/png' : /\.jpe?g$/i.test(uri) ? 'image/jpeg' : /\.webp$/i.test(uri) ? 'image/webp' : 'application/octet-stream');

async function sameBytes(a: Blob, b: Uint8Array): Promise<boolean> {
  if (a.size !== b.byteLength) return false;
  const x = new Uint8Array(await a.arrayBuffer());
  return x.every((v, i) => v === b[i]);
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

/** A model's file that just came into view is given a picture of it, for its card, if it has none of that version */
export async function pictureShown(f: FileEntry, take: (size: { width: number; height: number }) => Promise<Blob | null>, stop: AbortSignal): Promise<void> {
  if (fdb.hasPageThumb(f)) return;
  await settledIn(stop);
  if (stop.aborted) return;
  const picture = await take({ width: 640, height: 480 });
  if (picture) await fdb.setPageThumb(f.id, f.current.at, await createImageBitmap(picture));
}
