# Materials picked and replaced, attributes removed by name, boxes around geometry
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

mats = [bpy.data.materials.new(x) for x in ("Red", "Green", "Blue")]
red, green, blue = mats


def slotted(name, slots, index, make):
    """A row of four faces with these slots and material numbers"""
    me = bpy.data.meshes.new(name)
    me.from_pydata([(x, y, 0) for x in range(5) for y in range(2)], [], [(2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1) for i in range(4)])
    for m in slots:
        me.materials.append(m)
    for p, i in zip(me.polygons, index):
        p.material_index = i
    case(name, lambda n: make(n, n("NodeGroupInput")), me)


def used(n, c, material):
    for d in DOMAINS:
        c = stored(n, c, {"on_" + d: n("MaterialSelection", {0: material})}, d)
    return c


some_slots = {"three": ([red, green, blue], [0, 1, 2, 1]), "none": ([], [0, 0, 0, 0]), "none_high": ([], [0, 1, 2, 0]), "empty": ([None, red], [0, 1, 0, 5]), "twice": ([red, green, red], [2, 1, 0, 7]), "past": ([red, green], [0, 1, 2, 9])}
for k, (slots, index) in some_slots.items():
    slotted("select_" + k, slots, index, lambda n, g: used(n, g, red))
    slotted("select_last_" + k, slots, index, lambda n, g: used(n, g, green))
    slotted("select_no_material_" + k, slots, index, lambda n, g: used(n, g, None))
    slotted("replace_" + k, slots, index, lambda n, g: n("ReplaceMaterial", {0: g, 1: red, 2: blue}))
    slotted("replace_nothing_" + k, slots, index, lambda n, g: n("ReplaceMaterial", {0: g, 1: None, 2: blue}))
    slotted("replace_away_" + k, slots, index, lambda n, g: n("ReplaceMaterial", {0: g, 1: red, 2: None}))
    slotted("index_" + k, slots, index, lambda n, g: n("SetMaterialIndex", {0: g, "Selection": some(n, 3, 0.5), "Material Index": rand(n, 0, 3, 1, "INT")}))
    slotted("index_negative_" + k, slots, index, lambda n, g: n("SetMaterialIndex", {0: g, "Material Index": -1}))
case("select_loose", lambda n: used(n, n("SetMaterial", {0: shape(n), "Selection": some(n, 8), "Material": red}), red))
case("select_points", lambda n: stored(n, n("Points", {"Count": 3}), {"on": n("MaterialSelection", {0: red})}))


def instances(n, what, count=4):
    at = n("Points", {"Count": count, "Position": rand(n, (-3, -3, -3), (3, 3, 3), 7)})
    turn = n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), 5)})
    return n("InstanceOnPoints", {"Points": at, "Instance": what, "Rotation": turn, "Scale": rand(n, (0.5, 0.5, 0.5), (2, 2, 2), 8)})


case("replace_inside", lambda n: n("ReplaceMaterial", {0: instances(n, n("SetMaterial", {0: n("MeshCube"), "Material": red})), 1: red, 2: blue}))
case("index_inside", lambda n: n("SetMaterialIndex", {0: instances(n, n("SetMaterial", {0: n("MeshCube"), "Material": red})), "Material Index": 2}))


def dressed(n):
    c = stored(n, shape(n), {"wood": rand(n, 0, 1, 1, "FLOAT"), "wood_a": rand(n, 0, 1, 1, "FLOAT"), "wood_ab": rand(n, 0, 1, 1, "FLOAT"), "Wood": n("InputIndex"), "a*": n("InputIndex"), "id": n("InputIndex")})
    c = stored(n, c, {"face_wood": n("InputIndex")}, "FACE")
    return n("SetMaterialIndex", {0: c, "Material Index": 1})


for name in ["wood", "Wood", "nowhere", "", "id", "position", "material_index", "sharp_face", "radius"]:
    case("remove_" + name, lambda n: n("RemoveAttribute", {0: dressed(n), "Name": name}))
for name in ["wood*", "*wood", "w*a", "*", "wo*d", "*o*", "a*", "nowhere*", "wood", "a**", "**", "w*o*a*"]:
    case("remove_like_" + name, lambda n: n("RemoveAttribute", {0: dressed(n), "Pattern Mode": "Wildcard", "Name": name}))
