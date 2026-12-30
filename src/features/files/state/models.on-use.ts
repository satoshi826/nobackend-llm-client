// 3D models (.glb, .gltf, .blend): the files one needs to be shown, and the picture of it its file's card keeps; the 3D view of
// one for the user, and its views for a model (lib/sandbox/view-3d.on-use.ts). Loaded when a model is first shown or
// checked
import { effect, type ReadonlySignal } from '@preact/signals';
import * as fdb from '../../../lib/db/files';
import { atPath, catalogFile, ensureCatalog, isTemporary, type FileEntry } from '../../../lib/db/catalog';
import { newId } from '../../../lib/db/repo';
import { baseName, folderOf, isInside } from '../../../lib/paths';
import { isRecord } from '../../../lib/parse';
import { settledIn } from '../../../lib/sandbox/client';
import { canTrace, heardLost, lookAt, orbitPage, parseViewSaid, teller, tracerTold, viewModel, readerSoon, type ModelFiles, type ModelViews, type OrbitLook, type ViewSaid } from '../../../lib/sandbox/view-3d.on-use';
import { exportBlend, firstOfBlend, shownBlend } from './blend.on-use';
import type { SandboxPage } from '../../../lib/sandbox/client';
import type { Lost } from '../../../lib/sandbox/blend-view.on-use';
import type { Viewing } from '../../../lib/scene/view-light';
import { isBlend, isModel, type Over, type ViewsAsked } from '../../../lib/sandbox/view-3d-options';

/** How long the light stays where it is before it is taken to rest, in ms */
const RESTS_MS = 150;

/** A model with what lookAt reads of its file */
async function opened(f: FileEntry) {
  const { glb, lost = [], whole } = isBlend(f.path) ? await firstOfBlend(f) : {};
  const files: ModelFiles = glb ? blendFiles(glb) : await modelFilesOf(f);
  return { glb, files, lost, whole, seen: await lookAt(files) };
}

/**
 * A model's 3D view in the preview, which shows it as `viewing` says and tells `heard` what it says; with what lookAt
 * reads of its file. A .blend is shown before the pictures of its materials are drawn: whole then resolves to what that
 * view is without, once it has them, and it says 'shown' again. begin: is given the view of a .blend at once, to get
 * ready in the page while the model is made
 */
export async function modelView(f: FileEntry, look: OrbitLook, viewing: ReadonlySignal<Viewing>, heard: (said: ViewSaid) => void, begin?: (view: { html: string; page: SandboxPage }) => void) {
  if (isBlend(f.path)) readerSoon();
  const model = Promise.all([opened(f), canTrace()]);
  // One that fails is told of below, also where the page alone is waited for first
  model.catch(() => {});
  const early = isBlend(f.path) && !!begin;
  const now = early ? undefined : (await model)[0];
  const shown = await orbitPage(now?.files, look, !!now?.seen.own.sun?.on, {
    tell: (send) => {
      let shown: Viewing['direction'];
      let resting: ReturnType<typeof setTimeout> | undefined;
      // The path tracer's modules, fetched and told once the user chooses its style
      let tracer = false;
      let ended = false;
      let end = () => {};
      const start = ({ glb, whole, seen: { own } }: Awaited<ReturnType<typeof opened>>) => {
        if (ended) return;
        const told = teller(own);
        if (early) send({ model: glb, sunInFile: !!own.sun?.on });
        end = effect(() => {
          const now = viewing.value;
          if (now.style === 'traced' && !tracer) {
            tracer = true;
            void tracerTold().then(
              (files) => files && !ended && send({ tracer: files }),
              () => (tracer = false)
            );
          }
          clearTimeout(resting);
          // While the light is turned its sky is a small one, and the whole one follows once it rests
          const turning = now.direction !== shown && now.direction !== undefined;
          shown = now.direction;
          send(told(now, turning));
          if (turning) resting = setTimeout(() => send(told(now)), RESTS_MS);
        });
        void whole?.then((x) => !ended && send({ model: x.glb, better: true }), () => {});
      };
      if (now) start(now);
      // Who asked for the view has what is returned below before the page can say anything of the model
      else void model.then(([x]) => start(x), () => {});
      return () => {
        ended = true;
        clearTimeout(resting);
        end();
        // Who waits for a picture of a view that is gone gets none
        heard({ type: 'picture', picture: null });
      };
    },
    hear: (raw) => {
      heardLost(raw);
      const said = parseViewSaid(raw);
      if (said) heard(said);
    }
  });
  if (early) begin(shown);
  const [{ seen, lost, whole }, traces] = await model;
  return { ...shown, ...seen, lost, whole: whole?.then((x) => x.lost), traces };
}

