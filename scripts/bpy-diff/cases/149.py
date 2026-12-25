# Creases of edges and vertices, given in every way there is, and what Subdivision Surface makes of them after a mirror, an
# array, a bevel, a shell and a Boolean
import bpy
import bmesh

bpy.ops.wm.read_factory_settings(use_empty=True)


def placed(obj, x, *modifiers):
    obj.location.x = x
    for kind, settings in modifiers:
        m = obj.modifiers.new(kind, kind)
        for k, v in settings.items():
            setattr(m, k, v)
    return obj


# A cube with round sides and sharp ends, by the attribute
bpy.ops.mesh.primitive_cube_add()
a = bpy.context.object
creases = a.data.attributes.new("crease_edge", "FLOAT", "EDGE").data
for e in a.data.edges:
    p, q = (a.data.vertices[v].co for v in e.vertices)
    creases[e.index].value = 1 if p.z == q.z else 0.0
placed(a, 0, ("SUBSURF", {"levels": 2}))

# Half sharp, by the operator
bpy.ops.mesh.primitive_cylinder_add(vertices=12)
b = bpy.context.object
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.transform.edge_crease(value=0.4)
bpy.ops.object.mode_set(mode="OBJECT")
placed(b, 3, ("SUBSURF", {"levels": 2}))

# Through bmesh, before an extrusion that copies them; the points of a vertex stay
bpy.ops.mesh.primitive_cube_add()
c = bpy.context.object
bm = bmesh.new()
bm.from_mesh(c.data)
layer = bm.edges.layers.float.new("crease_edge")
points = bm.verts.layers.float.new("crease_vert")
for e in bm.edges:
    if all(v.co.z > 0 for v in e.verts):
        e[layer] = 1
for v in bm.verts:
    if v.co.x < 0 and v.co.z < 0:
        v[points] = 1
top = [f for f in bm.faces if f.calc_center_median().z > 0.9]
new = bmesh.ops.extrude_face_region(bm, geom=top)["geom"]
bmesh.ops.translate(bm, verts=[x for x in new if isinstance(x, bmesh.types.BMVert)], vec=(0, 0, 0.8))
bm.to_mesh(c.data)
bm.free()
placed(c, 6, ("SUBSURF", {"levels": 2}))

# Behind other modifiers
bpy.ops.mesh.primitive_cube_add()
d = bpy.context.object
d.data.edge_creases_ensure().data.foreach_set("value", [(i % 3) / 2 for i in range(12)])
placed(d, 12, ("MIRROR", {"use_axis": (True, False, False)}), ("ARRAY", {"count": 2, "relative_offset_displace": (0, 1.2, 0)}), ("SUBSURF", {"levels": 1}))

bpy.ops.mesh.primitive_cube_add()
e = bpy.context.object
e.data.edge_creases_ensure().data.foreach_set("value", [1.0] * 12)
placed(e, 18, ("BEVEL", {"width": 0.2, "limit_method": "NONE"}), ("SUBSURF", {"levels": 1}))

bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=3)
f = bpy.context.object
f.data.uv_layers.remove(f.data.uv_layers[0])
placed(f, 22, ("SOLIDIFY", {"thickness": 0.2, "edge_crease_inner": 1, "edge_crease_outer": 0.5, "edge_crease_rim": 0.7}), ("SUBSURF", {"levels": 1}))

bpy.ops.mesh.primitive_cube_add()
g = bpy.context.object
bpy.ops.mesh.primitive_cube_add(location=(26.8, 0.7, 0.9))
cutter = bpy.context.object
for o in (g, cutter):
    o.data.edge_creases_ensure().data.foreach_set("value", [1.0] * 12)
placed(g, 26, ("BOOLEAN", {"object": cutter, "operation": "DIFFERENCE", "solver": "EXACT"}), ("SUBSURF", {"levels": 1}))
cut = g.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
bpy.context.scene["boolean"] = repr(sorted([round(x, 2) + 0.0 for x in v.co] for v in cut.vertices))
for o in (g, cutter):
    bpy.data.objects.remove(o)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-149.glb", export_apply=True, export_extras=True)
