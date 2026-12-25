# Attributes of every type on every domain, read on every other; points of meshes and meshes of points; parts taken out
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


def shape(n):
    """A closed box, an open bent sheet with some smooth faces, two loose edges and three loose points"""
    sheet = n("MeshGrid", {"Size X": 2, "Size Y": 2, "Vertices X": 4, "Vertices Y": 3})
    sheet = n("SetPosition", {0: sheet, "Offset": rand(n, (0, 0, 1), (0.1, 0.1, 2), 90)})
    line = n("Transform", {0: n("MeshLine", {"Count": 3}), "Translation": (3, 0, 0)})
    dots = n("PointsToVertices", {0: n("Points", {"Count": 3, "Position": rand(n, (4, 0, 0), (5, 1, 1), 91)})})
    m = n("JoinGeometry", {0: [dots, line, sheet, n("MeshCube", {"Size": (1, 2, 1.5)})]})
    return n("SetShadeSmooth", {0: m, "Selection": some(n, 92)})


def some(n, seed, p=0.6):
    return n("FunctionNodeRandomValue", {"Probability": p, "Seed": seed}, data_type="BOOLEAN")


DOMAINS = ["POINT", "EDGE", "FACE", "CORNER"]
TYPES = ["FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "QUATERNION", "FLOAT2", "INT8", "BYTE_COLOR", "FLOAT4X4"]


def of_type(n, kind, seed=1):
    v = rand(n, (-1, -1, -1), (1, 1, 1), seed)
    turn = n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), seed)})
    if kind == "FLOAT":
        return rand(n, -1, 1, seed, "FLOAT")
    if kind in ("INT", "INT8"):
        return rand(n, -20, 20, seed, "INT")
    if kind == "BOOLEAN":
        return some(n, seed, 0.7)
    if kind == "BYTE_COLOR":  # none so near the middle of two bytes that Blender's own rounding decides
        return n("ShaderNodeVectorMath", {0: rand(n, (0, 0, 0), (1, 1, 1), seed), 1: (1 / 7, 1 / 7, 1 / 7)}, operation="SNAP")
    if kind == "FLOAT_COLOR":
        return rand(n, (0, 0, 0), (1, 1, 1), seed)
    return turn if kind == "QUATERNION" else n("FunctionNodeCombineTransform", {0: v, 1: turn}) if kind == "FLOAT4X4" else v


def keep(n, c, name, value, kind, domain, **more):
    return n("StoreNamedAttribute", {0: c, "Name": name, "Value": value, **more}, data_type=kind, domain=domain)


def named(n, name, kind):
    return n("InputNamedAttribute", {"Name": name}, data_type=kind)


for kind in TYPES:
    for a in DOMAINS:
        def one(n):
            c = keep(n, shape(n), "own", of_type(n, kind), kind, a)
            c = keep(n, c, "some", of_type(n, kind), kind, a, Selection=some(n, 5))
            c = keep(n, c, "some", of_type(n, kind, 8), kind, a, Selection=some(n, 6))
            for b in DOMAINS:
                if a != b and kind not in ("FLOAT2", "INT8", "BYTE_COLOR", "FLOAT4X4"):
                    c = keep(n, c, "on_" + b, named(n, "own", kind), kind, b)
            return c
        case(f"{kind}_{a}", one)
# A name used again on another domain, or for another type
case("again_domain", lambda n: keep(n, keep(n, shape(n), "x", of_type(n, "FLOAT"), "FLOAT", "POINT"), "x", of_type(n, "FLOAT", 3), "FLOAT", "FACE", Selection=some(n, 5)))
case("again_type", lambda n: keep(n, keep(n, shape(n), "x", of_type(n, "FLOAT"), "FLOAT", "POINT"), "x", of_type(n, "INT", 3), "INT", "POINT", Selection=some(n, 5)))
case("again_both", lambda n: keep(n, keep(n, shape(n), "x", of_type(n, "FLOAT"), "FLOAT", "POINT"), "x", named(n, "x", "FLOAT"), "FLOAT_VECTOR", "CORNER"))
case("again_itself", lambda n: keep(n, keep(n, shape(n), "x", of_type(n, "FLOAT"), "FLOAT", "POINT"), "x", n("ShaderNodeMath", {0: named(n, "x", "FLOAT"), 1: 2.0}, operation="MULTIPLY"), "FLOAT", "POINT"))
case("no_name", lambda n: keep(n, shape(n), "", of_type(n, "FLOAT"), "FLOAT", "POINT"))


def reads(n):
    c = keep(n, shape(n), "own", of_type(n, "FLOAT"), "FLOAT", "POINT")
    for kind in TYPES:
        if kind not in ("INT8", "BYTE_COLOR", "FLOAT2"):
            c = keep(n, c, "as_" + kind, named(n, "own", kind), kind, "POINT")
    c = keep(n, c, "missing", named(n, "nowhere", "FLOAT"), "FLOAT", "POINT")
    for d in DOMAINS:
        c = keep(n, c, "there_" + d, named(n, "own", "FLOAT").outputs["Exists"], "BOOLEAN", d)
        c = keep(n, c, "not_there_" + d, named(n, "nowhere", "FLOAT").outputs["Exists"], "BOOLEAN", d)
        c = keep(n, c, "place_" + d, n("InputPosition"), "FLOAT_VECTOR", d)
        c = keep(n, c, "number_" + d, n("InputIndex"), "INT", d)
        c = keep(n, c, "id_" + d, n("InputID"), "INT", d)
        c = keep(n, c, "normal_" + d, n("InputNormal"), "FLOAT_VECTOR", d)
        c = keep(n, c, "true_normal_" + d, n("InputNormal").outputs["True Normal"], "FLOAT_VECTOR", d)
        c = keep(n, c, "radius_" + d, n("InputRadius"), "FLOAT", d)
    return c


