// A .blend edited in the pane, with the bpy that reads and writes it: what the user saves goes into the version the
// scene was read from, so that what is taken back brings that version's own nodes and modifiers with it, and what a
// model writes meanwhile is merged with what was saved, not taken for a change of it
import 'fake-indexeddb/auto';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import blockUrl from '../../../scripts/e2e/block.blend?url&inline';
import { loadParts } from '../../../scripts/bpy-diff/run';
import { crc32, deflate, inflate } from '../../../sandbox/png';
import { unzstd } from '../../../sandbox/zstd';
import { packZstd } from '../../../sandbox/zstd-pack';
import * as part from '../../lib/bpy/blend/index';
import { edited, givenParts, shown } from '../../lib/bpy/index';
import { catalogFile, resetCatalog } from '../../lib/db/catalog';
import { createBytes, listVersions, readBytes, setContent } from '../../lib/db/files';
import { db } from '../../lib/db/schema';
import { messageSent, sceneNotesFor } from '../../state/scene-notes';
import type { EditorStore } from '../scene-editor';
import { sceneSession } from './state/scene-session.on-use';

const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const glb = (b: Uint8Array) => new Blob([b.slice()], { type: 'model/gltf-binary' });
const none = async () => new Map<string, Uint8Array>();
vi.mock('./state/models.on-use', async (original) => ({ ...(await original<typeof import('./state/models.on-use')>()), keepPicture: async () => {} }));
vi.mock('../../lib/sandbox/blend-view.on-use', async (original) => ({
  ...(await original<typeof import('../../lib/sandbox/blend-view.on-use')>()),
  blendModel: async (file: Blob) => {
    const r = await shown(part, await bytes(file), none);
    return 'glb' in r ? { glb: glb(r.glb), lost: r.lost } : r;
  },
  editedBlend: async (file: Blob, _: unknown, was: Blob, now: Blob) => {
    const r = await edited(part, await bytes(file), none, await bytes(was), await bytes(now));
    return { file: glb(r.file), untaken: r.untaken };
  }
}));

vi.stubGlobal('self', globalThis);
vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: () => {} }));
const BLOCK = Buffer.from(blockUrl.slice(blockUrl.indexOf(',') + 1), 'base64');
const MIME = 'application/octet-stream';
const fail = (): never => {
  throw new Error('missing');
};
/** Changes the object of a name, or the material */
const change = (store: EditorStore, name: string, x: number) =>
  store.update((s) => ({ ...s, objects: Object.fromEntries(Object.entries(s.objects).map(([id, o]) => [id, o.name === name ? { ...o, translation: [x, 0, 0] as const } : o])) }));
const tint = (store: EditorStore, name: string, color: readonly [number, number, number]) =>
  store.update((s) => ({ ...s, materials: Object.fromEntries(Object.entries(s.materials).map(([id, m]) => [id, m.name === name ? { ...m, baseColor: color } : m])) }));
const placeOf = (store: EditorStore, name: string) => Object.values(store.base.value.objects).find((o) => o.name === name)?.translation[0];
/** What the file is in bpy: each object with its modifiers and where it is, and the nodes of each material */
async function inBlend(id: string) {
  const { blend } = part.openBlend('/a.blend', await bytes((await readBytes(id)) ?? fail()));
  return {
    objects: Object.fromEntries(blend.objects.map((o) => [o.name, [Math.round(o.location[0] * 100) / 100, ...o.modifiers.map((m) => `${m.type} ${String(m.settings.get('segments'))}`)]])),
    // (one that nothing uses is not saved)
    nodes: Object.fromEntries(blend.materials.flatMap((m) => (m.name === 'Dots Stroke' ? [] : [[m.name, m.nodes.length]])))
  };
}
/** The model's next version, written as its script would: with bpy, from what the file has */
async function modelWrites(id: string, work: (blend: ReturnType<typeof part.openBlend>['blend']) => void) {
  const { blend } = part.openBlend('/a.blend', await bytes((await readBytes(id)) ?? fail()));
  work(blend);
  await setContent(id, glb(part.saveBlend(blend, { compress: false, moved: false }).bytes), MIME, 'model');
}
async function opened(id: string) {
  await createBytes({ id, path: `Room/${id}.blend`, mime: MIME, origin: { kind: 'made' }, by: 'model' }, new Blob([BLOCK]));
  const session = sceneSession(id);
  await session.read();
  return session;
}

beforeAll(async () => {
  givenParts({ ...(await loadParts()) }, { deflate, inflate, crc32, pack: packZstd, unpack: unzstd });
});
beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
});

it('puts what the user saves into the file, each time a version, its modifiers and nodes kept, and tells the model', async () => {
  const session = await opened('b1');
  const before = await inBlend('b1');
  change(session.store, 'Block', 3);
  await session.store.addShape('sphere');
  expect(await session.save()).toBe(true);
  expect(session.untaken.value).toEqual([]);
  const { objects, nodes } = await inBlend('b1');
  expect(objects).toMatchObject({ ...before.objects, Block: [3, ...(before.objects.Block ?? []).slice(1)], Sphere: [expect.any(Number)] });
  expect(nodes).toMatchObject(before.nodes);
  messageSent('c1');
  const [note] = sceneNotesFor('c1');
  expect(note?.note('b1.blend')).toContain('object "Block": translation');
  session.store.undo();
  session.store.undo();
  expect(await session.save()).toBe(true);
  expect(await inBlend('b1')).toEqual(before);
  expect((await listVersions('b1')).map((v) => v.by)).toEqual(['user', 'user', 'model']);
});

it("merges a model's version with what was saved, whose colour the file has in a picture by then, and takes it back whole", async () => {
  const session = await opened('b2');
  const { store } = session;
  const wood = Object.values(store.base.value.materials).find((m) => m.textures.some((t) => t.slot === 'baseColorTexture'))?.name ?? fail();
  tint(store, wood, [0.5, 1, 1]);
  await session.save();
  const saved = await inBlend('b2');
  messageSent('c1');
  await modelWrites('b2', (blend) => {
    const o = blend.objects.find((x) => x.name === 'Block') ?? fail();
    o.location = [2, 0, 0];
    // Its wood is drawn as before: the block has the size it had
    for (const m of o.modifiers) m.settings.set('segments', 1);
  });
  await session.read();
  expect(store.changed.value.map((x) => x.of.name)).toEqual(['Block']);
  expect(session.unsaved.value).toBe(false);
  expect(placeOf(store, 'Block')).toBeCloseTo(2);
  store.takeBack();
  expect(session.unsaved.value).toBe(true);
  expect(await session.save()).toBe(true);
  expect(await inBlend('b2')).toEqual(saved);
  expect(catalogFile('b2')?.current.by).toBe('user');
});
