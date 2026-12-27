# For Each Element zones: what an element has, what is joined of what is made of each, and the values that go back
import bpy


def case(name, make, data=None):
    """An object whose geometry nodes give what make returns: n(type, {input: value or socket}, setting=...) adds a node to the tree n.g"""
    ob = bpy.data.objects.new(name, data or bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    def n(kind, inputs={}, **settings):
        node = g.nodes.new(kind if "Node" in kind else "GeometryNode" + kind)
        for k, v in settings.items():
            setattr(node, k, v)
        fill(g, node, inputs)
        return node

    n.g = g
    out = make(n)
    g.links.new(out if isinstance(out, bpy.types.NodeSocket) else out.outputs[0], n("NodeGroupOutput").inputs[0])
    ob.modifiers.new("GN", "NODES").node_group = g
    return ob


def fill(g, node, inputs):
    for k, v in inputs.items():
        s = node.inputs[k] if isinstance(k, int) else next(s for s in node.inputs if s.enabled and k in (s.identifier, s.name))
        for x in v if isinstance(v, list) else [v]:
            if isinstance(x, bpy.types.Node):
                x = x.outputs[0]
            if isinstance(x, bpy.types.NodeSocket):
                g.links.new(x, s)
            else:
                s.default_value = x


KINDS = {"VECTOR": "FLOAT_VECTOR", "VALUE": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "ROTATION": "QUATERNION", "MATRIX": "FLOAT4X4", "RGBA": "FLOAT_COLOR"}
ITEMS = {"VECTOR": "VECTOR", "VALUE": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "ROTATION": "ROTATION", "MATRIX": "MATRIX", "RGBA": "RGBA", "GEOMETRY": "GEOMETRY"}


def sock(v):
    return v if isinstance(v, bpy.types.NodeSocket) else v.outputs[0]


def stored(n, c, values, domain="POINT"):
    """Values kept under names, each of the type of its socket"""
    for name, v in values.items():
        v = sock(v)
        c = n("StoreNamedAttribute", {"Geometry": c, "Name": name, "Value": v}, data_type=KINDS[v.type], domain=domain)
    return c


def rand(n, a, b, seed=0, kind="FLOAT_VECTOR"):
    return n("FunctionNodeRandomValue", {"Min": a, "Max": b, "Seed": seed}, data_type=kind).outputs[0]


def each(n, geo, body, domain="POINT", selection=None, inputs={}, generated=("GEOMETRY",), main=(), domains=()):
    """A For Each Element zone: body(index, element, items) gives the values of its Generation items and of its main items, G0 on and M0 on"""
    end = n("GeometryNodeForeachGeometryElementOutput", domain=domain)
    start = n("GeometryNodeForeachGeometryElementInput")
    start.pair_with_output(end)
    for name, v in inputs.items():
        end.input_items.new(ITEMS[sock(v).type], name)
    end.generation_items.clear()
    for i, t in enumerate(generated):
        end.generation_items.new(t, f"G{i}")
    for i, d in enumerate(domains):
        end.generation_items[i].domain = d
    for i, t in enumerate(main):
        end.main_items.new(t, f"M{i}")
    fill(n.g, start, {"Geometry": geo, **({} if selection is None else {"Selection": selection}), **inputs})
    made, back = body(start.outputs["Index"], start.outputs.get("Element"), {k: start.outputs[k] for k in inputs})
    fill(n.g, end, {f"G{i}": v for i, v in enumerate(made) if v is not None})
    fill(n.g, end, {f"M{i}": v for i, v in enumerate(back) if v is not None})
    return end


def mixed(n):
    """Every kind of part, with numbers on each domain"""
    mesh = n("MeshGrid", {"Size X": 2, "Size Y": 1, "Vertices X": 3, "Vertices Y": 2})
    mesh = stored(n, mesh, {"i": n("InputIndex")})
    mesh = stored(n, mesh, {"f": n("InputIndex")}, "FACE")
    mesh = stored(n, mesh, {"e": n("InputIndex")}, "EDGE")
    pts = stored(n, n("Points", {"Count": 2, "Position": (5, 0, 0)}), {"i": n("InputIndex")})
    line = stored(n, n("MeshToCurve", {"Mesh": n("MeshLine", {"Count": 3})}), {"i": n("InputIndex")})
    line = stored(n, line, {"c": n("InputIndex")}, "CURVE")
    inst = n("InstanceOnPoints", {"Points": n("Points", {"Count": 2, "Position": (0, 7, 0)}), "Instance": n("MeshLine", {"Count": 2})})
    inst = stored(n, inst, {"q": n("InputIndex")}, "INSTANCE")
    return n("JoinGeometry", {0: [mesh.outputs[0], pts.outputs[0], line.outputs[0], inst.outputs[0]]})


def kv(n): return n("InputIndex")


def laden(n):
    """A mesh with attributes of every type, and with those Blender has a meaning for"""
    m = n("MeshGrid", {"Size X": 2, "Size Y": 1, "Vertices X": 3, "Vertices Y": 2})
    m = n("StoreNamedAttribute", {0: m, "Name": "uv", "Value": n("InputPosition")}, data_type="FLOAT2", domain="CORNER")
    m = n("StoreNamedAttribute", {0: m, "Name": "byte", "Value": (0.2, 0.4, 0.6, 1)}, data_type="BYTE_COLOR", domain="CORNER")
    m = n("StoreNamedAttribute", {0: m, "Name": "small", "Value": kv(n)}, data_type="INT8", domain="POINT")
    m = n("StoreNamedAttribute", {0: m, "Name": "crease_edge", "Value": kv(n)}, data_type="FLOAT", domain="EDGE")
    m = n("StoreNamedAttribute", {0: m, "Name": "radius", "Value": kv(n)}, data_type="FLOAT", domain="POINT")
    m = n("StoreNamedAttribute", {0: m, "Name": "tilt", "Value": kv(n)}, data_type="FLOAT", domain="POINT")
    m = n("StoreNamedAttribute", {0: m, "Name": "id", "Value": kv(n)}, data_type="INT", domain="POINT")
    m = n("StoreNamedAttribute", {0: m, "Name": "material_index", "Value": kv(n)}, data_type="INT", domain="FACE")
    m = n("StoreNamedAttribute", {0: m, "Name": "sharp_face", "Value": True}, data_type="BOOLEAN", domain="FACE")
    m = n("StoreNamedAttribute", {0: m, "Name": "sharp_edge", "Value": True}, data_type="BOOLEAN", domain="EDGE")
    m = n("StoreNamedAttribute", {0: m, "Name": "flag", "Value": kv(n)}, data_type="BOOLEAN", domain="EDGE")
    m = n("StoreNamedAttribute", {0: m, "Name": "turn", "Value": (0.1, 0.2, 0.3)}, data_type="QUATERNION", domain="FACE")
    return m


def bez(n):
    c = n("CurvePrimitiveBezierSegment", {"Resolution": 5})
    c = n("SetCurveTilt", {0: c, "Tilt": 0.5})
    c = n("SetCurveRadius", {0: c, "Radius": 0.7})
    c = n("SetSplineResolution", {0: c, "Resolution": 7})
    c = n("StoreNamedAttribute", {0: c, "Name": "cyclic", "Value": True}, data_type="BOOLEAN", domain="CURVE")
    c = n("StoreNamedAttribute", {0: c, "Name": "id", "Value": 8}, data_type="INT", domain="POINT")
    c = n("StoreNamedAttribute", {0: c, "Name": "cid", "Value": 8}, data_type="INT", domain="CURVE")
    return c


def probe(d):
    def make(n):
        z = each(n, mixed(n), lambda i, el, it: ((stored(n, el, {"idx": i, "p": it["P"]}, "INSTANCE" if d == "INSTANCE" else "CURVE" if d == "CURVE" else "POINT"),), (i,)), domain=d, inputs={"P": n("InputPosition")}, main=("INT",))
        return z.outputs["G0"]
    return make


for d in ["POINT", "EDGE", "FACE", "CURVE", "INSTANCE"]:
    case("gen " + d, probe(d))


def order(d):
    def make(n):
        def body(i, el, it):
            line = n("MeshLine", {"Count": n("FunctionNodeIntegerMath", {0: i, 1: 2}), "Start Location": it["P"]})
            return (stored(n, line, {"idx": i}),), ()
        z = each(n, mixed(n), body, domain=d, inputs={"P": n("InputPosition")}, selection=n("FunctionNodeCompare", {"A": n("InputIndex"), "B": 0}, data_type="INT", operation="NOT_EQUAL"))
        return z.outputs["G0"]
    return make


case("order POINT", order("POINT"))

# main values: what the unselected have; a field given to a main item; all on the given geometry
def mains(d):
    def make(n):
        def body(i, el, it):
            return (el,), (n("FunctionNodeIntegerMath", {0: i, 1: 100}), n("InputPosition"), it["P"])
        z = each(n, mixed(n), body, domain=d, inputs={"P": n("InputPosition")}, main=("INT", "VECTOR", "VECTOR"), selection=n("FunctionNodeCompare", {"A": n("InputIndex"), "B": 0}, data_type="INT", operation="NOT_EQUAL"))
        return stored(n, z.outputs[0], {"m0": z.outputs["M0"], "m1": z.outputs["M1"], "m2": z.outputs["M2"]}, d)
    return make


for d in ["POINT", "EDGE", "FACE", "CORNER", "CURVE", "INSTANCE"]:
    case("main " + d, mains(d))

# Generated fields, before and after a geometry, on domains
def fields(n):
    def body(i, el, it):
        grid = n("MeshGrid", {"Vertices X": n("FunctionNodeIntegerMath", {0: i, 1: 2}), "Vertices Y": 2})
        return (n("InputPosition"), grid, n("InputPosition"), n("InputIndex"), i, n("Points", {"Count": 2}), n("InputIndex")), ()
    z = each(n, n("MeshLine", {"Count": 3}), body, generated=("VECTOR", "GEOMETRY", "VECTOR", "INT", "INT", "GEOMETRY", "INT"), domains=("POINT", "POINT", "POINT", "FACE", "EDGE", "POINT", "POINT"))
    a = stored(n, z.outputs["G1"], {"v0": z.outputs["G0"], "v": z.outputs["G2"], "f": z.outputs["G3"], "e": z.outputs["G4"], "h": z.outputs["G6"]})
    a = stored(n, a, {"ff": z.outputs["G3"]}, "FACE")
    a = stored(n, a, {"ee": z.outputs["G4"]}, "EDGE")
    b = stored(n, z.outputs["G5"], {"v0": z.outputs["G0"], "v": z.outputs["G2"], "f": z.outputs["G3"], "h": z.outputs["G6"]})
    return n("JoinGeometry", {0: [a.outputs[0], b.outputs[0]]})


case("fields", fields)


def ided(n, g, d="POINT"):
    return stored(n, g, {"id": n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 50})}, d)


