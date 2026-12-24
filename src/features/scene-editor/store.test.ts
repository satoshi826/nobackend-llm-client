import { Document, NodeIO } from '@gltf-transform/core';
import { signal } from '@preact/signals';
import { describe, expect, it } from 'vitest';
import { readFileLight } from '../../lib/scene/gltf';
import { EMPTY_SCENE } from '../../lib/scene/model';
import { EditorStore } from './store';

/** A store with one box in it, selected */
async function withBox() {
  const store = new EditorStore();
  await store.addShape('box');
  const id = store.selected.value;
  if (!id) throw new Error('no box');
  return { store, id };
}

describe('EditorStore', () => {
  it('makes a drag one step of undo, and keeps the selection only while its object is there', async () => {
    const { store, id } = await withBox();
    const move = (x: number) => store.update((s) => ({ ...s, objects: { ...s.objects, [id]: { ...(s.objects[id] ?? fail()), translation: [x, 0.5, 0] } } }), `${id}:drag`);
    move(1);
    move(2);
    store.commit();
    store.undo();
    expect(store.state.objects[id]?.translation[0]).toBe(0);
    store.undo();
    expect(store.state.roots).toEqual([]);
    expect(store.selected.value).toBeNull();
  });

  it('takes back a drag under way, as if it had not begun', async () => {
    const { store, id } = await withBox();
    const before = store.history.value;
    store.update((s) => ({ ...s, objects: { ...s.objects, [id]: { ...(s.objects[id] ?? fail()), translation: [5, 0, 0] } } }), 'transform');
    store.cancel();
    expect(store.history.value).toBe(before);
    expect(store.models.object(id)?.position.x).toBe(before.present.scene.objects[id]?.translation[0]);
  });

  it('takes no edit while a model works on the scene, says that one was tried, and lets one under way end first', async () => {
    const writing = signal(false);
    const store = new EditorStore({ writing, stop: () => {} });
    await store.addShape('box');
    const id = store.selected.value ?? fail();
    const move = (x: number, key?: string) => store.update((s) => ({ ...s, objects: { ...s.objects, [id]: { ...(s.objects[id] ?? fail()), translation: [x, 0, 0] } } }), key);
    move(1, 'drag');
    writing.value = true;
    expect(store.locked.value).toBe(false);
    expect(move(2, 'drag')).toBe(true);
    store.commit();
    expect(store.locked.value).toBe(true);
    const { scene } = store.history.value.present;
    expect(store.tried.value).toBe(false);
    expect(move(3)).toBe(false);
    expect(store.tried.value).toBe(true);
    store.undo();
    await store.addShape('sphere');
    expect(store.history.value.present.scene).toBe(scene);
    // What is selected and seen is not the scene
    store.select(null);
    store.orbit([1, 2, 3], [0, 0, 0]);
    expect(store.selected.value).toBeNull();
    expect(store.view.value.position).toEqual([1, 2, 3]);
    // A number being typed is an edit under way too
    store.typing.value = true;
    expect(store.locked.value).toBe(false);
    store.typing.value = false;
    writing.value = false;
    store.undo();
    expect(store.state.objects[id]?.translation[0]).toBe(0);
  });

  it('brings back with undo the selection a step was made with; selecting alone is no step', async () => {
    const { store, id: a } = await withBox();
    await store.addShape('sphere');
    const b = store.selected.value ?? fail();
    const steps = store.history.value.past.length;
    store.setSelection({ ids: [a, b], active: b });
    expect(store.history.value.past.length).toBe(steps);
    store.remove(store.selection.value.ids);
    expect(store.state.roots).toEqual([]);
    expect(store.selection.value.ids).toEqual([]);
    store.undo();
    expect(store.state.roots).toEqual([a, b]);
    expect(store.selection.value).toEqual({ ids: [a, b], active: b });
  });

  it('drops an object to the floor straight down in the world, also under a scaled parent', async () => {
    // A triangle from y = 0 to 2 under a parent at y = 10, scaled to a tenth: its foot is at y = 10 in the world
    const doc = new Document();
    const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0])).setBuffer(doc.createBuffer());
    const child = doc.createNode('Child').setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', position)));
    const parent = doc.createNode('Parent').setTranslation([0, 10, 0]).setScale([0.1, 0.1, 0.1]).addChild(child);
    doc.getRoot().setDefaultScene(doc.createScene().addChild(parent));
    const store = new EditorStore();
    await store.add([new File([(await new NodeIO().writeBinary(doc)).slice()], 'm.glb')]);
    const id = Object.keys(store.state.objects).find((k) => store.state.objects[k]?.name === 'Child') ?? fail();
    store.dropToFloor([id]);
    // Ten metres down in the world is a hundred in the parent's terms
    expect(store.state.objects[id]?.translation[1]).toBeCloseTo(-100, 4);
  });

  it('opens clips that move different things as one, and keeps the choice of one in the file', async () => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const root = doc.createScene();
    for (const name of ['Ball', 'Door']) {
      const node = doc.createNode(name);
      root.addChild(node);
      const [input, output] = [doc.createAccessor().setBuffer(buffer).setArray(new Float32Array([0, 1])), doc.createAccessor().setBuffer(buffer).setType('VEC3').setArray(new Float32Array(6))];
      const sampler = doc.createAnimationSampler().setInput(input).setOutput(output);
      doc.createAnimation(name).addSampler(sampler).addChannel(doc.createAnimationChannel().setSampler(sampler).setTargetNode(node).setTargetPath('translation'));
    }
    const bytes = await new NodeIO().writeBinary(doc);
    expect((await readFileLight(bytes)).together).toBe(true);
    const store = new EditorStore();
    const open = async (file: Uint8Array) => (await store.open([new File([file.slice()], 'm.glb')]), store.state.animation.active);
    const saved = async () => new Uint8Array(await ((await store.save()) ?? new Blob()).arrayBuffer());
    expect(await open(bytes)).toBe('all');
    // The file does not say so, and is not made to
    expect((await new NodeIO().readBinary(await saved())).getRoot().listScenes()[0]?.getExtras()).toEqual({});
    store.update((s) => ({ ...s, animation: { ...s.animation, active: 1 } }));
    expect(await open(await saved())).toBe(1);
    store.update((s) => ({ ...s, animation: { ...s.animation, active: 'all' } }));
    expect(await open(await saved())).toBe('all');
    const video = new Uint8Array(await ((await store.saveClip()) ?? new Blob()).arrayBuffer());
    expect((await new NodeIO().readBinary(video)).getRoot().listAnimations().length).toBe(2);
  });

  it('writes the clip shown alone for a video, with the camera the file does not have', async () => {
    const { store, id } = await withBox();
    const clip = (name: string, x: number) => ({ name, length: 2, tracks: [{ target: { object: id, path: 'translation' as const }, keys: [{ time: 0, value: [0, 0, 0], ease: 'linear' as const }, { time: 2, value: [x, 0, 0], ease: 'linear' as const }] }], others: [] });
    store.update((s) => ({ ...s, animation: { ...s.animation, clips: [clip('A', 1), clip('A', 2)], active: 1 }, camera: EMPTY_SCENE.camera }));
    const glb = (await store.saveClip()) ?? fail();
    const root = (await new NodeIO().readBinary(new Uint8Array(await glb.arrayBuffer()))).getRoot();
    expect(root.listAnimations().map((a) => a.listSamplers().map((s) => s.getOutput()?.getElement(1, [])))).toEqual([[[2, 0, 0]]]);
    expect(root.listCameras().length).toBe(1);
    // The file read back is the same way cut down to the clip
    await store.open([new File([(await store.save()) ?? fail()], 'm.glb')]);
    expect(store.state.animation.clips.length).toBe(2);
    const again = (await store.saveClip()) ?? fail();
    expect((await new NodeIO().readBinary(new Uint8Array(await again.arrayBuffer()))).getRoot().listAnimations().length).toBe(1);
  });

  it('sets the shot to the view, focused on what the view looks at', async () => {
    const { store } = await withBox();
    store.view.value = { position: [0, 0, 4], target: [0, 0, 1], fovY: 20 };
    store.shotToView();
    expect(store.state.camera).toMatchObject({ position: [0, 0, 4], target: [0, 0, 1], fovY: 20, focusDistance: 3 });
  });

  it('keys a move made at a time once animated, and undoes keys as any edit', async () => {
    const { store, id } = await withBox();
    const animator = await store.loadAnimator();
    const at = (x: number) => store.update((s) => ({ ...s, objects: { ...s.objects, [id]: { ...(s.objects[id] ?? fail()), translation: [x, 0.5, 0] } } }));
    store.update((s) => animator.keyed(s, [{ object: id, path: 'translation' }], 0));
    store.seek(1);
    at(4);
    // The stored value stays; the scene shown is the key's, and half way it is half way
    expect(store.base.value.objects[id]?.translation[0]).toBe(0);
    expect(store.state.objects[id]?.translation[0]).toBe(4);
    store.seek(0.5);
    expect(store.state.objects[id]?.translation[0]).toBe(2);
    expect(store.models.object(id)?.position.x).toBe(2);
    store.undo();
    expect(store.base.value.animation.clips[0]?.tracks[0]?.keys).toHaveLength(1);
    expect(store.state.objects[id]?.translation[0]).toBe(0);
    store.redo();
    expect(store.state.objects[id]?.translation[0]).toBe(2);
  });

  it('focuses the shot through the middle of the object it follows, wherever that is', async () => {
    const { store, id } = await withBox();
    store.update((s) => ({ ...s, camera: { ...s.camera, position: [0, 0.5, 5], target: [0, 0.5, 0] } }));
    store.focusOn(id);
    expect(store.shot().focusDistance).toBeCloseTo(5, 5);
    store.update((s) => ({ ...s, objects: { ...s.objects, [id]: { ...(s.objects[id] ?? fail()), translation: [3, 0.5, 2] } } }));
    expect(store.shot().focusDistance).toBeCloseTo(3, 5);
    // Let go, the focus stays where it was
    store.focusOn(null);
    expect(store.shot().focusDistance).toBeCloseTo(3, 5);
  });

  it('says a scene that could not be written could not be saved, and gives no file', async () => {
    const { store } = await withBox();
    store.update((s) => ({ ...s, assets: [...s.assets, 'gone'] }));
    expect(await store.save()).toBeUndefined();
    expect(store.error.value).toMatchObject({ when: 'save', message: 'The model gone is missing' });
  });

  it("merges its file written elsewhere with the user's changes as one step of undo, the view and selection kept", async () => {
    const { store } = await withBox();
    const file = await store.save();
    if (!file) throw new Error('not saved');
    await store.open([new File([file], 'scene.glb')]);
    const since = store.base.value;
    await store.addShape('sphere');
    const view = store.view.value;
    const mine = store.base.value;
    // Written elsewhere: the file as it was, the box alone; the user's sphere stays, still selected
    await store.merge([new File([file], 'scene.glb')], since, true);
    expect(store.declined.value).toEqual([]);
    expect(store.changed.value).toEqual([]);
    expect(store.state.roots).toHaveLength(2);
    expect(store.selected.value && store.state.objects[store.selected.value]?.name).toBe('Sphere');
    expect(store.view.value).toBe(view);
    store.undo();
    expect(store.base.value).toBe(mine);
  });

  it('tells while a drag is under way', async () => {
    const { store, id } = await withBox();
    store.update((s) => ({ ...s, objects: { ...s.objects, [id]: { ...(s.objects[id] ?? fail()), translation: [1, 0, 0] } } }), `${id}:drag`);
    expect(store.editing.value).toBe(true);
    store.commit();
    expect(store.editing.value).toBe(false);
  });
});

function fail(): never {
  throw new Error('missing');
}
