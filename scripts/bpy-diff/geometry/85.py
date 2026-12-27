# Curves on points made of the guide curves nearest to each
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




def guides(n, count=9, points=None):
    """Curves of different lengths and numbers of points, with values of every kind on both domains. The whole numbers are
    such that none falls halfway between two, where the last digit of a length would decide"""
    line = n("CurvePrimitiveLine", {"End": (0.3, 0.2, 2)})
    at = n("Points", {"Count": count, "Position": rand(n, (-1, -1, 0), (1, 1, 0.3), 40)})
    c = n("RealizeInstances", {0: n("InstanceOnPoints", {"Points": at, "Instance": line, "Scale": rand(n, 0.4, 1.4, 41, "FLOAT")})})
    c = n("ResampleCurve", {0: c, "Count": points or rand(n, 2, 8, 42, "INT")})
    c = n("SetPosition", {0: c, "Offset": rand(n, (0, 0, 0), (0.2, 0.2, 0.2), 43)})
    c = n("SetCurveTilt", {0: n("SetCurveRadius", {0: c, "Radius": rand(n, 0, 1, 44, "FLOAT")}), "Tilt": rand(n, 0, 2, 45, "FLOAT")})
    for i, d in enumerate(["POINT", "CURVE"]):
        c = stored(n, c, {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), i), "i_" + d: n("FunctionNodeIntegerMath", {0: rand(n, 0, 90, i, "INT"), 1: 420}, operation="MULTIPLY"), "b_" + d: some(n, i + 10, 0.5), "r_" + d: of_type(n, "QUATERNION", i + 20), "c_" + d: n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, i + 30, "FLOAT")})}, d)
    return c


roots = lambda n, count=30: stored(n, n("SetID", {0: n("Points", {"Count": count, "Position": rand(n, (-1, -1, 0), (1, 1, 0.3), 46)}), "ID": rand(n, 0, 99, 47, "INT")}), {"own": of_type(n, "FLOAT"), "i_POINT": n("InputIndex"), "v_CURVE": n("InputIndex")})
up = lambda n: {"Guide Up": rand(n, (-1, -1, -1), (1, 1, 1), 48), "Point Up": rand(n, (-1, -1, -1), (1, 1, 1), 49)}


def drawn(n, g, p):
    """As a mesh, without the turns: along a smooth curve those are another matter"""
    return n("CurveToMesh", {0: n("RemoveAttribute", {0: between(n, g, p), "Name": "r_POINT"})})


def between(n, g, p, **inputs):
    node = n("InterpolateCurves", {"Guide Curves": g, "Points": p, **inputs})
    return stored(n, node, {"closest": node.outputs[1], "weight": node.outputs[2]}, "CURVE")


for most in (-1, 0, 1, 2, 4, 20):
    case(f"most_{most}", lambda n: between(n, guides(n), roots(n), **{"Max Neighbors": most}))
    case(f"most_{most}_up", lambda n: between(n, guides(n), roots(n), **{"Max Neighbors": most}, **up(n)))
case("same_counts", lambda n: between(n, guides(n, points=5), roots(n), **up(n)))
case("groups", lambda n: between(n, guides(n, 20), roots(n), **{"Guide Group ID": rand(n, 0, 3, 50, "INT"), "Point Group ID": rand(n, 0, 4, 51, "INT")}))
case("one_guide", lambda n: between(n, guides(n, 1), roots(n)))
case("on_roots", lambda n: between(n, guides(n), n("CurveToPoints", {0: n("TrimCurve", {0: guides(n), "End": 0.0}), "Count": 1})))
for name, turn in {"back": ((0, 0, 1), (0, 0, -1)), "aslant": ((3, 1, -1), (-3, -1, 1)), "same": ((0, 0, 1), (0, 0, 1)), "from_none": ((0, 0, 0), (0, 1, 0)), "to_none": ((1, -3, 2), (0, 0, 0)), "none": ((0, 0, 0), (0, 0, 0))}.items():
    case(f"up_{name}", lambda n: between(n, guides(n), roots(n, 5), **{"Guide Up": turn[0], "Point Up": turn[1]}))
case("up_normal", lambda n: between(n, guides(n), roots(n), **{"Guide Up": n("InputTangent"), "Point Up": rand(n, (-1, -1, -1), (1, 1, 1), 49)}))
case("on_mesh", lambda n: between(n, guides(n), stored(n, shape(n), {"m": n("InputIndex")})))
case("on_mesh_and_points", lambda n: between(n, guides(n), n("JoinGeometry", {0: [shape(n), roots(n)]})))
case("on_curves", lambda n: between(n, guides(n), curves(n)))
case("on_instances", lambda n: between(n, guides(n), instances(n)))
case("on_both", lambda n: between(n, guides(n), n("JoinGeometry", {0: [instances(n), roots(n, 3)]})))
case("on_nothing", lambda n: between(n, guides(n), []))
case("no_guides", lambda n: between(n, shape(n), roots(n)))
case("closed", lambda n: between(n, n("SetSplineCyclic", {0: guides(n), "Cyclic": some(n, 52)}), roots(n)))
for kind in ("BEZIER", "NURBS", "CATMULL_ROM"):
    case(f"of_{kind}", lambda n: between(n, n("CurveSplineType", {0: guides(n)}, spline_type=kind), roots(n)))
    case(f"of_{kind}_drawn", lambda n: drawn(n, n("CurveSplineType", {0: guides(n)}, spline_type=kind), roots(n)))
case("drawn", lambda n: drawn(n, n("SetSplineResolution", {0: guides(n), "Resolution": 3}), roots(n)))
case("many", lambda n: between(n, guides(n, 200), roots(n, 600)))
for most in (1, 2, 4):
    case(f"matrices_{most}", lambda n: between(n, stored(n, stored(n, guides(n), {"m": of_type(n, "FLOAT4X4", 53)}), {"k": of_type(n, "FLOAT4X4", 54)}, "CURVE"), roots(n), **{"Max Neighbors": most}))
case("matrices_no_guide", lambda n: between(n, stored(n, stored(n, guides(n), {"m": of_type(n, "FLOAT4X4", 53)}), {"k": of_type(n, "FLOAT4X4", 54)}, "CURVE"), roots(n), **{"Guide Group ID": 7}))
case("small", lambda n: between(n, n("Transform", {0: guides(n), "Scale": (0.01, 0.01, 0.01)}), n("Transform", {0: roots(n), "Scale": (0.01, 0.01, 0.01)}), **up(n)))
case("guides_as_instances", lambda n: between(n, n("GeometryToInstance", {0: guides(n)}), roots(n)))
case("halfway", lambda n: between(n, n("RealizeInstances", {0: n("InstanceOnPoints", {"Points": n("MeshLine", {"Count": 2, "Offset": (1, 0, 0)}), "Instance": n("CurvePrimitiveLine")})}), n("Points", {"Count": 1, "Position": (0.5, 0, 0)}), **{"Max Neighbors": 1}))
