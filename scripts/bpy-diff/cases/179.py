# Action constraint: controls whose place picks a frame of an action, for a skinned tentacle's bones and for objects, each
# way of mixing, a rotation or a size read as the channel, eval_time without a target, and a control moved by keys
import math

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_end = 20


def link(o):
    scene.collection.objects.link(o)
    return o


def cube(name, loc, size=0.5, rot=(0, 0, 0), scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_cube_add(size=size, location=loc, rotation=rot, scale=scale)
    o = bpy.context.object
    o.name = name
    return o


def empty(name, loc=(0, 0, 0)):
    o = link(bpy.data.objects.new(name, None))
    o.location = loc
    return o


# The control, out of the picture, and what moves with it
lever = empty("lever", (0, -4, 0))
lever.keyframe_insert("location", frame=1)
lever.location = (2, -4, 0)
lever.keyframe_insert("location", frame=20)

arm = bpy.data.armatures.new("arm")
rig = link(bpy.data.objects.new("rig", arm))
rig.location, rig.rotation_euler = (1, 1, 0), (0, 0, 0.5)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
parent = None
for i in range(4):
    bone = arm.edit_bones.new(f"seg{i}")
    bone.head, bone.tail = (0, 0, i), (0, 0, i + 1)
    bone.parent = parent
    bone.use_connect = i > 0
    parent = bone
bpy.ops.object.mode_set(mode="OBJECT")

bpy.ops.mesh.primitive_cylinder_add(vertices=10, radius=0.3, depth=4, end_fill_type="NOTHING", location=(0, 0, 2))
skin = bpy.context.object
skin.name = "skin"
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.subdivide(number_cuts=7)
bpy.ops.object.mode_set(mode="OBJECT")
bpy.ops.object.transform_apply(location=True)
for i in range(4):
    group = skin.vertex_groups.new(name=f"seg{i}")
    for v in skin.data.vertices:
        w = max(0.0, 1 - abs(v.co.z - i - 0.5))
        if w > 0:
            group.add([v.index], w, "REPLACE")
skin.parent = rig
skin.modifiers.new("Armature", "ARMATURE").object = rig

# The curl each bone runs, keyed on the bones and then taken off the rig
for i in range(4):
    pose = rig.pose.bones[f"seg{i}"]
    pose.rotation_mode = "XYZ"
    pose.keyframe_insert("rotation_euler", frame=1)
    pose.keyframe_insert("scale", frame=1)
    pose.rotation_euler = (math.radians(20 + 8 * i), 0, math.radians(10))
    pose.scale = (1 - 0.1 * i, 1, 1 - 0.1 * i)
    pose.keyframe_insert("rotation_euler", frame=11)
    pose.keyframe_insert("scale", frame=11)
    pose.rotation_euler, pose.scale = (0, 0, 0), (1, 1, 1)
curl = rig.animation_data.action
curl.name = "curl"
rig.animation_data_clear()
# Renamed so that the curl, which only the constraints run, is not taken for an animation of the rig's own
rig.name = "body"
for i in range(4):
    k = rig.pose.bones[f"seg{i}"].constraints.new("ACTION")
    k.target, k.action = lever, curl
    k.transform_channel, k.min, k.max = "LOCATION_X", 0, 2
    k.frame_start, k.frame_end = 1, 11

# A shape of movement for objects: a slide, a turn and a swelling
model = empty("model")
model.keyframe_insert("location", frame=1)
model.keyframe_insert("rotation_euler", frame=1)
model.keyframe_insert("scale", frame=1)
model.location, model.rotation_euler, model.scale = (1, 2, 3), (0.5, 0.3, 1.2), (2, 1.5, 0.5)
model.keyframe_insert("location", frame=9)
model.keyframe_insert("rotation_euler", frame=9)
model.keyframe_insert("scale", frame=9)
move = model.animation_data.action
bpy.data.objects.remove(model)

wheel = empty("wheel", (0, -6, 0))
wheel.rotation_euler = (0, math.radians(30), 0)
balloon = empty("balloon", (0, -7, 0))
balloon.scale = (1.5, 2, 2.5)


def driven(name, i, mix, target, channel, low, high, **settings):
    o = cube(name, (4 + 3 * i, 0, 0), rot=(0.2, 0.1, 0.4), scale=(1, 1.5, 1))
    k = o.constraints.new("ACTION")
    k.target, k.action, k.mix_mode = target, move, mix
    k.transform_channel, k.min, k.max = channel, low, high
    k.frame_start, k.frame_end = 1, 9
    for key, value in settings.items():
        setattr(k, key, value)
    return o


for i, mix in enumerate(["REPLACE", "BEFORE_FULL", "BEFORE", "BEFORE_SPLIT", "AFTER_FULL", "AFTER", "AFTER_SPLIT"]):
    driven(f"turn{i}", i, mix, wheel, "ROTATION_Y", 0, 90)
    driven(f"size{i}", i, mix, balloon, "SCALE_Z", 1, 4, influence=0.6).location.y = 4
driven("world", 7, "REPLACE", wheel, "ROTATION_Y", 0, 60, owner_space="WORLD")
driven("back", 8, "AFTER", lever, "LOCATION_X", 2, 0, frame_start=9, frame_end=1)
driven("told", 9, "AFTER", None, "LOCATION_X", 0, 1, use_eval_time=True, eval_time=0.3)
scene.frame_set(8)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-179.glb", export_apply=True, export_extras=True)
