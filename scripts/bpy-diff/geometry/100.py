# Points to Curves: which points make a curve, in which order, and where their values go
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


def math(n, op, a, b):
    return n("FunctionNodeIntegerMath", {0: a, 1: b}, operation=op).outputs[0]


I = lambda n: n("InputIndex").outputs[0]
cloud = lambda n, k=20, seed=50: n("Points", {"Count": k, "Position": rand(n, (-2, -2, -2), (5, 2, 2), seed), "Radius": rand(n, 0, 1, 1, "FLOAT")})
join = lambda n, *all: n("JoinGeometry", {0: list(all)})
# What each point was, to tell the order by
told = lambda n, c: stored(n, c, {"was": I(n)})


def made(n, c, group=None, weight=None):
    out = n("PointsToCurves", {0: c, **({"Curve Group ID": group} if group is not None else {}), **({"Weight": weight} if weight is not None else {})})
    return stored(n, stored(n, out, {"curve": I(n)}, "CURVE"), {"point": I(n)})


def curves(n):
    """Curves of three types, one closed"""
    a = n("CurvePrimitiveCircle", {"Resolution": 5})
    b = n("CurvePrimitiveBezierSegment")
    return n("SetCurveRadius", {0: join(n, a, b, n("CurveSplineType", {0: n("CurvePrimitiveLine")}, spline_type="NURBS")), "Radius": 0.3})


def shape(n):
    return join(n, n("MeshGrid", {"Vertices X": 3, "Vertices Y": 4}), n("MeshCube"))


def instances(n, c=None):
    """Points, some of which show points that show points themselves"""
    inner = n("InstanceOnPoints", {"Points": told(n, cloud(n, 3, 8)), "Instance": told(n, cloud(n, 5, 9))})
    return n("InstanceOnPoints", {"Points": every(n, cloud(n, 4, 7)), "Instance": join(n, inner, told(n, cloud(n, 6, 10)), n("MeshCube")) if c is None else c})


G = {
    "random": lambda n: rand(n, -3, 3, 4, "INT"),
    "falling": lambda n: math(n, "SUBTRACT", 5, math(n, "DIVIDE", I(n), 3)),
    "far": lambda n: math(n, "MULTIPLY", rand(n, -2, 2, 4, "INT"), 1000000007),
    "alone": lambda n: math(n, "MULTIPLY", I(n), -1),
    "same": lambda n: 7,
}
W = {
    "none": lambda n: None,
    "random": lambda n: rand(n, -1, 1, 5, "FLOAT"),
    "ties": lambda n: rand(n, -1, 1, 5, "INT"),
    "falling": lambda n: math(n, "MULTIPLY", I(n), -1),
    "same": lambda n: 2.5,
}
for g in G:
    for w in W:
        case(f"{g} by {w}", lambda n: made(n, told(n, cloud(n)), G[g](n), W[w](n)))
case("default", lambda n: made(n, cloud(n)))
case("bare", lambda n: n("PointsToCurves", {0: cloud(n)}))
for k in (0, 1, 2):
    case(f"{k} points", lambda n: made(n, told(n, cloud(n, k))))
case("many", lambda n: made(n, told(n, cloud(n, 5000)), rand(n, 0, 40, 4, "INT"), rand(n, 0, 30, 5, "INT")))
case("many by falling", lambda n: made(n, told(n, cloud(n, 3000)), rand(n, -900, 900, 4, "INT"), W["random"](n)))

# Values of every type along
case("every", lambda n: made(n, every(n, told(n, cloud(n))), G["random"](n), W["random"](n)))
# Values under the names curves have a meaning for
OWN = {"tilt": 0.5, "radius": 2.0, "resolution": 3, "cyclic": True, "curve_type": 2, "nurbs_weight": 0.7, "nurbs_order": 3, "knots_mode": 1, "normal_mode": 1, "handle_left": (1, 2, 3), "handle_right": (3, 2, 1), "handle_type_left": 1, "handle_type_right": 1, "velocity": (1, 2, 3), "custom_normal": (1, 0, 0), "material_index": 2, "surface_uv_coordinate": (0.1, 0.2, 0.3)}
# Whether the curves have it: the comparison itself passes over names only curves know
there = lambda n, c, name: stored(n, c, {"there": n("InputNamedAttribute", {"Name": name}, data_type="FLOAT").outputs["Exists"]})
KIND_OF = {bool: "BOOLEAN", int: "INT", float: "FLOAT", tuple: "FLOAT_VECTOR"}
for name, v in OWN.items():
    case(f"with {name}", lambda n: there(n, made(n, n("StoreNamedAttribute", {0: cloud(n), "Name": name, "Value": v}, data_type=KIND_OF[type(v)]), G["random"](n), W["random"](n)), name))
for name, kind, v in (("tilt", "INT", 1), ("tilt", "BOOLEAN", True), ("handle_left", "FLOAT2", (1, 2, 3)), ("handle_type_left", "INT8", 1), ("handle_type_right", "FLOAT", 1.0), ("curve_type", "INT8", 2), ("cyclic", "INT", 1), ("nurbs_weight", "FLOAT_COLOR", (1, 1, 1, 1)), ("custom_normal", "FLOAT2", (1, 2, 3)), ("id", "INT", 4)):
    case(f"with {name} as {kind}", lambda n: there(n, made(n, n("StoreNamedAttribute", {0: cloud(n), "Name": name, "Value": v}, data_type=kind), G["random"](n), W["random"](n)), name))
