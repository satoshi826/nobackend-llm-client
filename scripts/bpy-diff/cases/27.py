# Shader nodes: the exporter leaves out a linked input's factor; nodes.clear, nodes.remove and an Emission surface
import bpy, json
def mk(name, f):
    m = bpy.data.materials.new(name); nt = m.node_tree; f(nt)
    bpy.ops.mesh.primitive_cube_add(); bpy.context.object.data.materials.append(m)
def a(nt):
    b = nt.nodes["Principled BSDF"]; b.inputs["Base Color"].default_value = (0.1, 0.5, 0.2, 1); b.inputs["Roughness"].default_value = 0.3
    r = nt.nodes.new("ShaderNodeValToRGB"); w = nt.nodes.new("ShaderNodeTexWave")
    nt.links.new(w.outputs["Fac"], r.inputs["Fac"]); nt.links.new(r.outputs["Color"], b.inputs["Base Color"])
def b_(nt):
    b = nt.nodes["Principled BSDF"]; b.inputs["Metallic"].default_value = 0.6
    n = nt.nodes.new("ShaderNodeTexNoise"); bm = nt.nodes.new("ShaderNodeBump")
    nt.links.new(n.outputs["Fac"], bm.inputs["Height"]); nt.links.new(bm.outputs["Normal"], b.inputs["Normal"])
    nt.links.new(n.outputs["Fac"], b.inputs["Roughness"])
def c(nt):
    nt.nodes.clear(); o = nt.nodes.new("ShaderNodeOutputMaterial"); b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (0.9, 0.1, 0.1, 1); nt.links.new(b.outputs["BSDF"], o.inputs["Surface"])
def d(nt):
    nt.nodes.remove(nt.nodes["Principled BSDF"]); e = nt.nodes.new("ShaderNodeEmission")
    e.inputs["Color"].default_value = (0, 0, 1, 1); nt.links.new(e.outputs[0], nt.nodes["Material Output"].inputs[0])
mk("A", a); mk("B", b_); mk("C", c); mk("D", d)
bpy.ops.export_scene.gltf(filepath="/tmp/nodecase_1.gltf", export_format="GLTF_SEPARATE")
print("MATS", json.dumps(json.load(open("/tmp/nodecase_1.gltf")).get("materials")))
m = bpy.data.materials["C"].node_tree
print("C", [n.name for n in m.nodes], [n.location[:] for n in m.nodes])
w = bpy.data.materials["A"].node_tree.nodes["Wave Texture"]
print("WAVE", [(s.name, s.identifier, s.type, s.enabled) for s in w.inputs], [(s.name, s.type) for s in w.outputs])
