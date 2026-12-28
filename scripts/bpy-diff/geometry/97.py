# What is read where nothing is chosen, linked or of the right sort: a menu whose number no choice of the node has, an input
# behind a reroute nothing leads into, a list where a switch picks
import bpy

G = "GeometryNode"


def tree(name, **inputs):
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    for k, t in inputs.items(): g.interface.new_socket(k, in_out="INPUT", socket_type="NodeSocket" + t)
    return g


def filler(g):
    """n(type, {input: value or socket}, setting=...) adds a node to the tree n.g"""
    def n(kind, inputs={}, **settings):
        node = g.nodes.new(kind if "Node" in kind else G + kind)
        for k, v in settings.items(): setattr(node, k, v)
        fill(node, inputs)
        return node
    n.g = g
    return n


def out_of(x): return x.outputs[0] if isinstance(x, bpy.types.Node) else x


def fill(node, inputs):
    for k, v in inputs.items():
        s = node.inputs[k] if isinstance(k, int) else next(s for s in node.inputs if s.enabled and k in (s.identifier, s.name))
        for x in v if isinstance(v, list) else [v]:
            x = out_of(x)
            if isinstance(x, bpy.types.NodeSocket): node.id_data.links.new(x, s)
            else: s.default_value = x


def held(node, name, v):
    """A link into an input that keeps the value it has"""
    fill(node, {name: out_of(v)})
    return node


def case(name, make):
    """An object whose geometry nodes give what make returns"""
    ob = bpy.data.objects.new(name, bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    n = filler(tree(name))
    fill(n("NodeGroupOutput"), {0: make(n)})
    ob.modifiers.new("GN", "NODES").node_group = n.g


KINDS = {"VECTOR": "FLOAT_VECTOR", "VALUE": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "ROTATION": "QUATERNION", "MATRIX": "FLOAT4X4", "RGBA": "FLOAT_COLOR"}
SOCKETS = {"FLOAT": "Float", "INT": "Int", "BOOLEAN": "Bool", "FLOAT_VECTOR": "Vector", "FLOAT_COLOR": "Color", "QUATERNION": "Rotation", "FLOAT4X4": "Matrix"}


def stored(n, c, values):
    """Values kept under names, each of the type of its socket"""
    for name, v in values.items():
        v = out_of(v)
        c = n("StoreNamedAttribute", {"Geometry": c, "Name": name, "Value": v}, data_type=KINDS[v.type])
    return c


def rand(n, a, b, seed=0, kind="FLOAT_VECTOR"):
    return n("FunctionNodeRandomValue", {"Min": a, "Max": b, "Seed": seed}, data_type=kind).outputs[0]


grid = lambda n: n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3, "Size X": 2, "Size Y": 2})
cube = lambda n: n("MeshCube")


def group(n, name, make, given={}, ins={}, **outs):
    """A group node: make(n, its inputs) gives what its outputs are"""
    m = filler(tree(name, **ins))
    for k, t in outs.items(): m.g.interface.new_socket(k, in_out="OUTPUT", socket_type="NodeSocket" + t)
    made = make(m, m("NodeGroupInput"))
    fill(m("NodeGroupOutput"), made)
    return n("Group", given, node_tree=m.g)


# A menu gets a number the node has no choice for from a Menu Switch with more items that the same choice goes to, and
# none at all from a group whose menu nobody has set

def number(n, node, socket, k):
    m = n("MenuSwitch", data_type="INT")
    for x in "CDEFGHIJ": m.enum_items.new(x)
    i = n("FunctionNodeInputMenu")
    n.g.links.new(i.outputs[0], m.inputs["Menu"])
    i.value = "ABCDEFGHIJ"[k]
    return held(node, socket, i)


def unset(name, make):
    case(name, lambda n: group(n, name + " in", lambda m, i: {0: make(m, i.outputs["Menu"])}, ins={"Menu": "Menu"}))


def heap(n):
    """A mesh, points and instances with places near each other"""
    dots = n("Points", {"Count": 12, "Position": rand(n, (3, 0, 0), (4, 1, 1))})
    return stored(n, n("JoinGeometry", {0: [n("MeshIcoSphere", {"Subdivisions": 1}), dots, n("InstanceOnPoints", {0: n("MeshLine", {"Count": 3}), "Instance": cube(n)})]}), {"i": n("InputIndex")})