/** A picture the user made of a model's view, saved beside it under its name */
export function savePicture(f: FileEntry, picture: Blob): Promise<FileEntry> {
  const name = `${baseName(f.path).replace(/\.[^.]*$/, '')}.png`;
  return fdb.storeBytes({ id: newId(), mime: 'image/png', origin: { kind: 'made' }, folder: folderOf(f.path), name, ...(f.conversationId ? { conversationId: f.conversationId } : {}) }, picture, isTemporary(f.id));
}

export { exportBlend, shownBlend };

const blendFiles = (glb: Blob): ModelFiles => ({ path: 'model.glb', files: { 'model.glb': glb } });

/** within: the folder outside which no file a .blend names is read. A model as its views see it, or its lines over a picture (none of either: only its numbers), for preview_3d */
export async function modelViews(f: FileEntry, { over, ...asked }: ViewsAsked & { over?: Over<FileEntry> }, signal: AbortSignal, within?: string): Promise<ModelViews & { lost: Lost[] }> {
  const picture = over && (await fdb.readBytes(over.picture.id));
  if (picture === null) return { report: '', missing: [], lost: [], error: 'the picture is not stored in this browser' };
  const { lost, ...files } = await modelFilesOf(f, within);
  return { ...(await viewModel(files, { ...asked, ...(over && picture ? { over: { ...over, picture } } : {}) }, signal)), lost };
}

/**
 * A model and the files it names (a .gltf's buffers and images, by their paths from it), keyed by their paths from the
 * model's folder: nothing else of the folder, and nothing outside `within` when given. A resource not there is left
 * out, and the 3D view says so. A .blend is the model made of it, and lost: what that is without
 */
export async function modelFilesOf(f: FileEntry, within?: string): Promise<ModelFiles & { lost: Lost[] }> {
  if (isBlend(f.path)) {
    const { glb, lost } = await shownBlend(f, within);
    return { ...blendFiles(glb), lost };
  }
  await ensureCatalog();
  const dir = folderOf(f.path);
  // JSON takes no byte order mark
  const read = async (id: string) => {
    const c = await fdb.readStored(id);
    return typeof c === 'string' ? c.replace(/^\ufeff/, '') : c;
  };
  const own = await read(f.id);
  const files: Record<string, string | Blob> = {};
  const name = f.path.slice(dir.length);
  if (own !== null) files[name] = own;
  if (/\.gltf$/i.test(f.path) && own !== null) {
    for (const uri of resourcesOf(typeof own === 'string' ? own : await own.text())) {
      const at = atPath(`${dir}${uri}`);
      if (!at || (within !== undefined && !isInside(at.path, within))) continue;
      const data = await read(at.id).catch(() => null);
      if (data !== null) files[uri] = data;
    }
  }
  return { path: name, files, lost: [] };
}

/**
 * A .gltf the user changed, written back with the files it names beside it (made where they are not there). The
 * files it names go first, so a reader of the .gltf finds them there; none is written when one is too large
 */
export async function saveGltf(f: FileEntry, json: string, resources: Record<string, Uint8Array>): Promise<FileEntry> {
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
    await fdb.setContent(at.id, blob, blob.type, 'user');
  }
  return fdb.setContent(f.id, json, 'model/gltf+json', 'user');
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
