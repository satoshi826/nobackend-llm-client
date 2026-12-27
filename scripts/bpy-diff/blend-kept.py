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

# A group in it, with all a tree can have beside its nodes: panels, frames, reroutes, muted links, menus, zones, objects
inner = D.node_groups.new("Inner", "GeometryNodeTree")
face = inner.interface
face.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
face.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
panel = face.new_panel("Placing", description="Where they go", default_closed=True)
turn = face.new_socket("Turn", in_out="INPUT", socket_type="NodeSocketFloat", parent=panel, description="How far")
turn.subtype, turn.min_value, turn.max_value, turn.default_value = "ANGLE", 0, 3, 0.5
turn.hide_in_modifier = True
face.new_socket("Target", in_out="INPUT", socket_type="NodeSocketObject").default_value = cube
at = face.new_socket("At", in_out="INPUT", socket_type="NodeSocketVector")
at.default_input = "POSITION"
start, end, move, switch, joined, info, bend, box = [inner.nodes.new(n) for n in ("NodeGroupInput", "NodeGroupOutput", "GeometryNodeSetPosition", "GeometryNodeMenuSwitch", "GeometryNodeJoinGeometry", "GeometryNodeObjectInfo", "NodeReroute", "NodeFrame")]
switch.enum_items.new("Third")
box.label, box.label_size, box.shrink = "Moves", 30, False
box.use_custom_color, box.color = True, (0.2, 0.4, 0.6)
box.location = (40, 60)
for n in (move, bend):
    n.parent = box
move.mute, joined.hide, info.width = True, True, 200
for a, b in ((start.outputs["Geometry"], bend.inputs[0]), (bend.outputs[0], move.inputs[0]), (start.outputs["At"], move.inputs["Offset"]), (start.outputs["Target"], info.inputs["Object"]), (info.outputs["Geometry"], switch.inputs["B"]), (move.outputs[0], switch.inputs["A"]), (switch.outputs[0], joined.inputs[0]), (move.outputs[0], joined.inputs[0]), (joined.outputs[0], end.inputs[0])):
    inner.links.new(a, b)
inner.links[3].is_muted = True
shown = tree.nodes.new("GeometryNodeGroup")
shown.node_tree = inner
shown.inputs["Turn"].default_value = 0.75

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

# Bound to others, which have moved since
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, location=(6, 6, 0))
body = C.object
body.name = "Body"
bpy.ops.mesh.primitive_cone_add(vertices=9, radius1=1.4, radius2=0.8, depth=1, location=(6, 6, 0))
skirt = C.object
skirt.name = "Skirt"
skirt.modifiers.new("Follow", "SURFACE_DEFORM").target = body
bpy.ops.object.surfacedeform_bind(modifier="Follow")
bpy.ops.mesh.primitive_cube_add(size=3.2, location=(6, 6, 0))
crate = C.object
crate.name = "Crate"
C.view_layer.objects.active = body
body.modifiers.new("In", "MESH_DEFORM").object = crate
bpy.ops.object.meshdeform_bind(modifier="In")
crate.data.vertices[7].co *= 1.4
soft = skirt.modifiers.new("Soft", "CORRECTIVE_SMOOTH")
soft.rest_source = "BIND"
C.view_layer.objects.active = skirt
bpy.ops.object.correctivesmooth_bind(modifier="Soft")
crate.data.vertices[0].co *= 0.7
assert all(m.is_bound for m in (skirt.modifiers["Follow"], body.modifiers["In"])) and soft.is_bind

C.scene.view_layers.new("Second")
C.scene.eevee.taa_render_samples = 11
C.collection.objects.link(D.objects.new("Cage", D.lattices.new("Cage")))
# Last, so that it tells whether all of this ran
notes = D.texts.new("notes")
notes.write("hello")
notes.use_fake_user = True
