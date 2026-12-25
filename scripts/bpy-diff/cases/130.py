# bmesh.ops.bridge_loops, beautify_fill, smooth_vert and contextual_create
import math

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
mats = [bpy.data.materials.new(n) for n in ("A", "B")]
count = 0
out = []


def put(name, bm):
    global count
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    o = bpy.data.objects.new(name, me)
    o.location = (3 * (count % 6), 3 * (count // 6), 0)
    bpy.context.collection.objects.link(o)
    count += 1


def ring(bm, n, z, r=1.0, turn=0.0, close=True):
    vs = [bm.verts.new((r * math.cos(turn + 2 * math.pi * i / n), r * math.sin(turn + 2 * math.pi * i / n), z)) for i in range(n)]
    return [bm.edges.new((vs[i], vs[(i + 1) % n])) for i in range(n if close else n - 1)]


for name, n, m, turn, options in (
    ("Tube", 12, 12, 0.2, {}),
    ("Funnel", 16, 7, 0.1, {}),
    ("Twist", 10, 10, 0, {"twist_offset": 3}),
    ("Merged", 9, 9, 0.15, {"use_merge": True, "merge_factor": 0.3}),
):
    bm = bmesh.new()
    made = bmesh.ops.bridge_loops(bm, edges=ring(bm, n, 0) + ring(bm, m, 1, 0.6, turn), **options)
    out.append((name, sorted(made), len(made["faces"]), len(bm.verts), len(bm.faces)))
    put(name, bm)

bm = bmesh.new()
bmesh.ops.bridge_loops(bm, edges=ring(bm, 8, 0, close=False) + ring(bm, 5, 0.8, 0.7, 0.3, close=False))
put("Strip", bm)

bm = bmesh.new()
bmesh.ops.bridge_loops(bm, edges=[e for i in range(4) for e in ring(bm, 8, i * 0.5, 1 - 0.2 * i, 0.1 * i)])
put("Tower", bm)

# A box with a hole through it, its corners' UVs carried over
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2, calc_uvs=True)
top = [f for f in bm.faces if abs(f.calc_center_median().z) > 0.9]
bmesh.ops.inset_individual(bm, faces=top, thickness=0.5)
rims = [e for f in top for e in f.edges]
bmesh.ops.delete(bm, geom=top, context="FACES_ONLY")
bmesh.ops.bridge_loops(bm, edges=rims)
put("Hole", bm)

# Triangles turned to better ones, by both measures
for method in ("AREA", "ANGLE"):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=6, y_segments=5, size=1)
    for v in bm.verts:
        v.co.x += 0.25 * math.sin(5 * v.co.y)
        v.co.z = 0.3 * math.sin(4 * v.co.x + v.co.y)
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="FIXED")
    made = bmesh.ops.beautify_fill(bm, faces=bm.faces[:], edges=bm.edges[:], method=method)
    # Between flat pairs ANGLE turns by rounding
    out.append((method, len(made["geom"]) if method == "AREA" else sorted(made)))
    put(method, bm)

bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1.6)
bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=2, use_grid_fill=True)
for _ in range(3):
    out.append(bmesh.ops.smooth_vert(bm, verts=bm.verts[:], factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=False))
put("Smooth", bm)
bm = bmesh.new()
bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, radius=1)
bmesh.ops.smooth_vert(bm, verts=bm.verts[:], factor=0.7, mirror_clip_x=True, clip_dist=0.05, use_axis_x=True, use_axis_y=True, use_axis_z=True)
put("Clip", bm)


def created(name, bm, geom):
    made = bmesh.ops.contextual_create(bm, geom=geom, mat_nr=1, use_smooth=True)
    bm.verts.index_update()
    out.append((name, [[v.index for v in f.verts] for f in made["faces"]], len(made["edges"])))
    put(name, bm)


bm = bmesh.new()
vs = [bm.verts.new((math.cos(a), math.sin(a), 0.1 * a)) for a in (0, 2.2, 1, 4, 5.1)]
created("Points", bm, vs)
bm = bmesh.new()
created("Edge", bm, [bm.verts.new((0, 0, 0)), bm.verts.new((1, 0, 0))])
bm = bmesh.new()
created("Loop", bm, ring(bm, 7, 0))
bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=4, y_segments=4, size=1, calc_uvs=True)
bm.faces.ensure_lookup_table()
created("Joined", bm, [bm.faces[5], bm.faces[6], bm.faces[10]])
bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=3, y_segments=3, size=1, calc_uvs=True)
bm.faces.ensure_lookup_table()
gap = bm.faces[4].edges[:]
bmesh.ops.delete(bm, geom=[bm.faces[4]], context="FACES_ONLY")
created("Gap", bm, gap)

bpy.context.scene["out"] = [repr(x) for x in out]
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-130.glb", export_extras=True)
