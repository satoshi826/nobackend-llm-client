# Cylinder with each fill and numbers of segments; cones and cylinders of settings below what makes a shape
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


KEEP = [("UV Map", "FLOAT2", "CORNER")] + [(o, "BOOLEAN", d) for o in ("Top", "Bottom", "Side") for d in ("FACE", "POINT", "EDGE", "CORNER")]
for fill in ("NONE", "NGON", "TRIANGLE_FAN"):
    for side, inner in ((1, 1), (3, 1), (1, 3), (2, 2), (0, 1), (1, 0)):
        for n in (0, 1, 2, 3, 4, 7, 32):
            show(f"cylinder {fill} {side} {inner} {n}", "GeometryNodeMeshCylinder", {"fill_type": fill}, {"Vertices": n, "Side Segments": side, "Fill Segments": inner, "Radius": 0.8, "Depth": 3}, KEEP)
    for radius, depth in ((0, 2), (-1, 2), (1, 0), (1, -2)):
        show(f"cylinder {fill} r {radius} d {depth}", "GeometryNodeMeshCylinder", {"fill_type": fill}, {"Vertices": 5, "Radius": radius, "Depth": depth}, KEEP)
    for top, bottom, depth in ((-1, 1, 2), (1, -1, 2), (0.5, 1, 0), (0.5, 1, -2), (0, 1, 0), (0, 0, 0), (0.0000001, 1, 2)):
        show(f"cone {fill} r {top} {bottom} d {depth}", "GeometryNodeMeshCone", {"fill_type": fill}, {"Vertices": 5, "Side Segments": 2, "Radius Top": top, "Radius Bottom": bottom, "Depth": depth}, KEEP)
    for n, side, inner in ((2, 1, 1), (5, 0, 1), (5, 1, 0), (5, -1, 1)):
        show(f"cone {fill} {n} {side} {inner}", "GeometryNodeMeshCone", {"fill_type": fill}, {"Vertices": n, "Side Segments": side, "Fill Segments": inner}, KEEP)
