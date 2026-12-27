# What meets what: the corners, edges and points of a mesh's and a curve's elements by their numbers
import bpy


def case(name, make, data=None):
    """An object whose geometry nodes give what make returns: n(type, {input: value or socket}, setting=...) adds a node"""
    ob = bpy.data.objects.new(name, data or bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    def n(kind, inputs={}, **settings):
        node = g.nodes.new(kind if "Node" in kind else "GeometryNode" + kind)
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

    out = make(n)
    g.links.new(out if isinstance(out, bpy.types.NodeSocket) else out.outputs[0], n("NodeGroupOutput").inputs[0])
    ob.modifiers.new("GN", "NODES").node_group = g
    return ob


KINDS = {"VECTOR": "FLOAT_VECTOR", "VALUE": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "ROTATION": "QUATERNION", "MATRIX": "FLOAT4X4", "RGBA": "FLOAT_COLOR"}


def stored(n, c, values, domain="POINT"):
    """Values kept under names, each of the type of its socket"""
    for name, v in values.items():
        v = v if isinstance(v, bpy.types.NodeSocket) else v.outputs[0]
        c = n("StoreNamedAttribute", {"Geometry": c, "Name": name, "Value": v}, data_type=KINDS[v.type], domain=domain)
    return c


def rand(n, a, b, seed=0, kind="FLOAT_VECTOR"):
    return n("FunctionNodeRandomValue", {"Min": a, "Max": b, "Seed": seed}, data_type=kind).outputs[0]


def some(n, seed, p=0.6):
    return n("FunctionNodeRandomValue", {"Probability": p, "Seed": seed}, data_type="BOOLEAN")


def outs(node, prefix=""):
    return {prefix + s.name: s for s in node.outputs if s.enabled}


def shape(n):
    """A closed box, an open bent sheet with some smooth faces, two loose edges and three loose points"""
    sheet = n("MeshGrid", {"Size X": 2, "Size Y": 2, "Vertices X": 4, "Vertices Y": 3})
    sheet = n("SetPosition", {0: sheet, "Offset": rand(n, (0, 0, 1), (0.1, 0.1, 2), 90)})
    line = n("Transform", {0: n("MeshLine", {"Count": 3}), "Translation": (3, 0, 0)})
    dots = n("PointsToVertices", {0: n("Points", {"Count": 3, "Position": rand(n, (4, 0, 0), (5, 1, 1), 91)})})
    m = n("JoinGeometry", {0: [dots, line, sheet, n("MeshCube", {"Size": (1, 2, 1.5)})]})
    return n("SetShadeSmooth", {0: m, "Selection": some(n, 92)})


DOMAINS = ["POINT", "EDGE", "FACE", "CORNER"]
KIND_LIST = ["FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "QUATERNION", "FLOAT4X4"]


def of_type(n, kind, seed=1):
    v = rand(n, (-1, -1, -1), (1, 1, 1), seed)
    turn = n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), seed)})
    if kind == "FLOAT":
        return rand(n, -1, 1, seed, "FLOAT")
    if kind == "INT":
        return rand(n, -20, 20, seed, "INT")
    if kind == "BOOLEAN":
        return some(n, seed, 0.7)
    if kind == "FLOAT_COLOR":
        return rand(n, (0, 0, 0), (1, 1, 1), seed)
    return turn if kind == "QUATERNION" else n("FunctionNodeCombineTransform", {0: v, 1: turn}) if kind == "FLOAT4X4" else v


def cloud(n, count=60, seed=50):
    return n("Points", {"Count": count, "Position": rand(n, (-2, -2, -2), (5, 2, 2), seed)})


def curves(n):
    a = n("CurvePrimitiveCircle", {"Resolution": 5})
    b = n("CurvePrimitiveQuadrilateral")
    return n("JoinGeometry", {0: [a, b, n("CurvePrimitiveLine")]})


def instances(n):
    return n("InstanceOnPoints", {"Points": cloud(n, 7), "Instance": n("MeshCube")})


