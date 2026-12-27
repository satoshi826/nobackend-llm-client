// Meshes bound to others in Blender, as they come with a file
import { expect, test } from 'vitest';
import { identity } from '../math';
import type { SurfaceBind, CageBind } from '../mod-bound';
import { addModifier, evaluatedMesh } from '../modifiers';
import { Blend, Mesh, Obj } from '../scene';
import { writeBlend } from './file';
import { readBlendFile } from './read';
import { writeBlendFile } from './write';

function put(b: Blend, name: string, points: [number, number, number][], faces: number[][] = []): Obj & { data: Mesh } {
  const me = new Mesh();
  me.name = name;
  for (const p of points) me.data.addVert(...p);
  for (const f of faces) me.data.addFace(f);
  b.place(me);
  const o = Object.assign(new Obj(me), { data: me });
  o.name = name;
  b.place(o);
  b.scene.collection.objects.push(o);
  return o;
}

test('a mesh follows what it was bound to, and a file keeps the binding', () => {
  const b = new Blend();
  const ground = put(b, 'Ground', [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], [[0, 1, 2, 3]]);
  const [grass, cage] = [put(b, 'Grass', [[0.5, 1, 1], [1, 1, 0.5]]), put(b, 'Cage', [[0, 0, 0], [4, 0, 0]])];
  const on: SurfaceBind = {
    matrix: identity(), counts: [2, 4, 1],
    // On all corners, and on the first two and the middle
    parts: Float32Array.from([0, 1, 1, 1, 4, 0, 1, 2, 3, 0.375, 0.125, 0.125, 0.375, 1, 2, 0.5, 1, 4, 0, 1, 2, 3, 0, 0, 1])
  };
  addModifier(grass, 'On', 'SURFACE_DEFORM').settings.set('target', ground).set('bound', on);
  const within: CageBind = { matrix: identity(), cage: Float32Array.from([0, 0, 0, 4, 0, 0]), starts: Float32Array.from([0, 2, 3]), parts: Float32Array.from([0, 0.25, 1, 0.75, 1, 1]) };
  addModifier(grass, 'In', 'MESH_DEFORM').settings.set('object', cage).set('bound', within);
  const places = (o: Obj) => (o.data instanceof Mesh ? [...evaluatedMesh(o, o.data).co].map((x) => Math.round(x * 1e4) / 1e4) : []);
  expect(places(grass)).toEqual([0.5, 1, 1, 1, 1, 0.5]);
  // The ground stands up on its first side, and one end of the cage rises
  ground.data.data.co = Float32Array.from([0, 0, 0, 2, 0, 0, 2, 0, 2, 0, 0, 2]);
  cage.data.data.co = Float32Array.from([0, 0, 0, 4, 0, 1]);
  const moved = [0.5, -1, 1.75, 1, -0.5, 2];
  expect(places(grass)).toEqual(moved);

  const { blend, left } = readBlendFile(writeBlend(writeBlendFile(b).file));
  expect(left).toEqual([]);
  const again = blend.objects.find((o) => o.name === 'Grass');
  expect(again && places(again)).toEqual(moved);
  // With another number of vertices the target holds it no more
  ground.data.data.addVert(5, 5, 5);
  expect(places(grass)).toEqual([0.5, 1, 1.75, 1, 1, 1.5]);
});
