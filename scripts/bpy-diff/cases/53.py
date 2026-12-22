# The Boolean's materials: TRANSFER brings the cutter's, INDEX keeps the slot numbers
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")
M = {}
for i, n in enumerate("ABCD"):
    M[n] = bpy.data.materials.new(n)
    M[n].use_nodes = True
    M[n].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (i / 4, 0.5, 1 - i / 4, 1)


def cube(x, y, z, materials, index):
    bpy.ops.mesh.primitive_cube_add(location=(x, y, z))
    o = bpy.context.object
    for m in materials:
        o.data.materials.append(M[m])
    for p in o.data.polygons:
        p.material_index = index[p.index % len(index)]
    return o


row = 0
for own, cutter, a, b in (("A", "B", [0], [0]), ("AB", "BC", [0, 1], [1, 0]), ("", "CD", [0], [1]), ("ABC", "D", [2, 1], [0]), ("AB", "ABCD", [0, 1], [3, 2, 1, 0])):
    for col, (mode, op) in enumerate((("TRANSFER", "DIFFERENCE"), ("INDEX", "UNION"), ("TRANSFER", "INTERSECT"), ("INDEX", "DIFFERENCE"))):
        target = cube(col * 5, row * 5, 0, own, a)
        tool = cube(col * 5 + 0.7, row * 5 + 0.6, 0.9, cutter, b)
        m = target.modifiers.new("Cut", "BOOLEAN")
        m.object = tool
        m.operation = op
        m.material_mode = mode
        if col % 2 == 0:
            bpy.context.view_layer.objects.active = target
            bpy.ops.object.modifier_apply(modifier="Cut")
            bpy.data.objects.remove(tool)
        else:
            depsgraph = bpy.context.evaluated_depsgraph_get()
            target.data = bpy.data.meshes.new_from_object(target.evaluated_get(depsgraph))
            target.modifiers.clear()
            tool.location.z += 4
    row += 1
bpy.ops.export_scene.gltf(filepath=out + "materials.glb")