case("with id as FLOAT", lambda n: made(n, n("StoreNamedAttribute", {0: cloud(n), "Name": "id", "Value": 1.5}, data_type="FLOAT"), G["falling"](n)))
case("with no radius", lambda n: made(n, n("RemoveAttribute", {0: cloud(n), "Name": "radius"}), G["random"](n)))

# Groups and weights by a link of every type
FIELDS = {
    "FLOAT": lambda n: rand(n, -2, 2, 4, "FLOAT"),
    "INT": lambda n: rand(n, -2, 2, 4, "INT"),
    "BOOLEAN": lambda n: some(n, 4).outputs[0],
    "FLOAT_VECTOR": lambda n: rand(n, (-2, -2, -2), (2, 2, 2), 4),
    "FLOAT_COLOR": lambda n: n("FunctionNodeCombineColor", {"Red": rand(n, 0, 3, 4, "FLOAT")}).outputs[0],
    "QUATERNION": lambda n: turned(n, rand(n, (0, 0, 0), (3, 3, 3), 4)).outputs[0],
    "FLOAT4X4": lambda n: n("FunctionNodeCombineTransform", {"Translation": rand(n, (0, 0, 0), (3, 3, 3), 4)}).outputs[0],
}
for kind, f in FIELDS.items():
    case(f"group of {kind}", lambda n: made(n, told(n, cloud(n)), f(n)))
    case(f"weight of {kind}", lambda n: made(n, told(n, cloud(n)), G["random"](n), f(n)))
named = lambda n, name, t: next(s for s in n("InputNamedAttribute", {"Name": name}, data_type=t).outputs if s.enabled)
case("by attributes", lambda n: made(n, stored(n, told(n, cloud(n)), {"g": G["random"](n), "w": W["random"](n)}), named(n, "g", "INT"), named(n, "w", "FLOAT")))
case("by place", lambda n: made(n, told(n, cloud(n)), n("InputPosition"), n("InputPosition")))
case("by id", lambda n: made(n, n("SetID", {0: told(n, cloud(n)), "ID": rand(n, 0, 3, 20, "INT")}), n("InputID"), W["random"](n)))
huge = lambda n: n("ShaderNodeMath", {0: 1e30, 1: 1e30}, operation="MULTIPLY").outputs[0]
case("endless", lambda n: made(n, told(n, cloud(n)), G["random"](n), n("ShaderNodeMath", {0: huge(n), 1: rand(n, -1, 1, 5, "INT")}, operation="ADD")))
case("not a number", lambda n: made(n, told(n, cloud(n)), G["random"](n), n("ShaderNodeMath", {0: huge(n), 1: huge(n)}, operation="SUBTRACT")))

# What is not points
case("mesh", lambda n: made(n, every(n, shape(n)), G["random"](n), W["random"](n)))
case("curves", lambda n: made(n, every(n, curves(n)), G["random"](n), W["random"](n)))
case("instances", lambda n: made(n, instances(n), G["random"](n), W["random"](n)))
case("instances of a mesh", lambda n: made(n, instances(n, n("MeshCube")), G["random"](n)))
case("instances of curves", lambda n: made(n, instances(n, curves(n)), G["random"](n)))
case("all", lambda n: made(n, join(n, every(n, cloud(n)), shape(n), curves(n), instances(n)), G["random"](n), W["random"](n)))
case("nothing", lambda n: n("PointsToCurves"))


def captured(n):
    """A value read before, which comes along under no name"""
    c = n("CaptureAttribute", {0: cloud(n)})
    c.capture_items.new("VECTOR", "Value")
    n.links.new(n("InputPosition").outputs[0], c.inputs["Value"])
    return stored(n, made(n, c, G["random"](n), W["random"](n)), {"was": c.outputs["Value"]})


case("captured", captured)
case("to a mesh", lambda n: n("CurveToMesh", {0: made(n, cloud(n), G["random"](n), W["random"](n)), "Profile Curve": n("CurvePrimitiveCircle", {"Resolution": 4, "Radius": 0.1})}))
case("resampled", lambda n: n("ResampleCurve", {0: made(n, cloud(n), G["random"](n), W["random"](n)), "Count": 7}))
case("smooth", lambda n: n("ResampleCurve", {0: n("CurveSplineType", {0: made(n, cloud(n), G["random"](n), W["random"](n))}, spline_type="CATMULL_ROM"), "Count": 7}))


def carried(n, through):
    """A bundle put on a geometry, read again after the node"""
    b = n("NodeStoreBundleItem", {"Path": "x", "Item": 6.5}, socket_type="FLOAT")
    get = n("GetGeometryBundle", {"Geometry": through(n("SetGeometryBundle", {"Geometry": cloud(n), "Bundle": b}))})
    item = n("NodeGetBundleItem", {"Bundle": get.outputs["Bundle"], "Path": "x"}, socket_type="FLOAT")
    return stored(n, n("Points", {"Count": 1}), {"x": item.outputs["Item"], "is": item.outputs["Exists"]})


case("bundle", lambda n: carried(n, lambda g: n("PointsToCurves", {0: g})))
