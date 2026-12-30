// What was changed in the model of a .blend, put into the file: read again, it is there, and all else is as it was
import { loadPyodide, type PyodideAPI } from 'pyodide';
import { beforeAll, expect, test } from 'vitest';
import { faults } from '../../../../scripts/bpy-diff/blend-check';
import { loadParts } from '../../../../scripts/bpy-diff/run';
import { glb } from '../gltf-buffer';
import { arr, isJson, obj, readGltf, type Json } from '../gltfread';
import { BPY_PATH, edited, installBpy, shown, type Shown } from '../index';
import * as part from './index';

const SCENE = `
import bpy, math
from mathutils import Vector
bpy.ops.wm.read_factory_settings()
D, C = bpy.data, bpy.context
cube, light, cam = D.objects["Cube"], D.objects["Light"], D.objects["Camera"]
cube.location = (1, 2, 3)
cube.rotation_mode = "XYZ"
cube.modifiers.new("Round", "BEVEL").width = 0.25
C.scene.render.resolution_x, C.scene.render.resolution_y, C.scene.render.resolution_percentage = 1600, 800, 50
C.scene["mood"] = "calm"
cam.data.dof.use_dof = True
cam.data.dof.focus_object = cube
cam.data.dof.aperture_fstop = 4
light.data.exposure = 1
sun = D.objects.new("Sun", D.lights.new("Sun", "SUN"))
sun.data.angle = math.radians(2)
C.collection.objects.link(sun)
area = D.objects.new("Panel", D.lights.new("Panel", "AREA"))
C.collection.objects.link(area)
def ball(name, x, parent=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=6, location=(x, 0, 0))
    o = C.object
    o.name = o.data.name = name
    o.parent = parent
    m = D.materials.new(name)
    m.use_nodes = True
    o.data.materials.append(m)
    return o, m.node_tree, m.node_tree.nodes["Principled BSDF"]
plain, tree, bsdf = ball("Plain", 3)
bsdf.inputs["Roughness"].default_value = 0.3
noisy, tree, bsdf = ball("Noisy", 5, plain)
noise = tree.nodes.new("ShaderNodeTexNoise")
ramp = tree.nodes.new("ShaderNodeValToRGB")
tree.links.new(noise.outputs[0], ramp.inputs[0])
tree.links.new(ramp.outputs[0], bsdf.inputs["Base Color"])
follower, tree, bsdf = ball("Follower", 7)
follower.constraints.new("COPY_LOCATION").target = light
gone, tree, bsdf = ball("Gone", 9)
keyed, tree, bsdf = ball("Keyed", 11)
keyed.shape_key_add(name="Basis")
keyed.shape_key_add(name="Tall").data[0].co.z = 4
hidden, tree, bsdf = ball("Hidden", 13)
hidden.hide_render = hidden.hide_viewport = True
`;
const LOOK = `
import bpy, json, math
def look():
    D, r = bpy.data, lambda v: [round(x, 3) for x in v]
    cam, light = D.objects["Camera"].data, D.objects["Light"].data
    p = lambda n: D.materials[n].node_tree.nodes["Principled BSDF"].inputs
    s = bpy.context.scene
    x, y = s.render.resolution_x, s.render.resolution_y
    up = 2 * math.atan(cam.sensor_width / 2 / cam.lens * min(1, y / x))
    return dict(
        objects=sorted(o.name for o in D.objects), cube=r(D.objects["Cube"].location), mods=[m.type for m in D.objects["Cube"].modifiers],
        rotation=[D.objects["Cube"].rotation_mode, *r(D.objects["Cube"].rotation_euler)],
        follower=r(D.objects["Follower"].matrix_world.translation), parents={o.name: o.parent.name for o in D.objects if o.parent},
        camera=[round(math.degrees(up), 2), cam.dof.use_dof, round(cam.dof.aperture_fstop, 3), round(cam.dof.focus_distance, 3), cam.dof.focus_object and cam.dof.focus_object.name],
        light=[round(light.energy, 2), light.exposure, r(light.color)], sun=round(math.degrees(D.lights["Sun"].angle), 3),
        size=[s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage], props=json.loads(json.dumps({k: v.to_dict() if hasattr(v, "to_dict") else v for k, v in s.items() if k != "cycles"})),
        plain=[round(p("Plain")["Roughness"].default_value, 3), r(p("Plain")["Base Color"].default_value)],
        noisy=sorted(n.bl_idname for n in D.materials["Noisy"].node_tree.nodes), tall=round(D.shape_keys[0].key_blocks["Tall"].value, 3) if len(D.shape_keys) else None,
        hidden=sorted(o.name for o in D.objects if o.hide_render), scene_camera=s.camera.name)
print(json.dumps(look()))
`;
let py: PyodideAPI;
let session: ReturnType<typeof installBpy>;
let file: Uint8Array;
let model: Shown;

