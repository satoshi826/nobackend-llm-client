# Armatures that carry things by bones: the Armature constraint of objects and of bones, and skins by envelopes and with their volume kept
from math import sin

import bmesh
import bpy
from mathutils import Vector


def rig(name, location, turn=(0.1, 0.2, 0.3)):
    a = bpy.data.armatures.new(name)
    o = bpy.data.objects.new(name, a)
    bpy.context.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode="EDIT")
    for n, head, tail, parent, roll in (("root", (0, 0, 0), (0, 0, 1), None, 0), ("arm", (0, 0, 1), (0.3, 0, 2), "root", 0.4), ("hand", (0.3, 0, 2), (1, 0.2, 2.5), "arm", 0), ("free", (1, 1, 0), (1, 1.5, 0.5), None, 0.2)):
        b = a.edit_bones.new(n)
        b.head, b.tail, b.roll = head, tail, roll
        if parent:
            b.parent = a.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    o.location, o.rotation_euler = location, turn
    for n, r, s in (("root", (0.3, 0.1, 0), 1), ("arm", (0.9, 0.4, -0.5), (1.2, 0.8, 1.5)), ("hand", (-0.7, 0.2, 1), 1)):
        p = o.pose.bones[n]
        p.rotation_mode = "XYZ"
        p.rotation_euler = r
        p.scale = (s, s, s) if s == 1 else s
    for n, head, tail, far, weight in (("arm", 0.3, 0.6, 0.8, 0.7), ("free", 0.4, 0.2, 2.5, 1.4)):
        b = a.bones[n]
        b.head_radius, b.tail_radius, b.envelope_distance, b.envelope_weight = head, tail, far, weight
    return o


def carry(owner, *targets, **settings):
    c = owner.constraints.new("ARMATURE")
    for ob, bone, weight in targets:
        t = c.targets.new()
        t.target, t.subtarget, t.weight = ob, bone, weight
    for k, v in settings.items():
        setattr(c, k, v)
    return c


A = rig("A", (1, 2, 0))
hold = bpy.data.objects.new("Hold", None)
hold["side"] = 0.25
bpy.context.collection.objects.link(hold)
hold.location, hold.rotation_euler = (0, 0, 1), (0.5, 0, 0)
KINDS = [
    ((A, "arm", 1),),
    ((A, "arm", 0.25), (A, "root", 0.75)),
    ((A, "arm", 1), (A, "hand", 0.5), {"use_deform_preserve_volume": True}),
    ((A, "arm", 1), (A, "free", 1), {"use_bone_envelopes": True}),
    ((A, "arm", 1), (A, "root", 1), {"influence": 0.5}),
    ((A, "arm", 1), {"owner_space": "LOCAL"}),
    ((A, "arm", 1), (A, "none", 1)),
]
for i, kind in enumerate(KINDS):
    for parent in (None, hold):
        e = bpy.data.objects.new(f"E{i}{'P' if parent else ''}", None)
        bpy.context.collection.objects.link(e)
        e.location, e.rotation_euler, e.scale, e.parent = (1.3, 2.1, 1.8), (0.2, 0.5, 0.1), (1, 1.5, 0.7), parent
        carry(e, *(t for t in kind if isinstance(t, tuple)), **next((t for t in kind if isinstance(t, dict)), {}))

# Bones carried by another armature's, and by those of their own
for i, targets in enumerate((lambda o: ((A, "arm", 1), (A, "hand", 1)), lambda o: ((o, "arm", 1), (o, "root", 0.5)))):
    B = rig(f"B{i}", (i * 3, 6, 0))
    carry(B.pose.bones["free"], *targets(B), use_deform_preserve_volume=i == 1)
    carry(B.pose.bones["free"], *targets(A), influence=0.3, use_current_location=True)

# How much each bone counts, by a driver and by keys
key = bpy.data.objects.new("Keyed", None)
bpy.context.collection.objects.link(key)
key.location = (2, 2, 2)
c = carry(key, (A, "arm", 1), (A, "root", 0))
c.targets[1].keyframe_insert("weight", frame=1)
c.targets[1].weight = 1
c.targets[1].keyframe_insert("weight", frame=9)
led = bpy.data.objects.new("Led", None)
bpy.context.collection.objects.link(led)
led.location = (2, 2, 2)
c = carry(led, (A, "arm", 1), (A, "root", 0))
d = c.targets[1].driver_add("weight").driver
v = d.variables.new()
v.targets[0].id, v.targets[0].data_path = hold, '["side"]'
d.expression = "var * 2"

# Skins: a mesh in the envelopes, one that keeps its volume, both
for i, settings in enumerate(({"use_deform_preserve_volume": True}, {"use_bone_envelopes": True}, {"use_bone_envelopes": True, "use_vertex_groups": False}, {"use_bone_envelopes": True, "use_deform_preserve_volume": True})):
    S = rig(f"S{i}", (i * 3, 9, 0), (0, 0, 0))
    me = bpy.data.meshes.new(f"Skin{i}")
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=5, y_segments=5, size=1)
    for v in bm.verts:
        v.co.z = 1.2 + sin(v.co.x * 2) * 0.5
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(f"Skin{i}", me)
    bpy.context.collection.objects.link(o)
    o.location = (i * 3, 9, 0)
    for name, some in (("arm", range(0, 14)), ("root", range(8, 20))):
        g = o.vertex_groups.new(name=name)
        for j in some:
            g.add([j], 0.3 + j * 0.03, "REPLACE")
    m = o.modifiers.new("Armature", "ARMATURE")
    m.object = S
    for k, x in settings.items():
        setattr(m, k, x)
    if i:
        # Moved in place: the file has the mesh as the bones put it
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-314.glb")
