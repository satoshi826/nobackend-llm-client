# Values read at other elements, on other domains and of another geometry; sums and statistics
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


for d in DOMAINS:
    for kind in KIND_LIST:
        def sampled(n):
            c = cloud(n, 80)
            for clamp in (True, False):
                c = stored(n, c, {f"v{clamp}": n("SampleIndex", {"Geometry": shape(n), "Value": of_type(n, kind), "Index": rand(n, -5, 45, 3, "INT")}, data_type=kind, domain=d, clamp=clamp)})
            return c
        case(f"index_{d}_{kind}", sampled)
        case(f"at_{d}_{kind}", lambda n: stored(n, stored(n, shape(n), {"v": n("FieldAtIndex", {"Value": of_type(n, kind), "Index": rand(n, -5, 45, 3, "INT")}, data_type=kind, domain=d)}), {"f": n("FieldAtIndex", {"Value": of_type(n, kind), "Index": rand(n, -5, 45, 3, "INT")}, data_type=kind, domain=d)}, "FACE"))

        def moved(n):
            c = shape(n)
            for to in DOMAINS:
                c = stored(n, c, {"on_" + to: n("FieldOnDomain", {"Value": of_type(n, kind)}, data_type=kind, domain=d)}, to)
            return c
        if kind != "FLOAT4X4":
            case(f"on_{d}_{kind}", moved)
    case(f"nearest_{d}", lambda n: stored(n, cloud(n, 300), {"i": n("SampleNearest", {0: shape(n)}, domain=d), "j": n("SampleNearest", {0: shape(n), 1: rand(n, (-1, -2, -1), (5, 2, 2), 8)}, domain=d)}))
    case(f"nearest_points_{d}", lambda n: stored(n, cloud(n, 80), {"i": n("SampleNearest", {0: cloud(n, 20, 9)}, domain=d)}))
    case(f"nearest_curves_{d}", lambda n: stored(n, cloud(n, 80), {"i": n("SampleNearest", {0: curves(n)}, domain=d)}))
    case(f"nearest_both_{d}", lambda n: stored(n, cloud(n, 80), {"i": n("SampleNearest", {0: n("JoinGeometry", {0: [cloud(n, 20, 9), shape(n)]})}, domain=d)}))
    case(f"nearest_nothing_{d}", lambda n: stored(n, cloud(n, 3), {"i": n("SampleNearest", {}, domain=d)}))
case("index_default", lambda n: stored(n, cloud(n, 9), {"v": n("SampleIndex", {0: shape(n), 1: n("InputPosition")}, data_type="FLOAT_VECTOR"), "i": n("FieldAtIndex", {0: n("InputPosition")}, data_type="FLOAT_VECTOR")}))
for d in ["POINT", "CURVE", "INSTANCE", "EDGE"]:
    everything = lambda n: n("JoinGeometry", {0: [cloud(n, 20, 9), instances(n), curves(n)]})
    case(f"index_parts_{d}", lambda n: stored(n, cloud(n, 30), {"v": n("SampleIndex", {0: everything(n), 1: n("InputPosition"), 2: n("InputIndex")}, data_type="FLOAT_VECTOR", domain=d)}))
    case(f"index_curves_{d}", lambda n: stored(n, cloud(n, 30), {"v": n("SampleIndex", {0: curves(n), 1: n("InputPosition"), 2: n("InputIndex")}, data_type="FLOAT_VECTOR", domain=d)}))
case("index_single", lambda n: n("SetPosition", {0: n("MeshCube"), "Offset": n("SampleIndex", {0: shape(n), 1: n("InputPosition"), 2: 4}, data_type="FLOAT_VECTOR")}))
case("index_one", lambda n: n("MeshCube", {"Size": n("SampleIndex", {0: shape(n), 1: n("InputPosition"), 2: 9}, data_type="FLOAT_VECTOR")}))
case("index_two_parts", lambda n: stored(n, cloud(n, 30), {"v": n("SampleIndex", {0: n("JoinGeometry", {0: [cloud(n, 20, 9), shape(n)]}), 1: n("InputPosition"), 2: n("InputIndex")}, data_type="FLOAT_VECTOR")}))