beforeAll(async () => {
  py = await loadPyodide();
  session = installBpy(py, await loadParts());
  py.runPython(`import sys\nsys.path.insert(0, '${BPY_PATH}')`);
  py.runPython(SCENE);
  file = part.saveBlend(session.blend, { compress: false, moved: false }).bytes;
  const r = await shown(part, file, async () => new Map());
  if (!('glb' in r)) throw new Error(r.why);
  model = r;
});

const none = async () => new Map<string, Uint8Array>();
const split = (bytes: Uint8Array): { json: Json; bin: Uint8Array } => {
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  return { json: obj(JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)))), bin: bytes.subarray(28 + length) };
};
/** What Python finds in a .blend */
function look(bytes: Uint8Array): Json {
  session.blend = part.openBlend('/a.blend', bytes).blend;
  let said = '';
  py.setStdout({ batched: (s) => void (said += s) });
  py.runPython(LOOK);
  return obj(JSON.parse(said));
}
/** The file after `change` of its model's JSON, which is as the file was before */
async function after(change: (json: Json, named: (kind: string, name: string) => Json) => void, from = file, of = model): Promise<{ look: Json; untaken: string[]; bytes: Uint8Array }> {
  const { json, bin } = split(of.glb);
  const named = (kind: string, name: string): Json => obj(arr(kind === 'lights' ? obj(obj(json.extensions).KHR_lights_punctual).lights : json[kind]).find((x) => isJson(x) && x.name === name));
  change(json, named);
  const r = await edited(part, from, none, of.glb, glb(new TextEncoder().encode(JSON.stringify(json)), bin));
  expect(faults(r.file, from, new Set())).toEqual([]);
  return { look: look(r.file), untaken: r.untaken.map((x) => [x.what, x.name, x.why].filter(Boolean).join(' ')), bytes: r.file };
}

test('the model tells what the editor asks for: the size of the picture, what is sharp, how wide the sun is, what is hidden', () => {
  const { json } = split(model.glb);
  expect(obj(obj(arr(json.scenes)[0]).extras)).toMatchObject({ mood: 'calm', render: { width: 800, height: 400 } });
  const camera = obj(arr(json.cameras)[0]);
  expect(camera.extras).toMatchObject({ fStop: 4, focusDistance: 10, focusOn: arr(json.nodes).findIndex((n) => obj(n).name === 'Cube') });
  expect(arr(obj(obj(json.extensions).KHR_lights_punctual).lights).map((l) => obj(obj(l).extras).angularDiameter)).toEqual([undefined, undefined, expect.closeTo(2)]);
  expect(arr(json.nodes).map(obj).filter((n) => JSON.stringify(n).includes('"visible":false')).map((n) => n.name)).toEqual(['Hidden']);
});

