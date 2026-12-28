// npm run bpy-diff: our .blend files against Blender's, for the scripts of BPY_DIFF_DIR. What Blender makes of a file is
// kept in tmp/bpy-diff/blend until the file changes; all differences go to tmp/bpy-diff/blend.json, and those that
// blend-known.ts does not state fail
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, test } from 'vitest';
import { readBlend, writeBlend, type BlendFile } from '../../src/lib/bpy/blend/file';
import { saveOver } from '../../src/lib/bpy/blend/keep';
import { readBlendFile } from '../../src/lib/bpy/blend/read';
import { Records } from '../../src/lib/bpy/blend/rec';
import { CODES, writeBlendFile } from '../../src/lib/bpy/blend/write';
import { NODES } from '../../src/lib/bpy/modifiers';
import { ID, Mesh, Obj, ShaderNode, type Blend } from '../../src/lib/bpy/scene';
import { messageOf } from '../../src/lib/parse';
import { faults, neverEmpty } from './blend-check';
import { OURS, ROUND, type Known } from './blend-known';
import { compareStates } from './blend-state';
import { compareGltf, parseGltf } from './compare';
import { BLENDER, ownFolder, runOurs, scripts, startBlender, writingTo } from './run';

type Files = Map<string, Uint8Array>;
const TOOL = 'scripts/bpy-diff/blend.py';
const KEPT = 'tmp/bpy-diff/blend';
const RICH = 'blend-kept';
const KINDS = new Set(Object.values(CODES));
/** The source of the images Blender renders to, which every file has */
const RENDERED = 5;
/** Those of geometry.test.ts, which has Blender run them: they hold every node, and curves with modifiers */
const NODE_CASES = 'geometry-';
const cases = [...scripts(), ...scripts('scripts/bpy-diff/geometry', NODE_CASES)].map((s) => ({ ...s, name: s.name.slice(0, -3).replaceAll('/', '-') }));
const asked = cases.filter((c) => c.asked).map((c) => c.name);

/** Has Blender make a .blend file of each script, or open each .blend file, all in one process; the results are in KEPT/<folder> */
function inBlender(what: 'make' | 'open', files: Files, folder: string): void {
  const [from, to] = what === 'make' ? ['py', ['blend']] : ['blend', ['blend', 'json', 'glb']];
  const kept = (name: string, ext: string) => join(KEPT, folder, `${name}.${ext}`);
  const keyOf = (bytes: Uint8Array) => createHash('sha256').update(BLENDER).update(readFileSync(TOOL)).update(bytes).digest('hex');
  const due = [...files].filter(([name, bytes]) => process.env.BPY_DIFF_FRESH || !existsSync(kept(name, what)) || readFileSync(kept(name, what), 'utf8') !== keyOf(bytes));
  if (!due.length) return;
  const dir = ownFolder();
  for (const [name, bytes] of due) writeFileSync(join(dir, `${name}.${from}`), what === 'make' ? writingTo(dir, new TextDecoder().decode(bytes)) : bytes);
  const r = startBlender(TOOL, [what, ...due.map(([name]) => join(dir, `${name}.${from}`))]);
  if (r.status !== 0) throw new Error(`Blender stopped (${r.signal ?? r.status}) at ${/.*^AT (.*?)$/ms.exec(r.stdout)?.[1]}\n${r.stderr.slice(-2000)}`);
  mkdirSync(join(KEPT, folder), { recursive: true });
  for (const [name, bytes] of due) {
    for (const ext of to) copyFileSync(join(dir, `${name}.${ext}`), kept(name, ext));
    writeFileSync(kept(name, what), keyOf(bytes));
  }
  rmSync(dir, { recursive: true });
}
const read = (folder: string, name: string, ext: string): Uint8Array => new Uint8Array(readFileSync(join(KEPT, folder, `${name}.${ext}`)));
const stateOf = (folder: string, name: string): unknown => JSON.parse(readFileSync(join(KEPT, folder, `${name}.json`), 'utf8'));
/** How what Blender exports of a file of ours differs from what it exports of its own */
const exported = (name: string, folder: string): string[] => compareGltf(parseGltf(read('blender', name, 'glb')), parseGltf(read(folder, name, 'glb')));
const fromBlender = (name: string): Uint8Array => read('blender', name, 'blend');
/** The IDs a file has, of the kinds bpy has: those without users are left out of it */
const idsIn = (bytes: Uint8Array): string[] =>
  new Records(readBlend(bytes)).ids.flatMap((r) => (r.has('id') && KINDS.has(r.inner('id').text('name').slice(0, 2)) && !(r.has('source') && r.num('source') === RENDERED) ? [r.inner('id').text('name')] : [])).sort();
