# Edit mode: the operators that make faces of what is selected, or divide, turn and move them
import bpy
import bmesh
import random

bpy.ops.wm.read_factory_settings(use_empty=True)
M = bpy.ops.mesh
random.seed(4)
out = []


def middle(x):
    points = [v.co for v in getattr(x, "verts", None) or [x]]
    return [sum(p[i] for p in points) / len(points) for i in range(3)]


def edited(kind, mode, pick, jig=0, **kw):
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    getattr(M, f"primitive_{kind}_add")(location=(3 * (len(out) % 8), 3 * (len(out) // 8), 0), **kw)
    data = bpy.context.object.data
    bpy.ops.object.mode_set(mode="EDIT")
    M.select_mode(type=mode)
    M.select_all(action="DESELECT")
    bm = bmesh.from_edit_mesh(data)
    for v in bm.verts:
        for i in range(2 if kind in ("grid", "circle") else 3):
            v.co[i] += random.uniform(-jig, jig) if jig else 0
    bm.normal_update()
    for x in {"VERT": bm.verts, "EDGE": bm.edges, "FACE": bm.faces}[mode]:
        if pick(x):
            x.select_set(True)
    bmesh.update_edit_mesh(data)


def told(label, result):
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    parts = [sorted(([round(c, 3) + 0.0 for c in middle(x)], x.select, len(getattr(x, "verts", None) or [x])) for x in s) for s in (bm.verts, bm.edges, bm.faces)]
    out.append(repr([label, sorted(result), parts]))


near = lambda x: middle(x)[2] > 0.9
for quad in ("BEAUTY", "FIXED", "FIXED_ALTERNATE", "SHORTEST_DIAGONAL", "LONGEST_DIAGONAL"):
    edited("cube", "FACE", lambda f: True, jig=0.2)
    told("tris " + quad, M.quads_convert_to_tris(quad_method=quad))
edited("cylinder", "FACE", near, vertices=9, jig=0.2)
told("tris", M.quads_convert_to_tris(ngon_method="CLIP"))
told("beautify", M.beautify_fill())
edited("grid", "FACE", lambda f: True, jig=0.12, x_subdivisions=5, y_subdivisions=5)
M.quads_convert_to_tris(quad_method="LONGEST_DIAGONAL")
told("beautify", M.beautify_fill(angle_limit=0.3))
for kw in ({}, {"face_threshold": 3.14, "shape_threshold": 3.14}, {"materials": True, "sharp": True, "deselect_joined": True}):
    edited("ico_sphere", "FACE", lambda f: True, jig=0.1, subdivisions=2)
    told("quads", M.tris_convert_to_quads(**kw))
    edited("cube", "FACE", lambda f: True)
    M.quads_convert_to_tris()
    told("quads", M.tris_convert_to_quads(**kw))
for kw in ({}, {"twist_offset": 2}, {"use_merge": True, "merge_factor": 0.3}):
    edited("cylinder", "EDGE", lambda e: abs(middle(e)[2]) > 0.9, vertices=8, end_fill_type="NOTHING")
    M.delete(type="EDGE")
    edited("circle", "EDGE", lambda e: True, vertices=8)
    M.primitive_circle_add(vertices=8, radius=0.6, location=(bpy.context.object.location.x + 0.2, bpy.context.object.location.y, 2))
    M.select_all(action="SELECT")
    told("bridge", M.bridge_edge_loops(**kw))
edited("cube", "EDGE", lambda e: abs(middle(e)[2]) < 0.5, jig=0.2)
told("ring", M.subdivide_edgering(number_cuts=3, interpolation="LINEAR", smoothness=0))
edited("grid", "EDGE", lambda e: abs(middle(e)[0]) < 0.1, x_subdivisions=3, y_subdivisions=3)
told("ring", M.subdivide_edgering(number_cuts=2, interpolation="LINEAR"))
for n in (8, 12):
    edited("circle", "EDGE", lambda e: True, vertices=n)
    told("grid", M.fill_grid())
for n in (8, 10, 14, 18):
    edited("circle", "EDGE", lambda e: True, vertices=n, jig=0.1)
    told("grid", M.fill_grid(use_interp_simple=n == 10))
edited("cube", "FACE", lambda f: abs(f.normal.z) > 0.9)
M.delete(type="FACE")
M.select_all(action="SELECT")
told("holes", M.fill_holes(sides=4))
for direction in ("NEGATIVE_X", "POSITIVE_X", "NEGATIVE_Y", "POSITIVE_Y", "NEGATIVE_Z", "POSITIVE_Z"):
    edited("cone", "FACE", lambda f: True, vertices=7, jig=0.1)
    told("symmetrize", M.symmetrize(direction=direction))
for kw in ({"factor": 0.5}, {"factor": 0.3, "repeat": 3, "zaxis": False}):
    edited("cube", "VERT", lambda v: v.co.x > 0)
    told("smooth", M.vertices_smooth(**kw))
for kw in ({}, {"offset": 0.3}, {"offset": 0.3, "use_relative_offset": True}, {"center_mode": "MEDIAN"}, {"center_mode": "BOUNDS"}):
    edited("cone", "FACE", lambda f: True, vertices=5)
    told("poke", M.poke(**kw))
for kw in ({"join_triangles": False}, {}, {"make_holes": True}):
    edited("cube", "FACE", lambda f: True)
    told("hull", M.convex_hull(**kw))
edited("grid", "VERT", lambda v: abs(v.co.x) == 1 and v.co.y == v.co.x, x_subdivisions=1, y_subdivisions=1)
told("connect", M.vert_connect())
edited("cube", "VERT", lambda v: v.co.z > 0 and v.co.x == v.co.y)
told("connect", M.vert_connect_path())
for kw in ({}, {"thickness": 0.2}):
    edited("grid", "FACE", lambda f: middle(f)[0] > -0.4, x_subdivisions=4, y_subdivisions=4)
    told("solidify", M.solidify(**kw))
edited("cube", "FACE", near)
told("extrude", M.extrude_context_move(TRANSFORM_OT_translate={"value": (0, 0, 0.5)}))

bpy.ops.object.mode_set(mode="OBJECT")
bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-198.glb", export_extras=True)
