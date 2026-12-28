# Modifiers by their less common settings: Displace along the world's axes and custom normals, a lattice with weights and
# modifiers of its own, two Armature modifiers mixed, and UVs that follow bones
import bpy
from math import cos, pi, sin
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)


def put(name, data):
    o = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(o)
    return o


def ball(name):
    seg, ring = 7, 6
    pts = [(sin(pi * i / ring) * cos(2 * pi * (j + 0.3 * i) / seg), 0.8 * sin(pi * i / ring) * sin(2 * pi * (j + 0.3 * i) / seg), cos(pi * i / ring)) for i in range(1, ring) for j in range(seg)]
    pts = [(0, 0, 1), *pts, (0, 0, -1)]
    last = len(pts) - 1
    quads = [(1 + i * seg + j, 1 + (i + 1) * seg + j, 1 + (i + 1) * seg + (j + 1) % seg, 1 + i * seg + (j + 1) % seg) for i in range(ring - 2) for j in range(seg)]
    faces = [t for a, b, c, d in quads for t in ((a, b, c), (a, c, d))]
    faces += [(0, 1 + j, 1 + (j + 1) % seg) for j in range(seg)] + [(last, last - seg + (j + 1) % seg, last - seg + j) for j in range(seg)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(pts, [], faces)
    o = put(name, me)
    o.location, o.rotation_euler, o.scale = (0.2, 0.1, 0.3), (0.4, 0.2, 0.7), (1, 1.5, 0.8)
    return o


def add(o, type, name="M", **settings):
    m = o.modifiers.new(name, type)
    for k, v in settings.items():
        setattr(m, k, v)
    return m


for d in ("X", "Y", "Z"):
    add(ball(f"World {d}"), "DISPLACE", direction=d, space="GLOBAL", strength=0.7, mid_level=0.3)
for d in ("NORMAL", "CUSTOM_NORMAL"):
    o = ball(f"By {d}")
    o.data.shade_smooth()
    o.data.normals_split_custom_set([Vector((cos(l.index), 0.2, sin(l.index))).normalized() for l in o.data.loops])
    add(o, "DISPLACE", direction=d, strength=0.4, mid_level=0)

lt = bpy.data.lattices.new("Cage")
lt.points_u, lt.points_v, lt.points_w = 3, 2, 4
cage = put("Cage", lt)
cage.scale = (3, 3, 3)
for i, p in enumerate(lt.points):
    p.co_deform = p.co_deform + Vector((0.05 * (i % 3), 0.03 * (i % 5), -0.04 * (i % 4)))
some = cage.vertex_groups.new(name="Some")
for i in range(0, 24, 2):
    some.add([i], (i % 5) / 5 + 0.1, "REPLACE")
assert [round(g.weight, 3) for g in lt.points[2].groups] == [0.5]
lt.vertex_group = "Some"
add(ball("In the cage"), "LATTICE", object=cage)
turned = cage.copy()
turned.data = lt.copy()
turned.name = "Turned"
bpy.context.collection.objects.link(turned)
turned.data.vertex_group = ""
add(turned, "SIMPLE_DEFORM", deform_method="TWIST", deform_axis="Z", angle=0.8)
pull = put("Pull", None)
bpy.context.view_layer.update()
add(turned, "HOOK", "Hook", object=pull, vertex_group="Some")
pull.location = (0.5, 0.2, 0.1)
add(ball("In the turned cage"), "LATTICE", object=turned)

arm = bpy.data.armatures.new("Rig")
rig = put("Rig", arm)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
for i, n in enumerate(("root", "up", "side")):
    b = arm.edit_bones.new(n)
    b.head, b.tail = (0, 0, i * 0.4 - 0.6), (0.1 * i, 0.2, i * 0.4 - 0.2)
arm.edit_bones["up"].parent = arm.edit_bones["root"]
bpy.ops.object.mode_set(mode="OBJECT")
rig.location = (0.1, 0.2, 0.1)
other = rig.copy()
bpy.context.collection.objects.link(other)
for o, turn in ((rig, (0.3, 0.5, 0.1)), (other, (-0.6, 0.1, 0.4))):
    o.pose.bones["up"].rotation_mode = "XYZ"
    o.pose.bones["up"].rotation_euler = turn


def weighted(name):
    o = ball(name)
    for k, n in enumerate(("root", "up", "side")):
        g = o.vertex_groups.new(name=n)
        for v in o.data.vertices:
            if (v.index + k) % 3 == 0:
                g.add([v.index], 0.1 + 0.2 * ((v.index * 7 + k) % 5), "REPLACE")
    return o


# Applied, so that what the rigs make shows, not a skin
for name, between in (("Mixed", False), ("One after another", True)):
    o = weighted(name)
    add(o, "ARMATURE", object=rig)
    if between:
        add(o, "DISPLACE", "Out", strength=0.3)
    add(o, "ARMATURE", "Second", object=other, use_multi_modifier=True, vertex_group="up")
    bpy.context.view_layer.objects.active = o
    for m in list(o.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)

o = ball("Eye")
uv = o.data.uv_layers.new(name="Map")
for l in o.data.loops:
    uv.data[l.index].uv = o.data.vertices[l.vertex_index].co.xz
add(o, "UV_WARP", object_from=rig, bone_from="root", object_to=rig, bone_to="up")
bpy.context.view_layer.objects.active = o
bpy.ops.object.modifier_apply(modifier="M")
for o in (rig, other):
    bpy.data.objects.remove(o)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-320.glb", export_apply=True)
