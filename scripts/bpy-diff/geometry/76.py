# Elements put in another order, and attributes given other names, one by one or by the start of their names; and a mesh made sharp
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


def laden(n, m):
    """The same with values of every kind on every domain"""
    for i, d in enumerate(DOMAINS):
        m = stored(n, m, {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), i), "i_" + d: rand(n, 0, 9, i, "INT"), "b_" + d: some(n, i + 10, 0.5)}, d)
    m = stored(n, m, {"r": n("FunctionNodeEulerToRotation", {0: rand(n, (0, 0, 0), (3, 3, 3), 7)})}, "POINT")
    m = stored(n, m, {"c": n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, 8, "FLOAT")})}, "FACE")
    m = n("StoreNamedAttribute", {0: m, "Name": "uv", "Value": rand(n, (0, 0, 0), (1, 1, 1), 9)}, data_type="FLOAT2", domain="CORNER")
    m = n("StoreNamedAttribute", {0: m, "Name": "two", "Value": rand(n, (0, 0, 0), (1, 1, 1), 11)}, data_type="FLOAT2", domain="FACE")
    return n("SetMaterialIndex", {0: m, "Material Index": rand(n, 0, 3, 20, "INT")})


def dressed(n, g, domains):
    """The same with a value of every kind on each domain"""
    for i, d in enumerate(domains):
        g = stored(n, g, {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), i), "i_" + d: rand(n, 0, 99, i, "INT"), "b_" + d: some(n, i + 10, 0.5), "r_" + d: of_type(n, "QUATERNION", i)}, d)
    return g


def splines(n):
    """Curves of several types and lengths, closed and open"""
    bezier = n("CurvePrimitiveBezierSegment", {"Resolution": 3}, mode="POSITION")
    return n("JoinGeometry", {0: [curves(n), bezier, n("CurveQuadraticBezier", {"Resolution": 4})]})


def boxes(n):
    m = n("InstanceOnPoints", {"Points": cloud(n, 7), "Instance": n("JoinGeometry", {0: [n("MeshCube"), n("MeshLine", {"Count": 2})]}), "Scale": rand(n, (0.1, 0.1, 0.1), (1, 1, 1), 4)})
    return m


SHAPES = {"shape": (lambda n: laden(n, shape(n)), ["POINT", "EDGE", "FACE"]), "cloud": (lambda n: dressed(n, cloud(n, 20), ["POINT"]), ["POINT"]), "splines": (lambda n: dressed(n, splines(n), ["POINT", "CURVE"]), ["POINT", "CURVE"]),
          "boxes": (lambda n: dressed(n, boxes(n), ["INSTANCE"]), ["POINT", "EDGE", "FACE", "INSTANCE"])}
SORTS = {
    "none": lambda n: {}, "random": lambda n: {"Sort Weight": rand(n, 0.0, 1.0, 31, "FLOAT")}, "ties": lambda n: {"Sort Weight": rand(n, 0, 2, 32, "INT")}, "back": lambda n: {"Sort Weight": n("ShaderNodeMath", {0: n("InputIndex"), 1: -1.0}, operation="MULTIPLY")},
    "some": lambda n: {"Sort Weight": rand(n, 0.0, 1.0, 31, "FLOAT"), "Selection": some(n, 33)}, "groups": lambda n: {"Sort Weight": rand(n, 0.0, 1.0, 31, "FLOAT"), "Group ID": rand(n, -1, 2, 34, "INT")},
    "groups_alone": lambda n: {"Group ID": rand(n, -1, 2, 34, "INT")}, "some_groups": lambda n: {"Sort Weight": rand(n, 0.0, 1.0, 31, "FLOAT"), "Selection": some(n, 33), "Group ID": rand(n, -1, 2, 34, "INT")}, "off": lambda n: {"Sort Weight": rand(n, 0.0, 1.0, 31, "FLOAT"), "Selection": False},
    "place": lambda n: {"Sort Weight": n("ShaderNodeSeparateXYZ", {0: n("InputPosition")})},
}
for name, (make, domains) in SHAPES.items():
    for d in domains:
        for sort, given in SORTS.items():
            case(f"sort_{name}_{d}_{sort}", lambda n: n("SortElements", {0: make(n), **given(n)}, domain=d))
case("sort_parts", lambda n: n("SortElements", {0: n("JoinGeometry", {0: [shape(n), cloud(n, 9), splines(n), boxes(n)]}), "Sort Weight": rand(n, 0.0, 1.0, 31, "FLOAT")}))
case("sort_ids", lambda n: n("SortElements", {0: n("SetID", {0: cloud(n, 9), "ID": rand(n, 0, 99, 4, "INT")}), "Sort Weight": rand(n, 0.0, 1.0, 31, "FLOAT")}))


