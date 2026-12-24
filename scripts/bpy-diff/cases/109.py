# bmesh.ops.solidify: a shell of the faces given, by their normals as they are, which a new face lacks until they are worked out
import bpy, bmesh, json, math, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
r = lambda v: [round(x, 4) for x in v]


def add(name, bm, x):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    o = bpy.data.objects.new(name, me)
    o.location.x = x
    bpy.context.collection.objects.link(o)
    return o


def wave(update):
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    bmesh.ops.create_grid(bm, x_segments=6, y_segments=4, size=1)
    for v in bm.verts:
        v.co.z = 0.4 * math.sin(3 * v.co.x) * v.co.y
        v.co.x *= 1.5
    for f in bm.faces:
        f.smooth = True
        for l in f.loops:
            l[uv].uv = l.vert.co.xy
    if update:
        bm.normal_update()
    return bm


for i, (update, thickness) in enumerate(((True, 0.1), (True, -0.2), (False, 0.1))):
    bm = wave(update)
    res = bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=thickness)
    out.append([sorted(type(g).__name__ for g in res["geom"]).count(k) for k in ("BMVert", "BMEdge", "BMFace")])
    out.append(sorted(r(g.co) for g in res["geom"] if isinstance(g, bmesh.types.BMVert))[:6])
    add(f"Wave {i}", bm, i * 4)

# Some faces of a solid, one of them of another material, and everything of it
bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=1, radius2=0.6, depth=1.5)
bm.faces.ensure_lookup_table()
top = max(bm.faces, key=lambda f: f.calc_center_median().z)
bmesh.ops.delete(bm, geom=[top], context="FACES_ONLY")
bmesh.ops.solidify(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], thickness=0.15)
add("Cup", bm, 12)
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2)
for f in bm.faces:
    f.material_index = 1 if f.normal.x > 0.5 else 0
bmesh.ops.solidify(bm, geom=[f for f in bm.faces if f.normal.x > 0.5 or f.normal.y > 0.5], thickness=0.3)
o = add("Part", bm, 16)
for n in "AB":
    o.data.materials.append(bpy.data.materials.new(n))

# A face just made has no normal yet: its copy stays with it
bm = bmesh.new()
bm.faces.new([bm.verts.new(p) for p in ((0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0))])
bmesh.ops.solidify(bm, geom=bm.faces[:], thickness=0.2)
out.append([sorted(r(v.co) for v in bm.verts), len(bm.faces), bmesh.ops.solidify(bm, geom=[], thickness=1)])

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "109.glb", export_format="GLB", export_extras=True)
