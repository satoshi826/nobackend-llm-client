// .blend files as our writer makes them, read again; that Blender opens them the same is seen with Blender itself
import { loadPyodide, type PyodideAPI } from 'pyodide';
import { beforeAll, describe, expect, test } from 'vitest';
import { faults } from '../../../../scripts/bpy-diff/blend-check';
import { loadParts } from '../../../../scripts/bpy-diff/run';
import { BPY_PATH, installBpy } from '../index';
import { Armature, Mesh, TextCurve, type Blend, type Obj } from '../scene';
import { readBlend, writeBlend } from './file';
import { saveOver } from './keep';
import { readBlendFile } from './read';
import { Records } from './rec';
import { Sdna } from './sdna';
import { blenderDna } from './tables';
import { writeBlendFile } from './write';

const SCRIPT = `
import bpy
cube = bpy.context.object
cube.location = (1, 2, 3)
cube["size"] = 2.0
cube["parts"] = {"n": 3, "names": ["a", "b"]}
cube.modifiers.new("Round", "BEVEL").width = 0.25
cube.modifiers.new("Fine", "SUBSURF").levels = 2
cube.modifiers.new("Mirrored", "MIRROR").use_axis = (False, True, False)
cube.constraints.new("TRACK_TO").target = bpy.data.objects["Camera"]
cube.vertex_groups.new(name="Top").add([1, 3], 0.5, "REPLACE")
cube.shape_key_add(name="Basis")
cube.shape_key_add(name="Tall").data[0].co.z = 4
cube.keyframe_insert("location", frame=1)
cube.location.x = 5
cube.keyframe_insert("location", frame=20)
tree = cube.data.materials[0].node_tree
noise = tree.nodes.new("ShaderNodeTexNoise")
noise.inputs["Scale"].default_value = 7
tree.links.new(noise.outputs[0], tree.nodes["Principled BSDF"].inputs["Roughness"])
bpy.ops.mesh.primitive_cylinder_add()
bpy.ops.object.shade_auto_smooth(angle=0.5)
bpy.ops.object.text_add()
bpy.context.object.data.body = "né"
bpy.ops.object.armature_add()
`;
let py: PyodideAPI;
let blend: Blend;
let bytes: Uint8Array;

beforeAll(async () => {
  py = await loadPyodide();
  const session = installBpy(py, await loadParts());
  py.runPython(`import sys\nsys.path.insert(0, '${BPY_PATH}')`);
  py.runPython(SCRIPT);
  blend = session.blend;
  bytes = writeBlendFile(blend).bytes;
}, 60_000);

const named = (b: Blend, name: string): Obj => {
  const o = b.objects.find((x) => x.name === name);
  if (!o) throw new Error(`no object ${name}`);
  return o;
};
/** The blocks that are not the same in both */
const changed = (a: Uint8Array, b: Uint8Array): string[] => {
  const [x, y] = [readBlend(a), readBlend(b)];
  const was = new Map(x.blocks.map((k) => [k.address, k.data]));
  return y.blocks.filter((k) => was.get(k.address)?.join() !== k.data.join()).map((k) => y.sdna.structs[k.struct]?.name ?? '');
};

