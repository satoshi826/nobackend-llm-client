import { expect, test } from 'vitest';
import { MeshData } from './mesh';
import { EdgeMap, Edges, Rows } from './rows';
import { Sides } from './sides';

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

test('what belongs to an edge is found from either vertex, in the order the edges came', () => {
  const map = new EdgeMap<string>().set(5, 2, 'a').set(1, 3, 'b').set(2, 5, 'c');
  expect([map.get(5, 2), map.get(3, 1), map.get(1, 2), map.values, map.edges.ends]).toEqual(['c', 'b', undefined, ['c', 'b'], [[2, 5], [1, 3]]]);
});

test('sides tell how many faces are on an edge, and the corners the first two run it from', () => {
  const me = new MeshData();
  for (let v = 0; v < 5; v++) me.addVert(v, 0, 0);
  me.addFaces([[0, 1, 2], [2, 1, 3], [1, 2, 4]]);
  const sides = new Sides(me);
  const shared = sides.edges.at(2, 1);
  expect([sides.count, sides.usesOf(1, 2), sides.usesOf(0, 1), sides.usesOf(0, 4), sides.facesOn(shared)]).toEqual([7, 3, 1, 0, [0, 1]]);
  expect([sides.first[shared], sides.second[shared], Array.from(sides.ofCorner.subarray(0, 4)), Array.from(sides.faceOf)]).toEqual([1, 3, [0, 1, 2, 1], [0, 0, 0, 1, 1, 1, 2, 2, 2]]);
  expect(new Sides(me, [1]).facesOn(0)).toEqual([1]);
});
