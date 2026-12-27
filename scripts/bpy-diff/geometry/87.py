# One part of a geometry, bundles (alone and carried by a geometry), and Repeat zones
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


def mixed(n):
    """A mesh, points, curves and instances in one"""
    grid = n("MeshGrid", {"Vertices X": 3, "Vertices Y": 2})
    dots = n("Points", {"Count": 4, "Position": rand(n, (0, 0, 0), (1, 1, 1), 1)})
    arc = n("CurveQuadraticBezier", {"Resolution": 5})
    many = n("InstanceOnPoints", {"Points": n("MeshLine", {"Count": 3}), "Instance": n("MeshCube")})
    return n("JoinGeometry", {0: [many, arc, dots, grid]})


def part(kind, remove, which):
    def make(n):
        get = n("GetGeometryComponent", {"Geometry": mixed(n), "Type": kind, "Remove": remove})
        geo = get.outputs[which]
        marked = n("Points", {"Count": 1, "Radius": n("Switch", {"Switch": get.outputs["Exists"], "False": 2.0, "True": 3.0}, input_type="FLOAT")})
        return n("JoinGeometry", {0: [marked, geo]})

    return make


def combined(n, items):
    """A bundle of values under names"""
    node = n("NodeCombineBundle")
    for name, v in items.items():
        node.bundle_items.new({"VALUE": "FLOAT", "GEOMETRY": "GEOMETRY", "BUNDLE": "BUNDLE", "STRING": "STRING"}.get(v.type, v.type), name)
    for name, v in items.items():
        n.group.links.new(v, node.inputs[name])
    return node.outputs[0]


def separated(n, bundle, items):
    node = n("NodeSeparateBundle")
    for name, kind in items.items():
        node.bundle_items.new(kind, name)
    n.group.links.new(bundle, node.inputs[0])
    return {name: node.outputs[name] for name in items}


def value(n, x):
    return n("ShaderNodeValue").outputs[0] if x is None else n("ShaderNodeMath", {0: x, 1: 0.0}).outputs[0]


def number(n, x):
    return n("ShaderNodeMath", {0: x, 1: 0.0}, operation="ADD").outputs[0]


def text(n, s):
    return n("FunctionNodeInputString", string=s).outputs[0]


def bundles(n):
    grid = n("MeshGrid", {"Vertices X": 4, "Vertices Y": 3})
    inner = combined(n, {"deep": number(n, 7.5)})
    b = combined(n, {"size": number(n, 2.5), "place": rand(n, (0, 0, 0), (1, 1, 1), 3), "shape": n("MeshCube").outputs[0], "more": inner})
    got = separated(n, b, {"place": "VECTOR", "size": "FLOAT", "missing": "FLOAT", "more": "BUNDLE", "shape": "GEOMETRY"})
    deep = separated(n, got["more"], {"deep": "INT"})
    # A number read as a vector, and a vector read as a number
    crossed = separated(n, b, {"size": "VECTOR", "place": "FLOAT"})
    geo = kept(n, grid, {"place": got["place"], "size": got["size"], "missing": got["missing"], "deep": deep["deep"], "size3": crossed["size"], "place1": crossed["place"]})
    return n("JoinGeometry", {0: [got["shape"], geo]})


