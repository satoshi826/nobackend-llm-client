# Values read at a place on another geometry's surface: the nearest, where a ray hits, where a UV map has a place
from random import Random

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
KIND_LIST = ["FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "QUATERNION", "FLOAT4X4"]


def of_type(n, kind, seed=1):
    v = rand(n, (-1, -1, -1), (1, 1, 1), seed)
    turn = n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), seed)})
    if kind == "FLOAT":
        return rand(n, -1, 1, seed, "FLOAT")
    if kind == "INT":
        return rand(n, -20, 20, seed, "INT")
    if kind == "BOOLEAN":
        return some(n, seed, 0.7)
    if kind == "FLOAT_COLOR":
        return rand(n, (0, 0, 0), (1, 1, 1), seed)
    return turn if kind == "QUATERNION" else n("FunctionNodeCombineTransform", {0: v, 1: turn}) if kind == "FLOAT4X4" else v


def cloud(n, count=60, seed=50):
    return n("Points", {"Count": count, "Position": rand(n, (-2, -2, -2), (5, 2, 2), seed)})


def curves(n):
    a = n("CurvePrimitiveCircle", {"Resolution": 5})
    b = n("CurvePrimitiveQuadrilateral")
    return n("JoinGeometry", {0: [a, b, n("CurvePrimitiveLine")]})


def instances(n):
    return n("InstanceOnPoints", {"Points": cloud(n, 7), "Instance": n("MeshCube")})


def solid(n):
    """A mesh of triangles, quads and larger faces, without places as near to two of them from the points used here"""
    a = n("SetPosition", {0: n("MeshUVSphere", {"Segments": 7, "Rings": 5, "Radius": 1.2}), "Offset": rand(n, (0, 0, 0), (0.15, 0.15, 0.15), 60)})
    b = n("SetPosition", {0: n("MeshCircle", {"Vertices": 7, "Radius": 1.5}, fill_type="NGON"), "Offset": rand(n, (3, 0, 0), (3.2, 0.2, 0.3), 61)})
    return n("JoinGeometry", {0: [b, a]})


def sized(n, kind, seed=1):
    """Matrices with sizes too"""
    if kind != "FLOAT4X4":
        return of_type(n, kind, seed)
    turn = n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), seed)})
    return n("FunctionNodeCombineTransform", {0: rand(n, (-1, -1, -1), (1, 1, 1), seed), 1: turn, 2: rand(n, (0.3, 0.3, 0.3), (2, 2, 2), seed + 1)})


# From inside a ball no two of its faces are as near but by chance; from outside they share the nearest corner
inner = lambda n, count=80: n("Points", {"Count": count, "Position": rand(n, (-0.5, -0.5, -0.5), (0.6, 0.6, 0.6), 50)})
near_disc = lambda n, count=60: n("Points", {"Count": count, "Position": rand(n, (2.4, -0.5, 0), (3.6, 0.6, 1), 51)})

for kind in KIND_LIST:
    case(f"near_{kind}", lambda n: stored(n, n("JoinGeometry", {0: [near_disc(n), inner(n)]}), outs(n("SampleNearestSurface", {"Mesh": solid(n), "Value": sized(n, kind)}, data_type=kind))))
    case(f"ray_{kind}", lambda n: stored(n, inner(n), {**outs(n("Raycast", {"Target Geometry": solid(n), "Attribute": sized(n, kind), "Ray Direction": rand(n, (-1, -1, -1), (1, 1, 1), 5)}, data_type=kind), "a"),
                                                       **outs(n("Raycast", {"Target Geometry": solid(n), "Attribute": sized(n, kind), "Interpolation": "Nearest", "Ray Direction": rand(n, (-1, -1, -1), (1, 1, 1), 5)}, data_type=kind), "b")}))
    case(f"uv_{kind}", lambda n: stored(n, cloud(n, 200), outs(n("SampleUVSurface", {"Mesh": solid(n), "Value": sized(n, kind), "UV Map": n("InputPosition"), "Sample UV": n("InputPosition")}, data_type=kind))))
    case(f"nothing_{kind}", lambda n: stored(n, cloud(n, 4), {**outs(n("SampleNearestSurface", {"Value": sized(n, kind)}, data_type=kind), "n"), **outs(n("SampleUVSurface", {"Value": sized(n, kind), "Sample UV": n("InputPosition")}, data_type=kind), "u"), **outs(n("Raycast", {"Attribute": sized(n, kind)}, data_type=kind), "r")}))
