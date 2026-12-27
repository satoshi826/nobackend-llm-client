# Instances on points: which one each point shows, how it is turned, sized and moved, and points made of them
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


def points(n, count=14, seed=1):
    p = n("Points", {"Count": count, "Position": rand(n, (-3, -3, -3), (3, 3, 3), seed), "Radius": rand(n, 0.1, 0.4, seed + 1, "FLOAT")})
    return stored(n, p, {"weight": rand(n, 0, 1, 50, "FLOAT"), "kind": rand(n, 0, 9, 51, "INT")})


def grid(n, x, y, size=0.3):
    return n("MeshGrid", {"Size X": size, "Size Y": size, "Vertices X": x, "Vertices Y": y})


def several(n):
    """Three instances to pick from, each with a matrix of its own"""
    parts = n("GeometryToInstance", {0: [grid(n, 2, 2), grid(n, 3, 2), grid(n, 2, 4)]})
    return n("TranslateInstances", {"Instances": parts, "Translation": rand(n, (-0.2, -0.2, 0), (0.2, 0.2, 0.5), 20)})


def turned(n, seed=30):
    return n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), seed)})


def spread(n, **more):
    return n("InstanceOnPoints", {"Points": points(n), "Instance": grid(n, 2, 3), "Rotation": turned(n), "Scale": rand(n, (0.5, 0.5, 0.5), (2, 2, 2), 31), **more})


HALF = lambda n: n("FunctionNodeRandomValue", {"Probability": 0.5, "Seed": 77}, data_type="BOOLEAN")
ME = {"none": None, "all": True, "half": HALF}

def beside(n, c):
    """What gives nothing is joined with a mesh, as an object without any geometry cannot be written down"""
    return n("JoinGeometry", {0: [c, grid(n, 2, 2)]})


case("on_points", lambda n: spread(n))
case("on_mesh", lambda n: n("InstanceOnPoints", {"Points": stored(n, n("MeshCube", {"Size": (1, 2, 3)}), {"weight": rand(n, 0, 1, 5, "FLOAT")}), "Instance": grid(n, 2, 2)}))
case("on_curve", lambda n: n("InstanceOnPoints", {"Points": n("CurvePrimitiveCircle", {"Resolution": 5}), "Instance": grid(n, 2, 2)}))
case("on_all", lambda n: n("InstanceOnPoints", {"Points": n("JoinGeometry", {0: [points(n, 3), n("MeshLine", {"Count": 4}), n("CurvePrimitiveCircle", {"Resolution": 5})]}), "Instance": grid(n, 2, 2), "Scale": rand(n, (0.5, 0.5, 0.5), (2, 2, 2), 31)}))
case("on_instances", lambda n: n("RealizeInstances", {0: beside(n, n("InstanceOnPoints", {"Points": spread(n), "Instance": grid(n, 2, 2)}))}))
case("selected", lambda n: spread(n, Selection=HALF(n)))
case("euler", lambda n: spread(n, Rotation=rand(n, (-3, -3, -3), (3, 3, 3), 8)))
case("one_scale", lambda n: spread(n, Scale=rand(n, 0.2, 2, 8, "FLOAT")))
case("mirrored", lambda n: spread(n, Scale=rand(n, (-1, -1, -1), (1, 1, 1), 8)))
case("no_instance", lambda n: n("RealizeInstances", {0: beside(n, n("InstanceOnPoints", {"Points": points(n)}))}))
case("no_points", lambda n: beside(n, n("InstanceOnPoints", {"Instance": grid(n, 2, 2)})))
case("whole", lambda n: spread(n, Instance=several(n)))
case("picked", lambda n: spread(n, Instance=several(n), **{"Pick Instance": True}))
case("picked_by", lambda n: spread(n, Instance=several(n), **{"Pick Instance": True, "Instance Index": rand(n, -4, 7, 40, "INT")}))
case("picked_half", lambda n: spread(n, Instance=several(n), **{"Pick Instance": HALF(n), "Instance Index": rand(n, -4, 7, 40, "INT")}))
case("picked_two", lambda n: spread(n, Instance=several(n), **{"Pick Instance": True, "Instance Index": rand(n, 0, 1, 40, "INT")}))
case("picked_mixed", lambda n: spread(n, Instance=n("JoinGeometry", {0: [several(n), grid(n, 5, 5)]}), **{"Pick Instance": True, "Instance Index": rand(n, 0, 2, 40, "INT")}))
case("picked_mesh", lambda n: n("RealizeInstances", {0: beside(n, spread(n, Instance=grid(n, 5, 5), **{"Pick Instance": True}))}))
case("picked_nested", lambda n: spread(n, Instance=n("InstanceOnPoints", {"Points": points(n, 3, 9), "Instance": several(n), "Pick Instance": True, "Scale": (0.5, 0.5, 0.5)}), **{"Pick Instance": True}))

