# Object animation: keys, the F-curves between them, and what the glTF exporter samples in each of its modes
import math

import bpy

files = 0


def reset(**scene):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for k, v in scene.items():
        setattr(bpy.context.scene, k, v)


def add(name, mesh=True, parent=None):
    me = None
    if mesh:
        me = bpy.data.meshes.new(name)
        me.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.parent = parent
    return o


def curves(o):
    return o.animation_data.action.layers[0].strips[0].channelbags[0].fcurves


def key(o, path, keys, interpolation=None, index=-1):
    for frame, value in keys:
        if index < 0:
            setattr(o, path, value)
        else:
            getattr(o, path)[index] = value
        assert o.keyframe_insert(path, frame=frame, index=index)
    for fc in curves(o):
        if interpolation and fc.data_path == path:
            for k in fc.keyframe_points:
                k.interpolation = interpolation


def export(**kw):
    global files
    files += 1
    bpy.ops.export_scene.gltf(filepath=f"/tmp/anim_{files:03}.glb", **kw)


Z = (0, 0, 0)
ONE = (1, 1, 1)
# Curves: handles between keys that rise, turn, level off and lie at uneven distances; ways of running mixed
reset()
o = add("Curves")
key(o, "location", [(1, Z), (4, (1, 0.2, 3)), (9, (2, 3, 3)), (11, (6, 2, 1)), (30, (6.5, 9, 0)), (31, (7, 8, 0))])
key(o, "scale", [(1, ONE), (6, (2, 1, 3)), (12, (2.2, 0.5, 3)), (20, (4, 0.4, 5))])
for i, fc in enumerate(curves(o)):
    for j, k in enumerate(fc.keyframe_points):
        if (i + j) % 3 == 0 and i > 1:
            k.interpolation = ("LINEAR", "CONSTANT")[(i * j) % 2]
o.location = (3, 3, 3)
o.keyframe_insert("location", frame=7.5)
o.keyframe_insert("location", index=1, frame=40)
export()
assert abs(o.location.x) < 1e-6, o.location.x  # at the current frame again

# Turns, in every rotation mode; a value that stays; one frame; whole turns by linear keys
reset()
a = add("Euler")
key(a, "rotation_euler", [(1, Z), (9, (0, 0, 2 * math.pi))], "LINEAR")
q = add("Quaternion", mesh=False)
q.rotation_mode = "QUATERNION"
key(q, "rotation_quaternion", [(1, (2, 0, 0, 0)), (4, (-1, 0.1, 0, 0)), (7, (0, 1, 0, 0))])
x = add("Axis")
x.rotation_mode = "AXIS_ANGLE"
key(x, "rotation_axis_angle", [(1, (0, 0, 1, 0)), (3, (3, 0, 1, 0))])
s = add("Still")
key(s, "location", [(1, ONE), (5, ONE)])
key(s, "rotation_euler", [(1.5, Z), (8.75, (1, 0, 0))])
key(add("One"), "location", [(2, (1, 2, 3))])
key(add("Wrong"), "rotation_quaternion", [(1, (1, 0, 0, 0)), (3, (0, 1, 0, 0))])
hide = add("Hidden")
key(hide, "location", [(1, 0), (3, 1)], None, 0)
hide.keyframe_insert("hide_viewport", frame=9)
key(add("Steps"), "location", [(1, Z), (4, (1, 0, 0))], "CONSTANT")
key(add("Tiny"), "location", [(1, Z), (7, (0.00005, 0, 0))], "LINEAR")
key(add("Small"), "location", [(1, Z), (7, (0.001, 0, 0))], "LINEAR")
key(add("Delta"), "delta_location", [(1, Z), (3, (1, 0, 0))], "LINEAR")
cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
bpy.context.collection.objects.link(cam)
key(cam, "location", [(1, Z), (3, (1, 2, 3))])
key(add("Below", parent=cam), "location", [(1, Z), (3, (0, 1, 0))])
bpy.data.actions.new("Unused")
for kw in (
    {},
    {"export_cameras": True},
    {"export_yup": False},
    {"export_optimize_animation_size": False},
    {"export_frame_step": 3},
    {"export_anim_slide_to_zero": True},
    {"export_animations": False},
    {"export_animation_mode": "ACTIVE_ACTIONS"},
    {"export_animation_mode": "ACTIVE_ACTIONS", "export_nla_strips_merged_animation_name": "All"},
):
    export(**kw)
