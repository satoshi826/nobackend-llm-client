// Looks a .blend file of ours over before Blender gets it: Blender trusts a file and may crash on one with a fault. What
// a sound file is like is taken from files Blender saved
import { readBlend, type Block } from '../../src/lib/bpy/blend/file';
import { Rec, Records } from '../../src/lib/bpy/blend/rec';
import type { Sdna, Struct } from '../../src/lib/bpy/blend/sdna';

/** Pointers that may lead to any struct */
const ANY = new Set(['void', 'ID', 'char', 'ModifierData', 'Link', 'bNodeTreeInterfaceItem']);
const NUMBERS = new Set(['char', 'uchar', 'int8_t', 'short', 'ushort', 'int', 'float', 'double', 'int64_t', 'uint64_t', 'void']);
/** Fields Blender works out again, whatever they hold */
const DOMAIN_COUNTS = ['totvert', 'totedge', 'totpoly', 'totloop'];
const WIDTHS: Record<number, number | undefined> = { 0: 1, 1: 1, 2: 4, 3: 4, 4: 8, 5: 4, 6: 8, 7: 12, 8: 64, 9: 4, 10: 16, 11: 16, 12: 256 };

function* pointers(dna: Sdna, struct: Struct, path = '', at = 0): Generator<{ path: string; type: string; depth: number; at: number }> {
  for (const f of struct.fields.values()) {
    const inner = f.pointer ? undefined : dna.byName.get(f.type);
    for (let i = 0; i < f.count; i++) {
      const offset = at + f.offset + i * f.size;
      if (f.pointer && !f.text.startsWith('(')) yield { path: `${path}${f.name}`, type: f.type, depth: f.pointer, at: offset };
      else if (inner) yield* pointers(dna, inner, `${path}${f.name}.`, offset);
    }
  }
}
const eachStruct = (dna: Sdna, blocks: Block[], see: (struct: Struct, block: Block, at: number) => void) => {
  for (const b of blocks) {
    const struct = dna.structs[b.struct];
    if (b.struct && struct?.size) for (let i = 0; i < b.count; i++) see(struct, b, i * struct.size);
  }
};
const held = (b: Block, at: number) => new DataView(b.data.buffer, b.data.byteOffset).getBigUint64(at, true);

/**
 * What Cycles hangs on what it sees; the F-curves again for the Blenders before layered actions; what a scene or a world
 * just made by a script is without; the name of a group of nodes as a tool; the window, which a file of bpy.data.libraries.write is without
 */
const MAY_BE_EMPTY = /\.adt$|\.id\.system_properties$|^FCurve\.bezt$|^bAction\.curves\.|^Scene\.(ed|id\.properties)$|^World\.preview$|^FileGlobal\.curscreen$|\.node_tool_idname$/;

/** The pointers that always lead somewhere in files of Blender's, by struct */
export function neverEmpty(files: Uint8Array[]): Set<string> {
  const seen = new Map<string, boolean>();
  for (const bytes of files) {
    const { sdna, blocks } = readBlend(bytes);
    const there = new Set(blocks.map((b) => b.address));
    eachStruct(sdna, blocks, (struct, b, at) => {
      for (const p of pointers(sdna, struct)) {
        const key = `${struct.name}.${p.path}`;
        seen.set(key, (seen.get(key) ?? true) && there.has(held(b, at + p.at)));
      }
    });
  }
  return new Set([...seen].flatMap(([k, full]) => (full && !MAY_BE_EMPTY.test(k) ? [k] : [])));
}

