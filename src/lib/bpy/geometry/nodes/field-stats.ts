// The nodes that say what the values of a field have in common over the elements of a group: their mean and median,
// the least and the most of them, and how far they are spread
import { at } from '../../math';
import { pick, type Field } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { rowOf, WIDTH } from '../set';
import { dataKind } from './input';
import { domainOf, onDomain } from './util';

/** One number of a row of them, each number of a value by itself */
type Of = (x: number[]) => number;

const mean: Of = (x) => x.reduce((a, b) => a + b, 0) / x.length;
const variance: Of = (x) => {
  const middle = mean(x);
  return mean(x.map((a) => (a - middle) ** 2));
};
const median: Of = (x) => {
  const sorted = x.toSorted((a, b) => a - b);
  return (at(sorted, Math.floor((x.length - 1) / 2)) + at(sorted, Math.floor(x.length / 2))) / 2;
};

/** A field that gives each element what is said of all the elements of its group */
function overGroups(c: NodeCall, of: Of): Field {
  const t = dataKind(c.prop('data_type'));
  const w = WIDTH[t];
  const [value, group] = [c.field('Value'), c.field('Group Index')];
  return onDomain(t, domainOf(c), (ctx) => {
    const [v, g] = [value.at(ctx), group.at(ctx)];
    const members = new Map<number, number[]>();
    for (let i = 0; i < ctx.n; i++) {
      const have = members.get(pick(g, i));
      if (have) have.push(i);
      else members.set(pick(g, i), [i]);
    }
    const a = rowOf(t, ctx.n);
    for (const some of members.values())
      for (let k = 0; k < w; k++) {
        const x = of(some.map((i) => pick(v, i, k)));
        for (const i of some) a[i * w + k] = x;
      }
    return a;
  });
}
const node = (outputs: Record<string, Of>): NodeFn => (c) => Object.fromEntries(Object.entries(outputs).map(([name, of]) => [name, overGroups(c, of)]));

export const FIELD_STATS: Record<string, NodeFn> = {
  GeometryNodeFieldAverage: node({ Mean: mean, Median: median }),
  GeometryNodeFieldMinAndMax: node({ Min: (x) => x.reduce((a, b) => Math.min(a, b)), Max: (x) => x.reduce((a, b) => Math.max(a, b)) }),
  GeometryNodeFieldVariance: node({ 'Standard Deviation': (x) => Math.sqrt(variance(x)), Variance: variance })
};
