# Index of Nearest on every domain of every kind of geometry: exact ties, groups of several types, elements alone, and many
# points, whose order in Blender's search tree decides between those as near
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


DOMAINS = ("POINT", "EDGE", "FACE", "CORNER")
whole = lambda n, a, b, seed: rand(n, a, b, seed, "INT")


def steps(n, a, b, seed, size=0.5):
    """Places on a lattice, most of them taken several times"""
    v = n("ShaderNodeCombineXYZ", {"XYZ"[k]: whole(n, a[k], b[k], seed + k) for k in range(3)})
    return n("ShaderNodeVectorMath", {0: v, "Scale": size}, operation="SCALE").outputs[0]


def near(n, prefix="", **inputs):
    return outs(n("IndexOfNearest", {k.replace("_", " "): v for k, v in inputs.items()}), prefix)


def asked(n, c, domain="POINT"):
    """What the node gives alone, in groups of several types, by another place, and where only some are written"""
    c = stored(n, c, near(n), domain)
    c = stored(n, c, near(n, "few ", Group_ID=whole(n, -2, 3, 5)), domain)
    c = stored(n, c, near(n, "many ", Group_ID=n("InputIndex")), domain)
    c = stored(n, c, near(n, "pairs ", Group_ID=n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 2}, operation="DIVIDE")), domain)
    c = stored(n, c, near(n, "ends ", Group_ID=n("Switch", {"Switch": some(n, 6), "False": -2147483648, "True": 2147483647}, input_type="INT")), domain)
    c = stored(n, c, near(n, "float ", Group_ID=rand(n, -2, 2, 7, "FLOAT")), domain)
    c = stored(n, c, near(n, "bool ", Group_ID=some(n, 8)), domain)
    c = stored(n, c, near(n, "vector ", Group_ID=steps(n, (-2, -2, -2), (2, 2, 2), 9)), domain)
    c = stored(n, c, near(n, "one group ", Group_ID=-7), domain)
    c = stored(n, c, near(n, "lattice ", Position=steps(n, (0, 0, 0), (3, 3, 1), 12)), domain)
    c = stored(n, c, near(n, "lattice few ", Position=steps(n, (0, 0, 0), (3, 3, 1), 15), Group_ID=whole(n, 0, 1, 18)), domain)
    c = stored(n, c, near(n, "number ", Position=whole(n, 0, 9, 19)), domain)
    c = stored(n, c, near(n, "one place ", Position=n("FunctionNodeInputVector", vector=(1, 2, 3))), domain)
    for name, s in near(n).items():
        c = n("StoreNamedAttribute", {0: c, "Selection": some(n, 20), "Name": "some " + name, "Value": s}, data_type=KINDS[s.type], domain=domain)
    return c


def shape(n):
    """A box, a sheet, two loose edges and three loose points, on whole numbers"""
    sheet = n("Transform", {0: n("MeshGrid", {"Size X": 6, "Size Y": 4, "Vertices X": 7, "Vertices Y": 5}), "Translation": (0, 0, 3)})
    line = n("Transform", {0: n("MeshLine", {"Count": 3}), "Translation": (5, 0, 0)})
    dots = n("PointsToVertices", {0: n("Points", {"Count": 3, "Position": steps(n, (6, 0, 0), (9, 3, 3), 30)})})
    disc = n("MeshCircle", {"Vertices": 6, "Radius": 5}, fill_type="NGON")
    m = n("JoinGeometry", {0: [dots, line, sheet, n("MeshCube", {"Size": (2, 4, 2)}), disc]})
    return n("SetPosition", {0: m, "Position": n("ShaderNodeVectorMath", {0: n("ShaderNodeVectorMath", {0: n("InputPosition"), 1: (0.25, 0.25, 0.25)}, operation="ADD")}, operation="FLOOR")})


grid = lambda n, x, y: n("MeshGrid", {"Size X": x - 1, "Size Y": y - 1, "Vertices X": x, "Vertices Y": y})
cloud = lambda n, count, a, b, seed=40: n("Points", {"Count": count, "Position": steps(n, a, b, seed)})