test('an area light shows as a spot as wide and as bright straight ahead, and stays an area light', async () => {
  const near = (x: number): unknown => expect.closeTo(x, 4);
  const panel = (bytes: Uint8Array, name = 'Panel') => part.openBlend('/a.blend', bytes).blend.lights.find((l) => l.name === name);
  const { json } = split(model.glb);
  const lights = arr(obj(obj(json.extensions).KHR_lights_punctual).lights).map(obj);
  // 10 W over half a sphere, by the cosine: 10 / pi straight ahead
  expect(lights.find((l) => l.name === 'Panel')).toMatchObject({ type: 'spot', intensity: near(10 / Math.PI), spot: { innerConeAngle: 0, outerConeAngle: near(Math.PI / 2) } });
  const r = await after((all, named) => {
    const light = named('lights', 'Panel');
    arr(all.nodes).push({ name: 'Second', extensions: { KHR_lights_punctual: { light: lights.length } } });
    arr(obj(arr(all.scenes)[0]).nodes).push(arr(all.nodes).length - 1);
    arr(obj(obj(all.extensions).KHR_lights_punctual).lights).push({ ...light, name: 'Second' });
    light.intensity = Number(light.intensity) * 2;
  });
  expect(panel(r.bytes)).toMatchObject({ type: 'AREA', shape: 'SQUARE', size: 0.25, energy: near(20), spread: near(Math.PI) });
  expect(panel(r.bytes, 'Second')).toMatchObject({ type: 'AREA', shape: 'SQUARE', size: 0.25, energy: near(10) });
  const narrow = await after((_, named) => void Object.assign(obj(named('lights', 'Panel').spot), { outerConeAngle: Math.PI / 4 }));
  expect(panel(narrow.bytes)).toMatchObject({ type: 'AREA', spread: near(Math.PI / 2), energy: near(10 * (1 - Math.PI / 4)) });
});

test('a file with nothing changed is what it was', async () => {
  const before = look(file);
  const r = await after(() => {});
  expect(r.look).toEqual(before);
  expect(r.untaken).toEqual([]);
});

test('takes what the editor changes, and leaves the rest: modifiers, nodes, constraints, names', async () => {
  const before = look(file);
  const r = await after((json, named) => {
    named('nodes', 'Cube').translation = [0, 5, 0];
    const camera = named('cameras', 'Camera');
    camera.perspective = { ...obj(camera.perspective), yfov: Math.PI / 4 };
    camera.extras = { ...obj(camera.extras), fStop: 1.4, focusDistance: 6, focusOn: arr(json.nodes).findIndex((n) => obj(n).name === 'Plain') };
    const light = named('lights', 'Light');
    Object.assign(light, { intensity: Number(light.intensity) * 3, color: [1, 0.5, 0] });
    named('lights', 'Sun').extras = { angularDiameter: 5 };
    const scene = obj(arr(json.scenes)[0]);
    scene.extras = { ...obj(scene.extras), mood: undefined, environment: { type: 'studio', intensity: 2, rotation: 0 }, render: { width: 1000, height: 1000, samples: 64 } };
    const plain = named('materials', 'Plain');
    plain.pbrMetallicRoughness = { ...obj(plain.pbrMetallicRoughness), roughnessFactor: 0.75, baseColorFactor: [0.5, 0.25, 0.125, 1] };
    named('nodes', 'Keyed').weights = [0.6];
    named('nodes', 'Plain').extensions = { KHR_node_visibility: { visible: false } };
    delete named('nodes', 'Hidden').extensions;
    const at = arr(json.nodes).findIndex((n) => obj(n).name === 'Gone');
    scene.nodes = arr(scene.nodes).filter((n) => n !== at);
    named('nodes', 'Gone').name = 'Added';
    named('nodes', 'Added').translation = [0, 0, 1];
    named('nodes', 'Cube').children = [at];
  });
  expect(r.untaken).toEqual([]);
  expect(r.look).toEqual({
    ...before,
    objects: arr(before.objects).map((x) => String(x === 'Gone' ? 'Added' : x)).toSorted((a, b) => a.localeCompare(b)),
    cube: [0, 0, 5],
    parents: { ...obj(before.parents), Added: 'Cube' },
    camera: [45, true, 1.4, 6, 'Plain'],
    light: [3000, 1, [1, 0.5, 0]],
    sun: 5,
    size: [1000, 1000, 100],
    props: { environment: { type: 'studio', intensity: 2, rotation: 0 }, render: { samples: 64 } },
    plain: [0.75, [0.5, 0.25, 0.125, 1]],
    tall: 0.6,
    // What is under a hidden node is hidden with it
    hidden: ['Noisy', 'Plain']
  });
});

