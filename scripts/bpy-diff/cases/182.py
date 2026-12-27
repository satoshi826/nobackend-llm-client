# The Corrective Smooth modifier after shape keys, a deform modifier and an armature: the folds smoothed, the detail of
# the mesh as it was kept, with both ways of smoothing, scale, pinned borders, only smoothing and a vertex group
import bpy
import bmesh
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def tube(name, x, y):
    """A bumpy open tube along X, crushed on one side by a shape key"""
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=0.5, depth=3, end_fill_type="NOTHING", rotation=(0, math.pi / 2, 0))
    obj = bpy.context.object
    obj.name = name
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if abs(e.verts[0].co.x - e.verts[1].co.x) > 1], cuts=11)
    for v in bm.verts:
        v.co.yz *= 1 + 0.12 * math.sin(9 * v.co.x) * math.sin(math.atan2(v.co.z, v.co.y) * 4)
    bm.to_mesh(obj.data)
    bm.free()
    obj.location = (x, y, 0)
    obj.shape_key_add(name="Basis")
    key = obj.shape_key_add(name="Crushed")
    for v, k in zip(obj.data.vertices, key.data):
        pinch = math.exp(-4 * v.co.x ** 2)
        k.co = (v.co.x + 0.3 * pinch * v.co.z, v.co.y, v.co.z * (1 - 0.8 * pinch))
    key.value = 1
    return obj


def corrected(obj, **settings):
    m = obj.modifiers.new("Corrective", "CORRECTIVE_SMOOTH")
    for k, v in settings.items():
        setattr(m, k, v)
    return m


for i, settings in enumerate((
    {},
    {"factor": 1.0, "iterations": 15},
    {"smooth_type": "LENGTH_WEIGHTED", "iterations": 10},
    {"scale": 0.4, "iterations": 10},
    {"use_pin_boundary": True, "iterations": 20},
    {"use_only_smooth": True, "iterations": 8},
    {"use_only_smooth": True, "smooth_type": "LENGTH_WEIGHTED", "use_pin_boundary": True},
)):
    corrected(tube(f"tube{i}", i * 4, 0), **settings)

for i, invert in enumerate((False, True)):
    obj = tube(f"held{i}", i * 4, 3)
    group = obj.vertex_groups.new(name="middle")
    for v in obj.data.vertices:
        if v.co.x > -0.9:
            group.add([v.index], max(0.0, 1 - abs(v.co.x)), "REPLACE")
    corrected(obj, factor=0.8, iterations=12, vertex_group="middle", invert_vertex_group=invert)

# After a twist, on triangles
obj = tube("twisted", 8, 3)
obj.shape_key_clear()
for kind, settings in (("TRIANGULATE", {}), ("SIMPLE_DEFORM", {"deform_method": "TWIST", "deform_axis": "X", "angle": 3.0, "limits": (0.3, 0.7)})):
    m = obj.modifiers.new(kind, kind)
    for k, v in settings.items():
        setattr(m, k, v)
corrected(obj, iterations=10)

# A bent arm: two bones, hard weights, the elbow mended
arm = bpy.data.armatures.new("rig")
rig = bpy.data.objects.new("rig", arm)
scene.collection.objects.link(rig)
rig.location = (12, 3, 0)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
upper = arm.edit_bones.new("upper")
upper.head, upper.tail = (-1.5, 0, 0), (0, 0, 0)
lower = arm.edit_bones.new("lower")
lower.head, lower.tail = (0, 0, 0), (1.5, 0, 0)
lower.parent = upper
bpy.ops.object.mode_set(mode="OBJECT")
obj = tube("arm", 12, 3)
obj.shape_key_clear()
for name in ("upper", "lower"):
    group = obj.vertex_groups.new(name=name)
    group.add([v.index for v in obj.data.vertices if (v.co.x > 0) == (name == "lower")], 1.0, "REPLACE")
obj.modifiers.new("Armature", "ARMATURE").object = rig
corrected(obj, factor=0.7, iterations=20, use_pin_boundary=True)
pose = rig.pose.bones["lower"]
pose.rotation_mode = "XYZ"
pose.rotation_euler = (0, 0, 1.4)

# Vertices added before it: it does nothing
obj = tube("more", 16, 3)
obj.shape_key_clear()
obj.modifiers.new("Subdivision", "SUBSURF")
corrected(obj)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-182.glb", export_apply=True, export_morph=False)
