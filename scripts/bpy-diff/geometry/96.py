# Merge by Distance of whatever falls together, links between types with no way from one to the other, and lists where a field
# is read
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


DOMAINS = ("POINT", "EDGE", "FACE", "CORNER")
turned = lambda n, v: n("FunctionNodeEulerToRotation", {0: v})


def numbered(n, m):
    """The same with values on every domain that tell what each element is made of"""
    for i, d in enumerate(DOMAINS):
        m = stored(n, m, {"v_" + d: rand(n, (0, 0, 0), (1, 1, 1), i), "n_" + d: n("InputIndex"), "b_" + d: some(n, i + 10, 0.5)}, d)
    return m


def every(n, c, d="POINT"):
    """The same with values of every type"""
    size = n("FunctionNodeCombineTransform", {"Scale": (1, 2, 3), "Rotation": turned(n, rand(n, (0, 0, 0), (3, 3, 3), 33))})
    moved = n("FunctionNodeCombineTransform", {"Translation": n("InputPosition"), "Rotation": turned(n, rand(n, (0, 0, 0), (3, 3, 3), 8)), "Scale": rand(n, (-1, 0.5, 0.5), (2, 2, 2), 31)})
    red = n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, 8, "FLOAT"), "Alpha": rand(n, 0, 1, 9, "FLOAT")})
    c = stored(n, c, {"i": rand(n, -9, 9, 2, "INT"), "b": some(n, 3), "v": rand(n, (0, 0, 0), (1, 1, 1), 5), "f": rand(n, 0, 1, 6, "FLOAT"), "r": turned(n, rand(n, (0, 0, 0), (3, 3, 3), 7)), "m": moved, "s": n("FunctionNodeMatrixMultiply", {0: moved, 1: size}), "c": red}, d)
    for name, kind, v in (("bytes", "BYTE_COLOR", red), ("small", "INT8", rand(n, -9, 9, 2, "INT")), ("two", "FLOAT2", rand(n, (0, 0, 0), (1, 1, 1), 9))):
        c = n("StoreNamedAttribute", {0: c, "Name": name, "Value": v}, data_type=kind, domain=d)
    return n("SetID", {0: c, "ID": rand(n, 0, 900, 20, "INT")})


merge = lambda n, m, d, mode="All", sel=True: n("MergeByDistance", {0: m, "Distance": d, "Mode": mode, "Selection": sel})


def mesh(co, edges, faces):
    me = bpy.data.meshes.new("mesh")
    me.from_pydata(co, edges, faces)
    return me


def heap(seed, faces, places, edges=2, together=0.4):
    """Faces and edges on a few places, most with vertices of their own, some with a place several times"""
    r = random.Random(seed)
    spots = [(i % 3 + 0.1 * r.random(), i // 3 + 0.1 * r.random(), 0.2 * r.random()) for i in range(places)]
    co, polys, loose = [], [], []
    for _ in range(faces):
        own = []
        k = r.randint(3, 6)
        while len(own) < k:
            v = r.randrange(len(co)) if co and r.random() < together else len(co)
            if v in own:
                continue
            if v == len(co):
                co.append(r.choice(spots))
            own.append(v)
        polys.append(own)
    for _ in range(edges):
        loose.append((len(co), len(co) + 1))
        co += [r.choice(spots), r.choice(spots)]
    return mesh(co, loose, polys)


def words(k, count):
    """Ways in which the corners of a face can come back to the same places: all of them, or so many by chance"""
    r = random.Random(k)
    out = [[0]]
    for _ in range(k - 1):
        out = [w + [x] for w in out for x in range(max(w) + 2)] if not count else out
    for _ in range(count):
        w = [0]
        while len(w) < k:
            w.append(r.randrange(min(max(w) + 2, 7)))
        out.append(w)
    return [w for w in out if len(w) == k]


def pinched(all):
    """A face for each of the ways, apart from each other"""
    co = [(x % 3 + 5 * (i % 60), x // 3 + 5 * (i // 60), 0) for i, w in enumerate(all) for x in w]
    k = len(all[0])
    return mesh(co, [], [range(i * k, i * k + k) for i in range(len(all))])


smooth = lambda n: n("SetShadeSmooth", {0: n("NodeGroupInput")})
for seed in range(12):
    for mode in ("All", "Connected"):
        case(f"heap {seed} {mode}", lambda n: merge(n, numbered(n, smooth(n)), 0.01 if seed % 3 else 1.02, mode, some(n, seed, 0.8) if seed % 2 else True), heap(seed, 3 + seed % 10, 4 + seed % 6))
for k, count in ((4, 0), (5, 0), (6, 0), (9, 300), (13, 300)):
    case(f"pinched {k}", lambda n: merge(n, numbered(n, smooth(n)), 0.01), pinched(words(k, count)))


def folded(n, **same):
    """Two flat faces of six corners whose fourth is at their first, with values that are the same on both"""
    disc = lambda: n("MeshCircle", {"Vertices": 6}, fill_type="NGON")
    m = n("JoinGeometry", {0: [disc(), n("Transform", {0: disc(), "Translation": (5, 0, 0)})]})
    fourth = n("FunctionNodeCompare", {"A": n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 6}, operation="MODULO"), "B": 3}, data_type="INT", operation="EQUAL")
    first = n("FieldAtIndex", {"Value": n("InputPosition"), "Index": n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 3}, operation="SUBTRACT")}, data_type="FLOAT_VECTOR", domain="POINT")
    m = n("SetPosition", {0: m, "Selection": fourth, "Position": first})
    for k, v in same.items():
        m = n("StoreNamedAttribute", {0: m, "Name": k, "Value": v}, data_type=k, domain="FACE")
    return n("SetMaterialIndex", {0: m, "Material Index": 2})


