# Whether Blender keeps an attribute as one value for the whole part, which new elements have too, or as one for each element.
# Colors stored as bytes, over the whole range. Triangles of regular faces, where only the rounding decides between two ways
from math import cos, sin, tau

import bpy
from mathutils import Euler, Vector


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


TYPES = ["FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "QUATERNION", "FLOAT4X4", "FLOAT2", "BYTE_COLOR", "INT8"]
DOMAINS = ["POINT", "EDGE", "FACE", "CORNER"]


def rand(n, a, b, seed=0, kind="FLOAT_VECTOR"):
    return n("FunctionNodeRandomValue", {"Min": a, "Max": b, "Seed": seed}, data_type=kind).outputs[0]


def value(n, kind, seed):
    """Values of a type, by chance: a rotation's may be opposite, a matrix mirrors, shears and scales unevenly"""
    one = lambda k: rand(n, -1, 1, seed * 20 + k, "FLOAT")
    if kind == "BOOLEAN":
        return n("FunctionNodeRandomValue", {"Probability": 0.5, "Seed": seed}, data_type="BOOLEAN")
    if kind in ("INT", "INT8"):
        return rand(n, -90, 90, seed, "INT")
    if kind == "QUATERNION":
        return n("FunctionNodeQuaternionToRotation", {k: one(k) for k in range(4)})
    if kind == "FLOAT4X4":
        return n("FunctionNodeCombineMatrix", {k: one(k) for k in range(16)})
    if "COLOR" in kind:
        part = lambda k: n("ShaderNodeMath", {0: rand(n, 0, 16, seed * 20 + k, "INT"), 1: 16}, operation="DIVIDE")
        return n("FunctionNodeCombineColor", {k: part(k) for k in range(4)})
    return one(0) if kind == "FLOAT" else rand(n, (-1, -1, -1), (1, 1, 1), seed)


def put(n, m, name, kind, domain, v):
    return n("StoreNamedAttribute", {0: m, "Name": name, "Value": v}, data_type=kind, domain=domain)


def laden(n, m):
    """A mesh with values of every type on every domain, no two alike"""
    for i, d in enumerate(DOMAINS):
        for j, t in enumerate(TYPES):
            m = put(n, m, f"{t}_{d}", t, d, value(n, t, i * 10 + j))
    return m


def alike(n, m):
    """The same with one value of each for all"""
    whole = {"FLOAT": 0.7, "INT": 7, "BOOLEAN": True, "FLOAT_VECTOR": (1, 2, 3), "FLOAT_COLOR": (0.1, 0.2, 0.3, 0.4), "QUATERNION": (0.3, 0.6, 0.9), "FLOAT2": (0.4, 0.5, 0), "BYTE_COLOR": (0.2, 0.4, 0.6, 0.8), "INT8": 5}
    for d in DOMAINS:
        for t in TYPES:
            m = put(n, m, f"{t}_{d}", t, d, whole[t] if t in whole else n("FunctionNodeCombineMatrix", {k: 0.1 * k + (k % 5 == 0) for k in range(16)}))
    return m


def some(n, seed, p=0.6):
    return n("FunctionNodeRandomValue", {"Probability": p, "Seed": seed}, data_type="BOOLEAN")


READ = {"BYTE_COLOR": "FLOAT_COLOR", "INT8": "INT", "FLOAT2": "FLOAT_VECTOR"}


def crossed(n, m, d):
    """The same with what the other domains have read on this one"""
    for e in DOMAINS:
        for t in TYPES if e != d else []:
            kind = READ.get(t, t)
            m = put(n, m, f"to_{t}_{e}", kind, d, n("InputNamedAttribute", {"Name": f"{t}_{e}"}, data_type=kind).outputs[0])
    return m


CHANGES = {
    "vertices": lambda n, m: n("ExtrudeMesh", {0: m, "Offset Scale": 0.3}, mode="VERTICES"),
    "edges": lambda n, m: n("ExtrudeMesh", {0: m, "Offset": (0.1, 0.2, 1), "Offset Scale": 0.3}, mode="EDGES"),
    "faces": lambda n, m: n("ExtrudeMesh", {0: m, "Offset Scale": 0.3}, mode="FACES"),
    "divided": lambda n, m: n("SubdivideMesh", {0: m, "Level": 2}),
    "triangles": lambda n, m: n("Triangulate", {0: m}),
    "smooth": lambda n, m: n("SubdivisionSurface", {0: m, "Level": 1}),
}


def changes(name, make):
    """What each node makes of a mesh"""
    for k, change in CHANGES.items():
        case(f"{name}_{k}", lambda n: change(n, make(n)))


def less(n, k):
    return n("FunctionNodeCompare", {0: n("InputIndex"), 1: k}, data_type="INT", operation="LESS_THAN")


def join(n, *parts):
    return n("JoinGeometry", {0: list(parts)})


def material(name):
    return bpy.data.materials.get(name) or bpy.data.materials.new(name)


quad = lambda n: n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2})
line = lambda n, k=3: n("Transform", {0: n("MeshLine", {"Count": k}), "Translation": (3, 0, 0)})
# A field stored on one element is still a value for each
changes("one_face", lambda n: laden(n, quad(n)))
changes("one_edge", lambda n: laden(n, line(n, 2)))
# Flat faces and edges without any: a value for each, though all are the same. Not so where the edges had flat faces before
changes("joined", lambda n: join(n, n("MeshCube"), line(n)))
changes("cut", lambda n: n("DeleteGeometry", {0: n("MeshGrid", {"Vertices X": 4, "Vertices Y": 4}), "Selection": less(n, 3)}, domain="FACE", mode="ONLY_FACE"))
changes("joined_cut", lambda n: n("DeleteGeometry", {0: join(n, n("MeshGrid", {"Vertices X": 4, "Vertices Y": 4}), line(n)), "Selection": less(n, 3)}, domain="FACE", mode="ONLY_FACE"))
changes("joined_alike", lambda n: join(n, alike(n, quad(n)), alike(n, n("MeshCube"))))
changes("joined_lacking", lambda n: join(n, alike(n, n("MeshCube")), line(n)))
changes("joined_domains", lambda n: join(n, put(n, quad(n), "a", "FLOAT", "FACE", 0.5), put(n, line(n), "a", "FLOAT", "POINT", 0.5)))
changes("made_real", lambda n: n("RealizeInstances", {0: put(n, n("InstanceOnPoints", {0: line(n, 2), "Instance": join(n, alike(n, quad(n)), alike(n, line(n)))}), "v", "FLOAT", "INSTANCE", 0.4)}))
# Set for all at once it is one value again
changes("flat_again", lambda n: n("SetShadeSmooth", {0: join(n, n("MeshCube"), line(n)), "Shade Smooth": False}))
changes("flat_some", lambda n: n("SetShadeSmooth", {0: join(n, n("MeshCube"), line(n)), "Shade Smooth": False, "Selection": less(n, 99)}))
changes("sharp", lambda n: n("SetShadeSmooth", {0: join(n, quad(n), line(n)), "Shade Smooth": False}, domain="EDGE"))
changes("material", lambda n: n("SetMaterial", {0: n("SetMaterial", {0: join(n, quad(n), line(n)), "Material": material("A")}), "Material": material("B")}))
changes("material_some", lambda n: n("SetMaterial", {0: n("SetMaterial", {0: join(n, quad(n), line(n)), "Material": material("A")}), "Material": material("B"), "Selection": less(n, 99)}))
changes("index", lambda n: n("SetMaterialIndex", {0: join(n, quad(n), line(n)), "Material Index": 2}))
# Values worked out from single ones alone are single
changes("worked_out", lambda n: put(n, put(n, join(n, quad(n), line(n)), "a", "FLOAT", "EDGE", n("ShaderNodeMath", {0: 1.5, 1: n("ShaderNodeMath", {0: 0.5, 1: 0.25})})), "b", "FLOAT", "EDGE", n("ShaderNodeMath", {0: n("ShaderNodeMath", {0: n("InputIndex"), 1: 0.0}, operation="MULTIPLY"), 1: 0.5})))
for d in DOMAINS:
    case("read_on_" + d, lambda n: crossed(n, alike(n, join(n, quad(n), line(n))), d))


