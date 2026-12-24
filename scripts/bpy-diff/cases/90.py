# A mesh's first UV map holds each face on the whole image, the next copies the active one; UVs read and set by corner
import bpy, math, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
verts, faces = [], []
for n in (3, 4, 5, 6, 7):
    faces.append(tuple(range(len(verts), len(verts) + n)))
    verts += [(math.cos(i * math.tau / n) + n * 2.5, math.sin(i * math.tau / n), 0) for i in range(n)]
me = bpy.data.meshes.new("Faces")
me.from_pydata(verts, [], faces)
first = me.uv_layers.new(name="First")
out.append([[round(c, 4) for c in x.uv] for x in first.data])
first.data[0].uv = (0.7, 0.8)
second = me.uv_layers.new()
empty = me.uv_layers.new(name="Empty", do_init=False)
out.append([[l.name, l.active] for l in me.uv_layers])
second.uv[1].vector = (1, 0.5)
second.uv[2].vector.x = 0.25
out.append([[round(c, 4) for c in x.vector] for x in second.uv])
empty.uv.foreach_set("vector", [i / 50 for i in range(2 * len(me.loops))])
values = [0.0] * (2 * len(me.loops))
empty.data.foreach_get("uv", values)
out.append([round(v, 4) for v in values])
empty.data.foreach_set("uv", values[::-1])
empty.uv.foreach_get("vector", values)
out.append([round(v, 4) for v in values])
o = bpy.data.objects.new("Faces", me)
bpy.context.collection.objects.link(o)

# A picture on a mesh made by hand
img = bpy.data.images.new("Checks", 8, 8)
img.pixels.foreach_set([c for y in range(8) for x in range(8) for c in ((x / 7, y / 7, (x + y) % 2, 1))])
mat = bpy.data.materials.new("Checks")
mat.use_nodes = True
nodes = mat.node_tree.nodes
tex = nodes.new("ShaderNodeTexImage")
tex.image = img
mat.node_tree.links.new(tex.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
me.materials.append(mat)

bpy.context.scene["out"] = [str(x) for x in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "90.glb", export_format="GLB", export_extras=True)