def named(n, g):
    """Attributes of several kinds, some with a start in common"""
    g = stored(n, g, {"a": rand(n, (0, 0, 0), (1, 1, 1), 1), "b": rand(n, 0, 9, 2, "INT"), "a_one": some(n, 3), "a_two": rand(n, 0.0, 1.0, 4, "FLOAT"), "x_two": rand(n, 0.0, 1.0, 5, "FLOAT")})
    return g


FACES = lambda n, g: n("SetMaterialIndex", {0: stored(n, g, {"f": rand(n, 0, 9, 6, "INT")}, "FACE"), "Material Index": rand(n, 0, 2, 6, "INT")})
SHAPES = {"shape": lambda n: FACES(n, named(n, shape(n))), "cloud": lambda n: named(n, n("SetID", {0: cloud(n, 9), "ID": rand(n, 0, 99, 7, "INT")})), "curves": lambda n: stored(n, named(n, curves(n)), {"c": n("InputIndex")}, "CURVE"),
          "inside": lambda n: n("InstanceOnPoints", {0: named(n, cloud(n, 4)), "Instance": FACES(n, named(n, n("MeshCube")))})}
RENAMES = [("a", "new"), ("a", "b"), ("b", "a"), ("a", "a"), ("a", ""), ("", "new"), ("none", "b"), ("none", "new"), ("f", "a"), ("a", "f"), ("c", "a"), ("position", "new"), ("a", "position"), ("b", "position"), ("material_index", "new"), ("b", "material_index"), ("f", "material_index"), ("sharp_face", "flat"), ("a", "id"), ("b", "id"), ("id", "new"),
           ("a_one", "sharp_face"), ("a_two", "radius"), ("a", "radius"), ("radius", "a"), ("radius", "new"), ("cyclic", "new"), ("curve_type", "new"), ("resolution", "new"), ("a", ".hidden"), ("a", " a b "), ("instance_transform", "new"), (".reference_index", "new"), ("a", "instance_transform"), ("uv_map", "a"), ("a_one", "cyclic"), ("b", "resolution"), ("a_two", "tilt"), ("a", "surface_uv_coordinate"), ("a_two", "custom_normal"), ("b", "nurbs_order"), ("a_two", "nurbs_weight"), ("a", "handle_left"), ("b", "handle_type_left"), ("b", "normal_mode"), ("b", "knots_mode"), ("a_one", "sharp_edge")]
STARTS = [("a", "z"), ("a_", "x_"), ("a_", ""), ("x_", "a_"), ("", "p_"), ("a_", "a_a_"), ("a", "a"), ("none", "b"), ("pos", "new"), ("a_t", "b"), ("a_two", "b"), ("i", "j"), ("r", "s")]
for name, make in SHAPES.items():
    for over in (False, True):
        for old, new in RENAMES[:9] if name == "inside" else RENAMES:
            # The comparison does not see these on other parts than a mesh
            if name in ("cloud", "curves") and new in ("sharp_face", "material_index"):
                continue
            case(f"rename_{name}_{over}_{old}_{new}", lambda n: n("RenameAttribute", {0: make(n), "Old": old, "New": new, "Overwrite": over}))
        for old, new in STARTS:
            case(f"starts_{name}_{over}_{old}_{new}", lambda n: n("RenameAttribute", {0: make(n), "Mode": "Prefix", "Old": old, "New": new, "Overwrite": over}))


for name, given in {"edges": lambda n: {"Edge Sharpness": some(n, 41)}, "faces": lambda n: {"Face Sharpness": some(n, 42)}, "both": lambda n: {"Edge Sharpness": some(n, 41), "Face Sharpness": some(n, 42), "Remove Custom": False}, "none": lambda n: {}, "all": lambda n: {"Edge Sharpness": True, "Face Sharpness": True},
                    "point": lambda n: {"Edge Sharpness": n("ShaderNodeMath", {0: n("InputIndex"), 1: 5.0}, operation="GREATER_THAN")}}.items():
    sharp = lambda n, m: n("SetShadeSmooth", {0: n("SetShadeSmooth", {0: m, "Selection": some(n, 43)}, domain="FACE"), "Shade Smooth": False, "Selection": some(n, 44)}, domain="EDGE")
    case(f"sharp_{name}", lambda n: n("SetMeshNormal", {0: sharp(n, shape(n)), **given(n)}))
    case(f"sharp_flat_{name}", lambda n: n("SetMeshNormal", {0: n("MeshCube"), **given(n)}))
    case(f"sharp_inside_{name}", lambda n: n("SetMeshNormal", {0: n("InstanceOnPoints", {0: cloud(n, 3), "Instance": sharp(n, shape(n))}), **given(n)}))
