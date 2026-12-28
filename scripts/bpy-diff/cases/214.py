# Bevels wider than the faces have room for: what is left of the faces between is without a width, and smooth normals
# still come from it. And modifiers applied though they are hidden in the viewport
import bpy


def cube(x, size, cuts):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, 0, 0))
    o = bpy.context.object
    o.scale = size
    bpy.ops.object.transform_apply(location=False, scale=True)
    bpy.ops.object.shade_smooth()
    if cuts:
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.mesh.subdivide(number_cuts=cuts)
        bpy.ops.object.mode_set(mode="OBJECT")
    return o


for i, (size, cuts, width, segments) in enumerate((((0.6, 0.7, 0.16), 3, 0.04, 3), ((1, 1, 1), 3, 0.3, 1))):
    m = cube(i * 3, size, cuts).modifiers.new("Bevel", "BEVEL")
    m.width, m.segments, m.limit_method = width, segments, "ANGLE"

for i, kind in enumerate(("BEVEL", "SUBSURF", "SOLIDIFY")):
    o = cube(i * 3, (1, 1, 1), 0)
    o.location.y = 3
    m = o.modifiers.new("Hidden", kind)
    m.show_viewport = False
    bpy.ops.object.modifier_apply(modifier="Hidden")

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-214.glb", export_apply=True)