def items(n):
    """Items by their paths, stored, read and removed"""
    grid = n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3})
    b = n("NodeStoreBundleItem", {"Path": "a/b/c", "Item": 4.0}, socket_type="FLOAT")
    b = n("NodeStoreBundleItem", {"Bundle": b, "Path": "a/v", "Item": rand(n, (0, 0, 0), (1, 1, 1), 5)}, socket_type="VECTOR")
    b = n("NodeStoreBundleItem", {"Bundle": b, "Path": "top", "Item": 9}, socket_type="INT")
    out = {}
    for i, (path, kind) in enumerate([("a/b/c", "FLOAT"), ("a/v", "VECTOR"), ("top", "INT"), ("a/none", "FLOAT"), ("top", "VECTOR"), ("a/b", "FLOAT"), ("a/b/c/d", "FLOAT")]):
        get = n("NodeGetBundleItem", {"Bundle": b, "Path": path}, socket_type=kind)
        out[f"item{i}"] = get.outputs["Item"]
        out[f"is{i}"] = get.outputs["Exists"]
    gone = n("NodeGetBundleItem", {"Bundle": b, "Path": "a/b/c", "Remove": True}, socket_type="FLOAT")
    again = n("NodeGetBundleItem", {"Bundle": gone.outputs["Bundle"], "Path": "a/b/c"}, socket_type="FLOAT")
    still = n("NodeGetBundleItem", {"Bundle": gone.outputs["Bundle"], "Path": "a/v"}, socket_type="VECTOR")
    out.update({"gone": again.outputs["Exists"], "still": still.outputs["Item"]})
    first = combined(n, {"x": number(n, 1.0), "y": number(n, 2.0)})
    second = combined(n, {"y": number(n, 20.0), "z": number(n, 30.0)})
    joined = separated(n, n("NodeJoinBundle", {0: [second, first]}).outputs[0], {"x": "FLOAT", "y": "FLOAT", "z": "FLOAT"})
    out.update({"jx": joined["x"], "jy": joined["y"], "jz": joined["z"]})
    return kept(n, grid, out)


def carried(through):
    """A bundle put on a geometry, read again after a node has changed the geometry"""

    def make(n):
        grid = n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3})
        b = combined(n, {"x": number(n, 6.5)})
        laden = n("SetGeometryBundle", {"Geometry": grid, "Bundle": b})
        after = through(n, laden.outputs[0])
        get = n("GetGeometryBundle", {"Geometry": after})
        item = n("NodeGetBundleItem", {"Bundle": get.outputs["Bundle"], "Path": "x"}, socket_type="FLOAT")
        return kept(n, n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2}), {"x": item.outputs["Item"], "is": item.outputs["Exists"]})

    return make


def other(n):
    return n("SetGeometryBundle", {"Geometry": n("MeshCube"), "Bundle": combined(n, {"x": number(n, 8.5)})}).outputs[0]


THROUGH = {
    "nothing": lambda n, g: g,
    "position": lambda n, g: n("SetPosition", {"Geometry": g, "Offset": (0, 0, 1)}).outputs[0],
    "transform": lambda n, g: n("Transform", {"Geometry": g, "Translation": (1, 0, 0)}).outputs[0],
    "to_points": lambda n, g: n("MeshToPoints", {"Mesh": g}).outputs[0],
    "subdivide": lambda n, g: n("SubdivideMesh", {"Mesh": g}).outputs[0],
    "separate": lambda n, g: n("SeparateGeometry", {"Geometry": g}).outputs[0],
    "inverted": lambda n, g: n("SeparateGeometry", {"Geometry": g}).outputs[1],
    "stored": lambda n, g: n("StoreNamedAttribute", {"Geometry": g, "Name": "a", "Value": 1.0}).outputs[0],
    "join_first": lambda n, g: n("JoinGeometry", {0: [other(n), g]}).outputs[0],
    "join_last": lambda n, g: n("JoinGeometry", {0: [g, other(n)]}).outputs[0],
    "join_bare": lambda n, g: n("JoinGeometry", {0: [g, n("MeshCube")]}).outputs[0],
    "bare_join": lambda n, g: n("JoinGeometry", {0: [n("MeshCube"), g]}).outputs[0],
    "instanced": lambda n, g: n("InstanceOnPoints", {"Points": g, "Instance": n("MeshCube")}).outputs[0],
    "as_instance": lambda n, g: n("InstanceOnPoints", {"Points": n("MeshLine"), "Instance": g}).outputs[0],
    "realized": lambda n, g: n("RealizeInstances", {"Geometry": n("InstanceOnPoints", {"Points": n("MeshLine"), "Instance": g})}).outputs[0],
    "to_instance": lambda n, g: n("GeometryToInstance", {0: g}).outputs[0],
    "removed": lambda n, g: n("GetGeometryBundle", {"Geometry": g, "Remove": True}).outputs[0],
    "kept": lambda n, g: n("GetGeometryBundle", {"Geometry": g, "Remove": False}).outputs[0],
    "part": lambda n, g: n("GetGeometryComponent", {"Geometry": g, "Type": "Mesh"}).outputs["Component"],
    "rest": lambda n, g: n("GetGeometryComponent", {"Geometry": g, "Type": "Curve"}).outputs["Geometry"],
    "switch": lambda n, g: n("Switch", {"Switch": True, "True": g}, input_type="GEOMETRY").outputs[0],
    "bounds": lambda n, g: n("BoundBox", {"Geometry": g}).outputs[0],
    "hull": lambda n, g: n("ConvexHull", {"Geometry": g}).outputs[0],
    "delete": lambda n, g: n("DeleteGeometry", {"Geometry": g, "Selection": False}).outputs[0],
    "material": lambda n, g: n("SetMaterial", {"Geometry": g}).outputs[0],
    "to_curve": lambda n, g: n("MeshToCurve", {"Mesh": g}).outputs[0],
    "merge": lambda n, g: n("MergeByDistance", {"Geometry": g}).outputs[0],
    "triangles": lambda n, g: n("Triangulate", {"Mesh": g}).outputs[0],
    "extrude": lambda n, g: n("ExtrudeMesh", {"Mesh": g}).outputs[0],
    "smooth": lambda n, g: n("SetShadeSmooth", {"Geometry": g}).outputs[0],
    "duplicate": lambda n, g: n("DuplicateElements", {"Geometry": g}).outputs[0],
}