const differentIds = (name: string): string[] => {
  const [theirs, ours] = [idsIn(fromBlender(name)), idsIn(read('ours', name, 'blend'))];
  return [...theirs.filter((x) => !ours.includes(x)).map((x) => `ID ${x}: missing`), ...ours.filter((x) => !theirs.includes(x)).map((x) => `ID ${x}: extra`)];
};

let full: Set<string>;
beforeAll(() => {
  // All of them, whichever are asked for: what a sound file is like is told by many
  inBlender('make', new Map([...cases, { name: RICH, file: `scripts/bpy-diff/${RICH}.py` }].map((c) => [c.name, readFileSync(c.file)])), 'blender');
  inBlender('open', new Map([...asked, RICH].map((name) => [name, fromBlender(name)])), 'blender');
  full = neverEmpty([...cases.map((c) => c.name), RICH].map(fromBlender));
});

const report: Record<string, Record<string, string[]>> = {};
/** Prints how the cases came out, and gives the differences that are not known */
function judge(what: string, known: Known[], found: Map<string, string[]>): string[] {
  const met = new Set<Known>();
  const fresh: string[] = [];
  let equal = 0;
  for (const [name, differences] of found) {
    const why = differences.map((d) => known.filter((k) => (k.in?.includes(name) ?? true) && k.what.test(d)));
    why.flat().forEach((k) => met.add(k));
    fresh.push(...differences.filter((_, i) => !why[i]?.length).map((d) => `${name} ${d}`));
    if (why.every((ks) => ks.some((k) => !k.in))) equal++;
  }
  report[what] = Object.fromEntries(found);
  mkdirSync(KEPT, { recursive: true });
  writeFileSync(`${KEPT}.json`, JSON.stringify(report, null, 1));
  console.log(`${what}: ${equal} equal, of ${found.size}; ${fresh.length ? `${fresh.length} new differences` : 'the others as expected'}`);
  if (found.size === cases.length) for (const k of known) if (!met.has(k)) console.log(`${what}: met no more, ${k.what}: ${k.why}`);
  return fresh;
}

/** Has Blender open the files that make() gives, but for those with a fault, and compares what it says of them */
async function compared(names: string[], folder: string, make: (name: string) => Uint8Array | Promise<Uint8Array>, compare: (name: string) => string[]): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const sound: Files = new Map();
  for (const name of names) {
    try {
      const bytes = await make(name);
      const wrong = faults(bytes, fromBlender(name), full);
      if (wrong.length) found.set(name, wrong.map((f) => `fault: ${f}`));
      else sound.set(name, bytes);
    } catch (e) {
      found.set(name, [`stopped: ${messageOf(e)}`]);
    }
  }
  inBlender('open', sound, folder);
  for (const name of sound.keys()) found.set(name, compare(name));
  return found;
}

test('a script leaves the same in our file as in Blender’s', async () => {
  const sources = new Map(cases.map((c) => [c.name, readFileSync(c.file, 'utf8')]));
  const found = await compared(
    asked.filter((name) => !name.startsWith(NODE_CASES)),
    'ours',
    async (name) => writeBlend(writeBlendFile((await runOurs(sources.get(name) ?? '')).blend).file),
    (name) => [...differentIds(name), ...exported(name, 'ours')]
  );
  expect(judge('ours', OURS, found)).toEqual([]);
});

test('a file of Blender’s is the same once we have read and written it', async () => {
  const found = await compared(asked, 'round', (name) => writeBlend(writeBlendFile(readBlendFile(fromBlender(name)).blend).file), (name) => [...compareStates(stateOf('blender', name), stateOf('round', name)), ...exported(name, 'round')]);
  const evaluated = [...found.values()].filter((all) => !all.some((d) => /^(evaluated|fault|stopped):/.test(d)));
  console.log(`round: the evaluated objects equal in ${evaluated.length}`);
  expect(judge('round', ROUND, found)).toEqual([]);
});

