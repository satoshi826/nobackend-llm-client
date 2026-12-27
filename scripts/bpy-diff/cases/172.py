# Solidify: the thickness held back by the edges, normals by the edges' angles, and the rim alone
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def solid(name, x, y, verts, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = (x, y, 0)
    return o


def thick(o, **settings):
    m = o.modifiers.new("Solidify", "SOLIDIFY")
    for k, v in settings.items():
        setattr(m, k, v)
    return o


def awning(x, y):
    return solid("awning", x, y, [(0, 0, 0), (2, 0, 0), (1, 2, 0.3), (-1, 2, 1.5), (-2, 0, 2)],
                 [(0, 1, 2), (0, 2, 3), (0, 3, 4)])


def roof(x, y):
    return solid("roof", x, y, [(0, 0, 0), (4, 0, 0), (4, 4, 0), (0, 4, 0), (1, 1, 1)], [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)])


def steps(x, y):
    return solid("steps", x, y, [(0, 0, 0), (5, 0, 0), (8, 0, 0), (8.5, 0, 0), (0, 4, 0), (5, 4, 0), (8, 4, 0), (8.5, 4, 0)],
                 [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6)])


def tray(x, y):
    return solid("tray", x, y, [(0, 0, 0), (2, 0, 0), (2, 2, 0), (0, 2, 0), (-1, 2, 1), (-1, 0, 1), (4, 0, 0), (4, 2, 0)],
                 [(0, 1, 2, 3), (0, 3, 4, 5), (1, 6, 7, 2)])


# Quality normals
for i, make in enumerate((awning, roof, tray)):
    thick(make(i * 6, 0), thickness=0.3, use_quality_normals=True)
    thick(make(i * 6, 6), thickness=0.3, use_quality_normals=True, use_even_offset=True)

# Clamped by the shortest edges, to either side
thick(steps(0, 12), thickness=10, thickness_clamp=1)
thick(steps(10, 12), thickness=10, thickness_clamp=2, offset=0.5)
thick(roof(20, 12), thickness=10, thickness_clamp=1, use_even_offset=True)
thick(tray(26, 12), thickness=-4, thickness_clamp=1, offset=0)
o = steps(0, 18)
g = o.vertex_groups.new(name="g")
g.add([0, 4], 1.0, "REPLACE")
g.add([1, 5], 0.5, "REPLACE")
thick(o, thickness=10, thickness_clamp=1, vertex_group="g")

# The rim alone
thick(steps(0, 24), thickness=0.4, use_rim_only=True)
thick(tray(10, 24), thickness=0.4, use_rim_only=True, use_even_offset=True)
o = solid("grid", 17, 24, [(x, y, 0) for y in range(3) for x in range(3)], [(0, 1, 4, 3), (1, 2, 5, 4), (3, 4, 7, 6), (4, 5, 8, 7)])
o.vertex_groups.new(name="shell")
o.vertex_groups.new(name="rim")
for name in ("front", "side"):
    o.data.materials.append(bpy.data.materials.new(name))
thick(o, thickness=0.2, use_rim_only=True, shell_vertex_group="shell", rim_vertex_group="rim", material_offset_rim=1,
      edge_crease_rim=0.5)
bpy.ops.mesh.primitive_plane_add(location=(21, 24, 0))
thick(bpy.context.object, thickness=0.3, use_rim_only=True)
bpy.ops.mesh.primitive_plane_add(location=(24, 24, 0))
thick(bpy.context.object, thickness=0.3, use_rim_only=True, use_rim=False)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-172.glb", export_apply=True, export_extras=True)