/** What is wrong with a file; empty for a sound one. like: a file Blender saved */
export function faults(bytes: Uint8Array, like: Uint8Array, full: Set<string>): string[] {
  const out = new Set<string>();
  const file = readBlend(bytes);
  const { sdna, blocks } = file;
  const { sdna: real, blocks: had } = readBlend(like);
  const fieldsOf = (s: Struct | undefined) => s && [s.name, s.size, ...[...s.fields.values()].map((f) => `${f.type} ${f.text}@${f.offset}`)].join(';');
  if (sdna.structs.length !== real.structs.length) out.add('SDNA: another number of structs');
  real.structs.forEach((s, i) => fieldsOf(s) !== fieldsOf(sdna.structs[i]) && out.add(`SDNA: ${s.name} is not as in Blender's`));
  const end = new TextDecoder().decode(bytes.subarray(-32, -28));
  if (end !== 'ENDB' || bytes.subarray(-28).some(Boolean)) out.add('no ENDB at the end');
  if (blocks[0]?.code !== 'GLOB') out.add('GLOB does not come first');

  const library = blocks.findIndex((b) => b.code === 'LI');
  const known = new Set(had.map((b) => b.address));
  for (const b of library < 0 ? [] : blocks.slice(library)) if (b.code !== 'DATA' && !known.has(b.address)) out.add(`${b.code} after a library, which it is then taken for a part of`);

  const at = new Map<bigint, Block>();
  const owner = new Map<Block, Block>();
  let id: Block | undefined;
  for (const b of blocks) {
    if (b.code !== 'DATA') id = b;
    if (id) owner.set(b, id);
    const struct = sdna.structs[b.struct];
    if (!struct) out.add(`a block of struct ${b.struct}`);
    else if (b.struct && b.data.length !== struct.size * b.count) out.add(`${struct.name}: ${b.data.length} bytes for ${b.count} of ${struct.size}`);
    if (!b.address || at.has(b.address)) out.add(`${b.code} ${struct?.name}: its address is 0 or taken`);
    at.set(b.address, b);
  }
  eachStruct(sdna, blocks, (struct, b, start) => {
    for (const p of pointers(sdna, struct)) {
      const name = `${struct.name}.${p.path}`;
      const v = held(b, start + p.at);
      if (!v) {
        if (full.has(name)) out.add(`empty, never so in Blender's files: ${name}`);
        continue;
      }
      const to = at.get(v);
      const kind = to && sdna.structs[to.struct]?.name;
      if (!to || kind === undefined) out.add(`leads nowhere: ${name}`);
      else if (to.code === 'DATA' && owner.get(to) !== owner.get(b) && !/^(CollectionObject|Base|LayerCollection|FileGlobal|DriverVar)\./.test(name)) out.add(`leads into another ID's data: ${name}`);
      else if (p.depth > 1 || NUMBERS.has(p.type) || !sdna.byName.has(p.type)) {
        if (p.type !== 'void' && to.struct !== 0) out.add(`leads to ${kind}: ${name}`);
      } else if (kind !== p.type && !ANY.has(p.type)) out.add(`leads to ${kind}, not ${p.type}: ${name}`);
    }
  });
  const all = new Records(file);
  meshes(all, out);
  for (const r of all.ids) for (const tree of r.struct.name === 'bNodeTree' ? [r] : r.has('nodetree') ? r.many('nodetree') : []) links(tree, `the nodes of ${r.inner('id').text('name')}`, out);
  eachStruct(sdna, blocks, (struct, b, start) => {
    if (struct.name !== 'PackedFile') return;
    const r = new Rec(sdna, struct, b.data, start);
    if (r.num('size') > (at.get(r.pointer('data'))?.data.length ?? 0)) out.add('a packed file is longer than its data');
  });
  return [...out];
}

/** Whether the links and frames of a tree are between its own nodes and their sockets, and each node has a number of its own */
function links(tree: Rec, name: string, out: Set<string>): void {
  const nodes = new Map(tree.list('nodes').map((n) => [n.home, n]));
  if (new Set([...nodes.values()].map((n) => n.num('identifier'))).size !== nodes.size) out.add(`${name}: two of one number`);
  for (const n of nodes.values()) if (n.pointer('parent') && !nodes.has(n.pointer('parent'))) out.add(`${name}: a frame that is not in the tree`);
  for (const l of tree.list('links')) {
    for (const [node, socket, list] of [['fromnode', 'fromsock', 'outputs'], ['tonode', 'tosock', 'inputs']] as const) {
      if (!nodes.get(l.pointer(node))?.list(list).some((s) => s.home === l.pointer(socket))) out.add(`${name}: a link to no socket of the tree`);
    }
  }
}

/** Whether the arrays of each mesh are as long as its counts say, and lead to elements it has */
function meshes(all: Records, out: Set<string>): void {
  for (const r of all.ids.filter((x) => x.struct.name === 'Mesh')) {
    const name = r.inner('id').text('name');
    const counts = DOMAIN_COUNTS.map((c) => r.num(c));
    const [verts = 0, edges = 0, faces = 0, corners = 0] = counts;
    const ints = (bytes: Uint8Array) => new Int32Array(bytes.slice().buffer);
    const within = (what: string, v: Int32Array, n: number) => v.some((x) => x < 0 || x >= n) && out.add(`${name}: ${what} out of range`);
    const starts = ints(r.raw('poly_offset_indices'));
    if (faces && (starts.length !== faces + 1 || starts[0] !== 0 || starts[faces] !== corners || starts.some((s, i) => i > 0 && s - (starts[i - 1] ?? 0) < 3))) out.add(`${name}: its faces do not add up`);
    const names = new Set<string>();
    for (const a of r.inner('attribute_storage').many('dna_attributes')) {
      const attribute = a.line('name');
      if (names.has(attribute)) out.add(`${name}: two attributes ${attribute}`);
      names.add(attribute);
      const n = a.num('storage_type') === 1 ? 1 : (counts[a.num('domain')] ?? -1);
      const data = a.to('data')?.raw('data') ?? new Uint8Array();
      if (data.length !== n * (WIDTHS[a.num('data_type')] ?? -1)) out.add(`${name}: ${attribute} has ${data.length} bytes for ${n}`);
      if (attribute === '.edge_verts' || attribute === '.corner_vert') within(attribute, ints(data), verts);
      if (attribute === '.corner_edge') within(attribute, ints(data), edges);
    }
    for (const layer of r.inner('vdata').many('layers')) {
      const rows = layer.many('data');
      if (rows.length !== verts) out.add(`${name}: ${rows.length} rows of layer ${layer.num('type')} for ${verts} vertices`);
      const groups = r.list('vertex_group_names').length;
      if (rows.some((v: Rec) => v.has('dw') && v.many('dw').length !== v.num('totweight'))) out.add(`${name}: weights do not add up`);
      if (rows.some((v: Rec) => v.has('dw') && v.many('dw').some((w) => w.num('def_nr') >= groups))) out.add(`${name}: weights of a group it has not`);
    }
  }
}
