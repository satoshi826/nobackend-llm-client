# The items nodes hold of their own: added, named, given types, moved and taken away, and the zones whose first node shows those of the last
import bpy

out = []


def said(n):
    return repr([[(s.name, s.identifier, s.type, s.enabled) for s in side] for side in (n.inputs, n.outputs)])


def tried(run):
    try:
        out.append(repr(run()))
    except Exception as e:
        out.append(f"{type(e).__name__}: {str(e).strip()}")


group = bpy.data.node_groups.new("Items", "GeometryNodeTree")
group.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
group.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
new, link = group.nodes.new, group.links.new
start, end = new("NodeGroupInput"), new("NodeGroupOutput")

capture = new("GeometryNodeCaptureAttribute")
for kind, name in (("FLOAT", "Height"), ("VECTOR", "Height"), ("RGBA", ""), ("BOOLEAN", "Is it?")):
    out.append(capture.capture_items.new(kind, name).name)
capture.capture_items["Height"].name = "Is it?"
capture.capture_items[2].data_type = "INT"
out += [said(capture), str(capture.active_index)]
capture.capture_items.remove(capture.capture_items[1])
capture.capture_items.move(2, 0)
capture.capture_items.new("ROTATION", "Late")
out += [said(capture), str(capture.active_index), str(capture.capture_items.keys())]

switch = new("GeometryNodeMenuSwitch")
switch.data_type = "FLOAT"
switch.enum_items.clear()
for name in ("Low", "High", "High"):
    switch.enum_items.new(name)
switch.enum_items["High"].description = "Far up"
switch.inputs["High"].default_value = 2.5
out += [said(switch), str([(x.name, x.description) for x in switch.enum_items])]

index = new("GeometryNodeIndexSwitch")
index.data_type = "VECTOR"
index.index_switch_items.new()
index.index_switch_items.remove(index.index_switch_items[0])
index.inputs["1"].default_value = (1, 2, 3)
out += [said(index), str([x.identifier for x in index.index_switch_items])]

first, last = new("GeometryNodeRepeatInput"), new("GeometryNodeRepeatOutput")
out += [said(first), repr(first.paired_output), str(first.pair_with_output(last)), first.paired_output.name]
last.repeat_items.new("FLOAT", "Offset")
last.repeat_items.new("INT", "Count")
first.inputs["Iterations"].default_value = 4
first.inputs["Offset"].default_value = 0.5
out += [said(first), said(last)]
link(first.outputs["Offset"], last.inputs["Offset"])
last.repeat_items["Offset"].socket_type = "INT"
out.append(f"{len(group.links)} {first.inputs['Offset'].default_value}")
last.repeat_items["Offset"].socket_type = "FLOAT"
first.inputs["Offset"].default_value = 0.25

each, done = new("GeometryNodeForeachGeometryElementInput"), new("GeometryNodeForeachGeometryElementOutput")
each.pair_with_output(done)
done.input_items.new("FLOAT", "In")
done.main_items.new("INT", "Main")
done.generation_items.new("VECTOR", "Made").domain = "FACE"
out += [said(each), said(done)]

begin, after = new("GeometryNodeSimulationInput"), new("GeometryNodeSimulationOutput")
begin.pair_with_output(after)
after.state_items.new("FLOAT", "Speed").attribute_domain = "EDGE"
out += [said(begin), said(after)]

text = new("FunctionNodeFormatString")
out.append(str([text.format_items.new("FLOAT", x).name for x in ("a.b", "a b", "1a", "a{b}", "", "x.001")]))
text.inputs["Format"].default_value = "{a_b:.2}"
bundle, apart = new("NodeCombineBundle"), new("NodeSeparateBundle")
out.append(str([bundle.bundle_items.new("INT", x).name for x in ("a.b", "a b", " a ", "", 'a""b', "a.b")]))
apart.bundle_items.new("GEOMETRY", "Mesh").structure_type = "SINGLE"
within, closure, use = new("NodeClosureInput"), new("NodeClosureOutput"), new("NodeEvaluateClosure")
within.pair_with_output(closure)
closure.input_items.new("FLOAT", "X")
closure.output_items.new("FLOAT", "Y")
use.input_items.new("FLOAT", "X")
use.output_items.new("FLOAT", "Y")
out += [said(within), said(closure), said(use)]
bake, view, grid = new("GeometryNodeBake"), new("GeometryNodeViewer"), new("GeometryNodeRasterizePoints")
bake.bake_items.new("FLOAT", "Heat").is_attribute = True
view.viewer_items.new("GEOMETRY", "Shown")
view.viewer_items.new("FLOAT", "Value")
grid.rasterize_items.new("Speed").type = "VECTOR"
out += [said(bake), said(view), said(grid)]

ray = bpy.data.materials.new("Ray")
cast = ray.node_tree.nodes.new("ShaderNodeRaycast")
cast.sample_attribute_items.new("RGBA", "Color")
cast.sample_attribute_items.new("FLOAT", "Heat")
out.append(said(cast))

tried(lambda: text.format_items.new("VECTOR", "x"))
tried(lambda: text.format_items.new("NOPE", "x"))
tried(lambda: text.format_items.new("FLOAT"))
tried(lambda: text.format_items.new("FLOAT", 3))
tried(lambda: setattr(capture.capture_items[0], "data_type", "STRING"))
tried(lambda: new("GeometryNodeRepeatInput").pair_with_output(last))
tried(lambda: first.pair_with_output(index))
tried(lambda: text.capture_items)
tried(lambda: index.index_switch_items[0].name)

# What a zone began is alone when its end is gone
spare, gone = new("GeometryNodeRepeatInput"), new("GeometryNodeRepeatOutput")
spare.pair_with_output(gone)
group.nodes.remove(gone)
out.append(repr(spare.paired_output))
copy = group.copy()
out.append(str(copy.nodes[first.name].paired_output == copy.nodes[last.name]))

link(start.outputs[0], capture.inputs[0])
link(capture.outputs[0], end.inputs[0])
bpy.ops.mesh.primitive_cube_add()
cube = bpy.context.object
cube.data.materials.append(ray)
cube["said"] = "\n".join(out)
print(cube["said"])
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-307.glb", export_extras=True)