for k in (0, 1, 2, 9):
    for d in (1.2, 0.7): case(f"merge {k} {d}", lambda n: number(n, n("MergeByDistance", {0: heap(n), "Distance": d}), "Mode", k))
unset("merge unset", lambda n, menu: n("MergeByDistance", {0: heap(n), "Distance": 1.2, "Mode": menu}))

VARY = {
    "FLOAT": lambda n: rand(n, 1, 2, 1, "FLOAT"),
    "INT": lambda n: rand(n, 3, 9, 2, "INT"),
    "BOOLEAN": lambda n: n("FunctionNodeRandomValue", {"Probability": 0.5, "Seed": 3}, data_type="BOOLEAN").outputs[0],
    "FLOAT_VECTOR": lambda n: rand(n, (1, 1, 1), (2, 2, 2), 4),
    "FLOAT_COLOR": lambda n: n("FunctionNodeCombineColor", {"Red": rand(n, 0.5, 1, 5, "FLOAT"), "Green": 0.4, "Alpha": 0.3}).outputs[0],
    "QUATERNION": lambda n: n("FunctionNodeEulerToRotation", {0: rand(n, (-2, -2, -2), (2, 2, 2), 7)}).outputs[0],
    "FLOAT4X4": lambda n: n("FunctionNodeCombineTransform", {"Translation": rand(n, (-2, -2, -2), (2, 2, 2), 8), "Scale": (1, 2, 3)}).outputs[0],
}


def cast(n, t="FLOAT", v=5.0, **menu):
    return n("Raycast", {"Target Geometry": n("MeshCube", {"Size": (3, 4, 5)}), "Attribute": v, "Ray Direction": (0.01, 0.02, 1), "Ray Length": 90, **menu}, data_type=t)


def ray(n, k=9, t="FLOAT", v=5.0): return number(n, cast(n, t, v), "Interpolation", k)


for t in VARY:
    for k in (0, 1, 2): case(f"ray {t} {k}", lambda n: stored(n, grid(n), {"v": ray(n, k, t, VARY[t](n)).outputs["Attribute"]}))
for name in ("Is Hit", "Hit Position", "Hit Normal", "Hit Distance", "Attribute"):
    case(f"ray {name}", lambda n: stored(n, grid(n), {"v": ray(n).outputs[name]}))
    unset(f"ray {name} unset", lambda n, menu: stored(n, grid(n), {"v": cast(n, Interpolation=menu).outputs[name]}))
for name in ("nothing", "a line"):
    case(f"ray at {name}", lambda n: stored(n, grid(n), {"v": number(n, n("Raycast", {"Target Geometry": n("MeshLine"), "Attribute": 5.0} if name == "a line" else {"Attribute": 5.0}), "Interpolation", 9).outputs["Attribute"]}))

# The attribute is then never made, nor is what needs it
lost = lambda n: ray(n).outputs["Attribute"]
marked = lambda n: stored(n, cube(n), {"v": lost(n)})
case("lost unused", lambda n: (marked(n), grid(n))[1])
case("lost joined", lambda n: n("JoinGeometry", {0: [grid(n), marked(n)]}))
case("lost instanced", lambda n: n("InstanceOnPoints", {0: grid(n), "Instance": marked(n)}))
case("lost math", lambda n: stored(n, grid(n), {"v": n("ShaderNodeMath", {0: lost(n), 1: 2.0})}))
case("lost count", lambda n: n("Points", {"Count": n("AttributeDomainSize", {0: marked(n)}).outputs[0]}))
for on in (False, True): case(f"lost switch {on}", lambda n: n("Switch", {"Switch": on, "False": grid(n), "True": marked(n)}, input_type="GEOMETRY"))
case("lost switch by a field", lambda n: stored(n, grid(n), {"v": n("Switch", {"Switch": n("InputIndex"), "False": 3.0, "True": lost(n)}, input_type="FLOAT")}))


def grouped(n, use):
    """A group whose one output is lost"""
    g = group(n, f"lost in a group {use} in", lambda m, i: {0: grid(m), "D": ray(m).outputs["Hit Distance"], "V": lost(m)}, D="Float", V="Float")
    return stored(n, g, {"v": g.outputs[use]}) if use else g


for use in ("", "D", "V"): case(f"lost in a group {use}", lambda n: grouped(n, use))

# Reroutes

