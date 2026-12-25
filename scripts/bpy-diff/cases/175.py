# Follow Path: things set out along curves by offset and by a fixed place, turned with the curve on each axis, sized by its
# radius, on scaled, turned, closed and flat curves, and ridden by keyed values and by the curve's own time
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_end = 20


def curve(name, kind, points, dim="3D", cyclic=False, radius=None, tilt=None):
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = dim
    data.use_path = True
    spline = data.splines.new(kind)
    if kind == "BEZIER":
        spline.bezier_points.add(len(points) - 1)
        made = spline.bezier_points
        for p, co in zip(made, points):
            p.co = co
            p.handle_left_type = p.handle_right_type = "AUTO"
    else:
        spline.points.add(len(points) - 1)
        made = spline.points
        for p, co in zip(made, points):
            p.co = (*co, 1)
        if kind == "NURBS":
            spline.use_endpoint_u = True
    for i, p in enumerate(made):
        if radius:
            p.radius = radius[i]
        if tilt:
            p.tilt = tilt[i]
    spline.use_cyclic_u = cyclic
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    return obj


def follower(name, path, **settings):
    bpy.ops.mesh.primitive_cube_add(size=0.4)
    obj = bpy.context.object
    obj.name = name
    obj.scale = (0.5, 1, 0.3)
    k = obj.constraints.new("FOLLOW_PATH")
    k.target = path
    for key, value in settings.items():
        setattr(k, key, value)
    return obj


wave = [(0, 0, 0), (3, 1, 0), (4, 4, 2), (1, 5, 3), (-1, 2, 1)]
road = curve("road", "BEZIER", wave, radius=[1, 2, 0.5, 1, 1.5], tilt=[0, 0.5, 1, 1.5, 2])
road.location = (1, 2, 3)
road.rotation_euler = (0.3, 0.2, 1)
road.scale = (1.5, 0.8, 1)
for i in range(7):
    follower(f"car{i}", road, use_fixed_location=True, offset_factor=i / 6, use_curve_follow=True, use_curve_radius=i % 2 == 0)
for i, offset in enumerate([20, -35, -130]):
    car = follower(f"late{i}", road, offset=offset, use_curve_follow=True, forward_axis="TRACK_NEGATIVE_X", up_axis="UP_Y")
    car.location = (0.5, 0, 1)
    car.rotation_euler = (0.4, 0.2, 0.1)

ring = curve("ring", "BEZIER", [(6, 0, 0), (9, 3, 0), (6, 6, 0), (3, 3, 0)], dim="2D", cyclic=True)
for i in range(5):
    follower(f"seat{i}", ring, offset=-i * 27, use_curve_follow=True, forward_axis="FORWARD_X", up_axis="UP_Z")

rail = curve("rail", "NURBS", [(-6, 0, 0), (-4, 2, 1), (-6, 4, 0), (-4, 6, 2)])
follower("still", rail, use_fixed_location=True, offset_factor=0.4)
half = follower("half", rail, use_fixed_location=True, offset_factor=0.7, use_curve_follow=True, influence=0.5)
half.location = (-8, 0, 0)
keyed = follower("keyed", rail, use_fixed_location=True, use_curve_follow=True)
keyed.constraints[0].offset_factor = 0.1
keyed.constraints[0].keyframe_insert("offset_factor", frame=1)
keyed.constraints[0].offset_factor = 0.9
keyed.constraints[0].keyframe_insert("offset_factor", frame=20)
child = follower("child", rail, offset=-50)
holder = bpy.data.objects.new("holder", None)
scene.collection.objects.link(holder)
holder.location = (0, -6, 0)
holder.rotation_euler = (0, 0, 0.7)
child.parent = holder

track = curve("track", "POLY", [(0, -4, 0), (4, -4, 0), (6, -6, 1), (8, -4, 1)])
track.data.path_duration = 40
track.data.eval_time = 8
follower("waiting", track, use_curve_follow=True)
timed = curve("timed", "POLY", [(0, -9, 0), (5, -9, 0), (5, -12, 0)])
timed.data.path_duration = 19
rider = follower("rider", timed, use_curve_follow=True)
timed.data.eval_time = 0
timed.data.keyframe_insert("eval_time", frame=1)
timed.data.eval_time = 19
timed.data.keyframe_insert("eval_time", frame=20)
rider.keyframe_insert("scale", frame=1)
rider.keyframe_insert("scale", frame=20)
scene["timed"] = repr([timed.data.animation_data.action.name, timed.data.animation_data.action_slot.identifier, timed.data.use_path, road.data.path_duration])
scene.frame_set(7)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-175.glb", export_apply=True, export_extras=True)
