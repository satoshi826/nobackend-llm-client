import { expect, it } from 'vitest';
import { partsOf } from './named-parts';

it('names what there is to see by the path of its names, the second of a name by its number', () => {
  const nodes = [
    { name: 'Table', children: [1, 2, 3] },
    { name: 'Leg', mesh: 0 },
    { name: 'Leg', mesh: 0 },
    { name: 'Empty' },
    { children: [5] },
    { name: 'Bone' },
    { mesh: 1 },
    { name: 'Loop', mesh: 0, children: [7] }
  ];
  const parts = partsOf({ nodes, meshes: [{}, { name: 'Lamp' }], skins: [{ joints: [5] }], scenes: [{ nodes: [0, 4, 6, 7, 99] }] });
  expect(parts.map((p) => [p.node, p.path, p.depth])).toEqual([
    [0, 'Table', 0],
    [1, 'Table/Leg', 1],
    [2, 'Table/Leg#2', 1],
    [4, 'Object 5', 0],
    [5, 'Object 5/Bone', 1],
    [6, 'Lamp', 0],
    [7, 'Loop', 0]
  ]);
  expect(partsOf({})).toEqual([]);
});
