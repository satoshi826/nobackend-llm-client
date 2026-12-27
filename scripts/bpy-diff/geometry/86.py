# Colors read from images, and what is known of one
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




def image(name, space="Non-Color", mode="STRAIGHT", **settings):
    """Five pixels by four of no pattern"""
    im = bpy.data.images.new(name, 5, 4, **settings)
    im.colorspace_settings.name = space
    im.alpha_mode = mode
    im.pixels = [((i * 7919 + 131) % 1009) / 1009 for i in range(80)]
    return im


def read(n, im, **settings):
    """Where the image is, beside it on all sides, and right on the lines between pixels and at its borders"""
    grid = n("SetPosition", {0: n("MeshGrid", {"Size X": 2.8, "Size Y": 3.5, "Vertices X": 15, "Vertices Y": 15}), "Offset": (0.5, 0.5, 0)})
    points = n("JoinGeometry", {0: [cloud(n, 300), n("MeshToPoints", {0: grid})]})
    t = n("ImageTexture", {"Image": im, "Vector": n("InputPosition")}, **settings)
    return stored(n, points, {"color": t.outputs["Color"], "alpha": t.outputs["Alpha"]})


for interpolation in ("Linear", "Closest", "Cubic"):
    for extension in ("REPEAT", "EXTEND", "CLIP", "MIRROR"):
        case(f"{interpolation}_{extension}", lambda n: read(n, image(f"i_{interpolation}_{extension}", float_buffer=True, alpha=True), interpolation=interpolation, extension=extension))
for space in ("sRGB", "Non-Color", "Linear Rec.709"):
    for mode in ("STRAIGHT", "CHANNEL_PACKED"):
        for kind in ({"alpha": True}, {"alpha": False}, {"alpha": True, "float_buffer": True}):
            case(f"{space}_{mode}_{'_'.join(kind)}_{kind['alpha']}", lambda n: read(n, image(f"{space}_{mode}_{len(kind)}_{kind['alpha']}", space, mode, **kind)))
case("no_image", lambda n: read(n, None))
case("a_frame", lambda n: stored(n, n("MeshGrid"), outs(n("ImageTexture", {"Image": image("framed"), "Vector": n("InputPosition"), "Frame": 5}))))
case("one_place", lambda n: stored(n, n("MeshGrid"), outs(n("ImageTexture", {"Image": image("one"), "Vector": n("FunctionNodeInputVector", vector=(0.3, 0.6, 0))}))))
case("no_place", lambda n: stored(n, n("MeshGrid"), outs(n("ImageTexture", {"Image": image("where"), "Vector": (0.3, 0.6, 0)}))))
case("from_node", lambda n: read(n, n("InputImage", image=image("held"))))
for name, make in {"none": lambda: None, "plain": lambda: image("plain"), "alpha": lambda: image("alpha", alpha=True), "float": lambda: image("float", float_buffer=True)}.items():
    case(f"info_{name}", lambda n: stored(n, n("MeshLine"), outs(n("ImageInfo", {"Image": make()}))))