def repeat(n, count, kinds):
    """A Repeat zone with items of these kinds; returns its two nodes"""
    start, end = n("RepeatInput"), n("RepeatOutput")
    start.pair_with_output(end)
    end.repeat_items.clear()
    for name, kind in kinds.items():
        end.repeat_items.new(kind, name)
    n(start, {"Iterations": count})
    return start, end


def grown(count):
    """A mesh moved and joined to itself each round, with a number that grows and the round's own number"""

    def make(n):
        start, end = repeat(n, count, {"Geometry": "GEOMETRY", "Sum": "FLOAT", "Place": "VECTOR"})
        n(start, {"Geometry": n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2}), "Sum": 1.5, "Place": (0, 0, 1)})
        moved = n("Transform", {"Geometry": start.outputs["Geometry"], "Translation": n("ShaderNodeVectorMath", {0: start.outputs["Place"], "Scale": start.outputs["Iteration"]}, operation="SCALE")})
        both = n("JoinGeometry", {0: [moved, start.outputs["Geometry"]]})
        more = n("ShaderNodeMath", {0: start.outputs["Sum"], 1: start.outputs["Iteration"]}, operation="ADD")
        twice = n("ShaderNodeVectorMath", {0: start.outputs["Place"], "Scale": 1.5}, operation="SCALE")
        n(end, {"Geometry": both, "Sum": more, "Place": twice})
        return kept(n, end.outputs["Geometry"], {"sum": end.outputs["Sum"], "place": end.outputs["Place"]})

    return make


def nested(n):
    """A zone in a zone, the inner one as many rounds as the outer one's number, with a field from outside"""
    outside = rand(n, (0, 0, 0), (0.2, 0.2, 0.2), 4)
    start, end = repeat(n, 3, {"Geometry": "GEOMETRY"})
    n(start, {"Geometry": n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3})})
    inner_start, inner_end = repeat(n, start.outputs["Iteration"], {"Geometry": "GEOMETRY", "Step": "FLOAT"})
    n(inner_start, {"Geometry": start.outputs["Geometry"], "Step": 0.25})
    up = n("SetPosition", {"Geometry": inner_start.outputs["Geometry"], "Offset": n("ShaderNodeVectorMath", {0: outside, "Scale": inner_start.outputs["Step"]}, operation="SCALE")})
    n(inner_end, {"Geometry": up, "Step": n("ShaderNodeMath", {0: inner_start.outputs["Step"], 1: 2.0}, operation="MULTIPLY")})
    n(end, {"Geometry": n("SubdivideMesh", {"Mesh": inner_end.outputs["Geometry"], "Level": 1})})
    return end


for kind in ("Mesh", "Point Cloud", "Curve", "Instances", "Volume", "Grease Pencil"):
    for remove in (True, False):
        for which in ("Geometry", "Component"):
            case(f"part_{kind}_{remove}_{which}", part(kind, remove, which))
case("bundles", bundles)
case("items", items)
for name, through in THROUGH.items():
    case("carried_" + name, carried(through))
for count in (0, 1, 4, -2):
    case(f"grown_{count}", grown(count))
case("nested", nested)
