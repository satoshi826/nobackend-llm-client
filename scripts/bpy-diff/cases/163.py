# The Warp and Wave modifiers. Warp: parts of a sheet carried as one empty would move to become another, with every falloff, a strength
# past 1 and below 0, turns and growth with and without volume preserving, a vertex group, and bones. Wave: ripples at frames of the scene
# from a point and along one axis, one pulse or repeating, with a start place and object, a falloff, a lifetime and its
# damping, along the normals, and by a vertex group
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def sheet(name, x, y):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=12, y_subdivisions=12, size=2)
    obj = bpy.context.object
    obj.name = name
    obj.location = (x, y, 0)
    return obj


def empty(name, location, turn=(0, 0, 0), size=(1, 1, 1)):
    e = bpy.data.objects.new(name, None)
    scene.collection.objects.link(e)
    e.location, e.rotation_euler, e.scale = location, turn, size
    bpy.context.view_layer.update()
    return e


def warp(obj, start, end, **settings):
    m = obj.modifiers.new("Warp", "WARP")
    m.object_from = start
    m.object_to = end
    for k, v in settings.items():
        setattr(m, k, v)
    return m


for i, kind in enumerate(("NONE", "SMOOTH", "SPHERE", "ROOT", "INVERSE_SQUARE", "SHARP", "LINEAR", "CONSTANT")):
    obj = sheet(f"fall{i}", i * 3, 0)
    warp(obj, empty(f"a{i}", (i * 3 - 0.2, 0.1, 0)), empty(f"b{i}", (i * 3, 0.3, 0.9)), falloff_type=kind, falloff_radius=1.2)

# Turned and grown, the two ways of taking a share of it
for i, preserve in enumerate((False, True)):
    for j, strength in enumerate((1.0, 0.5, 1.4)):
        x, y = j * 4, 4 + i * 4
        obj = sheet(f"turn{i}{j}", x, y)
        start = empty(f"s{i}{j}", (x + 0.3, y, 0), (0.1, 0.2, 0.3), (1.2, 1.2, 1.2))
        end = empty(f"e{i}{j}", (x + 0.3, y + 0.2, 0.6), (0.3, -0.4, 1.6), (1.8, 1.4, 1.0))
        warp(obj, start, end, strength=strength, falloff_radius=1.6, use_volume_preserve=preserve)

# A moved, turned and scaled object, and a strength below 0
obj = sheet("askew", 12, 4)
obj.rotation_euler = (0.2, 0, 0.7)
obj.scale = (1.5, 0.8, 1)
warp(obj, empty("from", (12.5, 4, 0)), empty("to", (12.5, 4, 1)), strength=-0.6, falloff_radius=1.0, falloff_type="LINEAR")

for i, invert in enumerate((False, True)):
    x = 15 + i * 3
    obj = sheet(f"group{i}", x, 4)
    group = obj.vertex_groups.new(name="half")
    for v in obj.data.vertices:
        if v.co.y > -0.4:
            group.add([v.index], min(1.0, v.co.y + 0.4), "REPLACE")
    warp(obj, empty(f"gs{i}", (x, 4, 0)), empty(f"ge{i}", (x, 4, 1), (0, 0, 1.0)), falloff_type="NONE", vertex_group="half", invert_vertex_group=invert)

# Two bones of one rig as the two places
arm = bpy.data.armatures.new("rig")
rig = bpy.data.objects.new("rig", arm)
scene.collection.objects.link(rig)
rig.location = (0, 12, 0)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
for name, head, tail in (("rest", (-0.4, 0, 0), (-0.4, 0, 0.6)), ("goal", (0.4, 0, 0), (0.4, 0, 0.6))):
    bone = arm.edit_bones.new(name)
    bone.head, bone.tail = head, tail
bpy.ops.object.mode_set(mode="OBJECT")
pose = rig.pose.bones["goal"]
pose.rotation_mode = "XYZ"
pose.location = (0.2, 0.5, -0.3)
pose.rotation_euler = (0.5, 0.2, 0.4)
bpy.context.view_layer.update()
warp(sheet("boned", 0, 12), rig, rig, bone_from="rest", bone_to="goal", falloff_radius=1.5)

def pond(name, x, y):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=24, y_subdivisions=24, size=6)
    obj = bpy.context.object
    obj.name = name
    obj.location = (x, y + 30, 0)
    return obj


def ripple(obj, **settings):
    m = obj.modifiers.new("Wave", "WAVE")
    for k, v in settings.items():
        setattr(m, k, v)
    return m


ripple(pond("ripple", 0, 0), time_offset=-13)
ripple(pond("along_x", 8, 0), use_y=False, speed=0.4, width=1.0, narrowness=2.0, height=0.8, time_offset=-5)
ripple(pond("along_y", 16, 0), use_x=False, use_cyclic=False, speed=0.3, time_offset=-9)
ripple(pond("still", 24, 0), use_x=False, use_y=False, time_offset=-4, speed=0.2)
ripple(pond("off_center", 32, 0), start_position_x=1.2, start_position_y=-0.8, falloff_radius=3.5, time_offset=-12, height=1.0)
ripple(pond("fading", 40, 0), use_y=False, start_position_x=0.5, falloff_radius=2.5, time_offset=-11)

source = bpy.data.objects.new("source", None)
scene.collection.objects.link(source)
source.location = (49, 31, 3)
bpy.context.view_layer.update()
obj = pond("from_object", 48, 0)
obj.rotation_euler = (0, 0, 0.8)
obj.scale = (1.3, 0.9, 1)
ripple(obj, start_position_object=source, start_position_x=9, time_offset=-8)

ripple(pond("dying", 0, 8), lifetime=12, damping_time=6, time_offset=-16, height=1.2)
ripple(pond("dying_default", 8, 8), lifetime=10, damping_time=0, time_offset=-13, speed=0.2)
ripple(pond("not_yet", 16, 8), time_offset=10, use_cyclic=False, narrowness=0.6, width=2.0)

for i, axes in enumerate(((True, True, True), (True, True, False), (False, False, True))):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=24, radius=2, location=(24 + i * 5, 38, 0))
    ball = bpy.context.object
    ripple(ball, use_normal=True, use_normal_x=axes[0], use_normal_y=axes[1], use_normal_z=axes[2], height=0.4, narrowness=2.5, width=0.8, time_offset=-3)

for i, invert in enumerate((False, True)):
    obj = pond(f"held{i}", i * 8, 16)
    group = obj.vertex_groups.new(name="rim")
    for v in obj.data.vertices:
        if v.co.x > -1:
            group.add([v.index], min(1.0, (v.co.x + 1) / 3), "REPLACE")
    ripple(obj, vertex_group="rim", invert_vertex_group=invert, time_offset=-7, height=0.9)

scene.frame_set(7)
read = []
for name in ("ripple", "along_x", "dying"):
    data = scene.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    read.append(round(sum(v.co.z for v in data.vertices), 3))
scene["at_frame_7"] = repr(read)

# The file holds the meshes as at the current frame here; without export_current_frame it holds frame 0
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-163.glb", export_apply=True, export_extras=True, export_current_frame=True)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-163-zero.glb", export_apply=True)
