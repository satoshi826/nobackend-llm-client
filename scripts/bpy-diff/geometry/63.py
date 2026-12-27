# What a mesh says of its islands, edges, faces and vertices, on every domain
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


def mesh(name, verts, faces, edges=()):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, edges, faces)
    return me


# Three faces at an edge, one of them turned over; a face of five corners bent out of its plane; a concave one; two faces that meet at a vertex only
odd = lambda: mesh("Odd", [(0, 0, 0), (1, 0, 0), (1, 1, 0.3), (0, 1, 0), (1, 0, 1), (0, 0, 1.2), (1, -1, 0), (0, -1, -0.5),
                           (3, 0, 0), (5, 0, 0), (5, 2, 0), (4, 0.5, 0), (3, 2, 0), (6, 3, 0.2), (7, 2, 0), (7, 3, 0), (5, 3, 1), (9, 9, 9)],
                   [(0, 1, 2, 3), (0, 1, 4, 5), (0, 1, 6, 7), (8, 9, 10, 11, 12), (10, 14, 15, 13, 16)], [(3, 17)])
FIELDS = {"InputMeshIsland": {}, "InputMeshEdgeVertices": {}, "InputMeshEdgeAngle": {}, "InputMeshFaceArea": {}, "InputMeshFaceNeighbors": {}, "InputMeshVertexNeighbors": {}, "InputMeshEdgeNeighbors": {}, "InputEdgeSmooth": {}, "InputShadeSmooth": {}, "InputMeshFaceIsPlanar": {}}
WAYS = {"shape": shape, "odd": lambda n: n("NodeGroupInput"), "ball": lambda n: n("MeshUVSphere", {"Segments": 7, "Rings": 5}), "bent": lambda n: n("SetPosition", {0: n("MeshGrid", {"Vertices X": 6, "Vertices Y": 5}), "Offset": rand(n, (0, 0, 0), (0, 0, 0.3), 4)}),
        "sharp": lambda n: n("SetShadeSmooth", {0: shape(n), "Selection": some(n, 6), "Shade Smooth": False}, domain="EDGE"), "cone": lambda n: n("MeshCone", {"Vertices": 6}), "wild": lambda n: n("SetPosition", {0: n("MeshIcoSphere", {"Subdivisions": 2}), "Offset": rand(n, (0, 0, 0), (0.5, 0.5, 0.5), 4)}),
        "caps": lambda n: n("SetPosition", {0: n("MeshCylinder", {"Vertices": 7}), "Offset": rand(n, (0, 0, 0), (0.6, 0.6, 0.6), 4)}), "waves": lambda n: n("SetPosition", {0: n("MeshGrid", {"Vertices X": 9, "Vertices Y": 9}), "Offset": rand(n, (0, 0, 0), (0.2, 0.2, 0.9), 6)}),
        "points": lambda n: n("Points", {"Count": 3}), "curves": lambda n: n("CurvePrimitiveCircle", {"Resolution": 4})}
for way, make in WAYS.items():
    for kind, given in FIELDS.items():
        def read(n):
            c = make(n)
            for d in DOMAINS if way not in ("points", "curves") else ["POINT"]:
                c = stored(n, c, outs(n(kind, given), d + "_"), d)
            return c
        case(f"{kind}_{way}", read, odd() if way == "odd" else None)
    for limit in [0.0, 0.001, 0.05, 0.3]:
        case(f"planar_{way}_{limit}", lambda n: stored(n, make(n), outs(n("InputMeshFaceIsPlanar", {0: limit})), "FACE" if way not in ("points", "curves") else "POINT"), odd() if way == "odd" else None)
# A limit worked out by other nodes is not compared: Blender 5.3 reads it after it is gone, and the faces differ from run to run
case("planar_by_face", lambda n: stored(n, stored(n, WAYS["bent"](n), {"limit": rand(n, 0, 0.1, 5, "FLOAT")}, "FACE"), outs(n("InputMeshFaceIsPlanar", {0: n("InputNamedAttribute", {"Name": "limit"}, data_type="FLOAT")})), "FACE"))
case("extruded_islands", lambda n: stored(n, n("RealizeInstances", {0: n("InstanceOnPoints", {"Points": n("Points", {"Count": 5}), "Instance": shape(n)})}), outs(n("InputMeshIsland")), "FACE"))
case("rotation", lambda n: stored(n, n("Points"), {"r": n("FunctionNodeInputRotation", rotation_euler=(0.3, 1, -2))}))
