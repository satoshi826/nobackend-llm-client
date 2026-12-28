# Split to Instances: an instance for each group of elements, and what is left of the values on both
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

    n.links = g.links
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


turned = lambda n, v: n("FunctionNodeEulerToRotation", {0: v})


def every(n, c, d="POINT"):
    """The same with values of every type"""
    size = n("FunctionNodeCombineTransform", {"Scale": (1, 2, 3), "Rotation": turned(n, rand(n, (0, 0, 0), (3, 3, 3), 33))})
    moved = n("FunctionNodeCombineTransform", {"Translation": n("InputPosition"), "Rotation": turned(n, rand(n, (0, 0, 0), (3, 3, 3), 8)), "Scale": rand(n, (-1, 0.5, 0.5), (2, 2, 2), 31)})
    red = n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, 8, "FLOAT"), "Alpha": rand(n, 0, 1, 9, "FLOAT")})
    c = stored(n, c, {"i": rand(n, -9, 9, 2, "INT"), "b": some(n, 3), "v": rand(n, (0, 0, 0), (1, 1, 1), 5), "f": rand(n, 0, 1, 6, "FLOAT"), "r": turned(n, rand(n, (0, 0, 0), (3, 3, 3), 7)), "m": moved, "s": n("FunctionNodeMatrixMultiply", {0: moved, 1: size}), "c": red}, d)
    for name, kind, v in (("bytes", "BYTE_COLOR", red), ("small", "INT8", rand(n, -9, 9, 2, "INT")), ("two", "FLOAT2", rand(n, (0, 0, 0), (1, 1, 1), 9))):
        c = n("StoreNamedAttribute", {0: c, "Name": name, "Value": v}, data_type=kind, domain=d)
    return n("SetID", {0: c, "ID": rand(n, 0, 900, 20, "INT")})


I = lambda n: n("InputIndex").outputs[0]
join = lambda n, *all: n("JoinGeometry", {0: list(all)})
cloud = lambda n, k=12, seed=50: n("Points", {"Count": k, "Position": rand(n, (-2, -2, -2), (5, 2, 2), seed), "Radius": rand(n, 0, 1, 1, "FLOAT")})
told = lambda n, c, d="POINT": stored(n, c, {"was_" + d: I(n)}, d)
INSIDE = {"MESH": ("POINT", "EDGE", "FACE", "CORNER"), "CURVE": ("POINT", "CURVE"), "POINTS": ("POINT",), "INSTANCES": ("INSTANCE",)}


def laden(n, c, kind):
    """The same with values on every domain that tell what each element is made of"""
    for i, d in enumerate(INSIDE[kind]):
        c = stored(n, told(n, c, d), {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), i), "b_" + d: some(n, i + 10, 0.5), "big_" + d: rand(n, -2000000000, 2000000000, i, "INT")}, d)
    return c


def mesh(n):
    """Faces of three and four corners, loose edges and points, some smooth, with materials' numbers"""
    line = n("Transform", {0: n("MeshLine", {"Count": 3}), "Translation": (3, 0, 0)})
    dots = n("PointsToVertices", {0: cloud(n, 3, 91)})
    m = join(n, dots, n("MeshGrid", {"Vertices X": 4, "Vertices Y": 3}), line, n("MeshCube"), n("MeshCircle", {"Vertices": 5}, fill_type="TRIANGLE_FAN"))
    m = n("SetShadeSmooth", {0: n("SetShadeSmooth", {0: m, "Selection": some(n, 92)}), "Selection": some(n, 93), "Shade Smooth": False}, domain="EDGE")
    return laden(n, n("SetMaterialIndex", {0: m, "Material Index": rand(n, 0, 3, 20, "INT")}), "MESH")


