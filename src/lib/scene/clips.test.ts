import { describe, expect, it } from 'vitest';
import { keyed, pose, withClip } from './animation';
import { activeClip, areTogether, firstShown, withMore } from './clips';
import { EMPTY_ANIMATION, EMPTY_SCENE, PLAIN_OBJECT, type Clip, type SceneState } from './model';

const moves = (name: string, object: string, length: number, to = 1): Clip => ({
  name,
  length,
  others: [],
  tracks: [{ target: { object, path: 'translation' }, keys: [{ time: 0, value: [0, 0, 0], ease: 'linear' }, { time: length, value: [to, 0, 0], ease: 'linear' }] }]
});
const thing = { ...PLAIN_OBJECT, parent: null, children: [], translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], materials: [], mesh: true } satisfies Omit<SceneState['objects'][string], 'name'>;
const [ball, door] = [moves('Ball', 'a', 2), moves('Door', 'b', 4)];
const scene: SceneState = { ...EMPTY_SCENE, objects: { a: { ...thing, name: 'Ball' }, b: { ...thing, name: 'Door' } }, roots: ['a', 'b'], animation: { ...EMPTY_ANIMATION, clips: [ball, door], active: 'all' } };
const at = (s: SceneState, time: number) => ['a', 'b'].map((id) => pose(s, time).objects[id]?.translation[0]);

describe('clips shown as one', () => {
  it('are those that move different things; of others the first is shown', () => {
    expect([[ball, door], [ball, moves('Hop', 'a', 1)], [ball], []].map(firstShown)).toEqual(['all', 0, 0, 0]);
    expect(areTogether([ball, { ...ball, tracks: [], others: [{ of: 'x', path: 'weights', interpolation: 'linear', times: [] }] }])).toBe(true);
  });

  it('play over the longest one, the others standing at their ends', () => {
    expect(activeClip(scene.animation)?.length).toBe(4);
    expect(at(scene, 1)).toEqual([0.5, 0.25]);
    expect(at(scene, 4)).toEqual([1, 1]);
  });

  it('are changed each in its own clip, a new track beside those of the same thing', () => {
    const { clips, active } = keyed(scene, [{ object: 'b', path: 'translation' }, { object: 'a', path: 'scale' }, { camera: 'position' }], 3).animation;
    expect(active).toBe('all');
    expect(clips.map((c) => [c.name, c.length, c.tracks.map((t) => ('path' in t.target ? t.target.path : 'camera'))])).toEqual([
      ['Ball', 3, ['translation', 'scale', 'camera']],
      ['Door', 4, ['translation']]
    ]);
    expect(clips[1]?.tracks[0]?.keys.length).toBe(3);
    const longer = withClip(scene.animation, (c) => ({ ...c, length: 6 }));
    expect(longer.clips.map((c) => c.length)).toEqual([2, 6]);
    expect(withClip(longer, (c) => ({ ...c, length: 1 })).clips.map((c) => c.length)).toEqual([1, 1]);
  });

  it('take in the clips of a model that is added, unless one was chosen', () => {
    expect(withMore({ ...EMPTY_ANIMATION, clips: [ball] }, [door]).active).toBe('all');
    expect(withMore({ ...scene.animation, active: 1 }, [moves('C', 'c', 1)]).active).toBe(1);
    expect(withMore(scene.animation, [moves('Hop', 'a', 1)]).active).toBe(0);
  });
});
