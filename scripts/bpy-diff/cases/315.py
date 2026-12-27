# Bones that take less than all from their parents, limbs that IK stretches, and what hangs on the end of a bone
import bpy

place = 0


def rig(name, **settings):
    global place
    a = bpy.data.armatures.new(name)
    o = bpy.data.objects.new(name, a)
    bpy.context.collection.objects.link(o)
    o.location = (place % 8 * 3, place // 8 * 4, 0)
    place += 1
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode="EDIT")
    above = None
    for n, head, tail, roll in (("top", (0, 0, -1), (0, 0.1, 0), 0.2), ("mid", (0, 0, 0), (0.2, 0, 1), 0.3), ("low", (0.3, 0.1, 1.2), (0.5, 0.8, 1.6), 0.7), ("end", (0.5, 0.8, 1.6), (0.5, 1.8, 1.6), 0)):
        b = a.edit_bones.new(n)
        b.head, b.tail, b.roll, b.parent = head, tail, roll, above
        above = b
        if n == "low":
            for k, v in settings.items():
                setattr(b, k, v)
    bpy.ops.object.mode_set(mode="OBJECT")
    for n, r, l, s in (("top", (0.1, 0.3, -0.2), (0, 0, 0), (1.3, 0.7, 1.9)), ("mid", (0.5, 0.2, 0.7), (0.3, 0, 0.1), (1, 2, 0.5)), ("low", (0.2, 0.3, 0.4), (0.1, 0.2, 0.3), (1.1, 0.9, 1.3))):
        p = o.pose.bones[n]
        p.rotation_mode = "XYZ"
        p.rotation_euler, p.location, p.scale = r, l, s
    return o


for how in ("FULL", "FIX_SHEAR", "ALIGNED", "AVERAGE", "NONE", "NONE_LEGACY"):
    for turns in (True, False):
        for own in (True, False):
            o = rig(f"{how} {turns} {own}", inherit_scale=how, use_inherit_rotation=turns, use_local_location=own)
            if not own:
                o.pose.bones["mid"].keyframe_insert("rotation_euler", frame=1)
                o.pose.bones["mid"].rotation_euler.x = 1
                o.pose.bones["mid"].keyframe_insert("rotation_euler", frame=5)
                o.pose.bones["mid"].rotation_euler.x = 0.5
            hung = bpy.data.objects.new(f"On {o.name}", None)
            bpy.context.collection.objects.link(hung)
            hung.parent, hung.parent_type, hung.parent_bone = o, "BONE", "low"

# In the bone's own space, and with the bone set by a matrix
goal = bpy.data.objects.new("Goal", None)
bpy.context.collection.objects.link(goal)
goal.location, goal.rotation_euler = (0.4, 0.5, 0.6), (0.3, 0.6, 0.9)
for how in ("AVERAGE", "ALIGNED"):
    o = rig(f"Local {how}", inherit_scale=how, use_local_location=False)
    c = o.pose.bones["low"].constraints.new("COPY_TRANSFORMS")
    c.target, c.target_space, c.owner_space, c.influence = goal, "LOCAL", "LOCAL", 0.6
    c = o.pose.bones["low"].constraints.new("LIMIT_LOCATION")
    c.owner_space, c.use_max_x, c.max_x = "LOCAL", True, 0.2
    c = goal.copy()
    bpy.context.collection.objects.link(c)
    c.name = f"After {how}"
    k = c.constraints.new("COPY_LOCATION")
    k.target, k.subtarget, k.target_space = o, "low", "LOCAL"
    s = rig(f"Set {how}", inherit_scale=how)
    bpy.context.view_layer.update()
    s.pose.bones["low"].matrix = goal.matrix_world

# A limb too short for its goal, whose bones stretch
far = bpy.data.objects.new("Far", None)
bpy.context.collection.objects.link(far)
for i, stretch in enumerate((0.1, 0, 0.1)):
    a = bpy.data.armatures.new(f"Limb {i}")
    o = bpy.data.objects.new(f"Limb {i}", a)
    bpy.context.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode="EDIT")
    above = None
    for n, head, tail in (("thigh", (0, 0, 1), (0, -0.05, 0.5)), ("shin", (0, -0.05, 0.5), (0, 0, 0))):
        b = a.edit_bones.new(n)
        b.head, b.tail, b.parent, b.use_connect = head, tail, above, above is not None
        above = b
    bpy.ops.object.mode_set(mode="OBJECT")
    far.location = (0, 0.6, -0.8)
    c = o.pose.bones["shin"].constraints.new("IK")
    c.target, c.chain_count, c.use_stretch, c.lock_location_x, c.reference_axis = far, 2, i < 2, False, "TARGET"
    for b in o.pose.bones:
        b.ik_stretch = stretch

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-315.glb")
