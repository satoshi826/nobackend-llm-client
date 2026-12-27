# Short edges and thin faces taken out, in edit mode and by bmesh, with the rest of the mesh as it was
import bpy, bmesh, random

bpy.ops.wm.read_factory_settings(use_empty=True)
M, O, D = bpy.ops.mesh, bpy.ops.object, bpy.data
out = []


def messy(name, seed, at):
    r = random.Random(seed)
    n = 6
    vs = [[x + r.uniform(-0.1, 0.1), y + r.uniform(-0.1, 0.1), r.uniform(0, 0.3)] for y in range(n) for x in range(n)]
    fs = []
    for y in range(n - 1):
        for x in range(n - 1):
            a = y * n + x
            fs += [(a, a + 1, a + n + 1, a + n)] if r.random() < 0.5 else [(a, a + 1, a + n + 1), (a, a + n + 1, a + n)]
    edges = [(a, b) for f in fs for a, b in zip(f, f[1:] + f[:1])]
    for _ in range(4):
        # A short edge, and a corner nearly on the edge across from it
        a, b = r.choice(edges)
        vs[a] = [c + r.uniform(-0.01, 0.01) for c in vs[b]]
        tri = r.choice([f for f in fs if len(f) == 3])
        t = r.uniform(0.2, 0.8)
        vs[tri[0]] = [p + (q - p) * t + r.uniform(-0.01, 0.01) for p, q in zip(vs[tri[1]], vs[tri[2]])]
    me = D.meshes.new(name)
    me.from_pydata(vs, [], fs)
    ob = D.objects.new(name, me)
    ob.location = at
    bpy.context.scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    return ob


def describe(me):
    return [[[round(c, 3) + 0.0 for c in v.co] for v in me.vertices], sorted(tuple(sorted(e.vertices)) for e in me.edges), [tuple(p.vertices) for p in me.polygons]]


for i in range(4):
    ob = messy(f"mesh_{i}", i, (i * 6, 0, 0))
    O.mode_set(mode="EDIT")
    M.select_all(action="SELECT")
    out.append(repr(M.dissolve_degenerate(threshold=0.05)))
    O.mode_set(mode="OBJECT")
    out.append(repr(describe(ob.data)))
for i in range(4):
    ob = messy(f"bmesh_{i}", 10 + i, (i * 6, 6, 0))
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.dissolve_degenerate(bm, dist=0.05, edges=bm.edges[:] if i % 2 else list(bm.edges)[::2])
    bm.to_mesh(ob.data)
    bm.free()
    out.append(repr(describe(ob.data)))

# A mesh with nothing short or thin keeps all it has, and the threshold left out is .0001
M.primitive_cube_add(location=(0, 14, 0))
O.mode_set(mode="EDIT")
M.select_all(action="SELECT")
M.dissolve_degenerate()
O.mode_set(mode="OBJECT")
out.append(repr(describe(bpy.context.object.data)))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-205.glb", export_extras=True, export_apply=True)
