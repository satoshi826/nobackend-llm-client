# Bevel: the width measured as the strip's width, as its depth, or in percent of the edges beside, and sharp edges kept
# sharp round the corners
import bpy
import math
import bmesh

bpy.ops.wm.read_factory_settings(use_empty=True)


def beveled(obj, **settings):
    m = obj.modifiers.new("Bevel", "BEVEL")
    for k, v in settings.items():
        setattr(m, k, v)
    return obj


def box(x, y, size=(1, 1, 1)):
    bpy.ops.mesh.primitive_cube_add(location=(x, y, 0))
    o = bpy.context.object
    for v in o.data.vertices:
        v.co.x *= size[0]
        v.co.y *= size[1]
        v.co.z *= size[2]
    return o


def prism(x, y):
    me = bpy.data.meshes.new("prism")
    me.from_pydata([(0, 0, 0), (3, 0, 0), (0, 4, 0), (0, 0, 2), (3, 0, 2), (0, 4, 2)], [],
                   [(0, 2, 1), (3, 4, 5), (0, 1, 4, 3), (1, 2, 5, 4), (2, 0, 3, 5)])
    o = bpy.data.objects.new("prism", me)
    bpy.context.collection.objects.link(o)
    o.location = (x, y, 0)
    return o


for row, kind in enumerate(("WIDTH", "DEPTH", "PERCENT")):
    amount = {"width_pct": 12.0} if kind == "PERCENT" else {"width": 0.15}
    y = row * 7
    # A table top, rounded
    beveled(box(0, y, (2, 1, 0.2)), offset_type=kind, segments=3, **amount)
    # A prism whose edges meet at three angles
    beveled(prism(4, y), offset_type=kind, segments=2, limit_method="NONE", **amount)
    # A cylinder, its rims only
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, location=(10, y, 0))
    beveled(bpy.context.object, offset_type=kind, segments=2, **amount)
    # One upright edge of a prism, and a vertical edge of a box by a group
    o = box(13, y, (1, 2, 1))
    g = o.vertex_groups.new(name="edge")
    g.add([v.index for v in o.data.vertices if v.co.x > 0 and v.co.y > 0], 1.0, "REPLACE")
    beveled(o, offset_type=kind, segments=4, limit_method="VGROUP", vertex_group="edge", **amount)

# Two edges of the top meeting at a corner, with the third between them left, in percent of edges of unlike lengths
for k, slide in enumerate((True, False)):
    o = box(17 + 4 * k, 0, (1.5, 1, 0.6))
    g = o.vertex_groups.new(name="top")
    g.add([v.index for v in o.data.vertices if v.co.z > 0 and (v.co.x > 0 or v.co.y > 0)], 1.0, "REPLACE")
    beveled(o, offset_type="PERCENT", width_pct=20.0, segments=2, limit_method="VGROUP", vertex_group="top", loop_slide=slide)


def sharpened(x, y, sharp, segments, **settings):
    o = box(x, y)
    for e in o.data.edges:
        p, q = (o.data.vertices[v].co for v in e.vertices)
        e.use_edge_sharp = sharp(p, q)
    bpy.ops.object.shade_smooth()
    beveled(o, width=0.2, segments=segments, mark_sharp=True, mark_seam=True, **settings)


sharpened(17, 7, lambda p, q: p.z > 0 and q.z > 0, 3)
sharpened(21, 7, lambda p, q: p.x > 0 and q.x > 0 and p.y > 0, 2)
sharpened(25, 7, lambda p, q: True, 2)
sharpened(17, 14, lambda p, q: p.z > 0 and q.z > 0, 1, miter_outer="MITER_SHARP")

# Changing the amount of a percent bevel through width, which is the same setting
o = box(21, 14)
m = o.modifiers.new("Bevel", "BEVEL")
m.offset_type = "PERCENT"
m.width = 25
bpy.context.scene["shared"] = repr((round(m.width, 3), round(m.width_pct, 3)))

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-169.glb", export_apply=True, export_extras=True)
