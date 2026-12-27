# Meshes cut by and joined with others, by what does not hang on the order of their elements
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
def measured(n, m, rough=False, more=()):
    """Numbers that say what a mesh is whatever the order of its elements, kept on a point: Blender's order here cannot be told. rough: no more than its vertices and its area, where faces that lie in a plane but for rounding are cut in other ways"""
    size = n("AttributeDomainSize", {0: m}, component="MESH")
    p = stored(n, n("Points", {"Count": 1}), {"verts": size.outputs["Point Count"], "edges": size.outputs["Edge Count"], "faces": size.outputs["Face Count"], "corners": size.outputs["Face Corner Count"]})
    sums = stored(n, n("Points", {"Count": 1}), {"verts": size.outputs["Point Count"]})
    position, turned = n("InputPosition"), n("InputNormal")
    squared = n("ShaderNodeVectorMath", {0: position, 1: position}, operation="MULTIPLY")
    leaned = n("ShaderNodeVectorMath", {0: n("ShaderNodeVectorMath", {0: turned, "Scale": n("InputMeshFaceArea")}, operation="SCALE"), 1: (0.3, 0.5, 0.7)}, operation="ADD")
    for name, domain, kind, value in (("place", "POINT", "FLOAT_VECTOR", position), ("square", "POINT", "FLOAT_VECTOR", squared), ("middle", "FACE", "FLOAT_VECTOR", squared), ("lean", "FACE", "FLOAT_VECTOR", n("ShaderNodeVectorMath", {0: leaned, 1: leaned}, operation="MULTIPLY")), ("area", "FACE", "FLOAT", n("InputMeshFaceArea")), ("half", "EDGE", "FLOAT_VECTOR", squared), *more):
        s = n("AttributeStatistic", {0: m, "Attribute": value}, data_type=kind, domain=domain)
        p = stored(n, p, {f"{name}_{o}": next(x for x in s.outputs if x.enabled and x.name == o) for o in ("Sum", "Min", "Max")})
        if rough and name in ("place", "area"):
            sums = stored(n, sums, {f"{name}_Sum": next(x for x in s.outputs if x.enabled and x.name == "Sum")})
    return sums if rough else p


moved = lambda n, m, by=(0.4, 0.3, 0.2), turn=(0, 0, 0): n("Transform", {0: m, "Translation": by, "Rotation": turn})
mat = lambda name: bpy.data.materials.get(name) or bpy.data.materials.new(name)
SOLVERS = ("FLOAT", "EXACT", "MANIFOLD")
WAYS = ("DIFFERENCE", "UNION", "INTERSECT")


def own(n, m, k):
    """With values that differ from those of the other meshes"""
    m = laden(n, m)
    for d in DOMAINS:
        m = stored(n, m, {"n_" + d: n("ShaderNodeMath", {0: n("InputIndex"), 1: 100.0 * k}, operation="ADD")}, d)
    return m


def cut(n, how, solver, *ms, plain=False, rough=False):
    r = n("MeshBoolean", {"Mesh 1": ms[0], "Mesh 2": list(reversed(ms[1:]))} if how == "DIFFERENCE" else {"Mesh 2": list(reversed(ms))}, operation=how, solver=solver)
    named = lambda name: n("InputNamedAttribute", {"Name": name}, data_type="FLOAT_VECTOR")
    more = [(p + d, d, "FLOAT_VECTOR", named(p + "_" + d)) for d in DOMAINS for p in ("v", "n")] + [("uv", "CORNER", "FLOAT_VECTOR", named("uv")), ("mat", "FACE", "FLOAT", n("InputMaterialIndex"))]
    if r.outputs[1].enabled:
        more.append(("edge", "EDGE", "FLOAT", r.outputs[1]))
    return measured(n, r, rough, () if plain or rough else more)


