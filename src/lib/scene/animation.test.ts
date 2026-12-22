import { describe, expect, it } from 'vitest';
import { edited, keyed, keyTimes, movedKeys, pose, valueAt, withoutKeys } from './animation';
import { EMPTY_SCENE, PLAIN_OBJECT, type SceneObject, type SceneState, type Track } from './model';

const box: SceneObject = { ...PLAIN_OBJECT, name: 'Box', parent: null, children: [], translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], materials: [], mesh: true };
const scene: SceneState = { ...EMPTY_SCENE, objects: { b: box }, roots: ['b'] };
const close = (a: readonly number[], b: readonly number[]) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i] ?? NaN, 5));
};

/** The scene with a track of the box's translation */
const moving = (track: Partial<Track> = {}): SceneState => ({
  ...scene,
  animation: { ...scene.animation, clips: [{ name: 'A', length: 2, others: [], tracks: [{ target: { object: 'b', path: 'translation' }, keys: [{ time: 0, value: [0, 0, 0], ease: 'linear' }, { time: 1, value: [2, 0, 0], ease: 'linear' }], ...track }] }] }
});

describe('valueAt', () => {
  it('goes straight between keys and holds before the first and after the last', () => {
    const track = moving().animation.clips[0]?.tracks[0];
    if (!track) throw new Error('no track');
    close(valueAt(track, -1), [0, 0, 0]);
    close(valueAt(track, 0.25), [0.5, 0, 0]);
    close(valueAt(track, 5), [2, 0, 0]);
    close(valueAt({ ...track, keys: track.keys.map((k) => ({ ...k, ease: 'step' })) }, 0.99), [0, 0, 0]);
  });

  it('turns a rotation the shortest way at an even pace', () => {
    const s = Math.SQRT1_2;
    const track: Track = { target: { object: 'b', path: 'rotation' }, keys: [{ time: 0, value: [0, 0, 0, 1], ease: 'linear' }, { time: 1, value: [0, -s, 0, -s], ease: 'linear' }] };
    // 90° about +Y, written as its negative: half way is 45°, not the long way round
    close(valueAt(track, 0.5), [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)]);
  });

  it('follows glTF\'s cubic spline, its tangents per second', () => {
    const track: Track = {
      target: { camera: 'fovY' },
      keys: [
        { time: 0, value: [0], ease: 'spline', tangents: { in: [0], out: [0] } },
        { time: 2, value: [1], ease: 'spline', tangents: { in: [0], out: [0] } }
      ]
    };
    // With flat tangents, the middle is half way and the first quarter eases in
    close(valueAt(track, 1), [0.5]);
    close(valueAt(track, 0.5), [0.15625]);
  });
});

describe('pose', () => {
  it('gives the scene at a time, and the scene itself where nothing is animated', () => {
    expect(pose(scene, 1)).toBe(scene);
    close(pose(moving(), 0.5).objects.b?.translation ?? [], [1, 0, 0]);
  });
});

describe('edited', () => {
  const move = (x: number) => (s: SceneState): SceneState => ({ ...s, objects: { ...s.objects, b: { ...box, ...s.objects.b, translation: [x, 0, 0] } } });

  it('keys a change to an animated value at the time, keeping the stored value', () => {
    const next = edited(moving(), 0.5, move(5));
    expect(next.objects.b?.translation).toEqual([0, 0, 0]);
    expect(next.animation.clips[0]?.tracks[0]?.keys.map((k) => [k.time, k.value[0]])).toEqual([
      [0, 0],
      [0.5, 5],
      [1, 2]
    ]);
    // A key already there takes the new value
    expect(edited(next, 0.5, move(6)).animation.clips[0]?.tracks[0]?.keys[1]?.value).toEqual([6, 0, 0]);
  });

  it('changes what is not animated in the stored scene, and keys it only with auto key', () => {
    const turned = (s: SceneState): SceneState => ({ ...s, objects: { ...s.objects, b: { ...box, ...s.objects.b, scale: [2, 2, 2] } } });
    const plain = edited(moving(), 0.5, turned);
    expect(plain.objects.b?.scale).toEqual([2, 2, 2]);
    expect(plain.animation.clips[0]?.tracks).toHaveLength(1);
    const auto = edited(moving(), 0.5, turned, true);
    expect(auto.animation.clips[0]?.tracks.map((t) => t.target)).toEqual([
      { object: 'b', path: 'translation' },
      { object: 'b', path: 'scale' }
    ]);
    // A scene with no clip gets one at the first auto key
    expect(edited(scene, 1, move(3), true).animation.clips[0]).toMatchObject({ name: 'Animation', tracks: [{ keys: [{ time: 1, value: [3, 0, 0] }] }] });
  });

  it('leaves an edit of the keys alone, the values staying stored', () => {
    const next = edited(moving(), 0.5, (s) => ({ ...s, animation: withoutKeys(s.animation, [{ track: 'b:translation', time: 1 }]) }));
    expect(next.objects.b?.translation).toEqual([0, 0, 0]);
    expect(next.animation.clips[0]?.tracks[0]?.keys).toHaveLength(1);
  });

  it('keys the camera\'s values like an object\'s', () => {
    const camera: SceneState = { ...scene, animation: { ...scene.animation, clips: [{ name: 'A', length: 2, others: [], tracks: [{ target: { camera: 'focusDistance' }, keys: [{ time: 0, value: [3], ease: 'linear' }] }] }] } };
    const next = edited(camera, 1, (s) => ({ ...s, camera: { ...s.camera, focusDistance: 1 } }));
    expect(next.camera.focusDistance).toBe(EMPTY_SCENE.camera.focusDistance);
    expect(pose(next, 1).camera.focusDistance).toBe(1);
  });
});

describe('keys', () => {
  it('are made for the values the targets have then, in a new clip where there is none', () => {
    const next = keyed(moving(), [{ object: 'b', path: 'translation' }, { object: 'b', path: 'scale' }, { object: 'gone', path: 'scale' }], 0.5);
    const [translation, scale] = next.animation.clips[0]?.tracks ?? [];
    expect(translation?.keys[1]).toEqual({ time: 0.5, value: [1, 0, 0], ease: 'linear' });
    expect(scale?.keys).toEqual([{ time: 0.5, value: [1, 1, 1], ease: 'linear' }]);
    expect(next.animation.clips[0]?.tracks).toHaveLength(2);
    expect(keyed(scene, [{ camera: 'fStop' }], 0).animation.clips[0]?.name).toBe('Animation');
  });

  it('move together, not before 0, and one that lands on another takes its place', () => {
    const { animation, refs } = movedKeys(moving().animation, [{ track: 'b:translation', time: 0 }], 1);
    expect(animation.clips[0]?.tracks[0]?.keys).toEqual([{ time: 1, value: [0, 0, 0], ease: 'linear' }]);
    expect(refs).toEqual([{ track: 'b:translation', time: 1 }]);
    const early = movedKeys(moving().animation, [{ track: 'b:translation', time: 1 }], -3);
    expect(early.animation.clips[0]?.tracks[0]?.keys.map((k) => k.time)).toEqual([0]);
  });

  it('taken away all, take their track with them', () => {
    const gone = withoutKeys(moving().animation, [
      { track: 'b:translation', time: 0 },
      { track: 'b:translation', time: 1 }
    ]);
    expect(gone.clips[0]?.tracks).toEqual([]);
  });

  it('list their times once each', () => {
    expect(keyTimes(keyed(moving(), [{ camera: 'fStop' }], 1).animation.clips[0]?.tracks ?? [])).toEqual([0, 1]);
  });
});