describe('a .blend file', () => {
  test('describes its structs as it was given them', () => {
    const again = Sdna.parse(blenderDna().encode());
    expect(again.structs).toEqual(blenderDna().structs);
  });

  test('has no fault', () => expect(faults(bytes, bytes, new Set())).toEqual([]));

  test('is the same bytes when its blocks are written again', () => expect(writeBlend(readBlend(bytes))).toEqual(bytes));

  test('gives back what was written', () => {
    const { blend: b, left } = readBlendFile(bytes);
    expect(left).toEqual([]);
    const [was, now] = [named(blend, 'Cube'), named(b, 'Cube')];
    expect(now.location).toEqual(was.location);
    expect(now.props).toEqual(was.props);
    expect(now.modifiers.map((m) => [m.name, m.type])).toEqual([['Round', 'BEVEL'], ['Fine', 'SUBSURF'], ['Mirrored', 'MIRROR']]);
    // One field in Blender
    expect(now.modifiers[0]?.settings).toEqual(new Map([...(was.modifiers[0]?.settings ?? []), ['width_pct', 0.25]]));
    expect(named(b, 'Cylinder').modifiers).toEqual(named(blend, 'Cylinder').modifiers);
    expect(now.constraints.map((c) => [c.type, c.settings.get('target')])).toEqual([['TRACK_TO', named(b, 'Camera')]]);
    if (!(was.data instanceof Mesh) || !(now.data instanceof Mesh)) throw new Error('no mesh');
    const [m, n] = [was.data.data, now.data.data];
    expect([...n.co]).toEqual([...m.co]);
    expect([...n.loopVert]).toEqual([...m.loopVert]);
    expect(n.uvLayers.map((u) => [u.name, [...u.uv]])).toEqual(m.uvLayers.map((u) => [u.name, [...u.uv]]));
    expect(n.groups).toEqual(m.groups);
    expect(n.shapes.map((k) => [k.name, [...k.co]])).toEqual(m.shapes.map((k) => [k.name, [...k.co]]));
    const [tree, old] = [now.data.materials[0], was.data.materials[0]];
    expect(tree?.nodes.map((x) => [x.name, x.idname, x.props, x.location])).toEqual(old?.nodes.map((x) => [x.name, x.idname, x.props, x.location]));
    expect(tree?.links.map((l) => [l.from.name, l.fromSocket, l.to.name, l.toSocket])).toEqual(old?.links.map((l) => [l.from.name, l.fromSocket, l.to.name, l.toSocket]));
    expect(was.animation?.action?.slots).toMatchObject(now.animation?.action?.slots ?? []);
    expect(b.curves.map((c) => (c instanceof TextCurve ? c.body : ''))).toEqual(['né']);
    expect(b.objects.flatMap((o) => (o.data instanceof Armature ? o.data.bones.map((x) => x.name) : []))).toEqual(['Bone']);
  });
});

describe('saving over a file', () => {
  /** The file with a type of modifier bpy does not know in place of Fine */
  const strange = (): Uint8Array => {
    const file = readBlend(bytes.slice());
    const cube = new Records(file).ids.find((r) => r.has('modifiers') && r.list('modifiers').length === 3);
    cube?.list('modifiers')[1]?.link().set({ type: 99 });
    return writeBlend(file);
  };

  test('changes nothing when nothing changed', () => {
    const { blend: b, known } = readBlendFile(strange());
    expect(changed(strange(), saveOver(strange(), b, known).bytes)).toEqual([]);
  });

  test('changes only what changed, and keeps what bpy does not know in its place', () => {
    const { blend: b, known, left } = readBlendFile(strange());
    expect(left).toEqual(['the modifier Fine of Cube']);
    const cube = named(b, 'Cube');
    cube.scale = [2, 2, 2];
    cube.modifiers.reverse();
    const out = saveOver(strange(), b, known).bytes;
    expect(new Set(changed(strange(), out))).toEqual(new Set(['Object', 'BevelModifierData', 'SubsurfModifierData', 'MirrorModifierData']));
    const r = new Records(readBlend(out)).ids.find((x) => x.has('modifiers') && x.list('modifiers').length === 3);
    expect(r?.list('modifiers').map((m) => m.link().text('name'))).toEqual(['Mirrored', 'Round', 'Fine']);
    expect(faults(out, bytes, new Set())).toEqual([]);
  });

  test('leaves nothing that leads to a deleted object', () => {
    const { blend: b, known } = readBlendFile(bytes);
    const camera = named(b, 'Camera');
    b.objects.splice(b.objects.indexOf(camera), 1);
    for (const c of [b.scene.collection, ...b.collections]) c.objects = c.objects.filter((o) => o !== camera);
    b.scene.camera = null;
    named(b, 'Cube').constraints[0]?.settings.set('target', null);
    const out = saveOver(bytes, b, known).bytes;
    expect(faults(out, bytes, new Set())).toEqual([]);
    expect(readBlendFile(out).blend.objects.map((o) => o.name)).not.toContain('Camera');
  });
});
