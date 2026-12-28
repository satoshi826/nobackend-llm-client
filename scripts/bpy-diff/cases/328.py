# Tori by each pair of radii, of the fewest segments, without UVs, in edit mode; and meshes from lists: edges alone, given
# twice, beside faces that share them, step by step, refused; with the keys and lists that are read of them
import bpy, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(values):
    return [round(x, 5) + 0.0 for x in values]


def tried(f):
    try:
        return str(f())
    except Exception as e:
        return f"{type(e).__name__}: {str(e).strip()}"


def note(me):
    out.append([[i for e in me.edges for i in e.vertices], [e.select for e in me.edges], [i for p in me.polygons for i in (*p.vertices, *p.loop_indices)], [p.use_smooth for p in me.polygons]])
    out.append([[i for k in me.edge_keys for i in k], [i for e in me.edges for i in e.key], [i for p in me.polygons for k in p.edge_keys for i in k], type(me.edge_keys).__name__, type(me.edge_keys[0]).__name__ if me.edges else ""])


torus = bpy.ops.mesh.primitive_torus_add
for i, kw in enumerate((
    dict(major_segments=3, minor_segments=3),
    dict(major_segments=1, minor_segments=300, minor_radius=0.4),
    dict(major_segments=10, minor_segments=7, major_radius=0.8, minor_radius=0.9),
    dict(major_segments=6, minor_segments=10, generate_uvs=False),
    dict(major_segments=8, minor_segments=5, mode="EXT_INT"),
    dict(major_segments=8, minor_segments=5, mode="EXT_INT", abso_major_rad=1.3, abso_minor_rad=0.2, major_radius=9, minor_radius=4),
    dict(major_segments=5, minor_segments=4, mode="EXT_INT", abso_major_rad=0.5, abso_minor_rad=1),
    dict(major_segments=5, minor_segments=4, abso_major_rad=3, abso_minor_rad=1, rotation=(0.3, 0.2, 0.1)),
)):
    torus(location=(i * 3, 0, 0), **kw)
    me = bpy.context.object.data
    out.append([bpy.context.object.name, len(me.uv_layers), len(me.vertices), [i for e in me.edges for i in e.vertices]])
    out.append(r(x for v in me.vertices for x in v.co))
    out.append(r(x for l in me.uv_layers for d in l.data for x in d.uv))
out.append([tried(lambda: torus(major_segments=4.0)), tried(lambda: torus(major_radius="1")), len(bpy.data.objects)])

# Its object is called what its mesh is
for taken in (lambda: bpy.data.meshes.new("Torus.008"), lambda: bpy.data.objects.new("Torus.010", None)):
    taken()
    torus(major_segments=3, minor_segments=3, location=(0, 12, 0))
    out.append([bpy.context.object.name, bpy.context.object.data.name])

# In edit mode it joins the mesh, on the UV map in use
for i, (maps, uvs) in enumerate(((1, True), (2, True), (1, False), (0, True), (0, False))):
    bpy.ops.mesh.primitive_cube_add(location=(i * 4, 5, 0), rotation=(0, 0, 0.5))
    me = bpy.context.object.data
    if maps == 0:
        me.uv_layers.remove(me.uv_layers[0])
    elif maps == 2:
        me.uv_layers.new(name="Second")
        me.uv_layers.active_index = 1
    bpy.ops.object.mode_set(mode="EDIT")
    torus(major_segments=4, minor_segments=3, location=(i * 4, 5, 1), rotation=(0, 0.3, 0), generate_uvs=uvs)
    bpy.ops.object.mode_set(mode="OBJECT")
    out.append([[l.name for l in me.uv_layers], me.uv_layers.active and me.uv_layers.active.name, [v.select for v in me.vertices]])
    out.append(r(x for v in me.vertices for x in v.co))
    out.append(r(x for l in me.uv_layers for d in l.data for x in d.uv))

P = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (2, 0, 0), (2, 1, 0)]
QUAD = [(0, 1, 2, 3)]
for i, (edges, faces, kw) in enumerate((
    ([], [], {}),
    ([(2, 1), (0, 1)], [], {}),
    ([(4, 5), (5, 4), (4, 5)], [], {}),
    ([(4, 5), (5, 4), (2, 1), (4, 5)], QUAD, {}),
    ([(3, 0), (1, 0), (2, 1), (2, 3)], QUAD, {}),
    ([(3, 2)], QUAD, dict(shade_flat=False)),
    ([], [(0, 1, 2, 3), (1, 4, 5, 2)], {}),
    ([], [(0, 1, 4, 5, 2, 3), (0, 1, 2)], {}),
)):
    me = bpy.data.meshes.new(f"List {i}")
    me.from_pydata(P, edges, faces, **kw)
    note(me)
    o = bpy.data.objects.new(me.name, me)
    o.location = (i * 3, 9, 0)
    bpy.context.collection.objects.link(o)

same = bpy.data.meshes.new("Same")
same.from_pydata(P, [], [(0, 1, 2), (0, 1, 2), (2, 1, 0)])
note(same)
steps = bpy.data.meshes.new("Steps")
steps.from_pydata(P, [], [])
steps.from_pydata([], [(0, 1), (4, 5)], [])
steps.from_pydata([], [], QUAD)
note(steps)
twice = bpy.data.meshes.new("Twice")
twice.from_pydata(P, [(4, 5), (5, 4), (1, 0)], [])
twice.edges[0].use_edge_sharp = True
twice.update(calc_edges=True)
note(twice)
out.append([e.use_edge_sharp for e in twice.edges])


def fresh(*a):
    return tried(lambda: bpy.data.meshes.new("Refused").from_pydata(*a))


out.append([fresh([(0, 0), (1, 0)], [], []), fresh([0, 1], [], []), fresh([("a", 0, 0)], [], []), fresh(P, [(0, 1, 2)], []), fresh(P, [(0.0, 1)], []), fresh(P, None, QUAD), fresh(P, [], None), fresh(P, []), fresh((p for p in P), [], []), fresh(P, [], (f for f in QUAD))])
out.append([tried(lambda: steps.from_pydata(P, [], [])), tried(lambda: steps.from_pydata([], [(0, 1)], [])), tried(lambda: steps.from_pydata([], [], QUAD))])

# Whose children and collections an object has, by their names
root = bpy.data.objects.new("Root", None)
kids = [bpy.data.objects.new(n, None) for n in ("b", "C", "a")]
for k in kids:
    k.parent = root
for n in ("Zoo", "ant"):
    bpy.data.collections.new(n).objects.link(root)
bpy.context.collection.objects.link(root)
out.append([type(root.children).__name__, [k.name for k in root.children], type(root.users_collection).__name__, [c.name for c in root.users_collection], len(kids[0].children)])

for i, v in enumerate(out):
    bpy.context.scene[f"out {i:02}"] = str(v)
bpy.ops.export_scene.gltf(filepath="/tmp/328.glb", export_format="GLB", export_extras=True)