# ids: of the source elements, of what is made, of both
def ids(own, src):
    def make(n):
        pts = n("Points", {"Count": 3, "Position": n("InputIndex"), "Radius": 0.5})
        if src: pts = ided(n, pts)
        def body(i, el, it):
            line = n("MeshLine", {"Count": 2})
            return (ided(n, line) if own else line, n("InputID"), n("InputRadius")), ()
        z = each(n, pts, body, generated=("GEOMETRY", "INT", "FLOAT"))
        return stored(n, z.outputs["G0"], {"wasid": z.outputs["G1"], "wasr": z.outputs["G2"]})
    return make


for own in (0, 1):
    for src in (0, 1):
        case(f"ids {own}{src}", ids(own, src))

# instances made, with a field of the instances, and one of the points; attributes of the element on them; a bundle
def insts(n):
    pts = stored(n, n("Points", {"Count": 2, "Position": n("InputIndex")}), {"a": n("InputIndex")})
    def body(i, el, it):
        inst = n("InstanceOnPoints", {"Points": n("Points", {"Count": 2}), "Instance": n("MeshLine", {"Count": 2})})
        inst = n("JoinGeometry", {0: [inst.outputs[0], n("MeshCircle", {"Vertices": 3}).outputs[0]]})
        return (inst, i, i), ()
    z = each(n, pts, body, generated=("GEOMETRY", "INT", "INT"), domains=("POINT", "INSTANCE", "POINT"))
    g = stored(n, z.outputs["G0"], {"inst": z.outputs["G1"]}, "INSTANCE")
    return stored(n, g, {"pt": z.outputs["G2"]}, "POINT")


