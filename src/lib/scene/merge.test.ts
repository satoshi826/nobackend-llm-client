import { describe, expect, it } from 'vitest';
import { changesNote, displayed, mergeScenes, sameObjects, sceneChanges, withDeclined } from './merge';
import { MATERIAL_DEFAULTS } from './presets';
import { EMPTY_SCENE, PLAIN_OBJECT, reachable, type MaterialValues, type SceneObject, type SceneState, type Vec3 } from './model';

const object = (name: string, translation: Vec3, materials: string[] = [], parent: string | null = null, children: string[] = []): SceneObject => ({
  ...PLAIN_OBJECT,
  name,
  parent,
  children,
  translation,
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  materials,
  mesh: true
});

const oak = (asset: string, roughness: number): Record<string, MaterialValues> => ({
  [`${asset}/m0`]: { ...MATERIAL_DEFAULTS, name: 'Oak', baseColor: [0.6, 0.4, 0.2], roughness }
});

/** A table and a chair of one asset (as a file read gives them), the table holding a vase */
function room(asset: string, o: { table?: Vec3; chair?: Vec3; roughness?: number; fovY?: number } = {}): SceneState {
  return {
    ...EMPTY_SCENE,
    assets: [asset],
    objects: {
      [`${asset}/n0`]: object('Table', o.table ?? [0, 0, 0], [`${asset}/m0`], null, [`${asset}/n2`]),
      [`${asset}/n1`]: object('Chair', o.chair ?? [1, 0, 0], [`${asset}/m0`]),
      [`${asset}/n2`]: object('Vase', [0, 0.75, 0], [], `${asset}/n0`)
    },
    roots: [`${asset}/n0`, `${asset}/n1`],
    materials: oak(asset, o.roughness ?? 0.5),
    camera: { ...EMPTY_SCENE.camera, fovY: o.fovY ?? 35 }
  };
}

const at = (s: SceneState, name: string) => Object.entries(s.objects).find(([id, o]) => o.name === name && reachable(s).includes(id))?.[1];

