# Poses: bones turned in each way, keyed, set by a matrix, things that hang on them, several actions and the
# exporter's ways to write them
import json
import math
import os

import bpy
from mathutils import Matrix, Quaternion

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
scene = bpy.context.scene
scene.frame_end = 20


def rig(name, location=(0, 0, 0)):
    ob = bpy.data.objects.new(name, bpy.data.armatures.new(name))
    bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode="EDIT")
    for bone, head, tail, parent, connect in (("Low", (0, 0, 0), (0, 0, 1), None, False), ("Up", (0, 0, 1), (0, 0.2, 2), "Low", True), ("Arm", (0.2, 0, 1.5), (1.2, 0, 1.4), "Up", False), ("Hand", (1.2, 0, 1.4), (1.5, 0.1, 1.4), "Arm", True)):
        b = ob.data.edit_bones.new(bone)
        b.head, b.tail = head, tail
        if parent:
            b.parent = ob.data.edit_bones[parent]
            b.use_connect = connect
    bpy.ops.object.mode_set(mode="OBJECT")
    ob.location = location
    return ob


def numbers(v):
    return json.dumps([round(x, 3) + 0.0 for x in (v if not isinstance(v, Matrix) else [c for r in v for c in r])])


one = rig("One", (1, 0, 0.5))
one.rotation_euler.z = 0.4
one.scale = (1.5, 1.5, 1.5)
bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.2, depth=2, location=(1, 0, 1.6))
body = bpy.context.object
body.name = "Body"
one.select_set(True)
bpy.context.view_layer.objects.active = one
bpy.ops.object.parent_set(type="ARMATURE_AUTO")
bones = one.pose.bones
bones["Low"].rotation_mode = "XYZ"
bones["Low"].rotation_euler = (0.2, 0.3, 0)
bones["Up"].rotation_quaternion = Quaternion((0, 0, 1), 0.5)
bones["Up"].location = (1, 1, 1)
bones["Arm"].rotation_mode = "AXIS_ANGLE"
bones["Arm"].rotation_axis_angle = (0.6, 0, 1, 1)
bones["Arm"].location = (0, 0.2, 0)
bones["Arm"].scale = (1, 1.3, 1)
bpy.context.view_layer.update()
bones["Hand"].matrix = Matrix.Translation((1, 1, 1)) @ Matrix.Rotation(0.5, 4, "X")
bpy.context.view_layer.update()

# Things on bones: placed from the bone's end
for name, bone, inverse in (("Ring", "Hand", False), ("Cap", "Up", True)):
    bpy.ops.mesh.primitive_cube_add(size=0.2)
    cube = bpy.context.object
    cube.name = name
    cube.parent = one
    cube.parent_type = "BONE"
    cube.parent_bone = bone
    cube.location = (0.1, 0.2, 0.3)
    if inverse:
        cube.matrix_parent_inverse = (one.matrix_world @ bones[bone].matrix @ Matrix.Translation((0, bones[bone].length, 0))).inverted()
kid = bpy.data.objects.new("Kid", None)
bpy.context.collection.objects.link(kid)
kid.parent = bpy.data.objects["Ring"]
kid.location = (0, 0, 1)
bpy.context.view_layer.update()
for b in bones:
    e = bpy.data.objects.new(f"Pose {b.name}", None)
    bpy.context.collection.objects.link(e)
    e["matrix"], e["basis"], e["channel"], e["ends"], e["mode"] = numbers(b.matrix), numbers(b.matrix_basis), numbers(b.matrix_channel), numbers([*b.head, *b.tail]), b.rotation_mode
e["ring"] = numbers(bpy.data.objects["Ring"].matrix_world)
e["parent"] = [bpy.data.objects["Ring"].parent_type, bpy.data.objects["Ring"].parent_bone]
bpy.ops.export_scene.gltf(filepath=out + "63-rest.glb", export_format="GLB", export_extras=True)
bpy.ops.export_scene.gltf(filepath=out + "63-posed.glb", export_format="GLB", export_rest_position_armature=False)

# One action: what is not keyed stays as it is posed
low = bones["Low"]
for frame, angle in ((1, 0), (6, 0.8), (12, -0.3)):
    low.rotation_euler = (angle, 0, angle / 2)
    low.keyframe_insert("rotation_euler", frame=frame)
    bones["Arm"].location.x = angle
    bones["Arm"].keyframe_insert(data_path="location", index=0, frame=frame)
one.keyframe_insert('pose.bones["Up"].rotation_quaternion', frame=1)
bones["Up"].rotation_quaternion = (1, 0, 0, 0)
bones["Up"].keyframe_insert("rotation_quaternion", frame=12)
one.location.x = 2
one.keyframe_insert("location", frame=4)
e["action"] = [one.animation_data.action.name, *sorted({c.data_path for c in one.animation_data.action.layers[0].strips[0].channelbags[0].fcurves})]
bpy.ops.export_scene.gltf(filepath=out + "63-action.glb", export_format="GLB", export_extras=True)
bpy.ops.export_scene.gltf(filepath=out + "63-scene.glb", export_format="GLB", export_animation_mode="SCENE")
scene.frame_set(5)
bpy.ops.export_scene.gltf(filepath=out + "63-now.glb", export_format="GLB", export_current_frame=True, export_frame_step=3)

# A second action for the same armature: both go out
one.animation_data.action = bpy.data.actions.new("Wave")
for frame in (0, 8, 16):
    bones["Hand"].rotation_mode = "XYZ"
    bones["Hand"].rotation_euler = (0, 0, 0.5 if frame == 8 else 0)
    bones["Hand"].keyframe_insert("rotation_euler", frame=frame)
bpy.ops.export_scene.gltf(filepath=out + "63-both.glb", export_format="GLB")
# With another armature only the one each runs, and a bone's new name goes on in its keys
one.data.bones["Hand"].name = "Fist"
# Blender's exporter leaves the bones at rest when it wrote several actions
for b in bones:
    b.location, b.scale, b.rotation_euler, b.rotation_quaternion = (0, 0, 0), (1, 1, 1), (0, 0, 0), (1, 0, 0, 0)
    b.rotation_axis_angle = (0, 0, 1, 0)
two = rig("Two", (-2, 0, 0))
two.pose.bones["Up"].rotation_mode = "ZYX"
for frame, z in ((2, 0), (9, 1)):
    two.pose.bones["Up"].rotation_euler.z = z
    two.pose.bones["Up"].keyframe_insert("rotation_euler", frame=frame)
bpy.ops.export_scene.gltf(filepath=out + "63-two.glb", export_format="GLB")
bpy.ops.export_scene.gltf(filepath=out + "63-merged.glb", export_format="GLB", export_animation_mode="ACTIVE_ACTIONS")
