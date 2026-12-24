# A shape that follows another: each vertex moved to the nearest point of a mesh or along a ray, thousands of them
import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, location=(0, 0, 0.13))
body = bpy.context.object
body.scale = (1, 0.7, 1.3)
bpy.ops.object.transform_apply(location=True, rotation=False, scale=True)
hill = body.modifiers.new("Hill", "SUBSURF")
hill.levels = 1
tree = BVHTree.FromObject(body, bpy.context.evaluated_depsgraph_get())

bpy.ops.mesh.primitive_grid_add(x_subdivisions=57, y_subdivisions=50, size=1.7, location=(0.03, 0.02, 3))
cape = bpy.context.object
missed = 0
for v in cape.data.vertices:
    at, normal, face, distance = tree.ray_cast(cape.matrix_world @ v.co, Vector((0.013, 0.021, -1)))
    if at is None:
        missed += 1
        continue
    v.co = cape.matrix_world.inverted() @ (at + normal * 0.05)
print("missed", missed)

bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=5, radius=1.6)
shell = bpy.context.object
bm = bmesh.new()
bm.from_mesh(body.data)
tree = BVHTree.FromBMesh(bm)
bm.free()
for v in shell.data.vertices:
    at, _, _, distance = tree.find_nearest(v.co, 0.7)
    if at is not None:
        v.co = v.co.lerp(at, 0.5 * distance)
plain = BVHTree.FromPolygons([(0, 0, 0), (1, 0, 0), (1, 1, 0.1), (0, 1, 0), (5, 5, 5)], [(0, 1, 2, 3)])
r = lambda hit: [None if x is None else round(x, 4) + 0.0 if isinstance(x, (int, float)) else [round(c, 4) + 0.0 for c in x] for x in hit]
print(r(plain.find_nearest((0.4, 2, 1))), r(plain.find_nearest((0.4, 2, 1), 0.5)), r(plain.ray_cast((0.3, 0.2, 1), (0, 0, -3))), r(plain.ray_cast((0.3, 0.2, 1), (0, 0, -3), 0.5)), r(plain.ray_cast((0.3, 0.2, 1), (0, 0, 1))))
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-123.glb")
