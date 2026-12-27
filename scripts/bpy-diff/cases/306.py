# What drivers move in a glTF file: objects without keys of their own, shape keys that a bone leads, and a material
import bpy
import math

bpy.ops.wm.read_factory_settings()
scene = bpy.context.scene
scene.frame_start, scene.frame_end = 0, 20
cube = bpy.data.objects["Cube"]
cube.location.x = 0
cube.keyframe_insert("location", frame=0)
cube.location.x = 4
cube.keyframe_insert("location", frame=20)


def drive(of, path, index, expression, id_type, of_id, at):
    d = of.driver_add(path, index).driver
    d.expression = expression
    v = d.variables.new()
    v.targets[0].id_type = id_type
    v.targets[0].id = of_id
    v.targets[0].data_path = at
    return d


# Led by an object that has keys
wheel = bpy.data.objects.new("Wheel", None)
scene.collection.objects.link(wheel)
drive(wheel, "rotation_euler", 1, "var / 0.5", "OBJECT", cube, "location.x")
# With keys of its own beside
half = bpy.data.objects.new("Half", None)
scene.collection.objects.link(half)
for f, z in ((0, 0), (20, 3)):
    half.location.z = z
    half.keyframe_insert("location", index=2, frame=f)
drive(half, "location", 0, "var * 2", "OBJECT", cube, "location.x")

# A bone that turns, and shape keys of what hangs on it that follow
arm = bpy.data.objects.new("Rig", bpy.data.armatures.new("Rig"))
scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
for name, x in (("Upper", 0), ("Lower", 1)):
    b = arm.data.edit_bones.new(name)
    b.head, b.tail = (x, 0, 0), (x + 1, 0, 0)
arm.data.edit_bones["Lower"].parent = arm.data.edit_bones["Upper"]
bpy.ops.object.mode_set(mode="OBJECT")
bone = arm.pose.bones["Lower"]
bone.rotation_mode = "XYZ"
for f, a in ((0, 0), (20, math.pi / 2)):
    bone.rotation_euler.x = a
    bone.keyframe_insert("rotation_euler", frame=f)


def plate(name, parent, skinned):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(0, 0, 0), (2, 0, 0), (2, 1, 0), (0, 1, 0)], [], [(0, 1, 2, 3)])
    o = bpy.data.objects.new(name, me)
    scene.collection.objects.link(o)
    o.shape_key_add(name="Basis")
    for n in ("Bulge", "Still"):
        o.shape_key_add(name=n).data[2].co.z = 1
    o.parent = parent
    if skinned:
        o.modifiers.new("Armature", "ARMATURE").object = arm
        o.vertex_groups.new(name="Lower").add([1, 2], 1, "REPLACE")
        o.vertex_groups.new(name="Upper").add([0, 3], 1, "REPLACE")
    return o


for o in (plate("Skin", arm, True), plate("Hung", arm, False), plate("Loose", None, False)):
    key = o.data.shape_keys.key_blocks["Bulge"]
    drive(key, "value", -1, "var * 2 / pi", "OBJECT", arm, 'pose.bones["Lower"].rotation_euler[0]')

# By something else than the rig, further down, moved by the rig without hanging on it, on a bone, and with keys beside
other = plate("Other", arm, False)
drive(other.data.shape_keys.key_blocks["Bulge"], "value", -1, "var / 4", "OBJECT", cube, "location.x")
grand = plate("Grand", bpy.data.objects["Hung"], False)
apart = plate("Apart", None, True)
held = plate("Held", arm, False)
held.parent_type, held.parent_bone = "BONE", "Lower"
mixed = plate("Mixed", arm, False)
for f in (0, 10):
    mixed.data.shape_keys.key_blocks["Still"].value = f / 10
    mixed.data.shape_keys.key_blocks["Still"].keyframe_insert("value", frame=f)
for o in (grand, apart, held, mixed):
    drive(o.data.shape_keys.key_blocks["Bulge"], "value", -1, "var * 2 / pi", "OBJECT", arm, 'pose.bones["Lower"].rotation_euler[0]')

for mode in ("ACTIONS", "ACTIVE_ACTIONS", "SCENE", "NLA_TRACKS"):
    bpy.ops.export_scene.gltf(filepath=f"/tmp/bpy-diff-306-{mode.lower()}.glb", export_animation_mode=mode)
