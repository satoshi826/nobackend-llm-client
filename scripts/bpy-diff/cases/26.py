# Modifiers checked against Blender: SCREW
import bpy, math
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
def profile(name, pts, loc):
    me = bpy.data.meshes.new(name)
    me.from_pydata(pts, [(i, i + 1) for i in range(len(pts) - 1)], [])
    o = bpy.data.objects.new(name, me); o.location = loc
    bpy.context.collection.objects.link(o)
    return o
a = profile("Vase", [(0.5, 0, 0), (0.8, 0, 0.5), (0.4, 0, 1.2), (0.6, 0, 1.6)], (0, 0, 0))
a.modifiers.new("S", "SCREW").steps = 12
b = profile("Spring", [(1, 0, 0), (1.2, 0, 0), (1.2, 0, 0.2)], (4, 0, 0))
m = b.modifiers.new("S", "SCREW"); m.screw_offset = 0.5; m.iterations = 3; m.steps = 8
c = profile("Arc", [(1, 0, 0), (1, 0, 1)], (0, 4, 0))
m = c.modifiers.new("S", "SCREW"); m.angle = math.pi; m.steps = 6; m.axis = "Z"; m.use_smooth_shade = False
d = profile("Flip", [(0, 1, 0), (0, 1.5, 0.5)], (4, 4, 0))
m = d.modifiers.new("S", "SCREW"); m.axis = "X"; m.use_normal_flip = True; m.steps = 10
bpy.ops.export_scene.gltf(filepath="/tmp/scrcase_2.glb", export_apply=True)
