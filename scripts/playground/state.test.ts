import { describe, expect, it } from 'vitest';
import { readState, START, type State } from './state.ts';

describe('a saved state', () => {
  it('comes back from its JSON as it was', () => {
    const state: State = { ...START, way: 'three', camera: { position: [1, 1.5, -1], yaw: 200, pitch: 12, fov: 35 }, lights: { ...START.lights, ceiling: { on: true, level: 0.2 } }, exposure: { auto: false, ev: -0.4 }, size: { width: 640, height: 360 } };
    expect(readState(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it('takes the starting state for what is missing or no such value', () => {
    expect(readState(undefined)).toEqual(START);
    expect(readState({ way: 'other', camera: { position: ['x', 1], fov: null }, ball: { color: 'red', power: -2 }, size: { width: 0 } })).toEqual({ ...START, camera: { ...START.camera, position: [START.camera.position[0], 1, START.camera.position[2]] }, ball: { ...START.ball, power: 0 } });
  });

  it('reads a file from before the lamps had dimmers and the exposure its stops', () => {
    const { lights, exposure } = readState({ lights: { ceiling: true, lamp: false }, brightness: 1.5 });
    expect(lights).toEqual({ ...START.lights, ceiling: { on: true, level: START.lights.ceiling.level }, lamp: { on: false, level: START.lights.lamp.level } });
    expect(exposure).toEqual({ auto: true, ev: 1.5 });
  });
});
