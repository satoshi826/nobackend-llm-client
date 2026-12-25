# UV Sphere and Ico Sphere, also with too few segments or subdivisions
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
for segments in (0, 2, 3, 4, 7, 32):
    for rings in (0, 1, 2, 3, 5, 16):
        show(f"uv sphere {segments} {rings}", "GeometryNodeMeshUVSphere", {}, {"Segments": segments, "Rings": rings, "Radius": 1.5}, UV)
for n in (-1, 0, 1, 2, 3, 4, 5):
    show(f"ico sphere {n}", "GeometryNodeMeshIcoSphere", {}, {"Subdivisions": n, "Radius": 1.5}, UV)
for radius in (0, -1):
    show(f"uv sphere r {radius}", "GeometryNodeMeshUVSphere", {}, {"Segments": 5, "Rings": 4, "Radius": radius}, UV)
    show(f"ico sphere r {radius}", "GeometryNodeMeshIcoSphere", {}, {"Subdivisions": 2, "Radius": radius}, UV)
