// What the room's makers put things into: shapes by material, joined at the end into one mesh each. Every renderer
// draws few large meshes faster than many small ones.
import { type BufferGeometry, Euler, type Material, Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Triple } from '../numbers.ts';

/** Where a shape is put: its place, its turn in radians round x, y and z, and its size */
export interface Put {
  at?: Triple;
  turn?: Triple;
  scale?: number | Triple;
}

const placed = ({ at = [0, 0, 0], turn = [0, 0, 0], scale = 1 }: Put): Matrix4 =>
  new Matrix4().compose(new Vector3(...at), new Quaternion().setFromEuler(new Euler(...turn, 'YXZ')), typeof scale === 'number' ? new Vector3(scale, scale, scale) : new Vector3(...scale));

export interface Kit {
  add(material: Material, shape: BufferGeometry, put?: Put): void;
  /** The same kit, everything put into it moved as one: a piece of furniture made round its own origin */
  group(put: Put): Kit;
}

export function createKit(): Kit & { meshes(): Mesh[] } {
  const parts = new Map<Material, BufferGeometry[]>();
  const within = (outer: Matrix4): Kit => ({
    add(material, shape, put = {}) {
      const geometry = (shape.index ? shape.toNonIndexed() : shape.clone()).applyMatrix4(placed(put)).applyMatrix4(outer);
      const list = parts.get(material) ?? [];
      parts.set(material, list);
      list.push(geometry);
    },
    group: (put) => within(outer.clone().multiply(placed(put)))
  });
  return {
    ...within(new Matrix4()),
    meshes() {
      return [...parts].map(([material, shapes]) => {
        const joined = mergeGeometries(shapes);
        if (!joined) throw new Error(`The shapes of ${material.name} do not have the same attributes`);
        const mesh = new Mesh(joined, material);
        mesh.name = material.name;
        // Light passes glass; a shadow map would make it a wall
        const clear = 'transmission' in material && material.transmission === 1;
        mesh.castShadow = !clear;
        mesh.receiveShadow = !clear;
        mesh.matrixAutoUpdate = false;
        return mesh;
      });
    }
  };
}
