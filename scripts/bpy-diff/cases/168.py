# Mask: parts hidden by a vertex group, inverted, by a threshold, and cut smoothly along it, with what the mesh carries
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)

mats = [bpy.data.materials.new(n) for n in ("a", "b")]


def masked(obj, **settings):
    m = obj.modifiers.new("Mask", "MASK")
    for k, v in settings.items():
        setattr(m, k, v)
    return obj


def weighted(obj, weight, name="keep"):
    g = obj.vertex_groups.new(name=name)
    for v in obj.data.vertices:
        w = weight(v.co)
        if w is not None:
            g.add([v.index], w, "REPLACE")
    return obj


def add(op, x, **kw):
    getattr(bpy.ops.mesh, "primitive_" + op)(location=(x, 0, 0), **kw)
    o = bpy.context.object
    for m in mats:
        o.data.materials.append(m)
    for p in o.data.polygons:
        p.material_index = int(p.center.z > 0)
    return o


def fade(axis):
    return lambda co: max(0.0, min(1.0, 0.5 + co[axis] * 0.6))


# The part of a sphere that a group holds, and the rest of it
for k, invert in enumerate((False, True)):
    o = weighted(add("uv_sphere_add", 3 * k, segments=12, ring_count=8), lambda co: 1.0 if co.z > 0.1 else None)
    masked(o, vertex_group="keep", invert_vertex_group=invert)

# A threshold over a painted gradient
masked(weighted(add("grid_add", 6, x_subdivisions=8, y_subdivisions=8), fade(0)), vertex_group="keep", threshold=0.4)

# Smooth cuts, on shaded and subdivided shapes
for k, (invert, threshold) in enumerate(((False, 0.55), (True, 0.3))):
    o = weighted(add("ico_sphere_add", 9 + 3 * k, subdivisions=2), lambda co: max(0.0, min(1.0, 0.5 + 0.4 * co.z + 0.3 * co.x * co.y)))
    bpy.ops.object.shade_smooth()
    masked(o, vertex_group="keep", use_smooth=True, threshold=threshold, invert_vertex_group=invert)

# Faces cut into two pieces, and a triangle and a pentagon left of others
o = weighted(add("grid_add", 15, x_subdivisions=3, y_subdivisions=3), lambda co: 1.0 if (round(co.x * 1.5) + round(co.y * 1.5)) % 2 == 0 else 0.1)
masked(o, vertex_group="keep", use_smooth=True, threshold=0.5)
masked(weighted(add("cube_add", 18), lambda co: 1.0 if co.x + co.y + co.z > 0 else 0.2), vertex_group="keep", use_smooth=True, threshold=0.6)

# A loose edge is cut too; a group that is not there hides nothing
me = bpy.data.meshes.new("wire")
me.from_pydata([(0, 0, 0), (1, 0, 0), (2, 0, 0), (3, 0, 0), (0, 1, 0), (1, 1, 0)], [(2, 3)], [(0, 1, 5, 4)])
wire = bpy.data.objects.new("wire", me)
bpy.context.collection.objects.link(wire)
wire.location.x = 21
masked(weighted(wire, lambda co: 1 - co.x / 3), vertex_group="keep", use_smooth=True, threshold=0.2)
masked(add("cube_add", 26), vertex_group="missing")

# Colors, another group and UVs go along through a smooth cut, then under a subdivision
o = weighted(add("cylinder_add", 30, vertices=12), fade(2))
weighted(o, fade(0), "other")
colors = o.data.color_attributes.new("paint", "FLOAT_COLOR", "POINT")
for v in o.data.vertices:
    colors.data[v.index].color = ((v.co.x + 1) / 2, (v.co.y + 1) / 2, (v.co.z + 1) / 2, 1)
masked(o, vertex_group="keep", use_smooth=True, threshold=0.5)
me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
bpy.context.scene["weights"] = repr(sorted(sorted((g.group, round(g.weight, 4)) for g in v.groups) for v in me.vertices))

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-168.glb", export_apply=True, export_extras=True)
