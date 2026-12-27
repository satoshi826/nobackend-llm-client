# Mirror: about another object, cutting the mesh at the plane first, and the UVs of the copy flipped and moved
import bpy
import bmesh
import math

bpy.ops.wm.read_factory_settings(use_empty=True)


def mirrored(obj, **settings):
    m = obj.modifiers.new("Mirror", "MIRROR")
    for k, v in settings.items():
        setattr(m, k, v)
    return obj


def empty(name, location, rotation=(0, 0, 0), scale=(1, 1, 1)):
    o = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(o)
    o.location, o.rotation_euler, o.scale = location, rotation, scale
    return o


# A wheel mirrored to the other side of a car body, about the body's empty
bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=0.4, depth=0.3, location=(1.2, 0.9, 0.4), rotation=(0, math.pi / 2, 0))
wheel = bpy.context.object
mirrored(wheel, use_axis=(True, True, False), mirror_object=empty("centre", (0, 0, 0.4)))

# About a turned and stretched object
bpy.ops.mesh.primitive_cube_add(size=1, location=(4, 0, 0), rotation=(0, 0, 0.3))
block = bpy.context.object
block.scale = (1.5, 1, 0.5)
mirrored(block, mirror_object=empty("turned", (5, 0.5, 0), (0.2, 0, 0.5), (2, 1, 1)))

# Half of a shape that crosses the plane is cut away, then mirrored
for k, flip in enumerate((False, True)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, location=(8 + 3 * k, 0, 0))
    ball = bpy.context.object
    for v in ball.data.vertices:
        v.co.x += 0.3
        v.co.z += 0.1
    mirrored(ball, use_bisect_axis=(True, False, False), use_bisect_flip_axis=(flip, False, False))

# Both axes cut, one flipped, about another object, with a loose tolerance
bpy.ops.mesh.primitive_grid_add(x_subdivisions=4, y_subdivisions=4, location=(14, 0, 0))
tile = bpy.context.object
mirrored(tile, use_axis=(True, True, False), use_bisect_axis=(True, True, False), use_bisect_flip_axis=(False, True, False),
         bisect_threshold=0.1, mirror_object=empty("corner", (14.45, 0.2, 0)))

# Cut by the plane of a turned object, on a mesh stretched unevenly
bpy.ops.mesh.primitive_cube_add(location=(18, 0, 0))
slab = bpy.context.object
slab.scale = (2, 1, 0.3)
mirrored(slab, mirror_object=empty("slant", (18.2, 0, 0), (0, 0, 0.4)), use_bisect_axis=(True, False, False), use_mirror_merge=False)

# The copy's UVs flipped to the other half of the texture
for k, settings in enumerate((
        {"use_mirror_u": True, "mirror_offset_u": 0.3, "offset_u": 0.02},
        {"use_mirror_v": True, "mirror_offset_v": 0.05, "offset_v": 0.5},
        {"offset_u": 1.0, "use_axis": (True, True, False), "use_mirror_u": True})):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(22 + 3 * k, 1, 0))
    o = bpy.context.object
    for v in o.data.vertices:
        v.co.x += 0.8
        v.co.y += 0.8
    mirrored(o, **settings)

# Weights of one side go to the other side's group, through the cut
bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.5, location=(32, 0, 0))
limb = bpy.context.object
for v in limb.data.vertices:
    v.co.x += 0.3
left = limb.vertex_groups.new(name="arm.L")
limb.vertex_groups.new(name="arm.R")
left.add([v.index for v in limb.data.vertices if v.co.z > 0], 0.75, "REPLACE")
mirrored(limb, use_bisect_axis=(True, False, False))
me = limb.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
bpy.context.scene["weights"] = repr([sorted((g.group, round(g.weight, 4)) for g in v.groups) for v in me.vertices])

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-165.glb", export_apply=True, export_extras=True)
