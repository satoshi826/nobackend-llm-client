# Bevels of right-angled boxes: round corners of 3 and more segments, on boxes of several proportions
import bpy, bmesh, os, math
out = os.environ.get("OUT", "/tmp/")
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

def box(name, size, x, bevel=None):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], affect="EDGES", profile=0.5, **bevel)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    o.location.x = x
    scene.collection.objects.link(o)
    return o

for i, n in enumerate((2, 3, 4, 5, 6, 7, 8, 12)):
    box(f"Op {n}", (1, 2, 3), i * 3, dict(offset=0.2, segments=n))
    m = box(f"Modifier {n}", (3, 1, 0.5), i * 3).modifiers.new("Bevel", "BEVEL")
    m.width, m.segments = 0.12, n
turned = box("Turned", (1, 1, 1), -3)
turned.data.transform(__import__("mathutils").Matrix.Rotation(0.7, 4, (1, 2, 3)))
m = turned.modifiers.new("Bevel", "BEVEL")
m.width, m.segments = 0.2, 3
shade = box("Smooth", (1, 1, 1), -6)
shade.data.shade_smooth()
m = shade.modifiers.new("Bevel", "BEVEL")
m.width, m.segments, m.harden_normals = 0.2, 4, False
bpy.ops.export_scene.gltf(filepath=out + "corners.glb", export_apply=True)
