# bmesh.ops.holes_fill: the open end of a cut sphere, holes left by deleted faces with materials, shading and UVs beside
# them, a limit on the sides, and a ring of loose edges
import os

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = {}


def add(name, bm, *materials):
    me = bpy.data.meshes.new(name)
    for i, color in enumerate(materials):
        m = bpy.data.materials.new(f"{name} {i}")
        m.diffuse_color = (*color, 1)
        me.materials.append(m)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location.x = 3 * len(bpy.data.objects)
    bpy.context.collection.objects.link(o)


def filled(r):
    return [[v.index for v in f.verts] for f in r["faces"]]


bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8)
o = bpy.context.object
bm = bmesh.new()
bm.from_mesh(o.data)
bpy.data.objects.remove(o)
cut = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, 0.3), plane_no=(0, 0.2, 1), clear_outer=True)
r = bmesh.ops.holes_fill(bm, edges=[g for g in cut["geom_cut"] if isinstance(g, bmesh.types.BMEdge)])
out["cut"] = [len(f.verts) for f in r["faces"]]
add("Cut", bm)

bm = bmesh.new()
bmesh.ops.create_cube(bm, size=2, calc_uvs=True)
for i, f in enumerate(bm.faces):
    f.material_index = i % 3
    f.smooth = i % 2 == 0
bmesh.ops.delete(bm, geom=[f for f in bm.faces if abs(f.normal.x) > 0.5], context="FACES")
bm.verts.index_update()
out["none"] = filled(bmesh.ops.holes_fill(bm, edges=bm.edges[:], sides=3))
out["cube"] = filled(bmesh.ops.holes_fill(bm, edges=bm.edges[:], sides=4))
add("Cube", bm, (1, 0, 0), (0, 1, 0), (0, 0, 1))

bm = bmesh.new()
bmesh.ops.create_circle(bm, segments=6, radius=1)
out["ring"] = filled(bmesh.ops.holes_fill(bm, edges=bm.edges))
out["again"] = filled(bmesh.ops.holes_fill(bm, edges=bm.edges))
add("Ring", bm)

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "72.glb", export_format="GLB", export_extras=True)