case("instances", insts)

# an attribute captured before, read on what is made; the element's position
def captured(n):
    pts = n("Points", {"Count": 3, "Position": n("InputIndex")})
    cap = n("GeometryNodeCaptureAttribute", {"Geometry": pts})
    cap.capture_items.new("INT", "V")
    fill(n.g, cap, {"V": n("InputIndex")})
    z = each(n, cap.outputs[0], lambda i, el, it: ((n("MeshLine", {"Count": 2}),), ()))
    return stored(n, z.outputs["G0"], {"cap": cap.outputs["V"]})


case("captured", captured)

# what main values of the unselected are, of every kind; fields read inside
def kinds(n):
    pts = n("MeshLine", {"Count": 3})
    values = [rand(n, (0, 0, 0), (1, 1, 1)), n("FunctionNodeRandomValue", {"Seed": 3}, data_type="FLOAT").outputs[0], n("FunctionNodeEulerToRotation", {0: rand(n, (0, 0, 0), (1, 1, 1))}).outputs[0], n("FunctionNodeCombineTransform", {0: rand(n, (0, 0, 0), (1, 1, 1))}).outputs[0], n("ShaderNodeCombineXYZ").outputs[0]]
    items = {k: v for k, v in zip("vfrm", values)}
    z = each(n, pts, lambda i, el, it: ((), [it[k] for k in "vfrm"] + [it["v"]]), generated=(), main=("VECTOR", "FLOAT", "ROTATION", "MATRIX", "RGBA"), inputs=items, selection=n("FunctionNodeCompare", {"A": n("InputIndex"), "B": 1}, data_type="INT", operation="NOT_EQUAL"))
    return stored(n, z.outputs[0], {f"m{i}": z.outputs[f"M{i}"] for i in range(5)})


