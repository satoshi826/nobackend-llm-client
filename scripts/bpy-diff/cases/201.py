# The Subdivision Surface modifier on open meshes at its default boundary, whose corners stop short of the limit surface
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)

for i, (levels, quality) in enumerate([(None, None), (1, 1), (2, 3), (3, 3), (2, 5)]):
    for k, add in enumerate((bpy.ops.mesh.primitive_plane_add, lambda **a: bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=2, **a), lambda **a: bpy.ops.mesh.primitive_circle_add(vertices=5, fill_type="NGON", **a), lambda **a: bpy.ops.mesh.primitive_circle_add(vertices=5, fill_type="TRIFAN", **a))):
        add(location=(i * 3, k * 3, 0))
        ob = bpy.context.object
        ob.name = f"open_{i}_{k}"
        for v in ob.data.vertices:
            v.co.z = (v.index * 7 % 5) * 0.2
        m = ob.modifiers.new("Subdivision", "SUBSURF")
        if levels:
            m.levels = m.render_levels = levels
            m.quality = quality
# Creases on the border, of every edge and of some
for i, crease in enumerate((0.1, 0.4, 0.8, 1)):
    for k in range(2):
        bpy.ops.mesh.primitive_grid_add(x_subdivisions=2, y_subdivisions=2, location=(i * 3, 20 + k * 3, 0))
        ob = bpy.context.object
        ob.name = f"creased_{i}_{k}"
        for v in ob.data.vertices:
            v.co.z = (v.index * 7 % 5) * 0.2
        values = ob.data.attributes.new("crease_edge", "FLOAT", "EDGE").data
        for e in ob.data.edges:
            values[e.index].value = crease * (1 if k == 0 else (e.index * 3 % 4) / 3)
        m = ob.modifiers.new("Subdivision", "SUBSURF")
        m.levels = m.render_levels = 1 + i % 3
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-201.glb", export_apply=True)
