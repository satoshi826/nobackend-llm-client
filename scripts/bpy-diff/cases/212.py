# UVs of thick sheets that are smoothed: the side that shows the texture's back is apart from the front and the rim
import bpy, math

for i, (make, options) in enumerate((
    (bpy.ops.mesh.primitive_grid_add, dict(x_subdivisions=4, y_subdivisions=4)),
    (bpy.ops.mesh.primitive_cylinder_add, dict(vertices=8, end_fill_type="NOTHING")),
    (bpy.ops.mesh.primitive_cylinder_add, dict(vertices=8, end_fill_type="NOTHING")),
)):
    make(location=(i * 3, 0, 0), **options)
    o = bpy.context.object
    turn = 0.3 + i
    for l in o.data.uv_layers.active.data:
        u, v = l.uv
        l.uv = (0.5 + (u * math.cos(turn) - v * math.sin(turn)) * 0.37, 0.5 + (u * math.sin(turn) + v * math.cos(turn)) * 0.41)
    o.modifiers.new("Solidify", "SOLIDIFY").thickness = 0.05
    if i == 2:
        bpy.ops.object.modifier_apply(modifier="Solidify")
    o.modifiers.new("Subdivision", "SUBSURF").levels = 2

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-212.glb", export_apply=True)
