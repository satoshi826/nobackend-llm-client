import { describe, expect, it } from 'vitest';
import { EMPTY_SCENE, type SceneState } from '../../lib/scene/model';
import { leftOut, sizeAt } from './VideoDialog';

describe('sizeAt', () => {
  it('keeps the shape at the shorter side, in even sides, none above the most', () => {
    expect(sizeAt({ width: 1280, height: 960 }, 720, 2048)).toEqual({ width: 960, height: 720 });
    expect(sizeAt({ width: 1080, height: 1920 }, 480, 2048)).toEqual({ width: 480, height: 854 });
    expect(sizeAt({ width: 3000, height: 1000 }, 1080, 2048)).toEqual({ width: 2048, height: 682 });
  });
});

describe('leftOut', () => {
  const lens = (camera: Partial<SceneState['camera']>, clips: SceneState['animation']['clips'] = []): SceneState => ({ ...EMPTY_SCENE, camera: { ...EMPTY_SCENE.camera, ...camera }, animation: { ...EMPTY_SCENE.animation, clips } });

  it('names the blur of a lens, still or animated, where the path tracer does not draw it, and an HDR picture that is not there', () => {
    const opening = lens({}, [{ name: 'A', length: 1, tracks: [{ target: { camera: 'fStop' }, keys: [] }], others: [] }]);
    for (const scene of [lens({ fStop: 2.8 }), opening]) {
      expect(leftOut(scene, { traced: false, picture: false })).toEqual(['blur']);
      expect(leftOut(scene, { traced: true, picture: false })).toEqual([]);
    }
    expect(leftOut(lens({}), { traced: false, picture: false })).toEqual([]);
    const room: SceneState = { ...EMPTY_SCENE, environment: { ...EMPTY_SCENE.environment, type: 'image' } };
    expect(leftOut(room, { traced: true, picture: false })).toEqual(['hdr']);
    expect(leftOut(room, { traced: true, picture: true })).toEqual([]);
  });
});