case("kinds", kinds)


def every(n, own):
    """One of each kind of part, with values of its own under names the elements have too"""
    mesh = n("MeshGrid", {"Size X": 2, "Size Y": 1, "Vertices X": 2, "Vertices Y": 2})
    pts = n("Points", {"Count": 2})
    line = n("MeshToCurve", {"Mesh": n("MeshLine", {"Count": 2})})
    inst = n("InstanceOnPoints", {"Points": n("Points", {"Count": 1}), "Instance": n("MeshLine", {"Count": 2})})
    if own:
        mesh = stored(n, stored(n, mesh, {"i": n("InputPosition")}), {"f": n("InputIndex")}, "FACE")
        pts = stored(n, pts, {"i": n("ShaderNodeValue")})
        line = stored(n, stored(n, line, {"i": n("InputIndex")}, "CURVE"), {"c": n("InputIndex")}, "POINT")
        inst = stored(n, inst, {"q": n("InputPosition"), "i": n("InputPosition")}, "INSTANCE")
    return n("JoinGeometry", {0: [mesh.outputs[0], pts.outputs[0], line.outputs[0], inst.outputs[0]]})


def spread(d, own):
    def make(n):
        name = n("GeometryNodeInputNamedAttribute", {"Name": "c" if d == "CURVE" else "q" if d == "INSTANCE" else "f"}, data_type="INT")
        z = each(n, mixed(n), lambda i, el, it: ((every(n, own), name), ()), domain=d, generated=("GEOMETRY", "INT"), domains=("POINT", "INSTANCE" if d == "INSTANCE" else "POINT"),
          selection=n("FunctionNodeCompare", {"A": n("InputIndex"), "B": 2}, data_type="INT", operation="LESS_THAN"))
        return stored(n, z.outputs["G0"], {"was": z.outputs["G1"]}, "INSTANCE" if d == "INSTANCE" else "POINT")
    return make


for d in ["POINT", "EDGE", "FACE", "CORNER", "CURVE", "INSTANCE"]:
    for own in (0, 1):
        case(f"spread {d} {own}", spread(d, own))


def element(src, d, body):
    return lambda n: each(n, src(n), lambda i, el, it: ((body(n, el),), ()), domain=d).outputs["G0"]


for d in ["POINT", "EDGE", "FACE"]:
    case("element mesh " + d, element(laden, d, lambda n, el: el))
    case("onto points mesh " + d, element(laden, d, lambda n, el: n("Points", {"Count": 1})))
