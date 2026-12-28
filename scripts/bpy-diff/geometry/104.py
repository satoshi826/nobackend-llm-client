# Edge Paths to Curves: ways of every kind through a mesh, and what the curves have of it
import random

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


def web(seed, n, count):
    """Edges between vertices by chance: with few of them, several islands and loose vertices"""
    r = random.Random(seed)
    pairs = [(a, b) for a in range(n) for b in range(a)]
    me = bpy.data.meshes.new("mesh")
    me.from_pydata([(r.random(), r.random(), r.random()) for _ in range(n)], [p if r.random() < 0.5 else p[::-1] for p in r.sample(pairs, count)], [])
    return me


math = lambda n, op, a, b=0.0: n("ShaderNodeMath", {0: a, 1: b}, operation=op)
index = lambda n: n("InputIndex")
below = lambda n, k: n("FunctionNodeCompare", {"A": index(n), "B": k}, data_type="INT", operation="LESS_THAN")
grid = lambda n: n("MeshGrid", {"Vertices X": 7, "Vertices Y": 6})
cube = lambda n: n("MeshCube", {"Vertices X": 3, "Vertices Y": 3, "Vertices Z": 3})
ways = lambda n, count=2: n("InputShortestEdgePaths", {"End Vertex": below(n, count), "Edge Cost": rand(n, 0, 3, 5, "INT")}).outputs[0]
along = lambda n, m, start=True, after=-1: n("EdgePathsToCurves", {"Mesh": m, "Start Vertices": start, "Next Vertex Index": after})

# What follows each vertex: along the mesh, then ways that end nowhere, run in a circle, stay, or jump where there is no edge
NEXT = {
    "ways": ways,
    "on": lambda n: math(n, "ADD", index(n), 1),
    "back": lambda n: math(n, "SUBTRACT", index(n), 1),
    "far": lambda n: math(n, "ADD", index(n), 7),
    "stay": index,
    "round": lambda n: math(n, "FLOORED_MODULO", math(n, "ADD", index(n), 1), 5),
    "into a round": lambda n: math(n, "ADD", 3, math(n, "FLOORED_MODULO", math(n, "ADD", index(n), 1), 5)),
    "pairs": lambda n: math(n, "SUBTRACT", math(n, "ADD", index(n), 1), math(n, "MULTIPLY", 2, math(n, "FLOORED_MODULO", index(n), 2))),
    "one": lambda n: 4,
    "no": lambda n: -1,
    "beyond": lambda n: 1000000,
    "chance": lambda n: rand(n, 0, 25, 8, "INT"),
    "chance beyond": lambda n: rand(n, -4, 45, 9, "INT"),
    "place": lambda n: n("InputPosition"),
}
START = {"all": lambda n: True, "none": lambda n: False, "some": lambda n: some(n, 3, 0.2), "of faces": lambda n: n("FieldOnDomain", {0: some(n, 4, 0.2)}, data_type="BOOLEAN", domain="FACE")}
MESHES = {"shape": shape, "grid": grid, "cube": cube, "ring": lambda n: n("MeshCircle", {"Vertices": 8}), "dots": lambda n: n("PointsToVertices", {0: n("Points", {"Count": 3})}), "one": lambda n: n("MeshLine", {"Count": 1})}
for name, make in MESHES.items():
    for way, after in NEXT.items():
        for which, start in START.items():
            if which == "some" or (name in ("shape", "dots") and (which == "all" or way == "ways")):
                case(f"{name} {way} {which}", lambda n: along(n, laden(n, make(n)), start(n), after(n)))
# An object with a mesh always shows one: with the curves, the mesh they are of
beside = lambda n, *way: n("JoinGeometry", {0: [along(n, n("NodeGroupInput"), *way), n("NodeGroupInput")]})
for seed in range(6):
    case(f"web {seed}", lambda n: beside(n, some(n, seed, 0.3), ways(n, 1 + seed)), web(seed, 40, 90 - 12 * seed))
    case(f"web {seed} chance", lambda n: beside(n, some(n, seed, 0.3), rand(n, -1, 41, seed, "INT")), web(seed, 40, 30))
case("alone", lambda n: n("EdgePathsToCurves"))
case("start", lambda n: along(n, laden(n, shape(n))))
case("captured", lambda n: kept(n, grid(n), lambda m: along(n, m, some(n, 3, 0.2), ways(n))))
case("many", lambda n: along(n, n("MeshGrid", {"Vertices X": 60, "Vertices Y": 50}), some(n, 3, 0.1), ways(n)))