def everywhere(n, g, make, domains):
    """What a lookup gives on each domain, with its own element and with others that may not be there"""
    for d in domains:
        g = stored(n, g, outs(make(n, None), d + "_own_"), d)
        g = stored(n, g, outs(make(n, rand(n, -4, 40, 5, "INT")), d + "_any_"), d)
    return g


# (node, its index input, whether it sorts)
MESH = [("CornersOfEdge", "Edge Index", True), ("CornersOfFace", "Face Index", True), ("CornersOfVertex", "Vertex Index", True), ("EdgesOfVertex", "Vertex Index", True), ("EdgesOfCorner", "Corner Index", False), ("FaceOfCorner", "Corner Index", False), ("VertexOfCorner", "Corner Index", False)]
CURVE = [("PointsOfCurve", "Curve Index", True), ("CurveOfPoint", "Point Index", False)]
SHAPES = {"shape": shape, "ico": lambda n: n("MeshIcoSphere", {"Subdivisions": 2}), "drum": lambda n: n("MeshCylinder", {"Vertices": 7}), "ring": lambda n: n("MeshCircle", {"Vertices": 5}), "curves": curves, "cloud": lambda n: cloud(n, 9)}


def lookup(kind, index, sorts, by=None, at=None):
    def make(n, i):
        given = {index: i} if i else {}
        if at is not None:
            given["Sort Index"] = at(n) if callable(at) else at
        if by:
            given["Weights"] = by(n)
        return n(kind, given)
    return make


ORDERS = {"first": (None, None), "second": (None, 1), "last": (None, -1), "far": (None, 7), "back": (None, -9), "weights": (lambda n: rand(n, -1, 1, 8, "FLOAT"), 0),
          "ties": (lambda n: rand(n, 0, 1, 8, "INT"), 1), "any": (lambda n: rand(n, -1, 1, 9, "FLOAT"), lambda n: rand(n, -9, 9, 3, "INT")), "down": (lambda n: n("ShaderNodeMath", {0: n("InputIndex"), 1: -1}, operation="MULTIPLY"), 0)}
for name, make in SHAPES.items():
    domains = ["POINT"] if name == "cloud" else ["POINT", "CURVE"] if name == "curves" else DOMAINS
    for kind, index, sorts in MESH + CURVE:
        if name not in ("shape", "curves") and (kind, index, sorts) in CURVE:
            continue
        for order, (by, i) in ORDERS.items() if sorts else [("first", (None, None))]:
            case(f"{kind}_{name}_{order}", lambda n: everywhere(n, make(n), lookup(kind, index, sorts, by, i), domains))
    for kind, index in [("OffsetCornerInFace", "Corner Index"), ("OffsetPointInCurve", "Point Index")]:
        def moved(n):
            g = make(n)
            for k, by in enumerate([None, 1, -1, 7, -12, "any"]):
                offset = {} if by is None else {"Offset": rand(n, -9, 9, 3, "INT") if by == "any" else by}
                g = everywhere(n, g, lambda n, i: n(kind, {**offset, **({index: i} if i else {})}), domains)
                g = stored(n, g, outs(n(kind, offset), f"by{k}_"), "CORNER" if kind == "OffsetCornerInFace" and name not in ("curves", "cloud") else "POINT")
            return g
        case(f"{kind}_{name}", moved)
case("one", lambda n: n("SetPosition", {0: shape(n), "Offset": n("CornersOfVertex", {"Vertex Index": 3}).outputs[1]}))
case("read_outside", lambda n: stored(n, n("Points", {"Count": n("CornersOfFace", {"Face Index": 1}).outputs[1]}), {"i": n("InputIndex")}))
case("read_there", lambda n: stored(n, cloud(n, 9), {"i": n("SampleIndex", {0: shape(n), 1: n("EdgesOfVertex", {"Sort Index": 1}), 2: n("InputIndex")}, data_type="INT")}))
case("on_instances", lambda n: stored(n, instances(n), {**outs(n("CornersOfVertex"), "a"), **outs(n("PointsOfCurve"), "b"), **outs(n("OffsetPointInCurve", {1: 1}), "c")}, "INSTANCE"))
