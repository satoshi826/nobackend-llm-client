import { describe, expect, it } from 'vitest';
import type { Triple } from './numbers.ts';
import { AREAS, OBSTACLES, OPENING, PASSAGE, ROOM } from './room/things.ts';
import { START } from './state.ts';
import { inside as within, step } from './walk.ts';

const GROUND = { areas: AREAS, obstacles: OBSTACLES, most: 2.36 };

/** Where one ends who walks on by `by` a step */
const walk = (from: Triple, by: Triple, steps = 400): Triple => {
  let at = from;
  for (let i = 0; i < steps; i++) at = step(GROUND, at, by);
  return at;
};
const inside = ([x, , z]: Triple): boolean => OBSTACLES.some((thing) => Math.abs(x - thing.x) < thing.halfX && Math.abs(z - thing.z) < thing.halfZ);

describe('walking', () => {
  it('ends before the walls, whichever way one goes', () => {
    for (let i = 0; i < 16; i++) {
      const [x, , z] = walk(START.camera.position, [Math.sin(i) * 0.02, 0, Math.cos(i) * 0.02]);
      expect(x).toBeGreaterThan(ROOM.left);
      expect(x).toBeLessThan(ROOM.right);
      expect(z).toBeGreaterThan(PASSAGE.back);
      expect(z).toBeLessThan(ROOM.front);
    }
  });

  it('does not go through the sofa at sitting height, but slides along it', () => {
    const at = walk([-1.6, 0.7, -2.0], [0.008, 0, -0.02], 60);
    expect(inside(at)).toBe(false);
    expect(at[0]).toBeGreaterThan(-1.3);
  });

  it('passes over what is lower than the eye, and does not sink into it', () => {
    const over = walk([-1.5, 1.5, -0.4], [0, 0, -0.02], 50);
    expect(inside(over)).toBe(true);
    expect(walk(over, [0, -0.02, 0])[1]).toBeGreaterThan(0.62);
  });

  it('lets one out who is in a thing', () => {
    expect(inside(walk([-1.6, 0.3, -2.8], [0, 0, 0.02], 60))).toBe(false);
  });

  it('goes through the opening into the passage, and on behind the red wall', () => {
    const passage = walk([2, 1.5, 0], [0, 0, -0.02], 300);
    expect(passage[2]).toBeLessThan(PASSAGE.front - 1);
    expect(walk(walk(passage, [0, 0, 0.02], 40), [-0.02, 0, 0])[0]).toBeLessThan(OPENING.left - 1);
    expect(walk([0, 1.5, -2], [0, 0, -0.02])[2]).toBeGreaterThan(ROOM.back);
  });

  it('keeps the eye between the floor and the ceiling', () => {
    expect(walk(START.camera.position, [0, 0.02, 0])[1]).toBe(2.36);
    expect(walk(START.camera.position, [0, -0.02, 0])[1]).toBe(0.16);
  });

  it('keeps the ball in the room', () => {
    expect(within(AREAS, [9, -9, 0], 0.1)).toEqual([ROOM.right - 0.1, 0.1, 0]);
    expect(within(AREAS, [2, 1, -5], 0.1)).toEqual([2, 1, -5]);
  });
});
