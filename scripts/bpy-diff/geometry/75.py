# The mean, median, range and spread of a field over the elements of a group, and matrices taken apart into turns and a scale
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


STATS = {"FieldAverage": ["FLOAT", "FLOAT_VECTOR"], "FieldMinAndMax": ["FLOAT", "INT", "FLOAT_VECTOR"], "FieldVariance": ["FLOAT", "FLOAT_VECTOR"]}
SHAPES = {"shape": (shape, DOMAINS), "curves": (curves, ["POINT", "CURVE"]), "instances": (instances, ["INSTANCE"])}
for node, kinds in STATS.items():
    for kind in kinds:
        for name, (make, domains) in SHAPES.items():
            for d in domains:
                def over(n):
                    c, v = make(n), of_type(n, kind)
                    groups = {"all": {}, "some": {"Group Index": rand(n, -1, 2, 7, "INT")}, "each": {"Group Index": n("InputIndex")}, "one": {"Group Index": 5}}
                    for to in domains if kind != "INT" else [d]:
                        for g, given in groups.items():
                            c = stored(n, c, outs(n(node, {"Value": v, **given}, data_type=kind, domain=d), f"{to}_{g}_"), to)
                    return c
                case(f"{node}_{kind}_{name}_{d}", over)
        case(f"{node}_{kind}_missing", lambda n: stored(n, cloud(n, 4), outs(n(node, {"Value": of_type(n, kind)}, data_type=kind, domain="FACE"))))
        case(f"{node}_{kind}_same", lambda n: stored(n, cloud(n, 4), outs(n(node, {"Value": 3}, data_type=kind)) if kind != "FLOAT_VECTOR" else outs(n(node, {"Value": (1, 2, 3)}, data_type=kind))))
        case(f"{node}_{kind}_few", lambda n: stored(n, cloud(n, 2), outs(n(node, {"Value": of_type(n, kind)}, data_type=kind))))
case("center", lambda n: n("SetPosition", {0: shape(n), "Offset": n("ShaderNodeVectorMath", {0: n("FieldAverage", {0: n("InputPosition"), 1: n("InputMeshIsland")}, data_type="FLOAT_VECTOR"), "Scale": -1.0}, operation="SCALE")}))


def matrix(n, some, seed):
    """Matrices with a move, flat ones, mirrored ones along the axes, one of rank 1, and symmetric ones"""
    x = lambda k: rand(n, -2.0, 2.0, seed * 100 + k, "FLOAT")
    if some == "axes":
        return n("FunctionNodeCombineMatrix", {0: x(0), 5: x(1), 10: x(2)})
    if some == "line":
        return n("FunctionNodeCombineMatrix", {5: 0.0, 10: 0.0})
    if some == "nothing":
        return n("FunctionNodeCombineMatrix", {0: 0.0, 5: 0.0, 10: 0.0})
    if some == "even":
        return n("FunctionNodeCombineMatrix", {c * 4 + r: x(10 * min(r, c) + max(r, c)) for r in range(3) for c in range(3)})
    return n("FunctionNodeCombineMatrix", {k: x(k) for k in range(16)})


for some_ in ("any", "axes", "line", "nothing", "even"):
    case(f"taken_apart_{some_}", lambda n: stored(n, cloud(n, 60), outs(n("FunctionNodeMatrixSVD", {0: matrix(n, some_, 5)}))))