case("onto points mesh CORNER", element(laden, "CORNER", lambda n, el: n("Points", {"Count": 1})))
for d in ["POINT", "CURVE"]:
    case("element curve " + d, element(bez, d, lambda n, el: el))
    case("onto points curve " + d, element(bez, d, lambda n, el: n("Points", {"Count": 1})))
    case("onto poly curve " + d, element(bez, d, lambda n, el: n("MeshToCurve", {"Mesh": n("MeshLine", {"Count": 2})})))


def through(src, d, body, count):
    return lambda n: each(n, src(n), lambda i, el, it: ((body(n),), ()), domain=d, selection=n("FunctionNodeCompare", {"A": n("InputIndex"), "B": count}, data_type="INT", operation="LESS_THAN")).outputs["G0"]


def cloud(n):
    p = n("Points", {"Count": 4, "Position": (1, 2, 3), "Radius": 0.3})
    p = n("StoreNamedAttribute", {0: p, "Name": "id", "Value": 8}, data_type="INT", domain="POINT")
    p = n("StoreNamedAttribute", {0: p, "Name": "tilt", "Value": 8}, data_type="FLOAT", domain="POINT")
    p = n("StoreNamedAttribute", {0: p, "Name": "cyclic", "Value": True}, data_type="BOOLEAN", domain="POINT")
    p = n("StoreNamedAttribute", {0: p, "Name": "resolution", "Value": 1.5}, data_type="FLOAT", domain="POINT")
    p = n("StoreNamedAttribute", {0: p, "Name": "handle_left", "Value": (1,2,3)}, data_type="FLOAT_VECTOR", domain="POINT")
    p = n("StoreNamedAttribute", {0: p, "Name": "nurbs_weight", "Value": 3}, data_type="FLOAT", domain="POINT")
    p = n("StoreNamedAttribute", {0: p, "Name": "instance_transform", "Value": 3}, data_type="FLOAT", domain="POINT")
    return p


grid = lambda n: n("MeshGrid", {"Vertices X": 2, "Vertices Y": 2})
line = lambda n: n("MeshToCurve", {"Mesh": n("MeshLine", {"Count": 2})})
inst = lambda n: n("InstanceOnPoints", {"Points": n("Points", {"Count": 1}), "Instance": n("MeshLine", {"Count": 2})})
bare = lambda n: n("PointsToVertices", {0: n("Points", {"Count": 1})})
for s, d, src in (("mesh", "FACE", laden), ("curve", "CURVE", bez), ("points", "POINT", cloud), ("mesh", "POINT", laden)):
    for t, make in (("mesh", grid), ("curve", line), ("inst", inst), ("bare", bare)):
        for c in (1, 2):
            if c == 1 or t == "curve": case(f"{s} {d} to {t} {c}", through(src, d, make, c))

# where a mesh's attributes go in an element, seen on one element with a value of its own at each corner, edge and face
def mesh(n):
    m = n("MeshGrid", {"Size X": 2, "Size Y": 1, "Vertices X": 3, "Vertices Y": 2})
    for d in ("POINT", "EDGE", "FACE", "CORNER"):
        m = stored(n, m, {"on_" + d: n("InputIndex"), "flag_" + d: n("FunctionNodeRandomValue", {"Seed": 3}, data_type="BOOLEAN").outputs[0], "turn_" + d: n("FunctionNodeEulerToRotation", {0: rand(n, (0,0,0), (3,3,3))})}, d)
    # a loose edge and a loose vertex
    return n("JoinGeometry", {0: [m.outputs[0], n("MeshLine", {"Count": 2}).outputs[0], n("PointsToVertices", {0: n("Points")}).outputs[0]]})


for d in ["POINT", "EDGE", "FACE"]:
    case("el " + d, lambda n: each(n, mesh(n), lambda i, el, it: ((el,), ()), domain=d).outputs["G0"])

# several rounds that make curves with ids on the curves
case("join", lambda n: n("JoinGeometry", {0: [n("StoreNamedAttribute", {0: n("MeshToCurve", {0: n("MeshLine", {"Count": 2})}), "Name": "id", "Value": 4}, data_type="INT", domain="CURVE").outputs[0] for _ in range(2)]}))

