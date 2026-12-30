// A mesh as a .blend file has it: attributes by name, with the weights and the Skin modifier's radii beside them, and
// its shape keys as an ID of their own
import { at, fromShares, isDomain, isOwn, isType, keptColor, MeshData, SIZES, toShares, toSrgb, UvLayer, type Domain, type Flags, type Mesh, type VertexGroup } from './core';
import { BrokenFile } from './bytes';
import type { Fields, Rec } from './rec';
import { getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

/** Blender's numbers for the types and the domains of attributes */
const TYPES = { BOOLEAN: 0, INT8: 1, INT16_2D: 2, INT: 3, INT32_2D: 4, FLOAT: 5, FLOAT2: 6, FLOAT_VECTOR: 7, BYTE_COLOR: 9, FLOAT_COLOR: 10 } as const;
type FileType = keyof typeof TYPES;
const DOMAIN_NUMBERS: Record<Domain, number> = { POINT: 0, EDGE: 1, FACE: 2, CORNER: 3 };
const WIDTH: Record<FileType, number> = { ...SIZES, INT16_2D: 2, BYTE_COLOR: 4, FLOAT_COLOR: 4 };
/** Of the layers beside the attributes: weights, and the radii of the Skin modifier */
const LAYERS = { weights: 2, skin: 36, sculpted: 19 };
const MULTI = { single: 1 };

const rowOf = (type: FileType, v: ArrayLike<number>): ArrayBufferView => {
  if (type === 'BOOLEAN' || type === 'BYTE_COLOR') return Uint8Array.from(v);
  if (type === 'INT8') return Int8Array.from(v);
  if (type === 'INT16_2D') return Int16Array.from(v);
  return type.startsWith('INT') ? Int32Array.from(v) : Float32Array.from(v);
};
export function writeMesh(w: BlendWriter, m: Mesh, id: Fields): Rec {
  const me = m.data;
  const all: Fields[] = [];
  const named = new Set<string>();
  const put = (name: string, type: FileType, domain: Domain, v: ArrayLike<number>) => {
    // An empty mesh has none of its own, and no file two of one name
    if ((!v.length && name.startsWith('.')) || named.has(name)) return;
    named.add(name);
    all.push({ name: w.raw(name), data_type: TYPES[type], domain: DOMAIN_NUMBERS[domain], storage_type: 0, data: w.data('AttributeArray', { data: w.raw(rowOf(type, v)), size: v.length / WIDTH[type] }) });
  };
  const marked = (name: string, v: ArrayLike<number>) => anyOf(v) || me.attributes.some((a) => a.name === name);
  put('position', 'FLOAT_VECTOR', 'POINT', me.co);
  put('.edge_verts', 'INT32_2D', 'EDGE', me.edges);
  put('.corner_vert', 'INT', 'CORNER', me.loopVert);
  put('.corner_edge', 'INT', 'CORNER', me.cornerEdges());
  if (marked('sharp_face', me.sharpFace)) put('sharp_face', 'BOOLEAN', 'FACE', me.sharpFace);
  if (marked('sharp_edge', me.sharpEdge)) put('sharp_edge', 'BOOLEAN', 'EDGE', me.sharpEdge);
  if (marked('uv_seam', me.seam)) put('uv_seam', 'BOOLEAN', 'EDGE', me.seam);
  if (marked('crease_edge', me.crease)) put('crease_edge', 'FLOAT', 'EDGE', me.crease);
  if (marked('material_index', me.materialIndex)) put('material_index', 'INT', 'FACE', me.materialIndex);
  for (const [part, domain, n] of [['vert', 'POINT', me.vertCount], ['edge', 'EDGE', me.edges.length / 2], ['poly', 'FACE', me.faceCount]] as const) {
    const on = me.select?.[part === 'poly' ? 'face' : part];
    if (!on || on.some(Boolean)) put(`.select_${part}`, 'BOOLEAN', domain, on ? Array.from({ length: n }, (_, i) => Number(on[i] ?? false)) : new Uint8Array(n).fill(1));
    const hide = me.hide?.[part === 'poly' ? 'face' : part];
    if (hide?.includes(true)) put(`.hide_${part}`, 'BOOLEAN', domain, hide.map(Number));
  }
  for (const { name, uv } of me.uvLayers) put(name, 'FLOAT2', 'CORNER', uv);
  for (const { name, type, domain, v } of me.colors) put(name, type, domain, type === 'BYTE_COLOR' ? v.map((x, i) => Math.round((i % 4 === 3 ? x : toSrgb(x)) * 255)) : v);
  for (const { name, type, domain, v } of me.attributes.filter(isOwn)) put(name, type, domain, v);
  if (me.hasCustomNormals && me.loopCount) put('custom_normal', 'INT16_2D', 'CORNER', toShares(me, me.cornerNormals()));

  const layers: Fields[] = [];
  const { groups } = me;
  if (groups.length) layers.push({ type: LAYERS.weights, data: w.data(weightsOf(w, me)) });
  if (me.skin) layers.push({ type: LAYERS.skin, data: w.data('MVertSkin', me.skin.map((v) => ({ radius: [...v.radius, 0], flag: Number(v.root) }))) });
  const names = ({ name }: { name?: string } = {}) => (name === undefined ? 0n : w.raw(name));
  const rec = w.one('Mesh', {
    id,
    totvert: me.vertCount,
    totedge: me.edges.length / 2,
    totpoly: me.faceCount,
    totloop: me.loopCount,
    poly_offset_indices: me.faceCount ? w.raw(startsOf(me)) : 0n,
    attribute_storage: { dna_attributes: w.data('Attribute', all), dna_attributes_num: all.length },
    vdata: { layers: w.data('CustomDataLayer', layers), totlayer: layers.length, maxlayer: layers.length },
    ...groupsOf(w, me),
    active_uv_map_attribute: names(me.uvLayers[me.activeUv]),
    default_uv_map_attribute: names(me.uvLayers[me.renderUv]),
    active_color_attribute: names(me.colors[me.activeColor]),
    default_color_attribute: names(me.colors[me.renderColor]),
    key: me.shapes.length ? w.keysOf(m) : 0n
  });
  setProps([rec], rnaPlaces('Mesh'), [['remesh_voxel_size', m.remesh.size], ['use_remesh_preserve_volume', m.remesh.volume], ['use_remesh_preserve_attributes', m.remesh.attributes]]);
  return rec;
}
function anyOf(v: ArrayLike<number>): boolean {
  for (let i = 0; i < v.length; i++) if (v[i]) return true;
  return false;
}
/** Where each face's corners begin, and where the last one's end */
function startsOf({ loopStart, loopCount, faceCount }: MeshData): Int32Array {
  const out = new Int32Array(faceCount + 1);
  out.set(loopStart);
  out[faceCount] = loopCount;
  return out;
}
/** The names of the vertex groups and the active one */
export function groupsOf(w: BlendWriter, me: MeshData): Fields {
  const named = me.groups.filter((g) => g.name !== undefined);
  return { vertex_group_names: w.listed('bDeformGroup', named.map(({ name = '', locked }) => ({ name, flag: Number(locked === true) }))), vertex_group_active_index: 1 + Math.max(0, named.findIndex((g) => g.id === me.activeGroup)) };
}
export function weightsOf(w: BlendWriter, me: MeshData): Rec[] {
  return w.make('MDeformVert', Array.from({ length: me.vertCount }, (_, v): Fields => {
    const of = me.groups.flatMap((g, i): Fields[] => (at(g.w, v) >= 0 ? [{ def_nr: i, weight: at(g.w, v) }] : []));
    return of.length ? { dw: w.data('MDeformWeight', of), totweight: of.length } : {};
  }));
}

/** The shape keys of a mesh, an ID of their own */
export function writeKeys(w: BlendWriter, m: Mesh, id: Fields, adt: bigint): Rec {
  const { shapes } = m.data;
  const recs = shapes.map((k, i) => {
    const r = w.one('KeyBlock', {
      name: k.name, pos: i / 10, curval: k.value, slidermin: k.sliderMin, slidermax: k.sliderMax, relative: Math.max(0, shapes.findIndex((x) => x.id === k.relative)),
      totelem: k.co.length / 3, uid: k.id, data: w.raw(k.co)
    });
    setProps([r], rnaPlaces('ShapeKey'), [['mute', k.mute], ['lock_shape', k.lockShape], ['vertex_group', k.vertexGroup]]);
    return r;
  });
  const places = recs.map(() => w.address());
  return w.one('Key', { id, adt, refkey: places[0], block: w.list(recs, places), from: w.of(m), totkey: recs.length, uidgen: Math.max(0, ...shapes.map((k) => k.id)) + 1 });
}

// Reading ----------------------------------------------------------------------------------------------------------

/** How many numbers that a file only counts, or has once for all, weigh as much as reading a struct (Records.spend) */
const NUMBERS_A_READ = 16;

/** To be read or copied, not kept: they may lie in the file's own bytes */
const numbers = (bytes: Uint8Array, type: FileType): ArrayLike<number> => {
  if (type === 'BOOLEAN' || type === 'BYTE_COLOR') return bytes;
  // A block may start anywhere in the file: numbers of more bytes need one that starts evenly
  const { buffer, byteOffset, byteLength } = bytes.byteOffset % 4 ? bytes.slice() : bytes;
  if (type === 'INT8') return new Int8Array(buffer, byteOffset, byteLength);
  if (type === 'INT16_2D') return new Int16Array(buffer, byteOffset, byteLength / 2);
  return type.startsWith('INT') ? new Int32Array(buffer, byteOffset, byteLength / 4) : new Float32Array(buffer, byteOffset, byteLength / 4);
};
const isFileType = (name: string): name is FileType => name in TYPES;
const typeOf = (n: number): FileType | undefined => Object.keys(TYPES).filter(isFileType).find((name) => TYPES[name] === n);

/** Fills a mesh from its record; gives what is left out */
export function readMesh(r: Rec, m: Mesh): string[] {
  const me = new MeshData();
  const left: string[] = [];
  const count: Record<Domain, number> = { POINT: r.num('totvert'), EDGE: r.num('totedge'), FACE: r.num('totpoly'), CORNER: r.num('totloop') };
  const storage = r.inner('attribute_storage');
  for (const n of Object.values(count)) r.spend(n / NUMBERS_A_READ);
  // What the file does not say is not so of any
  const none = (): { [part in keyof Flags]: ArrayLike<number> } => ({ vert: new Uint8Array(count.POINT), edge: new Uint8Array(count.EDGE), face: new Uint8Array(count.FACE) });
  const [select, hide] = [none(), none()];
  let encoded: ArrayLike<number> | undefined;
  for (const a of storage.many('dna_attributes')) {
    const name = a.line('name');
    const type = typeOf(a.num('data_type'));
    const domain = Object.entries(DOMAIN_NUMBERS).find(([, n]) => n === a.num('domain'))?.[0];
    if (!type || !isDomain(domain)) {
      left.push(`the attribute ${name}`);
      continue;
    }
    const one = numbers(a.to('data')?.raw('data') ?? new Uint8Array(), type);
    // One value for all of them is kept once
    const length = count[domain] * WIDTH[type];
    const single = a.num('storage_type') === MULTI.single;
    if (one.length !== (single ? WIDTH[type] : length)) throw new BrokenFile(`the ${name} of its mesh ${m.name} is not one for each`);
    if (single) r.spend(length / NUMBERS_A_READ);
    const v = single ? Array.from({ length }, (_, i) => at(one, i % WIDTH[type])) : one;
    if (name === 'position') me.co = v;
    else if (name === '.edge_verts') me.edges = v;
    else if (name === '.corner_vert') me.loopVert = v;
    else if (name === 'sharp_face') me.sharpFace = v;
    else if (name === 'sharp_edge') me.sharpEdge = v;
    else if (name === 'uv_seam' && type === 'BOOLEAN' && domain === 'EDGE') me.seam = v;
    else if (name === 'crease_edge' && type === 'FLOAT' && domain === 'EDGE') me.crease = v;
    else if (name === 'material_index') me.materialIndex = v;
    else if (name === '.select_vert') select.vert = v;
    else if (name === '.select_edge') select.edge = v;
    else if (name === '.select_poly') select.face = v;
    else if (name === '.hide_vert') hide.vert = v;
    else if (name === '.hide_edge') hide.edge = v;
    else if (name === '.hide_poly') hide.face = v;
    else if (name === 'custom_normal' && domain === 'CORNER') {
      if (type === 'FLOAT_VECTOR') me.customNormals = Array.from(v);
      else encoded = v;
    } else if (name.startsWith('.')) continue;
    else if (type === 'FLOAT2' && domain === 'CORNER') me.uvLayers.push(new UvLayer(name, v));
    else if ((type === 'FLOAT_COLOR' || type === 'BYTE_COLOR') && (domain === 'POINT' || domain === 'CORNER')) {
      const c = Array.from(v);
      me.colors.push({ name, type, domain, v: type === 'BYTE_COLOR' ? quads(c.map((x) => x / 255), (q) => keptColor(type, q, true)) : c });
    } else if (isType(type)) me.attributes.push({ name, type, domain, v: Array.from(v) });
    else left.push(`the attribute ${name}`);
  }
  const starts = numbers(r.raw('poly_offset_indices'), 'INT');
  me.loopStart = Int32Array.from({ length: count.FACE }, (_, i) => at(starts, i));
  me.loopTotal = Int32Array.from({ length: count.FACE }, (_, i) => at(starts, i + 1) - at(starts, i));
  if (!sound(me, count)) throw new BrokenFile(`its mesh ${m.name} leads to points it does not have`);
  me.columns.sharpFace.fit(count.FACE);
  me.columns.materialIndex.fit(count.FACE);
  me.columns.sharpEdge.fit(count.EDGE);
  me.columns.seam.fit(count.EDGE);
  me.columns.crease.fit(count.EDGE);
  const flags = ({ vert, edge, face }: typeof select): Flags => ({ vert: Array.from(vert, Boolean), edge: Array.from(edge, Boolean), face: Array.from(face, Boolean) });
  if (![select.vert, select.edge, select.face].every(allSet)) me.select = flags(select);
  if ([hide.vert, hide.edge, hide.face].some(anyOf)) me.hide = flags(hide);
  if (encoded) me.customNormals = fromShares(me, encoded).flat();
  if (me.customNormals.length) me.customCo = [...me.co];
  const onePer = (all: Rec[]): Rec[] => {
    if (all.length !== count.POINT) throw new BrokenFile(`its mesh ${m.name} has weights that are not one for each point`);
    return all;
  };
  const layers = r.inner('vdata').many('layers');
  // Without weights the groups are there still
  readWeights(layers.filter((l) => l.num('type') === LAYERS.weights).flatMap((l) => onePer(l.many('data'))), count.POINT, me, r);
  for (const layer of layers) {
    if (layer.num('type') === LAYERS.skin) me.skin = onePer(layer.many('data')).map((v) => ({ radius: [v.num('radius'), v.num('radius', 1)], root: v.num('flag') !== 0 }));
  }
  const carved = r.inner('ldata').many('layers').some((l) => l.num('type') === LAYERS.sculpted && l.many('data').some((c) => Array.from(numbers(c.raw('disps'), 'FLOAT')).some((x) => Math.abs(x) > 1e-6)));
  if (carved) left.push('the sculpted detail (Multiresolution)');
  const found = (field: string, list: { name: string }[]) => list.findIndex((x) => x.name === r.line(field));
  const place = (field: string, list: { name: string }[]) => Math.max(0, found(field, list));
  me.activeUv = place('active_uv_map_attribute', me.uvLayers);
  me.renderUv = me.uvLayers.length ? found('default_uv_map_attribute', me.uvLayers) : 0;
  me.activeColor = place('active_color_attribute', me.colors);
  me.renderColor = place('default_color_attribute', me.colors);
  const props = getProps([r], rnaPlaces('Mesh'));
  m.remesh = { size: Number(props.get('remesh_voxel_size')), volume: props.get('use_remesh_preserve_volume') === true, attributes: props.get('use_remesh_preserve_attributes') === true };
  m.data = me;
  return left;
}
/** Whether faces follow one another, and what they and the edges are made of is there */
function sound(me: MeshData, count: Record<Domain, number>): boolean {
  let corner = 0;
  for (let f = 0; f < count.FACE; f++) {
    if (at(me.loopStart, f) !== corner || at(me.loopTotal, f) < 3) return false;
    corner += at(me.loopTotal, f);
  }
  const there = (v: number) => v >= 0 && v < count.POINT;
  return corner === count.CORNER && me.co.length === count.POINT * 3 && me.edges.length === count.EDGE * 2 && me.loopVert.length === count.CORNER && me.edges.every(there) && me.loopVert.every(there);
}
function allSet(v: ArrayLike<number>): boolean {
  for (let i = 0; i < v.length; i++) if (!v[i]) return false;
  return true;
}
const allOf = <T>(length: number, v: T): T[] => Array.from({ length }, () => v);
const quads = (v: number[], f: (q: number[]) => number[]): number[] => Array.from({ length: v.length / 4 }, (_, i) => f(v.slice(i * 4, i * 4 + 4))).flat();

export function readWeights(verts: Rec[], n: number, me: MeshData, r: Rec): void {
  const named = r.list('vertex_group_names');
  r.spend((named.length * n) / NUMBERS_A_READ);
  const groups: VertexGroup[] = named.map((g, i) => ({ id: i + 1, name: g.text('name'), w: allOf(n, -1), ...(g.num('flag') & 1 && { locked: true }) }));
  verts.forEach((v, i) => {
    for (const d of v.many('dw')) {
      const g = groups[d.num('def_nr')];
      if (g) g.w[i] = d.num('weight');
    }
  });
  me.groups = groups;
  me.activeGroup = r.num('vertex_group_active_index');
}

/** The shape keys of a mesh, from its Key */
export function readKeys(key: Rec, m: Mesh): void {
  m.keyName = key.inner('id').text('name').slice(2);
  const blocks = key.list('block');
  m.data.shapes = blocks.map((k, i) => {
    if (k.raw('data').length !== m.data.co.length * 4) throw new BrokenFile(`the shape key ${k.text('name')} of its mesh ${m.name} is not one point for each`);
    const props = getProps([k], rnaPlaces('ShapeKey'));
    return {
      id: i + 1, name: k.text('name'), co: Float32Array.from(numbers(k.raw('data'), 'FLOAT_VECTOR')), value: k.num('curval'), sliderMin: k.num('slidermin'), sliderMax: k.num('slidermax'),
      mute: props.get('mute') === true, lockShape: props.get('lock_shape') === true, vertexGroup: k.text('vgroup'), relative: k.num('relative') + 1
    };
  });
}
