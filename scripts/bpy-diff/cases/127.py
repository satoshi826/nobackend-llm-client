"""bmesh.ops.grid_fill: capped tubes, a hole in a grid, a bent sheet between two edges, sides of unequal length"""
import bpy, bmesh, math

bpy.ops.wm.read_factory_settings(use_empty=True)
mats = [bpy.data.materials.new(n) for n in ("Side", "Cap")]


def show(name, bm, at):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    o = bpy.data.objects.new(name, me)
    o.location = at
    bpy.context.collection.objects.link(o)


def rim(edges):
    """The edges in the order they follow each other"""
    left = list(edges)
    run = [left.pop(0)]
    while left:
        e = next(e for e in left if set(e.verts) & set(run[-1].verts))
        left.remove(e)
        run.append(e)
    return run


# A tube capped at both ends: two opposite quarters of each rim
for i, (n, simple) in enumerate(((8, False), (12, False), (16, True))):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=False, segments=n, radius1=1, radius2=0.7, depth=2)
    for z in (-1, 1):
        run = rim([e for e in bm.edges if e.is_boundary and all(v.co.z * z > 0.5 for v in e.verts)])
        q = n // 4
        bmesh.ops.grid_fill(bm, edges=run[:q] + run[2 * q:3 * q], mat_nr=1, use_smooth=z > 0, use_interp_simple=simple)
    show(f"Tube{n}", bm, (i * 3, 0, 0))

# A hole in a wavy grid with UVs
bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=8, y_segments=7, size=1, calc_uvs=True)
for v in bm.verts:
    v.co.z = 0.3 * math.sin(2 * v.co.x) * math.cos(1.5 * v.co.y)
hole = [f for f in bm.faces if abs(f.calc_center_median().x) < 0.55 and abs(f.calc_center_median().y) < 0.5]
bmesh.ops.delete(bm, geom=hole, context="FACES")
inner = [e for e in bm.edges if e.is_boundary and all(abs(v.co.x) < 0.95 and abs(v.co.y) < 0.95 for v in e.verts)]
bmesh.ops.grid_fill(bm, edges=[e for e in inner if abs(e.verts[0].co.y - e.verts[1].co.y) < 1e-4], mat_nr=1)
show("Hole", bm, (0, 4, 0))

# Loose edges only: a bent sheet, then chains and rails of unequal length
for i, (na, nb, nl, nr) in enumerate(((5, 5, 4, 4), (2, 5, 3, 3), (6, 3, 2, 5))):
    bm = bmesh.new()
    a = [bm.verts.new((2 * k / na, 0, math.sin(math.pi * k / na))) for k in range(na + 1)]
    b = [bm.verts.new((2 * k / nb, 2, 0.5 * math.sin(math.pi * k / nb))) for k in range(nb + 1)]
    sides = [[p] + [bm.verts.new((p.co.x, 2 * k / n, -0.4 * math.sin(math.pi * k / n))) for k in range(1, n)] + [q] for p, q, n in ((a[0], b[0], nl), (a[-1], b[-1], nr))]
    ends = [bm.edges.new(p) for run in (a, b) for p in zip(run, run[1:])]
    for run in sides:
        for p in zip(run, run[1:]):
            bm.edges.new(p)
    made = bmesh.ops.grid_fill(bm, edges=ends, use_smooth=True)["faces"]
    print("faces", len(made))
    show(f"Sheet{i}", bm, (3 + i * 3, 4, 0))

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-127.glb")
