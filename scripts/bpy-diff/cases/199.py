# Bevels between faces of several materials, with borders in one plane, and with ends that run straight on
import random

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
CORNERS = [(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
SIDES = [(0, 1, 3, 2), (2, 3, 7, 6), (6, 7, 5, 4), (4, 5, 1, 0), (2, 6, 4, 0), (7, 3, 1, 5)]
materials = []
for i in range(6):
    m = bpy.data.materials.new("M%d" % i)
    m.diffuse_color = (i / 5, 1 - i / 5, 0.5, 1)
    materials.append(m)
count = 0


def put(name, points, faces, edges=()):
    global count
    me = bpy.data.meshes.new(name)
    me.from_pydata(points, list(edges), faces)
    ob = bpy.data.objects.new(name, me)
    ob.location = (count % 8 * 6, count // 8 * 6, 0)
    count += 1
    bpy.context.scene.collection.objects.link(ob)
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    return ob


# The faces, their corners and the edges in any order; UVs that part nowhere, at some edges and everywhere
for uv in ("none", "whole", "some", "apart"):
    for segments in (1, 3):
        for seed in range(2):
            random.seed(seed)
            faces = []
            for f in random.sample(SIDES, 6):
                k = random.randrange(4)
                faces.append(f[k:] + f[:k])
            pairs = sorted({tuple(sorted((f[i], f[i - 1]))) for f in faces for i in range(4)})
            ob = put("Box %s %d %d" % (uv, segments, seed), CORNERS, faces, [tuple(random.sample(e, 2)) for e in random.sample(pairs, 12)])
            me = ob.data
            for m in materials:
                me.materials.append(m)
            for p in me.polygons:
                p.material_index = random.randrange(6)
            if uv != "none":
                layer = me.uv_layers.new(name="UVMap")
                for p in me.polygons:
                    off = 0.1 * p.index if uv == "apart" or uv == "some" and p.index % 2 else 0
                    for i in p.loop_indices:
                        x, y, z = CORNERS[me.loops[i].vertex_index]
                        layer.data[i].uv = (x + 0.3 * z + off, y + 0.2 * z)
            b = ob.modifiers.new("Bevel", "BEVEL")
            b.width = 0.1
            b.segments = segments
            bpy.ops.object.modifier_apply(modifier="Bevel")


# A top of two faces in one plane, one of which goes on past the other's end; its last corner at (4, t, 1 + rise)
def step(name, chosen, segments, t=0.0, rise=0.0):
    top = [(0, 0, 1), (2, 0, 1), (2, -2, 1), (0, -2, 1), (4, t, 1 + rise), (4, 2, 1 + rise), (0, 2, 1)]
    rim = [0, 3, 2, 1, 4, 5, 6]
    walls = [(rim[i], rim[i] + 7, rim[(i + 1) % 7] + 7, rim[(i + 1) % 7]) for i in range(7)]
    put(name, top + [(x, y, -1) for x, y, _ in top], [(0, 3, 2, 1), (6, 0, 1, 4, 5)] + walls + [(13, 12, 11, 8, 9, 10, 7)])
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_mode(type="EDGE")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.mesh.select_all(action="DESELECT")
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    for e in bm.edges:
        e.select_set(tuple(sorted(v.index for v in e.verts)) in chosen)
    bpy.ops.mesh.bevel(offset=0.1, segments=segments)
    bpy.ops.object.mode_set(mode="OBJECT")


for segments in (1, 2, 3, 4):
    step("Three %d" % segments, {(0, 1), (1, 2), (1, 4)}, segments)
    step("Four %d" % segments, {(0, 1), (1, 2), (1, 4), (1, 8)}, segments)
    step("Flat %d" % segments, {(0, 1)}, segments)
for i, (t, rise) in enumerate(((-0.3, 0), (-0.05, 0), (0.05, 0), (0.08, 0), (0.3, 0), (0, 0.3), (0, 0.7), (-1, 1))):
    step("End %d" % i, {(0, 1)}, 1, t, rise)

for segments in (3, 4):
    bpy.ops.mesh.primitive_cube_add(location=(count % 8 * 6, count // 8 * 6, 0))
    count += 1
    bpy.context.object.name = "Cut %d" % segments
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.subdivide(number_cuts=1)
    bpy.ops.mesh.bevel(offset=0.1, segments=segments)
    bpy.ops.object.mode_set(mode="OBJECT")

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-199.glb", export_format="GLB", export_yup=False)
