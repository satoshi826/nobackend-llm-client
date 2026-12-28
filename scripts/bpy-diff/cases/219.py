# nla.bake: what constraints, parents, drivers, IK and NLA tracks make of objects and bones, as keys of their own
import bpy, math
O, P = bpy.ops.object, bpy.ops.pose
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
D = bpy.data


def curves(o):
    ad = o.animation_data
    if not (ad and ad.action):
        return None
    bag = ad.action.layers[0].strips[0].channelbag(ad.action_slot)
    return [ad.action.name, [
        [c.data_path, c.array_index, [[k.co.x, round(k.co.y, 3) + 0.0, k.interpolation] for k in c.keyframe_points]] for c in bag.fcurves
    ]]


def bake(who, **options):
    O.select_all(action="DESELECT") if bpy.context.mode == "OBJECT" else None
    for o in who:
        o.select_set(True)
    done = sorted(bpy.ops.nla.bake(**{"frame_start": 1, "frame_end": 9, "step": 4, **options}))
    out.append([options.get("bake_types") and sorted(options["bake_types"]), done, [[o.name, curves(o)] for o in who]])
    for o in who:
        bpy.context.view_layer.update()
        out.append([
            [c.name for c in o.constraints], o.parent and o.parent.name,
            [[round(x, 3) + 0.0 for x in v] for v in (o.location, o.rotation_euler, o.rotation_quaternion, o.scale, o.matrix_world.translation)],
        ])


def cube(name, x, size=0.5):
    bpy.ops.mesh.primitive_cube_add(size=size, location=(x, 0, 0))
    o = bpy.context.object
    o.name = o.data.name = name
    return o


# What the others follow: it goes along, and turns more than once about
O.empty_add()
goal = bpy.context.object
goal.name = "Goal"
for frame, loc, z in ((1, (0, 0, 1), 0), (9, (4, 2, 0), 9)):
    goal.location, goal.rotation_euler = loc, (0.3, 0.2, z)
    goal.keyframe_insert("location", frame=frame)
    goal.keyframe_insert("rotation_euler", frame=frame)

only = {"OBJECT"}
bpy.context.scene.frame_set(3)
for x, mode in enumerate(("XYZ", "QUATERNION", "AXIS_ANGLE", "ZXY")):
    o = cube(mode, 3 * x)
    o.rotation_mode = mode
    o.constraints.new("COPY_ROTATION").target = goal
    c = o.constraints.new("COPY_LOCATION")
    c.target, c.use_offset, c.use_x = goal, True, False
    bake([o], bake_types=only, visual_keying=True, clear_constraints=x % 2 == 1, step=1)
    # Without it the constraints count for nothing
    if x == 0:
        bake([o], bake_types=only)
        O.select_all(action="DESELECT")

# Hanging on something: in its parent, or free of it
for x, options in enumerate(({}, {"visual_keying": True}, {"clear_parents": True}, {"clear_parents": True, "visual_keying": True})):
    o = cube(f"Child{x}", x)
    o.parent = goal
    o.location, o.rotation_euler.y = (0, 3, 0), 0.5
    o.delta_location.z = 0.5
    o.constraints.new("LIMIT_LOCATION").use_min_x = True
    bake([o], bake_types=only, channel_types={"LOCATION", "ROTATION"}, **options)

# Angles that go on past what a matrix tells
o = cube("Turns", 0)
for frame, v in ((1, (0, 1.2, 0)), (9, (3, 1.2, 3))):
    o.rotation_euler = v
    o.keyframe_insert("rotation_euler", frame=frame)
bake([o], bake_types=only, channel_types={"ROTATION"}, step=1)

# Into the action there is, beside its other keys
o = cube("Same", 0)
for frame, x in ((1, 1), (3, 2), (12, 5)):
    o.location.x = x
    o.keyframe_insert("location", frame=frame)
o.keyframe_insert("scale", frame=2)
bake([o], bake_types=only, channel_types={"LOCATION"}, use_current_action=True)

# From a driver, from a track, and custom properties, two at once
o = cube("Driven", 0)
o.driver_add("location", 2).driver.expression = "frame / 4"
o["heat"], o["count"], o["on"], o["word"] = 1.5, 3, True, "x"
p = cube("Track", 2)
for frame, y in ((1, 0), (9, 3)):
    p.location.y = p["heat"] = y / 2
    p.keyframe_insert("location", frame=frame)
    p.keyframe_insert('["heat"]', frame=frame)
ad = p.animation_data
ad.nla_tracks.new().strips.new("Strip", 1, ad.action)
ad.action = None
bake([o, p], bake_types=only)
o.driver_remove("location", 2)

# A rig that reaches, its bones baked
O.armature_add(enter_editmode=True, location=(0, 4, 0))
rig = bpy.context.object
rig.name = "Rig"
bones = rig.data.edit_bones
for name, tail in (("Mid", (0, 0.1, 2)), ("Tip", (0, 0, 3)), ("Side", (1, 0, 1))):
    b = bones.new(name)
    b.head, b.tail, b.parent = (0, 0, 1) if name == "Side" else bones[-1].tail, tail, bones[0] if name == "Side" else bones[-1]
O.mode_set(mode="POSE")
ik = rig.pose.bones["Tip"].constraints.new("COPY_LOCATION")
ik.target = goal
rig.pose.bones["Mid"].constraints.new("COPY_ROTATION").target = goal
side = rig.pose.bones["Side"]
side.rotation_mode = "XYZ"
side.constraints.new("DAMPED_TRACK").target = goal
rig.pose.bones["Bone"].rotation_quaternion = (0.9, 0.1, 0, 0)
out.append(sorted(bpy.ops.nla.bake(frame_end=3)))
rig.pose.bones["Mid"].select = side.select = True
bake([rig], visual_keying=True)
out.append([len(p.constraints) for p in rig.pose.bones])
P.select_all(action="SELECT")
bake([rig], visual_keying=True, clear_constraints=True, bake_types={"POSE", "OBJECT"})
out.append([len(p.constraints) for p in rig.pose.bones])
out.append([[round(x, 3) + 0.0 for x in p.rotation_quaternion] for p in rig.pose.bones])
O.mode_set(mode="OBJECT")
bake([rig], only_selected=False, channel_types={"SCALE"})
bake([rig], only_selected=True)
bake([rig, goal], only_selected=False, channel_types={"SCALE"}, bake_types={"POSE", "OBJECT"})

out.append([bpy.context.scene.frame_current, [a.name for a in D.actions]])
bpy.context.scene["out"] = repr(out)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-219.glb", export_extras=True)