grouped = lambda n: {"Group ID": rand(n, 0, 3, 5, "INT"), "Sample Group ID": rand(n, -1, 4, 6, "INT")}
fv = {"data_type": "FLOAT_VECTOR"}
case("near_groups", lambda n: stored(n, inner(n), outs(n("SampleNearestSurface", {"Mesh": solid(n), "Value": n("InputPosition"), **grouped(n)}, **fv))))
case("near_given", lambda n: stored(n, inner(n), outs(n("SampleNearestSurface", {"Mesh": solid(n), "Value": n("InputPosition"), "Sample Position": rand(n, (-0.5, -0.5, -0.5), (0.5, 0.5, 0.5), 8)}, **fv))))
for name, thing in {"wires": lambda n: n("MeshLine"), "points": lambda n: n("Points", {"Count": 9}), "curves": curves, "instances": instances}.items():
    case(f"off_{name}", lambda n: stored(n, cloud(n, 5), {**outs(n("SampleNearestSurface", {"Mesh": thing(n), "Value": n("InputPosition")}, **fv), "n"), **outs(n("SampleUVSurface", {"Mesh": thing(n), "Value": n("InputPosition"), "Sample UV": n("InputPosition")}, **fv), "u"), **outs(n("Raycast", {0: thing(n), "Attribute": n("InputPosition")}, **fv), "r")}))
# Rays: every length, on smooth faces, from each side, from the surface itself, and ways that are no way
case("ray_reach", lambda n: stored(n, inner(n), outs(n("Raycast", {0: n("SetShadeSmooth", {0: solid(n)}), "Attribute": n("InputNormal"), "Ray Direction": rand(n, (-9, -9, -9), (9, 9, 9), 5), "Ray Length": rand(n, -1, 2, 7, "FLOAT")}, **fv))))
case("ray_down", lambda n: stored(n, cloud(n, 200), outs(n("Raycast", {0: solid(n)}))))
case("ray_no_way", lambda n: stored(n, inner(n, 9), outs(n("Raycast", {0: solid(n), "Ray Direction": (0, 0, 0)}))))
case("ray_no_length", lambda n: stored(n, inner(n, 9), outs(n("Raycast", {0: solid(n), "Ray Length": 0.0}))))
plate = lambda n: n("MeshGrid", {"Vertices X": 4, "Vertices Y": 5, "Size X": 3, "Size Y": 3})
case("ray_on", lambda n: stored(n, n("MeshToPoints", {0: n("Transform", {0: plate(n), "Scale": (0.7, 0.7, 1)})}), {**outs(n("Raycast", {0: plate(n)}), "a"), **outs(n("Raycast", {0: plate(n), "Ray Direction": (0.3, 0.2, 1)}), "b"), **outs(n("Raycast", {0: plate(n), "Ray Direction": (1, 0, 0)}), "c")}))
case("ray_one", lambda n: n("MeshCube", {"Size": n("Raycast", {0: plate(n), "Source Position": (0.2, 0.3, 5)}).outputs["Hit Position"]}))
case("near_one", lambda n: n("SetPosition", {0: n("MeshCube"), "Offset": n("SampleNearestSurface", {0: plate(n), "Value": n("InputPosition"), "Sample Position": (0.2, 0.3, 5)}, **fv)}))
# UV maps: laid over themselves, with places on edges and corners, and faces without a surface
flat_uv = lambda n, m: n("ShaderNodeVectorMath", {0: n("InputPosition"), "Scale": 1.0}, operation="SCALE")
layers = lambda n: n("JoinGeometry", {0: [plate(n), n("Transform", {0: n("MeshGrid"), "Translation": (1.3, 1.2, 0)}), n("MeshLine", {"Count": 4}), n("Transform", {0: n("MeshGrid"), "Translation": (4, 1, 0), "Scale": (1, 0, 1)}), n("Transform", {0: n("MeshGrid"), "Translation": (4, 4, 1), "Scale": (-1, 1, 1)})]})
uv_ = lambda n, m, at: outs(n("SampleUVSurface", {0: m, "Value": n("InputIndex"), "UV Map": n("InputPosition"), "Sample UV": at}))
case("uv_layers", lambda n: stored(n, cloud(n, 400), uv_(n, layers(n), n("InputPosition"))))
case("uv_corners", lambda n: stored(n, plate(n), uv_(n, plate(n), n("InputPosition")), "CORNER"))
case("uv_edges", lambda n: stored(n, n("SubdivideMesh", {0: plate(n), "Level": 2}), uv_(n, plate(n), n("InputPosition"))))
case("uv_none", lambda n: stored(n, cloud(n, 5), {**outs(n("SampleUVSurface", {0: plate(n), "Value": 1.0}), "a"), **outs(n("SampleUVSurface", {0: plate(n), "Value": 1.0, "UV Map": n("InputPosition")}), "b"), **outs(n("SampleUVSurface", {0: plate(n), "Value": 1.0, "Sample UV": n("InputPosition")}), "c")}))
case("uv_kept", lambda n: stored(n, cloud(n, 90), outs(n("SampleUVSurface", {0: (s := n("MeshUVSphere", {"Segments": 9, "Rings": 6})), "Value": n("InputPosition"), "UV Map": s.outputs["UV Map"], "Sample UV": rand(n, (0, 0, 0), (1, 1, 1), 4)}, **fv))))
# From outside, the nearest corners and edges are those of several faces. Blender takes the first, and at an edge what the
# rounding of single numbers makes nearer: the meshes and the places are kept to the last bit as they are in objects
def lumps(name, make, spread, seed):
    """An object with a mesh whose vertices are moved by chance"""
    chance = Random(seed)
    make()
    ob = bpy.context.object
    ob.name = name
    for v in ob.data.vertices:
        v.co = [x + chance.uniform(0, spread) for x in v.co]
    # Blender gives the faces of a sphere another order each time it runs, and which is the first is asked here
    faces = [list(p.vertices) for p in ob.data.polygons]
    firsts = [f.index(min(f)) for f in faces]
    me = bpy.data.meshes.new(name)
    me.from_pydata([list(v.co) for v in ob.data.vertices], [], sorted(f[i:] + f[:i] for f, i in zip(faces, firsts)))
    ob.data = me
    return ob


