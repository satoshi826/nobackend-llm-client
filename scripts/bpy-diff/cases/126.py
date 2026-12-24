# A hand that takes a ball and lets go of it: influence keyed on Child Of and on Copy Location
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
data = bpy.data.armatures.new("Arm")
arm = bpy.data.objects.new("Arm", data)
scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
upper = data.edit_bones.new("Upper")
upper.head, upper.tail = (0, 0, 0), (0, 0, 1)
hand = data.edit_bones.new("Hand")
hand.head, hand.tail, hand.parent = (0, 0, 1), (0, 0.5, 1.3), upper
bpy.ops.object.mode_set(mode="OBJECT")
bones = arm.pose.bones
bones["Upper"].rotation_mode = "XYZ"
for frame, turn in (1, 0), (11, 0.9), (21, -0.6):
    bones["Upper"].rotation_euler = (turn, 0, 0.5 * turn)
    bones["Upper"].keyframe_insert("rotation_euler", frame=frame)

bpy.ops.mesh.primitive_cube_add(size=0.3, location=(0.2, 0.6, 1.5))
ball = bpy.context.object
ball.name = "Ball"
hold = ball.constraints.new("CHILD_OF")
hold.target, hold.subtarget = arm, "Hand"
scene.frame_set(6)
hold.inverse_matrix = (arm.matrix_world @ bones["Hand"].matrix).inverted()
for frame, much in (5, 0), (6, 1), (16, 1), (17, 0):
    hold.influence = much
    hold.keyframe_insert("influence", frame=frame)

bpy.ops.mesh.primitive_cube_add(size=0.1, location=(1, 0, 0))
tag = bpy.context.object
tag.name = "Tag"
near = tag.constraints.new("COPY_LOCATION")
near.target = ball
near.influence = 0.25
tag.keyframe_insert('constraints["Copy Location"].influence', frame=1)
near.influence = 1
tag.keyframe_insert('constraints["Copy Location"].influence', frame=21)

nod = bones["Hand"].constraints.new("COPY_ROTATION")
sign = bpy.data.objects.new("Sign", None)
scene.collection.objects.link(sign)
sign.rotation_euler = (0.3, -0.5, 0.8)
nod.target = sign
nod.influence = 0
nod.keyframe_insert("influence", frame=1)
nod.influence = 0.6
nod.keyframe_insert("influence", frame=21)

scene.frame_start, scene.frame_end = 1, 21
scene.frame_set(1)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-126.glb")
