"""Points and normals to the last bit: the primitives, points moved by a matrix, objects placed one in another, normals
of faces without area, and edges made sharp by an angle that the faces meet at exactly"""
import bmesh, bpy, hashlib, math, os, struct
from mathutils import Euler, Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def bits(name, rows):
    values = [c + 0.0 for r in rows for c in r]
    out.append(f"{name} {len(values)} {hashlib.sha256(struct.pack(f'<{len(values)}f', *values)).hexdigest()[:16]}")


def points(name):
    bits(name, [v.co for v in bpy.context.object.data.vertices])


def bm_points(name, make):
    bm = bmesh.new()
    make(bm)
    bits(name, [v.co for v in bm.verts])
    bm.free()


mesh = bpy.ops.mesh
for n, r in ((3, 1), (7, 0.37), (16, 0.05), (48, 2.5)):
    mesh.primitive_cylinder_add(vertices=n, radius=r, depth=0.3)
    points("cylinder")
    mesh.primitive_cone_add(vertices=n, radius1=r, radius2=r / 3, depth=0.3)
    points("cone")
    mesh.primitive_circle_add(vertices=n, radius=r)
    points("circle")
    mesh.primitive_uv_sphere_add(segments=n, ring_count=n // 2 + 2, radius=r)
    points("sphere")
    mesh.primitive_torus_add(major_segments=n, minor_segments=n // 2 + 2, major_radius=r, minor_radius=r / 4)
    points("torus")
    mesh.primitive_grid_add(x_subdivisions=n, y_subdivisions=5, size=r)
    points("grid")
    mesh.primitive_ico_sphere_add(subdivisions=1 + n % 4, radius=r)
    points("icosphere")
    place = Matrix.LocRotScale((r, 0.2, 0.3), Euler((0.7, 0.1 * n, 0)), (1, r, 1))
    bm_points("cone", lambda bm: bmesh.ops.create_cone(bm, cap_ends=True, segments=n, radius1=r, radius2=r, depth=0.3, matrix=place))
    bm_points("rotated", lambda bm: (bmesh.ops.create_icosphere(bm, subdivisions=2, radius=r), bmesh.ops.rotate(bm, verts=bm.verts, cent=(0.1, 0.2, r), matrix=place.to_3x3())))
    bm_points("moved", lambda bm: (bmesh.ops.create_icosphere(bm, subdivisions=3, radius=r), bm.transform(place)))

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
above = None
for i in range(4):
    o = bpy.data.objects.new(f"Arm {i}", None)
    bpy.context.collection.objects.link(o)
    o.parent, o.location, o.rotation_euler, o.scale = above, (1.1, 0.2, i), (0.3 * i, 0.2, 0.7), (1, 0.7, 0.3 * i + 0.1)
    bpy.context.view_layer.update()
    bits("placed", o.matrix_world)
    above = o

# Faces without area point up, and still weigh in the vertices beside them
square = [(0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1)]
for name, co, faces in (
    ("line", [(0, 0, 0), (1, 0, 0), (1, 0, 0), (0, 0, 0)], [(0, 1, 2, 3)]),
    ("point", [(1, 2, 3)] * 3, [(0, 1, 2)]),
    ("thin", square + [(0, 0, 1), (1, 0, 1)], [(0, 1, 2, 3), (3, 2, 5, 4)]),
    ("folded", square + [(0, 0, 1), (1, 0, 1), (0, 1, 1), (1, 1, 1)], [(0, 1, 2, 3), (3, 2, 5, 4), (4, 5, 7, 6)]),
):
    me = bpy.data.meshes.new(name)
    me.from_pydata(co, [], faces)
    me.shade_smooth()
    out.append(str([name, *([[round(c, 4) + 0.0 for c in x.vector] for x in s] for s in (me.polygon_normals, me.vertex_normals, me.corner_normals)), [[round(c, 4) + 0.0 for c in p.normal] for p in me.polygons]]))

# Sides that meet at the very angle: rounding decides which edges are sharp
for k, (n, degrees) in enumerate(((12, 30), (8, 45), (6, 60), (24, 15), (36, 10))):
    for turn in range(3):
        mesh.primitive_cylinder_add(vertices=n, radius=0.4, depth=1, location=(k, turn, 0))
        me = bpy.context.object.data
        me.transform(Matrix.Rotation(0.3 * turn, 4, "X") @ Matrix.Rotation(0.2 * turn, 4, "Z"))
        me.shade_smooth()
        me.set_sharp_from_angle(angle=math.radians(degrees))
        out.append(f"sharp {n} {turn} " + "".join(str(int(e.use_edge_sharp)) for e in me.edges))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "92.glb", export_format="GLB", export_extras=True)
