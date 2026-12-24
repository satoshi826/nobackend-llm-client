# Constraints on objects and bones, one after another and in several spaces, written as they stand and as they move
import math

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def empty(name, at, turn=(0, 0, 0), parent=None):
    e = bpy.data.objects.new(name, None)
    scene.collection.objects.link(e)
    e.location, e.rotation_euler, e.parent = at, turn, parent
    return e


def follow(owner, kind, target=None, bone="", **settings):
    c = owner.constraints.new(kind)
    if target:
        c.target, c.subtarget = target, bone
    for k, v in settings.items():
        setattr(c, k, v)
    return c


sun = empty("Sun", (3, -2, 4), (0.2, 0.4, 0.1))
sun.keyframe_insert("location", frame=1)
sun.keyframe_insert("rotation_euler", frame=1)
sun.location, sun.rotation_euler = (-2, -3, 1), (0.5, -0.3, 1.2)
sun.keyframe_insert("location", frame=13)
sun.keyframe_insert("rotation_euler", frame=13)

follow(empty("Eye", (0, 1, 0)), "TRACK_TO", sun, track_axis="TRACK_NEGATIVE_Z", up_axis="UP_Y")
follow(empty("Flower", (1, 1, 0), (0.3, 0, 0)), "DAMPED_TRACK", sun, track_axis="TRACK_Y", influence=0.7)
follow(empty("Turret", (2, 1, 0)), "LOCKED_TRACK", sun, track_axis="TRACK_X", lock_axis="LOCK_Z")
follow(empty("Shadow", (0, 0, 1)), "COPY_LOCATION", sun, use_z=False, invert_x=True, use_offset=True)
follow(empty("Dial", (0, 2, 0), (0, 0, 0.5)), "COPY_ROTATION", sun, use_x=False, use_y=False, mix_mode="ADD")
follow(empty("Far", (0, 3, 0)), "COPY_TRANSFORMS", sun, mix_mode="BEFORE")
gate = empty("Gate", (0, 4, 0))
follow(gate, "COPY_LOCATION", sun)
follow(gate, "LIMIT_LOCATION", use_min_x=True, min_x=-1, use_max_z=True, max_z=2)
follow(gate, "LIMIT_ROTATION", use_limit_z=True, max_z=0.4)
kite = empty("Kite", (4, 4, 4))
follow(kite, "LIMIT_SCALE", use_max_x=True, max_x=0.5)
follow(kite, "TRACK_TO", sun)
follow(empty("Below", (0, 0, 1), parent=kite), "COPY_ROTATION", sun, target_space="LOCAL", owner_space="LOCAL")

data = bpy.data.armatures.new("Crane")
rig = bpy.data.objects.new("Crane", data)
scene.collection.objects.link(rig)
rig.location, rig.rotation_euler = (5, 0, 0), (0, 0, 0.6)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
parent = None
for i, tail in enumerate([(0, 0, 1), (0, 0.4, 2), (0, 1.2, 2.4), (0, 1.5, 1.8)]):
    b = data.edit_bones.new(f"B{i}")
    b.head, b.tail, b.parent = parent.tail if parent else (0, 0, 0), tail, parent
    parent = b
side = data.edit_bones.new("Side")
side.head, side.tail = (1, 0, 0), (1, 0, 1)
bpy.ops.object.mode_set(mode="OBJECT")
bones = rig.pose.bones
for b in bones:
    b.rotation_mode = "XYZ"
for frame, turn in (1, 0), (7, 0.8), (13, -0.4):
    bones["Side"].rotation_euler, bones["Side"].scale = (turn, 0.3 * turn, 0), (1, 1 + 0.2 * turn, 1)
    bones["Side"].keyframe_insert("rotation_euler", frame=frame)
    bones["Side"].keyframe_insert("scale", frame=frame)
follow(bones["B0"], "COPY_ROTATION", rig, "Side", target_space="LOCAL", owner_space="LOCAL", influence=0.5)
follow(bones["B1"], "DAMPED_TRACK", sun)
follow(bones["B2"], "LIMIT_ROTATION", owner_space="LOCAL", use_limit_x=True, min_x=-0.2, max_x=0.2)
follow(bones["B2"], "COPY_SCALE", rig, "Side", target_space="LOCAL", owner_space="LOCAL")
follow(bones["B3"], "STRETCH_TO", rig, "Side", head_tail=1)
follow(empty("Load", (0, 0, 0)), "COPY_TRANSFORMS", rig, "B3", head_tail=1)

scene.frame_start, scene.frame_end = 1, 13
scene.frame_set(4)
bpy.context.view_layer.update()
print([[round(x, 3) + 0.0 for x in o.matrix_world.translation] for o in bpy.data.objects])
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-124.glb", export_animation_mode="SCENE")
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-124-actions.glb")