def curves(n):
    """Curves of four types, one closed"""
    a = n("CurvePrimitiveCircle", {"Resolution": 5})
    b = n("SetSplineResolution", {0: n("CurvePrimitiveBezierSegment"), "Resolution": 5})
    c = n("CurveSplineType", {0: n("CurvePrimitiveQuadrilateral")}, spline_type="NURBS")
    d = n("CurveSplineType", {0: n("CurvePrimitiveCircle", {"Resolution": 6})}, spline_type="CATMULL_ROM")
    return laden(n, n("SetCurveRadius", {0: join(n, a, b, n("CurvePrimitiveLine"), c, d), "Radius": rand(n, 0, 1, 8, "FLOAT")}), "CURVE")


points = lambda n: laden(n, cloud(n), "POINTS")


def instances(n):
    """Instances of three things, one of which has instances itself"""
    inner = n("InstanceOnPoints", {"Points": cloud(n, 3, 8), "Instance": told(n, cloud(n, 2, 9))})
    shown = n("GeometryToInstance", {0: [join(n, inner, n("MeshGrid", {"Vertices X": 2, "Vertices Y": 3})), n("MeshCube"), n("CurvePrimitiveLine")]})
    i = n("InstanceOnPoints", {"Points": cloud(n, 8, 7), "Instance": shown, "Pick Instance": True, "Rotation": rand(n, (0, 0, 0), (3, 3, 3), 31), "Scale": rand(n, (0.5, 0.5, 0.5), (2, 2, 2), 32)})
    return laden(n, i, "INSTANCES")


every_part = lambda n: join(n, mesh(n), curves(n), points(n), instances(n))
WHAT = {"mesh": mesh, "curves": curves, "points": points, "instances": instances, "all": every_part}
DOMAINS = ("POINT", "EDGE", "FACE", "CURVE", "INSTANCE")


def split(n, g, domain="POINT", group=None, sel=None):
    out = n("SplitToInstances", {0: g, **({"Group ID": group} if group is not None else {}), **({"Selection": sel} if sel is not None else {})}, domain=domain)
    return stored(n, out, {"group": out.outputs["Group ID"], "nth": I(n)}, "INSTANCE")


G = {
    "random": lambda n: rand(n, -2, 2, 4, "INT"),
    "falling": lambda n: n("FunctionNodeIntegerMath", {0: 9, 1: I(n)}, operation="SUBTRACT").outputs[0],
    "one": lambda n: 7,
}
for what, make in WHAT.items():
    for d in DOMAINS:
        for g in G:
            case(f"{what} {d} {g}", lambda n: split(n, make(n), d, G[g](n)))
        case(f"{what} {d} some", lambda n: split(n, make(n), d, G["random"](n), some(n, 60, 0.6)))
        case(f"{what} {d} none", lambda n: split(n, make(n), d, G["random"](n), False))
        case(f"{what} {d} real", lambda n: n("RealizeInstances", {0: split(n, make(n), d, G["random"](n), some(n, 60, 0.6))}))


# The groups come in the order of a hash table: numbers that meet in it, many of them, and those of several parts
math = lambda n, op, a, b: n("FunctionNodeIntegerMath", {0: a, 1: b}, operation=op).outputs[0]
IDS = {
    "steps": lambda n, k: math(n, "MULTIPLY", I(n), 64),
    "steps down": lambda n, k: math(n, "MULTIPLY", math(n, "SUBTRACT", 3, I(n)), 4096),
    "steps up": lambda n, k: math(n, "MULTIPLY", math(n, "SUBTRACT", I(n), k), 1048576),
    "far": lambda n, k: rand(n, -2000000000, 2000000000, 4, "INT"),
}
for k in (3, 4, 5, 8, 9, 33, 400):
    for name, f in IDS.items():
        case(f"{name} {k}", lambda n: split(n, told(n, n("Points", {"Count": k})), "POINT", f(n, k)))
case("many", lambda n: split(n, told(n, n("Points", {"Count": 20000})), "POINT", math(n, "MULTIPLY", rand(n, -60, 60, 4, "INT"), -65536)))
named = lambda n, name: next(s for s in n("InputNamedAttribute", {"Name": name}, data_type="INT").outputs if s.enabled)


