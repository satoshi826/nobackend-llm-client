# Data-blocks without users, which a .blend file does not get, and what they alone use, which it does
import bpy

D = bpy.data
new = {
    "meshes": D.meshes.new,
    "curves": lambda n: D.curves.new(n, "CURVE"),
    "materials": D.materials.new,
    "images": lambda n: D.images.new(n, 4, 4),
    "node_groups": lambda n: D.node_groups.new(n, "GeometryNodeTree"),
    "objects": lambda n: D.objects.new(n, None),
    "collections": D.collections.new,
    "worlds": D.worlds.new,
    "cameras": D.cameras.new,
    "lights": lambda n: D.lights.new(n, "POINT"),
    "textures": lambda n: D.textures.new(n, "CLOUDS"),
    "actions": D.actions.new,
    "armatures": D.armatures.new,
    "lattices": D.lattices.new,
    "metaballs": D.metaballs.new,
}
for kind, make in new.items():
    make(f"Bare {kind}")
    make(f"Fake {kind}").use_fake_user = True


def linked(name, data):
    o = D.objects.new(name, data)
    bpy.context.collection.objects.link(o)
    return o


# What only something without users uses
me = D.meshes.new("Chain")
me.materials.append(D.materials.new("Chain material"))
outer = D.node_groups.new("Chain outer", "GeometryNodeTree")
outer.nodes.new("GeometryNodeGroup").node_tree = D.node_groups.new("Chain inner", "GeometryNodeTree")
o = D.objects.new("Chain object", D.meshes.new("Chain object mesh"))
o.animation_data_create().action = D.actions.new("Chain action")
c = D.collections.new("Chain collection")
c.objects.link(D.objects.new("Chain collection object", None))
c.children.link(D.collections.new("Chain collection child"))

# Objects that others only follow have no users by it: a parent, a modifier's, a constraint's, a curve's, a driver's
cube = D.objects["Cube"]
cube.parent = D.objects.new("Parent", None)
cube.modifiers.new("Cut", "BOOLEAN").object = D.objects.new("Cutter", D.meshes.new("Cutter mesh"))
cube.constraints.new("COPY_LOCATION").target = D.objects.new("Target", None)
rail = D.curves.new("Rail", "CURVE")
linked("Rail", rail)
rail.bevel_object = D.objects.new("Bevel", D.curves.new("Bevel curve", "CURVE"))
var = cube.driver_add("location", 0).driver.variables.new()
var.targets[0].id = D.objects.new("Driver", None)
bpy.context.scene.camera = D.objects.new("Loose camera", D.cameras.new("Loose camera"))

# And those that have: a collection of a Boolean or an instance, what a socket is given, a texture, the world of another scene
collected = cube.modifiers.new("Cut by many", "BOOLEAN")
collected.operand_type = "COLLECTION"
collected.collection = D.collections.new("Cutters")
empty = linked("Instance", None)
empty.instance_type = "COLLECTION"
empty.instance_collection = D.collections.new("Instanced")
g = D.node_groups.new("Nodes", "GeometryNodeTree")
g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
g.links.new(g.nodes.new("NodeGroupInput").outputs[0], g.nodes.new("NodeGroupOutput").inputs[0])
g.nodes.new("GeometryNodeObjectInfo").inputs["Object"].default_value = D.objects.new("Of a socket", None)
g.nodes.new("GeometryNodeInputObject").object = D.objects.new("Of a node", None)
g.nodes.new("GeometryNodeInputCollection").collection = D.collections.new("Of a node")
g.nodes.new("GeometryNodeInputMaterial").material = D.materials.new("Of a node")
cube.modifiers.new("Nodes", "NODES").node_group = g
shown = g.nodes.new("GeometryNodeGroup")
shown.node_tree = D.node_groups.new("Defaults", "GeometryNodeTree")
shown.node_tree.interface.new_socket("Object", in_out="INPUT", socket_type="NodeSocketObject").default_value = D.objects.new("Default", None)
relief = cube.modifiers.new("Relief", "DISPLACE")
relief.strength = 0
relief.texture = D.textures.new("Relief", "IMAGE")
relief.texture.image = D.images.new("Relief", 4, 4)
bpy.ops.object.select_all(action="DESELECT")

# One a script took out of the scene, and the material no slot has any more
sphere = D.objects.new("Unlinked", D.meshes.new("Unlinked"))
bpy.context.collection.objects.link(sphere)
bpy.context.collection.objects.unlink(sphere)
cube.data.materials.clear()

# The .blend files are what is compared: of the glTF file, only that there is one
empty.select_set(True)
bpy.ops.export_scene.gltf(filepath="/tmp/unused.glb", use_selection=True)
