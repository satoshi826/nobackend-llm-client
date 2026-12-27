// Transfer Attributes: the attributes of one geometry put on another, from the elements with the same ids
import { at } from '../../math';
import { unsupported } from '../../scene';
import { attrOn, convert, ctxOf, Field, INDEX, pick } from '../field';
import { Thing, type NodeCall, type NodeFn } from '../node';
import { blank } from '../ops';
import { attrsOf, domainsOf, sizeOf, WIDTH, writeAttr, type Attr, type Comp, type Domain } from '../set';
import { changed } from './util';

const NAMES: Record<Domain, string> = { POINT: 'Point', EDGE: 'Edge', FACE: 'Face', CORNER: 'Corner', CURVE: 'Curve', INSTANCE: 'Instance' };

/** For each element of a domain the first of the source with its id, or -1 */
function matches(c: NodeCall, to: Comp, from: Comp, domain: Domain): Int32Array {
  const ids = (side: 'Target' | 'Source', comp: Comp) => {
    const name = `${side} ${NAMES[domain]} ID`;
    return (c.linked(name) ? c.field(name) : INDEX).at(ctxOf(comp, domain));
  };
  const [own, theirs] = [ids('Target', to), ids('Source', from)];
  const first = new Map<number, number>();
  for (let i = sizeOf(from, domain) - 1; i >= 0; i--) first.set(pick(theirs, i), i);
  return Int32Array.from({ length: sizeOf(to, domain) }, (_, i) => first.get(pick(own, i)) ?? -1);
}

/** What a part has that a script could name. Of a mesh's own the material indices and flags only where one is set: without
 * any the mesh may as well not have them */
function given(comp: Comp): [string, Attr][] {
  const all = [...attrsOf(comp)].filter(([name]) => name !== '.reference_index');
  if (comp.k !== 'MESH') return all;
  const { me } = comp.mesh;
  const flags: [string, Attr][] = [['material_index', { t: 'INT', domain: 'FACE', a: me.materialIndex }], ['sharp_face', { t: 'BOOLEAN', domain: 'FACE', a: me.sharpFace }], ['sharp_edge', { t: 'BOOLEAN', domain: 'EDGE', a: me.sharpEdge }]];
  return [['position', { t: 'VECTOR', domain: 'POINT', a: me.co }], ...flags.filter(([, a]) => a.a.some((x) => x !== 0)), ...all];
}

/** Puts a part's attributes on another of its kind. An element without a match keeps what it has, in the new type */
function transfer(c: NodeCall, to: Comp, from: Comp): void {
  const found = new Map(domainsOf(to).map((d) => [d, matches(c, to, from, d)]));
  for (const [name, attr] of given(from)) {
    const which = found.get(attr.domain);
    if (!which) continue;
    const w = WIDTH[attr.t];
    const had = new Field(attr.t, (ctx) => {
      const a = attrOn(ctx, name);
      return a ? convert(new Field(a.t, () => ({ t: a.t, n: ctx.n, a: a.a })), attr.t).at(ctx) : { t: attr.t, n: ctx.n, a: blank(attr.t, ctx.n) };
    }).at(ctxOf(to, attr.domain));
    const a = had.a.slice();
    which.forEach((j, i) => {
      if (j >= 0) for (let k = 0; k < w; k++) a[i * w + k] = at(attr.a, j * w + k);
    });
    writeAttr(to, name, { ...attr, a });
  }
}

export const TRANSFER_NODES: Record<string, NodeFn> = {
  GeometryNodeTransferAttributes: (c) => ({
    Target: () => {
      const target = c.geo('Target');
      // The names are a list. A text by itself is not one: then no attribute is named
      if (!(c.raw('Attribute Names') instanceof Thing)) throw unsupported('Transfer Attributes with a list of names', 'Turn Exclude Names on and leave the names empty, which takes every attribute.');
      if (!c.bool('Exclude Names')) return target;
      const source = c.geo('Source');
      return changed(target, (to) => {
        const from = source.comps.find((x) => x.k === to.k);
        if (from) transfer(c, to, from);
      });
    }
  })
};
