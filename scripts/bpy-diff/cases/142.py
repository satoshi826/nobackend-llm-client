# object.bake with many samples: a pixel that a pattern's edge goes through has the mean of what is in it
# Pictures within 1.5 in the mean and 32 at most
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 256
for i, (kind, values) in enumerate({"Checker": {"Scale": 5.3}, "Magic": {"Scale": 1.7}, "Wave": {"Scale": 1.1}, "Brick": {"Scale": 2.0, "Mortar Size": 0.06, "Color2": (0.8, 0.8, 0.8, 1)}}.items()):
    bpy.ops.mesh.primitive_plane_add(size=1, location=(2 * i, 0, 0))
    m = bpy.data.materials.new(kind)
    bpy.context.object.data.materials.append(m)
    nt = m.node_tree
    n = nt.nodes.new("ShaderNodeTex" + kind)
    for k, v in values.items():
        n.inputs[k].default_value = v
    t = nt.nodes.new("ShaderNodeTexImage")
    t.image = bpy.data.images.new(m.name, 48, 48)
    nt.nodes.active = t
    base = nt.nodes["Principled BSDF"].inputs["Base Color"]
    nt.links.new(n.outputs["Color"], base)
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, margin=0)
    nt.links.new(t.outputs["Color"], base)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-142.glb")
