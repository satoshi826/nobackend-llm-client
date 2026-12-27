# The face a bevel's corners take their UVs from: small widths, tapered boxes, faces cut into triangles, a gear with
# selected teeth, and points that all but touch the corner of a face
import bpy, math
from mathutils import Euler, Vector

x = 0


def place(o, width, segments=1, method="NONE"):
    global x
    o.location.x = x
    x += 3
    m = o.modifiers.new("Bevel", "BEVEL")
    m.width, m.segments, m.limit_method = width, segments, method


def cube(size, top=1.0):
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = bpy.context.object
    for v in o.data.vertices:
        k = top if v.co.z > 0 else 1
        v.co = (v.co.x * size[0] * k, v.co.y * size[1] * k, v.co.z * size[2])
    return o


place(cube((2.1, 0.85, 0.22)), 0.05, 3)
place(cube((1, 1, 1)), 0.005)
place(cube((1, 0.7, 1), 0.5), 0.005)
place(cube((1, 0.7, 1), 0.5), 0.02)

# A box turned, each face apart in the map, some of them in two triangles
corners = [(-1, -1, -1), (1, -1, -1), (1, 1, -1), (-1, 1, -1), (-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)]
faces = [(4, 5, 6), (0, 3, 2, 1), (0, 1, 5), (1, 2, 6, 5), (0, 5, 4), (2, 3, 7, 6), (4, 6, 7), (3, 0, 4, 7)]
for i, (width, segments) in enumerate(((0.05, 1), (0.05, 2), (0.1, 1))):
    me = bpy.data.meshes.new("Cut")
    turn = Euler((0.4 + i, 0.3, 0.2 - i)).to_matrix()
    me.from_pydata([turn @ Vector(c) for c in corners], [], faces)
    uv = me.uv_layers.new(name="UVMap").data
    for p in me.polygons:
        for k, l in enumerate(p.loop_indices):
            uv[l].uv = (p.index / 8 + k / 40, (k * k % 5) / 5)
    o = bpy.data.objects.new("Cut", me)
    bpy.context.collection.objects.link(o)
    place(o, width, segments, "ANGLE")

for pull in (0, 0.18):
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=1, depth=0.4)
    o = bpy.context.object
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_mode(type="FACE")
    bpy.ops.mesh.select_all(action="DESELECT")
    bpy.ops.object.mode_set(mode="OBJECT")
    around = sorted((p for p in o.data.polygons if abs(p.normal.z) < 0.1), key=lambda p: math.atan2(p.center.y, p.center.x))
    for i, p in enumerate(around):
        p.select = i % 2 == 0
    if pull:
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.extrude_faces_move(TRANSFORM_OT_shrink_fatten={"value": pull})
        bpy.ops.object.mode_set(mode="OBJECT")
    place(o, 0.03, 1, "ANGLE")

# The ends of a single strip on an icosphere, each face apart in the map
for edge in (30, 71):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2)
    o = bpy.context.object
    for p in o.data.polygons:
        for k, l in enumerate(p.loop_indices):
            o.data.uv_layers.active.data[l].uv = (p.index / 80 + k / 300, (k * k % 5) / 5)
    o.vertex_groups.new(name="Edge").add(list(o.data.edges[edge].vertices), 1, "REPLACE")
    place(o, 0.05, 1, "VGROUP")
    o.modifiers["Bevel"].vertex_group = "Edge"

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-213.glb", export_apply=True)
