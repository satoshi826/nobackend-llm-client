# Values made even with those of their neighbours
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


TYPES = ["FLOAT", "INT", "FLOAT_VECTOR", "FLOAT_COLOR"]
blur = lambda n, kind, **inputs: n("BlurAttribute", {"Value": of_type(n, kind, 2), **inputs}, data_type=kind)


def strip(n):
    """Faces that share two edges with the next, an edge with three faces, and one face twice over a corner"""
    a = n("ExtrudeMesh", {0: n("MeshGrid", {"Vertices X": 3, "Vertices Y": 2}), "Selection": n("FunctionNodeCompare", {"A": n("InputIndex"), "B": 2}, data_type="INT", operation="LESS_EQUAL")}, mode="EDGES")
    b = n("MeshCylinder", {"Vertices": 3, "Side Segments": 2})
    return n("JoinGeometry", {0: [b, a]})


def bent(n):
    """Curves open and closed, of one point and of two, with values of their own"""
    one = n("CurvePrimitiveLine")
    alone = n("DeleteGeometry", {0: n("CurvePrimitiveLine"), "Selection": n("InputIndex")})
    return n("JoinGeometry", {0: [curves(n), one, alone, n("SetSplineCyclic", {0: n("CurvePrimitiveLine"), "Cyclic": True}), n("CurvePrimitiveBezierSegment")]})


for kind in TYPES:
    for d in DOMAINS:
        for name, make in {"shape": shape, "strip": strip}.items():
            case(f"{name}_{d}_{kind}", lambda n: stored(n, make(n), {
                "once": blur(n, kind), "none": blur(n, kind, Iterations=0), "less": blur(n, kind, Iterations=-2), "more": blur(n, kind, Iterations=7),
                "weighed": blur(n, kind, Iterations=3, Weight=rand(n, 0, 1, 4, "FLOAT")), "beyond": blur(n, kind, Iterations=2, Weight=rand(n, 0.5, 3, 5, "FLOAT")),
                "below": blur(n, kind, Iterations=2, Weight=rand(n, -0.1, 0, 5, "FLOAT")), "still": blur(n, kind, Weight=0.0)}, d))
    for d in ("POINT", "CURVE"):
        case(f"bent_{d}_{kind}", lambda n: stored(n, bent(n), {"once": blur(n, kind), "more": blur(n, kind, Iterations=5), "weighed": blur(n, kind, Iterations=3, Weight=rand(n, 0, 1, 4, "FLOAT"))}, d))
    case(f"points_{kind}", lambda n: stored(n, cloud(n, 9), {"v": blur(n, kind, Iterations=3)}))
    case(f"instances_{kind}", lambda n: stored(n, instances(n), {"v": blur(n, kind, Iterations=3)}, "INSTANCE"))
case("same", lambda n: stored(n, shape(n), {"v": n("BlurAttribute", {0: 0.3, "Iterations": 3}), "i": n("BlurAttribute", {0: 3}, data_type="INT")}))
case("read_elsewhere", lambda n: stored(n, shape(n), {"v": n("FieldOnDomain", {0: n("BlurAttribute", {0: n("InputPosition"), "Iterations": 4}, data_type="FLOAT_VECTOR")}, data_type="FLOAT_VECTOR", domain="FACE")}))
case("moved", lambda n: n("SetPosition", {0: n("MeshGrid", {"Vertices X": 12, "Vertices Y": 9}), "Position": n("BlurAttribute", {0: rand(n, (-1, -1, -1), (1, 1, 1), 6), "Iterations": 20, "Weight": 0.6}, data_type="FLOAT_VECTOR")}))
case("times_field", lambda n: stored(n, shape(n), {"v": n("BlurAttribute", {0: n("InputPosition"), "Iterations": n("InputIndex")}, data_type="FLOAT_VECTOR")}))
