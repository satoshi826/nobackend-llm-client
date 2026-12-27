# Elements copied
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


def laden(n, m):
    """The same with values of every kind on every domain"""
    for i, d in enumerate(DOMAINS):
        m = stored(n, m, {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), i), "i_" + d: rand(n, 0, 9, i, "INT"), "b_" + d: some(n, i + 10, 0.5)}, d)
    m = stored(n, m, {"r": n("FunctionNodeEulerToRotation", {0: rand(n, (0, 0, 0), (3, 3, 3), 7)})}, "POINT")
    m = stored(n, m, {"c": n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, 8, "FLOAT")})}, "FACE")
    m = n("StoreNamedAttribute", {0: m, "Name": "uv", "Value": rand(n, (0, 0, 0), (1, 1, 1), 9)}, data_type="FLOAT2", domain="CORNER")
    m = n("StoreNamedAttribute", {0: m, "Name": "two", "Value": rand(n, (0, 0, 0), (1, 1, 1), 11)}, data_type="FLOAT2", domain="FACE")
    return n("SetMaterialIndex", {0: m, "Material Index": rand(n, 0, 3, 20, "INT")})


def kept(n, m, use):
    """A node's result with a value read before it, which comes along under no name"""
    c = n("CaptureAttribute", {0: m}, domain="POINT")
    c.capture_items.new("VECTOR", "Value")
    return stored(n, use(c), {"was": c.outputs[1]}, "POINT")


def at_(n, *some):
    """Selects elements by their numbers"""
    out = None
    for i in some:
        e = n("FunctionNodeCompare", {"A": n("InputIndex"), "B": i}, data_type="INT", operation="EQUAL")
        out = n("FunctionNodeBooleanMath", {0: out, 1: e}, operation="OR") if out else e
    return out


def without(n, m, *faces):
    return n("DeleteGeometry", {0: m, "Selection": at_(n, *faces)}, domain="FACE")


def bare(n, m, *faces):
    """Faces taken away and their edges left"""
    return n("DeleteGeometry", {0: m, "Selection": at_(n, *faces)}, domain="FACE", mode="ONLY_FACE")


def lumpy(n, m, seed=50):
    return n("SetPosition", {0: m, "Offset": rand(n, (0, 0, 0), (0.2, 0.2, 0.2), seed)})


MESHES = {
    "shape": shape,
    "fan": lambda n: n("MeshCircle", {"Vertices": 6}, fill_type="TRIANGLE_FAN"),
    "disc": lambda n: lumpy(n, n("MeshCircle", {"Vertices": 9}, fill_type="NGON")),
    "ring": lambda n: n("MeshCircle", {"Vertices": 5}),
    "corners": lambda n: without(n, n("MeshGrid", {"Vertices X": 4, "Vertices Y": 4}), 0, 4),
    "wires": lambda n: lumpy(n, bare(n, n("MeshGrid", {"Vertices X": 5, "Vertices Y": 5}), 2, 3, 4, 9, 11, 12)),
    "drum": lambda n: lumpy(n, n("MeshCylinder", {"Vertices": 7})),
    "ball": lambda n: n("MeshIcoSphere", {"Subdivisions": 1}),
}
def ided(n, m, d="POINT"):
    return stored(n, m, {"id": n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 10}, operation="ADD")}, d)


def threads(n):
    m = n("JoinGeometry", {0: [n("CurvePrimitiveBezierSegment", {0: 3}), n("CurvePrimitiveCircle", {"Resolution": 3}), n("Transform", {0: n("CurvePrimitiveLine"), "Translation": (3, 0, 0)})]})
    for d in ("POINT", "CURVE"):
        m = stored(n, m, {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), 5)}, d)
    return m


def everything(n):
    inst = n("InstanceOnPoints", {0: n("Points", {"Count": 3, "Position": rand(n, (0, 0, 0), (5, 5, 5))}), "Instance": laden(n, n("MeshCube"))})
    return n("JoinGeometry", {0: [inst, n("Points", {"Count": 5, "Position": rand(n, (0, 0, 0), (5, 5, 5))}), threads(n), laden(n, shape(n))]})


def by_number(n, seed, p=0.6):
    return n("FunctionNodeRandomValue", {"Probability": p, "Seed": seed, "ID": n("InputIndex")}, data_type="BOOLEAN")


def copies(n, m, d, amount):
    e = n("DuplicateElements", {0: m, "Selection": by_number(n, 40), "Amount": amount}, domain=d)
    out = e.outputs[0]
    for on in ("POINT", "FACE", "CURVE", "INSTANCE"):
        out = stored(n, out, {"copy_" + on: e.outputs[1]}, on)
    return out


for d in ("POINT", "EDGE", "FACE", "SPLINE", "INSTANCE"):
    case("copies_" + d, lambda n: copies(n, everything(n), d, 2))
    case("copies_some_" + d, lambda n: copies(n, everything(n), d, rand(n, -1, 4, 41, "INT")))
    case("copies_ids_" + d, lambda n: copies(n, ided(n, everything(n)), d, 3))
    case("copies_other_ids_" + d, lambda n: copies(n, ided(n, everything(n), {"POINT": "FACE", "SPLINE": "CURVE"}.get(d, d)), d, 3))
    case("copies_captured_" + d, lambda n: kept(n, shape(n), lambda m: copies(n, m, d, 2)))
case("copies_none", lambda n: n("DuplicateElements", {0: everything(n), "Amount": 0}, domain="FACE"))
