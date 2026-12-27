# Elements that lie close together numbered, and points of one number made one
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




def laden(n, m, domains=DOMAINS):
    """The same with values of every kind on every domain"""
    for i, d in enumerate(domains):
        m = stored(n, m, {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), i), "i_" + d: rand(n, 0, 9, i, "INT"), "b_" + d: some(n, i + 10, 0.5), "r_" + d: of_type(n, "QUATERNION", i + 20), "c_" + d: n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, i + 30, "FLOAT")})}, d)
    return m


cluster = lambda n, **inputs: n("ClusterByDistance", {"Distance": 0.4, **inputs})
chosen = lambda n: {"Selection": some(n, 7, 0.8), "Group ID": rand(n, 0, 1, 8, "INT")}
THINGS = {"cloud": lambda n: cloud(n, 300), "shape": shape, "curves": lambda n: n("SetPosition", {0: curves(n), "Offset": rand(n, (0, 0, 0), (0.3, 0.3, 0.3), 43)}), "ball": lambda n: n("MeshUVSphere", {"Segments": 12, "Rings": 9})}
for name, make in THINGS.items():
    for d in (["POINT"] if name == "cloud" else ["POINT", "CURVE"] if name == "curves" else DOMAINS):
        case(f"cluster_{name}_{d}", lambda n: stored(n, make(n), {"c": cluster(n), "s": cluster(n, **chosen(n)), "wide": cluster(n, Distance=1.5), "below": cluster(n, Distance=-0.5), "none": cluster(n, Distance=0.0),
            "field": cluster(n, Distance=n("InputIndex")), "elsewhere": cluster(n, Position=rand(n, (0, 0, 0), (2, 2, 2), 9)), "one": cluster(n, Position=(1, 2, 3))}, d))
case("cluster_instances", lambda n: stored(n, instances(n), {"c": cluster(n, Distance=2.0)}, "INSTANCE"))

merge = lambda n, g, **inputs: n("MergePoints", {0: g, **inputs})
for name, make in {"shape": shape, "ball": THINGS["ball"], "grid": lambda n: n("MeshGrid", {"Vertices X": 6, "Vertices Y": 5})}.items():
    case(f"merge_{name}", lambda n: merge(n, laden(n, make(n)), **{"Merge ID": rand(n, 0, 9, 40, "INT")}))
    case(f"merge_{name}_few", lambda n: merge(n, laden(n, make(n)), **{"Merge ID": rand(n, 0, 9, 40, "INT"), "Selection": some(n, 41, 0.3)}))
    case(f"merge_{name}_all", lambda n: merge(n, laden(n, make(n))))
    case(f"merge_{name}_close", lambda n: merge(n, laden(n, make(n)), **{"Merge ID": cluster(n, Distance=0.5)}))
    case(f"merge_{name}_none", lambda n: merge(n, laden(n, make(n)), **{"Merge ID": n("InputIndex")}))
case("merge_into_one", lambda n: merge(n, laden(n, shape(n)), **{"Merge ID": n("FunctionNodeInputInt")}))
points = lambda n, count=300: laden(n, cloud(n, count), ["POINT"])
case("merge_cloud", lambda n: merge(n, points(n), **{"Merge ID": rand(n, 0, 90, 40, "INT")}))
case("merge_cloud_few", lambda n: merge(n, points(n), **{"Merge ID": rand(n, -5, 9, 40, "INT"), "Selection": some(n, 41, 0.3)}))
case("merge_cloud_close", lambda n: merge(n, points(n), **{"Merge ID": cluster(n)}))
case("merge_cloud_none", lambda n: merge(n, points(n, 9), **{"Merge ID": n("InputIndex")}))
case("merge_cloud_ids", lambda n: merge(n, n("SetID", {0: points(n, 30), "ID": rand(n, 0, 99, 42, "INT")}), **{"Merge ID": rand(n, 0, 9, 40, "INT")}))
case("merge_cloud_own_ids", lambda n: merge(n, n("SetID", {0: points(n, 30), "ID": rand(n, 0, 9, 42, "INT")})))
case("merge_curves", lambda n: merge(n, laden(n, curves(n), ["POINT", "CURVE"]), **{"Merge ID": rand(n, 0, 3, 40, "INT")}))
case("merge_instances", lambda n: merge(n, instances(n), **{"Merge ID": n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 2}, operation="DIVIDE")}))
case("merge_everything", lambda n: merge(n, n("JoinGeometry", {0: [cloud(n, 20), curves(n), instances(n), shape(n)]}), **{"Merge ID": rand(n, 0, 9, 40, "INT")}))
