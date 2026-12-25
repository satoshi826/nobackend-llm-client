# A scene of what Blender has and bpy does not (geometry nodes, cloth, sculpted detail, drivers), beside what it has:
# blend.test.ts edits the file of it through bpy, and looks whether the rest is still there
import bpy

bpy.ops.wm.read_factory_settings(use_empty=False)
C, D = bpy.context, bpy.data
cube = C.object
material = cube.data.materials[0]
nodes = material.node_tree.nodes
nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.25
nodes.new("NodeFrame").label = "mine"
nodes.new("ShaderNodeBsdfHair")
nodes.new("ShaderNodeTexNoise")
cube.modifiers.new("Bevel", "BEVEL").width = 0.1
cube.driver_add("location", 2).driver.expression = "1 + 0.5"
cube["size"] = 2.5
cube.id_properties_ui("size").update(min=0, max=9, description="How big")

# Cubes scattered over a grid by geometry nodes, between modifiers bpy has
bpy.ops.mesh.primitive_grid_add(size=6, x_subdivisions=6, y_subdivisions=6, location=(0, 0, -2))
scatter = C.object
scatter.name = "Scatter"
tree = D.node_groups.new("Scatter", "GeometryNodeTree")
for name, way, kind in (("Geometry", "INPUT", "Geometry"), ("Density", "INPUT", "Float"), ("Geometry", "OUTPUT", "Geometry")):
    tree.interface.new_socket(name, in_out=way, socket_type="NodeSocket" + kind)
start, points, place, box, real, end = [tree.nodes.new(n) for n in ("NodeGroupInput", "GeometryNodeDistributePointsOnFaces", "GeometryNodeInstanceOnPoints", "GeometryNodeMeshCube", "GeometryNodeRealizeInstances", "NodeGroupOutput")]
box.inputs["Size"].default_value = (0.2, 0.2, 0.2)
points.inputs["Density"].default_value = 1
for a, b in ((start.outputs[0], points.inputs["Mesh"]), (points.outputs["Points"], place.inputs["Points"]), (box.outputs["Mesh"], place.inputs["Instance"]), (place.outputs[0], real.inputs[0]), (real.outputs[0], end.inputs[0])):
    tree.links.new(a, b)
scatter.modifiers.new("Solid", "SOLIDIFY").thickness = 0.2
scatter.modifiers.new("Nodes", "NODES").node_group = tree
scatter.modifiers.new("Tri", "TRIANGULATE")

bpy.ops.mesh.primitive_grid_add(size=2, x_subdivisions=10, y_subdivisions=10, location=(4, 0, 2))
flag = C.object
flag.name = "Flag"
flag.vertex_groups.new(name="Pin").add([0, 10, 110, 120], 1, "REPLACE")
cloth = flag.modifiers.new("Cloth", "CLOTH")
cloth.settings.quality = 7
cloth.settings.vertex_group_mass = "Pin"
cloth.collision_settings.use_self_collision = True
bpy.ops.object.effector_add(type="WIND", location=(4, -3, 2))

# A head whose sculpted detail is taken from a displaced copy
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, location=(-4, 0, 0))
head = C.object
head.name = "Head"
copy = head.copy()
copy.data = head.data.copy()
C.collection.objects.link(copy)
head.modifiers.new("Multires", "MULTIRES")
for _ in range(3):
    bpy.ops.object.multires_subdivide(modifier="Multires")
copy.modifiers.new("Fine", "SUBSURF").levels = 3
bumps = copy.modifiers.new("Bumps", "DISPLACE")
bumps.texture = D.textures.new("Bumps", "CLOUDS")
bumps.strength = 0.4
bpy.ops.object.select_all(action="DESELECT")
copy.select_set(True)
head.select_set(True)
C.view_layer.objects.active = head
bpy.ops.object.multires_reshape(modifier="Multires")
D.objects.remove(copy)
head.data.attributes.new("names", "STRING", "POINT").data[0].value = b"tip"
head.data.attributes.new("mats", "FLOAT4X4", "POINT")

# Shaded by angle, with Blender's own nodes for it
bpy.ops.mesh.primitive_cylinder_add(vertices=12, location=(0, 6, 0))
C.object.name = "Drum"
bpy.ops.object.shade_auto_smooth(angle=0.4)

C.scene.view_layers.new("Second")
C.scene.eevee.taa_render_samples = 11
C.collection.objects.link(D.objects.new("Cage", D.lattices.new("Cage")))
# Last, so that it tells whether all of this ran
notes = D.texts.new("notes")
notes.write("hello")
notes.use_fake_user = True
