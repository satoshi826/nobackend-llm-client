# The nearest of a geometry's points, edges or faces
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


def solid(n):
    """A closed lumpy ball, a larger face beside it, a loose edge and loose points"""
    a = n("SetPosition", {0: n("MeshUVSphere", {"Segments": 7, "Rings": 5, "Radius": 1.2}), "Offset": rand(n, (0, 0, 0), (0.15, 0.15, 0.15), 60)})
    b = n("SetPosition", {0: n("MeshCircle", {"Vertices": 7, "Radius": 1.5}, fill_type="NGON"), "Offset": rand(n, (3, 0, 0), (3.2, 0.2, 0.3), 61)})
    return n("JoinGeometry", {0: [n("Transform", {0: n("MeshLine", {"Count": 3}), "Translation": (0, 2, 0)}), n("PointsToVertices", {0: cloud(n, 4, 62)}), b, a]})


grouped = lambda n: {"Group ID": rand(n, 0, 3, 5, "INT"), "Sample Group ID": rand(n, -1, 4, 6, "INT")}
for target in ("POINTS", "EDGES", "FACES"):
    near = lambda n, g, prefix="", **inputs: outs(n("Proximity", {"Target": g, **inputs}, target_element=target), prefix)
    parts = {"solid": solid, "sheet": shape, "cloud": lambda n: cloud(n, 20, 9), "curves": curves, "instances": instances, "wire": lambda n: n("MeshLine", {"Count": 5}), "one": lambda n: n("Points"),
             "both": lambda n: n("JoinGeometry", {0: [cloud(n, 30, 9), solid(n), curves(n)]}), "none": lambda n: None}
    for name, make in parts.items():
        given = lambda n: {} if name == "none" else {"Target": make(n)}
        case(f"{target}_{name}", lambda n: stored(n, cloud(n, 150), outs(n("Proximity", given(n), target_element=target))))
        if name != "none":
            case(f"{target}_{name}_groups", lambda n: stored(n, cloud(n, 150), near(n, make(n), **grouped(n))))
    case(f"{target}_group_field", lambda n: stored(n, cloud(n, 150), near(n, solid(n), **{"Group ID": n("InputIndex"), "Sample Group ID": n("InputIndex")})))
    case(f"{target}_given", lambda n: stored(n, cloud(n, 50), near(n, solid(n), **{"Source Position": rand(n, (-2, -2, -2), (5, 2, 2), 8)})))
    case(f"{target}_mesh", lambda n: stored(n, shape(n), near(n, solid(n)), "FACE"))
    case(f"{target}_one", lambda n: n("SetPosition", {0: n("MeshCube"), "Offset": near(n, solid(n), **{"Source Position": (0.2, 0.3, 5)})["Position"]}))
    case(f"{target}_other_group", lambda n: stored(n, cloud(n, 5), near(n, solid(n), **{"Sample Group ID": 1})))
    # Without places as near to several, which a round ball has around its middle
    case(f"{target}_big", lambda n: stored(n, cloud(n, 500), near(n, n("SetPosition", {0: n("MeshIcoSphere", {"Radius": 1.3, "Subdivisions": 4}), "Offset": rand(n, (0, 0, 0), (0.1, 0.1, 0.1), 63)}))))
