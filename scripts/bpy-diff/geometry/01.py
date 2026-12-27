# A grid's points each show a small grid, turned and scaled by random values; joined with the object's own mesh
import bpy

bpy.ops.mesh.primitive_plane_add(size=4)
ob = bpy.context.object
g = bpy.data.node_groups.new("Scatter", "GeometryNodeTree")
g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
N, L = g.nodes, g.links.new
gi, go = N.new("NodeGroupInput"), N.new("NodeGroupOutput")
grid = N.new("GeometryNodeMeshGrid")
grid.inputs["Size X"].default_value = 3
grid.inputs["Size Y"].default_value = 2
grid.inputs["Vertices X"].default_value = 4
grid.inputs["Vertices Y"].default_value = 5
small = N.new("GeometryNodeMeshGrid")
small.inputs["Size X"].default_value = 0.2
small.inputs["Size Y"].default_value = 0.1
small.inputs["Vertices X"].default_value = 2
small.inputs["Vertices Y"].default_value = 3
iop = N.new("GeometryNodeInstanceOnPoints")
scale = N.new("FunctionNodeRandomValue")
scale.data_type = "FLOAT_VECTOR"
scale.inputs["Min"].default_value = (0.5, 0.5, 0.5)
scale.inputs["Max"].default_value = (1.5, 2.0, 1.0)
turn = N.new("FunctionNodeRandomValue")
turn.data_type = "FLOAT_VECTOR"
turn.inputs["Max"].default_value = (0.3, 0.3, 6.283)
turn.inputs["Seed"].default_value = 4
join = N.new("GeometryNodeJoinGeometry")
L(grid.outputs["Mesh"], iop.inputs["Points"])
L(small.outputs["Mesh"], iop.inputs["Instance"])
L(scale.outputs[0], iop.inputs["Scale"])
L(turn.outputs[0], iop.inputs["Rotation"])
L(iop.outputs[0], join.inputs[0])
L(gi.outputs[0], join.inputs[0])
L(join.outputs[0], go.inputs[0])
ob.modifiers.new("GN", "NODES").node_group = g
