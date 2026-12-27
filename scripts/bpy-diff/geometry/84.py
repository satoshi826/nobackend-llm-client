# The attributes of one geometry put on another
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




def laden(n, m, domains=DOMAINS, seed=0):
    """The same with values of every kind on every domain"""
    for i, d in enumerate(domains, seed):
        m = stored(n, m, {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), i), "i_" + d: rand(n, 0, 9, i, "INT"), "b_" + d: some(n, i + 10, 0.5), "r_" + d: of_type(n, "QUATERNION", i + 20), "c_" + d: n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, i + 30, "FLOAT")}), "m_" + d: of_type(n, "FLOAT4X4", i + 40)}, d)
    return m


def moved_(n, m):
    return n("Transform", {0: m, "Translation": (4, 5, 6)})


transfer = lambda n, t, s, **inputs: n("TransferAttributes", {"Target": t, "Source": s, "Exclude Names": True, **inputs})
ids = lambda n, *domains: {f"{side} {d} ID": rand(n, 0, 12, i, "INT") for side, i in (("Target", 50), ("Source", 51)) for d in domains}
source = lambda n: laden(n, moved_(n, shape(n)))
ball = lambda n: n("MeshUVSphere", {"Segments": 7, "Rings": 5})
for name, make in {"ball": ball, "shape": shape, "laden": lambda n: laden(n, shape(n), seed=3)}.items():
    case(f"mesh_{name}", lambda n: transfer(n, make(n), source(n)))
    case(f"mesh_{name}_ids", lambda n: transfer(n, make(n), source(n), **ids(n, "Point", "Edge", "Face", "Corner")))
    case(f"mesh_{name}_back", lambda n: transfer(n, source(n), make(n), **ids(n, "Point", "Face")))
case("mesh_one_id", lambda n: transfer(n, ball(n), source(n), **{"Source Point ID": n("FunctionNodeInputInt", integer=3)}))
other = lambda n: stored(n, stored(n, shape(n), {"x": rand(n, 0, 9, 60, "INT"), "y": some(n, 61), "z": of_type(n, "FLOAT_VECTOR", 62)}), {"w": rand(n, 0, 9, 63, "FLOAT")}, "FACE")
case("mesh_types", lambda n: transfer(n, other(n), stored(n, stored(n, ball(n), {"x": of_type(n, "FLOAT_VECTOR", 64), "z": rand(n, 0, 9, 65, "FLOAT")}, "EDGE"), {"y": rand(n, 0, 9, 66, "FLOAT"), "w": rand(n, 0, 9, 67, "INT")}), **ids(n, "Point", "Edge")))
case("points", lambda n: transfer(n, cloud(n, 20), laden(n, cloud(n, 12, 52), ["POINT"]), **ids(n, "Point")))
case("points_id", lambda n: transfer(n, cloud(n, 20), n("SetID", {0: cloud(n, 12, 52), "ID": rand(n, 0, 99, 53, "INT")})))
case("curves", lambda n: transfer(n, curves(n), laden(n, moved_(n, curves(n)), ["POINT", "CURVE"]), **ids(n, "Point")))
case("curves_ids", lambda n: transfer(n, n("SetSplineCyclic", {0: curves(n), "Cyclic": False}), laden(n, curves(n), ["POINT", "CURVE"]), **ids(n, "Curve")))
case("instances", lambda n: transfer(n, instances(n), stored(n, n("InstanceOnPoints", {"Points": cloud(n, 5, 54), "Instance": n("MeshCone")}), {"a": rand(n, 0, 9, 55, "INT")}, "INSTANCE")))
everything = lambda n, seed: n("JoinGeometry", {0: [cloud(n, 20, seed), curves(n), shape(n)]})
case("everything", lambda n: transfer(n, everything(n, 56), laden(n, everything(n, 57), ["POINT"])))
case("other_part", lambda n: transfer(n, cloud(n, 9), source(n)))
case("nothing", lambda n: transfer(n, cloud(n, 9), []))
case("no_target", lambda n: transfer(n, [], cloud(n, 9)))
case("not_named", lambda n: transfer(n, ball(n), source(n), **{"Exclude Names": False}))
case("text", lambda n: transfer(n, ball(n), source(n), **{"Exclude Names": False, "Attribute Names": "v_*"}))
case("text_left_out", lambda n: transfer(n, ball(n), source(n), **{"Attribute Names": "v_*"}))


def captured(n):
    """A value kept on the source under no name"""
    c = n("CaptureAttribute", {0: shape(n)})
    c.capture_items.new("VECTOR", "Value")
    c.id_data.links.new(n("InputPosition").outputs[0], c.inputs[1])
    return stored(n, transfer(n, ball(n), c.outputs[0], **ids(n, "Point")), {"was": c.outputs[1]})


case("captured", captured)
