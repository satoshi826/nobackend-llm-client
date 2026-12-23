import { describe, expect, it } from 'vitest';
import { EMPTY_SCENE, type SceneState, type Track, type TrackTarget } from '../../lib/scene/model';
import { leftOut, sizeAt } from './VideoDialog';

describe('sizeAt', () => {
  it('keeps the shape at the shorter side, in even sides, none above the most', () => {
    expect(sizeAt({ width: 1280, height: 960 }, 720, 2048)).toEqual({ width: 960, height: 720 });
    expect(sizeAt({ width: 1080, height: 1920 }, 480, 2048)).toEqual({ width: 480, height: 854 });
    expect(sizeAt({ width: 3000, height: 1000 }, 1080, 2048)).toEqual({ width: 2048, height: 682 });
  });
});

describe('leftOut', () => {
  const moving = (targets: TrackTarget[], o: Partial<SceneState> = {}): SceneState => ({
    ...EMPTY_SCENE,
    ...o,
    animation: { ...EMPTY_SCENE.animation, clips: [{ name: 'A', length: 1, tracks: targets.map((target): Track => ({ target, keys: [] })), others: [] }] }
  });

  it('names nothing for what a video plays', () => {
    expect(leftOut(moving([{ object: 'a', path: 'rotation' }, { camera: 'position' }, { sun: 'elevation' }]))).toEqual([]);
  });

  it('names what stays still in it, and what of the look it goes without', () => {
    expect(leftOut(moving([{ material: 'm', path: 'opacity' }, { sun: 'color' }, { camera: 'fovY' }]))).toEqual(['materials', 'lights', 'lens']);
    expect(leftOut(moving([], { camera: { ...EMPTY_SCENE.camera, fStop: 2.8 }, environment: { ...EMPTY_SCENE.environment, type: 'image' } }))).toEqual(['blur', 'hdr']);
  });
});
