# Colors, matrices and axes put together and taken apart, instances' matrices, a menu that picks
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


def points(n, count=40):
    return n("Points", {"Count": count})


def turn(n, seed):
    return n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), seed)})


def moved(n, seed):
    """A matrix that moves, turns and scales, some of them mirroring"""
    return n("FunctionNodeCombineTransform", {0: rand(n, (-2, -2, -2), (2, 2, 2), seed), 1: turn(n, seed + 1), 2: rand(n, (-0.4, 0.5, 0.5), (2, 2, 2), seed + 2)})


def any_matrix(n, seed):
    return n("FunctionNodeCombineMatrix", {i: rand(n, -1, 1, seed + i, "FLOAT") for i in range(16)})


for mode in ["RGB", "HSV", "HSL"]:
    for low, high in [(0, 1), (-0.5, 1.6)]:
        case(f"combine_{mode}_{high}", lambda n: stored(n, points(n), {"c": n("FunctionNodeCombineColor", {i: rand(n, low, high, i, "FLOAT") for i in range(4)}, mode=mode)}))
        case(f"separate_{mode}_{high}", lambda n: stored(n, points(n), outs(n("FunctionNodeSeparateColor", {0: n("FunctionNodeCombineColor", {i: rand(n, low, high, i, "FLOAT") for i in range(4)})}, mode=mode))))
    case(f"grays_{mode}", lambda n: stored(n, points(n), outs(n("FunctionNodeSeparateColor", {0: rand(n, -0.2, 1.3, 3, "FLOAT")}, mode=mode))))
    case(f"single_{mode}", lambda n: stored(n, points(n, 1), {"c": n("FunctionNodeCombineColor", {0: 0.3, 1: 0.5, 2: 0.7, 3: 0.25}, mode=mode), **outs(n("FunctionNodeSeparateColor", {0: (0.2, 0.5, 0.1, 0.5)}, mode=mode))}))
    case(f"whole_{mode}", lambda n: stored(n, points(n, 27), {"c": n("FunctionNodeCombineColor", {i: n("ShaderNodeMath", {0: n("InputIndex"), 1: d}, operation="DIVIDE") for i, d in enumerate([6, 13, 26])}, mode=mode)}))


def matrices(n, make):
    a, b, v = make(n, 1), make(n, 30), rand(n, (-3, -3, -3), (3, 3, 3), 60)
    inverse = n("FunctionNodeInvertMatrix", {0: a})
    return stored(n, points(n), {
        "a": a, "ab": n("FunctionNodeMatrixMultiply", {0: a, 1: b}), "inverse": inverse, "can": inverse.outputs[1], "transposed": n("FunctionNodeTransposeMatrix", {0: a}),
        "point": n("FunctionNodeTransformPoint", {0: v, 1: a}), "direction": n("FunctionNodeTransformDirection", {0: v, 1: a}), "projected": n("FunctionNodeProjectPoint", {0: v, 1: a}),
        "determinant": n("FunctionNodeMatrixDeterminant", {0: a}), **outs(n("FunctionNodeSeparateMatrix", {0: a}))})


case("matrix_moved", lambda n: matrices(n, moved))
case("matrix_any", lambda n: matrices(n, any_matrix))
case("matrix_flat", lambda n: matrices(n, lambda n, seed: n("FunctionNodeCombineTransform", {0: rand(n, (0, 0, 0), (1, 1, 1), seed), 1: turn(n, seed), 2: (1, 0, 1)})))
case("matrix_none", lambda n: matrices(n, lambda n, seed: n("FunctionNodeCombineMatrix")))
case("matrix_unlinked", lambda n: stored(n, points(n, 1), {k: n("FunctionNode" + k, {0: (1, 2, 3)} if "Vector" in k else {}) for k in ["InvertMatrix", "TransposeMatrix", "MatrixMultiply", "MatrixDeterminant"]}))

