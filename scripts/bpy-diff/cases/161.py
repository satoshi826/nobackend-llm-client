# The Cast modifier: meshes pushed toward a sphere, a cylinder and a box, part of the way, within a radius, at a size,
# on some axes, about another object in its own axes, and by a vertex group
import bpy
import math

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def block(x, y, stretch=(1.0, 0.7, 0.5), shift=0.0):
    """A cube cut into squares, away from its origin by shift"""
    bpy.ops.mesh.primitive_cube_add()
    obj = bpy.context.object
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=4, use_grid_fill=True)
    for v in bm.verts:
        for k in range(3):
            v.co[k] *= stretch[k]
        v.co.x += shift
    bm.to_mesh(obj.data)
    bm.free()
    obj.location = (x, y, 0)
    return obj


def cast(obj, **settings):
    m = obj.modifiers.new("Cast", "CAST")
    for k, v in settings.items():
        setattr(m, k, v)
    return m


for i, kind in enumerate(("SPHERE", "CYLINDER", "CUBOID")):
    y = i * 4
    cast(block(0, y), cast_type=kind, factor=1.0)
    cast(block(3, y, shift=0.3), cast_type=kind, factor=0.6)
    cast(block(6, y), cast_type=kind, factor=1.0, radius=1.0)
    cast(block(9, y), cast_type=kind, factor=0.8, radius=1.1, use_radius_as_size=False, size=1.6)
    cast(block(12, y), cast_type=kind, factor=0.8, use_radius_as_size=False)
    cast(block(15, y), cast_type=kind, factor=-0.5, use_x=False)
    cast(block(18, y), cast_type=kind, factor=1.5, use_y=False, use_z=False)

    center = bpy.data.objects.new(f"center{kind}", None)
    scene.collection.objects.link(center)
    center.location = (21.4, y + 0.2, 0.1)
    center.rotation_euler = (0.2, 0.3, 0.8)
    center.scale = (1.5, 1.0, 0.8)
    cast(block(21, y), cast_type=kind, factor=1.0, object=center)
    other = block(24, y)
    other.rotation_euler = (0, 0, -0.4)
    mark = center.copy()
    mark.location = (24.4, y + 0.2, 0.1)
    scene.collection.objects.link(mark)
    cast(other, cast_type=kind, factor=1.0, object=mark, use_transform=True)
    near = mark.copy()
    near.location = (27.4, y + 0.2, 0.1)
    scene.collection.objects.link(near)
    cast(block(27, y), cast_type=kind, factor=0.7, object=near, use_transform=True, radius=1.0)

    for j, invert in enumerate((False, True)):
        obj = block(30 + j * 3, y)
        group = obj.vertex_groups.new(name="top")
        for v in obj.data.vertices:
            if v.co.z > -0.1:
                group.add([v.index], min(1.0, v.co.z + 0.5), "REPLACE")
        cast(obj, cast_type=kind, factor=1.0, vertex_group="top", invert_vertex_group=invert)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-161.glb", export_apply=True)
