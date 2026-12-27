import { describe, expect, it } from 'vitest';
import { createBox } from './index.ts';
import { around, BOX, first, NAMES, readBox, START } from './state.ts';

describe('the box', () => {
  it('reads back what it saves, and starts anew where a file says nothing', () => {
    const moved = { ...START, places: { ...START.places, gold: [1, 2, 3] } };
    expect(readBox(JSON.parse(JSON.stringify(moved)))).toEqual(moved);
    expect(readBox(null)).toEqual(START);
  });

  it('puts everything within its walls at first', () => {
    const { places } = first();
    for (const name of NAMES) {
      const [[x, y, z], [halfX, halfY, halfZ]] = [places[name], around(name)];
      expect(x - halfX, name).toBeGreaterThan(BOX.left);
      expect(x + halfX, name).toBeLessThan(BOX.right);
      expect(y - halfY, name).toBeGreaterThanOrEqual(-1e-9);
      expect(y + halfY, name).toBeLessThan(BOX.high);
      expect(z - halfZ, name).toBeGreaterThan(BOX.back);
      expect(z + halfZ, name).toBeLessThan(BOX.front);
    }
  });

  it.each(['lamps', 'glow'] as const)('has everything to be moved, by its name, and counts what changes (%s)', (light) => {
    const box = createBox(light);
    expect(box.movers.map(({ name }) => name).toSorted()).toEqual([...NAMES].toSorted());
    box.follow(START);
    const before = { ...box.versions };
    const state = structuredClone(START);
    for (const name of NAMES) state.places[name] = [0.5, 1, 0.25];
    box.follow(state);
    expect(box.versions).toEqual({ ...before, places: before.places + 1 });
    for (const { name, matrixWorld } of box.movers) expect([...matrixWorld.elements].slice(12, 15), name).toEqual([0.5, 1, 0.25]);
  });
});
