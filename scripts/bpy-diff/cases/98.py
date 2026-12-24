"""Shape keys in the file: morph targets of plain and smooth meshes, with UVs, several materials, bones and sparse data"""
import bpy, os
from math import radians, sin

D = bpy.data
bpy.ops.wm.read_factory_settings(use_empty=True)


def key(o, name, move, value=0.0):
    k = o.shape_key_add(name=name, from_mix=False)
    for i, p in enumerate(k.data):
        p.co = move(i, p.co.copy())
    k.value = value
    return k


def up(z, when=lambda i, co: co.z > 0):
    return lambda i, co: co + type(co)((0, 0, z)) if when(i, co) else co


def last(name):
    o = bpy.context.object
    o.name = o.data.name = name
    return o


# Flat faces, UVs and two materials
bpy.ops.mesh.primitive_cube_add()
o = last("Box")
for n in ("Red", "Blue"):
    o.data.materials.append(D.materials.new(n))
for f in o.data.polygons[:3]:
    f.material_index = 1
o.shape_key_add(name="Basis")
key(o, "Tall", up(1), 0.25)
key(o, "Lean", lambda i, co: co + type(co)((co.z, 0, 0)), 1.0)
o["note"] = "x"
o.data["kept"] = 3

# Smooth and turned, most of its vertices still: written sparse
bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, location=(4, 0, 0), rotation=(0.3, 0.2, 0.1))
o = last("Ball")
bpy.ops.object.shade_smooth()
o.shape_key_add(name="Basis")
key(o, "Nose", up(0.5, lambda i, co: co.x > 0.8), 0.5)
key(o, "Still", lambda i, co: co)
muted = key(o, "Muted", up(2), 1.0)
muted.mute = True

# Smooth with sharp edges, its key turning the normals
bpy.ops.mesh.primitive_cylinder_add(vertices=12, location=(8, 0, 0))
o = last("Can")
bpy.ops.object.shade_smooth_by_angle(angle=radians(30))
o.shape_key_add(name="Basis")
key(o, "Pinch", lambda i, co: type(co)((co.x * 0.4, co.y * 0.4, co.z)) if co.z > 0 else co, 0.7)

# Vertices in one place that a key parts; and only a first key
me = D.meshes.new("Lips")
me.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 0), (0, -1, 0), (1, 0, 0)], [], [(0, 1, 2), (3, 4, 5)])
o = D.objects.new("Lips", me)
o.location.x = 12
bpy.context.collection.objects.link(o)
o.shape_key_add(name="Basis")
key(o, "Open", lambda i, co: co + type(co)((0, 0.5 if i < 3 else -0.5, 0)), 1.0)
me = me.copy()
me.name = "One"
o = D.objects.new("One", me)
bpy.context.collection.objects.link(o)
while len(me.shape_keys.key_blocks) > 1:
    o.shape_key_remove(me.shape_keys.key_blocks[-1])

# The first key, not the mesh, is what the others are told from in the file
bpy.ops.mesh.primitive_grid_add(x_subdivisions=8, y_subdivisions=8, location=(0, 5, 0))
o = last("Sheet")
first = o.shape_key_add(name="Basis")
key(o, "Wave", lambda i, co: co + type(co)((0, 0, 0.2 * sin(co.x * 5))), 1.0)
for p in first.data:
    p.co.z += 0.1

# Moved by bones too
bpy.ops.object.armature_add(location=(4, 5, 0))
rig = last("Rig")
bpy.ops.mesh.primitive_cylinder_add(vertices=8, location=(4, 5, 1), rotation=(0.5, 0, 0))
o = last("Arm")
g = o.vertex_groups.new(name="Bone")
g.add(range(16), 1.0, "REPLACE")
o.shape_key_add(name="Basis")
key(o, "Bulge", lambda i, co: type(co)((co.x * 1.5, co.y * 1.5, co.z)) if co.z > 0 else co, 0.5)
o.modifiers.new("Armature", "ARMATURE").object = rig

to = os.environ.get("OUT", "/tmp/")
common = dict(export_format="GLB", export_extras=True)
bpy.ops.export_scene.gltf(filepath=to + "98.glb", **common)
bpy.ops.export_scene.gltf(filepath=to + "98-dense.glb", export_try_sparse_sk=False, export_morph_normal=False, **common)
bpy.ops.export_scene.gltf(filepath=to + "98-off.glb", export_morph=False, **common)
