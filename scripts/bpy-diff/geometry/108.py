# What joining and realizing leave of attributes, ids that are no whole numbers, whole numbers that 32 bits of a float do
# not hold, and the names that mean something on curves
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
math = lambda n, op, a, b: n("FunctionNodeIntegerMath", {0: a, 1: b}, operation=op).outputs[0]
real = lambda n, g, **k: n("RealizeInstances", {0: g, **k})
as_instances = lambda n, *all: n("GeometryToInstance", {0: list(all)})
none_of = lambda n, g, d="POINT": n("DeleteGeometry", {0: g}, domain=d)
marked = lambda n, g, name, d="POINT", kind="INT": n("StoreNamedAttribute", {0: g, "Name": name, "Value": {"INT": 7, "FLOAT": 1.5, "BOOLEAN": True}.get(kind) or (1, 2, 3)}, data_type=kind, domain=d)

# Realize Instances: what the instances in some of the instances have goes to the parts joined of others too
SHOWN = {
    "mesh": lambda n: n("MeshCube"),
    "points": lambda n: n("Points", {"Count": 2}),
    "curves": lambda n: n("CurvePrimitiveLine"),
    "nothing": lambda n: n("Points", {"Count": 0}),
}


def nest(n, what, name="inner", count=2, kind="INT", d="INSTANCE"):
    return marked(n, n("InstanceOnPoints", {"Points": cloud(n, count, 8), "Instance": SHOWN[what](n)}), name, d, kind)


for a in SHOWN:
    for b in ("mesh", "points", "curves"):
        for k in (1, 2):
            case(f"real {a} in, {k} {b}", lambda n: real(n, as_instances(n, nest(n, a), *[SHOWN[b](n) for _ in range(k)])))
        case(f"real {a} in, beside {b}", lambda n: real(n, join(n, SHOWN[b](n), as_instances(n, nest(n, a), SHOWN[b](n)))))
        case(f"real {a} at top, 2 {b}", lambda n: real(n, join(n, SHOWN[b](n), nest(n, a), SHOWN[b](n))))
