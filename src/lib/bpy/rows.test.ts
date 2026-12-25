import { expect, test } from 'vitest';
import { Edges, Rows } from './rows';

test('rows keeps each row once, in the order they came, with −0 as 0', () => {
  const rows = new Rows(2, 1);
  const keep = (a: number, b: number): number => {
    rows.floats.set([a, b], rows.next);
    return rows.keep();
  };
  expect([keep(1, 0), keep(2, 0), keep(1, -0), keep(0, 1)]).toEqual([0, 1, 0, 2]);
  // Past the room it began with
  for (let i = 0; i < 1000; i++) expect(keep(i / 7, 5)).toBe(3 + i);
  expect(keep(500 / 7, 5)).toBe(503);
  expect(Array.from(rows.part(0, 1).subarray(0, 3))).toEqual([1, 2, 0]);
});

test('edges are the same from either vertex', () => {
  const edges = new Edges();
  expect([edges.of(5, 2), edges.of(2, 5), edges.at(3, 2), edges.of(100000, 99999), edges.at(99999, 100000), edges.count]).toEqual([0, 0, -1, 1, 1, 2]);
});