test('a color that nodes work out is multiplied, once: the next change goes to the same node', async () => {
  const tint = (by: number) => (_: Json, named: (kind: string, name: string) => Json) => {
    const m = named('materials', 'Noisy');
    m.pbrMetallicRoughness = { ...obj(m.pbrMetallicRoughness), baseColorFactor: [by, 1, 1, 1] };
  };
  const nodes = ['ShaderNodeBsdfPrincipled', 'ShaderNodeMix', 'ShaderNodeOutputMaterial', 'ShaderNodeTexNoise', 'ShaderNodeValToRGB'];
  const first = await after(tint(0.5));
  expect([first.look.noisy, first.untaken]).toEqual([nodes, []]);
  const again = await shown(part, first.bytes, none);
  if (!('glb' in again)) throw new Error(again.why);
  const second = await after(tint(0.5), first.bytes, again);
  expect(second.look.noisy).toEqual(nodes);
  py.runPython('m = next(n for n in bpy.data.materials["Noisy"].node_tree.nodes if n.bl_idname == "ShaderNodeMix")');
  expect(py.runPython('round(m.inputs["B"].default_value[0], 3) if False else sorted(round(i.default_value[0], 3) for i in m.inputs if i.type == "RGBA" and not i.is_linked)[0]')).toBe(0.25);
});

test('says what it cannot take', async () => {
  const r = await after((_, named) => {
    named('nodes', 'Follower').translation = [0, 0, 0];
    named('materials', 'Plain').extensions = { KHR_materials_scatter: { strength: 1 } };
  });
  expect(r.untaken).toEqual(['place Follower', 'material Plain scatter']);
});

