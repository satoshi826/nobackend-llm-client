# bpy_extras.anim_utils: the F-curves of an object's action, found and made
import json
import os

import bpy
from bpy_extras import anim_utils

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.frame_end = 40
bpy.ops.mesh.primitive_cube_add()
a = bpy.context.object
none = anim_utils.animdata_get_channelbag_for_assigned_slot(a.animation_data)
for frame, x in ((1, 0), (20, 2), (40, 0)):
    a.location.x = x
    a.keyframe_insert("location", frame=frame)
anim = a.animation_data
bag = anim_utils.action_get_channelbag_for_slot(anim.action, anim.action_slot)
for fc in bag.fcurves:
    for k in fc.keyframe_points:
        k.interpolation = "LINEAR"

bpy.ops.mesh.primitive_cube_add(location=(0, 4, 0))
b = bpy.context.object
action = bpy.data.actions.new("Turn")
slot = action.slots.new("OBJECT", "Cube.001")
before = anim_utils.action_get_channelbag_for_slot(action, slot)
made = anim_utils.action_ensure_channelbag_for_slot(action, slot)
curve = made.fcurves.new("rotation_euler", index=2)
curve.keyframe_points.insert(1, 0)
curve.keyframe_points.insert(40, 3)
b.animation_data_create().action = action
b.animation_data.action_slot = anim_utils.action_get_first_suitable_slot(action, "OBJECT")


def failure(f):
    try:
        return str(f())
    except Exception as e:
        return f"{type(e).__name__}: {str(e).strip()}"


a["found"] = json.dumps([
    none is None, len(bag.fcurves), before is None, len(anim_utils.animdata_get_channelbag_for_assigned_slot(b.animation_data).fcurves),
    [x.name for x in action.layers], len(action.layers[0].strips), made == anim_utils.action_ensure_channelbag_for_slot(action, slot),
    anim_utils.action_get_channelbag_for_slot(None, slot) is None, anim_utils.action_get_channelbag_for_slot(action, None) is None,
    anim_utils.action_get_first_suitable_slot(action, "CAMERA") is None, failure(lambda: anim_utils.action_ensure_channelbag_for_slot(action, None)),
])
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "68.glb", export_format="GLB", export_extras=True)