for local in [True, False]:
    for sel, by in ME.items():
        w = f"_{'local' if local else 'global'}_{sel}"
        with_sel = lambda n, by=by: {} if by is None else {"Selection": by if by is True else by(n)}
        case("translate" + w, lambda n: n("TranslateInstances", {"Instances": spread(n), "Translation": rand(n, (-1, -1, -1), (1, 1, 1), 60), "Local Space": local, **with_sel(n)}))
        case("rotate" + w, lambda n: n("RotateInstances", {"Instances": spread(n), "Rotation": turned(n, 61), "Pivot Point": rand(n, (-1, -1, -1), (1, 1, 1), 62), "Local Space": local, **with_sel(n)}))
        case("scale" + w, lambda n: n("ScaleInstances", {"Instances": spread(n), "Scale": rand(n, (-0.5, 0.5, 0.5), (2, 2, 2), 63), "Center": rand(n, (-1, -1, -1), (1, 1, 1), 64), "Local Space": local, **with_sel(n)}))
    case(f"rotate_plain_{local}", lambda n: n("RotateInstances", {"Instances": spread(n), "Rotation": (0.4, 0.2, 1), "Local Space": local}))
    case(f"rotate_mirrored_{local}", lambda n: n("RotateInstances", {"Instances": spread(n, Scale=rand(n, (-1, -1, -1), (1, 1, 1), 8)), "Rotation": (0.4, 0.2, 1), "Pivot Point": (0.3, 0.2, 0.1), "Local Space": local}))
# Each input may differ from one instance to the next, the space too
case("mixed_space", lambda n: n("ScaleInstances", {"Instances": n("RotateInstances", {"Instances": n("TranslateInstances", {"Instances": spread(n), "Translation": (0.5, 0.2, 1), "Local Space": HALF(n)}), "Rotation": (0.4, 0.2, 1), "Local Space": HALF(n)}), "Scale": (1, 2, 0.5), "Local Space": HALF(n)}))

for name, more in {"plain": lambda n: {}, "half": lambda n: {"Selection": HALF(n)}, "moved": lambda n: {"Position": rand(n, (-1, -1, -1), (1, 1, 1), 60), "Radius": rand(n, 0, 1, 61, "FLOAT")}}.items():
    case("to_points_" + name, lambda n: n("InstancesToPoints", {"Instances": spread(n), **more(n)}))
case("to_points_none", lambda n: beside(n, n("InstancesToPoints", {"Instances": points(n)})))
case("to_points_mixed", lambda n: n("InstancesToPoints", {"Instances": n("JoinGeometry", {0: [spread(n), points(n, 3), grid(n, 2, 2)]})}))


def read(n, c, domain="INSTANCE"):
    r, s = n("InputInstanceRotation"), n("InputInstanceScale")
    return stored(n, c, {"rotation": r, "scale": s, "place": n("InputPosition"), "number": n("InputIndex"), "the_id": n("InputID"), "size": n("InputRadius"), "facing": n("InputNormal")}, domain)


case("read", lambda n: read(n, spread(n)))
case("read_mirrored", lambda n: read(n, spread(n, Scale=rand(n, (-1, -1, -1), (1, 1, 1), 8))))
for local in [True, False]:
    case(f"read_sheared_{local}", lambda n: read(n, n("ScaleInstances", {"Instances": spread(n), "Scale": rand(n, (-0.5, 0.5, 0.5), (2, 2, 2), 63), "Local Space": local})))
case("read_points", lambda n: read(n, points(n), "POINT"))
case("read_mesh", lambda n: read(n, n("MeshCube"), "POINT"))
case("moved", lambda n: n("SetPosition", {"Geometry": spread(n), "Selection": HALF(n), "Offset": rand(n, (-1, -1, -1), (1, 1, 1), 60)}))
case("ids", lambda n: read(n, n("SetID", {"Geometry": spread(n), "ID": rand(n, 0, 99, 9, "INT")})))
case("ids_carried", lambda n: spread(n, Points=n("SetID", {"Geometry": points(n), "ID": rand(n, 0, 99, 9, "INT")})))
