// Lattices
import { Lattice } from './core';
import { groupsOf, readWeights, weightsOf } from './mesh';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

/** Their fields and names in Blender */
const LATTICE: [keyof Lattice, string][] = [
  ['pointsU', 'points_u'], ['pointsV', 'points_v'], ['pointsW', 'points_w'], ['interpolationU', 'interpolation_type_u'], ['interpolationV', 'interpolation_type_v'], ['interpolationW', 'interpolation_type_w'],
  ['useOutside', 'use_outside'], ['vertexGroup', 'vertex_group']
];
const SELECTED = 1;

export function writeLattice(w: BlendWriter, l: Lattice, id: Fields): Rec {
  const [fu, fv, fw] = l.start;
  const [du, dv, dw] = l.step;
  const rec = w.one('Lattice', { id, fu, fv, fw, du, dv, dw, def: w.data('BPoint', l.points.map((p) => ({ vec: p.coDeform, f1: p.select ? SELECTED : 0 }))), ...(l.data.groups.length && { dvert: w.data(weightsOf(w, l.data)) }), ...groupsOf(w, l.data) });
  setProps([rec], rnaPlaces('Lattice'), LATTICE.map(([k, name]) => [name, l[k]]));
  return rec;
}

/** Gives what is left out */
export function readLattice(r: Rec, l: Lattice): string[] {
  const props = getProps([r], rnaPlaces('Lattice'));
  for (const [k, name] of LATTICE) if (props.get(name) !== undefined) Reflect.set(l, k, props.get(name));
  l.start = [r.num('fu'), r.num('fv'), r.num('fw')];
  l.step = [r.num('du'), r.num('dv'), r.num('dw')];
  const points = r.many('def');
  const most = points.length;
  // More than there are points for is a broken file
  if (l.pointsU * l.pointsV * l.pointsW !== most) [l.pointsU, l.pointsV, l.pointsW] = [Math.max(1, most), 1, 1];
  l.rest();
  points.forEach((p, i) => {
    const point = l.points[i];
    if (point) Object.assign(point, { coDeform: [p.num('vec'), p.num('vec', 1), p.num('vec', 2)], select: (p.num('f1') & SELECTED) !== 0 });
  });
  readWeights(r.many('dvert'), most, l.data, r);
  return r.pointer('key') ? ['the shape keys'] : [];
}
