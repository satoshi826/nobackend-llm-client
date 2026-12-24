# Compared within 0.003: Blender's IK stops when it is near enough
# A walk whose feet stay on the ground: legs led by inverse kinematics from foot bones, knees toward poles, the hips up and down
import math

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
data = bpy.data.armatures.new("Walker")
rig = bpy.data.objects.new("Walker", data)
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")


def bone(name, head, tail, parent=None, connect=False, deform=True):
    b = data.edit_bones.new(name)
    b.head, b.tail, b.use_deform = head, tail, deform
    if parent:
        b.parent, b.use_connect = data.edit_bones[parent], connect
    return b


bone("Hips", (0, 0, 1), (0, 0, 1.3))
for side, x in ("L", 0.12), ("R", -0.12):
    bone(f"Thigh.{side}", (x, 0, 1), (x, -0.04, 0.55), "Hips")
    bone(f"Shin.{side}", (x, -0.04, 0.55), (x, 0, 0.1), f"Thigh.{side}", True)
    bone(f"Foot.{side}", (x, 0, 0.1), (x, -0.18, 0.02), f"Shin.{side}", True)
    bone(f"Step.{side}", (x, 0, 0.1), (x, 0.15, 0.1), deform=False)
    bone(f"Knee.{side}", (x, -0.8, 0.55), (x, -0.9, 0.55), "Hips", deform=False)
bpy.ops.object.mode_set(mode="POSE")
for side in "LR":
    ik = rig.pose.bones[f"Shin.{side}"].constraints.new("IK")
    ik.target, ik.subtarget = rig, f"Step.{side}"
    ik.pole_target, ik.pole_subtarget, ik.pole_angle = rig, f"Knee.{side}", -math.pi / 2
    ik.chain_count = 2
    flat = rig.pose.bones[f"Foot.{side}"].constraints.new("COPY_ROTATION")
    flat.target, flat.subtarget = rig, f"Step.{side}"
    flat.target_space = flat.owner_space = "LOCAL"
bpy.ops.object.mode_set(mode="OBJECT")

STRIDE = 0.4
for frame in range(1, 26, 3):
    phase = (frame - 1) / 24
    hips = rig.pose.bones["Hips"]
    hips.location = (0, -0.05 + 0.02 * math.cos(4 * math.pi * phase), 0)
    hips.keyframe_insert("location", frame=frame)
    for side, shift in ("L", 0), ("R", 0.5):
        t = (phase + shift) % 1
        step = rig.pose.bones[f"Step.{side}"]
        ahead = 0.5 - 2 * t if t < 0.5 else 2 * t - 1.5
        step.location = (0, -STRIDE * ahead, 0.12 * math.sin((2 * t - 1) * math.pi) if t > 0.5 else 0)
        step.keyframe_insert("location", frame=frame)

me = bpy.data.meshes.new("Legs")
bm = bmesh.new()
for x in 0.12, -0.12:
    rings = [[bm.verts.new((x + 0.06 * a, y + 0.06 * b, z)) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))] for z, y in ((1, 0), (0.55, -0.04), (0.1, 0), (0, 0))]
    for low, high in zip(rings, rings[1:]):
        for i in range(4):
            bm.faces.new((low[i], high[i], high[(i + 1) % 4], low[(i + 1) % 4]))
bm.to_mesh(me)
bm.free()
legs = bpy.data.objects.new("Legs", me)
scene.collection.objects.link(legs)
for v in me.vertices:
    side = "L" if v.co.x > 0 else "R"
    name = "Thigh" if v.co.z > 0.7 else "Shin" if v.co.z > 0.05 else "Foot"
    (legs.vertex_groups.get(f"{name}.{side}") or legs.vertex_groups.new(name=f"{name}.{side}")).add([v.index], 1, "REPLACE")
legs.modifiers.new("Armature", "ARMATURE").object = rig
legs.parent = rig

scene.frame_start, scene.frame_end = 1, 25
for frame in 1, 5, 9:
    scene.frame_set(frame)
    print(frame, [round(rig.pose.bones[f"Shin.{s}"].tail.z, 2) for s in "LR"])
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-125.glb")
