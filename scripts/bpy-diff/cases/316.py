# Spline IK where the chain is longer than the curve: bones across its end, past it, on closed curves, posed and at part of the influence
import bpy
from mathutils import Vector

place = 0


def chain(points, kind="POLY", closed=False, bones=4, bend=0.0, poses=(), scales=(), shift=(0, 0, 0), **settings):
    global place
    name = f"Chain {place}"
    where = Vector((place % 8 * 4, place // 8 * 5, 0))
    place += 1
    c = bpy.data.curves.new(name, "CURVE")
    c.dimensions = "3D"
    s = c.splines.new(kind)
    if kind == "BEZIER":
        s.bezier_points.add(len(points) - 1)
        for p, co in zip(s.bezier_points, points):
            p.co = co
            p.handle_left_type = p.handle_right_type = "AUTO"
    else:
        s.points.add(len(points) - 1)
        for p, co in zip(s.points, points):
            p.co = (*co, 1)
        if kind == "NURBS":
            s.use_endpoint_u, s.order_u = True, 3
    s.use_cyclic_u = closed
    path = bpy.data.objects.new(f"Curve of {name}", c)
    a = bpy.data.armatures.new(name)
    o = bpy.data.objects.new(name, a)
    for x in (path, o):
        bpy.context.collection.objects.link(x)
    path.location, o.location = where + Vector(shift), where
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode="EDIT")
    above, at = None, Vector((0, 0, 0))
    for i in range(bones):
        b = a.edit_bones.new(f"b{i}")
        b.head, at = at, at + Vector((bend * (i % 2), 0, 1))
        b.tail, b.parent, b.use_connect = at, above, above is not None
        above = b
    bpy.ops.object.mode_set(mode="OBJECT")
    for i, r in poses:
        o.pose.bones[i].rotation_mode, o.pose.bones[i].rotation_euler = "XYZ", r
    for i, r in scales:
        o.pose.bones[i].scale = r
    k = o.pose.bones[-1].constraints.new("SPLINE_IK")
    k.target, k.chain_count = path, bones
    for key, v in settings.items():
        setattr(k, key, v)
    return o


LINE, BENT, WIDE = [(0, 0, 0), (1.5, 0, 0)], [(0, 0, 0), (1.2, 0, 0), (1.2, 0.3, 0)], [(0, 0, 0), (1, 0, 1), (1, 1, 2)]
for mode in ("NONE", "BONE_ORIGINAL", "FIT_CURVE"):
    chain(LINE, y_scale_mode=mode)
    chain(BENT, bend=0.4, y_scale_mode=mode, scales=[(1, (1, 1.5, 1))])
    for kind in ("POLY", "BEZIER", "NURBS"):
        # Past the end of a closed POLY curve Blender gives another pose each time it opens the file
        if kind != "POLY" or mode == "FIT_CURVE":
            chain(WIDE, kind, True, 6, 0.2, y_scale_mode=mode, scales=[(1, (1, 1.3, 1))], shift=(0.2, 0.1, 0))
        chain(WIDE, kind, False, 6, 0.2, y_scale_mode=mode, use_chain_offset=True, poses=[(4, (0.3, 0, 0.2))])
chain(LINE, poses=[(1, (0.5, 0, 0)), (3, (0, 0.4, 0.3))])
chain(LINE, influence=0.5)
chain(BENT, influence=0.5, bend=0.3, xz_scale_mode="VOLUME_PRESERVE", scales=[(2, (1.2, 1.5, 1))])

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-316.glb")
