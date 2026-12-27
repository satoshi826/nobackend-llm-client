# Limit Distance, Floor, Pivot and Maintain Volume: each mode and axis, with targets that are turned and sized, parents,
# offsets, influence, and keyed movement
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_end = 12


def empty(name, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1)):
    o = bpy.data.objects.new(name, None)
    scene.collection.objects.link(o)
    o.location, o.rotation_euler, o.scale = loc, rot, scale
    return o


def constrained(name, loc, kind, target=None, rot=(0.1, 0.2, 0.3), scale=(1, 1, 1), **settings):
    bpy.ops.mesh.primitive_cube_add(size=0.6, location=loc, rotation=rot, scale=scale)
    o = bpy.context.object
    o.name = name
    k = o.constraints.new(kind)
    if target:
        k.target = target
    for key, value in settings.items():
        setattr(k, key, value)
    return o


hub = empty("hub", (1, 2, 3), (0.5, 0.4, 0.3), (1, 2, 0.5))
for i, mode in enumerate(["LIMITDIST_INSIDE", "LIMITDIST_OUTSIDE", "LIMITDIST_ONSURFACE"]):
    constrained(f"far{i}", (5, 6 - i, 7), "LIMIT_DISTANCE", hub, limit_mode=mode, distance=2)
    constrained(f"near{i}", (1.5, 2, 3 + i / 4), "LIMIT_DISTANCE", hub, limit_mode=mode, distance=2, scale=(1, 2, 3))
constrained("kept", (1, 2, 8), "LIMIT_DISTANCE", hub)
constrained("half", (9, 2, 3), "LIMIT_DISTANCE", hub, distance=2, influence=0.5)
constrained("local", (5, 6, 7), "LIMIT_DISTANCE", hub, distance=2, owner_space="LOCAL", target_space="LOCAL")

walker = constrained("walker", (-4, 0, 6), "LIMIT_DISTANCE", hub, distance=3, limit_mode="LIMITDIST_ONSURFACE")
walker.keyframe_insert("location", frame=1)
walker.location = (6, -3, -2)
walker.keyframe_insert("location", frame=12)

for i, axis in enumerate(["FLOOR_X", "FLOOR_Y", "FLOOR_Z", "FLOOR_NEGATIVE_X", "FLOOR_NEGATIVE_Y", "FLOOR_NEGATIVE_Z"]):
    constrained(f"floor{i}", (-5, -6, -7), "FLOOR", hub, floor_location=axis, offset=0.5, scale=(2, 3, 4))
    constrained(f"tilted{i}", (i - 3, 5 - i, 2 * i - 5), "FLOOR", hub, floor_location=axis, offset=0.5, use_rotation=True, scale=(2, 3, 4))
ball = constrained("ball", (0, -8, 9), "FLOOR", hub, offset=-1)
ball.keyframe_insert("location", frame=1)
ball.location = (0, -8, -9)
ball.keyframe_insert("location", frame=12)

for i, turn in enumerate(["ALWAYS_ACTIVE", "NX", "NY", "NZ", "X", "Y", "Z"]):
    constrained(f"pivot{i}", (i, 8, 1), "PIVOT", hub, rot=(-0.6, 0.4, 0.3), offset=(1, 1, 1), rotation_range=turn)
constrained("about", (5, 6, 7), "PIVOT", rot=(-0.6, 0.4, 0.3), offset=(1, 0, 0), rotation_range="ALWAYS_ACTIVE")
constrained("absolute", (5, 6, 7), "PIVOT", rot=(-0.6, 0.4, 0.3), offset=(1, 0, 2), rotation_range="ALWAYS_ACTIVE", use_relative_location=False)
door = constrained("door", (3, -3, 0), "PIVOT", rot=(0, 0, 0), offset=(-1, 0, 0), rotation_range="ALWAYS_ACTIVE", scale=(2, 0.2, 3))
door.keyframe_insert("rotation_euler", frame=1)
door.rotation_euler = (0, 0, -1.8)
door.keyframe_insert("rotation_euler", frame=12)

for i, (mode, axis) in enumerate([(m, a) for m in ["STRICT", "UNIFORM", "SINGLE_AXIS"] for a in "XYZ"]):
    constrained(f"jelly{i}", (i, -5, 0), "MAINTAIN_VOLUME", mode=mode, free_axis="SAMEVOL_" + axis, volume=2, scale=(2, 3, 0.5))
constrained("mirrored", (9, -5, 0), "MAINTAIN_VOLUME", scale=(-2, 3, 0.5))
squash = constrained("squash", (11, -5, 0), "MAINTAIN_VOLUME", free_axis="SAMEVOL_Z")
squash.keyframe_insert("scale", frame=1)
squash.scale = (1, 1, 0.3)
squash.keyframe_insert("scale", frame=12)

# Spaces told from another object; one that names none leaves its owner where it is
frame = empty("frame", (5, -2, 1), (0.4, 0.5, 0.6), (2, 3, 0.5))
for i, (kind, mine, other) in enumerate([(k, a, b) for k in ["COPY_LOCATION", "COPY_ROTATION", "COPY_SCALE", "COPY_TRANSFORMS"] for a, b in [("CUSTOM", "WORLD"), ("WORLD", "CUSTOM"), ("CUSTOM", "CUSTOM")]]):
    constrained(f"custom{i}", (i, 12, 1), kind, hub, space_object=frame, owner_space=mine, target_space=other)
constrained("lost", (3, 14, 2), "COPY_LOCATION", hub, owner_space="CUSTOM", use_offset=True)
constrained("kept_in", (3, 16, 2), "LIMIT_LOCATION", space_object=frame, owner_space="CUSTOM", use_max_x=True, use_min_y=True, max_x=0.5)

bpy.context.view_layer.update()
scene["distance"] = [round(bpy.data.objects["kept"].constraints[0].distance, 4)]
scene.frame_set(5)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-176.glb", export_apply=True, export_extras=True)
