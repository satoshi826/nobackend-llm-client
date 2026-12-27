# Seams as a mesh, edit mode and bmesh have them, and UVs unwrapped along them, by what a layout of any kind has
import bpy, bmesh, math

bpy.ops.wm.read_factory_settings(use_empty=True)
M, O, D = bpy.ops.mesh, bpy.ops.object, bpy.data
out = []


def seams(me):
    return [e.index for e in me.edges if e.use_seam]


def measured(me):
    # Pieces of the layout, whether they stay in the square, turned faces, and faces stretched beyond a tenth
    uv = me.uv_layers.active.data
    at = lambda i: tuple(round(c, 3) for c in uv[i].uv)
    joined = {p.index: p.index for p in me.polygons}

    def first(f):
        while joined[f] != f:
            f = joined[f]
        return f

    sides, turned, stretched = {}, 0, 0
    for p in me.polygons:
        ls = list(p.loop_indices)
        area = 0
        for i, a in enumerate(ls):
            b = ls[(i + 1) % len(ls)]
            area += uv[a].uv.cross(uv[b].uv) / 2
            ends = sorted([(me.loops[a].vertex_index, at(a)), (me.loops[b].vertex_index, at(b))])
            other = sides.setdefault(repr(ends), p.index)
            joined[first(p.index)] = first(other)
        turned += area < 0
        lengths = [(uv[ls[i]].uv - uv[ls[i - 1]].uv).length / (me.vertices[p.vertices[i]].co - me.vertices[p.vertices[i - 1]].co).length for i in range(len(ls))]
        stretched += max(lengths) > 1.1 * min(lengths)
    inside = all(-1e-4 <= c <= 1.0001 for d in uv for c in d.uv)
    return [len({first(f) for f in joined}), inside, turned, stretched]


# Seams marked by hand, by foreach_set, in edit mode and by bmesh
M.primitive_cube_add()
me = bpy.context.object.data
for i in (1, 4, 7):
    me.edges[i].use_seam = True
out.append(repr([seams(me), "uv_seam" in me.attributes]))
me.edges.foreach_set("use_seam", [i % 2 == 0 for i in range(12)])
got = [False] * 12
me.edges.foreach_get("use_seam", got)
out.append(repr(got))
O.mode_set(mode="EDIT")
M.select_all(action="SELECT")
M.mark_seam(clear=True)
O.mode_set(mode="OBJECT")
out.append(repr([seams(me), "uv_seam" in me.attributes]))
bm = bmesh.new()
bm.from_mesh(me)
for e in bm.edges:
    e.seam = all(v.co.z > 0 for v in e.verts)
bm.to_mesh(me)
bm.free()
out.append(repr(sorted(tuple(sorted(e.vertices)) for e in me.edges if e.use_seam)))
O.duplicate()
out.append(repr(len(seams(bpy.context.object.data))))


def unwrapped(cut, **kw):
    ob = bpy.context.object
    me = ob.data
    for e in me.edges:
        a, b = (me.vertices[v].co for v in e.vertices)
        e.use_seam = cut(a, b)
    O.mode_set(mode="EDIT")
    M.select_all(action="SELECT")
    r = bpy.ops.uv.unwrap(**kw)
    O.mode_set(mode="OBJECT")
    out.append(repr([r, len(me.uv_layers), measured(me)]))
    # The layout is our own: what is compared is the mesh without it
    me.uv_layers.remove(me.uv_layers[0])


rims = lambda a, b: abs(a.z - b.z) < 1e-4
M.primitive_cylinder_add(vertices=16, location=(4, 0, 0))
unwrapped(lambda a, b: rims(a, b) or (a.y > 0.999 and b.y > 0.999), method="ANGLE_BASED", margin=0.01)
M.primitive_cube_add(location=(8, 0, 0))
unwrapped(lambda a, b: True, margin=0.02)
M.primitive_cube_add(location=(12, 0, 0), calc_uvs=False)
unwrapped(lambda a, b: not (a.z < 0 and b.z < 0) and not (a.y < 0 and b.y < 0 and rims(a, b)), method="CONFORMAL")
M.primitive_grid_add(x_subdivisions=6, y_subdivisions=4, location=(16, 0, 0))
unwrapped(lambda a, b: a.x == 0 and b.x == 0, margin=0.1)

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-206.glb", export_extras=True, export_apply=True)