def scattered(count, seed):
    chance = Random(seed)
    me = bpy.data.meshes.new("places")
    me.from_pydata([[chance.uniform(-3, 3) for _ in range(3)] for _ in range(count)], [], [])
    return me


for name, make, spread in (("ball", lambda: bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8), 0.15), ("spiky", lambda: bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8), 0.5), ("cube", bpy.ops.mesh.primitive_cube_add, 0)):
    ob = lumps("a_" + name, make, spread, 3)

    def out(n):
        face = n("ObjectInfo", {"Object": ob}).outputs["Geometry"]
        given = n("NodeGroupInput").outputs[0]
        return stored(n, given, {**outs(n("SampleNearestSurface", {"Mesh": face, "Value": n("InputIndex")})), "on": n("SampleNearestSurface", {"Mesh": face, "Value": n("InputMeshFaceArea")}), "at": n("Proximity", {0: face})})
    case(f"near_out_{name}", out, scattered(1500, 4))
# Rays along an axis through the far sides of a mesh do not hit it. Of the faces at an edge that a ray runs through, which one Blender takes is by its search: not compared
fine = lambda n, h: n("Transform", {0: n("SubdivideMesh", {0: plate(n), "Level": 1}), "Translation": (0, 0, h)})
for name, way in {"down": (0, 0, -1), "aslant": (0.5, 0, -1), "both": (0.3, 0.2, -1)}.items():
    for h in (0, 1):
        case(f"ray_edges_{name}_{h}", lambda n: stored(n, fine(n, h), outs(n("Raycast", {0: plate(n), "Attribute": n("InputPosition"), "Ray Direction": way}, **fv))))
case("ray_few", lambda n: stored(n, fine(n, 1), outs(n("Raycast", {0: n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2, "Size X": 3, "Size Y": 3}), "Attribute": n("InputPosition")}, **fv))))
