// .blend files as our writer makes them, read again; that Blender opens them the same is seen with Blender itself
import { loadPyodide, type PyodideAPI } from 'pyodide';
import { beforeAll, describe, expect, test } from 'vitest';
import { faults } from '../../../../scripts/bpy-diff/blend-check';
import interUrl from '../../../../scripts/bpy-diff/inter.otf?url&inline';
import { loadParts } from '../../../../scripts/bpy-diff/run';
import { fsOf } from '../../../../sandbox/pyodide';
import { messageOf } from '../../parse';
import { BPY_PATH, installBpy } from '../index';
import { floatsOf } from '../image-file';
import { addModifier } from '../modifiers';
import { png } from '../png';
import { Armature, Image, Mesh, TextCurve, type ShaderNode, type Blend, type Obj } from '../scene';
import { readBlend, writeBlend } from './file';
import { saveOver } from './keep';
import { openBlend } from './index';
import { readBlendFile } from './read';
import { Rec, Records } from './rec';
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
image = bpy.data.images.new("Baked", 2, 2, float_buffer=True)
image.pixels = [2.5, 0.25, 0, 1] * 4
image.pack()
target = tree.nodes.new("ShaderNodeTexImage")
target.image = image
noise.select = False
tree.nodes.active = target
tree.nodes.active = tree.nodes["Material Output"]
cube.pass_index = 3
cube.data.uv_layers.new(name="Baked").active_render = True
scene = bpy.context.scene
scene.cycles.samples = 16
scene.cycles.pixel_filter_type = "GAUSSIAN"
scene.render.bake.margin = 4
scene.render.bake.normal_g = "NEG_Y"
scene.render.bake.cage_object = cube
bpy.ops.mesh.primitive_cylinder_add()
bpy.ops.object.shade_auto_smooth(angle=0.5)
bpy.ops.object.text_add()
bpy.context.object.data.body = "né"
bpy.ops.object.armature_add()
`;
let py: PyodideAPI;
let session: ReturnType<typeof installBpy>;
let blend: Blend;
let bytes: Uint8Array;

beforeAll(async () => {
  py = await loadPyodide();
  session = installBpy(py, await loadParts());
  py.runPython(`import sys\nsys.path.insert(0, '${BPY_PATH}')`);
  py.runPython(SCRIPT);
  blend = session.blend;
  bytes = writeBlend(writeBlendFile(blend).file);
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
    expect(named(b, 'Cylinder').modifiers).toMatchObject(named(blend, 'Cylinder').modifiers);
    expect(now.constraints.map((c) => [c.type, c.settings.get('target')])).toEqual([['TRACK_TO', named(b, 'Camera')]]);
    if (!(was.data instanceof Mesh) || !(now.data instanceof Mesh)) throw new Error('no mesh');
    const [m, n] = [was.data.data, now.data.data];
    expect([...n.co]).toEqual([...m.co]);
    expect([...n.loopVert]).toEqual([...m.loopVert]);
    expect(n.uvLayers.map((u) => [u.name, [...u.uv]])).toEqual(m.uvLayers.map((u) => [u.name, [...u.uv]]));
    expect(n.groups).toEqual(m.groups);
    expect(n.shapes.map((k) => [k.name, [...k.co]])).toEqual(m.shapes.map((k) => [k.name, [...k.co]]));
    const [tree, old] = [now.data.materials[0], was.data.materials[0]];
    // An image comes back as its file: its pixels are held to the old ones below
    const props = (x: ShaderNode): unknown[] => [...x.props].map(([k, v]) => [k, v instanceof Image ? v.name : v]);
    expect(tree?.nodes.map((x) => [x.name, x.idname, props(x), x.location])).toEqual(old?.nodes.map((x) => [x.name, x.idname, props(x), x.location]));
    expect(tree?.links.map((l) => [l.from.name, l.fromSocket, l.to.name, l.toSocket])).toEqual(old?.links.map((l) => [l.from.name, l.fromSocket, l.to.name, l.toSocket]));
    expect(tree?.nodes.map((x) => x.select)).toEqual(old?.nodes.map((x) => x.select));
    expect([tree?.activeNode?.name, tree?.activeTexture?.name]).toEqual(['Material Output', 'Image Texture']);
    expect(b.images.map((i) => [i.name, i.float, i.colorspace, [...floatsOf(i)]])).toEqual([['Baked', true, 'Linear Rec.709', [2.5, 0.25, 0, 1, 2.5, 0.25, 0, 1, 2.5, 0.25, 0, 1, 2.5, 0.25, 0, 1]]]);
    expect([now.passIndex, n.activeUv, n.renderUv]).toEqual([3, m.activeUv, 1]);
    expect([b.scene.cycles, b.scene.bake, b.scene.bakeCage]).toEqual([blend.scene.cycles, blend.scene.bake, now]);
    expect(now.animation?.action?.slots).toMatchObject(was.animation?.action?.slots ?? []);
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
    expect(changed(strange(), writeBlend(saveOver(strange(), b, known).file))).toEqual([]);
  });

  test('changes only what changed, and keeps what bpy does not know in its place', () => {
    const { blend: b, known, left } = readBlendFile(strange());
    expect(left).toEqual(['the modifier Fine of Cube']);
    const cube = named(b, 'Cube');
    cube.scale = [2, 2, 2];
    cube.modifiers.reverse();
    const out = writeBlend(saveOver(strange(), b, known).file);
    expect(new Set(changed(strange(), out))).toEqual(new Set(['Object', 'BevelModifierData', 'SubsurfModifierData', 'MirrorModifierData']));
    const r = new Records(readBlend(out)).ids.find((x) => x.has('modifiers') && x.list('modifiers').length === 3);
    expect(r?.list('modifiers').map((m) => m.link().text('name'))).toEqual(['Mirrored', 'Round', 'Fine']);
    expect(faults(out, bytes, new Set())).toEqual([]);
  });

  test('keeps the other properties of a scene when one of Cycles is set', () => {
    const { blend: b, known } = readBlendFile(bytes);
    b.scene.cycles.set('seed', 5);
    b.scene.bake.set('margin', 9);
    const out = writeBlend(saveOver(bytes, b, known).file);
    const { blend: again } = readBlendFile(out);
    expect([again.scene.cycles, again.scene.bake]).toEqual([b.scene.cycles, b.scene.bake]);
    expect(faults(out, bytes, new Set())).toEqual([]);
  });

  test('says how long a picture is now, where the file had a longer one', () => {
    const file = readBlend(bytes.slice());
    const packed = new Records(file).ids.find((r) => r.has('packedfiles'))?.list('packedfiles')[0]?.to('packedfile');
    const block = file.blocks.find((b) => b.address === packed?.pointer('data'));
    if (!packed || !block) throw new Error('no picture');
    block.data = new Uint8Array([...block.data, ...new Uint8Array(64)]);
    packed.set({ size: block.data.length });
    const longer = writeBlend(file);
    const { blend: b, known } = readBlendFile(longer);
    const [image] = b.images;
    if (!image) throw new Error('no image');
    image.pixels = image.pixels.map((x, i) => (i % 4 === 3 ? x : x * 2));
    image.dirty = true;
    const out = writeBlend(saveOver(longer, b, known).file);
    expect(faults(out, longer, new Set())).toEqual([]);
    expect(readBlendFile(out).blend.images[0]?.pixels).toEqual(image.pixels);
  });

  test('puts what is new before the libraries, as what comes after one is taken for a part of it', () => {
    const file = readBlend(bytes);
    const struct = file.sdna.structs.findIndex((x) => x.name === 'Library');
    const linked = writeBlend({ ...file, blocks: [...file.blocks, { code: 'LI', address: 1n, struct, count: 1, data: new Uint8Array(file.sdna.structs[struct]?.size ?? 0) }] });
    const { blend: b, known } = readBlendFile(linked);
    b.scene.collection.objects.push(b.newObject('Added', b.newMesh('Added')));
    const out = writeBlend(saveOver(linked, b, known).file);
    expect(faults(out, linked, new Set())).toEqual([]);
    expect(readBlend(out).blocks.at(-1)?.code).toBe('LI');
  });

  test('leaves nothing that leads to a deleted object', () => {
    const { blend: b, known } = readBlendFile(bytes);
    const camera = named(b, 'Camera');
    b.objects.splice(b.objects.indexOf(camera), 1);
    for (const c of [b.scene.collection, ...b.collections]) c.objects = c.objects.filter((o) => o !== camera);
    b.scene.camera = null;
    named(b, 'Cube').constraints[0]?.settings.set('target', null);
    const out = writeBlend(saveOver(bytes, b, known).file);
    expect(faults(out, bytes, new Set())).toEqual([]);
    expect(readBlendFile(out).blend.objects.map((o) => o.name)).not.toContain('Camera');
  });

  test('leaves out what has no users any more, and takes it back when it has', () => {
    const { blend: b, known } = readBlendFile(bytes);
    const cylinder = named(b, 'Cylinder');
    const holders = [b.scene.collection, ...b.collections].filter((c) => c.objects.includes(cylinder));
    for (const c of holders) b.unlink(c, cylinder);
    const without = saveOver(bytes, b, known);
    const first = writeBlend(without.file);
    expect(faults(first, bytes, new Set())).toEqual([]);
    expect(readBlendFile(first).blend.objects.map((o) => o.name)).not.toContain('Cylinder');
    // Its mesh had a user when the file was written, and goes with the next save
    expect(readBlendFile(first).blend.meshes.map((m) => m.name)).toContain('Cylinder');
    for (const c of holders) b.link(c, cylinder);
    b.newMesh('Bare');
    const second = writeBlend(saveOver(first, b, without.known).file);
    expect(faults(second, bytes, new Set())).toEqual([]);
    const { blend: again } = readBlendFile(second);
    expect(named(again, 'Cylinder').data?.name).toBe('Cylinder');
    expect(again.meshes.map((m) => m.name)).not.toContain('Bare');
  });

  test('keeps what only something bpy does not know uses', () => {
    const { blend: made } = readBlendFile(bytes);
    const texture = made.newTexture('Relief');
    const cube = named(made, 'Cube');
    addModifier(cube, 'Relief', 'DISPLACE').settings.set('texture', texture);
    const file = readBlend(writeBlend(writeBlendFile(made).file));
    new Records(file).ids.flatMap((r) => (r.has('modifiers') ? r.list('modifiers') : [])).find((m) => m.link().text('name') === 'Relief')?.link().set({ type: 99 });
    const strangely = writeBlend(file);
    const { blend: b, known } = readBlendFile(strangely);
    expect(b.textures.map((t) => [t.name, b.users(t)])).toEqual([['Relief', 0]]);
    expect(readBlendFile(writeBlend(saveOver(strangely, b, known).file)).blend.textures.map((t) => t.name)).toEqual(['Relief']);
  });
});

/** The file with a change to one of its records: the first that has these fields */
function altered(fields: string[], change: (r: Rec) => void): Uint8Array {
  const file = readBlend(bytes.slice());
  const all = file.blocks.flatMap((b) => {
    const struct = file.sdna.structs[b.struct];
    return struct?.size && fields.every((f) => struct.fields.has(f)) ? [new Rec(file.sdna, struct, b.data, 0, undefined, b.address)] : [];
  });
  if (!all[0]) throw new Error(`nothing has ${fields.join()}`);
  change(all[0]);
  return writeBlend(file);
}
const opening = (b: Uint8Array): string => {
  try {
    return `opened, without ${openBlend('a.blend', b).left.join()}`;
  } catch (e) {
    return messageOf(e);
  }
};

describe('a file that is broken', () => {
  test('says what is wrong with it', () => {
    const cannot = 'Error: Cannot read file "a.blend": ';
    expect(opening(bytes)).toBe('opened, without ');
    expect(opening(bytes.slice(0, 9000))).toBe(`${cannot}it ends early`);
    expect(opening(new TextEncoder().encode('BLENDER_v279 of 32 bits'))).toMatch(`${cannot}it is not a .blend file`);
    expect(opening(Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3))).toBe(`${cannot}it is packed, but not whole`);
    expect(opening(altered(['totvert', 'totloop'], (r) => r.set({ totvert: 5 })))).toMatch(/ of its mesh \w+ is not one for each$/);
    expect(opening(altered(['totvert', 'totloop'], (r) => r.set({ totvert: 2 ** 31 - 1 })))).toMatch(/say they hold more than they do$/);
    const old = writeBlend({ ...readBlend(bytes), version: 405 });
    expect(opening(old)).toBe(`${cannot}Blender 4.5 saved it, and only files of Blender 5.0 and later can be opened here; saved again in Blender 5, it opens`);
  });

  test('is not read round and round', () => {
    const file = readBlend(bytes.slice());
    const cube = new Records(file).ids.find((r) => r.has('modifiers') && r.list('modifiers').length === 3);
    const all = cube?.list('modifiers') ?? [];
    all.at(-1)?.link().set({ next: all[0]?.home ?? 0n });
    expect(opening(writeBlend(file))).toMatch(/lead round in a circle/);
  });

  test('ends in an error or opens, wherever its bytes are wrong', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const blocks = readBlend(bytes).blocks.filter((b) => b.data.length > 8);
    const start = performance.now();
    for (let i = 0; i < 150; i++) {
      const own = bytes.slice();
      for (let k = random(20); k >= 0; k--) {
        const { data } = blocks[random(blocks.length)] ?? { data: bytes };
        const place = data.byteOffset + (random(data.length - 7) & ~7);
        new DataView(own.buffer).setBigUint64(place, i % 2 ? BigInt(random(2 ** 31)) << BigInt(random(33)) : (blocks[random(blocks.length)]?.address ?? 0n), true);
      }
      expect(opening(own)).toMatch(/^(opened|Error: Cannot read file "a\.blend": )/);
    }
    // Each takes a few hundredths of a second: one that went on for long would be over this by itself
    expect(performance.now() - start).toBeLessThan(60_000);
  });
});

describe('a file of another version', () => {
  /** The file as a Blender would have saved it whose structs lack these fields, or have them as another type */
  const without = (gone: Record<string, string[] | 'all'>, other: Record<string, string> = {}): Uint8Array => {
    const file = readBlend(bytes);
    const older = Sdna.of(Object.fromEntries(file.sdna.structs.slice(1).map((s) => [gone[s.name] === 'all' ? `Not${s.name}` : s.name, [...s.fields.values()].flatMap((f) => (gone[s.name]?.includes(f.name) ? [] : [`${other[`${s.name}.${f.name}`] ?? f.type} ${f.text}`])).join(';')])));
    const blocks = file.blocks.map((b) => {
      const [from, to] = [file.sdna.structs[b.struct], older.structs[b.struct]];
      if (!from?.size || !to) return b;
      const data = new Uint8Array(to.size * b.count);
      for (let i = 0; i < b.count; i++) new Rec(older, to, data, i * to.size).copy(new Rec(file.sdna, from, b.data, i * from.size));
      return { ...b, data };
    });
    return writeBlend({ version: 500, blocks, dna: older.encode() });
  };

  test('has what a new one has where it lacks a field', () => {
    const file = without({ Object: ['empty_drawsize'], Camera: ['lens'], ModifierData: ['system_properties'], BevelModifierData: ['segments'] });
    const { blend: b } = readBlendFile(file);
    expect(b.cameras[0]?.lens).toBe(50);
    expect(named(b, 'Camera').emptyDisplaySize).toBe(1);
    expect(named(b, 'Cube').modifiers[0]?.settings.get('segments')).toBe(1);
    // As Blender before 5.3 keeps it
    expect(named(b, 'Cylinder').modifiers).toMatchObject(named(blend, 'Cylinder').modifiers);
  });

  test('takes what is new, though it calls the types of its fields otherwise', () => {
    // As Blender 5.0 does, padding apart
    const file = without({}, { 'Object.data': 'void', 'Object.restrictflag': 'short', 'Mesh.runtime': 'MeshRuntimeHandle' });
    const { blend: b, known } = readBlendFile(file);
    const added = b.newObject('Added', b.newMesh('Added'));
    b.scene.collection.objects.push(added);
    const out = writeBlend(saveOver(file, b, known).file);
    expect(faults(out, file, new Set())).toEqual([]);
    expect(named(readBlendFile(out).blend, 'Added').data).toBeInstanceOf(Mesh);
  });

  test('is saved over without what it has no place for, which it says', () => {
    const file = without({ BevelModifierData: ['width'], SmoothModifierData: 'all' });
    const { blend: b, known } = readBlendFile(file);
    const cube = named(b, 'Cube');
    cube.modifiers[0]?.settings.set('segments', 4);
    addModifier(cube, 'Soft', 'SMOOTH');
    const { file: out, left } = saveOver(file, b, known);
    expect([out.version, left]).toEqual([500, ['SmoothModifierData, which the Blender that saved the file does not have']]);
    expect(faults(writeBlend(out), file, new Set())).toEqual([]);
    expect(readBlendFile(writeBlend(out)).blend.objects.find((o) => o.name === 'Cube')?.modifiers[0]?.settings.get('segments')).toBe(4);
  });
});

describe('a script', () => {
  const said = (code: string): string => {
    let out = '';
    py.setStdout({ batched: (x) => (out += `${x}\n`) });
    py.runPython(code);
    return out;
  };

  test('is told what bpy did not take, and keeps it through one save after another', () => {
    const file = readBlend(bytes.slice());
    const cube = new Records(file).ids.find((r) => r.has('modifiers') && r.list('modifiers').length === 3);
    cube?.list('modifiers')[1]?.link().set({ type: 99 });
    fsOf(py).mkdirTree('/tmp/b/textures');
    fsOf(py).writeFile('/tmp/b/strange.blend', writeBlend(file));
    expect(said('import bpy\nbpy.ops.wm.open_mainfile(filepath="/tmp/b/strange.blend")')).toBe('Warning: this bpy does not have, and so did not take from "strange.blend": the modifier Fine of Cube. Saving to a .blend keeps them in the file.\n');
    said('bpy.data.objects["Cube"].location.x = 9\nbpy.ops.wm.save_mainfile()\nbpy.data.objects.new("More", None)\nbpy.context.collection.objects.link(bpy.data.objects["More"])\nbpy.ops.wm.save_as_mainfile(filepath="/tmp/b/again.blend")');
    expect(said('bpy.ops.wm.open_mainfile(filepath="/tmp/b/again.blend")\nprint(bpy.data.objects["Cube"].location.x, "More" in bpy.data.objects)')).toMatch(/the modifier Fine of Cube.*\n9\.0 True\n$/);
    expect(said('bpy.ops.wm.save_as_mainfile(filepath="/tmp/b/x.gltf")')).toMatch(/^Warning: "x\.gltf" is without what this bpy did not take from "again\.blend": the modifier Fine of Cube\.$/m);
  });

  test('is told what shows of the things bpy does have and is lost', () => {
    const file = readBlend(bytes.slice());
    const all = new Records(file);
    const by = (field: string) => all.ids.filter((r) => r.has(field));
    by('restrictflag')[0]?.set({ restrictflag: 1024 });
    by('view_settings')[0]?.inner('view_settings').set({ view_transform: 'Filmic', exposure: 0.5 });
    by('dof')[0]?.inner('dof').set({ flag: 1 });
    const { left } = openBlend('a.blend', writeBlend(file));
    expect(left.map((x) => x.replace(/(Armature|Camera)$/, '…')).sort()).toEqual(['the depth of field of the camera …', 'the look (Filmic, exposure 0.5) of Scene', 'which rays see …']);
  });

  test('has geometry nodes and what their modifier gives them; those bpy cannot work out are named, and are kept', () => {
    expect(said(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
g = bpy.data.node_groups.new("Lift", "GeometryNodeTree")
g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
g.interface.new_socket("Tall", in_out="OUTPUT", socket_type="NodeSocketFloat")
for name, kind in (("Geometry", "Geometry"), ("By", "Vector"), ("How", "Menu"), ("Size", "Float"), ("What", "Object")):
    g.interface.new_socket(name, in_out="INPUT", socket_type="NodeSocket" + kind)
gin, gout, move, line, bake = (g.nodes.new(t) for t in ("NodeGroupInput", "NodeGroupOutput", "GeometryNodeTransform", "GeometryNodeResampleCurve", "GeometryNodeBake"))
for a, b in ((gin.outputs[0], move.inputs[0]), (gin.outputs["By"], move.inputs["Translation"]), (gin.outputs["How"], line.inputs["Mode"]), (move.outputs[0], gout.inputs[0]), (gin.outputs["Size"], gout.inputs["Tall"])):
    g.links.new(a, b)
bpy.ops.mesh.primitive_plane_add()
o = bpy.context.object
o.data.attributes.new("dens", "FLOAT", "POINT").data.foreach_set("value", [1, 2, 3, 4])
m = o.modifiers.new("Lift", "NODES")
m.node_group = g
def give(m):
    return {s.name: getattr(m.properties.inputs, s.identifier) for s in m.node_group.interface.items_tree if s.in_out == "INPUT"}
give(m)["By"].value = (0, 0, 2)
give(m)["What"].value = o
give(m)["Size"].type = "ATTRIBUTE"
give(m)["Size"].attribute_name = "dens"
m.properties.outputs.Socket_1.attribute_name = "tall"
def told():
    m = bpy.data.objects["Plane"].modifiers[0]
    me = bpy.data.objects["Plane"].evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    x = give(m)
    return [list(x["By"].value), x["What"].value.name, x["Size"].type, x["Size"].attribute_name, [v.co.z for v in me.vertices], [d.value for d in me.attributes["tall"].data], [n.bl_idname for n in m.node_group.nodes], len(m.node_group.links)]
before = told()
print(before[:6])
for kind in ("blend", "glb"):
    bpy.ops.wm.save_as_mainfile(filepath="/tmp/b/lift." + kind)
    bpy.ops.wm.open_mainfile(filepath="/tmp/b/lift." + kind)
    print(told() == before)`)).toBe(`[[0.0, 0.0, 2.0], 'Plane', 'ATTRIBUTE', 'dens', [2.0, 2.0, 2.0, 2.0], [1.0, 2.0, 3.0, 4.0]]
Warning: this bpy does not have, and so did not take from "lift.blend": the geometry node GeometryNodeBake of Lift. Saving to a .blend keeps them in the file.
True
Warning: "lift.glb" is without what this bpy did not take from "lift.blend": the geometry node GeometryNodeBake of Lift.
True
`);
  });

  test('has the pictures beside the file, which stay beside it', () => {
    fsOf(py).writeFile('/tmp/b/textures/wood.png', png(1, 1, 4, Uint8Array.of(255, 0, 0, 255)));
    said(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.data.images.load("/tmp/b/textures/wood.png").use_fake_user = True
bpy.ops.wm.save_as_mainfile(filepath="/tmp/b/wood.blend", compress=False)`);
    const file = readBlend(fsOf(py).readFile('/tmp/b/wood.blend'));
    const image = new Records(file).ids.find((r) => r.has('packedfiles'));
    image?.set({ name: '//textures/wood.png' }).inner('packedfiles').set({ first: 0n, last: 0n });
    fsOf(py).writeFile('/tmp/b/wood.blend', writeBlend(file));
    expect(said(`bpy.ops.wm.open_mainfile(filepath="/tmp/b/wood.blend")\nprint(list(bpy.data.images["wood.png"].pixels[:4]))\nbpy.ops.wm.save_mainfile(compress=False)`)).toBe('[1.0, 0.0, 0.0, 1.0]\n');
    const holds = () => new Records(readBlend(fsOf(py).readFile('/tmp/b/wood.blend'))).ids.find((r) => r.has('packedfiles'))?.list('packedfiles').length;
    expect(holds()).toBe(0);
    expect(said('import os\nos.remove("/tmp/b/textures/wood.png")\nbpy.ops.wm.open_mainfile(filepath="/tmp/b/wood.blend")')).toMatch(/the picture of the image wood\.png \(\/\/textures\/wood\.png\)/);
  });

  test('has the fonts of its texts, in it or beside it, and how each character looks', () => {
    const font = new Uint8Array(Buffer.from(interUrl.slice(interUrl.indexOf(',') + 1), 'base64'));
    fsOf(py).writeFile('/tmp/inter.otf', font);
    said(`import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.object.text_add()
text = bpy.context.object.data
text.font = bpy.data.fonts.load("/tmp/inter.otf")
text.body = "né o"
text.body_format[1].use_underline = True
text.body_format[2].kerning = 3
text.text_boxes[0].width = 0.5
bpy.ops.font.textbox_add()
text.text_boxes[1].x = 4
text.overflow = "TRUNCATE"
bpy.ops.wm.save_as_mainfile(filepath="/tmp/text.blend", compress=False)`);
    const look = 'text = bpy.data.curves[0]\nprint(text.font.name, [f.use_underline for f in text.body_format], text.body_format[2].kerning, [(round(b.x, 3), round(b.width, 3)) for b in text.text_boxes], text.overflow, round(bpy.data.objects[0].dimensions.x, 3))\n';
    const now = said(look);
    expect(now).toMatch(/^Inter outlines Regular \[False, True, False, False\] 3\.0 \[\(0\.0, 0\.5\), \(4\.0, 0\.5\)\] TRUNCATE \d/);
    expect(said(`bpy.ops.wm.open_mainfile(filepath="/tmp/text.blend")\n${look}`)).toBe(now);
    // Beside it, as Blender leaves a font that is not packed
    const file = readBlend(fsOf(py).readFile('/tmp/text.blend'));
    const held = new Records(file).ids.find((r) => r.has('packedfile') && r.to('packedfile'));
    held?.set({ name: '//inter.otf', packedfile: 0n });
    fsOf(py).writeFile('/tmp/text.blend', writeBlend(file));
    expect(said(`bpy.ops.wm.open_mainfile(filepath="/tmp/text.blend")\n${look}`)).toBe(now);
    expect(said('import os\nos.remove("/tmp/inter.otf")\nbpy.ops.wm.open_mainfile(filepath="/tmp/text.blend")')).toMatch(/the font Inter outlines Regular \(\/\/inter\.otf\), whose texts are drawn in the built-in one/);
  });
});
