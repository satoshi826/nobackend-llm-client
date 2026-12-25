# Realized instances, joined and moved geometry: the order of the result, and what becomes of each attribute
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


def grid(n, x, y, size=0.3):
    return n("MeshGrid", {"Size X": size, "Size Y": size, "Vertices X": x, "Vertices Y": y})


def turned(n, seed=30):
    return n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), seed)})


def color(n, seed):
    v = rand(n, (0, 0, 0), (1, 1, 1), seed)
    return n("Switch", {"Switch": rand(n, 0, 1, seed + 1, "INT"), "False": v, "True": v}, input_type="RGBA")


def all_kinds(n, seed=100):
    return {"float": rand(n, 0, 1, seed, "FLOAT"), "int": rand(n, 0, 9, seed + 1, "INT"), "vector": rand(n, (-1, -1, -1), (1, 1, 1), seed + 2), "flag": n("FunctionNodeRandomValue", {"Probability": 0.5, "Seed": seed + 3}, data_type="BOOLEAN"), "turn": turned(n, seed + 4), "color": color(n, seed + 5)}


def points(n, count=6, seed=1):
    return n("Points", {"Count": count, "Position": rand(n, (-3, -3, -3), (3, 3, 3), seed), "Radius": rand(n, 0.1, 0.4, seed + 1, "FLOAT")})


def curve(n):
    return n("CurvePrimitiveCircle", {"Resolution": 5})


def spread(n, what, on=None, **more):
    return n("InstanceOnPoints", {"Points": on or points(n), "Instance": what, "Rotation": turned(n), "Scale": rand(n, (0.5, 0.5, 0.5), (2, 2, 2), 31), **more})


def real(n, c, **more):
    return n("RealizeInstances", {0: c, **more})


# What instances and what they show have, and what is on both
case("plain", lambda n: real(n, spread(n, grid(n, 2, 3))))
case("carried", lambda n: real(n, spread(n, grid(n, 2, 3), stored(n, points(n), all_kinds(n)))))
case("carried_over", lambda n: real(n, spread(n, stored(n, grid(n, 2, 3), all_kinds(n, 200)), stored(n, points(n), all_kinds(n)))))
for d in ["EDGE", "FACE", "CORNER"]:
    case("carried_over_" + d, lambda n: real(n, spread(n, stored(n, grid(n, 2, 3), all_kinds(n, 200), d), stored(n, points(n), all_kinds(n)))))
case("carried_type", lambda n: real(n, spread(n, stored(n, grid(n, 2, 3), {"float": rand(n, 0, 9, 3, "INT")}), stored(n, points(n), all_kinds(n)))))
case("carried_cloud", lambda n: real(n, spread(n, points(n, 3, 7), stored(n, points(n), all_kinds(n)))))
case("carried_curve", lambda n: real(n, spread(n, curve(n), stored(n, points(n), all_kinds(n)))))
case("own_and_not", lambda n: real(n, n("JoinGeometry", {0: [grid(n, 2, 2), spread(n, n("JoinGeometry", {0: [grid(n, 2, 3), points(n, 2, 7), curve(n)]}), stored(n, points(n), all_kinds(n))), points(n, 2, 9), curve(n)]})))
case("mirrored", lambda n: real(n, spread(n, grid(n, 3, 3), Scale=rand(n, (-1, -1, -1), (1, 1, 1), 8))))
case("mirrored_corners", lambda n: real(n, spread(n, stored(n, stored(n, grid(n, 3, 3), {"c": rand(n, 0, 1, 4, "FLOAT")}, "CORNER"), {"e": rand(n, 0, 1, 5, "FLOAT")}, "EDGE"), Scale=(-1, 1, 1))))
case("nothing", lambda n: real(n, stored(n, grid(n, 2, 3), all_kinds(n))))


def ids(n, on_points, on_mesh):
    p, g = points(n), grid(n, 2, 3)
    if on_points:
        p = n("SetID", {0: p, "ID": rand(n, 0, 99, 9, "INT")})
    if on_mesh:
        g = n("SetID", {0: g, "ID": rand(n, 0, 99, 10, "INT")})
    return spread(n, g, p)


for a in [0, 1]:
    for b in [0, 1]:
        if a or b:
            case(f"id_{a}{b}", lambda n: real(n, ids(n, a, b)))


def nested(n, **more):
    inner = spread(n, grid(n, 2, 2), stored(n, points(n, 3, 5), {"inner": rand(n, 0, 1, 5, "FLOAT"), "both": rand(n, 0, 1, 6, "FLOAT")}))
    return spread(n, n("JoinGeometry", {0: [inner, grid(n, 3, 2)]}), stored(n, points(n, 4), {"outer": rand(n, 0, 1, 7, "FLOAT"), "both": rand(n, 0, 1, 8, "FLOAT")}), **more)


HALF = lambda n: n("FunctionNodeRandomValue", {"Probability": 0.5, "Seed": 77}, data_type="BOOLEAN")
case("nested", lambda n: real(n, nested(n)))
case("nested_half", lambda n: real(n, nested(n), Selection=HALF(n)))
for d in [0, 1, 2]:
    case(f"depth_{d}", lambda n: real(n, nested(n), **{"Realize All": False, "Depth": d}))
    case(f"depth_{d}_half", lambda n: real(n, nested(n), **{"Realize All": False, "Depth": d, "Selection": HALF(n)}))
