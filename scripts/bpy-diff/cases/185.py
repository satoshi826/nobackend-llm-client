# Screw about another object: its axis, its place, the rise from how far it is, and the texture stretched
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)


def empty(name, location, rotation=(0, 0, 0)):
    o = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(o)
    o.location = location
    o.rotation_euler = rotation
    return o


def profile(name, x, y, verts, edges, faces=()):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, edges, faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = (x, y, 0)
    return o


def screwed(o, **settings):
    m = o.modifiers.new("Screw", "SCREW")
    m.steps = 8
    m.render_steps = 8
    for k, v in settings.items():
        setattr(m, k, v)
    return o


cup = ([(1, 0, 0), (1.5, 0, 0.2), (1.6, 0, 1), (2, 0, 1.4)], [(0, 1), (1, 2), (2, 3)])
for i, axis in enumerate("XYZ"):
    pole = empty("pole" + axis, (i * 8 + 0.5, 0.3, 2), (0.3, 0.1, 0.2))
    screwed(profile("turned" + axis, i * 8, 0, *cup), object=pole, axis=axis, angle=math.radians(270))
    screwed(profile("risen" + axis, i * 8, 8, *cup), object=pole, axis=axis, use_object_screw_offset=True, iterations=2)

pole = empty("pole", (0, 16, 0))
screwed(profile("closed", 1, 16, *cup), object=pole, use_object_screw_offset=True)
o = profile("tilted", 8, 16, *cup)
o.rotation_euler = (0, 0.3, 0)
screwed(o, object=empty("over", (8.5, 16.5, 1), (0.4, 0, 0)), angle=math.radians(200), use_normal_calculate=True)

for i, angle in enumerate((1.0, 2 * math.pi)):
    bpy.ops.mesh.primitive_plane_add(location=(i * 8, 24, 0))
    o = bpy.context.object
    o.location.x += 3
    screwed(o, angle=angle, iterations=2, use_stretch_u=True, use_stretch_v=True, screw_offset=1.5)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-185.glb", export_apply=True, export_extras=True)
