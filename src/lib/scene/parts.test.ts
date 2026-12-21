import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';
import { placePart } from './parts';

/** A part: one object of one triangle `size` wide, its material called Wood */
function part(size: number, roughness = 0.5): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0])).setBuffer(buffer);
  const wood = doc.createMaterial('Wood').setRoughnessFactor(roughness);
  const mesh = doc.createMesh('Leg').addPrimitive(doc.createPrimitive().setAttribute('POSITION', position).setMaterial(wood));
  doc.getRoot().setDefaultScene(doc.createScene().addChild(doc.createNode('Leg').setMesh(mesh)));
  return doc;
}

const widthOf = (n: { listChildren(): { getMesh(): { listPrimitives(): { getAttribute(s: string): { getMax(t: number[]): number[] } | null }[] } | null }[] }) =>
  n.listChildren()[0]?.getMesh()?.listPrimitives()[0]?.getAttribute('POSITION')?.getMax([0, 0, 0])[0];

describe('placePart', () => {
  it('places a part under a node of its own that names its source', () => {
    const scene = new Document();
    const [holder] = placePart(scene, part(1), 'parts/chair.glb');
    expect(holder?.getName()).toBe('chair');
    expect(holder?.getExtras()).toEqual({ source: 'parts/chair.glb' });
    expect(scene.getRoot().getDefaultScene()?.listChildren()).toEqual([holder]);
    expect(holder && widthOf(holder)).toBe(1);
  });

  it('built again, replaces only what it is made of: the node keeps its place, and the scene its materials', () => {
    const scene = new Document();
    scene.createBuffer();
    const [holder] = placePart(scene, part(1), 'parts/chair.glb');
    holder?.setTranslation([2, 0, 1]).setName('Chair by the window');
    scene.getRoot().listMaterials()[0]?.setRoughnessFactor(0.9);
    const [again] = placePart(scene, part(2, 0.1), 'parts/chair.glb');
    expect(again).toBe(holder);
    expect(again?.getTranslation()).toEqual([2, 0, 1]);
    expect(again?.getName()).toBe('Chair by the window');
    expect(again && widthOf(again)).toBe(2);
    const root = scene.getRoot();
    expect(root.listNodes()).toHaveLength(2);
    expect(root.listMeshes()).toHaveLength(1);
    expect(root.listMaterials().map((m) => m.getRoughnessFactor())).toEqual([0.9]);
    expect(root.listScenes()).toHaveLength(1);
    // One buffer, the scene's: one .bin beside the .gltf
    expect(root.listBuffers()).toHaveLength(1);
    expect(root.listAccessors().every((a) => a.getBuffer() === root.listBuffers()[0])).toBe(true);
  });
});

describe('placePart under many holders', () => {
  it('built again, puts the part in the file once, shared by every node that holds it', () => {
    const scene = new Document();
    const top = scene.createScene();
    scene.getRoot().setDefaultScene(top);
    for (let i = 0; i < 20; i++) top.addChild(scene.createNode(`house-${i}`).setTranslation([i * 10, 0, 0]).setExtras({ source: 'parts/house.glb' }));
    const holders = placePart(scene, part(1), 'parts/house.glb');
    expect(holders).toHaveLength(20);
    const root = scene.getRoot();
    expect(root.listMeshes()).toHaveLength(1);
    expect(root.listMaterials()).toHaveLength(1);
    expect(root.listAccessors()).toHaveLength(1);
    expect(holders.every((h) => h.listChildren()[0]?.getMesh() === root.listMeshes()[0])).toBe(true);
  });
});