case("depth_field", lambda n: real(n, nested(n), **{"Realize All": HALF(n), "Depth": rand(n, 0, 2, 5, "INT")}))
case("half", lambda n: real(n, n("JoinGeometry", {0: [grid(n, 2, 2), spread(n, grid(n, 2, 3), stored(n, points(n), all_kinds(n)))]}), Selection=HALF(n)))
case("picked", lambda n: real(n, spread(n, n("GeometryToInstance", {0: [grid(n, 2, 2), grid(n, 3, 2), points(n, 2, 8), curve(n)]}), **{"Pick Instance": True, "Instance Index": rand(n, 0, 3, 5, "INT")})))

# Joined: elements in the order of the links, attributes that one part lacks or has otherwise
join = lambda n, *x: n("JoinGeometry", {0: list(x)})
case("join_two", lambda n: join(n, grid(n, 2, 2), grid(n, 3, 2)))
case("join_attributes", lambda n: join(n, stored(n, grid(n, 2, 2), all_kinds(n)), grid(n, 3, 2), stored(n, grid(n, 2, 4), {"other": rand(n, 0, 1, 3, "FLOAT")})))
case("join_matrix", lambda n: join(n, stored(n, grid(n, 2, 2), {"m": n("FunctionNodeCombineTransform", {0: rand(n, (0, 0, 0), (1, 1, 1), 3)})}), grid(n, 3, 2)))
case("join_domains", lambda n: join(n, stored(n, grid(n, 2, 3), all_kinds(n)), stored(n, grid(n, 3, 3), all_kinds(n, 200), "FACE")))
case("join_domains_back", lambda n: join(n, stored(n, grid(n, 3, 3), all_kinds(n, 200), "FACE"), stored(n, grid(n, 2, 3), all_kinds(n))))
case("join_corner", lambda n: join(n, stored(n, grid(n, 3, 3), all_kinds(n, 200), "CORNER"), stored(n, grid(n, 2, 3), all_kinds(n), "EDGE")))
for a, b in [("float", "int"), ("int", "flag"), ("vector", "float"), ("color", "vector"), ("flag", "float"), ("turn", "vector"), ("int", "color")]:
    case(f"join_{a}_{b}", lambda n: join(n, stored(n, grid(n, 2, 2), {"x": all_kinds(n)[a]}), stored(n, grid(n, 3, 2), {"x": all_kinds(n, 200)[b]})))
    case(f"join_{b}_{a}", lambda n: join(n, stored(n, grid(n, 2, 2), {"x": all_kinds(n)[b]}), stored(n, grid(n, 3, 2), {"x": all_kinds(n, 200)[a]})))
case("join_clouds", lambda n: join(n, stored(n, points(n, 3), all_kinds(n)), points(n, 2, 6), n("SetID", {0: points(n, 2, 7), "ID": 5})))
case("join_curves", lambda n: join(n, stored(n, curve(n), {"c": rand(n, 0, 1, 3, "FLOAT")}, "CURVE"), n("CurvePrimitiveLine")))
case("join_instances", lambda n: join(n, spread(n, grid(n, 2, 2), stored(n, points(n, 3), all_kinds(n))), spread(n, grid(n, 2, 3), points(n, 2, 6))))
case("join_everything", lambda n: join(n, spread(n, grid(n, 2, 2)), curve(n), points(n), grid(n, 2, 3), curve(n), grid(n, 2, 4)))
numbered = lambda n, g, seed: n("SetID", {0: g, "ID": rand(n, 0, 99, seed, "INT")})
case("join_ids", lambda n: join(n, numbered(n, grid(n, 2, 2), 9), grid(n, 2, 3), n("SetID", {0: grid(n, 2, 4)})))
case("id_of_mesh", lambda n: real(n, join(n, grid(n, 2, 2), points(n, 2, 7), spread(n, join(n, numbered(n, grid(n, 2, 3), 9), points(n, 2, 8), curve(n))))))
case("id_of_points", lambda n: real(n, join(n, grid(n, 2, 2), points(n, 2, 7), spread(n, join(n, grid(n, 2, 3), points(n, 2, 8), curve(n)), numbered(n, points(n), 9)))))
case("id_nested", lambda n: real(n, spread(n, spread(n, grid(n, 2, 3), points(n, 3, 7)), numbered(n, points(n), 9))))

move = {"Translation": (1, 2, 3), "Rotation": (0.3, 0.5, 1.2), "Scale": (1.5, 0.5, 2)}
for name, by in {"moved": move, "moved_flipped": {**move, "Scale": (-1, 0.5, 2)}, "moved_flat": {"Scale": (1, 1, 0)}}.items():
    case(name, lambda n: n("Transform", {0: join(n, spread(n, grid(n, 2, 2)), curve(n), points(n), stored(n, grid(n, 3, 3), all_kinds(n), "CORNER")), **by}))
case("moved_by_matrix", lambda n: n("Transform", {0: join(n, spread(n, grid(n, 2, 2)), grid(n, 2, 2)), "Mode": "Matrix", "Transform": n("FunctionNodeCombineTransform", {0: (1, 2, 3), 1: (0.3, 0.5, 1.2), 2: (1.5, 0.5, 2)})}))