# main values where a later part has more elements than the first, and other selections in each
def back(n):
    m = stored(n, n("MeshLine", {"Count": 3}), {"at": n("InputIndex")})
    p = n("Points", {"Count": 9, "Position": n("InputIndex")})
    c = n("MeshToCurve", {"Mesh": n("MeshLine", {"Count": 5, "Start Location": (9, 0, 0)})})
    g = n("JoinGeometry", {0: [m.outputs[0], p.outputs[0], c.outputs[0]]})
    z = each(n, g, lambda i, el, it: ((), (i, it["P"], it["R"])), generated=(), main=("INT", "VECTOR", "INT"), inputs={"P": n("InputPosition"), "R": rand(n, 0, 1000, 0, "INT")}, selection=n("FunctionNodeRandomValue", {"Seed": 5, "Probability": 0.7}, data_type="BOOLEAN").outputs[0])
    return stored(n, z.outputs[0], {"m0": z.outputs["M0"], "m1": z.outputs["M1"], "m2": z.outputs["M2"]})


case("back", back)


def nested(n):
    """instances in instances, and fields of the generated on every domain"""
    line = n("MeshLine", {"Count": 2})
    def body(i, el, it):
        a = n("InstanceOnPoints", {"Points": n("Points", {"Count": 2}), "Instance": n("MeshGrid", {"Vertices X": 3, "Vertices Y": 2})})
        b = n("InstanceOnPoints", {"Points": n("Points", {"Count": 2}), "Instance": a})
        j = n("FunctionNodeIntegerMath", {0: i, 1: n("InputIndex")})
        return (b, j, j, j, j), ()
    z = each(n, line, body, generated=("GEOMETRY",) + ("INT",) * 4, domains=("POINT", "POINT", "FACE", "INSTANCE", "CORNER"))
    g = z.outputs["G0"]
    for k, d in ((1, "POINT"), (2, "FACE"), (3, "INSTANCE"), (4, "CORNER")): g = stored(n, g, {f"g{k}": z.outputs[f"G{k}"]}, d)
    return g


case("nested", nested)


def twob(n):
    """Bundles: several rounds, each with its own, and another item in the source's"""
    def bun(**k):
        b = n("NodeCombineBundle")
        for name in k: b.bundle_items.new("INT", name)
        fill(n.g, b, k)
        return b
    pts = n("SetGeometryBundle", {0: n("Points", {"Count": 2}), "Bundle": bun(x=7, y=1)})
    z = each(n, pts, lambda i, el, it: ((n("SetGeometryBundle", {0: n("Points"), "Bundle": bun(x=i, z=i)}),), ()), selection=n("FunctionNodeCompare", {"A": n("InputIndex"), "B": 5}, data_type="INT", operation="LESS_THAN"))
    got = n("GetGeometryBundle", {0: z.outputs["G0"]})
    s = n("NodeSeparateBundle", {0: got.outputs["Bundle"]})
    for k in "xyz": s.bundle_items.new("INT", k)
    return stored(n, n("Points"), {k: s.outputs[k] for k in "xyz"})


case("bundles", twob)


def twice(n):
    """A zone in a zone, whose inner rounds read both"""
    def outer(i, el, it):
        def inner(j, el2, it2):
            line = n("MeshLine", {"Count": n("FunctionNodeIntegerMath", {0: i, 1: 1}), "Start Location": it2["Q"]})
            return (stored(n, line, {"i": i, "j": j, "p": it["P"]}), n("FunctionNodeIntegerMath", {0: i, 1: j}, operation="MULTIPLY")), ()
        k = each(n, n("MeshLine", {"Count": n("FunctionNodeIntegerMath", {0: i, 1: 1})}), inner, inputs={"Q": n("InputPosition")}, generated=("GEOMETRY", "INT"))
        return (stored(n, k.outputs["G0"], {"product": k.outputs["G1"]}), n("AttributeStatistic", {"Geometry": k.outputs["G0"], "Attribute": k.outputs["G1"]}).outputs["Sum"]), ()
    z = each(n, n("MeshLine", {"Count": 4}), outer, inputs={"P": n("InputPosition")}, generated=("GEOMETRY", "FLOAT"))
    return stored(n, z.outputs["G0"], {"sum": z.outputs["G1"]})


case("twice", twice)
