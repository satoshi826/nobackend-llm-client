// Lists: values in a row, made of a field, of a text, of a closure called for each, or put together one by one
import { unsupported } from '../../scene';
import { constant, convert, ctxOf, each, Field, full, pick, valuesOn } from '../field';
import { Closure, List, Thing, type NodeCall, type NodeFn, type Out, type Value } from '../node';
import { blank } from '../ops';
import { Cloud, rowOf, WIDTH, type Comp, type Domain } from '../set';
import { fitted, kindOf, socketValue } from '../socket';
import { sortedPlaces } from './sort';

const typeOf = (c: NodeCall, side: 'inputs' | 'outputs', id: string): string => c.node.kind[side].find((s) => s.id === id)?.t ?? '';
/** What a list has at a place past its ends, by the type of its socket */
export const noItem = (t: string): Value => {
  const kind = kindOf(t);
  return kind ? constant(kind, blank(kind, 1)) : socketValue(t, undefined);
};
/** The items of a list as the socket's type; none: what is linked is no list */
function itemsOf(c: NodeCall): readonly Value[] | undefined {
  const v = fitted(typeOf(c, 'inputs', 'List'), c.raw('List'));
  return v instanceof List ? v.items : undefined;
}
/** Where a field is worked out for a list: elements that have nothing but their number */
export const onPlaces = (n: number): [Comp, Domain] => [{ k: 'POINTCLOUD', points: new Cloud(n) }, 'POINT'];
/** The numbers of a list as a field: each place of another list has the item of its number, past the end from the first again */
export function itemsField({ items }: List, t: string): Field {
  const kind = kindOf(t) ?? 'VALUE';
  const w = WIDTH[kind];
  const row = rowOf(kind, items.length);
  items.forEach((v, i) => v instanceof Field && row.set(convert(v, kind).value, i * w));
  return items.length ? new Field(kind, ({ n }) => {
    const a = rowOf(kind, n);
    for (let k = 0; k < a.length; k++) a[k] = row[k % row.length] ?? 0;
    return { t: kind, n, a };
  }) : constant(kind, blank(kind, 1));
}

/** A field, or a list as long as it has to be, at each place of a list. none: a list of another length */
function along(c: NodeCall, id: string, n: number, longer = false): Field | undefined {
  const v = c.raw(id);
  if (!(v instanceof List)) return c.field(id);
  return (longer ? v.items.length < n : v.items.length !== n) ? undefined : itemsField(v, c.field(id).t);
}

const madeOf = (c: NodeCall, item: (s: { id: string; n: string; t: string }) => List): Record<string, Out> => Object.fromEntries(c.node.kind.outputs.filter((s) => s.id !== '__extend__').map((s) => [s.id, () => item(s)]));

export const LIST_NODES: Record<string, NodeFn> = {
  FunctionNodeSplitString: (c) => {
    const [s, by] = [c.text('String'), c.text('Separator')];
    return { List: new List((by ? s.split(by) : [s]).map((x) => new Thing(x))) };
  },
  GeometryNodeFieldToList: (c) => {
    const n = Math.max(0, c.int('Count'));
    const places = onPlaces(n);
    return madeOf(c, (s) => {
      const id = s.id.replace('List_', 'Field_');
      const kind = kindOf(s.t);
      if (!kind) return new List(Array.from({ length: n }, () => c.raw(id)));
      const all = full(valuesOn(c.field(id), ...places), n);
      return new List(Array.from({ length: n }, (_, i) => constant(kind, all.subarray(i * WIDTH[kind], (i + 1) * WIDTH[kind]))));
    });
  },
  GeometryNodeClosureToList: (c) => {
    const closure = c.raw('Closure');
    const call = closure instanceof Closure ? closure.call : undefined;
    const rounds = call ? Array.from({ length: Math.max(0, c.int('Count')) }, (_, i) => call((name) => (name === 'Index' ? constant('INT', [i]) : undefined))) : [];
    return madeOf(c, (s) => new List(rounds.map((round) => {
      const v = fitted(s.t, round(s.n)) ?? noItem(s.t);
      return v instanceof Field ? constant(v.t, v.value) : v;
    })));
  },
  GeometryNodeCombineList: (c) => ({
    List: () => {
      const t = typeOf(c, 'outputs', 'List');
      const all = c.node.kind.inputs.filter((s) => s.id !== '__extend__').map((s) => (kindOf(t) && !(c.raw(s.id) instanceof List) ? c.field(s.id) : c.raw(s.id)));
      // With a list or a field among them Blender makes a list of nothing but starts
      return new List(all.some((v) => v instanceof List || (v instanceof Field && !v.single)) ? all.map(() => noItem(t)) : all);
    }
  }),
  GeometryNodeListLength: (c) => ({ Length: () => constant('INT', [itemsOf(c)?.length ?? 0]) }),
  GeometryNodeListGetItem: (c) => {
    const t = typeOf(c, 'outputs', 'Value');
    return {
      Value: () => {
        const items = itemsOf(c);
        // Without a list a matrix is one that moves nothing; past the ends of a list it is all zeros
        if (!items) return t === 'MATRIX' ? socketValue(t, undefined) : noItem(t);
        const index = c.raw('Index');
        if (index instanceof List) return new List(index.items.map((x) => items[x instanceof Field ? (convert(x, 'INT').value[0] ?? 0) : -1] ?? noItem(t)));
        const where = c.field('Index');
        if (where.single) return items[where.value[0] ?? 0] ?? noItem(t);
        const kind = kindOf(t);
        if (!kind) {
          if (t === 'STRING') throw unsupported(`The geometry node "${c.node.name}" (Get List Item) with another text at each element`, 'Give it one index.');
          return noItem(t);
        }
        const start = blank(kind, 1);
        const all = valuesOn(itemsField(new List(items), t), ...onPlaces(items.length));
        return each(kind, [where], (get, put) => {
          const i = get(0);
          start.forEach((x, k) => put(k, i >= 0 && i < items.length ? pick(all, i, k) : x));
        });
      }
    };
  },
  GeometryNodeFilterList: (c) => {
    const kept = (want: boolean) => (): List => {
      const items = itemsOf(c) ?? [];
      const takes = along(c, 'Selection', items.length, true)?.at(ctxOf(...onPlaces(items.length)));
      return new List(takes ? items.filter((_, i) => (pick(takes, i) !== 0) === want) : []);
    };
    return { Selection: kept(true), Inverted: kept(false) };
  },
  GeometryNodeSortList: (c) => ({
    List: () => {
      const items = itemsOf(c) ?? [];
      const [comp, domain] = onPlaces(items.length);
      const [sel, group, weight] = ['Selection', 'Group ID', 'Sort Weight'].map((id) => along(c, id, items.length)?.at(ctxOf(comp, domain)));
      return new List(sel && group && weight ? sortedPlaces(items.length, sel, group, weight).flatMap((i) => items[i] ?? []) : items);
    }
  })
};
