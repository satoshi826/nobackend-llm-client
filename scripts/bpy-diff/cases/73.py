# Object.ray_cast: rays at a mesh from outside and inside, at one with modifiers and one moved and scaled, up to a
# distance, and past it; what they hit is where things are put
import os
import random

import bpy
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = {}
random.seed(3)


def cast(o, start, way, **kw):
    hit, where, normal, face = o.ray_cast(start, way, **kw)
    # The face by its middle: a sphere's faces are in another order in Blender
    center = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.polygons[face].center if hit else ()
    return [hit, [round(x, 3) for x in where], [round(x, 3) for x in normal], [round(x, 3) for x in center]]


def point():
    return Vector([random.uniform(-2, 2) for _ in range(3)])


bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=7, location=(1, 2, 3))
ball = bpy.context.object
ball.scale = (2, 1, 1)
for v in ball.data.vertices:
    v.co += Vector([random.uniform(-0.1, 0.1) for _ in range(3)])
bpy.context.view_layer.update()
out["ball"] = [cast(ball, p, -p + point() / 8) for p in [point() for _ in range(12)]]
out["inside"] = [cast(ball, (0.01, 0.02, 0.03), point()) for _ in range(6)]
out["reach"] = [ball.ray_cast((0.01, 0.02, 4), (0, 0, -9), distance=d)[0] for d in (1, 2.5, 3.5)]

bpy.ops.mesh.primitive_cube_add(size=1)
cube = bpy.context.object
m = cube.modifiers.new("Subdivision", "SUBSURF")
m.levels = 2
cube.modifiers.new("Array", "ARRAY").count = 3
bpy.context.view_layer.update()
out["modifiers"] = [cast(cube, (x, 0.03, 4), (0.01, 0.02, -1)) for x in (0.02, 1.03, 2.04, 3.5)]

for i in range(12):
    way = Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-1, 1))).normalized()
    hit, where, normal, _ = ball.ray_cast(way * 5, -way)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=0.1, location=ball.matrix_world @ where)
    bpy.context.object.rotation_euler = normal.to_track_quat("Z", "Y").to_euler()

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "73.glb", export_format="GLB", export_apply=True, export_extras=True)