OWN = {"FLOAT": 5.5, "INT": 7, "BOOLEAN": True, "FLOAT_VECTOR": (1, 2, 3), "FLOAT_COLOR": (0.1, 0.2, 0.3, 0.4), "QUATERNION": (0.1, 0.2, 0.3)}


def bare(n, kind=None, k=1):
    """Reroutes one after another with nothing before the first. kind: the type it is told"""
    r = n("NodeReroute", socket_idname="NodeSocket" + kind) if kind else n("NodeReroute")
    for _ in range(k - 1): r = n("NodeReroute", {0: r})
    return r


def muted(n, x):
    """A reroute with a muted link before it"""
    r = n("NodeReroute", {0: x})
    next(l for l in n.g.links if l.to_node == r).is_muted = True
    return r


def kept(n, t, v):
    """Stores what an input with a value of its own reads"""
    return held(n("StoreNamedAttribute", {0: grid(n), "Name": "a", **({"Value": OWN[t]} if t in OWN else {})}, data_type=t), "Value", v)


for t in SOCKETS:
    for kind in (None, "Float", "Vector", SOCKETS[t], "Geometry"): case(f"bare {t} {kind}", lambda n: kept(n, t, bare(n, kind)))
    case(f"bare {t} chain", lambda n: kept(n, t, bare(n, k=3)))
    case(f"bare {t} muted", lambda n: kept(n, t, muted(n, bare(n))))
    for a in ("FLOAT", "FLOAT_VECTOR", "INT"): case(f"muted {a} to {t}", lambda n: kept(n, t, muted(n, VARY[a](n))))
case("muted chain", lambda n: kept(n, "FLOAT", n("NodeReroute", {0: n("NodeReroute", {0: muted(n, VARY["FLOAT"](n))})})))

# inputs that read something of the geometry where nothing is linked
case("bare position", lambda n: held(n("SetPosition", {0: grid(n)}), "Position", bare(n)))
case("muted position", lambda n: held(n("SetPosition", {0: grid(n)}), "Position", muted(n, VARY["FLOAT_VECTOR"](n))))
case("bare offset", lambda n: held(n("SetPosition", {0: grid(n), "Offset": (1, 2, 3)}), "Offset", bare(n, k=2)))
case("bare id", lambda n: stored(n, grid(n), {"v": held(n("FunctionNodeRandomValue", data_type="FLOAT"), "ID", bare(n))}))
case("bare sample position", lambda n: stored(n, grid(n), {"v": held(n("SampleNearest", {0: cube(n)}), "Sample Position", bare(n))}))
case("bare ray", lambda n: stored(n, grid(n), {"v": held(cast(n), "Source Position", bare(n)).outputs["Hit Position"]}))
case("bare math", lambda n: n("SetPosition", {0: grid(n), "Offset": held(n("ShaderNodeVectorMath", {0: (1, 2, 3), 1: (4, 5, 6)}), 0, bare(n))}))

# what is no number
case("bare geometry", lambda n: held(n("SetPosition"), "Geometry", bare(n, "Geometry")))
case("bare joined", lambda n: n("JoinGeometry", {0: [grid(n), bare(n), bare(n, "Geometry"), cube(n)]}))
case("bare text", lambda n: stored(n, grid(n), {"v": held(n("FunctionNodeStringLength", {0: "abcd"}), 0, bare(n, "String"))}))
case("muted text", lambda n: stored(n, grid(n), {"v": held(n("FunctionNodeStringLength", {0: "abcd"}), 0, muted(n, n("FunctionNodeInputString", string="x")))}))
word = lambda n: n("FunctionNodeInputString", string="abc")
case("bare texts joined", lambda n: stored(n, grid(n), {"v": n("FunctionNodeStringLength", {0: n("StringJoin", {"Delimiter": "--", "Strings": [word(n), bare(n, "String"), word(n)]})})}))
for kind in (None, "Menu"): case(f"bare menu {kind}", lambda n: held(n("ResampleCurve", {0: n("CurvePrimitiveQuadrilateral"), "Mode": "Length", "Length": 0.5}), "Mode", bare(n, kind)))
case("bare count", lambda n: held(n("MeshLine", {"Count": 4}), "Count", bare(n)))

