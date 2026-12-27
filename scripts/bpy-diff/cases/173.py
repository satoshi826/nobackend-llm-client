# Decimate, planar: flat places joined into large faces, with what holds them apart
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)


def dissolved(o, **settings):
    m = o.modifiers.new("Decimate", "DECIMATE")
    m.decimate_type = "DISSOLVE"
    for k, v in settings.items():
        setattr(m, k, v)
    return o


def solid(name, x, y, verts, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = (x, y, 0)
    return o


def terrace(name, x, y):
    # A floor, a slight ramp and a wall, each of several quads
    heights = [0, 0, 0, 0.05, 0.1, 1.1, 2.1]
    verts = [(i, j, h) for i, h in enumerate(heights) for j in range(4)]
    faces = [(i * 4 + j, (i + 1) * 4 + j, (i + 1) * 4 + j + 1, i * 4 + j + 1) for i in range(6) for j in range(3)]
    return solid(name, x, y, verts, faces)


dissolved(terrace("terrace", 0, 0))
dissolved(terrace("gentle", 8, 0), angle_limit=math.radians(1))
dissolved(terrace("rough", 16, 0), angle_limit=math.radians(30))
dissolved(terrace("outline", 24, 0), use_dissolve_boundaries=True)

o = terrace("painted", 0, 6)
for name in ("grass", "stone"):
    o.data.materials.append(bpy.data.materials.new(name))
for p in o.data.polygons:
    p.material_index = 1 if p.center.y > 2 else 0
dissolved(o, delimit={"MATERIAL"})

o = terrace("sharp", 8, 6)
for e in o.data.edges:
    a, b = (o.data.vertices[i].co for i in e.vertices)
    e.use_edge_sharp = a.x == 2 and b.x == 2
dissolved(o, delimit={"SHARP"})

bpy.ops.mesh.primitive_cylinder_add(vertices=24, location=(16, 6, 0))
dissolved(bpy.context.object)
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, location=(20, 6, 0))
dissolved(bpy.context.object, angle_limit=math.radians(20))
bpy.ops.mesh.primitive_grid_add(x_subdivisions=5, y_subdivisions=4, location=(24, 6, 0))
dissolved(bpy.context.object, delimit={"UV"})

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-173.glb", export_apply=True, export_extras=True)
