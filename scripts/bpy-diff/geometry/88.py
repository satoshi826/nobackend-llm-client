# Closures, gizmos, and the settings of Realize Instances
import bpy

TYPES = {"VALUE": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "VECTOR": "FLOAT_VECTOR", "ROTATION": "QUATERNION"}


def case(name, make):
    ob = bpy.data.objects.new(name, bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    def n(kind, inputs={}, **settings):
        node = kind if isinstance(kind, bpy.types.Node) else g.nodes.new(kind if "Node" in kind else "GeometryNode" + kind)
        for k, v in settings.items():
            setattr(node, k, v)
        for k, v in inputs.items():
            s = node.inputs[k] if isinstance(k, int) else next(s for s in node.inputs if s.enabled and k in (s.identifier, s.name))
            for x in v if isinstance(v, list) else [v]:
                if isinstance(x, bpy.types.Node):
                    x = x.outputs[0]
                if isinstance(x, bpy.types.NodeSocket):
                    g.links.new(x, s)
                else:
                    s.default_value = x
        return node

    n.group = g
    out = make(n)
    g.links.new(out if isinstance(out, bpy.types.NodeSocket) else out.outputs[0], n("NodeGroupOutput").inputs[0])
    ob.modifiers.new("GN", "NODES").node_group = g


def kept(n, geo, values):
    """Each value under its name, on the points"""
    for name, v in values.items():
        geo = n("StoreNamedAttribute", {"Geometry": geo, "Name": name, "Value": v}, data_type=TYPES[v.type], domain="POINT")
    return geo


def rand(n, a, b, seed=0, kind="FLOAT_VECTOR"):
    return n("FunctionNodeRandomValue", {"Min": a, "Max": b, "Seed": seed}, data_type=kind).outputs[0]


def closure(n, ins, outs):
    """A Closure zone with inputs and outputs of these kinds; returns its two nodes"""
    start, end = n("NodeClosureInput"), n("NodeClosureOutput")
    start.pair_with_output(end)
    for name, kind in ins.items():
        end.input_items.new(kind, name)
    for name, kind in outs.items():
        end.output_items.new(kind, name)
    return start, end


def evaluated(n, c, ins, outs):
    node = n("NodeEvaluateClosure")
    for name, (kind, _) in ins.items():
        node.input_items.new(kind, name)
    for name, kind in outs.items():
        node.output_items.new(kind, name)
    if c is not None:
        n.group.links.new(c, node.inputs["Closure"])
    return n(node, {name: v for name, (_, v) in ins.items()})


def lifted(n):
    """A closure that lifts a geometry by a number, with a field from outside it; called twice with other numbers"""
    outside = rand(n, (0, 0, 0), (0.3, 0.3, 0), 2)
    start, end = closure(n, {"Geometry": "GEOMETRY", "By": "FLOAT"}, {"Geometry": "GEOMETRY", "Twice": "FLOAT"})
    up = n("ShaderNodeCombineXYZ", {"Z": start.outputs["By"]})
    moved = n("SetPosition", {"Geometry": start.outputs["Geometry"], "Offset": n("ShaderNodeVectorMath", {0: up, 1: outside}, operation="ADD")})
    n(end, {"Geometry": moved, "Twice": n("ShaderNodeMath", {0: start.outputs["By"], 1: 2.0}, operation="MULTIPLY")})
    grid = n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3})
    one = evaluated(n, end.outputs[0], {"Geometry": ("GEOMETRY", grid), "By": ("FLOAT", 1.0)}, {"Geometry": "GEOMETRY", "Twice": "FLOAT"})
    two = evaluated(n, end.outputs[0], {"Geometry": ("GEOMETRY", one.outputs["Geometry"]), "By": ("FLOAT", 0.25)}, {"Geometry": "GEOMETRY", "Twice": "FLOAT"})
    return kept(n, two.outputs["Geometry"], {"first": one.outputs["Twice"], "second": two.outputs["Twice"]})


