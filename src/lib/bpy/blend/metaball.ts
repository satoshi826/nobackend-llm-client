// Metaballs
import { MetaBall, newMetaElement, type MetaElement } from './core';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

/** Their fields and names in Blender */
const META: [keyof MetaBall, string][] = [['resolution', 'resolution'], ['renderResolution', 'render_resolution'], ['threshold', 'threshold'], ['updateMethod', 'update_method']];
const ELEMENT: [keyof MetaElement, string][] = [
  ['type', 'type'], ['radius', 'radius'], ['sizeX', 'size_x'], ['sizeY', 'size_y'], ['sizeZ', 'size_z'], ['stiffness', 'stiffness'], ['useNegative', 'use_negative'], ['useScaleStiffness', 'use_scale_stiffness'],
  ['select', 'select'], ['hide', 'hide']
];

export function writeMetaBall(w: BlendWriter, m: MetaBall, id: Fields): Rec {
  const elements = m.elements.map((e) => {
    const [x, y, z] = e.co;
    const rec = w.one('MetaElem', { x, y, z, quat: e.rotation });
    setProps([rec], rnaPlaces('MetaElement'), ELEMENT.map(([k, name]) => [name, e[k]]));
    return rec;
  });
  const rec = w.one('MetaBall', { id, elems: w.list(elements) });
  setProps([rec], rnaPlaces('MetaBall'), META.map(([k, name]) => [name, m[k]]));
  return rec;
}

export function readMetaBall(r: Rec, m: MetaBall): void {
  const props = getProps([r], rnaPlaces('MetaBall'));
  for (const [k, name] of META) if (props.get(name) !== undefined) Reflect.set(m, k, props.get(name));
  m.elements = r.list('elems').map((e) => {
    const own = getProps([e], rnaPlaces('MetaElement'));
    const read = { ...newMetaElement(), co: [e.num('x'), e.num('y'), e.num('z')], rotation: [e.num('quat'), e.num('quat', 1), e.num('quat', 2), e.num('quat', 3)] } satisfies MetaElement;
    for (const [k, name] of ELEMENT) if (own.get(name) !== undefined) Reflect.set(read, k, own.get(name));
    return read;
  });
}
