// What many nodes do: change a copy of each part of a geometry, and put a field's values on the elements
import { at } from '../../math';
import { keptColor } from '../../colors';
import { attrOn, convert, ctxOf, pick, type Field } from '../field';
import type { NodeCall } from '../node';
import { blank, joinInstances } from '../ops';
import { Geo, Instances, sizeOf, WIDTH, writeAttr, type Attr, type Comp, type Domain, type Kind } from '../set';

/** A geometry with each of its parts copied and changed; kinds: only those parts */
export function changed(g: Geo, change: (c: Comp) => void, kinds?: Comp['k'][]): Geo {
  const want = (k: Comp['k']) => !kinds || kinds.includes(k);
  const mesh = g.mesh && want('MESH') ? g.mesh.copy() : g.mesh;
  const points = g.points && want('POINTCLOUD') ? g.points.copy() : g.points;
  const curves = g.curves && want('CURVE') ? g.curves.copy() : g.curves;
  const instances = g.instances && want('INSTANCES') ? g.instances.copy() : g.instances;
  const out = new Geo({ mesh, points, curves, instances });
  for (const c of out.comps) if (want(c.k)) change(c);
  return out;
}

/** A geometry changed by a function, and so is what its instances show, to any depth: how the nodes that work on
 * meshes, points and curves treat instances. Those the function makes come after the ones that are there */
export function everywhere(c: NodeCall, g: Geo, change: (own: Geo) => Geo): Geo {
  const out = change(g.with({ instances: undefined }));
  const { instances: from } = g;
  if (!from) return out;
  const instances = new Instances(from.refs.map((r) => ({ geometry: everywhere(c, c.shown(r), change) })), from.n, from.attrs);
  return out.with({ instances: out.instances ? joinInstances([{ instances }, { instances: out.instances }]) : instances });
}

/** Puts a field's values on the selected elements of a domain under a name; the others keep what they had, or the start value */
export function store(c: Comp, name: string, t: Kind, domain: Domain, value: Field, selection?: Field, as?: Attr['as']): void {
  const n = sizeOf(c, domain);
  // A mesh without vertices takes no attribute, as in Blender
  if (c.k === 'MESH' && !c.mesh.me.vertCount) return;
  const ctx = ctxOf(c, domain);
  const sel = selection?.at(ctx);
  const v = convert(value, t).at(ctx);
  const had = attrOn(ctx, name);
  const w = WIDTH[t];
  const out = had?.t === t ? had.a.slice() : blank(t, n);
  for (let i = 0; i < n; i++) {
    if (sel && !pick(sel, i)) continue;
    const from = v.n === 1 ? 0 : i * w;
    for (let k = 0; k < w; k++) out[i * w + k] = at(v.a, from + k);
  }
  if (as === 'FLOAT2') for (let i = 0; i < n; i++) out[i * w + 2] = 0;
  if (as === 'BYTE_COLOR') for (let i = 0; i < n; i++) out.set(keptColor(as, Array.from(out.subarray(i * w, (i + 1) * w))), i * w);
  writeAttr(c, name, { t, domain, a: out, ...(as ? { as } : {}) });
}

export { blank, taken } from '../ops';