const MOVING = `
import bpy, math
bpy.ops.wm.read_factory_settings()
D, C = bpy.data, bpy.context
D.objects.remove(D.objects["Light"])
base = D.objects.new("Base", None)
C.collection.objects.link(base)
base.location, base.rotation_euler, base.scale = (1, 0, 0), (0, 0, 0.5), (2, 2, 2)
cube, cam = D.objects["Cube"], D.objects["Camera"]
cube.parent = base
cube.name = "Box"
for f, x, a in [(1, 0, 0), (11, 2, 1), (21, 0, 3)]:
    cube.location, cube.rotation_euler, cam.location = (x, 0, 0), (a, 0, 0), (7, -7, 5 + x)
    for o, p in [(cube, "location"), (cube, "rotation_euler"), (cam, "location")]: o.keyframe_insert(p, frame=f)
cube.animation_data.action.name = "Go"
cube.shape_key_add(name="Basis")
cube.shape_key_add(name="Tall").data[0].co.z = 4
bone = D.armatures.new("Rig")
rig = D.objects.new("Rig", bone)
C.collection.objects.link(rig)
C.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
for i, name in enumerate(["Low", "High"]):
    b = bone.edit_bones.new(name)
    b.head, b.tail = (0, 0, i), (0.3 * i, 0, i + 1)
    if i: b.parent = bone.edit_bones["Low"]
bpy.ops.object.mode_set(mode="OBJECT")
bpy.ops.mesh.primitive_cylinder_add(vertices=6)
C.object.name = "Arm"
C.object.modifiers.new("Rig", "ARMATURE").object = rig
C.object.parent = rig
for n in ["Low", "High"]: C.object.vertex_groups.new(name=n).add(range(12), 0.5, "REPLACE")
for f, a in [(1, 0), (11, 0.7)]:
    rig.pose.bones["High"].rotation_mode = "XYZ"
    rig.pose.bones["High"].rotation_euler.x = a
    rig.pose.bones["High"].keyframe_insert("rotation_euler", frame=f)
led = D.objects.new("Led", None)
C.collection.objects.link(led)
led.location = (0, 0, 1)
led.keyframe_insert("location", frame=1)
led.keyframe_insert("rotation_euler", frame=9)
led.constraints.new("COPY_ROTATION").target = base
C.scene.frame_set(1)
`;
/** Each animation of a model: its channels by what they move, each as [seconds, values] */
function motions(bytes: Uint8Array): Record<string, Record<string, { times: number[]; values: number[][] }>> {
  const file = readGltf('/a.glb', new Map([['/a.glb', bytes]]));
  const nodes = arr(file.json.nodes).map(obj);
  return Object.fromEntries(arr(file.json.animations).map(obj).map((a) => [String(a.name), Object.fromEntries(arr(a.channels).map(obj).map((c) => {
    const { node, path } = obj(c.target);
    const s = obj(arr(a.samplers)[Number(c.sampler)]);
    const [t, v] = [file.accessor(s.input).v, file.accessor(s.output).v];
    const n = v.length / t.length;
    return [`${String(nodes[Number(node)]?.name)} ${String(path)}`, { times: Array.from(t), values: Array.from(t, (_, k) => Array.from(v).slice(k * n, k * n + n)) }];
  }))]));
}
/** Gives an animation of a model's JSON a channel, in place of the one it has for the same: what it gives is put behind the model's data */
function animated(of: Uint8Array, change: (json: Json, channel: (clip: string, node: string, path: string, times: number[], values: number[], interpolation?: string) => void) => void): Uint8Array {
  const { json, bin } = split(of);
  const more: number[] = [];
  const start = Math.ceil(bin.length / 4) * 4;
  const accessor = (values: number[], type: string) => {
    arr(json.bufferViews).push({ buffer: 0, byteOffset: start + more.length * 4, byteLength: values.length * 4 });
    more.push(...values);
    return arr(json.accessors).push({ bufferView: arr(json.bufferViews).length - 1, componentType: 5126, count: type === 'SCALAR' ? values.length : values.length / (type === 'VEC4' ? 4 : 3), type }) - 1;
  };
  change(json, (clip, node, path, times, values, interpolation = 'LINEAR') => {
    const at = arr(json.nodes).findIndex((n) => obj(n).name === node);
    let a = arr(json.animations).map(obj).find((x) => x.name === clip);
    if (!a) arr((json.animations ??= [])).push((a = { name: clip, channels: [], samplers: [] }));
    a.channels = arr(a.channels).filter((c) => !(obj(obj(c).target).node === at && obj(obj(c).target).path === path));
    const sampler = arr(a.samplers).push({ input: accessor(times, 'SCALAR'), output: accessor(values, path === 'rotation' ? 'VEC4' : path === 'weights' ? 'SCALAR' : 'VEC3'), interpolation }) - 1;
    arr(a.channels).push({ sampler, target: { node: at, path } });
  });
  const all = new Uint8Array(start + more.length * 4);
  all.set(bin);
  all.set(new Uint8Array(new Float32Array(more).buffer), start);
  obj(arr(json.buffers)[0]).byteLength = all.length;
  return glb(new TextEncoder().encode(JSON.stringify(json)), all);
}