cube = lambda n: n("MeshCube")
ball = lambda n: n("MeshIcoSphere", {"Subdivisions": 2})
long = lambda n: n("MeshCube", {"Vertices X": 3})
pin = lambda n: n("MeshCylinder", {"Vertices": 7, "Radius": 0.2, "Depth": 3})
coat = lambda n, m, name, x=0: moved(n, n("SetMaterial", {0: m, "Material": mat(name)}), (x, 0, 0))
join = lambda n, *ms: n("JoinGeometry", {0: list(ms)})
index = lambda n, m, i: n("SetMaterialIndex", {0: m, "Material Index": i})
SHAPES = {
    "cubes": lambda n: (own(n, cube(n), 1), own(n, moved(n, cube(n)), 2)),
    "turned": lambda n: (own(n, long(n), 1), own(n, moved(n, cube(n), turn=(0.3, 0.5, 0.7)), 2)),
    "edge": lambda n: (own(n, long(n), 1), own(n, moved(n, pin(n), (0.53, 0.47, 0)), 2)),
    "apart": lambda n: (own(n, cube(n), 1), own(n, moved(n, long(n), (3, 0, 0)), 2)),
    "balls": lambda n: (own(n, ball(n), 1), own(n, moved(n, ball(n), (0.9, 0.3, 0.2)), 2)),
    "three": lambda n: (own(n, long(n), 1), own(n, moved(n, cube(n)), 2), own(n, moved(n, ball(n), (-0.9, -0.8, -0.7)), 3)),
    "three_over": lambda n: (own(n, long(n), 1), own(n, moved(n, cube(n)), 2), own(n, moved(n, cube(n), (0.33, -0.36, 0.27)), 3)),
    "painted": lambda n: (join(n, coat(n, cube(n), "A", 5), coat(n, cube(n), "B", 8), cube(n)), join(n, moved(n, coat(n, cube(n), "B"), (5.3, 0.2, 0.1)), moved(n, cube(n)))),
    "painted_far": lambda n: (index(n, coat(n, cube(n), "A"), 5), index(n, coat(n, moved(n, cube(n)), "B"), 7)),
}
for name, make in SHAPES.items():
    for how in WAYS:
        for solver in SOLVERS:
            # The fast solver mixes what is on a cut face's corners anew at each of several meshes: 5e-4 apart
            case(f"cut_{name}_{how}_{solver}", lambda n: cut(n, how, solver, *make(n), plain=name + how + solver == "three_overINTERSECTFLOAT"))
            if name[:7] == "painted" and solver != "MANIFOLD":
                case(f"slots_{name}_{how}_{solver}", lambda n: n("MeshBoolean", {"Mesh 1": make(n)[0], "Mesh 2": n("Points", {"Count": 3})} if how == "DIFFERENCE" else {"Mesh 2": [n("Points", {"Count": 3}), make(n)[0]]}, operation=how, solver=solver))
many = lambda n: n("InstanceOnPoints", {0: n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2, "Size X": 0.6, "Size Y": 0.5}), "Instance": n("MeshCylinder", {"Vertices": 6, "Radius": 0.1, "Depth": 3})})
for solver in SOLVERS:
    for how in WAYS:
        # Faces with holes, which Blender cuts open in other places
        case(f"holes_{how}_{solver}", lambda n: cut(n, how, solver, cube(n), many(n), rough=True))
        case(f"hole_{how}_{solver}", lambda n: cut(n, how, solver, long(n), moved(n, pin(n), (0.23, 0.05, 0)), rough=True))
    case(f"cut_none_{solver}", lambda n: cut(n, "DIFFERENCE", solver, own(n, cube(n), 1), n("Points", {"Count": 3})))
    case(f"cut_nothing_{solver}", lambda n: cut(n, "DIFFERENCE", solver, n("Points", {"Count": 3}), own(n, cube(n), 1)))
    case(f"cut_alone_{solver}", lambda n: cut(n, "UNION", solver, n("Points", {"Count": 3}), own(n, cube(n), 1)))
    # Every instance is a mesh of its own, and vertices outside the faces go
    case(f"cut_over_{solver}", lambda n: cut(n, "DIFFERENCE", solver, cube(n), stored(n, n("InstanceOnPoints", {0: n("MeshLine", {"Count": 3, "Start Location": (0.3, 0.2, 0.1), "Offset": (0.2, 0.17, 0.3)}), "Instance": own(n, cube(n), 1)}), {"n_POINT": n("InputIndex")}, "INSTANCE")))
    case(f"cut_first_{solver}", lambda n: cut(n, "DIFFERENCE", solver, n("InstanceOnPoints", {0: n("MeshLine", {"Count": 2, "Offset": (0.2, 0.17, 0.3)}), "Instance": cube(n)}), moved(n, cube(n), (-0.6, -0.3, -0.2))))
    case(f"cut_hollow_{solver}", lambda n: cut(n, "DIFFERENCE", solver, join(n, cube(n), n("FlipFaces", {0: n("Transform", {0: cube(n), "Scale": (0.5, 0.5, 0.5)})})), moved(n, cube(n)), plain=True))
    if solver != "FLOAT":
        case(f"cut_loose_{solver}", lambda n: cut(n, "DIFFERENCE", solver, join(n, cube(n), n("MeshLine", {"Count": 3})), moved(n, cube(n)), plain=True))
for switch in ("Self Intersection", "Hole Tolerant"):
    case(f"cut_{switch}", lambda n: measured(n, n("MeshBoolean", {"Mesh 1": own(n, long(n), 1), "Mesh 2": own(n, moved(n, cube(n)), 2), switch: True}, solver="EXACT")))
