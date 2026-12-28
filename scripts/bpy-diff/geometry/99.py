# Dual Mesh: whole meshes and tangled ones, with values of every type on every domain, their borders kept or not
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


def numbered(n, m, domains=DOMAINS):
    """The same with values on every domain that tell what each element is made of"""
    for i, d in enumerate(domains):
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


def mesh(co, edges, faces):
    me = bpy.data.meshes.new("mesh")
    me.from_pydata(co, edges, faces)
    return me


def merged(r, faces, times):
    """Some neighbours made one face, which leaves vertices with two faces: only where they meet in one row of edges"""
    faces = [list(f) for f in faces]
    for _ in range(times):
        f, g = r.sample(range(len(faces)), 2) if len(faces) > 2 else (0, 0)
        a, b = faces[f], faces[g]
        shared = [v for v in a if v in b]
        if len(shared) < 2:
            continue
        for x in (b, b[::-1]):
            for i in range(len(a)):
                p = a[i:] + a[:i]
                if set(p[: len(shared)]) != set(shared):
                    continue
                j = x.index(p[len(shared) - 1])
                q = x[j:] + x[:j]
                if q[: len(shared)] == p[: len(shared)][::-1]:
                    new = p[len(shared) - 1 :] + [p[0]] + q[len(shared) :]
                    if len(new) == len(set(new)) and len(new) > 2:
                        faces = [y for k, y in enumerate(faces) if k not in (f, g)] + [new]
                    break
            else:
                continue
            break
    return faces


def tangle(seed, kind, joins, drop, flips, welds, loose):
    """A mesh with its numbers shuffled, some faces made one, taken away or turned over, and some vertices made one"""
    r = random.Random(seed)
    w, h = 4 + seed % 3, 4 + seed % 2
    wrap = {"grid": (0, 0), "tube": (1, 0), "torus": (1, 1)}[kind]
    nx, ny = w if wrap[0] else w + 1, h if wrap[1] else h + 1
    at = lambda x, y: x % nx + (y % ny) * nx
    faces = [[at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)] for y in range(h) for x in range(w)]
    faces = [t for f in faces for t in ([f[:3], [f[0], f[2], f[3]]] if r.random() < 0.3 else [f])]
    faces = merged(r, faces, joins)
    r.shuffle(faces)
    faces = faces[: max(1, round(len(faces) * (1 - drop)))]
    n = nx * ny
    for _ in range(welds):
        a, b = r.sample(range(n), 2)
        if not any(a in f and b in f for f in faces):
            faces = [[a if v == b else v for v in f] for f in faces]
    seen = set()
    faces = [f for f in faces if not (frozenset(f) in seen or seen.add(frozenset(f)))]
    faces = [f[::-1] if r.random() < flips else f for f in faces]
    faces = [f[k:] + f[:k] for f in faces for k in [r.randrange(len(f))]]
    p = list(range(n + 2))
    r.shuffle(p)
    faces = [[p[v] for v in f] for f in faces]
    wires = [r.sample(range(n + 2), 2) for _ in range(loose)]
    return mesh([(r.random() * 3, r.random() * 3, r.random()) for _ in range(n + 2)], wires, faces)


def afloat(me):
    """Whether a border edge has no end where the faces hang together in one row: Blender then keeps its middle without
    setting the values it has from its face"""
    faces = [list(p.vertices) for p in me.polygons]
    pairs = [[tuple(sorted((f[i - 1], f[i]))) for i in range(len(f))] for f in faces]
    count = {}
    for e in (e for some in pairs for e in some):
        count[e] = count.get(e, 0) + 1

    def row(v):
        rest = [[e for e in some if v in e] for some in pairs]
        rest = [some for some in rest if some]
        if any(count[e] > 2 for some in rest for e in some):
            return False
        have, rest = set(rest[0]), rest[1:]
        while any(have & set(some) for some in rest):
            for some in [some for some in rest if have & set(some)]:
                have |= set(some)
                rest.remove(some)
        return not rest

    return any(k == 1 and not row(e[0]) and not row(e[1]) for e, k in count.items())


dual = lambda n, m, keep: n("DualMesh", {0: m, "Keep Boundaries": keep})

def held_in(n, node, v):
    """A link into the input for a value read"""
    node.id_data.links.new(v, next(s for s in node.inputs if s.name == "Value"))


def show(name, make, me=None, values=numbered, keeps=(False, True)):
    """Both ways, with values on every domain where Blender sets all of them"""
    for keep in keeps:
        case(f"{name} {keep}", lambda n: dual(n, values(n, make(n), DOMAINS if not keep or not me or not afloat(me) else ("POINT", "EDGE", "CORNER")), keep), me)