for d in DOMAINS:
    for kind in ["FLOAT", "INT", "FLOAT_VECTOR", "TRANSFORM"]:
        def summed(n):
            value = of_type(n, "FLOAT4X4" if kind == "TRANSFORM" else kind)
            c = shape(n)
            c = stored(n, c, outs(n("AccumulateField", {"Value": value}, data_type=kind, domain=d), "all_"), d)
            c = stored(n, c, outs(n("AccumulateField", {"Value": value, "Group Index": rand(n, -1, 2, 7, "INT")}, data_type=kind, domain=d), "group_"), d)
            if kind != "TRANSFORM":
                c = stored(n, c, outs(n("AccumulateField", {"Value": value, "Group Index": rand(n, -1, 2, 7, "INT")}, data_type=kind, domain=d), "point_"))
            return c
        case(f"sum_{d}_{kind}", summed)
    for kind in ["FLOAT", "FLOAT_VECTOR"]:
        def counted(n):
            c = n("Points", {"Count": 1})
            c = stored(n, c, outs(n("AttributeStatistic", {"Geometry": shape(n), "Attribute": of_type(n, kind)}, data_type=kind, domain=d), "all_"))
            c = stored(n, c, outs(n("AttributeStatistic", {"Geometry": shape(n), "Selection": some(n, 7), "Attribute": of_type(n, kind)}, data_type=kind, domain=d), "some_"))
            c = stored(n, c, outs(n("AttributeStatistic", {"Geometry": shape(n), "Selection": n("ShaderNodeMath", {0: n("InputIndex"), 1: 1.5}, operation="LESS_THAN"), "Attribute": of_type(n, kind)}, data_type=kind, domain=d), "two_"))
            return stored(n, c, outs(n("AttributeStatistic", {"Geometry": shape(n), "Selection": False, "Attribute": of_type(n, kind)}, data_type=kind, domain=d), "none_"))
        case(f"statistic_{d}_{kind}", counted)
case("sum_curves", lambda n: stored(n, stored(n, curves(n), outs(n("AccumulateField"), "a")), outs(n("AccumulateField", {0: n("InputIndex")}, domain="CURVE"), "c"), "CURVE"))
case("sum_curve_groups", lambda n: stored(n, curves(n), outs(n("AccumulateField", {0: 1.0}, domain="CURVE"), "c")))
case("sum_instances", lambda n: stored(n, instances(n), outs(n("AccumulateField", {0: of_type(n, "FLOAT")}, domain="INSTANCE")), "INSTANCE"))
case("sum_missing", lambda n: stored(n, cloud(n, 5), outs(n("AccumulateField", domain="FACE"))))
case("on_missing", lambda n: stored(n, cloud(n, 5), {"a": n("FieldOnDomain", {0: n("InputIndex")}, domain="FACE"), "b": n("FieldAtIndex", {0: n("InputIndex")}, domain="FACE")}))
case("statistic_parts", lambda n: stored(n, n("Points"), outs(n("AttributeStatistic", {0: n("JoinGeometry", {0: [cloud(n, 20, 9), shape(n), curves(n), instances(n)]}), "Attribute": n("InputPosition")}, data_type="FLOAT_VECTOR"))))
case("statistic_instances", lambda n: stored(n, n("Points"), outs(n("AttributeStatistic", {0: n("JoinGeometry", {0: [cloud(n, 20, 9), shape(n), instances(n)]}), "Attribute": n("InputPosition")}, data_type="FLOAT_VECTOR", domain="INSTANCE"))))
case("statistic_curves", lambda n: stored(n, n("Points"), outs(n("AttributeStatistic", {0: n("JoinGeometry", {0: [cloud(n, 20, 9), curves(n)]}), "Attribute": n("InputPosition")}, data_type="FLOAT_VECTOR", domain="CURVE"))))
case("statistic_nothing", lambda n: stored(n, n("Points"), outs(n("AttributeStatistic", {"Attribute": 3.0}))))
case("statistic_used", lambda n: n("SetPosition", {0: shape(n), "Offset": n("ShaderNodeVectorMath", {0: n("AttributeStatistic", {0: shape(n), "Attribute": n("InputPosition")}, data_type="FLOAT_VECTOR"), "Scale": -1}, operation="SCALE")}))
for kind in ["QUATERNION", "FLOAT4X4", "FLOAT_COLOR"]:
    case(f"missing_{kind}", lambda n: stored(n, cloud(n, 3), {
        "sampled": n("SampleIndex", {1: of_type(n, kind)}, data_type=kind), "sampled_field": n("SampleIndex", {1: of_type(n, kind), 2: n("InputIndex")}, data_type=kind),
        "sampled_faces": n("SampleIndex", {0: cloud(n), 1: of_type(n, kind), 2: n("InputIndex")}, data_type=kind, domain="FACE"),
        "on": n("FieldOnDomain", {0: of_type(n, kind)}, data_type=kind, domain="FACE"), "at": n("FieldAtIndex", {0: of_type(n, kind)}, data_type=kind, domain="FACE")}))
# From inside a ball, as from outside its corners are nearest, and which of the edges and faces there Blender takes is by its search
case("nearest_big", lambda n: stored(n, n("Points", {"Count": 500, "Position": rand(n, (-0.6, -0.6, -0.6), (0.6, 0.6, 0.6), 5)}), {f"i{d}": n("SampleNearest", {0: n("MeshIcoSphere", {"Radius": 1.3, "Subdivisions": 4})}, domain=d) for d in DOMAINS}))
