# The animations of a glTF from another tool: several clips of several objects, bones and what hangs on them, cameras,
# shape keys, steps and cubic curves, and the NLA tracks they come as
import base64, json, math, os, struct
import bpy
from mathutils import Matrix

bpy.ops.wm.read_factory_settings(use_empty=True)
data, views, accessors, nodes, meshes, skins, clips = bytearray(), [], [], [], [], [], []

def accessor(rows, kind="VEC3", c="f"):
    rows = [r if isinstance(r, (list, tuple)) else [r] for r in rows]
    b = b"".join(struct.pack("<%d%s" % (len(r), c), *r) for r in rows)
    while len(data) % 4:
        data.append(0)
    views.append({"buffer": 0, "byteOffset": len(data), "byteLength": len(b)})
    data.extend(b)
    a = {"bufferView": len(views) - 1, "componentType": {"f": 5126, "H": 5123, "B": 5121}[c], "count": len(rows), "type": kind}
    if c == "f":
        a.update(min=[min(x) for x in zip(*rows)], max=[max(x) for x in zip(*rows)])
    accessors.append(a)
    return len(accessors) - 1

def node(name, *children, **more):
    nodes.append({**({"name": name} if name else {}), **({"children": list(children)} if children else {}), **more})
    return len(nodes) - 1

