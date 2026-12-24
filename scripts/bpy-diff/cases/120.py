# The rigs of a glTF from another tool: joints that branch, nodes between joints, meshes made for another pose than the
# nodes', weights that are not whole, objects on a joint, skins that share an armature and joints under no node
import base64, json, math, os, struct
import bpy
from mathutils import Matrix

bpy.ops.wm.read_factory_settings(use_empty=True)
data, views, accessors, nodes, meshes, skins = bytearray(), [], [], [], [], []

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

# Branches, a pose, a hat and a lamp of empties on a joint
finger = node("Finger", translation=[-.3, .4, 0])
thumb = node("Thumb", translation=[.1, .5, 0])
hat = node("Hat", mesh=plain("HatMesh"), translation=[0, .2, .1])
hold = node("Hold", node("Held", mesh=plain("HeldMesh"), translation=[0, 0, .2]), rotation=turned(.5))
hand = node("Hand", finger, thumb, hat, hold, translation=[0, .7, 0], rotation=turned(.5))
low = node("Low", hand, translation=[0, 1.5, 0], scale=[1, 1.2, 1])
up = node("Up", low, rotation=turned(.4, 0))
arm = node("Arm", up, node("Sleeve", mesh=cloth("Cloth", 5), skin=skin([up, low, hand, finger, thumb], [at(0, 0, 0), at(0, 1.5, 0), at(0, 2.2, 0), at(-.3, 2.6, 0), at(.1, 2.7, 0)], name="ArmRig")))
# A node between the joints, one skin a part of another, small and turned, with shape keys
tip = node("Tip", translation=[0, 100, 0])
mid = node("Middle", tip, translation=[0, 50, 0])
base = node(None, mid, translation=[0, 30, 0])
tail = node("Tail", base, scale=[.01] * 3, rotation=turned(.3), translation=[4, 0, 0])
whole = skin([base, tip], [at(0, 30, 0), at(0, 180, 0)])
fin = cloth("Fin", targets=[{"POSITION": accessor([[0, 0, .5]] * 8)}])
wrap = node("Wrap", mesh=fin, skin=whole, translation=[9, 9, 9])
ring = node("Ring", node("Stone", mesh=plain("StoneMesh"), translation=[1, 0, 0]), mesh=cloth("RingMesh", 1), skin=skin([tip], [at(0, 180, 0)]), translation=[0, 0, 3])
loose = node("Loose", mesh=fin, translation=[7, 0, 0])
# Joints with no node above them
one, two = node("One", translation=[-4, .5, 0]), node("Two", translation=[-3, .5, 0])
flag = node("Flag", mesh=cloth("FlagMesh"), skin=skin([one, two], [at(-4, .5, 0), at(-3, .5, 0)]))
gltf = {
    "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [arm, tail, wrap, ring, loose, one, two, flag]}], "nodes": nodes, "meshes": meshes, "skins": skins,
    "bufferViews": views, "accessors": accessors, "buffers": [{"byteLength": len(data), "uri": "data:application/octet-stream;base64," + base64.b64encode(bytes(data)).decode()}]
}
with open("/tmp/rigs_source.gltf", "w") as f:
    json.dump(gltf, f)
bpy.ops.import_scene.gltf(filepath="/tmp/rigs_source.gltf")
os.remove("/tmp/rigs_source.gltf")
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
for o in sorted(bpy.data.objects, key=lambda o: o.name):
    print(o.name, o.type, o.data and o.data.name, o.parent and o.parent.name, o.parent_type, o.parent_bone, r(o.location), r(o.matrix_world.translation), [(m.name, m.type, m.object.name) for m in o.modifiers])
    if o.type == "ARMATURE":
        for b in o.data.bones:
            p = o.pose.bones[b.name]
            print(" ", b.name, b.parent and b.parent.name, b.use_connect, r(b.head_local), r(b.tail_local), p.rotation_mode, r(p.location), r(p.rotation_quaternion), r(p.scale))
    if o.type == "MESH":
        print(" ", [g.name for g in o.vertex_groups], [[(g.group, round(g.weight, 3)) for g in v.groups] for v in o.data.vertices], [r(v.co) for v in o.data.vertices][:4], o.data.shape_keys and o.data.shape_keys.name)

bpy.ops.export_scene.gltf(filepath="/tmp/rigs.gltf", export_format="GLTF_SEPARATE", export_extras=True)
