# The Hook modifier: vertices pulled by an empty that moves, turns and grows after it was given, by vertex indices and by
# a group, faded from a center by every falloff, and hooked to a posed bone
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def sheet(name, x, y):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=8, y_subdivisions=8, size=2)
    obj = bpy.context.object
    obj.name = name
    obj.location = (x, y, 0)
    bpy.context.view_layer.update()
    return obj


def empty(name, location):
    e = bpy.data.objects.new(name, None)
    scene.collection.objects.link(e)
    e.location = location
    bpy.context.view_layer.update()
    return e


def hooked(obj, target, **settings):
    m = obj.modifiers.new("Hook", "HOOK")
    m.object = target
    for k, v in settings.items():
        setattr(m, k, v)
    return m


def everything(obj):
    return range(len(obj.data.vertices))


# Falloffs: a dome, a peak, a plateau
moved = []
for i, kind in enumerate(("NONE", "SMOOTH", "SPHERE", "ROOT", "INVERSE_SQUARE", "SHARP", "LINEAR", "CONSTANT")):
    obj = sheet(f"fall{i}", i * 3, 0)
    e = empty(f"pull{i}", (i * 3 + 0.2, 0.1, 0.3))
    m = hooked(obj, e, falloff_type=kind, falloff_radius=1.1, center=(0.2, 0.1, 0))
    m.vertex_indices_set(everything(obj))
    moved.append((e, (0, 0, 1.0), (0, 0, 0), (1, 1, 1)))

# The empty turned and scaled, a corner only, at half strength
obj = sheet("corner", 0, 4)
e = empty("twist", (0.5, 4.5, 0))
m = hooked(obj, e, strength=0.6)
m.vertex_indices_set([v.index for v in obj.data.vertices if v.co.x > 0 and v.co.y > 0])
moved.append((e, (0.3, -0.2, 0.8), (0.4, 0.2, 1.1), (1.5, 0.7, 1.2)))

# A scaled object, the falloff measured in its own sizes and in the world's
for i, uniform in enumerate((False, True)):
    obj = sheet(f"wide{i}", 4 + i * 6, 4)
    obj.scale = (2.0, 0.8, 1)
    obj.rotation_euler = (0, 0, 0.5)
    bpy.context.view_layer.update()
    e = empty(f"lift{i}", (4 + i * 6, 4, 0))
    m = hooked(obj, e, falloff_radius=1.3, falloff_type="LINEAR", use_falloff_uniform=uniform)
    m.vertex_indices_set(everything(obj))
    moved.append((e, (0, 0, 1.0), (0, 0, 0), (1, 1, 1)))

# A vertex group alone, inverted, and with indices
for i, (invert, indices) in enumerate(((False, False), (True, False), (False, True), (True, True))):
    obj = sheet(f"group{i}", i * 3, 8)
    group = obj.vertex_groups.new(name="side")
    for v in obj.data.vertices:
        if v.co.x > -0.3:
            group.add([v.index], (v.co.x + 1) / 2, "REPLACE")
    e = empty(f"raise{i}", (i * 3, 8, 0))
    m = hooked(obj, e, vertex_group="side", invert_vertex_group=invert)
    if indices:
        m.vertex_indices_set([v.index for v in obj.data.vertices if v.co.y > -0.2])
    moved.append((e, (0, 0, 1.0), (0.3, 0, 0), (1, 1, 1)))

# A matrix given by hand instead of the one the object brought
obj = sheet("offset", 12, 8)
e = empty("given", (12, 8, 0))
m = hooked(obj, e)
m.vertex_indices_set(everything(obj))
inverse = m.matrix_inverse.copy()
inverse[2][3] += 0.5
inverse[0][0] *= 1.3
m.matrix_inverse = inverse

# Two hooks one after the other, and a bone
obj = sheet("two", 0, 12)
for i, x in enumerate((-1, 1)):
    e = empty(f"end{i}", (x, 12, 0))
    m = obj.modifiers.new(f"Hook{i}", "HOOK")
    m.object = e
    m.falloff_radius = 1.5
    m.vertex_indices_set(everything(obj))
    m.center = (x, 0, 0)
    moved.append((e, (0, 0, 0.6 * x), (0, 0, 0), (1, 1, 1)))

arm = bpy.data.armatures.new("rig")
rig = bpy.data.objects.new("rig", arm)
scene.collection.objects.link(rig)
rig.location = (4, 12, 0)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
bone = arm.edit_bones.new("tip")
bone.head = (0.5, 0, 0)
bone.tail = (1.5, 0, 0.5)
bpy.ops.object.mode_set(mode="OBJECT")
obj = sheet("boned", 4, 12)
m = hooked(obj, rig, subtarget="tip", falloff_radius=1.8, falloff_type="SHARP", center=(0.5, 0, 0))
m.vertex_indices_set(everything(obj))
pose = rig.pose.bones["tip"]
pose.rotation_mode = "XYZ"
pose.location = (0, 0.2, 0.7)
pose.rotation_euler = (0.6, 0.3, 0)

for e, by, turn, size in moved:
    e.location = [a + b for a, b in zip(e.location, by)]
    e.rotation_euler = turn
    e.scale = size
bpy.context.view_layer.update()

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-162.glb", export_apply=True)
