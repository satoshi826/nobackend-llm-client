# How NLA strips go over each other and how the action goes over them: the kinds of blending, influence, coming in and
# going out, running backwards, their own keys; each object's place, turn and size over time, as the height of a ribbon
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_end = 60
PATHS = {"location": 3, "scale": 3, "rotation_euler": 3, "rotation_quaternion": 4}


def action(name, frames, **moves):
    a = bpy.data.actions.new(name)
    slot = a.slots.new("OBJECT", "Of")
    bag = a.layers.new("Layer").strips.new(type="KEYFRAME").channelbag(slot, ensure=True)
    for path, rows in moves.items():
        for i in range(PATHS[path]):
            fc = bag.fcurves.new(path, index=i)
            for frame, row in zip(frames, rows):
                fc.keyframe_points.insert(frame, row[i]).interpolation = "LINEAR"
            fc.update()
    return a


low = action("Low", (1, 21), location=((1, 2, 3), (5, 0, 4)), scale=((1, 2, 0.5), (3, 1, 1.5)), rotation_euler=((0.2, 0, 1), (1, 0.5, -1)))
high = action("High", (1, 11), location=((2, -1, 1), (4, 3, 0.5)), scale=((2, 0.5, 1), (0.5, 1.5, 2)), rotation_euler=((0, 1, 0.5), (0.5, -1, 0)))
some = action("Some", (1, 11), location=((2, -1, 1), (4, 3, 0.5)))
turn = action("Turn", (1, 21), rotation_quaternion=((1, 0, 0, 0), (0.7071, 0.7071, 0, 0)), scale=((1, 2, 0.5), (3, 1, 1.5)))
swing = action("Swing", (1, 11), rotation_quaternion=((0.9239, 0, 0.3827, 0), (0.7071, 0, 0, -0.7071)), scale=((2, 0.5, 1), (0.5, 1.5, 2)))
made = []


def layered(name, strips, over=None, turns=False, **data):
    o = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(o)
    if turns:
        o.rotation_mode = "QUATERNION"
    d = o.animation_data_create()
    for i, (start, act, settings) in enumerate(strips):
        s = d.nla_tracks.new().strips.new(f"{name} {i}", start, act)
        s.action_slot = act.slots[0]
        for k, v in settings.items():
            if k == "part":
                s.use_animated_influence = True
                s.fcurves[0].keyframe_points[0].co.y = v
            elif k == "times":
                s.use_animated_time = True
                for frame, value in v:
                    s.strip_time = value
                    s.keyframe_insert("strip_time", frame=frame)
            elif k == "keys":
                s.use_animated_influence = True
                for frame, value in v:
                    s.influence = value
                    s.keyframe_insert("influence", frame=frame)
            else:
                setattr(s, k, v)
    if over:
        d.action = over
        d.action_slot = over.slots[0]
    for k, v in data.items():
        setattr(d, k, v)
    made.append(o)


base = (3, low, {})
for how in ("REPLACE", "COMBINE", "ADD", "SUBTRACT", "MULTIPLY"):
    layered(how, [base, (8, high, {"blend_type": how})])
    layered(f"{how} in part", [base, (8, high, {"blend_type": how, "part": 0.4})])
    layered(f"{how} alone", [(8, high, {"blend_type": how, "part": 0.4, "extrapolation": "NOTHING"})])
    layered(f"{how} turning", [(3, turn, {}), (8, swing, {"blend_type": how})], turns=True)
    layered(f"{how} turning in part", [(3, turn, {}), (8, swing, {"blend_type": how, "part": 0.4})], turns=True)
    layered(f"{how} over", [base], high, action_blend_type=how, action_influence=0.6)
layered("In and out", [base, (8, high, {"blend_in": 4, "blend_out": 3})])
layered("In and out, then nothing", [base, (8, high, {"blend_in": 4, "blend_out": 3, "extrapolation": "NOTHING"})])
layered("In and out forward", [base, (8, high, {"blend_in": 4, "blend_out": 3, "extrapolation": "HOLD_FORWARD", "influence": 0.5})])
layered("Backwards", [base, (8, high, {"use_reverse": True})])
layered("Backwards twice", [(8, high, {"use_reverse": True, "repeat": 2.5, "scale": 1.5})])
layered("Keyed", [base, (8, high, {"keys": ((8, 0), (13, 1), (18, 0.3))})])
layered("Timed", [base, (8, high, {"times": ((8, 11), (14, 3), (18, 7))})])
layered("Without a key", [base, (8, high, {"influence": 0.4, "use_animated_influence": True})])
layered("Said, not keyed", [base, (8, high, {"influence": 0.4})])
layered("Keyed, in and out", [base, (8, high, {"blend_in": 4, "blend_out": 3, "keys": ((8, 0.2), (13, 1), (18, 0.3))})])
layered("Three", [base, (6, high, {"blend_type": "ADD"}), (12, some, {"blend_type": "MULTIPLY", "influence": 0.5})])
layered("Without the strips", [base], high, use_nla=False)
layered("Until the end", [base], high, action_extrapolation="NOTHING")
layered("From the start", [base], high, action_extrapolation="HOLD_FORWARD")

frames = [f * 0.8 - 4 for f in range(50)]
rows = {o.name: [] for o in made}
for f in frames:
    scene.frame_set(int(f // 1), subframe=f % 1)
    for o in made:
        rows[o.name].append([*o.location, *o.scale, *(o.rotation_quaternion if o.rotation_mode == "QUATERNION" else o.rotation_euler)])
for name, values in rows.items():
    for k, what in enumerate(("X", "Y", "Z", "SX", "SY", "SZ", "A", "B", "C", "D")[: len(values[0])]):
        me = bpy.data.meshes.new(f"{name} {what}")
        me.from_pydata([(f * 0.1, v[k], z) for f, v in zip(frames, values) for z in (0, 1)], [], [(i, i + 1, i + 3, i + 2) for i in range(0, len(values) * 2 - 2, 2)])
        bpy.context.collection.objects.link(bpy.data.objects.new(me.name, me))
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-192.glb", export_animations=False)
