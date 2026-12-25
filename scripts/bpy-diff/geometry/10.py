# Mesh Line in all its modes, Grid with few vertices and Mesh Circle with each fill, with few and no vertices
import bpy


def show(name, idname, props, inputs, stored=()):
    """An object whose modifier makes one primitive, with outputs of the node kept as attributes (output, type, domain)"""
    ob = bpy.data.objects.new(name, bpy.data.meshes.new(name))
    bpy.context.collection.objects.link(ob)
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    n = g.nodes.new(idname)
    for k, v in props.items():
        setattr(n, k, v)
    for k, v in inputs.items():
        next(i for i in n.inputs if i.identifier == k).default_value = v
    out = n.outputs["Mesh"]
    for output, kind, domain in stored:
        s = g.nodes.new("GeometryNodeStoreNamedAttribute")
        s.data_type, s.domain = kind, domain
        s.inputs["Name"].default_value = f"{output} {domain}"
        g.links.new(out, s.inputs["Geometry"])
        g.links.new(n.outputs[output], next(i for i in s.inputs if i.name == "Value" and i.enabled))
        out = s.outputs[0]
    g.links.new(out, g.nodes.new("NodeGroupOutput").inputs[0])
    ob.modifiers.new("GN", "NODES").node_group = g


line = "GeometryNodeMeshLine"
for count in (-1, 0, 1, 2, 5):
    for mode in ("OFFSET", "END_POINTS"):
        show(f"line {mode} {count}", line, {"mode": mode}, {"Count": count, "Start Location": (1, 2, 3), "Offset": (0.5, -1, 0.25)})
for resolution in (-1, 0, 0.00001, 0.3, 0.7, 0.75, 1, 1.5, 3, 10):
    show(f"line resolution {resolution}", line, {"mode": "END_POINTS", "count_mode": "RESOLUTION"}, {"Resolution": resolution, "Start Location": (1, 2, 3), "Offset": (1, 2, 6)})
    show(f"line offset resolution {resolution}", line, {"mode": "OFFSET", "count_mode": "RESOLUTION"}, {"Count": 4, "Resolution": resolution, "Start Location": (1, 2, 3), "Offset": (1, 2, 6)})
show("line of no length", line, {"mode": "END_POINTS", "count_mode": "RESOLUTION"}, {"Resolution": 0.5, "Start Location": (1, 2, 3), "Offset": (1, 2, 3)})
for fill in ("NONE", "NGON", "TRIANGLE_FAN"):
    for n in (0, 1, 2, 3, 4, 7, 32):
        show(f"circle {fill} {n}", "GeometryNodeMeshCircle", {"fill_type": fill}, {"Vertices": n, "Radius": 1.5})
    show(f"circle {fill} no radius", "GeometryNodeMeshCircle", {"fill_type": fill}, {"Vertices": 5, "Radius": 0})
    show(f"circle {fill} negative", "GeometryNodeMeshCircle", {"fill_type": fill}, {"Vertices": 5, "Radius": -1})
for x in (0, 1, 2, 3):
    for y in (0, 1, 2, 4):
        show(f"grid {x} {y}", "GeometryNodeMeshGrid", {}, {"Size X": 2, "Size Y": 3, "Vertices X": x, "Vertices Y": y}, [("UV Map", "FLOAT2", "CORNER")])
