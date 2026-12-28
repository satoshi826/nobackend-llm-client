# What the nodes that change a mesh give new elements, for attributes of every type on every domain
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


def shape(n):
    """A closed box, an open bent sheet, a crooked prism with faces of five sides, a cone of triangles, three edges that hang
    together and a point, some faces smooth"""
    sheet = n("MeshGrid", {"Size X": 2, "Size Y": 2, "Vertices X": 4, "Vertices Y": 3})
    sheet = n("SetPosition", {0: sheet, "Offset": rand(n, (0, 0, 1), (0.1, 0.1, 2), 900)})
    line = n("Transform", {0: n("MeshLine", {"Count": 4}), "Translation": (3, 0, 0)})
    dot = n("PointsToVertices", {0: n("Points", {"Count": 1, "Position": (4, 0, 0)})})
    prism = n("SetPosition", {0: n("MeshCylinder", {"Vertices": 5}), "Offset": rand(n, (0, 4, 0), (0.2, 4.2, 0.2), 901)})
    cone = n("Transform", {0: n("MeshCone", {"Vertices": 4}, fill_type="TRIANGLE_FAN"), "Translation": (0, -4, 0)})
    m = n("JoinGeometry", {0: [dot, line, cone, prism, sheet, n("MeshCube", {"Size": (1, 2, 1.5)})]})
    return n("SetShadeSmooth", {0: m, "Selection": some(n, 902)})


def extrude(n, m, mode, one, part):
    return n("ExtrudeMesh", {0: m, "Offset Scale": 0.3, **({"Individual": one} if mode == "FACES" else {}), **({"Selection": some(n, 700)} if part else {})}, mode=mode)


for name, fill in {"laden": laden, "alike": alike}.items():
    for part in (False, True):
        for mode, one in (("VERTICES", True), ("EDGES", True), ("FACES", True), ("FACES", False)):
            case(f"extrude_{name}_{mode}_{one}_{part}", lambda n: extrude(n, fill(n, shape(n)), mode, one, part))
        case(f"triangulate_{name}_{part}", lambda n: n("Triangulate", {0: fill(n, shape(n)), **({"Selection": some(n, 701)} if part else {})}))
    for level in (1, 2, 3):
        case(f"subdivide_{name}_{level}", lambda n: n("SubdivideMesh", {0: fill(n, shape(n)), "Level": level}))


READ = {"BYTE_COLOR": "FLOAT_COLOR", "INT8": "INT", "FLOAT2": "FLOAT_VECTOR"}


def crossed(n, m, d):
    """The same with what the other domains have read on this one"""
    for e in DOMAINS:
        for t in TYPES if e != d else []:
            kind = READ.get(t, t)
            m = put(n, m, f"to_{t}_{e}", kind, d, n("InputNamedAttribute", {"Name": f"{t}_{e}"}, data_type=kind).outputs[0])
    return m


for d in DOMAINS:
    case("read_on_" + d, lambda n: crossed(n, laden(n, shape(n)), d))
# What one node mixed goes on into the next, where the sign of a rotation counts
case("twice", lambda n: n("ExtrudeMesh", {0: n("SubdivideMesh", {0: n("SubdivideMesh", {0: laden(n, shape(n)), "Level": 1}), "Level": 1}), "Offset Scale": 0.1}, mode="VERTICES"))
case("extruded_first", lambda n: n("SubdivideMesh", {0: n("ExtrudeMesh", {0: laden(n, shape(n)), "Offset Scale": 0.1}, mode="EDGES"), "Level": 2}))
case("merged", lambda n: n("MergeByDistance", {0: laden(n, shape(n)), "Distance": 1.05}))
case("smoothed", lambda n: n("SubdivisionSurface", {0: laden(n, shape(n)), "Level": 2, "UV Smooth": "None"}))


def fans(n, kind, d):
    """Fans or n-gons of 3 to 40 corners, each of one color: the mean of equal bytes may come out one lower"""
    m = n("JoinGeometry", {0: [n("MeshCircle", {"Vertices": k}, fill_type=kind) for k in range(3, 41)]})
    island = n("InputMeshIsland").outputs[0]
    part = lambda k: n("ShaderNodeMath", {0: n("FunctionNodeRandomValue", {"Min": 0, "Max": 16, "ID": island, "Seed": k}, data_type="INT"), 1: 16}, operation="DIVIDE")
    return put(n, m, "bytes", "BYTE_COLOR", d, n("FunctionNodeCombineColor", {k: part(k) for k in range(4)}))


case("bytes_extruded", lambda n: n("ExtrudeMesh", {0: fans(n, "TRIANGLE_FAN", "EDGE")}, mode="VERTICES"))
case("bytes_divided", lambda n: n("SubdivideMesh", {0: fans(n, "NGON", "CORNER"), "Level": 1}))
case("bytes_read", lambda n: put(n, fans(n, "NGON", "CORNER"), "read", "FLOAT_COLOR", "FACE", n("InputNamedAttribute", {"Name": "bytes"}, data_type="FLOAT_COLOR").outputs[0]))
