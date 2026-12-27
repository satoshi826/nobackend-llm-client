# Solidify with a negative thickness, flipped and not, on closed and open meshes with material offsets, and Bezier
# points whose aligned handles follow the one that is selected
import bpy
import bmesh

bpy.ops.wm.read_factory_settings(use_empty=True)
mats = [bpy.data.materials.new(n) for n in "AB"]
x = 0
for thickness in (0.2, -0.2):
    for opened, flip, even in ((0, 0, 0), (1, 0, 0), (1, 1, 0), (1, 0, 1), (1, 1, 1)):
        for offset in (-1, 0, 1):
            bpy.ops.mesh.primitive_cube_add(location=(x, thickness * 20, offset * 4))
            x += 3
            o = bpy.context.object
            for m in mats:
                o.data.materials.append(m)
            if opened:
                bm = bmesh.new()
                bm.from_mesh(o.data)
                bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z > 0.5], context="FACES_ONLY")
                bm.to_mesh(o.data)
            s = o.modifiers.new("Solidify", "SOLIDIFY")
            s.thickness, s.offset = thickness, offset
            s.use_flip_normals, s.use_even_offset = bool(flip), bool(even)
            s.material_offset, s.material_offset_rim = 1, 2

for i, kind in enumerate(("curve", "circle")):
    getattr(bpy.ops.curve, f"primitive_bezier_{kind}_add")(location=(i * 4, 12, 0))
    c = bpy.context.object
    p, q = c.data.splines[0].bezier_points[:2]
    if kind == "circle":
        p.handle_left_type = p.handle_right_type = "ALIGNED"
    p.co = (0.38, 0, 0.72)
    p.handle_left = (0.2, 0, 0.72)
    p.handle_right = (0.85, 0, 0.8)
    q.select_left_handle = False
    q.handle_left = (0.8, 0, 0.1)
    q.handle_right = (0.2, 0, 0.2)
    c.data.bevel_depth = 0.1

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-156.glb", export_apply=True)