def parts(n, k):
    """A mesh, points and curves whose groups are all others"""
    ids = lambda c, i: stored(n, c, {"g": math(n, "MULTIPLY", math(n, "ADD", math(n, "MULTIPLY", I(n), 3), i), 64)})
    return join(n, ids(n("ResampleCurve", {0: n("CurvePrimitiveLine"), "Count": k}), 2), ids(n("Points", {"Count": k}), 1), ids(n("MeshLine", {"Count": k}), 0))


for k in (2, 7, 20):
    case(f"parts {k}", lambda n: split(n, parts(n, k), "POINT", named(n, "g")))

# Groups by a link of every type
FIELDS = {
    "FLOAT": lambda n: rand(n, -2, 2, 4, "FLOAT"),
    "BOOLEAN": lambda n: some(n, 4).outputs[0],
    "FLOAT_VECTOR": lambda n: rand(n, (-2, -2, -2), (2, 2, 2), 4),
    "FLOAT_COLOR": lambda n: n("FunctionNodeCombineColor", {"Red": rand(n, 0, 3, 4, "FLOAT")}).outputs[0],
    "QUATERNION": lambda n: turned(n, rand(n, (0, 0, 0), (3, 3, 3), 4)).outputs[0],
}
for kind, f in FIELDS.items():
    case(f"group of {kind}", lambda n: split(n, points(n), "POINT", f(n)))
    case(f"selection of {kind}", lambda n: split(n, points(n), "POINT", G["random"](n), f(n)))
# Values of every type, and ids, on the pieces and on what is made real of them
for name, make, d, inner in (("mesh", mesh, "FACE", "POINT"), ("mesh corners", mesh, "FACE", "CORNER"), ("points", points, "POINT", "POINT"), ("curves", curves, "CURVE", "POINT"), ("instances", instances, "INSTANCE", "INSTANCE")):
    case(f"every {name}", lambda n: split(n, every(n, make(n), inner), d, G["random"](n)))
    case(f"every {name} real", lambda n: n("RealizeInstances", {0: split(n, every(n, make(n), inner), d, G["random"](n))}))
case("with material", lambda n: split(n, n("SetMaterial", {0: n("SetMaterial", {0: mesh(n), "Material": bpy.data.materials.new("a")}), "Material": bpy.data.materials.new("b"), "Selection": some(n, 70)}), "FACE", G["random"](n)))
case("default", lambda n: n("SplitToInstances", {0: mesh(n)}))
case("nothing", lambda n: n("SplitToInstances"))
case("by faces", lambda n: split(n, n("MeshGrid", {"Vertices X": 20, "Vertices Y": 20}), "FACE", I(n)))
case("moved", lambda n: n("RealizeInstances", {0: n("TranslateInstances", {0: split(n, mesh(n), "FACE", G["random"](n)), "Translation": rand(n, (0, 0, 0), (1, 1, 1), 5)})}))
case("again", lambda n: split(n, split(n, points(n), "POINT", G["random"](n)), "INSTANCE", some(n, 80)))


def carried(n, through):
    """A bundle put on a geometry, read again after the node"""
    b = n("NodeStoreBundleItem", {"Path": "x", "Item": 6.5}, socket_type="FLOAT")
    get = n("GetGeometryBundle", {"Geometry": through(n("SetGeometryBundle", {"Geometry": cloud(n), "Bundle": b}))})
    item = n("NodeGetBundleItem", {"Bundle": get.outputs["Bundle"], "Path": "x"}, socket_type="FLOAT")
    return stored(n, n("Points", {"Count": 1}), {"x": item.outputs["Item"], "is": item.outputs["Exists"]})


case("bundle", lambda n: carried(n, lambda g: n("SplitToInstances", {0: g})))
case("bundle of nothing", lambda n: carried(n, lambda g: n("SplitToInstances", {0: g, "Selection": False})))