case("folded", lambda n: merge(n, every(n, folded(n), "FACE"), 0.01))
case("folded the same", lambda n: merge(n, folded(n, INT=7, FLOAT=0.5, BOOLEAN=True, FLOAT_VECTOR=(1, 2, 3), FLOAT_COLOR=(0.1, 0.2, 0.3, 0.4), BYTE_COLOR=(0.1, 0.2, 0.3, 0.4)), 0.01))
ball = lambda n, d="POINT": every(n, n("MeshIcoSphere", {"Subdivisions": 2}), d)
cloud = lambda n, k: every(n, n("Points", {"Count": k, "Position": rand(n, (0, 0, 0), (1, 1, 1)), "Radius": rand(n, 0, 1, 1, "FLOAT")}))
for d in DOMAINS[:3]:
    case(f"ball {d}", lambda n: merge(n, ball(n, d), 0.6))
    case(f"ball {d} connected", lambda n: merge(n, ball(n, d), 0.6, "Connected", some(n, 41)))
for d in (9.0, 0.0, -1.0):
    case(f"ball {d}", lambda n: merge(n, ball(n), d))
    case(f"ball {d} connected", lambda n: merge(n, ball(n), d, "Connected"))
    case(f"cloud {d}", lambda n: merge(n, cloud(n, 9), d))
case("cloud", lambda n: merge(n, cloud(n, 20), 0.35))
case("cloud some", lambda n: merge(n, cloud(n, 20), 0.35, sel=some(n, 40)))

# A link between two types with no way from one to the other is as if it were not there: the input has its own value
VARY = {
    "FLOAT": lambda n: rand(n, -2, 2, 1, "FLOAT"),
    "INT": lambda n: rand(n, -2, 2, 2, "INT"),
    "BOOLEAN": lambda n: some(n, 3).outputs[0],
    "FLOAT_VECTOR": lambda n: rand(n, (-2, -2, -2), (2, 2, 2), 4),
    "FLOAT_COLOR": lambda n: n("FunctionNodeCombineColor", {"Red": rand(n, 0, 1, 5, "FLOAT"), "Green": rand(n, 0, 1, 6, "FLOAT"), "Alpha": 0.3}).outputs[0],
    "QUATERNION": lambda n: turned(n, rand(n, (-2, -2, -2), (2, 2, 2), 7)).outputs[0],
    "FLOAT4X4": lambda n: n("FunctionNodeCombineTransform", {"Translation": rand(n, (-2, -2, -2), (2, 2, 2), 8), "Rotation": turned(n, rand(n, (-2, -2, -2), (2, 2, 2), 9)), "Scale": (1, 2, 3)}).outputs[0],
}
OWN = {"FLOAT": 5.5, "INT": 7, "BOOLEAN": True, "FLOAT_VECTOR": (1, 2, 3), "FLOAT_COLOR": (0.1, 0.2, 0.3, 0.4), "QUATERNION": (0.1, 0.2, 0.3), "INT8": 7, "BYTE_COLOR": (0.1, 0.2, 0.3, 0.4), "FLOAT2": (1, 2, 3)}
grid = lambda n: n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3})