# groups, zones, muted nodes and switches
for k in (1, 3): case(f"bare in a group {k}", lambda n: group(n, f"bare in a group {k} in", lambda m, i: {0: kept(m, "FLOAT", bare(m, k=k))}))
for how in ("bare", "muted"): case(f"{how} into a group", lambda n: held(group(n, f"{how} into a group in", lambda m, i: {0: kept(m, "FLOAT", i.outputs["V"])}, {"V": 3.0}, {"V": "Float"}), "V", bare(n) if how == "bare" else muted(n, VARY["FLOAT"](n))))
case("bare out of a group", lambda n: kept(n, "FLOAT", group(n, "bare out of a group in", lambda m, i: {0: grid(m), "V": bare(m)}, V="Float").outputs["V"]))


def by_default(n, linked):
    """A group input that reads the position where nothing is given"""
    m = filler(tree(f"default {linked} in", V="Vector"))
    m.g.interface.items_tree["V"].default_input = "POSITION"
    i = m("NodeGroupInput")
    fill(m("NodeGroupOutput"), {0: stored(m, i, {"v": i.outputs["V"]})})
    g = n("Group", {0: grid(n)}, node_tree=m.g)
    return held(g, "V", bare(n)) if linked else g


for linked in (False, True): case(f"default {linked}", lambda n: by_default(n, linked))


def zone(n):
    e = n("RepeatOutput"); s = n("RepeatInput", {"Iterations": 2}); s.pair_with_output(e)
    e.repeat_items.new("FLOAT", "V")
    fill(s, {"Geometry": grid(n), "V": 3.0}); fill(e, {"Geometry": s.outputs["Geometry"], "V": 9.0})
    held(s, "V", bare(n)); held(e, "V", bare(n))
    return stored(n, e.outputs["Geometry"], {"v": e.outputs["V"]})


def off(n):
    """A muted node, which gives on what its input reads"""
    m = held(n("ShaderNodeMath", {0: 3.0, 1: 4.0}), 0, bare(n))
    m.mute = True
    return kept(n, "FLOAT", m)


case("bare zone", zone)
case("bare muted node", off)
case("bare switch", lambda n: stored(n, grid(n), {"v": held(n("Switch", {"Switch": True, "True": 4.0}, input_type="FLOAT"), "True", bare(n))}))

# A switch between a list and a field, by one value, by a list or by a field. By a field Blender reads past the end of what
# it takes the list for, where that is wider than a number: those are left out

TYPES = {"FLOAT": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "FLOAT_VECTOR": "VECTOR", "FLOAT_COLOR": "RGBA", "QUATERNION": "ROTATION", "FLOAT4X4": "MATRIX"}


def listed(n, t, v, count=3):
    f = n("FieldToList", {"Count": count})
    f.list_items.clear()
    f.list_items.new(TYPES[t], "L")
    fill(f, {"L": v})
    return f.outputs[0]


def menued(n, t, by, a, b):
    m = n("MenuSwitch", {"A": a, "B": b}, data_type=t)
    x = n("IndexSwitch", {"Index": by}, data_type="MENU")
    n.g.links.new(x.outputs[0], m.inputs["Menu"])
    x.inputs[1].default_value = "A"; x.inputs[2].default_value = "B"
    return m


SWITCHES = {
    "switch": lambda n, t, by, a, b: n("Switch", {"Switch": bool(by) if isinstance(by, int) else by, "False": a, "True": b}, input_type=t),
    "index": lambda n, t, by, a, b: n("IndexSwitch", {"Index": by, 1: a, 2: b}, data_type=t),
    "menu": menued,
}
odd = lambda n: n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 2}, operation="MODULO").outputs[0]
BY = {"0": lambda n: 0, "1": lambda n: 1, "a list": lambda n: listed(n, "INT", odd(n), 4), "a field": odd}
for name, switch in SWITCHES.items():
    for t in TYPES:
        for by in BY:
            for k in ("list and field", "field and list", "two lists", "two fields"):
                if by == "a field" and k != "two fields" and t not in ("FLOAT", "INT", "BOOLEAN"): continue

                def picked(n):
                    field, items = VARY[t](n), lambda c=3: listed(n, t, VARY[t](n), c)
                    a, b = {"list and field": lambda: (items(), field), "field and list": lambda: (field, items()), "two lists": lambda: (items(), items(2)), "two fields": lambda: (field, VARY[t](n))}[k]()
                    return switch(n, TYPES[t], BY[by](n), a, b)
                case(f"{name} {t} by {by} {k}", lambda n: stored(n, grid(n), {"v": picked(n), "length": n("ListLength", {"List": picked(n)}, data_type=TYPES[t])}))
