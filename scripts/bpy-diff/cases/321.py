# Corrective Smooth bound to a pose, and modifiers added without a name
import bpy
from math import cos, pi, sin

bpy.ops.wm.read_factory_settings(use_empty=True)


def tube(name, x):
    seg, rings = 9, 8
    me = bpy.data.meshes.new(name)
    me.from_pydata([((0.5 + 0.1 * (i % 2)) * cos(2 * pi * j / seg), 0.5 * sin(2 * pi * j / seg), i * 0.3) for i in range(rings) for j in range(seg)], [], [(i * seg + j, i * seg + (j + 1) % seg, (i + 1) * seg + (j + 1) % seg, (i + 1) * seg + j) for i in range(rings - 1) for j in range(seg)])
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    o.location.x = x
    twist = o.modifiers.new("", "SIMPLE_DEFORM")
    twist.deform_axis, twist.angle = "Z", 0.9
    soft = o.modifiers.new("", "CORRECTIVE_SMOOTH")
    soft.iterations, soft.factor = 4, 0.6
    return o, twist, soft


for x, (source, after) in enumerate((("ORCO", 0.9), ("BIND", 0.9), ("BIND", -0.6), ("BIND", 2))):
    o, twist, soft = tube(f"{source} {after}", x * 2)
    soft.rest_source = source
    bpy.ops.object.correctivesmooth_bind(modifier="CorrectiveSmooth")
    assert soft.is_bind == (source == "BIND")
    twist.angle = after
    # Triangles, so that no quad is cut the other way by a last digit
    o.modifiers.new("", "TRIANGULATE").quad_method = "FIXED"

o, twist, soft = tube("Not bound", 8)
soft.rest_source = "BIND"

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-321.glb", export_apply=True)
