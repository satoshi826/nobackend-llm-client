# Remesh (VOXEL): simple shapes on and off the grid, overlapping parts fused, thin and open meshes, smoothed after
import math
import os
import random

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
R = random.Random(7)
mats = [bpy.data.materials.new(n) for n in ("Clay", "Glaze")]


def add(name, bm, i, voxel, smooth=False):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    for p in me.polygons:
        p.material_index = p.index % 2
    ob = bpy.data.objects.new(name, me)
    ob.location = (i % 6 * 4, i // 6 * 4, 0)
    bpy.context.collection.objects.link(ob)
    m = ob.modifiers.new("Remesh", "REMESH")
    m.mode = "VOXEL"
    m.voxel_size = voxel
    m.use_smooth_shade = smooth
    return ob


def place():
    turn = Euler([R.uniform(0, math.tau) for _ in range(3)]).to_matrix().to_4x4()
    return Matrix.Translation([R.uniform(-0.6, 0.6) for _ in range(3)]) @ turn @ Matrix.Diagonal((*(R.uniform(0.4, 1.2) for _ in range(3)), 1))


for i, voxel in enumerate((0.13, 0.2, 0.25, 0.5, 5)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2)
    add("Cube", bm, i, voxel)
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1, matrix=Matrix.Diagonal((1, 1, 0.05, 1)))
add("Slab", bm, 5, 0.06)
bm = bmesh.new()
bmesh.ops.create_circle(bm, cap_ends=True, segments=12, radius=1)
add("Disk", bm, 6, 0.1, True)
bm = bmesh.new()
bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=12, radius=1)
bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z > 0.5], context="VERTS")
add("Bowl", bm, 7, 0.09, True)
# Parts that overlap: what is inside the shape goes
for i in range(8, 22):
    bm = bmesh.new()
    for _ in range(R.randint(2, 5)):
        kind = R.randrange(4)
        if kind == 0:
            bmesh.ops.create_icosphere(bm, subdivisions=3, radius=0.7, matrix=place())
        elif kind == 1:
            bmesh.ops.create_cube(bm, size=1, matrix=place())
        elif kind == 2:
            bmesh.ops.create_cone(bm, cap_ends=True, segments=16, radius1=0.6, radius2=0.2, depth=1.5, matrix=place())
        else:
            bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=10, radius=0.6, matrix=place())
    ob = add("Blob", bm, i, R.uniform(0.05, 0.12), i % 2 == 0)
    if i % 3 == 0:
        m = ob.modifiers.new("Smooth", "SMOOTH")
        m.factor = 0.6
        m.iterations = 5
    if i % 5 == 0:
        ob.scale = (1.3, 0.8, 1)
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.modifier_apply(modifier="Remesh")
bpy.ops.export_scene.gltf(filepath=out + "remesh.glb", export_format="GLB", export_apply=True)
