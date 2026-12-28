# Mesh.validate: which faces and edges go, what the rest keeps; and the lists read of a tree of objects and of triangles
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
D = bpy.data
scene = bpy.context.scene
out = []
colors = [D.materials.new(f"M{i}") for i in range(4)]
PLACES = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (5, 5, 5)]


def show(me):
    return [
        [tuple(e.vertices) for e in me.edges], [e.use_seam for e in me.edges], [tuple(p.vertices) for p in me.polygons], [p.material_index for p in me.polygons], [p.use_smooth for p in me.polygons],
        [loop.edge_index for loop in me.loops], {a.name: [d.value for d in a.data] for a in me.attributes if a.name in "ABC"},
        [round(x, 4) for d in me.uv_layers[0].data for x in d.uv] if me.uv_layers else None, [round(x, 4) for d in me.color_attributes[0].data for x in d.color] if me.color_attributes else None,
    ]


for name, edges, faces in (
    ("fine", [], [(0, 1, 2, 3)]),
    ("the same face", [], [(0, 1, 2, 3), (0, 1, 5, 4), (0, 1, 2, 3)]),
    ("from another corner, turned", [], [(0, 1, 2, 3), (3, 2, 1, 0), (1, 2, 3, 0)]),
    ("a part of a face", [], [(0, 1, 2, 3), (0, 1, 2)]),
    ("other sides", [], [(0, 2, 1, 3), (0, 1, 2, 3)]),
    ("a vertex twice", [], [(0, 1, 2, 1), (0, 1, 2)]),
    ("a vertex twice on end", [], [(0, 1, 1, 2), (0, 3, 2)]),
    ("three times", [], [(0, 1, 2), (2, 0, 1), (1, 2, 0), (0, 1, 3)]),
    ("beside edges", [(4, 5), (5, 6)], [(0, 1, 2), (0, 2, 1)]),
    ("an edge twice", [(4, 5), (5, 6), (5, 4)], []),
    ("an edge to its own end", [(4, 4), (5, 6)], []),
):
    me = D.meshes.new(name)
    me.from_pydata(PLACES, edges, faces)
    for m in colors:
        me.materials.append(m)
    for i, p in enumerate(me.polygons):
        p.material_index = i
        p.use_smooth = i % 2 == 0
    for i, e in enumerate(me.edges):
        e.use_seam = i % 2 == 1
    for key, domain, of in (("A", "FACE", me.polygons), ("B", "EDGE", me.edges), ("C", "CORNER", me.loops)):
        me.attributes.new(key, "INT", domain).data.foreach_set("value", range(10, 10 + len(of)))
    if faces:
        me.uv_layers.new(name="UV").data.foreach_set("uv", [i / 16 for i in range(len(me.loops) * 2)])
        me.color_attributes.new("Color", "FLOAT_COLOR", "CORNER").data.foreach_set("color", [i / 64 for i in range(len(me.loops) * 4)])
    out.append([name, me.validate(), show(me), me.validate(), me.uv_layers.active_index])
    scene.collection.objects.link(D.objects.new(name, me))

me = D.meshes["a part of a face"]
me.calc_loop_triangles()
out.append([type(me.loop_triangles[0].edge_keys).__name__, [t.edge_keys for t in me.loop_triangles]])

tree = {}
for name, parent in (("a", None), ("z", "a"), ("b", "a"), ("d", "b"), ("c", "b"), ("e", "z"), ("f", "d"), ("aside", None)):
    o = tree[name] = D.objects.new(name, None)
    if parent:
        o.parent = tree[parent]
    if name != "aside":
        scene.collection.objects.link(o)
out.append([type(tree["a"].children_recursive).__name__, [[x.name for x in o.children_recursive] for o in tree.values()]])
inside = D.collections.new("Inside")
scene.collection.children.link(inside)
apart = D.collections.new("Apart")
apart.objects.link(tree["aside"])
out.append([[type(o.users_scene).__name__, [s.name for s in o.users_scene]] for o in tree.values()])
inside.objects.link(tree["aside"])
out.append([s.name for s in tree["aside"].users_scene])
scene["out"] = repr(out)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-225.glb", export_extras=True)
