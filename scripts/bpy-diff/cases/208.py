# Layers on the edges of a bmesh, which stay with the mesh as attributes, and slices of its elements
import bpy
import bmesh

out = []
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
bm.edges.ensure_lookup_table()
layers = bm.edges.layers
flag, num, wide, way, spare = layers.bool.new("flag"), layers.int.new("num"), layers.float.new("wide"), layers.float_vector.new("way"), layers.int.new()
bm.edges.ensure_lookup_table()
e = bm.edges[2]
out.append(repr([e[flag], e[num], e[wide], list(e[way]), spare.name]))
e[flag], e[num], e[wide], e[way] = True, 7, 0.5, (1, 2, 3)
e[way].x = 5
out.append(repr([e[flag], e[num], e[wide], list(e[way]), [x.name for x in layers.int], layers.bool.get("none"), layers.float.verify().name]))
bmesh.ops.subdivide_edges(bm, edges=[e], cuts=1)
bmesh.ops.duplicate(bm, geom=bm.faces[:])
layers.int.remove(spare)
for take in (lambda: bm.verts[::2], lambda: bm.edges[0:4:2], lambda: len(bm.faces[1:3])):
    try:
        out.append(repr(take()))
    except TypeError as error:
        out.append(str(error))
me = bpy.data.meshes.new("Layers")
bm.to_mesh(me)
out.append(repr(sorted((a.name, a.data_type) for a in me.attributes if a.domain == "EDGE")))
again = bmesh.new()
again.from_mesh(me)
out.append(repr(sorted((x[again.edges.layers.int["num"]], x[again.edges.layers.bool["flag"]]) for x in again.edges)))
bpy.context.scene.collection.objects.link(bpy.data.objects.new("Layers", me))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-208.glb", export_extras=True, export_apply=True)
