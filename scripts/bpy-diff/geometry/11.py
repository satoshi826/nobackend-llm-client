# Cube with every mix of few vertices per side, down to a plane, a line, a point and nothing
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


UV = [("UV Map", "FLOAT2", "CORNER")]
for x in (0, 1, 2, 3):
    for y in (0, 1, 2, 3):
        for z in (0, 1, 2, 3):
            show(f"cube {x} {y} {z}", "GeometryNodeMeshCube", {}, {"Size": (1, 2, 3), "Vertices X": x, "Vertices Y": y, "Vertices Z": z}, UV)
show("cube 4 6 5", "GeometryNodeMeshCube", {}, {"Size": (1, 2, 3), "Vertices X": 4, "Vertices Y": 6, "Vertices Z": 5}, UV)
# Of 1000 faces and more, Blender finds the edges in another order
for x, y, z in ((3, 3, 125), (17, 16, 15)):
    show(f"cube {x} {y} {z}", "GeometryNodeMeshCube", {}, {"Vertices X": x, "Vertices Y": y, "Vertices Z": z}, UV)
show("cube flat", "GeometryNodeMeshCube", {}, {"Size": (1, 0, -2)}, UV)
