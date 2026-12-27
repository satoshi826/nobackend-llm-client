# Transformation: where a control is, how it is turned or how big, mapped to another's place, turn or size, with each way
# of mixing, of reading a turn, extrapolation, swapped axes, spaces and keyed movement
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_end = 12


def empty(name, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    o = bpy.data.objects.new(name, None)
    scene.collection.objects.link(o)
    o.location, o.rotation_euler, o.scale = loc, rot, scale
    return o


control = empty("control", (1, 6, 0.5), (0.9, -0.7, 1.3), (2, 0.5, 1.5))
mirror = empty("mirror", (1, 0, 0), (0.4, 0, 0), (-2, 0.5, 1.5))


def driven(name, i, target=control, **settings):
    bpy.ops.mesh.primitive_cube_add(size=0.6, location=(i % 8, i // 8, 0), rotation=(0.2, 0.3, 0.4), scale=(1, 2, 3))
    o = bpy.context.object
    o.name = name
    k = o.constraints.new("TRANSFORM")
    k.target = target
    for key, value in settings.items():
        setattr(k, key, value)
    return o


ranges = {}
for a in "xyz":
    ranges.update({f"from_min_{a}": 0, f"from_max_{a}": 2, f"to_min_{a}": -1, f"to_max_{a}": 2})
    ranges.update({f"from_min_{a}_rot": -1, f"from_max_{a}_rot": 2, f"to_min_{a}_rot": -0.5, f"to_max_{a}_rot": 1})
    ranges.update({f"from_min_{a}_scale": 1, f"from_max_{a}_scale": 2, f"to_min_{a}_scale": 0.5, f"to_max_{a}_scale": 4})
kinds = ["LOCATION", "ROTATION", "SCALE"]
n = 0
for source in kinds:
    for goal in kinds:
        driven(f"{source}>{goal}", n, map_from=source, map_to=goal, **ranges)
        driven(f"{source}>{goal}ex", n + 1, map_from=source, map_to=goal, use_motion_extrapolate=True, map_to_x_from="Z", map_to_y_from="X", map_to_z_from="Y", **ranges)
        n += 2
for mix in ["REPLACE", "BEFORE", "AFTER"]:
    driven(f"rot{mix}", n, map_from="ROTATION", map_to="ROTATION", mix_mode_rot=mix, **ranges)
    n += 1
driven("moveREPLACE", n, mix_mode="REPLACE", **ranges)
driven("sizeMULTIPLY", n + 1, map_from="SCALE", map_to="SCALE", mix_mode_scale="MULTIPLY", **ranges)
n += 2
for mode in ["XYZ", "ZYX", "YZX", "QUATERNION", "SWING_TWIST_X", "SWING_TWIST_Y", "SWING_TWIST_Z"]:
    driven(f"read{mode}", n, map_from="ROTATION", mix_mode="REPLACE", from_rotation_mode=mode, use_motion_extrapolate=True, **ranges)
    n += 1
driven("order", n, map_from="ROTATION", map_to="ROTATION", mix_mode_rot="REPLACE", to_euler_order="ZXY", **ranges)
driven("local", n + 1, owner_space="LOCAL", target_space="LOCAL", **ranges)
driven("mirrored", n + 2, mirror, map_from="SCALE", mix_mode="REPLACE", from_min_x_scale=-3, from_max_x_scale=2, to_max_x=3)
driven("reversed", n + 3, from_min_x=2, from_max_x=0, to_min_x=1, to_max_x=3, from_min_y=8, from_max_y=8, to_min_y=2, to_max_y=5)
driven("half", n + 4, map_to="ROTATION", influence=0.5, **ranges)

lever = empty("lever", (0, -6, 0))
lever.keyframe_insert("rotation_euler", frame=1)
lever.rotation_euler = (0, 0, 1.5)
lever.keyframe_insert("rotation_euler", frame=12)
hatch = driven("hatch", n + 5, lever, map_from="ROTATION", map_to="LOCATION", from_max_z_rot=1.5, to_max_x=3, map_to_x_from="Z")
hatch.rotation_mode = "ZYX"
scene.frame_set(5)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-177.glb", export_apply=True, export_extras=True)
