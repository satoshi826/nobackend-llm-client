# Shortest Edge Paths: which way is taken where several cost the same, on meshes full of them, and costs and ends of every kind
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


def mesh(co, edges, faces=()):
    me = bpy.data.meshes.new("mesh")
    me.from_pydata(co, edges, faces)
    return me


def tiles(seed, w=8, h=7, faces=True):
    """A flat grid with its vertices, edges and faces in a chance order, each edge and face from any of its ends"""
    r = random.Random(seed)
    p = list(range(w * h))
    r.shuffle(p)
    at = lambda x, y: p[y * w + x]
    co = [None] * (w * h)
    for i, v in enumerate(p):
        co[v] = (i % w, i // w, 0)
    if faces:
        all = [[at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)] for y in range(h - 1) for x in range(w - 1)]
    else:
        all = [[at(x, y), at(x + 1, y)] for y in range(h) for x in range(w - 1)] + [[at(x, y), at(x, y + 1)] for y in range(h - 1) for x in range(w)]
    r.shuffle(all)
    all = [q[k:] + q[:k] for q in all for k in [r.randrange(len(q))]]
    return mesh(co, [], all) if faces else mesh(co, all)


def web(seed, n, count):
    """Edges between vertices by chance: with few of them, several islands and loose vertices"""
    r = random.Random(seed)
    pairs = [(a, b) for a in range(n) for b in range(a)]
    return mesh([(r.random(), r.random(), r.random()) for _ in range(n)], [p if r.random() < 0.5 else p[::-1] for p in r.sample(pairs, count)])


given = lambda n: n("NodeGroupInput")
math = lambda n, op, a, b=0.0: n("ShaderNodeMath", {0: a, 1: b}, operation=op)
first = lambda n, k=1: n("FunctionNodeCompare", {"A": n("InputIndex"), "B": k}, data_type="INT", operation="LESS_THAN")
paths = lambda n, end, cost=1.0: outs(n("InputShortestEdgePaths", {"End Vertex": end, "Edge Cost": cost}))
whole = lambda n, a, b, seed=5: rand(n, a, b, seed, "INT")

COSTS = {
    "one": lambda n: 1.0,
    "whole": lambda n: whole(n, 1, 3),
    "zero": lambda n: whole(n, 0, 1),
    "all_zero": lambda n: 0.0,
    "negative": lambda n: whole(n, -2, 2),
    "all_negative": lambda n: -1.0,
    "tenths": lambda n: math(n, "MULTIPLY", whole(n, 1, 3), 0.1),
    "chance": lambda n: rand(n, 0, 1, 6, "FLOAT"),
    "wide": lambda n: math(n, "POWER", 10.0, whole(n, -6, 6)),
    "far": lambda n: math(n, "MULTIPLY", whole(n, 0, 2), 3e38),
    "endless": lambda n: math(n, "MULTIPLY", math(n, "MULTIPLY", whole(n, 0, 1), 3e38), 10.0),
    "number": lambda n: n("InputIndex"),
    "flag": lambda n: some(n, 7),
    "length": lambda n: n("ShaderNodeVectorMath", {0: n("InputMeshEdgeVertices").outputs[2], 1: n("InputMeshEdgeVertices").outputs[3]}, operation="DISTANCE").outputs[1],
    "place": lambda n: n("InputPosition"),
    "of_points": lambda n: n("FieldOnDomain", {0: whole(n, 0, 4)}, domain="POINT"),
    "of_faces": lambda n: n("FieldOnDomain", {0: whole(n, 0, 4)}, domain="FACE"),
    "of_corners": lambda n: n("FieldOnDomain", {0: whole(n, 0, 4)}, domain="CORNER"),
}
for name, cost in COSTS.items():
    for seed in range(3):
        case(f"tiles_{name}_{seed}", lambda n: stored(n, given(n), paths(n, first(n, 1 + seed), cost(n))), tiles(seed, faces=seed != 1))
        case(f"web_{name}_{seed}", lambda n: stored(n, given(n), paths(n, first(n, 1 + seed), cost(n))), web(seed, 40, 80 - 25 * seed))
for seed in range(3, 9):
    case(f"tiles_{seed}", lambda n: stored(n, given(n), paths(n, some(n, seed, 0.05))), tiles(seed, 12, 11, seed % 2 == 0))
    case(f"web_{seed}", lambda n: stored(n, given(n), paths(n, some(n, seed, 0.1))), web(seed, 60, 150))

MESHES = {
    "shape": shape,
    "grid": lambda n: n("MeshGrid", {"Vertices X": 9, "Vertices Y": 8}),
    "ball": lambda n: n("MeshIcoSphere", {"Subdivisions": 4}),
    "globe": lambda n: n("MeshUVSphere"),
    "drum": lambda n: n("MeshCylinder", {"Vertices": 7, "Side Segments": 4}),
    "ring": lambda n: n("MeshCircle", {"Vertices": 8}),
    "bricks": lambda n: n("MeshCube", {"Vertices X": 4, "Vertices Y": 5, "Vertices Z": 3}),
    "points": lambda n: n("PointsToVertices", {0: n("Points", {"Count": 3})}),
}
for name, make in MESHES.items():
    case(f"{name}_first", lambda n: stored(n, make(n), paths(n, first(n))))
    case(f"{name}_some", lambda n: stored(n, make(n), paths(n, some(n, 3, 0.2), whole(n, 0, 3))))
    case(f"{name}_none", lambda n: stored(n, make(n), paths(n, False)))
    case(f"{name}_all", lambda n: stored(n, make(n), paths(n, True)))
    for d in DOMAINS:
        case(f"{name}_on_{d}", lambda n: stored(n, make(n), paths(n, first(n, 2), whole(n, 0, 3)), d))
case("alone", lambda n: stored(n, shape(n), outs(n("InputShortestEdgePaths"))))
case("one_vertex", lambda n: stored(n, n("MeshLine", {"Count": 1}), paths(n, True)))
# Ends chosen by what other domains have, and by a number
case("ends_of_faces", lambda n: stored(n, shape(n), paths(n, n("FieldOnDomain", {0: some(n, 4, 0.2)}, data_type="BOOLEAN", domain="FACE"))))
case("ends_number", lambda n: stored(n, shape(n), paths(n, n("InputPosition"))))
# Used where there is no mesh to search
case("cloud", lambda n: stored(n, n("Points", {"Count": 4}), paths(n, first(n))))
case("curve", lambda n: stored(n, n("CurvePrimitiveCircle", {"Resolution": 5}), paths(n, first(n))))
case("curve_whole", lambda n: stored(n, n("CurvePrimitiveCircle", {"Resolution": 5}), paths(n, first(n)), "CURVE"))
case("instances", lambda n: stored(n, n("InstanceOnPoints", {0: n("Points", {"Count": 4}), "Instance": n("MeshCube")}), paths(n, first(n)), "INSTANCE"))
case("nowhere", lambda n: n("SetPosition", {0: n("MeshCube"), "Offset": n("SampleIndex", {0: shape(n), 1: paths(n, some(n, 3, 0.2))["Total Cost"], "Index": 5})}))
case("number", lambda n: n("Points", {"Count": paths(n, True)["Next Vertex Index"]}))
case("faces_by_cost", lambda n: n("DeleteGeometry", {0: n("MeshGrid", {"Vertices X": 9, "Vertices Y": 8}), "Selection": math(n, "GREATER_THAN", paths(n, first(n), whole(n, 0, 3))["Total Cost"], 5)}, domain="FACE"))