def curves(n):
    """Curves of three types, open and closed, and three copies of a line in one place"""
    line = lambda x: n("CurvePrimitiveLine", {"Start": (x, 0, 0), "End": (x, 0, 4)})
    count = lambda c, k: n("ResampleCurve", {0: c, "Count": k})
    return n("JoinGeometry", {0: [n("CurvePrimitiveQuadrilateral", {"Width": 4, "Height": 2}), count(line(1), 5), count(line(1), 5), count(line(3), 9), line(1), n("CurveSplineType", {0: count(line(-2), 5)}, spline_type="NURBS"), n("CurvePrimitiveBezierSegment", {"Start": (0, 0, 0), "Start Handle": (0, 1, 0), "End Handle": (2, 1, 0), "End": (2, 0, 0)})]})


def instances(n, count):
    return n("InstanceOnPoints", {"Points": cloud(n, count, (0, 0, 0), (3, 3, 2)), "Instance": n("MeshCube"), "Scale": (0.1, 0.1, 0.1)})


for d in DOMAINS:
    case(f"shape {d}", lambda n: asked(n, shape(n), d))
    case(f"grid {d}", lambda n: asked(n, grid(n, 13, 11), d))
    # A value of one domain read on another
    case(f"from {d}", lambda n: stored(n, shape(n), {to + k: n("FieldOnDomain", {"Value": s}, data_type=KINDS[s.type], domain=to) for to in DOMAINS for k, s in near(n, "few ", Group_ID=whole(n, 0, 1, 5)).items()}, d))
for d in ("POINT", "CURVE"):
    case(f"curves {d}", lambda n: asked(n, curves(n), d))
case("instances", lambda n: asked(n, instances(n, 90), "INSTANCE"))
case("one instance", lambda n: asked(n, instances(n, 1), "INSTANCE"))
# As many as are looked at one by one, and one more; as many as are parted at once, and one more; and so on
for count in (0, 1, 2, 3, 32, 33, 64, 65, 256, 257, 300, 1000, 5000):
    case(f"points {count}", lambda n: asked(n, cloud(n, count, (0, 0, 0), (7, 5, 3))))
    case(f"one place {count}", lambda n: stored(n, n("Points", {"Count": count}), near(n)))
case("tenths", lambda n: stored(n, n("Points", {"Count": 3000, "Position": steps(n, (-9, -9, -9), (9, 9, 9), 50, 0.1)}), near(n)))
case("anywhere", lambda n: stored(n, n("Points", {"Count": 3000, "Position": rand(n, (-1, -1, -1), (1, 1, 1))}), near(n)))
for count in (16383, 16384, 40000, 140000):
    case(f"many {count}", lambda n: stored(n, cloud(n, count, (0, 0, 0), (40, 30, 20)), near(n)))
case("many in groups", lambda n: stored(n, cloud(n, 40000, (0, 0, 0), (30, 20, 9)), near(n, Group_ID=whole(n, 0, 1, 5))))
case("large grid", lambda n: stored(n, grid(n, 150, 120), near(n)))
# Each part of a geometry by itself, also what instances show, and nothing where there is no geometry
case("parts", lambda n: stored(n, n("JoinGeometry", {0: [shape(n), cloud(n, 50, (0, 0, 0), (3, 3, 3)), curves(n), instances(n, 9)]}), near(n)))
case("no geometry", lambda n: n("MeshLine", {"Count": n("FunctionNodeIntegerMath", {0: near(n)["Index"], 1: 5}, operation="ADD")}))
case("no geometry either", lambda n: n("MeshLine", {"Count": n("Switch", {"Switch": near(n)["Has Neighbor"], "False": 3, "True": 4}, input_type="INT")}))
case("used", lambda n: n("SetPosition", {0: grid(n, 9, 9), "Selection": near(n, Group_ID=whole(n, 0, 20, 3))["Has Neighbor"], "Position": n("FieldAtIndex", {"Value": n("InputPosition"), "Index": near(n, Group_ID=whole(n, 0, 20, 3))["Index"]}, data_type="FLOAT_VECTOR", domain="POINT"), "Offset": (0, 0, 1)}))
