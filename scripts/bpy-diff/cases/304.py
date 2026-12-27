# Drivers that look at places: of objects and posed bones, in each space and by each kind of rotation, and the angle and
# the distance between two. What each gives is where an empty stands
import itertools

import bpy
from mathutils import Matrix

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def new(name, data=None, **places):
    o = bpy.data.objects.new(name, data)
    scene.collection.objects.link(o)
    for k, v in places.items():
        setattr(o, k, v)
    return o


def limit(of, kind, **settings):
    c = of.constraints.new(kind)
    for k, v in settings.items():
        setattr(c, k, v)


def shown(name, kind, *targets, expression="v"):
    """An empty where a driver with one variable puts it"""
    driver = new(name).driver_add("location", 0).driver
    driver.expression = expression
    v = driver.variables.new()
    v.name, v.type = "v", kind
    for t, settings in zip(v.targets, targets):
        for k, x in settings.items():
            setattr(t, k, x)


a, b = new("A", location=(1, 2, 3)), new("B", rotation_euler=(0.3, 0.5, 2.5))
parent = new("Parent", location=(1, -2, 3), rotation_euler=(0.4, -0.7, 1.1), scale=(1.5, 0.8, 2))
hung = [
    new("E1", parent=parent, location=(0.5, 1, 2), rotation_euler=(1, 4.5, -5), scale=(1, -2, 3)),
    new("E2", parent=parent, rotation_mode="ZXY", rotation_euler=(0.3, 0.2, 2), location=(1, 1, 1), delta_location=(1, 0, 0), delta_rotation_euler=(0.1, 0.2, 0.3), delta_scale=(2, 1, 1)),
    new("E3", parent=parent, rotation_mode="QUATERNION", rotation_quaternion=(-0.5, 1, 0.2, 0.7), location=(3, 1, 1)),
    new("E4", parent=parent, rotation_mode="AXIS_ANGLE", rotation_axis_angle=(4, 1, 0.2, 0.7)),
    new("E5", location=(2, 3, 4), rotation_euler=(0.2, 0.3, 7)),
    new("E6", parent=parent, matrix_parent_inverse=Matrix.Translation((5, 5, 5)), location=(2, 3, 4), rotation_euler=(0.2, 0.3, 7)),
]
limit(hung[4], "COPY_LOCATION", target=a, influence=0.5)
limit(hung[4], "COPY_ROTATION", target=b, influence=0.5)
limit(hung[5], "LIMIT_LOCATION", use_max_x=True, max_x=0.01)

armature = bpy.data.armatures.new("Armature")
rig = new("Rig", armature, location=(1, 1, 0), rotation_euler=(0, 0.5, 1))
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
one, two = armature.edit_bones.new("One"), armature.edit_bones.new("Two")
one.head, one.tail, one.roll = (0, 0, 0), (0, 1, 1), 0.5
two.head, two.tail, two.parent = (0, 1, 1), (1, 1, 2), one
bpy.ops.object.mode_set(mode="OBJECT")
one, two = rig.pose.bones["One"], rig.pose.bones["Two"]
one.rotation_mode, one.rotation_euler, one.location = "XYZ", (0.5, 0.2, 4), (0.1, 0.2, 0.3)
two.rotation_quaternion, two.scale = (0.9, 0.1, 0.3, 0.2), (1, 2, 1)
limit(two, "COPY_ROTATION", target=b, influence=0.4)

looked_at = [(o, "") for o in hung] + [(rig, "One"), (rig, "Two")]
turns = ("AUTO", "XYZ", "XZY", "YXZ", "YZX", "ZXY", "ZYX", "QUATERNION", "SWING_TWIST_X", "SWING_TWIST_Y", "SWING_TWIST_Z")
numbers = [(t, "AUTO") for t in ("LOC_X", "LOC_Y", "LOC_Z", "SCALE_X", "SCALE_Y", "SCALE_Z", "SCALE_AVG")] + [(f"ROT_{x}", mode) for mode in turns for x in "WXYZ"]
for (o, bone), space, (number, mode) in itertools.product(looked_at, ("WORLD_SPACE", "TRANSFORM_SPACE", "LOCAL_SPACE"), numbers):
    shown(f"{o.name}{bone} {space[:5]} {number} {mode}", "TRANSFORMS", dict(id=o, bone_target=bone, transform_type=number, rotation_mode=mode, transform_space=space))
for (o, x), (p, y) in itertools.product(looked_at[:3] + looked_at[6:], repeat=2):
    if (o, x) == (p, y):
        continue
    first, second = dict(id=o, bone_target=x), dict(id=p, bone_target=y)
    shown(f"{o.name}{x} {p.name}{y} angle", "ROTATION_DIFF", first, second)
    shown(f"{o.name}{x} {p.name}{y} distance", "LOC_DIFF", first, second)
    shown(f"{o.name}{x} {p.name}{y} spaces", "LOC_DIFF", {**first, "transform_space": "LOCAL_SPACE"}, {**second, "transform_space": "TRANSFORM_SPACE"})
shown("No such bone", "TRANSFORMS", dict(id=rig, bone_target="Nope"), expression="v + 1")
shown("One of two", "LOC_DIFF", dict(id=rig), expression="v + 1")
shown("Nothing", "TRANSFORMS", expression="v + 1")
bpy.context.view_layer.update()
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-304.glb")