case("read_closed", lambda n: crossed(n, alike(n, n("MeshCube")), "POINT"))
changes("joined_loose", lambda n: join(n, put(n, join(n, quad(n), line(n)), "a", "FLOAT", "FACE", 0.5), put(n, quad(n), "a", "FLOAT", "POINT", 0.5)))
for d in ("POINT", "EDGE", "FACE"):
    case("copied_" + d, lambda n: n("DuplicateElements", {0: alike(n, join(n, quad(n), line(n))), "Amount": 2}, domain=d))


def pinched(n, m):
    """A face with six corners of which two come together: it falls into two"""
    there = n("FunctionNodeCompare", {0: n("InputIndex"), 1: 3}, data_type="INT", operation="EQUAL")
    return n("MergeByDistance", {0: n("SetPosition", {0: m, "Position": (1, 0, 0), "Selection": there}), "Distance": 0.001})


six = lambda n: n("MeshCircle", {"Vertices": 6}, fill_type="NGON")
case("pinched", lambda n: pinched(n, six(n)))
case("pinched_laden", lambda n: pinched(n, laden(n, six(n))))
case("pinched_alike", lambda n: pinched(n, alike(n, six(n))))
case("pinched_joined", lambda n: pinched(n, join(n, six(n), line(n))))
case("points_merged", lambda n: n("MergeByDistance", {0: put(n, put(n, n("Points", {"Count": 4}), "m", "FLOAT4X4", "POINT", n("FunctionNodeCombineMatrix", {k: 0.1 * k + (k % 5 == 0) for k in range(16)})), "q", "QUATERNION", "POINT", (0.3, 0.6, 4))}))


