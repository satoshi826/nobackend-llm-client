# Clamp To and Shrinkwrap: owners held on curves along each axis, cyclic or not, and on a mesh's surface, vertices or along
# an axis, each way of wrapping, turned to the surface, with a target that its modifier and a moving cage shape
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_end = 12


def empty(name, loc, rot=(0, 0, 0), scale=(1, 1, 1)):
    o = bpy.data.objects.new(name, None)
    scene.collection.objects.link(o)
    o.location, o.rotation_euler, o.scale = loc, rot, scale
    return o


def cube(name, loc, size=0.4, rot=(0, 0, 0), scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_cube_add(size=size, location=loc, rotation=rot, scale=scale)
    o = bpy.context.object
    o.name = name
    return o


def add(o, kind, target, **settings):
    k = o.constraints.new(kind)
    k.target = target
    for key, value in settings.items():
        setattr(k, key, value)
    return o


def curve(name, kind, points, cyclic=False):
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = "3D"
    data.use_path = True
    spline = data.splines.new(kind)
    if kind == "BEZIER":
        spline.bezier_points.add(len(points) - 1)
        for p, co in zip(spline.bezier_points, points):
            p.co = co
            p.handle_left_type = p.handle_right_type = "AUTO"
    else:
        spline.points.add(len(points) - 1)
        for p, co in zip(spline.points, points):
            p.co = (*co, 1)
    spline.use_cyclic_u = cyclic
    o = bpy.data.objects.new(name, data)
    scene.collection.objects.link(o)
    return o


arc = curve("arc", "BEZIER", [(0, 0, 0), (3, 4, 1), (6, 0, 4)])
arc.location, arc.rotation_euler, arc.scale = (-8, -2, 0), (0, 0, 0.6), (1.5, 1, 1)
loop = curve("loop", "BEZIER", [(0, 0, 0), (3, 4, 0), (6, 0, 0), (3, -4, 0)], cyclic=True)
stairs = curve("stairs", "POLY", [(0, 0, 0), (2, 0, 0), (2, 1, 2), (10, 1, 3)])
stairs.location = (0, 8, 0)
for i, x in enumerate([-12, -7, -5, -3, 0, 3, 9, 14]):
    add(cube(f"arc{i}", (x, 1, 2)), "CLAMP_TO", arc)
    add(cube(f"loop{i}", (x, 6, 0)), "CLAMP_TO", loop, use_cyclic=i % 2 == 1)
    add(cube(f"stair{i}", (x, 2, 1)), "CLAMP_TO", stairs, main_axis=["CLAMPTO_AUTO", "CLAMPTO_X", "CLAMPTO_Y", "CLAMPTO_Z"][i % 4], use_cyclic=i > 3)
rider = add(cube("rider", (-8, 0, 0)), "CLAMP_TO", arc, influence=0.8)
rider.keyframe_insert("location", frame=1)
rider.location = (2, 0, 0)
rider.keyframe_insert("location", frame=12)

bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=2, location=(12, 0, 0), rotation=(0.3, 0.2, 0.1), scale=(1, 1.5, 0.8))
rock = bpy.context.object
rock.name = "rock"
for i, mode in enumerate(["ON_SURFACE", "INSIDE", "OUTSIDE", "OUTSIDE_SURFACE", "ABOVE_SURFACE"]):
    add(cube(f"near{i}", (16, i - 2, 2)), "SHRINKWRAP", rock, wrap_mode=mode, distance=0.5)
    add(cube(f"in{i}", (12.2, 0.2 * i, 0.3)), "SHRINKWRAP", rock, wrap_mode=mode, distance=0.5)
    add(cube(f"cast{i}", (12, i - 2, 6)), "SHRINKWRAP", rock, wrap_mode=mode, distance=0.5, shrinkwrap_type="PROJECT", project_axis="NEG_Z", project_axis_space="WORLD")
    add(cube(f"vert{i}", (9, i - 2, 3)), "SHRINKWRAP", rock, shrinkwrap_type="NEAREST_VERTEX", distance=i * 0.2)

floor = cube("floor", (24, 0, 0), size=2, scale=(4, 4, 0.5))
for i, axis in enumerate(["POS_X", "POS_Y", "POS_Z", "NEG_X", "NEG_Y", "NEG_Z"]):
    add(cube(f"axis{i}", (23 + i * 0.4, 1, 3), rot=(0.4, 0, 0)), "SHRINKWRAP", floor, shrinkwrap_type="PROJECT", project_axis=axis, use_project_opposite=i % 2 == 0)
add(cube("short", (24, 0, 5)), "SHRINKWRAP", floor, shrinkwrap_type="PROJECT", project_axis="NEG_Z", project_limit=2)
add(cube("front", (25, 0, 5)), "SHRINKWRAP", floor, shrinkwrap_type="PROJECT", project_axis="NEG_Z", cull_face="FRONT")
add(cube("back", (23, 0, 5)), "SHRINKWRAP", floor, shrinkwrap_type="PROJECT", project_axis="NEG_Z", cull_face="BACK")

for i, axis in enumerate(["TRACK_X", "TRACK_Y", "TRACK_Z", "TRACK_NEGATIVE_X", "TRACK_NEGATIVE_Y", "TRACK_NEGATIVE_Z"]):
    add(cube(f"flat{i}", (15, i - 3, -3), rot=(0.4, 0.5, 0.6), scale=(1, 2, 3)), "SHRINKWRAP", rock, use_track_normal=True, track_axis=axis, distance=0.3)

# A hill that a modifier makes, and a walker over it
bpy.ops.mesh.primitive_grid_add(x_subdivisions=16, y_subdivisions=16, size=8, location=(0, -12, 0))
hill = bpy.context.object
hill.name = "hill"
wave = hill.modifiers.new("Cast", "CAST")
wave.factor, wave.radius, wave.cast_type, wave.use_radius_as_size = 0.5, 6, "SPHERE", False
for i in range(5):
    walker = add(cube(f"walker{i}", (-3, -14 + i, 5), size=0.3), "SHRINKWRAP", hill, shrinkwrap_type="PROJECT", project_axis="NEG_Z", distance=0.15)
    walker.keyframe_insert("location", frame=1)
    walker.location = (3, -14 + i, 5)
    walker.keyframe_insert("location", frame=12)
scene.frame_set(4)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-178.glb", export_apply=True, export_extras=True)