for a in "XYZ":
    for b in "XYZ":
        if a != b:
            case(f"axes_{a}{b}", lambda n: stored(n, points(n), {"r": n("FunctionNodeAxesToRotation", {0: rand(n, (-1, -1, -1), (1, 1, 1), 1), 1: rand(n, (-1, -1, -1), (1, 1, 1), 2)}, primary_axis=a, secondary_axis=b)}))
            for name, p, s in [("same", (0, 0.5, 0.5), (0, 1, 1)), ("opposite", (0, 0, 2), (0, 0, -1)), ("no_primary", (0, 0, 0), (1, 2, 0)), ("no_secondary", (1, 2, 3), (0, 0, 0)), ("nothing", (0, 0, 0), (0, 0, 0)), ("on_x", (2, 0, 0), (0, 0, 0)), ("on_y", (0, -2, 0), (0, 1, 0)), ("no_primary_z", (0, 0, 0), (0, 0, 1)), ("no_primary_down", (0, 0, 0), (0, 0, -1)), ("down", (0, 0, -2), (0, 0, 0)), ("near", (0, 0.5, 1), (0.0004, 0.5, 1)), ("close", (0, 0.5, 1), (0.00001, 0.5, 1)), ("closer", (0, 0.5, 1), (0.000001, 0.5, 1)), ("closest", (0, 0.5, 1), (0.0000001, 0.5, 1)), ("near_down", (0.0001, 0, -2), (0, 0, 0)), ("small", (0.00001, 0, 0.00002), (0, 1, 1))]:
                case(f"axes_{a}{b}_{name}", lambda n: stored(n, points(n, 1), {"r": n("FunctionNodeAxesToRotation", {0: p, 1: s}, primary_axis=a, secondary_axis=b)}))


def spread(n):
    line = n("Points", {"Count": 12, "Position": rand(n, (-3, -3, -3), (3, 3, 3), 7)})
    return n("InstanceOnPoints", {"Points": line, "Instance": n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2}), "Rotation": turn(n, 5), "Scale": rand(n, (0.5, 0.5, 0.5), (2, 2, 2), 8)})


case("instance_transform", lambda n: stored(n, spread(n), {"t": n("InstanceTransform")}, "INSTANCE"))
case("instance_transform_points", lambda n: stored(n, points(n, 2), {"t": n("InstanceTransform")}))
case("set_transform", lambda n: n("SetInstanceTransform", {0: spread(n), "Selection": some(n, 3), "Transform": moved(n, 4)}))
case("set_transform_own", lambda n: n("SetInstanceTransform", {0: spread(n), "Transform": n("FunctionNodeMatrixMultiply", {0: n("InstanceTransform"), 1: moved(n, 4)})}))
case("set_transform_none", lambda n: n("SetInstanceTransform", {0: spread(n)}))
case("set_transform_mesh", lambda n: n("SetInstanceTransform", {0: n("MeshCube"), "Transform": moved(n, 4)}))


def menu(n, kind, options, pick):
    node = n("MenuSwitch", data_type=kind)
    for name in ["C", "Long name"]:
        node.enum_items.new(name)
    for s, v in zip([s for s in node.inputs if s.identifier.startswith("Item")], options):
        if isinstance(v, bpy.types.Node):
            node.id_data.links.new(v.outputs[0], s)
        else:
            s.default_value = v
    node.inputs[0].default_value = pick
    return node


for pick in ["A", "B", "C", "Long name"]:
    case(f"menu_geometry_{pick}", lambda n: menu(n, "GEOMETRY", [n("MeshCube"), n("MeshGrid"), n("Points", {"Count": 3})], pick))
    case(f"menu_vector_{pick}", lambda n: stored(n, points(n), outs(menu(n, "VECTOR", [(1, 2, 3), n("InputPosition"), n("InputIndex"), (0, 1, 0)], pick))))
    case(f"menu_float_{pick}", lambda n: stored(n, points(n), outs(menu(n, "FLOAT", [1.5, 2.5, n("InputIndex"), 4], pick))))


def asked(name, pick):
    """A menu that the group's own input picks from"""
    def make(n):
        node = menu(n, "FLOAT", [1.5, 2.5, 3.5, 4], "A")
        g = node.id_data
        s = g.interface.new_socket("Kind", in_out="INPUT", socket_type="NodeSocketMenu")
        g.links.new(n("NodeGroupInput").outputs["Kind"], node.inputs[0])
        if pick:
            s.default_value = pick
        return stored(n, points(n, 1), outs(node))
    ob = case(name, make)
    return ob


asked("menu_asked", "C")
asked("menu_asked_start", None)
