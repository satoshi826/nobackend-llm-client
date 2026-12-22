// A scene's file edited in the pane: what a model writes meanwhile is merged as its turn, taken back as one thing and
// written so, with the editor open or closed; and what is pointed at in it goes with the next message
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogFile, folderAt, resetCatalog } from '../../lib/db/catalog';
import { createBytes, readBytes, setContent } from '../../lib/db/files';
import { db, type Conversation, type MessageRecord } from '../../lib/db/schema';
import { readModel, makeShape } from '../../lib/scene/gltf';
import { currentConv, conversations, currentId } from '../../state/conversations';
import { draftOf } from '../../state/drafts';
import { messageSent, sceneNotesFor } from '../../state/pane';
import { EditorStore } from '../scene-editor';
import { pointAt, takePointed } from './state/pointed';
import { sceneSession } from './state/scene-session.on-use';
import { attachmentsTransform } from './transform';

vi.mock('./state/models.on-use', async (original) => ({ ...(await original<typeof import('./state/models.on-use')>()), keepPicture: async () => {} }));

const GLB = 'model/gltf-binary';
const file = (id: string) => catalogFile(id) ?? fail();
function fail(): never {
  throw new Error('missing');
}

/** A scene's file with a box in it, made by a model */
async function saved(id: string, path: string) {
  await createBytes({ id, path, mime: GLB, origin: { kind: 'made' }, by: 'model' }, new Blob([(await makeShape('box')).slice()], { type: GLB }));
  return id;
}

/** The model's next version of the file: read, changed and written, as its tools do */
async function modelWrites(id: string, change: (s: EditorStore) => unknown) {
  const store = new EditorStore();
  await store.open([new File([(await readBytes(id)) ?? fail()], 'scene.glb')]);
  await change(store);
  await setContent(id, (await store.save()) ?? fail(), GLB, 'model');
}
const move = (store: EditorStore, name: string, x: number) =>
  store.update((s) => ({ ...s, objects: Object.fromEntries(Object.entries(s.objects).map(([id, o]) => [id, o.name === name ? { ...o, translation: [x, 0, 0] as const } : o])) }));
/** Where each object of the file is, from left to right */
async function inFile(id: string) {
  const model = await readModel([{ name: 'scene.glb', bytes: new Uint8Array(await ((await readBytes(id)) ?? fail()).arrayBuffer()) }], 'x');
  const at: Record<string, number> = {};
  for (const r of model.roots) at[model.objects[r]?.name ?? ''] = Math.round((model.objects[r]?.translation[0] ?? 0) * 100) / 100;
  return at;
}
const settled = () => new Promise((r) => setTimeout(r, 30));

describe('a scene edited with a model', () => {
  beforeEach(async () => {
    await Promise.all(db().tables.map((t) => t.clear()));
    resetCatalog();
  });

  it("takes back a turn's versions as one thing in the file, the user's own edit kept, and tells the model so", async () => {
    const id = await saved('f1', 'Room/scene.glb');
    const session = sceneSession(id);
    await session.read();
    const { store } = session;
    messageSent('c1');
    await settled();
    await modelWrites(id, (s) => s.addShape('sphere'));
    await session.read();
    await modelWrites(id, (s) => move(s, 'Box', 3));
    await session.read();
    expect(store.changed.value.map((x) => [x.of.name, x.kinds])).toEqual([
      ['Sphere', ['added']],
      ['Box', ['moved']]
    ]);
    await store.addShape('plane');
    await session.write();
    store.takeBack();
    await session.write();
    session.tell();
    expect(Object.keys(await inFile(id)).sort()).toEqual(['Box', 'Plane']);
    expect((await inFile(id)).Box).toBe(0);
    messageSent('c1');
    const [note] = sceneNotesFor('c1');
    expect(note?.note('scene.glb')).toContain('The user took back what your last answer changed in scene.glb');
    // One step of undo, which brings the model's changes and their list back
    store.undo();
    expect(store.changed.value).toHaveLength(2);
  });

  it('shows what a model changed while the editor was closed, once it is opened again', async () => {
    const id = await saved('f2', 'Room/two.glb');
    await sceneSession(id).read();
    sceneSession(id).close();
    messageSent('c1');
    await settled();
    await modelWrites(id, (s) => move(s, 'Box', 2));
    const again = sceneSession(id);
    await again.read();
    expect(again.store.changed.value.map((x) => [x.of.name, x.kinds])).toEqual([['Box', ['moved']]]);
  });

  it("does not write over a model's version with an edit made before it was read", async () => {
    const id = await saved('f3', 'Room/three.glb');
    const session = sceneSession(id);
    await session.read();
    await session.store.addShape('sphere');
    await modelWrites(id, (s) => move(s, 'Box', 2));
    await session.write();
    expect(await inFile(id)).toMatchObject({ Box: 2 });
    expect(Object.keys(await inFile(id)).sort()).toEqual(['Box', 'Sphere']);
  });

  it('is no turn of a model when the user put an earlier version back', async () => {
    const id = await saved('f4', 'Room/four.glb');
    const session = sceneSession(id);
    await session.read();
    const first = (await readBytes(id)) ?? fail();
    await modelWrites(id, (s) => move(s, 'Box', 2));
    await session.read();
    await setContent(id, first, GLB, 'user');
    await session.read();
    expect(session.store.changed.value).toEqual([]);
  });

  it('tells with the next message what the user changed right after sending one, before it was written', async () => {
    const id = await saved('f9', 'Room/nine.glb');
    const session = sceneSession(id);
    await session.read();
    move(session.store, 'Box', 1);
    session.tell();
    messageSent('c1');
    move(session.store, 'Box', 2);
    await settled();
    await session.write();
    session.tell();
    messageSent('c1');
    expect(sceneNotesFor('c1').map((n) => n.note(n.path))).toContainEqual(expect.stringContaining('- object "Box": translation [1, 0, 0] → [2, 0, 0]'));
  });

  it('sends what is pointed at before the text, named by its path in the scene and the file’s', async () => {
    const id = await saved('f5', 'Room/five.glb');
    const conv: Conversation = { id: 'c1', title: 'c1', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [], workDirId: folderAt('Room/')?.id };
    conversations.value = [conv];
    currentId.value = 'c1';
    expect(currentConv.value.id).toBe('c1');
    await pointAt(file(id), ['Table/Vase']);
    const pointed = takePointed(conv) ?? fail();
    expect(draftOf('c1').pointed).toBeUndefined();
    const m: MessageRecord = { id: 'm1', conversationId: 'c1', parentId: null, role: 'user', parts: [{ type: 'text', text: 'Make this bigger' }], createdAt: 1, status: 'done', pointed };
    expect(attachmentsTransform(m, m.parts, [m])).toEqual([{ type: 'text', text: '[Selected in the 3D editor, meant by "this": object "Table/Vase" in /user/Room/five.glb]\n\nMake this bigger' }]);
  });
});