def cloth(name, joints=2, **more):
    rows = [[k % 2 * .5, k // 2, 0] for k in range(8)]
    by = [[k // 2 % joints, (k // 2 + 1) % joints, 0, 0] for k in range(8)]
    much = [[.75, .25, 0, 0], [1, 0, 0, 0], [.5, .5, 0, 0], [.2, .2, 0, 0], [0, 1, 0, 0], [.6, .4, 0, 0], [0, 0, 0, 0], [1, 0, 0, 0]]
    p = {"attributes": {"POSITION": accessor(rows), "NORMAL": accessor([[0, 0, 1]] * 8), "JOINTS_0": accessor(by, "VEC4", "B"), "WEIGHTS_0": accessor(much, "VEC4")}, "indices": accessor([0, 1, 3, 0, 3, 2, 2, 3, 5, 2, 5, 4, 4, 5, 7, 4, 7, 6], "SCALAR", "H"), **more}
    meshes.append({"name": name, "primitives": [p]})
    return len(meshes) - 1

def plain(name):
    meshes.append({"name": name, "primitives": [{"attributes": {"POSITION": accessor([[0, 0, 0], [.3, 0, 0], [0, .3, 0]]), "NORMAL": accessor([[0, 0, 1]] * 3)}}]})
    return len(meshes) - 1

def skin(joints, bound, **more):
    """bound: where each joint was in the scene when the skin was made"""
    skins.append({"joints": joints, "inverseBindMatrices": accessor([[m[r][c] for c in range(4) for r in range(4)] for m in (b.inverted() for b in bound)], "MAT4"), **more})
    return len(skins) - 1

turned = lambda a, axis=2: [math.sin(a / 2) if i == axis else 0 for i in range(3)] + [math.cos(a / 2)]
at = lambda *v: Matrix.Translation(v)

def clip(name, *channels):
    samplers, all = [], []
    for target, path, times, values, *kind in channels:
        samplers.append({"input": accessor(times, "SCALAR"), "output": accessor(values, {"rotation": "VEC4", "weights": "SCALAR"}.get(path, "VEC3")), "interpolation": kind[0] if kind else "LINEAR"})
        all.append({"sampler": len(samplers) - 1, "target": {"node": target, "path": path}})
    clips.append({**({"name": name} if name else {}), "samplers": samplers, "channels": all})

def slopes(values):
    """A cubic curve's values, with slopes Blender passes over"""
    return [v for x in values for v in ([0] * len(x), x, [0] * len(x))]

lens = node("Lens", camera=0, translation=[0, .2, 0])
hat = node("Hat", mesh=plain("HatMesh"), translation=[.1, .2, 0], scale=[1, 2, 3])
low = node("Low", lens, hat, translation=[0, 1, 0])
up = node("Up", low, rotation=turned(.3))
rig = node("Rig", up, node("Sleeve", mesh=cloth("Cloth"), skin=skin([up, low], [at(0, 0, 0), at(0, 1, 0)])))
stone = node("Stone", mesh=plain("StoneMesh"), translation=[4, 0, 0])
other = node("Other", mesh=plain("OtherMesh"), translation=[6, 0, 0])
bend = {"targets": [{"POSITION": accessor([[0, 0, .5]] * 8)}, {"POSITION": accessor([[.2, 0, 0]] * 8)}]}
face = node("Face", mesh=cloth("FaceMesh", **bend), translation=[8, 0, 0])
for p in meshes[-1]["primitives"]:
    del p["attributes"]["JOINTS_0"], p["attributes"]["WEIGHTS_0"]
eye = node("Eye", camera=0, translation=[0, 0, 9])
clip("Walk", (rig, "translation", [0, 1], [[0, 0, 0], [0, 0, 3]]), (up, "rotation", [0, .5, 1], [turned(.3), turned(3), turned(6)]), (low, "scale", [0, 1], [[1, 1, 1], [1, 2, 1]], "STEP"), (low, "translation", [0, 1], [[0, 1, 0], [0, 2, 0]]),
     (lens, "translation", [0, 1], [[0, .2, 0], [0, .5, 0]]), (lens, "rotation", [0, 1], [turned(0), turned(1)]), (hat, "rotation", [0, 1], [turned(0), turned(1, 0)]), (hat, "scale", [0, 1], [[1, 2, 3], [3, 2, 1]]))
clip("Run", (up, "rotation", [0, .25], [turned(.3), turned(-1)]), (stone, "translation", [0, .25, .5, 1, 2], slopes([[4, 0, 0], [5, 0, 2], [4.2, 1, 2], [4.3, -3, 2], [6, 0, 5]]), "CUBICSPLINE"))
clip(None, (stone, "translation", [0, 1], [[4, 0, 0], [4, 2, 0]]), (other, "rotation", [0, 1, 2], slopes([turned(0, 1), turned(2, 1), turned(4, 1)]), "CUBICSPLINE"), (eye, "rotation", [.5, 1.3], [turned(0, 0), turned(4, 0)]))
clip("Smile", (face, "weights", [0, .5, 1], [0, 1, 1, .5, 0, 0]), (face, "scale", [0, 1], [[1, 1, 1], [2, 1, 1]]))
gltf = {
    "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [rig, stone, other, face, eye]}], "nodes": nodes, "meshes": meshes, "skins": skins, "animations": clips, "cameras": [{"type": "perspective", "perspective": {"yfov": .8, "znear": .1}}],
    "bufferViews": views, "accessors": accessors, "buffers": [{"byteLength": len(data), "uri": "data:application/octet-stream;base64," + base64.b64encode(bytes(data)).decode()}]
}
with open("/tmp/clips_source.gltf", "w") as f:
    json.dump(gltf, f)
bpy.ops.import_scene.gltf(filepath="/tmp/clips_source.gltf")
os.remove("/tmp/clips_source.gltf")
# What Blender's importer shows the bones with
for o in bpy.data.objects:
    for b in o.pose.bones if o.pose else []:
        b.custom_shape = None
for me in list(bpy.data.meshes):
    if me.name.startswith("Icosphere"):
        bpy.data.meshes.remove(me)
for c in list(bpy.data.collections):
    bpy.data.collections.remove(c)

r = lambda v: [round(x, 3) + 0.0 for x in v]
for a in bpy.data.actions:
    print(a.name, r(a.frame_range), [(s.name_display, s.target_id_type) for s in a.slots])
    for bag in a.layers[0].strips[0].channelbags:
        for f in sorted(bag.fcurves, key=lambda f: (f.data_path, f.array_index)):
            print("  ", bag.slot.name_display, f.data_path, f.array_index, [(*r(k.co), k.interpolation, k.handle_left_type) for k in f.keyframe_points])
for o in sorted(bpy.data.objects, key=lambda o: o.name):
    for x in (o, o.type == "MESH" and o.data.shape_keys):
        if x and x.animation_data:
            d = x.animation_data
            print(o.name, d.action and d.action.name, d.action_slot and d.action_slot.name_display, [(t.name, t.mute, t.lock, [(s.name, s.action.name, s.action_slot.name_display, s.frame_start, r([s.frame_end])) for s in t.strips]) for t in d.nla_tracks])
bpy.context.scene.frame_set(7)
print([(o.name, r(o.matrix_world.translation), r(o.matrix_world.to_scale())) for o in sorted(bpy.data.objects, key=lambda o: o.name)])
bpy.ops.export_scene.gltf(filepath="/tmp/clips.gltf", export_format="GLTF_SEPARATE", export_cameras=True)
