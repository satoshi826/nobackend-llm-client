import json
import math
import os

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def r(v):
    return [round(x, 3) + 0.0 for x in v]


def finish(name, bm, x, slots=3):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for i in range(slots):
        m = bpy.data.materials.get(f"m{i}") or bpy.data.materials.new(f"m{i}")
        me.materials.append(m)
    o = bpy.data.objects.new(name, me)
    o.location.x = x
    bpy.context.collection.objects.link(o)
    out.append([name, sorted([p.material_index, p.use_smooth, sorted(r(me.vertices[v].co) for v in p.vertices)] for p in me.polygons)])
    return o


def cube():
    bm = bmesh.new()
    bm.loops.layers.uv.new("UVMap")
    bmesh.ops.create_cube(bm, size=2, calc_uvs=True)
    bm.normal_update()
    for i, f in enumerate(bm.faces):
        f.material_index = i % 3
    return bm


# The walls of an extrusion have the texture of the faces beside them
bm = cube()
made = bmesh.ops.extrude_face_region(bm, geom=[f for f in bm.faces if f.normal.z > 0.9])
bmesh.ops.translate(bm, verts=[v for v in made["geom"] if isinstance(v, bmesh.types.BMVert)], vec=(0, 0, 1))
finish("Region", bm, 0)
bm = cube()
bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z > 0.9], context="FACES_ONLY")
made = bmesh.ops.extrude_edge_only(bm, edges=[e for e in bm.edges if e.is_boundary])
bmesh.ops.translate(bm, verts=[v for v in made["geom"] if isinstance(v, bmesh.types.BMVert)], vec=(0, 0, 0.5))
finish("Rim", bm, 3)
bm = cube()
bmesh.ops.spin(bm, geom=[f for f in bm.faces if f.normal.x > 0.9], cent=(0, 3, 0), axis=(0, 0, 1), angle=1.2, steps=3)
finish("Spin", bm, 6)
# A bevel's faces have the first material, unless told another
for i, kw in enumerate(({}, {"material": 2})):
    bm = cube()
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.2, segments=2, profile=0.5, affect="EDGES", **kw)
    finish(f"Bevel {i}", bm, 9 + 3 * i)
# Corners that become one keep the last one's UVs
bm = bmesh.new()
bm.loops.layers.uv.new("UVMap")
bmesh.ops.create_grid(bm, x_segments=3, y_segments=3, size=1, calc_uvs=True)
bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.7)
finish("Doubles", bm, 15)
bm = cube()
bm.verts.ensure_lookup_table()
top = [v for v in bm.verts if v.co.z > 0]
bmesh.ops.weld_verts(bm, targetmap={v: top[0] for v in top[1:]}, use_centroid=True)
finish("Pyramid", bm, 18)
# A Screw of a profile with faces, whose looks go on around it
for i, kw in enumerate(({}, {"use_merge_vertices": True, "merge_threshold": 1.5}, {"angle": 2 * math.pi})):
    me = bpy.data.meshes.new("Profile")
    me.from_pydata([(1, 0, 0), (2, 0, 0), (2, 0, 1), (1, 0, 1), (1, 0, 2), (2, 0, 2.5)], [], [(0, 1, 2, 3), (3, 2, 5, 4)])
    me.uv_layers.new(name="UVMap").uv.foreach_set("vector", [x for k in range(8) for x in (k * 0.1, k * 0.01)])
    for name in ("m0", "m1"):
        me.materials.append(bpy.data.materials[name])
    me.polygons[1].material_index = 1
    me.polygons[1].use_smooth = True
    o = bpy.data.objects.new(f"Screw {i}", me)
    o.location.x = 22 + 5 * i
    bpy.context.collection.objects.link(o)
    s = o.modifiers.new("Screw", "SCREW")
    s.steps, s.angle = 4, 1.2
    for k, v in kw.items():
        setattr(s, k, v)
b = bpy.data.objects.new("Slab", bpy.data.meshes.new("Slab"))
bm = cube()
bm.to_mesh(b.data)
bpy.context.collection.objects.link(b)
b.location.x = 40
for i in range(3):
    b.data.materials.append(bpy.data.materials[f"m{i}"])
m = b.modifiers.new("Bevel", "BEVEL")
m.width, m.segments, m.material = 0.2, 2, 5
# A turned object keeps its rotation in another kind
for i, (a, c) in enumerate((("XYZ", "QUATERNION"), ("ZYX", "AXIS_ANGLE"), ("XYZ", "YXZ"))):
    o = bpy.data.objects.new(f"{a} {c}", b.data)
    bpy.context.collection.objects.link(o)
    o.location = (i * 4, 8, 0)
    o.rotation_mode = a
    o.rotation_euler = (0.5, 2.2, -3.9)
    o.rotation_mode = c
    out.append([r(o.rotation_quaternion), r(o.rotation_axis_angle), r(o.rotation_euler)])
    o.rotation_mode = "ZXY"
    out.append([r(o.rotation_quaternion), r(o.rotation_axis_angle), r(o.rotation_euler)])

bpy.context.scene["out"] = json.dumps(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "106.glb", export_format="GLB", export_extras=True)
