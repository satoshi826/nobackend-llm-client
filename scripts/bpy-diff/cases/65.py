# The voxel remesh operator: parts joined into one body, with its volume and what is on the mesh, and without
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, *color):
    m = bpy.data.materials.new(name)
    m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*color, 1)
    return m


red, blue = material("Red", 0.8, 0.1, 0.1), material("Blue", 0.1, 0.2, 0.8)


def body(name, x, smooth=True):
    """A lopsided pair of balls, so that no face lies as near to two of theirs"""
    parts = []
    for i, (at, size, m) in enumerate((((x, 0, 0), (0.61, 0.53, 0.47), red), ((x + 0.42, 0.13, 0.51), (0.37, 0.42, 0.4), blue))):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=14, ring_count=9, radius=1, location=at, rotation=(0.3 + i, 0.2, 0.1), scale=size)
        o = bpy.context.object
        bpy.ops.object.transform_apply(location=False)
        o.data.materials.append(m)
        if smooth:
            bpy.ops.object.shade_smooth()
        parts.append(o)
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    parts[0].name = name
    return parts[0]


o = body("Default", 0)
print(o.data.remesh_voxel_size, o.data.use_remesh_preserve_volume, o.data.use_remesh_preserve_attributes, o.data.remesh_mode)
o.data.remesh_voxel_size = 0.07
print(bpy.ops.object.voxel_remesh())

o = body("Flat", 2.5, smooth=False)
o.data.remesh_voxel_size = 0.05
bpy.ops.object.voxel_remesh()

o = body("Raw", 5)
o.data.use_remesh_preserve_volume = False
o.data.use_remesh_preserve_attributes = False
bpy.ops.object.voxel_remesh()
bpy.ops.object.shade_smooth()

# Colors and vertex groups go over, on a mesh another object has too
o = body("Painted", 7.5)
paint = o.data.color_attributes.new("Paint", "FLOAT_COLOR", "POINT")
group = o.vertex_groups.new(name="Top")
for v in o.data.vertices:
    paint.data[v.index].color = (v.co.x % 1, 0.5 + v.co.y / 2, 0.5 + v.co.z / 3, 1)
    if v.co.z > 0.3:
        group.add([v.index], min(1, v.co.z), "REPLACE")
twin = bpy.data.objects.new("Twin", o.data)
twin.location = (10, 0, 0)
bpy.context.collection.objects.link(twin)
o.data.remesh_voxel_size = 0.09
bpy.ops.object.voxel_remesh()
o["group"] = [round(sum(g.weight for v in o.data.vertices for g in v.groups), 3), sum(1 for v in o.data.vertices for g in v.groups if g.weight > 0)]
o.data["count"] = [len(o.data.vertices), len(twin.data.polygons)]


def failure(f):
    try:
        return str(f())
    except Exception as e:
        return f"{type(e).__name__}: {str(e).strip()}"


o.data.remesh_voxel_size = 0
o["zero"] = failure(bpy.ops.object.voxel_remesh)
o["argument"] = failure(lambda: bpy.ops.object.voxel_remesh(voxel_size=0.1)).startswith("TypeError")
bpy.ops.object.mode_set(mode="EDIT")
o["edit"] = failure(bpy.ops.object.voxel_remesh)
bpy.ops.object.mode_set(mode="OBJECT")
bpy.context.view_layer.objects.active = None
o["none"] = failure(bpy.ops.object.voxel_remesh)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "65.glb", export_format="GLB", export_extras=True)
