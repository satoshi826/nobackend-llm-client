import { describe, expect, it } from 'vitest';
import { changesNote } from './merge';
import { MATERIAL_DEFAULTS } from './presets';
import { EMPTY_SCENE, PLAIN_OBJECT, type SceneObject, type SceneState, type Vec3 } from './model';
import { changedThings, changesLeft, marksOf, nextTurn, takeBack } from './turn';

/** A scene as a file read gives it: objects at the top by name, each where it is, all of one material */
function scene(asset: string, places: Record<string, Vec3>, color: Vec3 = [1, 1, 1]): SceneState {
  const ids = Object.keys(places).map((name) => `${asset}/${name}`);
  const objects = Object.entries(places).map(([name, translation]): [string, SceneObject] => [
    `${asset}/${name}`,
    { ...PLAIN_OBJECT, name, parent: null, children: [], translation, rotation: [0, 0, 0, 1], scale: [1, 1, 1], materials: [`${asset}/m0`], mesh: true }
  ]);
  return { ...EMPTY_SCENE, assets: [asset], objects: Object.fromEntries(objects), roots: ids, materials: { [`${asset}/m0`]: { ...MATERIAL_DEFAULTS, name: 'Paint', baseColor: color } } };
}
const moved = (s: SceneState, name: string, translation: Vec3): SceneState => {
  const id = s.roots.find((r) => s.objects[r]?.name === name) ?? '';
  const o = s.objects[id];
  return o ? { ...s, objects: { ...s.objects, [id]: { ...o, translation } } } : s;
};
const places = (s: SceneState): Record<string, Vec3 | undefined> => Object.fromEntries(s.roots.map((id) => [s.objects[id]?.name ?? '', s.objects[id]?.translation]));
const alike = () => false;

describe('what a model changed in a turn', () => {
  const before = scene('a', { Table: [0, 0, 0], Chair: [1, 0, 0], Vase: [0, 1, 0] });
  const after = scene('b', { Table: [0, 0, 2], Chair: [1, 0, 0], Lamp: [3, 0, 0] }, [1, 0, 0]);

  it('is told by thing, each with the ways it changed, and marked where it is and was', () => {
    const turn = nextTurn(null, before, after, (_, to) => to === 'b/Chair');
    const things = changedThings(changesLeft(turn, after));
    expect(things.map((x) => [x.of.name, x.kinds])).toEqual([
      ['Lamp', ['added']],
      ['Vase', ['removed']],
      ['Table', ['moved']],
      ['Paint', ['color']],
      ['Chair', ['shape']]
    ]);
    expect(marksOf(turn, things, after)).toEqual([
      { name: 'Lamp', kinds: ['added', 'color'], now: 'b/Lamp', was: null },
      { name: 'Vase', kinds: ['removed'], now: null, was: 'a/Vase' },
      { name: 'Table', kinds: ['moved', 'color'], now: 'b/Table', was: 'a/Table' },
      { name: 'Chair', kinds: ['color', 'shape'], now: 'b/Chair', was: null }
    ]);
  });

  it('counts only what is still as the model left it', () => {
    const turn = nextTurn(null, before, after, alike);
    const mine = moved(after, 'Table', [9, 0, 0]);
    expect(changedThings(changesLeft(turn, mine)).map((x) => x.of.name)).toEqual(['Lamp', 'Vase', 'Paint']);
    expect(changesLeft(turn, before)).toEqual([]);
  });

  it('is taken back whole, over several versions with the user’s edits between and since them kept', () => {
    const first = nextTurn(null, before, after, alike);
    // The user moves the chair; the model, which read that, moves the table again and adds a rug
    const between = moved(after, 'Chair', [5, 0, 0]);
    const second = scene('c', { Table: [0, 0, 4], Chair: [5, 0, 0], Lamp: [3, 0, 0], Rug: [0, 0, 0] }, [1, 0, 0]);
    const turn = nextTurn(first, between, second, alike);
    expect(changedThings(turn.changes).map((x) => x.of.name)).toEqual(['Lamp', 'Rug', 'Vase', 'Table', 'Paint']);
    const { takenBack } = takeBack(turn, second);
    expect(places(takenBack.scene)).toEqual({ Table: [0, 0, 0], Chair: [5, 0, 0], Vase: [0, 1, 0] });
    expect(takenBack.kept).toBe(0);
    expect(takenBack.scene.materials['a/m0']?.baseColor).toEqual([1, 1, 1]);
  });

  it('leaves what the user changed of it as the user left it, and says how much', () => {
    const turn = nextTurn(null, before, after, alike);
    const mine = moved(moved(after, 'Table', [9, 0, 0]), 'Lamp', [4, 0, 0]);
    const { takenBack } = takeBack(turn, mine);
    expect(places(takenBack.scene)).toEqual({ Table: [9, 0, 0], Chair: [1, 0, 0], Vase: [0, 1, 0], Lamp: [4, 0, 0] });
    expect(takenBack.kept).toBe(2);
    expect(changesLeft({ ...turn, takenBack }, takenBack.scene)).toEqual([]);
  });

  it('is told to the model as taken back, not as wishes of the user’s own', () => {
    const { takenBack } = takeBack(nextTurn(null, before, moved(before, 'Table', [0, 0, 2]), alike), moved(before, 'Table', [0, 0, 2]));
    expect(changesNote('room.gltf', moved(before, 'Table', [0, 0, 2]), takenBack.scene, [], true)).toBe(
      [
        'The user took back what your last answer changed in room.gltf in the editor. What differs from what you last read or wrote:',
        '- object "Table": translation [0, 0, 2] → [0, 0, 0]',
        "Read the file again before changing it. Where you and the user change the same value, the user's value stays."
      ].join('\n')
    );
  });

  it('counts an object added with its parts as one thing', () => {
    const whole = scene('d', { Table: [0, 0, 0], Chair: [1, 0, 0], Vase: [0, 1, 0], Cart: [0, 0, 0] });
    const cart = whole.objects['d/Cart'];
    if (!cart) throw new Error('no cart');
    const parts: SceneState = { ...whole, objects: { ...whole.objects, 'd/Cart': { ...cart, children: ['d/Wheel'] }, 'd/Wheel': { ...cart, name: 'Wheel', parent: 'd/Cart' } } };
    expect(changedThings(nextTurn(null, before, parts, alike).changes).map((x) => x.of.name)).toEqual(['Cart']);
  });
});