test('takes the movement that was changed as curves of the actions, and leaves the others as they are keyed', async () => {
  py.runPython(MOVING);
  const from = part.saveBlend(session.blend, { compress: false, moved: false }).bytes;
  const of = await shown(part, from, none);
  if (!('glb' in of)) throw new Error(of.why);
  const was = motions(of.glb);
  const clip = (name: string) => Object.keys(was).find((k) => name in (was[k] ?? {})) ?? '';
  const [go, view, bend] = ['Box translation', 'Camera translation', 'High rotation'].map(clip);
  expect([go, view]).toEqual(['Go', 'CameraAction']);
  const at = (frame: number) => frame / 24;
  const half = Math.SQRT1_2;
  const now = animated(of.glb, (json, channel) => {
    // A curve with its own slopes, a turn between two keys, one that steps, a bone's, a shape's, and a new clip
    channel('Go', 'Box', 'translation', [at(1), at(11)], [0, 0, 0, 0, 0, 0, 2, 0, 0, 6, 0, 0, 0, 1, 0, 0, 0, 0], 'CUBICSPLINE');
    channel('Go', 'Box', 'rotation', [at(1), at(9)], [0, 0, 0, 1, half, 0, 0, half]);
    channel('Go', 'Box', 'scale', [at(1), at(5)], [1, 2, 3, 2, 2, 2], 'STEP');
    channel('Go', 'Box', 'weights', [at(1), at(11)], [0, 1]);
    channel(bend ?? '', 'High', 'rotation', [at(1), at(11)], [0, 0, 0, 1, 0, half, 0, half]);
    channel('Second', 'Box', 'translation', [0, at(10)], [0, 0, 0, 0, 5, 0]);
    channel('Second', 'Led', 'translation', [0, at(10)], [0, 0, 0, 0, 5, 0]);
    const first = obj(arr(json.animations).map(obj).find((a) => a.name === 'CameraAction'));
    first.name = 'Look';
  });
  const r = await edited(part, from, none, of.glb, now);
  expect(faults(r.file, from, new Set())).toEqual([]);
  expect(r.untaken).toEqual([{ what: 'motion', name: 'Led' }]);
  const again = await shown(part, r.file, none);
  if (!('glb' in again)) throw new Error(again.why);
  const made = motions(again.glb);
  expect(Object.keys(made).toSorted((a, b) => a.localeCompare(b))).toEqual([...Object.keys(was).map((k) => (k === 'CameraAction' ? 'Look' : k)), 'Second'].toSorted((a, b) => a.localeCompare(b)));
  expect(made.Look).toEqual(was.CameraAction);
  const value = (name: string, key: string, frame: number) => {
    const { times = [], values = [] } = made[name]?.[key] ?? {};
    return values[times.findIndex((t) => Math.abs(t - at(frame)) < 1e-3)]?.map((x) => Math.round(x * 1000) / 1000 + 0);
  };
  // Halfway the slopes of 2 and 6 give an eighth of the time each, one up and one down
  expect([1, 6, 11].map((f) => value('Go', 'Box translation', f))).toEqual([[0, 0, 0], [-0.208, 0.5, 0], [0, 1, 0]]);
  expect(value('Go', 'Box rotation', 5)).toEqual([expect.closeTo(Math.sin(Math.PI / 8), 2), 0, 0, expect.closeTo(Math.cos(Math.PI / 8), 2)]);
  expect([value('Go', 'Box scale', 4), value('Go', 'Box scale', 5)]).toEqual([[1, 2, 3], [2, 2, 2]]);
  expect(value(bend ?? '', 'High rotation', 11)).toEqual([0, 0.707, 0, 0.707]);
  expect(value('Second', 'Box translation', 5)).toEqual([0, 2.5, 0]);
  session.blend = part.openBlend('/a.blend', r.file).blend;
  expect(py.runPython('import bpy\no = bpy.data.objects["Box"]\n[o.rotation_mode, o.animation_data.action.name, len(bpy.data.actions["Look"].layers[0].strips[0].channelbags[0].fcurves[2].keyframe_points)].__str__()')).toBe("['XYZ', 'Go', 3]");
});
