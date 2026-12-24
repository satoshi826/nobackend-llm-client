"""What the group named glTF Material Output adds to a material: the thickness of glass, whose inside a Volume Absorption
colors, and occlusion"""
import bpy, os

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
FLOAT = "NodeSocketFloat"


def group(name="glTF Material Output", inputs=("Occlusion", "Thickness")):
    g = bpy.data.node_groups.get(name)
    if g is None:
        g = bpy.data.node_groups.new(name, "ShaderNodeTree")
        for n in inputs:
            s = g.interface.new_socket(n, in_out="INPUT", socket_type=FLOAT)
            s.default_value = 1.0 if n == "Occlusion" else 0.0
    return g


def material(name, thickness=None, transmission=1.0, density=None, color=(1, 0.5, 0.2, 1), tree=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Transmission Weight"].default_value = transmission
    bsdf.inputs["IOR"].default_value = 1.45
    if thickness is not None:
        n = nt.nodes.new("ShaderNodeGroup")
        n.node_tree = tree or group()
        n.inputs["Thickness"].default_value = thickness
        out.append([n.name, n.bl_idname, n.type, [(i.name, i.identifier, i.type, round(i.default_value, 4)) for i in n.inputs], n.node_tree.name])
    if density is not None:
        v = nt.nodes.new("ShaderNodeVolumeAbsorption")
        v.inputs["Color"].default_value = color
        v.inputs["Density"].default_value = density
        nt.links.new(v.outputs["Volume"], nt.nodes["Material Output"].inputs["Volume"])
    bpy.ops.mesh.primitive_cube_add(size=1, location=(len(bpy.data.materials) * 1.5, 0, 0))
    bpy.context.object.data.materials.append(m)
    return m


def picture(m, name, value):
    im = bpy.data.images.new(name, 4, 4)
    im.colorspace_settings.name = "Non-Color"
    im.pixels = [value, 0.25, 0.75, 1.0] * 16
    n = m.node_tree.nodes.new("ShaderNodeTexImage")
    n.image = im
    return n


material("Thin")
material("Thick", 0.3)
material("Zero", 0.0)
material("Colored", 0.3, density=0.5)
material("Clear", 0.3, density=0.0)
material("No group", density=0.5)
material("Not glass", 0.3, 0.0, 0.5)
material("Settings", 0.2, tree=group("gltf settings", ("Thickness",)))
material("Other", 0.2, tree=group("Something", ("Thickness",)))
m = material("Occluded", 0.1)
m.node_tree.links.new(picture(m, "Shade", 0.5).outputs["Color"], m.node_tree.nodes["Group"].inputs["Occlusion"])
m = material("Uneven", 0.1)
m.node_tree.links.new(picture(m, "Depth", 0.6).outputs["Color"], m.node_tree.nodes["Group"].inputs["Thickness"])
m = material("By value", 0.1, density=2)
v = m.node_tree.nodes.new("ShaderNodeValue")
v.outputs[0].default_value = 0.7
m.node_tree.links.new(v.outputs[0], m.node_tree.nodes["Group"].inputs["Thickness"])

g = bpy.data.node_groups["glTF Material Output"]
out.append([g.type, g.bl_idname, g.users, len(g.nodes), len(g.links), [(i.name, i.in_out, i.socket_type, i.item_type, i.default_value) for i in g.interface.items_tree], bpy.data.node_groups.keys()])
copy = bpy.data.materials["Thick"].copy()
out.append([copy.node_tree.nodes["Group"].node_tree == g, g.users])
g.interface.new_socket("Later", in_out="INPUT", socket_type="NodeSocketColor")
out.append([(i.name, i.identifier) for i in copy.node_tree.nodes["Group"].inputs])

bpy.context.scene["out"] = [str(o) for o in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "95.glb", export_format="GLB", export_extras=True)
