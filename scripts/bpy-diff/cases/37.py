# bmesh.ops.bevel straight in (profile 0, the op's default) with 2 to 5 segments: a cube's edges and a
# hexagonal prism whose corners are not right angles
import bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)

def obj(name, bm, x):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location = (x, 0, 0)
    bpy.context.collection.objects.link(o)

for i, segs in enumerate((3, 4, 5)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2)
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.4, segments=segs, affect="EDGES")
    obj(f"Cube{segs}", bm, i * 3)

for i, segs in enumerate((2, 3)):
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, cap_ends=True, segments=6, radius=1)
    bm.faces.ensure_lookup_table()
    r = bmesh.ops.extrude_face_region(bm, geom=[bm.faces[0]])
    bmesh.ops.translate(bm, verts=[v for v in r["geom"] if isinstance(v, bmesh.types.BMVert)], vec=(0, 0, 1))
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.1, segments=segs, affect="EDGES")
    obj(f"Prism{segs}", bm, 12 + i * 3)
bpy.ops.export_scene.gltf(filepath="/tmp/bevel_37.glb")
