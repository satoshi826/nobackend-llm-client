# The scene Blender starts with, whose cube is not the one an operator adds; the order of bpy.data and of the scene; and
# the names taken ones become: of UV maps, color attributes, modifiers, shader nodes and a bmesh's UV layers
import os

import bmesh
import bpy

out = {}
cube = bpy.data.objects["Cube"]
me = cube.data
out["cube"] = [[list(v.co) for v in me.vertices], [list(e.vertices) for e in me.edges], [list(p.vertices) for p in me.polygons]]
out["uvs"] = [[round(x, 4) for x in d.uv] for d in me.uv_layers[0].data]
out["scene"] = [o.name for o in bpy.context.scene.objects]
out["data"] = [bpy.data.objects.keys(), bpy.data.materials.keys()]

for name in ("b", "a", "B", "A", "c.002", "c.010", "c", "c", "_x", "Zed", "10", "9", "a b", "a.b", "C.001", "x-1", "x1", "x_1"):
    bpy.data.materials.new(name)
bpy.data.materials["b"].name = "zz"
out["materials"] = bpy.data.materials.keys()
bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=4, location=(3, 0, 0))
bpy.ops.mesh.primitive_cube_add(location=(6, 0, 0))
out["objects"] = [bpy.data.objects.keys(), [o.name for o in bpy.context.scene.objects]]

out["uv maps"] = [me.uv_layers.new(name=n).name for n in ("Foo", "Foo", "Foo.001", "UVMap", "Foo.7")]
out["colors"] = [me.color_attributes.new(n, "FLOAT_COLOR", "POINT").name for n in ("Foo", "A", "A", "A.001", "")]
out["modifiers"] = [cube.modifiers.new(n, "BEVEL").name for n in ("B", "B", "B.001")]
cube.modifiers[0].name = "B.001"
out["renamed"] = [m.name for m in cube.modifiers]
cube.modifiers.clear()
bm = bmesh.new()
out["bmesh"] = [bm.loops.layers.uv.new(n).name for n in ("Foo", "Foo", "Foo.001")] + [bm.loops.layers.uv.new().name, bm.loops.layers.uv.new().name]
bm.free()
nodes = bpy.data.materials["a"].node_tree.nodes
made = [nodes.new("ShaderNodeMix") for _ in range(4)]
made[3].name = "Mix"
out["nodes"] = [n.name for n in made]
while len(me.uv_layers) > 1:
    me.uv_layers.remove(me.uv_layers[-1])
while me.color_attributes:
    me.color_attributes.remove(me.color_attributes[0])

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "80.glb", export_format="GLB", export_extras=True)
