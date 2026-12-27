# Spline IK: skinned tails laid along curves, stretched to fit, evenly divided, keeping their length or their posed one,
# thickened by the curve's radius and by each way of scaling, offset to their root, at part influence, with the curve's
# object and the armature turned and sized, and keyed bones before them
import math

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_end = 12


def link(o):
    scene.collection.objects.link(o)
    return o


def curve(name, kind, points, radius=None, cyclic=False):
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = "3D"
    data.use_path = True
    spline = data.splines.new(kind)
    if kind == "BEZIER":
        spline.bezier_points.add(len(points) - 1)
        ps = spline.bezier_points
        for p, co in zip(ps, points):
            p.co = co
            p.handle_left_type = p.handle_right_type = "AUTO"
    else:
        spline.points.add(len(points) - 1)
        ps = spline.points
        for p, co in zip(ps, points):
            p.co = (*co, 1)
    for i, p in enumerate(ps):
        p.radius = radius[i] if radius else 1
    spline.use_cyclic_u = cyclic
    return link(bpy.data.objects.new(name, data))


bend = curve("bend", "BEZIER", [(0, 0, 0), (3, 2, 2), (7, -1, 4), (11, 0, 4)], radius=[1, 2, 0.5, 1])
bend.location, bend.rotation_euler, bend.scale = (1, 0, 0), (0.1, 0.2, 0.3), (1.2, 1.2, 1.2)
ring = curve("ring", "BEZIER", [(3, 0, 0), (0, 3, 0), (-3, 0, 0), (0, -3, 0)], cyclic=True)


def tail(name, x, on, lengths=(1, 1.5, 1, 1.5), count=4, rot=(0, 0, 0), scale=1, influence=1, **settings):
    arm = bpy.data.armatures.new(name)
    rig = link(bpy.data.objects.new(name, arm))
    rig.location, rig.rotation_euler, rig.scale = (x, -6, 0), rot, (scale, scale, scale)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    parent, z = None, 0
    for i, length in enumerate(lengths):
        bone = arm.edit_bones.new(f"{name}{i}")
        bone.head, bone.tail = (0, 0, z), (0, 0, z + length)
        bone.parent, bone.use_connect = parent, i > 0
        parent, z = bone, z + length
    bpy.ops.object.mode_set(mode="OBJECT")

    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.25, depth=z, end_fill_type="NOTHING", location=(0, 0, z / 2))
    skin = bpy.context.object
    skin.name = f"{name}_skin"
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.subdivide(number_cuts=9)
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.transform_apply(location=True)
    start = 0
    for i, length in enumerate(lengths):
        group = skin.vertex_groups.new(name=f"{name}{i}")
        for v in skin.data.vertices:
            if start <= v.co.z <= start + length:
                group.add([v.index], 1.0, "ADD")
        start += length
    skin.parent = rig
    skin.modifiers.new("Armature", "ARMATURE").object = rig

    first = rig.pose.bones[f"{name}0"]
    first.rotation_mode = "XYZ"
    first.scale = (1.3, 1, 0.8)
    k = rig.pose.bones[f"{name}{len(lengths) - 1}"].constraints.new("SPLINE_IK")
    k.target, k.chain_count, k.influence = on, count, influence
    for key, value in settings.items():
        setattr(k, key, value)
    return rig


tail("fit", 0, bend)
tail("even", 2, bend, use_even_divisions=True)
tail("own", 4, bend, y_scale_mode="BONE_ORIGINAL", xz_scale_mode="BONE_ORIGINAL")
tail("short", 6, bend, count=2, use_curve_radius=False)
tail("inverse", 8, bend, xz_scale_mode="INVERSE_PRESERVE")
tail("volume", 10, bend, xz_scale_mode="VOLUME_PRESERVE", use_original_scale=False, bulge=0.5, use_bulge_max=True, bulge_max=1.05)
tail("offset", 12, bend, use_chain_offset=True, rot=(0, 0, 0.7), scale=1.5)
tail("part", 14, bend, influence=0.5)
tail("round", 16, ring, rot=(0.3, 0, 0))
swim = tail("swim", 3, bend, lengths=(1, 1, 1, 1, 1), count=3, y_scale_mode="NONE")
for i in range(2):
    pose = swim.pose.bones[f"swim{i}"]
    pose.rotation_mode = "XYZ"
    pose.keyframe_insert("rotation_euler", frame=1)
    pose.rotation_euler = (math.radians(30), 0, math.radians(-20))
    pose.keyframe_insert("rotation_euler", frame=12)
scene.frame_set(7)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-180.glb", export_apply=True, export_extras=True)