const object = (b: Blend, name: string): Obj => {
  const o = b.objects.find((x) => x.name === name);
  if (!o) throw new Error(`no object ${name}`);
  return o;
};
const meshOf = (b: Blend, name: string): Mesh => {
  const { data } = object(b, name);
  if (!(data instanceof Mesh)) throw new Error(`${name} has no mesh`);
  return data;
};
/** What is done through bpy to the file of blend-kept.py, and all that is different in it after */
const EDITS: Record<string, { edit: (b: Blend) => void; changes: string[] }> = {
  edited: {
    edit: (b) => {
      object(b, 'Flag').location = [4, 0, 3];
      object(b, 'Scatter').modifiers[0]?.settings.set('thickness', 0.5);
      object(b, 'Cage').name = 'Bars';
      object(b, 'Drum').modifiers[0]?.settings.set('angle', 1.5);
      const cube = meshOf(b, 'Cube');
      cube.data.co = cube.data.co.map((x, i) => (i ? x : x + 1));
      cube.materials[0]?.nodes.find((n) => n.idname === 'ShaderNodeBsdfPrincipled')?.inputs.set('Base Color', [1, 0, 0, 1]);
      const added = new Mesh();
      added.name = 'New';
      added.data = cube.data.copy();
      b.place(added);
      const newcomer = new Obj(added);
      newcomer.name = 'Newcomer';
      newcomer.modifiers.push({ name: 'Smooth', type: NODES, showViewport: true, showRender: true, onSpline: false, settings: new Map([['angle', 0.4]]) });
      b.place(newcomer);
      b.scene.collection.objects.push(newcomer);
    },
    changes: [
      'collections:Collection/all_objects', 'collections:Collection/objects', 'evaluated:Bars', 'evaluated:Cage', 'evaluated:Cube', 'evaluated:Drum', 'evaluated:Flag',
      'evaluated:Newcomer', 'evaluated:Scatter', 'materials:Material/node_tree/nodes/#/inputs/#/default_value', 'meshes:Cube/mesh',
      'meshes:Cube/texspace_location', 'meshes:Cube/texspace_size', 'meshes:New', 'objects:Bars', 'objects:Cage', 'objects:Drum/modifiers/#/properties/inputs/Input_1/value', 'objects:Flag/location',
      'objects:Flag/matrix_basis', 'objects:Flag/matrix_local', 'objects:Newcomer', 'objects:Scatter/modifiers/#/thickness',
      'scenes:Scene/collection/all_objects', 'scenes:Scene/collection/collection_objects', 'scenes:Scene/collection/objects',
      'scenes:Scene/layers/#/objects/Bars', 'scenes:Scene/layers/#/objects/Cage', 'scenes:Scene/layers/#/objects/Newcomer', 'scenes:Scene/objects'
    ]
  },
  deleted: {
    edit: (b) => {
      b.remove(object(b, 'Flag'));
      b.remove(object(b, 'Light'));
      const scatter = object(b, 'Scatter');
      scatter.modifiers = scatter.modifiers.filter((m) => m.type !== 'TRIANGULATE');
    },
    changes: [
      'collections:Collection/all_objects', 'collections:Collection/collection_objects', 'collections:Collection/objects', 'evaluated:Flag',
      'evaluated:Light', 'evaluated:Scatter', 'lights:Light', 'meshes:Grid.001', 'objects:Flag', 'objects:Light', 'objects:Scatter/modifiers',
      'scenes:Scene/collection/all_objects', 'scenes:Scene/layers/#/objects/Flag', 'scenes:Scene/layers/#/objects/Light', 'scenes:Scene/objects'
    ]
  },
  'without its material': {
    edit: (b) => b.materials.filter((m) => m.name === 'Material').forEach((m) => b.remove(m)),
    changes: ['evaluated:Cube', 'materials:Material', 'meshes:Cube/materials', 'objects:Cube/active_material', 'objects:Cube/material_slots/#/material', 'objects:Cube/material_slots/#/name']
  },
  'in a group of geometry nodes': {
    edit: (b) => {
      const g = b.node_groups.find((x) => x.name === 'Inner');
      const node = (idname: string): ShaderNode => {
        const n = g?.nodes.find((x) => x.idname === idname);
        if (!n) throw new Error(`no node ${idname}`);
        return n;
      };
      if (!g) return;
      // Nodes of types bpy does not have, too: a value, a link, another in the place of one
      node('GeometryNodeSetPosition').inputs.set('Selection', false);
      const gone = node('GeometryNodeObjectInfo');
      g.links = g.links.filter((l) => l.from !== gone && l.to !== gone);
      const bend = new ShaderNode('Bend', 'NodeReroute');
      bend.group = g;
      bend.carry({ n: '', id: '', t: 'GEOMETRY' });
      g.nodes = g.nodes.map((n) => (n === gone ? bend : n));
      g.links.push({ from: node('GeometryNodeSetPosition'), fromSocket: 'Geometry', to: bend, toSocket: 'Input' });
      for (const s of g.sockets) if (s.n === 'Turn') s.d = 1;
      g.sockets.push({ n: 'Count', id: `Socket_${g.next++}`, t: 'INT', d: 4, out: false, props: new Map() });
      g.arrange();
      b.fit(g);
    },
    changes: [
      'node_groups:Inner/interface/items_tree', 'node_groups:Inner/interface/root_panel/interface_items',
      ...['', 'color_tag', 'inputs', 'inputs/#/default_value', 'inputs/#/inferred_structure_type', 'inputs/#/is_linked', 'name', 'outputs', 'outputs/#/inferred_structure_type', 'socket_idname', 'transform_space', 'type', 'width'].map((k) => `node_groups:Inner/nodes/#/${k}`),
      'node_groups:Scatter/nodes/#/inputs'
    ]
  },
  resized: {
    edit: (b) => {
      for (const name of ['Head', 'Scatter']) meshOf(b, name).data = meshOf(b, 'Cube').data.copy();
    },
    changes: [
      'evaluated:Head', 'evaluated:Scatter', 'meshes:Grid/mesh', 'meshes:Grid/texspace_size', 'meshes:Icosphere/mesh', 'meshes:Icosphere/texspace_size'
    ]
  }
};

