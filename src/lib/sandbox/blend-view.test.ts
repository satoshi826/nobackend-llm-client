import { expect, it } from 'vitest';
import { lostSaid, parseLost, parseNoModel } from './blend-view.on-use';

it('takes from the page only what it may tell', () => {
  expect(parseLost(JSON.stringify([{ kind: 'modifier', name: 'Flag (Cloth)' }, { kind: 'other', name: 'x' }, { kind: 'font' }, 'x']))).toEqual([{ kind: 'modifier', name: 'Flag (Cloth)' }]);
  expect(parseLost('broken')).toEqual([]);
  expect([parseNoModel('{"why":"old","version":"4.5"}'), parseNoModel('{"why":"old","version":"<b>"}'), parseNoModel('{"error":"no"}'), parseNoModel(undefined)]).toEqual([
    { why: 'old', version: '4.5' },
    { why: 'broken', detail: '' },
    { why: 'broken', detail: 'no' },
    { why: 'heavy' }
  ]);
});

it('says in one line what a model is without, by kind, the first of many', () => {
  expect(lostSaid([])).toBe('');
  expect(lostSaid([{ kind: 'material', name: 'Wood' }, ...Array.from({ length: 14 }, (_, i) => ({ kind: 'modifier' as const, name: `m${i}` }))])).toMatch(/^Not shown of the \.blend, which Blender shows: modifiers: m0, .*m11 and 2 more; materials' nodes: Wood\.$/);
});