describe('scene changes and merging', () => {
  it('tells what changed by names, not by ids', () => {
    const before = room('a1');
    const after = { ...room('a2', { chair: [2, 0, 0], roughness: 0.3 }) };
    expect(sceneChanges(before, after)).toEqual([
      { of: { kind: 'object', name: 'Chair' }, field: 'translation', from: [1, 0, 0], to: [2, 0, 0] },
      { of: { kind: 'material', name: 'Oak' }, field: 'roughness', from: 0.5, to: 0.3 }
    ]);
    const without = { ...after, roots: [after.roots[0] ?? ''] };
    expect(sceneChanges(after, without)).toEqual([{ of: { kind: 'object', name: 'Chair' }, field: 'removed', from: null, to: null }]);
  });

  it('tells the model what the user changed as the panels show it, and what is selected; nothing when nothing changed', () => {
    const before = room('a1');
    const turned = room('a2', { chair: [2, 0, 0], roughness: 0.3, fovY: 50 });
    const chair = turned.objects['a2/n1'];
    if (!chair) throw new Error('no chair');
    const after: SceneState = { ...turned, objects: { ...turned.objects, 'a2/n1': { ...chair, rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] } } };
    expect(changesNote('room.gltf', before, after, ['a2/n2'])).toBe(
      [
        'The user changed room.gltf in the editor since you last read or wrote it:',
        '- object "Chair": translation [1, 0, 0] → [2, 0, 0]',
        '- object "Chair": rotation [0, 0, 0]° → [0, 90, 0]°',
        '- material "Oak": roughness 0.5 → 0.3',
        '- camera: focal length 38 mm → 26 mm',
        'Selected in the editor: object "Table/Vase".',
        "Read the file again before changing it. Where you and the user change the same value, the user's value stays."
      ].join('\n')
    );
    expect(changesNote('room.gltf', before, room('a3'), ['a3/n0'])).toBe('');
  });

  it("takes the model's values, keeps the user's, and declines the model's where both changed one", () => {
    const base = room('a1');
    const ours = room('a1', { chair: [2, 0, 0], roughness: 0.3 });
    const theirs = room('b1', { table: [0, 0, 1], roughness: 0.8, fovY: 50 });
    const { scene, declined } = mergeScenes(base, ours, theirs);
    expect(at(scene, 'Table')?.translation).toEqual([0, 0, 1]);
    expect(at(scene, 'Chair')?.translation).toEqual([2, 0, 0]);
    expect(scene.materials['b1/m0']?.roughness).toBe(0.3);
    expect(scene.camera.fovY).toBe(50);
    expect(declined.map((d) => [d.of.name, d.field, d.mine, d.theirs])).toEqual([['Oak', 'roughness', 0.3, 0.8]]);
    expect(withDeclined(scene, declined).materials['b1/m0']?.roughness).toBe(0.8);
  });

  it("keeps the user's objects added and removed, and an object the model removed once the user changed it", () => {
    const base = room('a1');
    const ours: SceneState = {
      ...room('a1', { chair: [3, 0, 0] }),
      assets: ['a1', 'a2'],
      objects: { ...room('a1', { chair: [3, 0, 0] }).objects, 'a2/n0': object('Lamp', [0, 1, 0]) },
      roots: ['a1/n1', 'a2/n0']
    };
    const full = room('b1');
    const theirs: SceneState = { ...full, roots: ['b1/n0'] };
    const { scene, declined } = mergeScenes(base, ours, theirs);
    expect(at(scene, 'Table')).toBeUndefined();
    expect(at(scene, 'Lamp')?.translation).toEqual([0, 1, 0]);
    expect(at(scene, 'Chair')?.translation).toEqual([3, 0, 0]);
    expect(scene.assets).toEqual(['b1', 'a1', 'a2']);
    expect(declined.map((d) => [d.of.name, d.mine, d.theirs])).toEqual([['Chair', 'kept', 'removed']]);
    expect(sameObjects(ours, scene, ['a1/n1', 'a2/n0'])).toEqual(['a1/n1', 'a2/n0']);
  });

  it("keeps the user's object beside the model's of the same name, each with its own values", () => {
    const base = room('a1');
    const lamp = (asset: string, y: number): SceneState => ({
      ...room('a1'),
      assets: ['a1', asset],
      objects: { ...room('a1').objects, [`${asset}/n0`]: object('Lamp', [0, y, 0], [`${asset}/m0`]) },
      roots: ['a1/n0', 'a1/n1', `${asset}/n0`],
      materials: { ...room('a1').materials, ...oak(asset, y) }
    });
    const { scene, declined } = mergeScenes(base, lamp('u1', 0.25), lamp('t1', 0.75));
    const lamps = scene.roots.map((id) => scene.objects[id]).filter((o) => o?.name === 'Lamp');
    expect(lamps.map((o) => o?.translation[1])).toEqual([0.75, 0.25]);
    expect(scene.materials['t1/m0']?.roughness).toBe(0.75);
    expect(scene.materials['u1/m0']?.roughness).toBe(0.25);
    expect(declined).toEqual([]);
    // The model's scene with the user's lamp as the user left it (read after it was written back): it is not added again
    const again = mergeScenes(base, lamp('u1', 0.25), lamp('t2', 0.25)).scene;
    expect(again.roots.filter((id) => again.objects[id]?.name === 'Lamp')).toEqual(['t2/n0']);
  });

  it('shows values as the panels do: rotations in degrees, the field of view as a focal length, numbers to three places', () => {
    const half = Math.SQRT1_2;
    expect(displayed({ kind: 'object', name: 'Chair' }, 'rotation', [0, half, 0, half])).toEqual({ value: [0, 90, 0], unit: '°' });
    expect(displayed({ kind: 'object', name: 'Chair' }, 'rotation', [half, 0, 0, half])).toEqual({ value: [90, 0, 0], unit: '°' });
    expect(displayed({ kind: 'camera' }, 'fovY', 35)).toEqual({ value: 38, unit: 'mm' });
    expect(displayed({ kind: 'material', name: 'Oak' }, 'baseColor', [0.123456, 1, 0])).toEqual({ value: [0.123, 1, 0] });
  });

  it('finds the same objects in a scene read again', () => {
    expect(sameObjects(room('a1'), room('b1'), ['a1/n2', 'a1/n1'])).toEqual(['b1/n2', 'b1/n1']);
  });
});
