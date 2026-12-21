# Shader nodes: new nodes, their settings and sockets, links, color ramp stops, material.copy
import bpy
m = bpy.data.materials.new("Wood"); nt = m.node_tree
b = nt.nodes["Principled BSDF"]
coord = nt.nodes.new("ShaderNodeTexCoord"); mapping = nt.nodes.new("ShaderNodeMapping")
mapping.inputs["Scale"].default_value = (3.0, 3.0, 3.0)
nt.links.new(coord.outputs["Object"], mapping.inputs["Vector"])
wave = nt.nodes.new("ShaderNodeTexWave"); wave.wave_type = "RINGS"
nt.links.new(mapping.outputs["Vector"], wave.inputs["Vector"])
ramp = nt.nodes.new("ShaderNodeValToRGB")
ramp.color_ramp.elements[0].color = (0.42, 0.25, 0.12, 1.0)
e = ramp.color_ramp.elements.new(0.5)
m["color"] = [round(x, 4) for x in e.color]
m["info"] = " ".join(str(x) for x in [len(ramp.color_ramp.elements), wave.outputs["Fac"].name, wave.inputs[1].identifier, mapping.inputs["Scale"].default_value[1], nt.nodes.new("ShaderNodeTexWave").name, len(nt.links), ramp.color_ramp.interpolation, wave.bands_direction])
nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
nt.links.new(ramp.outputs["Color"], b.inputs["Base Color"])
nt.links.new(ramp.outputs["Alpha"], b.inputs["Base Color"])
m["links"] = len(nt.links)
w = bpy.context.scene.world
w.node_tree.nodes.remove(w.node_tree.nodes["Background"])
bpy.data.objects["Cube"].data.materials.append(m)
c = m.copy()
c["copied"] = " ".join(n.name for n in c.node_tree.nodes) + str(len(c.node_tree.links))
bpy.data.objects["Cube"].data.materials.append(c)
bpy.ops.export_scene.gltf(filepath="/tmp/nodecase_2.gltf", export_format="GLTF_SEPARATE", export_extras=True)
