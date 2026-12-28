# Pose mode by its toggle, and the bones selected in it, on one rig and on two
import bpy
O, P = bpy.ops.object, bpy.ops.pose
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def rig(name, x, bones):
    O.armature_add(enter_editmode=True, location=(x, 0, 0))
    o = bpy.context.object
    o.name = name
    last = o.data.edit_bones[0]
    for i in range(1, bones):
        b = o.data.edit_bones.new(f"Bone.{i:03}")
        b.head, b.tail, b.parent = last.tail, (0, 0, i + 1), last
        last = b
    return o


def tell(done=None):
    picked = bpy.context.selected_pose_bones
    out.append([
        done and sorted(done),
        bpy.context.mode,
        [[o.mode] + [p.select for p in o.pose.bones] for o in bpy.data.objects if o.type == "ARMATURE" and o.mode != "EDIT"],
        picked and sorted(p.name for p in picked),
    ])


one = rig("One", 0, 3)
tell(O.posemode_toggle())
for action in ("SELECT", "TOGGLE", "TOGGLE", "INVERT", "INVERT", "DESELECT"):
    tell(P.select_all(action=action))
one.pose.bones[1].select = True
tell()
tell(P.select_all(action="INVERT"))
tell(P.select_all())
one.pose.bones[2].select = True
# It is kept over the modes
tell(O.posemode_toggle())
tell(O.posemode_toggle())
O.mode_set(mode="EDIT")
tell(O.posemode_toggle())
O.posemode_toggle()

two = rig("Two", 3, 2)
O.mode_set(mode="OBJECT")
one.select_set(True)
tell(O.posemode_toggle())
for action in ("TOGGLE", "TOGGLE", "INVERT"):
    tell(P.select_all(action=action))
# What scripts do with it: pose what is selected
for p in bpy.context.selected_pose_bones:
    p.rotation_mode = "XYZ"
    p.rotation_euler.x = 0.4
one.pose.bones[0].select = False
for p in bpy.context.selected_pose_bones:
    p.scale = (1.5, 1, 1)
tell(O.posemode_toggle())

# What has no bones has no pose mode, and only leaves the mode it is in
bpy.ops.mesh.primitive_cube_add(location=(6, 0, 0))
tell(O.posemode_toggle())
O.mode_set(mode="EDIT")
tell(O.posemode_toggle())

for o in (one, two):
    for p in o.pose.bones:
        p.keyframe_insert("scale", frame=1)
bpy.context.scene["out"] = repr(out)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-217.glb", export_extras=True)