# Values under the names curves have a meaning for, and those a mesh keeps apart
OWN = {"tilt": 0.5, "radius": 2.0, "resolution": 3, "cyclic": True, "curve_type": 2, "nurbs_weight": 0.7, "nurbs_order": 3, "knots_mode": 1, "normal_mode": 1, "handle_left": (1, 2, 3), "handle_type_left": 1, "custom_normal": (1, 0, 0), "surface_uv_coordinate": (0.1, 0.2, 0.3), "id": 4, "sharp_edge": True, "sharp_face": True, "material_index": 2, "uv_seam": True, "crease_edge": 0.5}
KIND_OF = {bool: "BOOLEAN", int: "INT", float: "FLOAT", tuple: "FLOAT_VECTOR"}
OTHERS = [("tilt", "INT", 1), ("radius", "BOOLEAN", True), ("handle_left", "FLOAT2", (1, 2, 3)), ("handle_type_left", "INT8", 1), ("curve_type", "INT8", 2), ("cyclic", "INT", 1), ("nurbs_weight", "FLOAT_COLOR", (1, 1, 1, 1)), ("id", "FLOAT", 4.5)]
named = lambda n, name, t: next(s for s in n("InputNamedAttribute", {"Name": name}, data_type=t).outputs if s.enabled)
for name, kind, v in [(name, KIND_OF[type(v)], v) for name, v in OWN.items()] + OTHERS:
    for d in ("POINT", "EDGE"):
        def with_own(n):
            c = along(n, n("StoreNamedAttribute", {0: grid(n), "Name": name, "Value": v}, data_type=kind, domain=d), below(n, 9), ways(n))
            # Read again, as the comparison is silent on the names curves have
            return stored(n, stored(n, c, {"read": named(n, name, {"FLOAT2": "FLOAT_VECTOR", "INT8": "INT"}.get(kind, kind))}), {"round": n("InputSplineCyclic"), "fine": n("InputSplineResolution")}, "CURVE")
        case(f"with {name} as {kind} {d}", with_own)
case("round and drawn", lambda n: n("ResampleCurve", {0: along(n, n("StoreNamedAttribute", {0: grid(n), "Name": "cyclic", "Value": True}, data_type="BOOLEAN"), some(n, 3, 0.2), ways(n)), "Count": 9}))
case("flat and sharp", lambda n: along(n, n("SetShadeSmooth", {0: n("SetShadeSmooth", {0: cube(n), "Shade Smooth": False}, domain="FACE"), "Selection": some(n, 4), "Shade Smooth": False}, domain="EDGE"), some(n, 3, 0.4), ways(n)))
case("with ids", lambda n: along(n, n("SetID", {0: grid(n), "ID": rand(n, 0, 900, 20, "INT")}), some(n, 3, 0.2), ways(n)))
case("bytes", lambda n: along(n, n("StoreNamedAttribute", {0: grid(n), "Name": "b", "Value": n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, 8, "FLOAT")})}, data_type="BYTE_COLOR", domain="CORNER"), some(n, 3, 0.2), ways(n)))
case("bytes on points", lambda n: along(n, n("StoreNamedAttribute", {0: grid(n), "Name": "b", "Value": n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, 8, "FLOAT")})}, data_type="BYTE_COLOR"), some(n, 3, 0.2), ways(n)))
case("bytes on faces", lambda n: along(n, n("StoreNamedAttribute", {0: shape(n), "Name": "b", "Value": n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, 8, "FLOAT"), "Alpha": rand(n, 0, 1, 9, "FLOAT")})}, data_type="BYTE_COLOR", domain="FACE"), True, math(n, "ADD", index(n), 1)))
case("small", lambda n: along(n, n("StoreNamedAttribute", {0: grid(n), "Name": "b", "Value": rand(n, -9, 9, 2, "INT")}, data_type="INT8", domain="FACE"), some(n, 3, 0.2), ways(n)))
case("turned", lambda n: along(n, stored(n, grid(n), {"r": n("FunctionNodeEulerToRotation", {0: rand(n, (0, 0, 0), (3, 3, 3), 7)}), "m": n("FunctionNodeCombineTransform", {"Translation": n("InputPosition")})}), some(n, 3, 0.2), ways(n)))

# What is not a mesh, and what instances show
dots = lambda n: n("Points", {"Count": 4, "Position": rand(n, (0, 0, 0), (3, 3, 3), 60)})
circle = lambda n: n("CurvePrimitiveCircle", {"Resolution": 5})
copies = lambda n, of: n("InstanceOnPoints", {0: dots(n), "Instance": of})
case("points", lambda n: along(n, dots(n), True, ways(n)))
case("curves", lambda n: along(n, circle(n), True, ways(n)))
case("instances", lambda n: along(n, copies(n, grid(n)), some(n, 3, 0.2), ways(n)))
case("instances of curves", lambda n: along(n, copies(n, circle(n)), some(n, 3, 0.2), ways(n)))
case("instances deep", lambda n: along(n, copies(n, n("JoinGeometry", {0: [copies(n, grid(n)), cube(n)]})), some(n, 3, 0.2), ways(n)))
case("all", lambda n: along(n, n("JoinGeometry", {0: [dots(n), circle(n), copies(n, cube(n)), grid(n)]}), some(n, 3, 0.2), ways(n)))
case("to a mesh", lambda n: n("CurveToMesh", {0: along(n, grid(n), some(n, 3, 0.2), ways(n)), "Profile Curve": n("CurvePrimitiveCircle", {"Resolution": 4, "Radius": 0.05})}))
case("smooth", lambda n: n("ResampleCurve", {0: n("CurveSplineType", {0: along(n, grid(n), some(n, 3, 0.2), ways(n))}, spline_type="CATMULL_ROM"), "Count": 9}))


def carried(n):
    """A bundle put on a geometry, read again after the node"""
    b = n("NodeStoreBundleItem", {"Path": "x", "Item": 6.5}, socket_type="FLOAT")
    get = n("GetGeometryBundle", {"Geometry": along(n, n("SetGeometryBundle", {"Geometry": grid(n), "Bundle": b}), True, ways(n))})
    item = n("NodeGetBundleItem", {"Bundle": get.outputs["Bundle"], "Path": "x"}, socket_type="FLOAT")
    return stored(n, n("Points", {"Count": 1}), {"x": item.outputs["Item"], "is": item.outputs["Exists"]})


case("bundle", carried)