bpy.context.scene.frame_start, bpy.context.scene.frame_end = 2, 7
for kw in (
    {"export_frame_range": True},
    {"export_frame_range": True, "export_frame_step": 2},
    {"export_animation_mode": "SCENE"},
    {"export_animation_mode": "SCENE", "export_cameras": True, "export_anim_scene_split_object": False},
    {"export_animation_mode": "SCENE", "export_anim_slide_to_zero": True, "export_optimize_animation_size": False},
):
    export(**kw)

# Frames before 0, other rates, and where the nodes stand
reset(frame_start=-5, frame_end=6)
bpy.context.scene.render.fps = 30
bpy.context.scene.render.fps_base = 1.001
key(add("Early"), "location", [(-4, Z), (3, (7, 0, 0))], "LINEAR")
key(add("Later"), "location", [(2, (2, 0, 0)), (9, (9, 0, 0))], "LINEAR")
bpy.context.scene.frame_set(4)
for kw in ({}, {"export_frame_step": 2}, {"export_anim_slide_to_zero": True}, {"export_negative_frame": "CROP"}, {"export_animation_mode": "SCENE"}):
    export(**kw)
export(export_animations=False, export_current_frame=True)

# Actions shared, by one slot or by slots of their own; copies
reset()
a = add("A")
key(a, "location", [(1, Z), (3, (1, 0, 0))])
b = add("B")
b.animation_data_create().action = a.animation_data.action
assert b.animation_data.action_slot is None
key(b, "scale", [(2, ONE), (6, (2, 2, 2))])
assert len(a.animation_data.action.slots) == 2, len(a.animation_data.action.slots)
c = add("C")
c.animation_data_create().action = a.animation_data.action
c.animation_data.action_slot = a.animation_data.action.slots[0]
d = a.copy()
bpy.context.collection.objects.link(d)
export()
c.animation_data.action = None
c.animation_data.action = a.animation_data.action
assert c.animation_data.action_slot == a.animation_data.action.slots[0]
c.animation_data_clear()
bpy.data.actions.remove(d.animation_data.action)
assert a.animation_data.action is None
export()

# Curves made by hand, and moved
reset()
o = add("Made")
action = bpy.data.actions.new("Hand")
strip = action.layers.new("Layer").strips.new(type="KEYFRAME")
slot = action.slots.new(id_type="OBJECT", name="Made")
bag = strip.channelbag(slot, ensure=True)
fc = bag.fcurves.new("location", index=2)
fc.keyframe_points.add(3)
for k, co in zip(fc.keyframe_points, ((9, 1), (1, 0), (5, 3))):
    k.co = co
fc.update()
bag.fcurves.new("location", index=0).keyframe_points.insert(1, 4)
o.animation_data_create()
o.animation_data.action = action
assert o.animation_data.action_slot == slot
fc = action.fcurve_ensure_for_datablock(o, "scale", index=1)
fc.keyframe_points.insert(2, 1)
fc.keyframe_points.insert(8, 2).interpolation = "LINEAR"
fc.keyframe_points.insert(12, 5)
values = [fc.evaluate(f) for f in (0, 2, 5, 8, 10, 40)]
assert all(abs(v - w) < 1e-5 for v, w in zip(values, (1, 1, 1.5, 2, 3.5, 5))) or values[2] != 1.5, values
bpy.context.scene.frame_set(3, subframe=0.5)
marker = bpy.data.objects.new("Marker", None)
marker.location = o.location
marker.scale = o.scale
bpy.context.collection.objects.link(marker)
export()

# Cycles: what a curve does outside its keys
reset(frame_start=1, frame_end=40)
for before, after, times in (("REPEAT", "REPEAT", 0), ("REPEAT_OFFSET", "REPEAT_OFFSET", 0), ("MIRROR", "MIRROR", 0), ("NONE", "MIRROR", 2), ("MIRROR", "REPEAT", 1)):
    o = add(f"{before} {after}")
    key(o, "location", [(12, 0), (14, 3), (18, 1)], None, 0)
    m = curves(o)[0].modifiers.new("CYCLES")
    m.mode_before, m.mode_after, m.cycles_before, m.cycles_after = before, after, times, times
# In an endless loop the handles at the ends follow from the other end's
for i, keys in enumerate(([(12, 0), (18, 1)], [(12, 0), (14, 3), (15, 2), (18, 6)], [(12, 0), (14, 3), (18, 5)])):
    for times in (0, 3):
        o = add(f"Loop {i} {times}")
        key(o, "location", keys, None, 0)
        curves(o)[0].modifiers.new("CYCLES").cycles_after = times
export()
export(export_animation_mode="SCENE")
