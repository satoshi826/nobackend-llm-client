# Hashes of every kind of value, and the warning that passes its switch on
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


def exact(n, kind, seed=1):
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


SOCKETS = {"FLOAT": "FLOAT", "INT": "INT", "FLOAT_VECTOR": "VECTOR", "FLOAT_COLOR": "RGBA", "QUATERNION": "ROTATION", "FLOAT4X4": "MATRIX"}


def exact(n, kind, seed=1):
    """Values of a kind without a rounded last bit, which would give another hash"""
    part = lambda k: n("ShaderNodeMath", {0: rand(n, -40, 40, seed * 100 + k, "INT"), 1: 8.0}, operation="DIVIDE")
    half = lambda k: n("ShaderNodeMath", {0: some(n, seed * 100 + k, 0.5), 1: 0.5}, operation="SUBTRACT")
    if kind == "FLOAT":
        return part(0)
    if kind == "INT":
        return rand(n, -2000, 2000, seed, "INT")
    if kind == "FLOAT_VECTOR":
        return n("ShaderNodeCombineXYZ", {k: part(k) for k in range(3)})
    if kind == "FLOAT_COLOR":
        return n("FunctionNodeCombineColor", {k: part(k) for k in range(4)})
    if kind == "QUATERNION":
        return n("FunctionNodeQuaternionToRotation", {k: half(k) for k in range(4)})
    return n("FunctionNodeCombineMatrix", {k: part(k) for k in range(16)})


hashed = lambda n, t, v, seed=0: n("FunctionNodeHashValue", {"Value": v, "Seed": seed}, data_type=t)
for kind, t in SOCKETS.items():
    case(f"hash_{t}", lambda n: stored(n, cloud(n, 50), {"plain": hashed(n, t, exact(n, kind)), "seeded": hashed(n, t, exact(n, kind, 2), rand(n, -9, 9, 3, "INT")), "one_seed": hashed(n, t, exact(n, kind, 2), 7)}))
    case(f"hash_{t}_default", lambda n: stored(n, cloud(n, 3), {"plain": n("FunctionNodeHashValue", data_type=t), "seeded": n("FunctionNodeHashValue", {"Seed": n("InputIndex")}, data_type=t)}))
    # A switch linked to a matrix gives nothing
    if t != "MATRIX":
        case(f"hash_{t}_switch", lambda n: stored(n, cloud(n, 20), {"b": hashed(n, t, some(n, 4))}))
case("hash_zero", lambda n: stored(n, cloud(n, 3), {"minus": hashed(n, "FLOAT", n("ShaderNodeMath", {0: 0.0, 1: -1.0}, operation="MULTIPLY")), "big": hashed(n, "FLOAT", 1e30), "most": hashed(n, "INT", 2147483647, -2147483648)}))
WORDS = ["", "a", "ab", "abc", "abcd", "Hair", "é", "日本語", "Hello, World", "The quick brown fox jumps over the lazy dog " * 4]
case("hash_words", lambda n: stored(n, cloud(n, 4), {f"w{i}": hashed(n, "STRING", w, n("InputIndex")) for i, w in enumerate(WORDS)}))
case("hash_id", lambda n: n("SetPosition", {0: cloud(n, 9), "Offset": rand(n, 0.0, 1.0, hashed(n, "INT", 4, 5), "FLOAT")}))
case("warning", lambda n: stored(n, cloud(n, 9), {"on": n("GeometryNodeWarning", {"Message": "Look"}), "off": n("GeometryNodeWarning", {"Show": False}, warning_type="INFO"), "field": n("GeometryNodeWarning", {"Show": some(n, 4)}, warning_type="WARNING")}))
