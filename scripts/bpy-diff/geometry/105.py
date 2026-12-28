# Edge Paths to Selection: ways of every kind through a mesh, and their edges read on every domain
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
along = lambda n, start=True, after=-1: n("EdgePathsToSelection", {"Start Vertices": start, "Next Vertex Index": after})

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
                def on_all(n):
                    m = make(n)
                    for d in DOMAINS:
                        m = stored(n, m, {"on_" + d: along(n, start(n), after(n))}, d)
                    return m
                case(f"{name} {way} {which}", on_all)
for seed in range(6):
    case(f"web {seed}", lambda n: stored(n, n("NodeGroupInput"), {"s": along(n, some(n, seed, 0.3), ways(n, 1 + seed))}, "EDGE"), web(seed, 40, 90 - 12 * seed))
    case(f"web {seed} chance", lambda n: stored(n, n("NodeGroupInput"), {"s": along(n, some(n, seed, 0.3), rand(n, -1, 41, seed, "INT"))}, "EDGE"), web(seed, 40, 300))
case("alone", lambda n: stored(n, shape(n), {"s": n("EdgePathsToSelection")}, "EDGE"))
case("many", lambda n: stored(n, n("MeshGrid", {"Vertices X": 60, "Vertices Y": 50}), {"s": along(n, some(n, 3, 0.1), ways(n))}, "EDGE"))
case("taken out", lambda n: n("DeleteGeometry", {0: shape(n), "Selection": along(n, some(n, 3, 0.4), ways(n))}, domain="EDGE"))
case("to a curve", lambda n: n("MeshToCurve", {0: grid(n), "Selection": along(n, some(n, 3, 0.4), ways(n))}))
case("counted", lambda n: stored(n, n("Points"), outs(n("AttributeStatistic", {0: grid(n), "Attribute": along(n, some(n, 3, 0.4), ways(n))}, domain="EDGE"))))

# Used where there is no mesh to walk
case("cloud", lambda n: stored(n, n("Points", {"Count": 4}), {"s": along(n, True, math(n, "ADD", index(n), 1))}))
case("curve", lambda n: stored(n, n("CurvePrimitiveCircle", {"Resolution": 5}), {"s": along(n, True, math(n, "ADD", index(n), 1))}))
case("instances", lambda n: stored(n, n("InstanceOnPoints", {0: n("Points", {"Count": 4}), "Instance": n("MeshCube")}), {"s": along(n, True, math(n, "ADD", index(n), 1))}, "INSTANCE"))
case("nowhere", lambda n: n("Points", {"Count": n("FunctionNodeBooleanMath", {0: along(n)}, operation="NOT")}))
