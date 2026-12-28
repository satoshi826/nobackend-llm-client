# What hangs below an object outside the scene is not exported; an object outside the scene below one of it is
import bpy

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)


def tri(name, loc, link=True, parent=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
    o = bpy.data.objects.new(name, me)
    o.location = loc
    o.parent = parent
    if link:
        bpy.context.scene.collection.objects.link(o)
    return o


away = tri("Away", (1, 0, 0), link=False)
below = tri("Below", (0, 2, 0), parent=away)
tri("Below again", (0, 0, 3), parent=below)
top = tri("Top", (4, 0, 0))
loose = tri("Loose", (0, 5, 0), link=False, parent=top)
tri("Under loose", (0, 0, 6), parent=loose)
tri("Free", (5, 5, 5))
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-327.glb")