case("reads", reads)

FULL = ["FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "QUATERNION", "FLOAT4X4", "FLOAT2"]


def converted(n):
    c = n("Points", {"Count": 12})
    for a in FULL:
        c = keep(n, c, a, of_type(n, a), a, "POINT")
        for b in FULL[:-1]:
            c = keep(n, c, a + "_as_" + b, named(n, a, b), b, "POINT")
    for b in FULL[:-1]:
        c = keep(n, c, "missing_" + b, named(n, "nowhere", b), b, "POINT")
    return c


case("converted", converted)

# Built-in names
case("name_position", lambda n: keep(n, shape(n), "position", rand(n, (-1, -1, -1), (1, 1, 1), 3), "FLOAT_VECTOR", "POINT", Selection=some(n, 4)))
case("name_material", lambda n: keep(n, shape(n), "material_index", rand(n, 0, 3, 3, "INT"), "INT", "FACE"))
case("name_sharp", lambda n: keep(n, shape(n), "sharp_face", some(n, 4), "BOOLEAN", "FACE"))
case("name_radius", lambda n: keep(n, n("Points", {"Count": 5}), "radius", rand(n, 1, 2, 3, "FLOAT"), "FLOAT", "POINT"))
case("name_id", lambda n: keep(n, n("Points", {"Count": 5}), "id", rand(n, 1, 9, 3, "INT"), "INT", "POINT"))
case("name_uv", lambda n: keep(n, shape(n), "UVMap", rand(n, (0, 0, 0), (1, 1, 1), 3), "FLOAT2", "CORNER"))


def capture(n, domain, on=None, **more):
    node = n("CaptureAttribute", {"Geometry": on(n) if on else shape(n)}, domain=domain)
    for kind, value in {"FLOAT": of_type(n, "FLOAT"), "VECTOR": n("InputPosition"), "ROTATION": of_type(n, "QUATERNION"), "RGBA": of_type(n, "FLOAT_COLOR"), "BOOLEAN": of_type(n, "BOOLEAN"), "INT": n("InputIndex")}.items():
        node.capture_items.new(kind, kind)
        s = value if isinstance(value, bpy.types.NodeSocket) else value.outputs[0]
        node.id_data.links.new(s, next(x for x in node.inputs if x.name == kind))
    for k, v in more.items():
        node.id_data.links.new(v if isinstance(v, bpy.types.NodeSocket) else v.outputs[0], node.inputs[k])
    c = n("SetPosition", {0: node, "Offset": (0, 0, 1)}) if domain != "INSTANCE" else node
    where = "INSTANCE" if domain == "INSTANCE" else "POINT"
    for kind, t in {"FLOAT": "FLOAT", "VECTOR": "FLOAT_VECTOR", "ROTATION": "QUATERNION", "RGBA": "FLOAT_COLOR", "BOOLEAN": "BOOLEAN", "INT": "INT"}.items():
        c = keep(n, c, "got_" + kind, next(x for x in node.outputs if x.name == kind), t, where)
    c = keep(n, c, "taken", node.outputs["Selection"], "BOOLEAN", where)
    return c


for d in DOMAINS:
    case("capture_" + d, lambda n: capture(n, d))
    case("capture_some_" + d, lambda n: capture(n, d, Selection=some(n, 5)))
spread = lambda n: n("InstanceOnPoints", {"Points": n("MeshLine", {"Count": 3}), "Instance": n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2})})
case("capture_INSTANCE", lambda n: capture(n, "INSTANCE", spread))
case("capture_inside", lambda n: capture(n, "POINT", spread))


def dressed(n):
    c = shape(n)
    for d in DOMAINS:
        for kind in ["FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "QUATERNION", "FLOAT_COLOR"]:
            c = keep(n, c, d + "_" + kind, of_type(n, kind, 3), kind, d)
    return c


for mode in ["VERTICES", "EDGES", "FACES", "CORNERS"]:
    case("points_" + mode, lambda n: n("MeshToPoints", {0: dressed(n)}, mode=mode))
    case("points_some_" + mode, lambda n: n("MeshToPoints", {0: dressed(n), "Selection": some(n, 9), "Position": rand(n, (0, 0, 0), (1, 1, 1), 4), "Radius": rand(n, 0, 1, 5, "FLOAT")}, mode=mode))
case("vertices", lambda n: n("PointsToVertices", {0: n("MeshToPoints", {0: dressed(n)})}))
case("vertices_some", lambda n: n("PointsToVertices", {0: n("MeshToPoints", {0: dressed(n)}), "Selection": some(n, 9)}))
case("points_radius", lambda n: n("SetPointRadius", {0: n("Points", {"Count": 9}), "Selection": some(n, 9), "Radius": rand(n, 0, 1, 5, "FLOAT")}))

for domain in ["POINT", "EDGE", "FACE"]:
    for mode in ["ALL", "EDGE_FACE", "ONLY_FACE"]:
        for p in [0.2, 0.7]:
            case(f"delete_{domain}_{mode}_{p}", lambda n: n("DeleteGeometry", {0: dressed(n), "Selection": some(n, 11, p)}, domain=domain, mode=mode))
        case(f"delete_everything_{domain}_{mode}", lambda n: n("JoinGeometry", {0: [n("DeleteGeometry", {0: dressed(n)}, domain=domain, mode=mode), n("Points", {"Count": 1})]}))
    for p in [0.2, 0.7]:
        for out in [0, 1]:
            case(f"separate_{domain}_{p}_{out}", lambda n: n("SeparateGeometry", {0: dressed(n), "Selection": some(n, 11, p)}, domain=domain).outputs[out])
