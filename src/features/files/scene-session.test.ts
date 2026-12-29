// A scene's file edited in the pane: it is written when the user saves, and only that is told to the model; what a model
// writes meanwhile is merged as its turn, taken back as one thing, with the editor open or closed; and what is pointed
// at in it goes with the next message
import 'fake-indexeddb/auto';
import { NodeIO } from '@gltf-transform/core';
import { KHRLightsPunctual } from '@gltf-transform/extensions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogFile, folderAt, resetCatalog } from '../../lib/db/catalog';
import { createBytes, createFile, listVersions, MAX_FILE_BYTES, newFile, readBytes, setContent } from '../../lib/db/files';
import { db, type Conversation, type MessageRecord } from '../../lib/db/schema';
import { readModel, makeShape } from '../../lib/scene/gltf';
import { conversations } from '../../state/conversations';
import { currentConv, currentId } from '../../state/screen/open';
import { draftOf, takeDraft } from '../../state/drafts';
import { beginRun, endRun, runs } from '../../state/runs';
import { messageSent, sceneNotesFor } from '../../state/scene-notes';
import { contributedTools } from '../../state/tool-registry';
import type { ModelInfo, Transport } from '../../lib/providers/types';
import { fake } from '../../test-fakes';
import { EditorStore } from '../scene-editor';
import './state';
import { pointedOf } from './state/pointed';
import { pointAt } from './state/screen/attach';
import { anyUnsaved, sceneSession } from './state/scene-session.on-use';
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
    // After what sending wrote: a session reads and writes one at a time
    await session.read();
    await modelWrites(id, (s) => s.addShape('sphere'));
    await session.read();
    await modelWrites(id, (s) => move(s, 'Box', 3));
    await session.read();
    expect(store.changed.value.map((x) => [x.of.name, x.kinds])).toEqual([
      ['Sphere', ['added']],
      ['Box', ['moved']]
    ]);
    await store.addShape('plane');
    await session.save();
    store.takeBack();
    await session.save();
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
    await sceneSession(id).read();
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
    await session.save();
    expect(await inFile(id)).toMatchObject({ Box: 2 });
    expect(Object.keys(await inFile(id)).sort()).toEqual(['Box', 'Sphere']);
  });

  it("is locked from a running answer's write of its file until that answer ends, and its lock stops that answer", async () => {
    const { id } = await createFile(newFile({ id: 'f10', path: 'Room/ten.gltf', origin: { kind: 'made' }, text: '{}', by: 'model' }), '{}');
    const conv: Conversation = { id: 'c10', title: 'c10', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [], workDirId: folderAt('Room/')?.id };
    conversations.value = [conv];
    const { store } = sceneSession(id);
    const call = async (name: string, input: unknown) => {
      const tool = contributedTools({ conv, history: [], model: fake<ModelInfo>({ capabilities: { tools: true } }), messageId: 'm' }).find((x) => x.name === name) ?? fail();
      return tool.execute(tool.prepare(input), { signal: new AbortController().signal, toolCallId: 't', transport: fake<Transport>({}), authFor: () => undefined });
    };
    beginRun('c10');
    // Reading it, or writing another file, locks nothing
    await call('read_file', { path: '/user/Room/ten.gltf' });
    await call('write_file', { path: '/user/Room/notes.md', content: 'hi' });
    expect(store.locked.value).toBe(false);
    await call('write_file', { path: '/user/Room/ten.gltf', content: '{"asset":{}}' });
    expect(store.locked.value).toBe(true);
    store.writer?.stop();
    expect(runs.value.get('c10')?.signal.aborted).toBe(true);
    endRun('c10');
    expect(store.locked.value).toBe(false);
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

  it('writes the file and tells the model only once the user saves, each time as a version of its own', async () => {
    const id = await saved('f9', 'Room/nine.glb');
    const session = sceneSession(id);
    await session.read();
    const noted = () => {
      messageSent('c1');
      return sceneNotesFor('c1').flatMap((n) => (n.path === 'Room/nine.glb' ? [n.note(n.path)] : [])).join();
    };
    move(session.store, 'Box', 1);
    expect(session.unsaved.value).toBe(true);
    session.tell();
    expect(noted()).toBe('');
    session.close();
    await session.read();
    expect(await inFile(id)).toEqual({ Box: 0 });
    // The scene kept, also once another file is edited and a message sent
    await sceneSession(await saved('f9b', 'Room/other.glb')).read();
    noted();
    expect(sceneSession(id)).toBe(session);
    expect(anyUnsaved()).toBe(true);
    await session.save();
    expect(session.unsaved.value).toBe(false);
    expect(anyUnsaved()).toBe(false);
    move(session.store, 'Box', 2);
    await session.save();
    expect(await inFile(id)).toEqual({ Box: 2 });
    expect((await listVersions(id)).map((v) => v.by)).toEqual(['user', 'user', 'model']);
    expect(noted()).toContain('- object "Box": translation [0, 0, 0] → [2, 0, 0]');
    // Nothing to save makes no version
    expect(await session.save()).toBe(false);
    expect(await listVersions(id)).toHaveLength(3);
  });

  it('has nothing unsaved once the scene is again what was saved: undone, moved back, or discarded', async () => {
    const session = sceneSession(await saved('f11', 'Room/eleven.glb'));
    await session.read();
    const { store } = session;
    move(store, 'Box', 1);
    store.undo();
    expect(session.unsaved.value).toBe(false);
    move(store, 'Box', 1);
    move(store, 'Box', 0);
    expect(session.unsaved.value).toBe(false);
    await store.addShape('sphere');
    session.discard();
    expect(session.unsaved.value).toBe(false);
    expect(store.base.value.roots).toHaveLength(1);
    store.undo();
    expect(session.unsaved.value).toBe(true);
    expect(store.base.value.roots).toHaveLength(2);
  });

  it("keeps the user's unsaved changes unsaved as a model writes the file, and its version alone is nothing unsaved", async () => {
    const id = await saved('f12', 'Room/twelve.glb');
    const session = sceneSession(id);
    await session.read();
    await modelWrites(id, (s) => s.addShape('sphere'));
    await session.read();
    expect(session.unsaved.value).toBe(false);
    move(session.store, 'Box', 5);
    await modelWrites(id, (s) => move(move(s, 'Box', 1) ? s : fail(), 'Sphere', 2));
    await session.read();
    expect(session.unsaved.value).toBe(true);
    expect(session.store.declined.value.map((d) => d.field)).toEqual(['translation']);
    expect(await inFile(id)).toEqual({ Box: 1, Sphere: 2 });
    await session.save();
    expect(await inFile(id)).toEqual({ Box: 5, Sphere: 2 });
    // Taken back is unsaved too, until saved
    session.store.takeBack();
    expect(session.unsaved.value).toBe(true);
    // Discarded, the AI's changes are there again to take back
    session.discard();
    expect(session.unsaved.value).toBe(false);
    expect(session.store.changed.value.length).toBeGreaterThan(0);
  });

  it('puts an earlier version back over what was saved, and leaves what was not', async () => {
    const id = await saved('f13', 'Room/thirteen.glb');
    const session = sceneSession(id);
    await session.read();
    await session.store.addShape('sphere');
    const first = (await readBytes(id)) ?? fail();
    move(session.store, 'Box', 3);
    session.store.commit();
    await session.save();
    await setContent(id, first, GLB, 'user');
    await session.read();
    expect(session.unsaved.value).toBe(false);
    expect(session.store.base.value.roots).toHaveLength(1);
    await session.store.addShape('plane');
    await setContent(id, first, GLB, 'user');
    await session.read();
    expect(session.unsaved.value).toBe(true);
    expect(session.store.base.value.roots).toHaveLength(2);
  });

  it('sends what is pointed at before the text, named by its path in the scene and the file’s', async () => {
    const id = await saved('f5', 'Room/five.glb');
    const conv: Conversation = { id: 'c1', title: 'c1', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [], workDirId: folderAt('Room/')?.id };
    conversations.value = [conv];
    currentId.value = 'c1';
    expect(currentConv.value.id).toBe('c1');
    await pointAt(file(id), ['Table/Vase']);
    const pointed = pointedOf(takeDraft(conv.id), conv).pointed ?? fail();
    expect(draftOf('c1').pointed).toBeUndefined();
    const m: MessageRecord = { id: 'm1', conversationId: 'c1', parentId: null, role: 'user', parts: [{ type: 'text', text: 'Make this bigger' }], createdAt: 1, status: 'done', pointed };
    expect(attachmentsTransform(m, m.parts, [m])).toEqual([{ type: 'text', text: '[Selected in the 3D view, meant by "this": object "Table/Vase" in /user/Room/five.glb]\n\nMake this bigger' }]);
  });

  /** A scene as a model's script writes it: a box, a camera called view after it, and nothing of the editor's settings */
  async function scripted(id: string) {
    const doc = await new NodeIO().readBinary(await makeShape('box'));
    const view = doc.createNode('view').setTranslation([0, 1, 5]).setCamera(doc.createCamera('lens').setYFov(0.6).setExtras({ made: 'camera.mjs' }));
    doc.getRoot().listScenes()[0]?.addChild(view);
    await createBytes({ id, path: `Room/${id}.glb`, mime: GLB, origin: { kind: 'made' }, by: 'model' }, new Blob([(await new NodeIO().writeBinary(doc)).slice()], { type: GLB }));
    const session = sceneSession(id);
    await session.read();
    return session;
  }
  const written = async (id: string) => {
    const io = new NodeIO().registerExtensions([KHRLightsPunctual]);
    const { json } = await io.writeJSON(await io.readBinary(new Uint8Array(await ((await readBytes(id)) ?? fail()).arrayBuffer())));
    return { nodes: json.nodes?.map((n) => n.name), extras: json.scenes?.[0]?.extras, camera: json.cameras?.[0] };
  };
  const told = (id: string) => {
    sceneSession(id).tell();
    messageSent('c1');
    return sceneNotesFor('c1').flatMap((n) => (n.path === file(id).path ? [n.note('scene.glb')] : [])).join();
  };

  it('writes nothing the model is not told of: an object moved and moved back leaves the file as the model wrote it', async () => {
    const session = await scripted('f6');
    const before = await written('f6');
    expect(before).toMatchObject({ nodes: ['Box', 'view'], camera: { name: 'lens', extras: { made: 'camera.mjs' } } });
    move(session.store, 'Box', 3);
    await session.save();
    expect(await written('f6')).toEqual(before);
    move(session.store, 'Box', 0);
    await session.save();
    expect(await written('f6')).toEqual(before);
    expect(told('f6')).toBe('');
  });

  it('leaves a camera out that the model took from the file, unless the user moves it', async () => {
    const session = await scripted('f8');
    await setContent('f8', new Blob([(await makeShape('box')).slice()], { type: GLB }), GLB, 'model');
    await session.read();
    move(session.store, 'Box', 3);
    await session.save();
    expect((await written('f8')).nodes).toEqual(['Box']);
    expect(told('f8')).not.toContain('camera');
    session.store.update((s) => ({ ...s, camera: { ...s.camera, fStop: 2 } }));
    await session.save();
    expect((await written('f8')).nodes).toEqual(['Box', 'Camera']);
    expect(told('f8')).toContain('- camera: fStop 0 → 2');
  });

  it('says in the editor why the file could not be written, and writes it once it can be', async () => {
    const session = await scripted('f9');
    move(session.store, 'Box', 3);
    vi.spyOn(session.store, 'save').mockResolvedValueOnce(fake<Blob>({ size: MAX_FILE_BYTES + 1 }));
    await session.save();
    expect(session.store.error.value?.message).toContain('30.1 MB');
    expect(file('f9').current.by).toBe('model');
    await session.save();
    expect(session.store.error.value).toBeNull();
    expect(file('f9').current.by).toBe('user');
  });

  it('writes a setting once the user sets it, that one alone, and tells the model', async () => {
    const session = await scripted('f7');
    session.store.update((s) => ({ ...s, render: { ...s.render, exposure: 1 }, sun: { ...s.sun, azimuth: 90 } }));
    await session.save();
    expect(await written('f7')).toMatchObject({ nodes: ['Box', 'view', 'Sun'] });
    expect((await written('f7')).extras).toEqual({ render: { exposure: 1 } });
    // (the exposure before: the one a new scene's light asks for)
    expect(told('f7')).toContain('- sun: azimuth 35 → 90\n- render: exposure 0.5 → 1');
  });
});
