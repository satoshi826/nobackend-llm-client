# Wireframe: cages and lattices, with the mesh kept or replaced, open edges, weights, relative thickness, creases and
# materials
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)

mats = [bpy.data.materials.new(n) for n in ("skin", "frame")]


def wired(obj, **settings):
    m = obj.modifiers.new("Wireframe", "WIREFRAME")
    for k, v in settings.items():
        setattr(m, k, v)
    return obj


def add(op, x, **kw):
    getattr(bpy.ops.mesh, "primitive_" + op)(location=(x, 0, 0), **kw)
    o = bpy.context.object
    for m in mats:
        o.data.materials.append(m)
    return o


def made(name, x, verts, faces, edges=()):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, edges, faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location.x = x
    for m in mats:
        me.materials.append(m)
    return o


# The lattice look: a sphere turned into its own edges
wired(add("ico_sphere_add", 0, subdivisions=2), thickness=0.04)

# A cage around the solid cube, in the second material
wired(add("cube_add", 3, size=1.6), thickness=0.1, use_replace=False, offset=1, material_offset=1)

# A fence: an open grid with its border closed, uneven and crease-sharpened under subdivision
fence = wired(add("grid_add", 6, x_subdivisions=4, y_subdivisions=3), thickness=0.15, use_boundary=True, use_crease=True, crease_weight=0.8)
fence.modifiers.new("Sub", "SUBSURF").levels = 1

# A shade-smooth torus, offset inward, not even
ring = add("torus_add", 9, major_segments=10, minor_segments=6)
bpy.ops.object.shade_smooth()
wired(ring, thickness=0.08, use_even_offset=False, offset=-0.6)

# Relative to the edge lengths, over a shape with long and short edges
tall = add("cylinder_add", 12, vertices=7, radius=0.6, depth=3)
wired(tall, thickness=0.08, use_relative_offset=True)

# Irregular open faces: a fold, a concave face, a bent quad and a loose edge that goes; with a fin on a shared edge
corners = [(0, 0, 0), (2, 0, 0), (2, 1, 0), (1, 1, 0), (1, 2, 0), (0, 2, 0), (3, 0, 1), (3.2, 1.3, 0.6), (2, 0, 1), (2, 1, 1.4), (5, 5, 5), (6, 5, 5)]
wired(made("odd", 15, corners, [(0, 1, 2, 3, 4, 5), (1, 6, 7, 2)], [(10, 11)]), thickness=0.12, use_boundary=True)
wired(made("fin", 27, corners[:10], [(0, 1, 2, 3, 4, 5), (1, 6, 7, 2), (1, 8, 9, 2)]), thickness=0.12, use_boundary=True, offset=0.4)

# Thickness from a vertex group, with its floor, and inverted
for k, invert in enumerate((False, True)):
    ball = add("uv_sphere_add", 19 + 3 * k, segments=10, ring_count=6)
    g = ball.vertex_groups.new(name="thick")
    for v in ball.data.vertices:
        if v.co.z > -0.5:
            g.add([v.index], (v.co.z + 1) / 2, "REPLACE")
    wired(ball, thickness=0.1, vertex_group="thick", thickness_vertex_group=0.3, invert_vertex_group=invert)

# Weights are kept on the beams
me = bpy.data.objects[ball.name].evaluated_get(bpy.context.evaluated_depsgraph_get()).data
bpy.context.scene["weights"] = repr(sorted(round(g.weight, 3) for v in me.vertices for g in v.groups))

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-167.glb", export_apply=True, export_extras=True)