given = lambda n: n("NodeGroupInput")
flat = [(x % 5 + 0.1 * (x % 3), x // 5, 0.1 * (x % 4)) for x in range(25)]
SMALL = {
    "bowtie": [(0, 1, 2), (0, 3, 4)],
    "three on an edge": [(2, 0, 1), (1, 0, 3), (4, 1, 0)],
    "tips": [(0, 1, 2), (0, 2, 3), (0, 3, 4), (0, 4, 1), (0, 5, 6), (0, 6, 7), (0, 7, 8), (0, 8, 5)],
    "open and closed at a vertex": [(0, 1, 2), (0, 2, 3), (0, 3, 1), (0, 4, 5), (0, 5, 6)],
    "fin": [(0, 1, 3), (1, 2, 3), (2, 0, 3), (0, 2, 1), (0, 3, 4)],
    "two on an edge": [(0, 1, 3), (1, 2, 3), (2, 0, 3), (0, 2, 1), (0, 4, 3), (4, 5, 3), (5, 0, 3), (0, 5, 4)],
    "back to back": [(0, 1, 2), (0, 2, 1)],
    "one side cut": [(0, 1, 2, 3), (0, 2, 1), (0, 3, 2)],
    "row": [(4, 7, 0, 1, 5, 2, 6), (4, 6, 2, 5, 1, 0, 3), (3, 4, 7, 0)],
    "triangle": [(0, 1, 2)],
    "nothing": [],
}
for name, faces in SMALL.items():
    show(name, given, mesh(flat[: max([v for f in faces for v in f] or [3]) + 3], [(0, max([v for f in faces for v in f] or [3]) + 1)], faces))
for i in range(60):
    show(f"tangle {i}", given, tangle(i, ("grid", "tube", "torus")[i % 3], (0, 12, 60, 90)[i % 4], (0, 0.1, 0.4)[i // 4 % 3], (0, 0.4)[i % 2], (0, 0, 3)[i % 5 % 3], i % 3))

MADE = {
    "sheet": lambda n: n("MeshGrid", {"Vertices X": 4, "Vertices Y": 5}),
    "box": lambda n: n("MeshCube", {"Vertices X": 3}),
    "ball": lambda n: n("MeshIcoSphere", {"Subdivisions": 1}),
    "drum": lambda n: n("MeshCylinder", {"Vertices": 7, "Side Segments": 2}),
    "disc": lambda n: n("MeshCircle", {"Vertices": 9}, fill_type="NGON"),
    "fan": lambda n: n("MeshCircle", {"Vertices": 6}, fill_type="TRIANGLE_FAN"),
    "line": lambda n: n("MeshLine", {"Count": 5}),
}
for name, make in MADE.items():
    show(name, make)
    for d in DOMAINS:
        show(f"{name} {d}", make, values=lambda n, m, _: every(n, m, d))
islands = lambda n: n("JoinGeometry", {0: [make(n) for make in MADE.values()] + [n("PointsToVertices", {0: n("Points", {"Count": 3})})]})
show("islands", islands)

# What a mesh has of its own: its marks on edges stay, its faces come out flat and without materials
paint = [bpy.data.materials.new("red"), bpy.data.materials.new("blue")]


def marked(n, m, *_):
    m = n("SetShadeSmooth", {0: m, "Selection": some(n, 60)})
    m = n("SetShadeSmooth", {0: m, "Selection": some(n, 61)}, domain="EDGE")
    m = stored(n, m, {"uv_seam": some(n, 62), "crease_edge": rand(n, 0, 1, 63, "FLOAT")}, "EDGE")
    m = n("StoreNamedAttribute", {0: m, "Name": "UVMap", "Value": rand(n, (0, 0, 0), (1, 1, 1), 64)}, data_type="FLOAT2", domain="CORNER")
    m = n("SetMaterial", {0: m, "Material": paint[0]})
    return n("SetMaterial", {0: m, "Material": paint[1], "Selection": some(n, 65)})


for keep in (False, True):
    case(f"marked {keep}", lambda n: dual(n, marked(n, islands(n)), keep))
    case(f"marked beside a box {keep}", lambda n: n("JoinGeometry", {0: [marked(n, n("MeshCube")), dual(n, marked(n, islands(n)), keep)]}))
    case(f"painted after {keep}", lambda n: n("SetMaterial", {0: dual(n, marked(n, islands(n)), keep), "Material": paint[1]}))
    case(f"smooth after {keep}", lambda n: n("SetShadeSmooth", {0: dual(n, marked(n, islands(n)), keep), "Selection": some(n, 66)}))
    # A wire leaves nothing but the names of what it had
    case(f"wire beside a box and a line {keep}", lambda n: n("JoinGeometry", {0: [n("MeshCube"), n("MeshLine"), dual(n, numbered(n, n("MeshLine")), keep)]}))
    case(f"twice {keep}", lambda n: dual(n, dual(n, numbered(n, islands(n)), keep), keep))
    held = lambda n: n("InstanceOnPoints", {0: n("Points", {"Count": 3, "Position": rand(n, (0, 0, 0), (9, 9, 9))}), "Instance": numbered(n, MADE["sheet"](n))})
    case(f"inside {keep}", lambda n: dual(n, n("JoinGeometry", {0: [held(n), numbered(n, n("MeshCube"))]}), keep))
    case(f"deep inside {keep}", lambda n: dual(n, n("GeometryToInstance", {0: [n("GeometryToInstance", {0: marked(n, MADE["sheet"](n))}), held(n)]}), keep))
    case(f"other parts {keep}", lambda n: dual(n, n("JoinGeometry", {0: [n("Points", {"Count": 3}), n("CurvePrimitiveCircle"), n("MeshCube")]}), keep))
    # A value read before the node is carried under no name
    read = lambda n, d: n("CaptureAttribute", {0: MADE["sheet"](n)}, domain=d)

    def caught(n, d, to):
        c = read(n, d)
        c.capture_items.new("VECTOR", "Value")
        held_in(n, c, rand(n, (0, 0, 0), (1, 1, 1), 70))
        return stored(n, dual(n, c, keep), {"was": next(s for s in c.outputs if s.name == "Value")}, to)

    for d, to in (("POINT", "FACE"), ("FACE", "POINT"), ("EDGE", "EDGE"), ("CORNER", "CORNER"), ("POINT", "POINT")):
        case(f"caught {d} {to} {keep}", lambda n: caught(n, d, to))
case("keep from a field", lambda n: dual(n, MADE["sheet"](n), n("FunctionNodeCompare", {"A": n("InputIndex"), "B": 0}, data_type="INT", operation="EQUAL")))