def other_names(n):
    """Asked with names the closure has not, and without some it has; a number asked as a vector"""
    start, end = closure(n, {"Geometry": "GEOMETRY", "By": "FLOAT"}, {"Geometry": "GEOMETRY", "Twice": "FLOAT"})
    moved = n("SetPosition", {"Geometry": start.outputs["Geometry"], "Offset": n("ShaderNodeCombineXYZ", {"Z": start.outputs["By"]})})
    n(end, {"Geometry": moved, "Twice": n("ShaderNodeMath", {0: start.outputs["By"], 1: 2.0}, operation="MULTIPLY")})
    grid = n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3})
    one = evaluated(n, end.outputs[0], {"Geometry": ("GEOMETRY", grid), "Other": ("FLOAT", 5.0)}, {"Geometry": "GEOMETRY", "Twice": "VECTOR", "None": "FLOAT"})
    return kept(n, one.outputs["Geometry"], {"twice": one.outputs["Twice"], "none": one.outputs["None"]})


def unlinked(n):
    """No closure linked: the inputs go to the outputs of their names"""
    grid = n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3})
    one = evaluated(n, None, {"Geometry": ("GEOMETRY", grid), "By": ("FLOAT", 1.5), "Size": ("FLOAT", 2.5)}, {"Geometry": "GEOMETRY", "By": "FLOAT", "Size": "VECTOR", "None": "FLOAT"})
    return kept(n, one.outputs["Geometry"], {"by": one.outputs["By"], "size": one.outputs["Size"], "none": one.outputs["None"]})


def in_bundle(n):
    """A closure carried in a bundle, and called from inside a Repeat zone"""
    start, end = closure(n, {"Geometry": "GEOMETRY"}, {"Geometry": "GEOMETRY"})
    n(end, {"Geometry": n("SubdivideMesh", {"Mesh": start.outputs["Geometry"]})})
    b = n("NodeCombineBundle")
    b.bundle_items.new("CLOSURE", "how")
    n.group.links.new(end.outputs[0], b.inputs["how"])
    got = n("NodeSeparateBundle")
    got.bundle_items.new("CLOSURE", "how")
    n.group.links.new(b.outputs[0], got.inputs[0])
    rs, re = n("RepeatInput"), n("RepeatOutput")
    rs.pair_with_output(re)
    n(rs, {"Iterations": 2, "Geometry": n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2})})
    one = evaluated(n, got.outputs["how"], {"Geometry": ("GEOMETRY", rs.outputs["Geometry"])}, {"Geometry": "GEOMETRY"})
    n(re, {"Geometry": one.outputs["Geometry"]})
    return re


def gizmos(n):
    """Gizmos are no geometry"""
    grid = n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2})
    return n("JoinGeometry", {0: [n("GizmoLinear"), n("GizmoDial"), n("GizmoTransform"), grid]})


def realized(to_points, source, preserve):
    """Instances with values of their own made real, with the two settings of Realize Instances"""

    def make(n):
        on = n("InstanceOnPoints", {"Points": n("MeshLine", {"Count": 3}), "Instance": n(source), "Rotation": (0.3, 0.5, 0.7), "Scale": (1, 2, 3)})
        laden = n("StoreNamedAttribute", {"Geometry": on, "Name": "which", "Value": n("InputIndex")}, data_type="INT", domain="INSTANCE")
        laden = n("StoreNamedAttribute", {"Geometry": laden, "Name": "v", "Value": rand(n, (0, 0, 0), (1, 1, 1), 6)}, data_type="FLOAT_VECTOR", domain="INSTANCE")
        return n("RealizeInstances", {"Geometry": laden, "Preserve Normals": preserve}, realize_to_point_domain=to_points)

    return make


case("lifted", lifted)
case("other_names", other_names)
case("unlinked", unlinked)
case("in_bundle", in_bundle)
case("gizmos", gizmos)
for to_points in (False, True):
    for source in ("MeshCube", "CurveQuadraticBezier", "MeshLine"):
        for preserve in (False, True):
            case(f"realized_{to_points}_{source}_{preserve}", realized(to_points, source, preserve))
