# The Laplacian Smooth modifier: a bumpy ball and an open sheet with a factor above and below 0, the border factor, several
# iterations, with and without normalizing and volume preserving, on some axes, by a vertex group, and on wires
import bpy
import bmesh
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def bumpy(bm):
    for v in bm.verts:
        v.co *= 1 + 0.12 * math.sin(7 * v.co.x + 1) * math.sin(5 * v.co.y + 2) * math.cos(6 * v.co.z)


def ball(name, x, y):
    """Quads and triangles, none of them flat"""
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=10)
    obj = bpy.context.object
    obj.name = name
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bumpy(bm)
    bm.to_mesh(obj.data)
    bm.free()
    obj.location = (x, y, 0)
    return obj


def cloth(name, x, y):
    """An open sheet with a wrinkled surface and a ragged border"""
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=8, y_subdivisions=8, size=2)
    obj = bpy.context.object
    obj.name = name
    for v in obj.data.vertices:
        v.co.z = 0.15 * math.sin(5 * v.co.x + 1) * math.cos(4 * v.co.y) + 0.3 * (1 - v.co.x ** 2)
        v.co.x += 0.05 * math.sin(9 * v.co.y)
    obj.location = (x, y, 0)
    return obj


def smooth(obj, **settings):
    m = obj.modifiers.new("LaplacianSmooth", "LAPLACIANSMOOTH")
    for k, v in settings.items():
        setattr(m, k, v)
    return m


for row, make in enumerate((ball, cloth)):
    y = row * 4
    smooth(make(f"plain{row}", 0, y), lambda_factor=1.0, lambda_border=0.5)
    smooth(make(f"kept{row}", 3, y), lambda_factor=2.0, lambda_border=1.0, iterations=4)
    smooth(make(f"shrunk{row}", 6, y), lambda_factor=2.0, use_volume_preserve=False, iterations=3)
    smooth(make(f"unnormalized{row}", 9, y), lambda_factor=0.4, lambda_border=0.3, use_normalized=False, use_volume_preserve=False)
    smooth(make(f"sharpened{row}", 12, y), lambda_factor=-0.3, lambda_border=-0.1, iterations=2, use_volume_preserve=False)
    smooth(make(f"flat_x{row}", 15, y), lambda_factor=1.5, use_x=False, iterations=2)
    smooth(make(f"only_z{row}", 18, y), lambda_factor=1.5, use_x=False, use_y=False, use_volume_preserve=False)
    for j, invert in enumerate((False, True)):
        obj = make(f"held{row}{j}", 21 + j * 3, y)
        group = obj.vertex_groups.new(name="side")
        for v in obj.data.vertices:
            if v.co.x > -0.4:
                group.add([v.index], min(1.0, v.co.x + 0.4), "REPLACE")
        smooth(obj, lambda_factor=3.0, lambda_border=1.0, vertex_group="side", invert_vertex_group=invert)

# A zigzag of edges and a vertex on nothing
mesh = bpy.data.meshes.new("wire")
mesh.from_pydata([(i * 0.3, (i % 2) * 0.4, 0) for i in range(7)] + [(1, 1, 1)], [(i, i + 1) for i in range(6)], [])
wire = bpy.data.objects.new("wire", mesh)
scene.collection.objects.link(wire)
smooth(wire, lambda_factor=1.0, lambda_border=2.0, use_volume_preserve=False)
read = [tuple(round(c, 4) for c in v.co) for v in wire.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices]
scene["wire"] = repr(read)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-164.glb", export_apply=True, export_extras=True)
