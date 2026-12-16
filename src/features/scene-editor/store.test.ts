import { Document, NodeIO } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';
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

  it('sets the shot to the view, focused on what the view looks at', async () => {
    const { store } = await withBox();
    store.view.value = { position: [0, 0, 4], target: [0, 0, 1], fovY: 20 };
    store.shotToView();
    expect(store.state.camera).toMatchObject({ position: [0, 0, 4], target: [0, 0, 1], fovY: 20, focusDistance: 3 });
  });

  it('says a scene that could not be written could not be saved, and gives no file', async () => {
    const { store } = await withBox();
    store.update((s) => ({ ...s, assets: [...s.assets, 'gone'] }));
    expect(await store.save()).toBeUndefined();
    expect(store.error.value).toMatchObject({ when: 'save', message: 'The model gone is missing' });
  });
});

function fail(): never {
  throw new Error('missing');
}
