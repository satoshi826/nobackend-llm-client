# Bevel of vertices: corners cut off and rounded, by distance and by percent, on closed and open surfaces
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def solid(name, x, y, verts, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = (x, y, 0)
    return o


def box(name, x, y, sx=1, sy=1, sz=1):
    verts = [(i * sx, j * sy, k * sz) for i in (-1, 1) for j in (-1, 1) for k in (-1, 1)]
    return solid(name, x, y, verts, [(0, 1, 3, 2), (2, 3, 7, 6), (6, 7, 5, 4), (4, 5, 1, 0), (2, 6, 4, 0), (7, 3, 1, 5)])


def pyramid(name, x, y):
    return solid(name, x, y, [(0, 0, 0), (4, 0, 0), (4, 4, 0), (0, 4, 0), (1, 2, 2)],
                 [(0, 3, 2, 1), (0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)])


def beveled(o, **settings):
    m = o.modifiers.new("Bevel", "BEVEL")
    m.affect = "VERTICES"
    for k, v in settings.items():
        setattr(m, k, v)
    return o


for row, segments in enumerate((1, 2, 3, 4, 6)):
    y = row * 8
    # A die with its corners cut or rounded
    beveled(box("die", 0, y), width=0.5, segments=segments)
    # A crate, longer than high
    beveled(box("crate", 4, y, 1, 2, 0.5), width=0.4, segments=segments)
    # A tent roof
    beveled(pyramid("roof", 7, y), width=0.6, segments=segments)
    beveled(pyramid("roof-percent", 12, y), offset_type="PERCENT", width_pct=30, segments=segments)
    # A floor plate of four tiles, open all around
    beveled(solid("tiles", 17, y, [(x, z, 0) for z in range(3) for x in range(3)],
                  [(0, 1, 4, 3), (1, 2, 5, 4), (3, 4, 7, 6), (4, 5, 8, 7)]), width=0.3, segments=segments)

# Only the top corners, from a group, with hollow profiles on a single face
o = box("top", 0, -6)
g = o.vertex_groups.new(name="top")
g.add([v.index for v in o.data.vertices if v.co.z > 0], 1.0, "REPLACE")
beveled(o, width=0.4, segments=2, limit_method="VGROUP", vertex_group="top")
for i, profile in enumerate((0.25, 0.8)):
    beveled(solid("sail", 4 + i * 3, -6, [(0, 0, 0), (2, 0, 0), (0, 2, 0)], [(0, 1, 2)]), width=0.5, segments=4, profile=profile)

# With UVs: the primitives, their corners cut, and a die rounded once
for i, make in enumerate((bpy.ops.mesh.primitive_cube_add, bpy.ops.mesh.primitive_cone_add,
                          bpy.ops.mesh.primitive_ico_sphere_add, bpy.ops.mesh.primitive_grid_add)):
    make(location=(i * 4, -12, 0), **({"vertices": 7} if i == 1 else {}))
    beveled(bpy.context.object, width=0.2, segments=1)
bpy.ops.mesh.primitive_cube_add(location=(16, -12, 0))
beveled(bpy.context.object, width=0.5, segments=2)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-171.glb", export_apply=True, export_extras=True)
