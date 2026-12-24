# Edges extruded alone: at the rim of a sheet, inside it, along a wire, and what the new faces take from those beside them
import bpy, bmesh, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def rim(bm):
    return [e for e in bm.edges if e.is_boundary]


def inner(bm):
    return [e for e in bm.edges if not e.is_boundary]


def grid(bm, n):
    bmesh.ops.create_grid(bm, x_segments=n, y_segments=n, size=1)
    for i, f in enumerate(bm.faces):
        f.material_index = i % 2
        f.smooth = i % 3 == 0


def wire(bm):
    vs = [bm.verts.new((i * 0.5, i % 2 * 0.5, 0)) for i in range(5)]
    for i in range(4):
        bm.edges.new((vs[i], vs[i + 1]))


def ring(bm):
    bmesh.ops.create_circle(bm, segments=7, radius=1)


a, b = bpy.data.materials.new("A"), bpy.data.materials.new("B")
shapes = (("Sheet", lambda bm: grid(bm, 1), rim), ("Rim", lambda bm: grid(bm, 3), rim), ("Inner", lambda bm: grid(bm, 3), inner), ("Wire", wire, lambda bm: bm.edges[:]), ("Ring", ring, lambda bm: list(bm.edges)[1:5]))
for i, (name, make, pick) in enumerate(shapes):
    for k in range(2):
        bm = bmesh.new()
        make(bm)
        edges = pick(bm)
        r = bmesh.ops.extrude_edge_only(bm, edges=edges) if k == 0 else bmesh.ops.extrude_face_region(bm, geom=edges)
        verts = [g for g in r["geom"] if isinstance(g, bmesh.types.BMVert)]
        bmesh.ops.translate(bm, verts=verts, vec=(0, 0.1, 0.7))
        kinds = [type(g).__name__ for g in r["geom"]]
        out.append([name, k, len(bm.verts), len(bm.edges), len(bm.faces), kinds.count("BMVert"), kinds.count("BMEdge"), kinds.count("BMFace")])
        # The new faces come in an order that is Blender's own affair
        out.append(sorted([v.index for v in f.verts] + [f.material_index, f.smooth] for f in bm.faces) if k == 0 else [])
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        me.materials.append(a)
        me.materials.append(b)
        o = bpy.data.objects.new(f"{name} {k}", me)
        o.location = (i * 3, k * 3, 0)
        bpy.context.collection.objects.link(o)

bpy.context.scene["out"] = [str(x) for x in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "87.glb", export_format="GLB", export_extras=True)
