# Armatures: bones made in edit mode, connected, parented, rolled, renamed and removed, and what they read afterwards,
# kept as custom properties of empties
import json
import math
import os

import bpy
from mathutils import Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")


def plain(v):
    if isinstance(v, (int, str, bool)) or v is None:
        return v
    if isinstance(v, float):
        return round(v, 3) + 0.0
    if hasattr(v, "name"):
        return v.name
    return [plain(x) for x in v]


def note(name, **values):
    e = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(e)
    for k, v in values.items():
        e[k] = json.dumps(plain(v))


arm = bpy.data.armatures.new("Skeleton")
rig = bpy.data.objects.new("Rig", arm)
bpy.context.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
bones = arm.edit_bones
root = bones.new("Root")
root.head, root.tail = (0, 0, 0), (0, 0, 1)
spine = bones.new("Spine")
spine.head, spine.tail = (5, 5, 5), (0, 0.3, 2)
spine.parent = root
before = tuple(spine.head)
spine.use_connect = True
arms = []
for side, x in (("L", 1), ("R", -1)):
    upper = bones.new(f"Arm.{side}")
    upper.head, upper.tail = (0.2 * x, 0, 1.8), (0.9 * x, 0.1, 1.5)
    upper.parent = spine
    lower = bones.new(f"Hand.{side}")
    lower.head, lower.tail = upper.tail, (1.4 * x, -0.1, 1.2)
    lower.parent, lower.use_connect = upper, True
    lower.roll = 0.4 * x
    arms.append((upper, lower))
twin = bones.new("Arm.L")
twin.head, twin.tail = (0, 0, 0), (0, -1, 0)
odd = bones.new("")
odd.head, odd.tail = (1, 1, 1), (1, 1, 0)
odd.parent = twin
odd.align_roll((1, 1, 0))
gone = bones.new("Gone")
gone.head, gone.tail = (0, 0, 2), (0, 0, 3)
gone.parent = spine
kept = bones.new("Kept")
kept.head, kept.tail = (0, 0, 3), (0.2, 0.2, 4)
kept.parent, kept.use_connect = gone, True
bones.remove(gone)
spine.tail = (0, 0.5, 2.2)
arms[0][1].head = (1, 0.2, 1.4)
twin.length = 2.5
kept.name = "Root"
moved = bones.new("Moved")
moved.tail = (0, 0, 1)
moved.transform(Matrix.Translation((1, 2, 3)) @ Matrix.Rotation(0.7, 4, "X") @ Matrix.Scale(2, 4))
laid = bones.new("Laid")
laid.tail = (0, 0, 0.5)
laid.matrix = Matrix.Translation((3, 0, 0)) @ Matrix.Rotation(1, 4, "Z") @ Matrix.Rotation(0.3, 4, "Y")
like = bones.new("Like")
like.tail = (0, 0, 3)
like.align_orientation(laid)
point = bones.new("Point")
point.head = point.tail = (2, 2, 2)
# A bone does not hang on one below it
root.parent = spine
note("Connect", before=before, after=spine.head, parent=root.parent, below=root.children_recursive, up=arms[1][1].parent_recursive)
for b in bones:
    note(f"Edit {b.name}", head=b.head, tail=b.tail, roll=b.roll, matrix=b.matrix, x=b.x_axis, z=b.z_axis, length=b.length, vector=b.vector, center=b.center, connect=b.use_connect, parent=b.parent, children=b.children, radius=[b.head_radius, b.tail_radius], base=b.basename)
bpy.ops.object.mode_set(mode="OBJECT")
note("Lists", bones=list(arm.bones), edit=len(bones), pose=list(rig.pose.bones), size=rig.dimensions, mode=[rig.mode, bpy.context.mode])
for b in arm.bones:
    note(f"Bone {b.name}", head=b.head, tail=b.tail, at=b.head_local, to=b.tail_local, matrix=b.matrix, local=b.matrix_local, length=b.length, connect=b.use_connect, parent=b.parent, children=b.children)

# Changed again: what is there comes back, one goes
bpy.ops.object.mode_set(mode="EDIT")
arm.edit_bones["Hand.R"].tail.z = 0.5
arm.edit_bones.remove(arm.edit_bones["Laid"])
bpy.ops.object.mode_set(mode="OBJECT")
arm.bones["Moved"].name = "Spine"
note("Again", names=[b.name for b in arm.bones], tail=arm.bones["Hand.R"].tail_local, missing=arm.bones.find("Laid"))

rig.location = (1, 0, 0.5)
rig.scale = (2, 2, 2)
rig.rotation_euler = (0, 0, 0.5)
bpy.ops.object.select_all(action="DESELECT")
rig.select_set(True)
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
bpy.ops.object.armature_add(radius=0.5, location=(0, 3, 0), rotation=(0, 0.4, 0))
second = bpy.context.object
held = bpy.data.objects.new("Held", None)
bpy.context.collection.objects.link(held)
held.parent, held.parent_type, held.parent_bone = second, "BONE", "Bone"
held.location = (0.1, 0.2, 0.3)
second.scale = (1.5, 1, 1)
bpy.ops.object.transform_apply()
note("Added", name=[second.name, second.data.name], bones=[b.name for b in second.data.bones], tail=second.data.bones[0].tail_local)
bpy.ops.export_scene.gltf(filepath=out + "61.glb", export_format="GLB", export_extras=True)