/** What of a file goes with an ID it shows */
const EDITOR = new Set(['SpaceNode', 'bNodeTreePath']);
/** A file without some IDs, and without the node editor, which may have had one of them open */
function without(file: BlendFile, ids: Set<bigint>): BlendFile {
  if (!ids.size) return file;
  let isOut = false;
  return { ...file, blocks: file.blocks.filter((b) => {
    if (b.code !== 'DATA') isOut = ids.has(b.address);
    return !isOut && !EDITOR.has(file.sdna.structs[b.struct]?.name ?? '');
  }) };
}

test('a save over a file of Blender’s changes only what was changed', () => {
  const altered = [...asked, RICH].filter((name) => {
    const own = fromBlender(name);
    const { blend, known } = readBlendFile(own);
    // Those that only what Blender left out of the file used, as the material of a deleted cube: they go now, as in Blender
    const used = blend.used();
    const unused = new Set([...known.ids].flatMap(([id, at]) => (id instanceof ID && !used.has(id) ? [at] : [])));
    const { file } = saveOver(own, blend, known);
    if (file.blocks.some((b) => unused.has(b.address))) return true;
    return !Buffer.from(writeBlend(without(file, unused))).equals(writeBlend(without(readBlend(own), unused)));
  });
  console.log(`kept: every block of ${asked.length + 1 - altered.length} files, of ${asked.length + 1}`);
  expect(altered).toEqual([]);

  const was = stateOf('blender', RICH);
  // Whether the script ran to its end
  expect(was).toHaveProperty('texts:notes');
  const own = fromBlender(RICH);
  const had = new Set(faults(own, own, full));
  const found = new Map<string, string[]>();
  const sound: Files = new Map();
  for (const [name, { edit }] of Object.entries(EDITS)) {
    const { blend, known } = readBlendFile(own);
    edit(blend);
    const bytes = writeBlend(saveOver(own, blend, known).file);
    const wrong = faults(bytes, own, full).filter((f) => !had.has(f));
    if (wrong.length) found.set(name, wrong.map((f) => `fault: ${f}`));
    else sound.set(name, bytes);
  }
  inBlender('open', sound, 'kept');
  for (const name of sound.keys()) {
    const places = compareStates(was, stateOf('kept', name)).map((d) => d.replace(/: .*/s, '').replaceAll(/\/\d+/g, '/#').replace(/^(evaluated:[^/]*|.*\/mesh)\/.*/, '$1'));
    found.set(name, [...new Set(places)].sort());
  }
  expect(Object.fromEntries(found)).toEqual(Object.fromEntries(Object.entries(EDITS).map(([name, { changes }]) => [name, changes])));
});