case("remove_two_parts", lambda n: n("RemoveAttribute", {0: stored(n, n("JoinGeometry", {0: [shape(n), n("Points", {"Count": 3}), n("CurvePrimitiveLine")]}), {"wood": n("InputIndex")}), "Name": "wood"}))
case("remove_inside", lambda n: n("RemoveAttribute", {0: instances(n, stored(n, n("MeshCube"), {"wood": n("InputIndex")})), "Name": "wood"}))
case("remove_of_instances", lambda n: n("RemoveAttribute", {0: stored(n, instances(n, stored(n, n("MeshCube"), {"wood": n("InputIndex")})), {"wood": n("InputIndex")}, "INSTANCE"), "Name": "wood"}))
for name in ["radius", "id", "position"]:
    case("remove_point_" + name, lambda n: n("RemoveAttribute", {0: n("SetID", {0: n("Points", {"Count": 3, "Radius": 0.5})}), "Name": name}))
for name in ["radius", "cyclic", "resolution", "tilt", "handle_left", "curve_type"]:
    case("remove_curve_" + name, lambda n: n("RemoveAttribute", {0: n("SetSplineResolution", {0: n("SetSplineCyclic", {0: n("SetCurveRadius", {0: n("CurvePrimitiveBezierSegment"), "Radius": 0.5}), "Cyclic": True}), "Resolution": 5}), "Name": name}))


def box(n, g, **more):
    b = n("BoundBox", {0: g, **more})
    end = n("Points", {"Count": 1})
    return n("JoinGeometry", {0: [stored(n, end, {"min": b.outputs[1], "max": b.outputs[2]}), b.outputs[0]]})


dots = lambda n: n("Points", {"Count": 9, "Position": rand(n, (-3, -3, -3), (3, 3, 3), 7), "Radius": rand(n, 0, 1, 8, "FLOAT")})
curve = lambda n: n("SetCurveRadius", {0: n("CurvePrimitiveBezierSegment", {1: (-1, 0, 0), 2: (-0.5, 1.5, 1), 3: (0, -2, 0), 4: (1, 0, 0.5)}), "Radius": 0.2})
things = {"mesh": shape, "points": dots, "curve": curve, "empty": lambda n: n("MeshGrid", {"Vertices X": 0}), "one": lambda n: n("MeshLine", {"Count": 1}), "flat": lambda n: n("MeshGrid"), "all": lambda n: n("JoinGeometry", {0: [shape(n), dots(n), curve(n)]}),
          "instances": lambda n: instances(n, n("MeshCube")), "with_instances": lambda n: n("JoinGeometry", {0: [instances(n, dots(n)), shape(n)]}), "deep": lambda n: instances(n, instances(n, curve(n), 2), 3), "no_instances": lambda n: instances(n, n("MeshCube"), 0), "no_radius": lambda n: n("MeshToPoints", {0: n("MeshCube")}),
          "poly": lambda n: n("SetCurveRadius", {0: n("CurvePrimitiveLine", {1: (1, 2, 3)}), "Radius": 0.3})}
for k, make in things.items():
    case("box_" + k, lambda n: box(n, make(n)))
    case("box_centers_" + k, lambda n: box(n, make(n), **{"Use Radius": False}))
for r in [True, False]:
    case(f"instance_bounds_{r}", lambda n: stored(n, n("JoinGeometry", {0: [instances(n, n("MeshCube")), instances(n, dots(n)), instances(n, curve(n)), instances(n, instances(n, n("MeshCone")))]}), outs(n("InputInstanceBounds", {0: r})), "INSTANCE"))
case("index_read", lambda n: stored(n, n("SetMaterialIndex", {0: n("MeshCube"), "Material Index": rand(n, -3, 3, 1, "INT")}), {"i": n("InputMaterialIndex")}, "FACE"))
bare = bpy.data.curves.new("Bare", "CURVE")
bare.dimensions = "3D"
bare.splines.new("POLY").points.add(2)
case("box_bare_curve", lambda n: box(n, n("RemoveAttribute", {0: n("NodeGroupInput"), "Name": "radius"})), bare)
case("box_bare_points", lambda n: box(n, n("RemoveAttribute", {0: n("Points", {"Count": 2, "Radius": 0.5}), "Name": "radius"})))


def captured(n):
    keep = n("CaptureAttribute", {0: n("MeshCube")})
    keep.capture_items.new("INT", "i")
    keep.id_data.links.new(n("InputIndex").outputs[0], keep.inputs["i"])
    return stored(n, n("RemoveAttribute", {0: keep, "Pattern Mode": "Wildcard", "Name": "*"}), {"i": keep.outputs["i"]})


case("remove_all_captured", captured)
