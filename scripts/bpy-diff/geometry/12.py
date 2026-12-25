# Cone with each fill, numbers of segments and a radius of 0 at either end or both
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
    for top, bottom in ((0, 1), (0.5, 1), (1, 0), (0, 0), (0.7, 0.7)):
        for side, inner in ((1, 1), (3, 1), (1, 3), (2, 2)):
            for n in (3, 6):
                show(f"cone {fill} {top} {bottom} {side} {inner} {n}", "GeometryNodeMeshCone", {"fill_type": fill}, {"Vertices": n, "Side Segments": side, "Fill Segments": inner, "Radius Top": top, "Radius Bottom": bottom, "Depth": 2}, KEEP)