def held(n, node, name, v, own=None):
    """A link into an input that has a value of its own"""
    s = next(s for s in node.inputs if s.enabled and s.name == name)
    if own is not None:
        s.default_value = own
    node.id_data.links.new(v, s)
    return node


for b in VARY:
    for a in VARY:
        case(f"{a} to {b}", lambda n: held(n, n("StoreNamedAttribute", {0: grid(n), "Name": "a"}, data_type=b), "Value", VARY[a](n), OWN.get(b)))
        # What an attribute had stays where another type is stored over it
        case(f"{b} over {a}", lambda n: n("StoreNamedAttribute", {0: n("StoreNamedAttribute", {0: grid(n), "Name": "a", "Value": VARY[a](n)}, data_type=a), "Name": "a", "Value": VARY[b](n), "Selection": some(n, 50)}, data_type=b))
for a in ("FLOAT", "QUATERNION", "FLOAT4X4"):
    case(f"{a} count", lambda n: held(n, n("MeshLine"), "Count", n("FieldAtIndex", {"Value": VARY[a](n)}, data_type=a).outputs[0], 4))
    case(f"{a} position", lambda n: held(n, n("SetPosition", {0: grid(n)}), "Position", VARY[a](n)))
    case(f"{a} offset", lambda n: held(n, n("SetPosition", {0: grid(n)}), "Offset", VARY[a](n), (1, 2, 3)))
    case(f"{a} id", lambda n: held(n, n("SetID", {0: grid(n)}), "ID", VARY[a](n)))
one = lambda n: n("FunctionNodeCombineTransform", {"Rotation": turned(n, (1, 2, 3)), "Scale": (1, 2, 3)}).outputs[0]
case("matrix as a turn", lambda n: held(n, n("Transform", {0: grid(n)}), "Rotation", one(n), (0.1, 0.2, 0.3)))
case("matrix as a move", lambda n: held(n, n("Transform", {0: grid(n)}), "Translation", one(n), (1, 2, 3)))
case("geometry as a number", lambda n: held(n, n("StoreNamedAttribute", {0: grid(n), "Name": "a"}, data_type="FLOAT"), "Value", grid(n).outputs[0], 5.5))

# A list where a field is read: zeros, and floats where they are stored
TYPES = {"FLOAT": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "FLOAT_VECTOR": "VECTOR", "FLOAT_COLOR": "RGBA", "QUATERNION": "ROTATION", "FLOAT4X4": "MATRIX"}


def listed(n, kind):
    f = n("GeometryNodeFieldToList", {"Count": 9})
    f.list_items.clear()
    f.list_items.new(TYPES[kind], "L")
    f.id_data.links.new(VARY[kind](n), next(s for s in f.inputs if s.name == "L"))
    return f.outputs[0]


def captured(n, kind):
    c = n("CaptureAttribute", {0: grid(n)})
    c.capture_items.new(TYPES[kind], "Value")
    held(n, c, "Value", listed(n, kind), OWN.get(kind))
    return n("StoreNamedAttribute", {0: c, "Name": "a", "Value": next(s for s in c.outputs if s.name == "Value")}, data_type=kind)


for b in (*TYPES, "INT8", "BYTE_COLOR", "FLOAT2"):
    case(f"list to {b}", lambda n: held(n, n("StoreNamedAttribute", {0: grid(n), "Name": "a"}, data_type=b, domain="FACE"), "Value", listed(n, "FLOAT_VECTOR"), OWN.get(b)))
    case(f"list to {b} over", lambda n: held(n, n("StoreNamedAttribute", {0: n("StoreNamedAttribute", {0: grid(n), "Name": "a", "Value": n("InputIndex")}, data_type="INT"), "Name": "a", "Selection": some(n, 50)}, data_type=b), "Value", listed(n, "FLOAT_VECTOR"), OWN.get(b)))
for a in TYPES:
    case(f"list of {a}", lambda n: held(n, n("StoreNamedAttribute", {0: grid(n), "Name": "a"}, data_type=a), "Value", listed(n, a), OWN.get(a)))
    case(f"list of {a} captured", lambda n: captured(n, a))
case("list position", lambda n: held(n, n("SetPosition", {0: grid(n)}), "Position", listed(n, "FLOAT_VECTOR")))
case("list offset", lambda n: held(n, n("SetPosition", {0: grid(n)}), "Offset", listed(n, "FLOAT_VECTOR"), (1, 2, 3)))
case("list selection", lambda n: held(n, n("DeleteGeometry", {0: grid(n)}), "Selection", listed(n, "BOOLEAN"), True))
