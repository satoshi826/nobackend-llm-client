# Bevel: profiles other than the round one, from hollow to square
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def box(x, y, size=(1, 1, 1)):
    bpy.ops.mesh.primitive_cube_add(location=(x, y, 0))
    o = bpy.context.object
    for v in o.data.vertices:
        v.co.x *= size[0]
        v.co.y *= size[1]
        v.co.z *= size[2]
    return o


def beveled(o, keep=None, **settings):
    m = o.modifiers.new("Bevel", "BEVEL")
    if keep:
        g = o.vertex_groups.new(name="edges")
        g.add([v.index for v in o.data.vertices if keep(v.co)], 1.0, "REPLACE")
        m.limit_method = "VGROUP"
        m.vertex_group = "edges"
    for k, v in settings.items():
        setattr(m, k, v)
    return o


for row, profile in enumerate((0.15, 0.25, 0.7, 1.0)):
    y = row * 7
    # A table top with a moulded rim
    beveled(box(0, y, (2, 1, 0.2)), lambda c: c.z > 0, width=0.15, segments=6, profile=profile)
    # A shelf with its two front corners shaped
    beveled(box(6, y, (1.5, 1, 0.1)), lambda c: c.y < 0, width=0.3, segments=3, profile=profile)
    # A plinth, every edge cut once
    beveled(box(11, y), width=0.2, segments=1, profile=profile)
    # A hexagonal post's cap
    bpy.ops.mesh.primitive_cylinder_add(vertices=6, location=(15, y, 0))
    beveled(bpy.context.object, lambda c: c.z > 0, width=0.25, segments=4, profile=profile)
    # A die, two segments at every corner
    beveled(box(19, y), width=0.3, segments=2, profile=profile)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-170.glb", export_apply=True, export_extras=True)
