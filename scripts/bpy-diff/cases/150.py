# Shrinkwrap: each way to the target and each side of it, in objects moved, turned and scaled, by a group and culled
import bpy
import random

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=9, location=(0.3, 0.1, 0.2), rotation=(0.3, 0.2, 0))
target = bpy.context.object
target.scale = (1.5, 1, 0.7)
bpy.ops.mesh.primitive_cube_add(size=0.6, location=(0.4, 0.3, 1.3))
second = bpy.context.object
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=1.4)
source = bpy.context.object
source.scale.z = 0.9
rnd = random.Random(4)
for v in source.data.vertices:
    v.co = [c * rnd.uniform(0.4, 1.2) + 0.01 for c in v.co]
group = source.vertex_groups.new(name="Upper")
group.add([v.index for v in source.data.vertices if v.co.z > 0.3], 0.7, "REPLACE")

out = []


def wrapped(**settings):
    m = source.modifiers.new("Shrinkwrap", "SHRINKWRAP")
    m.target = target
    for k, v in settings.items():
        setattr(m, k, v)
    me = source.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out.append(repr([list(settings.values()), [[round(x, 3) + 0.0 for x in v.co] for v in me.vertices]]))
    source.modifiers.remove(m)


for method in ("NEAREST_SURFACEPOINT", "TARGET_PROJECT"):
    for mode in ("ON_SURFACE", "INSIDE", "OUTSIDE", "OUTSIDE_SURFACE", "ABOVE_SURFACE"):
        wrapped(wrap_method=method, wrap_mode=mode, offset=0.05)
wrapped(wrap_method="NEAREST_VERTEX", offset=-0.1)
wrapped(vertex_group="Upper")
wrapped(vertex_group="Upper", invert_vertex_group=True)
both = {"wrap_method": "PROJECT", "use_negative_direction": True, "offset": 0.02}
wrapped(**both)
wrapped(**both, use_project_z=True, auxiliary_target=second)
wrapped(**both, use_project_x=True, use_project_y=True, project_limit=0.4)
wrapped(**both, use_project_z=True, cull_face="BACK", use_invert_cull=True)
wrapped(**both, use_project_z=True, cull_face="FRONT", wrap_mode="ABOVE_SURFACE")

# A cloth on a table that a script would make
bpy.ops.mesh.primitive_grid_add(x_subdivisions=20, y_subdivisions=20, size=4, location=(0, 0, 2))
cloth = bpy.context.object
m = cloth.modifiers.new("Wrap", "SHRINKWRAP")
m.target = target
m.wrap_method = "PROJECT"
m.use_project_z = True
m.use_negative_direction = True
m.use_positive_direction = False
m.offset = 0.03
bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-150.glb", export_extras=True, export_apply=True)
