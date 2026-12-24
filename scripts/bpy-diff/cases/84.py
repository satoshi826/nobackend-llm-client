# The names of many objects of one name, as some of them are renamed and removed
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def new(name):
    return bpy.data.objects.new(name, None)


def show():
    out.append([o.name for o in bpy.data.objects])


a = [new("A") for _ in range(5)]
show()
bpy.data.objects.remove(a[2])
new("A")
show()
a[3].name = "B"
new("A.007")
new("A.001")
new("a")
new("a")
new("A")
show()
a[1].name = "A"
show()
a[1].name = "A.900"
new("A")
new("A.900")
show()
a[0].name = "A"
show()
for _ in range(1100):
    new("Leaf")
out.append([o.name for o in bpy.data.objects][-120:])
bpy.context.scene["out"] = str(out)
bpy.ops.mesh.primitive_cube_add()
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "84.glb", export_format="GLB", export_extras=True)