def written():
    """A mesh of a script: a value for each element, though all are the same"""
    me = bpy.data.meshes.new("written")
    me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (2, 0, 0), (3, 0, 0)], [(4, 5)], [(0, 1, 2, 3)])
    me.shade_smooth()
    for d in DOMAINS:
        for t, key, v in [("FLOAT", "value", (0.7,)), ("INT", "value", (7,)), ("BOOLEAN", "value", (True,)), ("FLOAT_VECTOR", "vector", (1, 2, 3))] + [("FLOAT2", "vector", (0.4, 0.5))] * (d == "CORNER"):
            data = me.attributes.new(f"{t}_{d}", t, d).data
            data.foreach_set(key, list(v) * len(data))
    return me


for k, change in CHANGES.items():
    case("written_" + k, lambda n: change(n, n("NodeGroupInput")), written())
case("bytes_stored", lambda n: put(n, n("MeshLine", {"Count": 3000}), "bytes", "BYTE_COLOR", "POINT", n("FunctionNodeCombineColor", {k: rand(n, -0.01, 1.01, k, "FLOAT") for k in range(4)})))


def outlines():
    """Regular faces of several sizes, flat and tilted, rectangles among them; a grid's outline and one that is folded"""
    me = bpy.data.meshes.new("outlines")
    co, faces = [], []

    def add(points):
        faces.append(range(len(co), len(co) + len(points)))
        co.extend(points)

    for k in range(120):
        c = 4 + k % 9
        r, t, e = (1, 0.5, 0.3, 2.7)[k % 4], 0 if k % 3 else k * 0.7, Euler((k * 0.37, k * 0.91, 0) if k % 2 else (0, 0, 0))
        add([e.to_matrix() @ Vector((k * 6 + r * cos(t + tau * i / c), r * sin(t + tau * i / c), 0)) for i in range(c)])
    add([(x, 9, 0) for x in range(4)] + [(4, 9 + y, 0) for y in range(2)] + [(x, 11, 0) for x in range(4, 0, -1)] + [(0, 11 - y, 0) for y in range(2)])
    add([(0.273, 1.286, 9), (0.39, 1.24, 9), (0.182, 0.491, 9), (-0.135, 1.288, 9), (0.796, -1.002, 9), (0.592, -1.034, 9), (0.54, -0.429, 9), (0.916, -0.149, 9)])
    me.from_pydata(co, [], faces)
    return me


for k in ("Beauty", "Clip"):
    case("cut_" + k.lower(), lambda n: n("Triangulate", {0: n("NodeGroupInput"), "Quad Method": "Beauty", "N-gon Method": k}), outlines())
case("cut_caps", lambda n: n("Triangulate", {0: join(n, *[n("MeshCylinder", {"Vertices": v, "Radius": r}) for v in (5, 6, 7, 8, 32) for r in (1, 0.3)]), "N-gon Method": "Beauty"}))
