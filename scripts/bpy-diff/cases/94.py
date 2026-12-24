"""The Bevel modifier's harden_normals: the old faces keep their own shading, and the bevel turns from one to the next"""
import bpy, bmesh, math, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def bevel(o, segments, smooth, angle=30, **options):
    if smooth:
        o.data.shade_smooth()
    m = o.modifiers.new("Bevel", "BEVEL")
    m.width, m.segments, m.harden_normals, m.angle_limit = 0.1, segments, True, math.radians(angle)
    for k, v in options.items():
        setattr(m, k, v)
    return m


def ell(x, y):
    bm = bmesh.new()
    face = bm.faces.new([bm.verts.new((x + a, y + b, 0)) for a, b in ((0, 0), (2, 0), (2, 1), (1, 1), (1, 2), (0, 2))])
    up = [v for v in bmesh.ops.extrude_face_region(bm, geom=[face])["geom"] if isinstance(v, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, vec=(0, 0, 0.7), verts=up)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new("L")
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new("L", me)
    bpy.context.collection.objects.link(o)
    return o


for i, segments in enumerate((1, 2, 3, 4)):
    for k, smooth in enumerate((True, False)):
        y = i * 3 + k * 14
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, y, 0), scale=(1, 1, 1.5))
        bpy.ops.object.transform_apply(location=False, scale=True)
        bevel(bpy.context.object, segments, smooth)
        bevel(ell(2, y), segments, smooth)
        bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=1, depth=1, location=(6, y, 0))
        bevel(bpy.context.object, segments, smooth, 50)
        # Every edge of a rounder outline
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=1, depth=1, location=(9, y, 0))
        bevel(bpy.context.object, segments, smooth, limit_method="NONE")

# Applied, moved and turned, with a copy beside it
bpy.ops.mesh.primitive_cube_add(size=1, location=(-3, 0, 0))
o = bpy.context.object
o.data.shade_smooth()
bevel(o, 3, True)
a = o.modifiers.new("Array", "ARRAY")
a.count = 2
out.append(o.data.has_custom_normals)
bpy.ops.object.modifier_apply(modifier="Bevel")
out.append([o.data.has_custom_normals, sum(e.use_edge_sharp for e in o.data.edges), len(o.data.polygons)])
o.rotation_euler = (0.3, 0.4, 0.5)
bpy.ops.object.transform_apply(rotation=True)
out.append([tuple(round(c, 3) + 0.0 for c in n.vector) for n in o.data.corner_normals[:12]])

bpy.context.scene["out"] = [str(x) for x in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "94.glb", export_format="GLB", export_extras=True, export_apply=True)