case("real none of the inner", lambda n: real(n, as_instances(n, nest(n, "points", count=0), SHOWN["mesh"](n), SHOWN["mesh"](n))))
for t in ("FLOAT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "QUATERNION", "FLOAT4X4"):
    def typed(n):
        i = n("InstanceOnPoints", {"Points": cloud(n, 2, 8), "Instance": SHOWN["points"](n)})
        i = n("StoreNamedAttribute", {0: i, "Name": "inner"}, data_type=t, domain="INSTANCE")
        return real(n, as_instances(n, i, SHOWN["mesh"](n), SHOWN["mesh"](n), SHOWN["curves"](n), SHOWN["curves"](n)))
    case(f"real {t}", typed)
    # The same name on a mesh of its own in another type
    case(f"real {t} over", lambda n: real(n, as_instances(n, nest(n, "points"), n("StoreNamedAttribute", {0: SHOWN["mesh"](n), "Name": "inner"}, data_type=t, domain="FACE"), SHOWN["mesh"](n))))
deep = lambda n: as_instances(n, as_instances(n, nest(n, "points"), SHOWN["mesh"](n)), SHOWN["mesh"](n))
case("real deep", lambda n: real(n, deep(n)))
for k in (1, 2, 3):
    case(f"real deep {k}", lambda n: real(n, deep(n), Depth=k, **{"Realize All": False}))
case("real some", lambda n: real(n, as_instances(n, nest(n, "points"), SHOWN["mesh"](n), SHOWN["mesh"](n)), Selection=n("FunctionNodeCompare", {"A": I(n), "B": 0}, data_type="INT", operation="NOT_EQUAL")))
for order in (("nest", "cube"), ("nest", "cube", "bare"), ("nest",)):
    for k in range(-1, len(order)):
        def picked(n):
            made = {"nest": lambda: n("SetID", {0: nest(n, "points")}), "cube": lambda: SHOWN["mesh"](n), "bare": lambda: nest(n, "points", "other")}
            return real(n, as_instances(n, *[made[x]() for x in order]), Selection=n("FunctionNodeCompare", {"A": I(n), "B": k}, data_type="INT", operation="EQUAL"))
        case(f"real {' '.join(order)} {k}", picked)
case("real not shown", lambda n: real(n, n("InstanceOnPoints", {"Points": n("Points", {"Count": 2}), "Instance": as_instances(n, nest(n, "points"), SHOWN["mesh"](n), SHOWN["mesh"](n)), "Pick Instance": True, "Instance Index": math(n, "ADD", I(n), 1)})))
case("real ids", lambda n: real(n, as_instances(n, n("SetID", {0: nest(n, "points")}), SHOWN["mesh"](n), SHOWN["mesh"](n), SHOWN["curves"](n), SHOWN["curves"](n))))
case("real to points", lambda n: n("RealizeInstances", {0: as_instances(n, nest(n, "points"), SHOWN["curves"](n), SHOWN["curves"](n))}, realize_to_point_domain=True))

# Join Geometry with parts that have nothing in them
laden_points = lambda n: marked(n, SHOWN["points"](n), "b")
PARTS = {
    "mesh": (("POINT", "EDGE", "FACE", "CORNER"), SHOWN["mesh"]),
    "points": (("POINT",), SHOWN["points"]),
    "curves": (("POINT", "CURVE"), SHOWN["curves"]),
    "instances": (("INSTANCE",), lambda n: n("InstanceOnPoints", {"Points": cloud(n, 2, 8), "Instance": n("MeshCube")})),
}
for what, (domains, make) in PARTS.items():
    def laden(n, prefix):
        g = make(n)
        for d in domains:
            g = marked(n, g, prefix + d, d)
        return g
    empty = lambda n, prefix: none_of(n, laden(n, prefix), domains[0])
    case(f"join empty {what} first", lambda n: join(n, laden(n, "b"), empty(n, "a")))
    case(f"join empty {what} last", lambda n: join(n, empty(n, "a"), laden(n, "b")))
    case(f"join empty {what} of two", lambda n: join(n, laden(n, "b"), empty(n, "a"), laden(n, "c")))
    case(f"join empty {what} alone", lambda n: join(n, empty(n, "a"), empty(n, "b")))
    case(f"real empty {what}", lambda n: real(n, as_instances(n, laden(n, "b"), empty(n, "a"))))
    case(f"real empty {what} of two", lambda n: real(n, as_instances(n, laden(n, "b"), empty(n, "a"), laden(n, "c"))))
    dropped = {"points": "POINT", "mesh": "FACE", "curves": "SPLINE", "instances": "INSTANCE"}[what]
    hollow = lambda n: n("DuplicateElements", {0: laden(n, "a"), "Amount": 0}, domain=dropped)
    case(f"join copied to none {what}", lambda n: join(n, laden(n, "b"), hollow(n)))
    case(f"join copied to none {what} of two", lambda n: join(n, laden(n, "b"), hollow(n), laden(n, "c")))
    for d in domains[1:-1] or domains[1:]:
        case(f"join {what} without {d}", lambda n: join(n, laden(n, "b"), none_of(n, laden(n, "a"), d), laden(n, "c")))
    case(f"join {what} separated", lambda n: join(n, laden(n, "b"), n("SeparateGeometry", {0: laden(n, "a")}, domain=domains[0]).outputs[1], laden(n, "c")))
case("join no points", lambda n: join(n, laden_points(n), marked(n, SHOWN["nothing"](n), "a"), laden_points(n)))
case("join a wire", lambda n: join(n, n("MeshLine", {"Count": 2}), marked(n, SHOWN["mesh"](n), "f", "FACE")))

# Ids of every type
TYPES = ("FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "INT8", "FLOAT2", "BYTE_COLOR", "QUATERNION", "FLOAT4X4")
VARY = {
    "FLOAT": lambda n: rand(n, -9, 9, 1, "FLOAT"),
    "INT": lambda n: rand(n, -9, 9, 2, "INT"),
    "BOOLEAN": lambda n: some(n, 3).outputs[0],
    "FLOAT_VECTOR": lambda n: rand(n, (-9, -9, -9), (9, 9, 9), 4),
    "FLOAT_COLOR": lambda n: n("FunctionNodeCombineColor", {"Red": rand(n, 0, 9, 5, "FLOAT"), "Green": rand(n, 0, 5, 6, "FLOAT"), "Alpha": 0.3}).outputs[0],
    "QUATERNION": lambda n: turned(n, rand(n, (-2, -2, -2), (2, 2, 2), 7)).outputs[0],
    "FLOAT4X4": lambda n: n("FunctionNodeCombineTransform", {"Translation": rand(n, (-2, -2, -2), (2, 2, 2), 8)}).outputs[0],
}
VARY.update(INT8=VARY["INT"], BYTE_COLOR=VARY["FLOAT_COLOR"], FLOAT2=VARY["FLOAT_VECTOR"])
ON = {"points": ("POINT", lambda n: cloud(n)), "mesh": ("POINT", lambda n: n("MeshGrid", {"Vertices X": 3, "Vertices Y": 4})), "curves": ("POINT", lambda n: n("CurvePrimitiveCircle", {"Resolution": 9})), "instances": ("INSTANCE", lambda n: n("InstanceOnPoints", {"Points": cloud(n, 9), "Instance": n("MeshCube")}))}
for what, (d, make) in ON.items():
    for t in TYPES:
        case(f"id {what} {t}", lambda n: stored(n, n("StoreNamedAttribute", {0: make(n), "Name": "id", "Value": VARY[t](n)}, data_type=t, domain=d), {"read": n("InputID"), "chance": rand(n, 0, 1, 9, "FLOAT")}, d))
for on in ("EDGE", "FACE", "CORNER"):
    for t in ("INT", "FLOAT"):
        def elsewhere(n):
            g = n("StoreNamedAttribute", {0: n("MeshGrid", {"Vertices X": 3, "Vertices Y": 4}), "Name": "id", "Value": VARY[t](n)}, data_type=t, domain=on)
            for d in ("POINT", "EDGE", "FACE", "CORNER"):
                g = stored(n, g, {"read_" + d: n("InputID")}, d)
            return g
        case(f"id on {on} {t}", elsewhere)
case("id on curves", lambda n: stored(n, stored(n, n("StoreNamedAttribute", {0: join(n, ON["curves"][1](n), SHOWN["curves"](n)), "Name": "id", "Value": VARY["INT"](n)}, data_type="INT", domain="CURVE"), {"p": n("InputID")}), {"c": n("InputID")}, "CURVE"))
# Where a node reads or makes ids itself, only those of whole numbers count
for what, (d, make) in ON.items():
    for t in ("FLOAT", "INT8", "BOOLEAN", "FLOAT_VECTOR"):
        given = lambda n: n("StoreNamedAttribute", {0: make(n), "Name": "id", "Value": VARY[t](n)}, data_type=t, domain=d)
        case(f"id {what} {t} joined", lambda n: join(n, given(n), n("SetID", {0: make(n)})))
        case(f"id {what} {t} joined last", lambda n: join(n, n("SetID", {0: make(n)}), given(n)))
        case(f"id {what} {t} joined alike", lambda n: join(n, given(n), given(n)))
        case(f"id {what} {t} joined to none", lambda n: join(n, given(n), make(n)))
        case(f"id {what} {t} made real", lambda n: real(n, as_instances(n, given(n), make(n))))
        case(f"id {what} {t} made real alone", lambda n: real(n, as_instances(n, given(n))))
        for on in {"mesh": ("POINT", "EDGE", "FACE"), "curves": ("POINT", "SPLINE")}.get(what, (d,)):
            case(f"id {what} {t} copied by {on}", lambda n: n("DuplicateElements", {0: given(n), "Amount": 2}, domain=on))
for t in ("FLOAT", "INT8", "BOOLEAN"):
    given = lambda n: n("StoreNamedAttribute", {0: cloud(n), "Name": "id", "Value": VARY[t](n)}, data_type=t)
    case(f"id {t} instanced", lambda n: n("InstanceOnPoints", {"Points": given(n), "Instance": n("MeshCube")}))
    for what in SHOWN:
        case(f"id {t} instanced {what} made real", lambda n: real(n, n("InstanceOnPoints", {"Points": given(n), "Instance": SHOWN[what](n)})))
    case(f"id {t} nested", lambda n: real(n, as_instances(n, n("InstanceOnPoints", {"Points": given(n), "Instance": SHOWN["points"](n)}), SHOWN["mesh"](n), SHOWN["mesh"](n))))
    # One part made real alone keeps such ids; whole numbers are made anew
    for what in SHOWN:
        one = lambda n: n("StoreNamedAttribute", {0: cloud(n, 1), "Name": "id", "Value": VARY[t](n)}, data_type=t)
        case(f"id {t} one {what} made real", lambda n: real(n, n("InstanceOnPoints", {"Points": one(n), "Instance": SHOWN[what](n)})))
    case(f"id {t} merged", lambda n: n("MergeByDistance", {0: given(n), "Distance": 1.5}))
    case(f"id {t} merged vertices", lambda n: n("MergeByDistance", {0: n("PointsToVertices", {0: given(n)}), "Distance": 1.5}))
    case(f"id {t} to vertices", lambda n: n("PointsToVertices", {0: given(n)}))
for what in ("points", "mesh", "curves"):
    case(f"id {what} whole made real alone", lambda n: real(n, as_instances(n, n("SetID", {0: ON[what][1](n), "ID": rand(n, -9, 9, 2, "INT")}))))
    case(f"id {what} whole one instance", lambda n: real(n, n("InstanceOnPoints", {"Points": n("SetID", {0: cloud(n, 1), "ID": 5}), "Instance": ON[what][1](n)})))
for d in ("EDGE", "FACE", "CORNER"):
    held = lambda n: marked(n, n("MeshCube"), "id", d)
    case(f"id on {d} joined", lambda n: join(n, held(n), n("MeshCube")))
    case(f"id on {d} made real", lambda n: real(n, as_instances(n, held(n), n("MeshCube"))))
    case(f"id on {d} made real alone", lambda n: real(n, as_instances(n, held(n))))
    case(f"id on {d} copied", lambda n: n("DuplicateElements", {0: held(n), "Amount": 2}, domain="FACE"))
held = lambda n: marked(n, join(n, ON["curves"][1](n), SHOWN["curves"](n)), "id", "CURVE")
case("id on CURVE joined", lambda n: join(n, held(n), SHOWN["curves"](n)))
case("id on CURVE made real", lambda n: real(n, as_instances(n, held(n), SHOWN["curves"](n))))
case("id on CURVE made real alone", lambda n: real(n, as_instances(n, held(n))))
case("id on CURVE copied", lambda n: n("DuplicateElements", {0: held(n), "Amount": 2}, domain="SPLINE"))

# Whole numbers beyond what 32 bits of a float hold
def wide(n, c, d="POINT"):
    for i in range(3):
        c = stored(n, c, {f"w{i}": rand(n, -2147483647, 2147483647, 60 + i, "INT"), f"p{i}": rand(n, 16777217, 16779999, 70 + i, "INT"), f"q{i}": rand(n, 1000000001, 1000000099, 80 + i, "INT")}, d)
    return c
grid = lambda n: n("MeshGrid", {"Vertices X": 4, "Vertices Y": 4})
bezier = lambda n: join(n, n("CurvePrimitiveBezierSegment"), n("CurvePrimitiveCircle", {"Resolution": 5}))
W = {
 "copied": lambda n: n("DuplicateElements", {0: wide(n, cloud(n)), "Amount": 2}),
 "copied face": lambda n: n("DuplicateElements", {0: wide(n, grid(n)), "Amount": 1}, domain="FACE"),
 "copied edge of faces": lambda n: n("DuplicateElements", {0: wide(n, grid(n), "FACE"), "Amount": 1}, domain="EDGE"),
 "merged points": lambda n: n("MergeByDistance", {0: wide(n, n("Points", {"Count": 12, "Position": n("ShaderNodeCombineXYZ", {0: math(n, "DIVIDE", I(n), 2)})})), "Distance": 0.1}),
 "merged 3 points": lambda n: n("MergeByDistance", {0: wide(n, n("Points", {"Count": 12, "Position": n("ShaderNodeCombineXYZ", {0: math(n, "DIVIDE", I(n), 3)})})), "Distance": 0.1}),
 "merged mesh": lambda n: n("MergeByDistance", {0: wide(n, grid(n)), "Distance": 0.34, "Selection": some(n, 4)}),
 "subdivided": lambda n: n("SubdivideMesh", {0: wide(n, grid(n)), "Level": 2}),
 "subdivided corner": lambda n: n("SubdivideMesh", {0: wide(n, grid(n), "CORNER"), "Level": 1}),
 "smooth": lambda n: n("SubdivisionSurface", {0: wide(n, grid(n)), "Level": 1}),
 "dual": lambda n: n("DualMesh", {0: wide(n, grid(n))}),
 "dual face": lambda n: n("DualMesh", {0: wide(n, grid(n), "FACE")}),
 "extruded": lambda n: n("ExtrudeMesh", {0: wide(n, grid(n)), "Individual": False}),
 "triangulated": lambda n: n("Triangulate", {0: wide(n, grid(n), "CORNER")}),
 "curve resampled": lambda n: n("ResampleCurve", {0: wide(n, bezier(n)), "Count": 7}),
 "curve trimmed": lambda n: n("TrimCurve", {0: wide(n, n("CurvePrimitiveCircle", {"Resolution": 5})), "Start": 0.13, "End": 0.77}),
 "curve points": lambda n: n("CurveToPoints", {0: wide(n, bezier(n)), "Count": 6}).outputs[0],
 "curve mesh": lambda n: n("CurveToMesh", {0: wide(n, bezier(n))}),
 "mesh to curve": lambda n: n("MeshToCurve", {0: wide(n, grid(n), "FACE")}),
 "adapted": lambda n: stored(n, wide(n, grid(n)), {f"on_{x}{i}": n("InputNamedAttribute", {"Name": f"{x}{i}"}, data_type="INT") for x in "wpq" for i in range(3)}, "FACE"),
 "adapted back": lambda n: stored(n, wide(n, grid(n), "FACE"), {f"on_{x}{i}": n("InputNamedAttribute", {"Name": f"{x}{i}"}, data_type="INT") for x in "wpq" for i in range(3)}),
 "adapted fan": lambda n: stored(n, wide(n, join(n, n("MeshCylinder", {"Vertices": 7}, fill_type="TRIANGLE_FAN"), n("MeshIcoSphere"))), {f"on_{x}{i}": n("InputNamedAttribute", {"Name": f"{x}{i}"}, data_type="INT") for x in "wpq" for i in range(3)}, "FACE"),
 "adapted fan back": lambda n: stored(n, wide(n, join(n, n("MeshCylinder", {"Vertices": 7}, fill_type="TRIANGLE_FAN"), n("MeshIcoSphere")), "FACE"), {f"on_{x}{i}": n("InputNamedAttribute", {"Name": f"{x}{i}"}, data_type="INT") for x in "wpq" for i in range(3)}),
 "adapted curve": lambda n: stored(n, wide(n, bezier(n)), {f"on_{x}{i}": n("InputNamedAttribute", {"Name": f"{x}{i}"}, data_type="INT") for x in "wpq" for i in range(3)}, "CURVE"),
}
def rest(n, g, d):
    """What is left of each by a thousand: the comparison allows more for larger numbers"""
    return stored(n, g, {f"rest_{x}{i}": math(n, "MODULO", n("InputNamedAttribute", {"Name": f"{x}{i}"}, data_type="INT"), 1000) for x in "wpq" for i in range(3)}, d)
ON_WHAT = {"copied edge of faces": "EDGE", "triangulated": "CORNER", "dual": "FACE"}
# Where only the last bits are different
ROUGH = ("subdivided corner", "curve resampled", "curve trimmed", "curve points", "curve mesh")
AT = {"adapted": "FACE", "adapted fan": "FACE", "adapted curve": "CURVE"}
for name, f in W.items():
    on = "on_" if name.startswith("adapted") else ""
    # What is left of each by a thousand: the comparison allows more for larger numbers
    rest = lambda n, g: stored(n, g, {f"rest_{x}{i}": math(n, "MODULO", n("InputNamedAttribute", {"Name": f"{on}{x}{i}"}, data_type="INT"), 1000) for x in "wpq" for i in range(3)}, AT.get(name) or ON_WHAT.get(name, "POINT"))
    case(f"wide {name}", lambda n: f(n) if name in ROUGH else rest(n, f(n)))

# Curves taken from others keep only what goes with their types
NAMES = ("handle_left", "handle_right", "handle_type_left", "handle_type_right", "nurbs_order", "nurbs_weight", "knots_mode", "resolution", "cyclic", "tilt", "radius", "curve_type")
def told_names(n, c):
    return stored(n, c, {"has_" + x: n("InputNamedAttribute", {"Name": x}, data_type="FLOAT").outputs["Exists"] for x in NAMES})
def kinds(n):
    """A curve of each type"""
    a = n("CurvePrimitiveBezierSegment")
    b = n("CurveSplineType", {0: n("CurvePrimitiveQuadrilateral")}, spline_type="NURBS")
    c = n("CurvePrimitiveCircle", {"Resolution": 5})
    d = n("CurveSplineType", {0: n("CurvePrimitiveLine")}, spline_type="CATMULL_ROM")
    g = join(n, a, b, c, d)
    g = marked(n, g, "tilt", "POINT", "FLOAT")
    return marked(n, marked(n, g, "nurbs_weight", "POINT", "FLOAT"), "resolution", "CURVE")
TYPE = {"CATMULL_ROM": 0, "POLY": 1, "BEZIER": 2, "NURBS": 3}
def of(n, *types):
    """Whether a curve is of some types"""
    t = n("InputNamedAttribute", {"Name": "curve_type"}, data_type="INT").outputs[0]
    found = [n("FunctionNodeCompare", {"A": t, "B": TYPE[x]}, data_type="INT", operation="EQUAL").outputs[0] for x in types]
    out = found[0]
    for x in found[1:]:
        out = n("FunctionNodeBooleanMath", {0: out, 1: x}, operation="OR").outputs[0]
    return out
SETS = (("BEZIER",), ("NURBS",), ("POLY",), ("CATMULL_ROM",), ("BEZIER", "POLY"), ("NURBS", "POLY"), ("CATMULL_ROM", "POLY"), ("CATMULL_ROM", "NURBS", "POLY"), ("BEZIER", "NURBS"))
for s in SETS:
    w = " ".join(s)
    for d in ("CURVE", "POINT"):
        case(f"separated {d} {w}", lambda n: told_names(n, n("SeparateGeometry", {0: kinds(n), "Selection": of(n, *s)}, domain=d)))
        case(f"split {d} {w}", lambda n: told_names(n, real(n, n("SplitToInstances", {0: kinds(n), "Selection": of(n, *s), "Group ID": 1}, domain=d))))
    case(f"copied {w}", lambda n: told_names(n, n("DuplicateElements", {0: kinds(n), "Selection": of(n, *s)}, domain="SPLINE")))
    case(f"copied points {w}", lambda n: told_names(n, n("DuplicateElements", {0: kinds(n), "Selection": of(n, *s)})))
case("all", lambda n: told_names(n, kinds(n)))
case("all sorted", lambda n: told_names(n, n("SortElements", {0: kinds(n), "Sort Weight": rand(n, 0, 1, 3, "FLOAT")}, domain="CURVE")))

# Mesh to Curve: a name that means something on curves goes only where it is known, as the type it is known in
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



OWN = {"radius": 0.5, "tilt": 0.4, "nurbs_weight": 2.0, "custom_normal": (0, 0.6, 0.8), "handle_left": (1, 2, 3), "handle_type_left": 2, "curve_type": 2, "cyclic": True, "resolution": 5, "nurbs_order": 3, "knots_mode": 1, "normal_mode": 1, "material_index": 1, "id": 4, "velocity": (1, 2, 3), "sharp_edge": True, "sharp_face": True, "plain": 1.5}
KIND_OF = {bool: "BOOLEAN", int: "INT", float: "FLOAT", tuple: "FLOAT_VECTOR"}
there = lambda n, c, name: stored(n, stored(n, c, {"there": n("InputNamedAttribute", {"Name": name}, data_type="FLOAT").outputs["Exists"], "vals": n("InputNamedAttribute", {"Name": name}, data_type="FLOAT_VECTOR").outputs[0]}), {"cvals": n("InputNamedAttribute", {"Name": name}, data_type="FLOAT_VECTOR").outputs[0]}, "CURVE")
solid = lambda n: join(n, n("MeshCube"), n("Transform", {0: n("MeshLine", {"Count": 3}), "Translation": (3, 0, 0)}))
for mode in ("EDGES", "FACES"):
    for d in ("POINT", "EDGE", "FACE", "CORNER"):
        for name, v in OWN.items():
            kinds = [KIND_OF[type(v)]] + (["INT8"] if type(v) is int and name not in ("id", "material_index", "resolution") else []) + (["FLOAT2"] if name == "custom_normal" else [])
            for k in kinds:
                case(f"{mode} {d} {name} {k}", lambda n: there(n, n("MeshToCurve", {0: n("StoreNamedAttribute", {0: solid(n), "Name": name, "Value": v}, data_type=k, domain=d)}, mode=mode), name))
    for name in ("random", "wire", "dots"):
        base = {"random": lambda n: mesh(n), "wire": lambda n: every(n, laden(n, n("MeshLine", {"Count": 4}), "MESH")), "dots": lambda n: laden(n, n("MeshCircle", {"Vertices": 5}), "MESH")}[name]
        case(f"{mode} {name}", lambda n: n("MeshToCurve", {0: base(n), "Selection": some(n, 5)}, mode=mode))
        for d in ("POINT", "EDGE") if name == "wire" else ("POINT", "EDGE", "FACE", "CORNER"):
            case(f"{mode} {name} every {d}", lambda n: n("MeshToCurve", {0: every(n, base(n), d)}, mode=mode))

for t, v in (("cyclic", False), ("curve_type", 0), ("curve_type", 3)):
    case(f"FACES set {t} {v}", lambda n: there(n, n("MeshToCurve", {0: n("StoreNamedAttribute", {0: n("MeshCube"), "Name": t, "Value": v}, data_type="BOOLEAN" if t == "cyclic" else "INT8", domain="FACE")}, mode="FACES"), t))

# Rename Attribute to a known name, from every type
ALL = ("FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "INT8", "FLOAT2", "BYTE_COLOR", "QUATERNION", "FLOAT4X4")
KNOWN = {"CURVE": (("POINT", "radius tilt nurbs_weight custom_normal handle_left handle_type_left".split()), ("CURVE", "material_index cyclic resolution curve_type nurbs_order knots_mode normal_mode".split())),
 "MESH": (("POINT", ["position"]), ("EDGE", ["sharp_edge"]), ("FACE", ["sharp_face", "material_index"]), ("CORNER", ["custom_normal"])), "POINTCLOUD": (("POINT", ["position", "radius"]),)}
MAKE = {"CURVE": lambda n: n("CurvePrimitiveCircle", {"Resolution": 5}), "MESH": lambda n: n("MeshCube"), "POINTCLOUD": lambda n: cloud(n, 4)}
for k, known in KNOWN.items():
    for d, names in known:
        for name in names:
            for t in ALL:
                def moved(n):
                    value = {} if t == "FLOAT4X4" else {"Value": {"INT": 1, "INT8": 1, "FLOAT": 1.5, "BOOLEAN": True, "FLOAT_COLOR": (1, 0, 0, 1), "BYTE_COLOR": (1, 0, 0, 1), "QUATERNION": (0, 0, 0)}.get(t, (1, 2, 3))}
                    g = n("StoreNamedAttribute", {0: MAKE[k](n), "Name": "from", **value}, data_type=t, domain=d)
                    g = n("RenameAttribute", {0: g, "Old": "from", "New": name, "Overwrite": True})
                    return stored(n, g, {"left": n("InputNamedAttribute", {"Name": "from"}, data_type="FLOAT").outputs["Exists"]}, d)
                case(f"renamed {k} {name} {t}", moved)
