# What the other nodes make of what is not there or not of the right sort: a menu whose number no choice of the node has, a
# list where a field is wanted; with what a reroute starts with and what a modifier stores
import os

import bpy

FONT = bpy.data.fonts.load(os.environ["FONT_FILE"])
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


def case(name, make):
    """An object whose geometry nodes give what make returns"""
    ob = bpy.data.objects.new(name, bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    n = filler(tree(name))
    fill(n("NodeGroupOutput"), {0: make(n)})
    ob.modifiers.new("GN", "NODES").node_group = n.g


KINDS = {"VECTOR": "FLOAT_VECTOR", "VALUE": "FLOAT", "INT": "INT", "BOOLEAN": "BOOLEAN", "ROTATION": "QUATERNION", "MATRIX": "FLOAT4X4", "RGBA": "FLOAT_COLOR"}


def stored(n, c, values):
    """Values kept under names, each of the type of its socket"""
    for name, v in values.items():
        v = out_of(v)
        c = n("StoreNamedAttribute", {"Geometry": c, "Name": name, "Value": v}, data_type=KINDS[v.type])
    return c


def rand(n, a, b, seed=0, kind="FLOAT_VECTOR"):
    return n("FunctionNodeRandomValue", {"Min": a, "Max": b, "Seed": seed}, data_type=kind).outputs[0]


def group(n, name, make, given={}, ins={}, **outs):
    """A group node: make(n, its inputs) gives what its outputs are"""
    m = filler(tree(name, **ins))
    for k, t in outs.items(): m.g.interface.new_socket(k, in_out="OUTPUT", socket_type="NodeSocket" + t)
    made = make(m, m("NodeGroupInput"))
    fill(m("NodeGroupOutput"), made)
    return n("Group", given, node_tree=m.g)


def number(n, node, socket, k):
    m = n("MenuSwitch", data_type="INT")
    for x in "CDEFGHIJ": m.enum_items.new(x)
    i = n("FunctionNodeInputMenu")
    n.g.links.new(i.outputs[0], m.inputs["Menu"])
    i.value = "ABCDEFGHIJ"[k]
    fill(node, {socket: i})
    return node


grid = lambda n: n("MeshGrid", {"Vertices X": 3, "Vertices Y": 3, "Size X": 2, "Size Y": 2})
wire = lambda n: n("CurvePrimitiveQuadrilateral")
cube = lambda n: n("MeshCube", {"Size": (3, 4, 5)})
told = lambda n, v: stored(n, n("Points", {"Count": 2}), v)


# Menus ------------------------------------------------------------------------------------------------------------------

def menus(name, node, socket, use=lambda n, x: x):
    """A node with a menu nobody has set, that of a group, and with numbers it has no choice of"""
    def unset(m, i):
        x = node(m)
        m.g.links.new(i.outputs["Menu"], next(s for s in x.inputs if s.name == socket))
        return {0: use(m, x)}
    case(f"{name} unset", lambda n: group(n, f"{name} unset in", unset, {}, {"Menu": "Menu"}))
    for k in (7, 9): case(f"{name} {k}", lambda n: use(n, number(n, node(n), socket, k)))


named = lambda n: stored(n, n("MeshCube"), {"ab": n("InputIndex"), "a": n("InputIndex"), "cb": n("InputPosition")})
menus("remove", lambda n: n("RemoveAttribute", {0: named(n), "Name": "a"}), "Pattern Mode")
menus("rename", lambda n: n("RenameAttribute", {0: named(n), "Old": "a", "New": "c"}), "Mode")
menus("match", lambda n: n("FunctionNodeMatchString", {"String": "xabx", "Key": "x"}), "Operation", lambda n, x: told(n, {"v": x}))
menus("smooth", lambda n: n("SubdivisionSurface", {0: grid(n)}), "Boundary Smooth")
menus("fillet", lambda n: n("FilletCurve", {0: wire(n), "Radius": 0.25}), "Mode", lambda n, x: n("JoinGeometry", {0: [x, told(n, {"curves": n("AttributeDomainSize", {0: x}, component="CURVE").outputs["Spline Count"]})]}))
menus("normal", lambda n: n("SetCurveNormal", {0: wire(n)}), "Mode", lambda n, x: stored(n, x, {"mode": n("InputNamedAttribute", {"Name": "normal_mode"}, data_type="INT")}))
both = lambda n: n("JoinGeometry", {0: [cube(n), n("Points", {"Count": 3})]})
for out in ("Geometry", "Component"): menus(f"component {out}", lambda n: n("GetGeometryComponent", {0: both(n)}), "Type", lambda n, x: n("JoinGeometry", {0: [x.outputs[out], told(n, {"there": x.outputs["Exists"]})]}))
for m in ("Align X", "Align Y", "Pivot Point", "Overflow"):
    menus(m, lambda n: n("StringToCurves", {"String": "ab c dag", "Font": FONT, "Text Box Width": 1.5, "Text Box Height": 0.9}), m, lambda n, x: n("StoreNamedAttribute", {0: x, "Name": "pivot", "Value": x.outputs["Pivot Point"]}, data_type="FLOAT_VECTOR", domain="INSTANCE"))


# Lists ------------------------------------------------------------------------------------------------------------------

FIELD = {
    "FLOAT": lambda n: rand(n, 1, 2, 1, "FLOAT"), "INT": lambda n: rand(n, 3, 9, 2, "INT"), "VECTOR": lambda n: rand(n, (1, 1, 1), (2, 2, 2), 4),
    "RGBA": lambda n: n("FunctionNodeCombineColor", {"Red": rand(n, 0.5, 1, 5, "FLOAT"), "Green": 0.4, "Alpha": 0.3}).outputs[0],
    "ROTATION": lambda n: n("FunctionNodeEulerToRotation", {0: rand(n, (-2, -2, -2), (2, 2, 2), 7)}).outputs[0],
    "MATRIX": lambda n: n("FunctionNodeCombineTransform", {"Translation": rand(n, (-2, -2, -2), (2, 2, 2), 8), "Scale": (1, 2, 3)}).outputs[0]}
TYPES = {"FLOAT": "FLOAT", "INT": "INT", "VECTOR": "FLOAT_VECTOR", "RGBA": "FLOAT_COLOR", "ROTATION": "QUATERNION", "MATRIX": "FLOAT4X4"}


def listed(n, t):
    f = n("FieldToList", {"Count": 3})
    f.list_items.new(t, "L")
    fill(f, {"L": FIELD[t](n)})
    return f.outputs[0]


passed = lambda n, t: n("FieldAtIndex", {"Value": listed(n, t), "Index": 1}, data_type=TYPES[t]).outputs[0]
# Each gives on, or not, the field it is given
ON = {
    "at index": lambda n, t, v: n("FieldAtIndex", {"Value": v, "Index": 1}, data_type=TYPES[t]),
    "on domain": lambda n, t, v: n("FieldOnDomain", {"Value": v}, data_type=TYPES[t], domain="FACE"),
    "index": lambda n, t, v: n("SampleIndex", {0: grid(n), "Value": v, "Index": 1}, data_type=TYPES[t]),
    "surface": lambda n, t, v: n("SampleNearestSurface", {0: grid(n), "Value": v}, data_type=TYPES[t]),
    "no surface": lambda n, t, v: n("SampleNearestSurface", {0: n("MeshLine"), "Value": v}, data_type=TYPES[t]),
    "uv": lambda n, t, v: n("SampleUVSurface", {0: grid(n), "Value": v, 3: n("InputPosition")}, data_type=TYPES[t]),
    "curve": lambda n, t, v: n("SampleCurve", {0: wire(n), "Value": v, "Factor": 0.3}, data_type=TYPES[t], use_all_curves=True),
    "no curve": lambda n, t, v: n("SampleCurve", {0: n("MeshLine"), "Value": v, "Factor": 0.3}, data_type=TYPES[t], use_all_curves=True),
    "ray": lambda n, t, v: n("Raycast", {0: cube(n), "Attribute": v}, data_type=TYPES[t]).outputs["Attribute"],
}
for t in TYPES:
    case(f"no list {t}", lambda n: told(n, {"one": n("ListGetItem", {"Index": 0}, socket_type=t), "each": n("ListGetItem", {"Index": n("InputIndex")}, socket_type=t)}))
    for name, on in ON.items():
        for what, given in {"list": listed, "passed": passed}.items(): case(f"{name} {what} {t}", lambda n: stored(n, grid(n), {"v": on(n, t, given(n, t))}))
for name, count in {"BlurAttribute": 1, "AccumulateField": 3, "FieldAverage": 2, "FieldMinAndMax": 2, "FieldVariance": 2}.items():
    for k in range(count): case(f"{name} {k}", lambda n: stored(n, grid(n), {"v": n(name, {"Value": listed(n, "VECTOR")}, data_type="FLOAT_VECTOR").outputs[k]}))
case("offset passed", lambda n: n("SetPosition", {0: grid(n), "Offset": passed(n, "VECTOR")}))
case("math passed", lambda n: told(n, {"v": n("FunctionNodeIntegerMath", {0: passed(n, "INT"), 1: 5})}))


def found(name, node, outs):
    """What a node that looks at a geometry from a list of places gives: a list too"""
    for out, t in outs.items():
        case(f"{name} {out}", lambda n: (lambda v: told(n, {"length": n("ListLength", {0: v}, data_type=t), **{f"v{k}": n("ListGetItem", {"List": v, "Index": k}, socket_type=t) for k in range(3)}}))(node(n).outputs[out]))


found("rays", lambda n: n("Raycast", {0: cube(n), "Source Position": listed(n, "VECTOR")}), {"Is Hit": "BOOLEAN", "Hit Position": "VECTOR"})
found("near", lambda n: n("Proximity", {0: cube(n), "Source Position": listed(n, "VECTOR")}), {"Is Valid": "BOOLEAN", "Position": "VECTOR", "Distance": "FLOAT"})


# Reroutes and a modifier's outputs --------------------------------------------------------------------------------------

def muted(n, x, k=0):
    r = n("NodeReroute", {0: x})
    link = r.inputs[0].links[0]
    link.is_muted = True
    return n("NodeReroute", {0: r}) if k else r


for k in (0, 1):
    case(f"muted colour {k}", lambda n: stored(n, grid(n), {"v": muted(n, n("FunctionNodeInputColor", value=(0.1, 0.2, 0.3, 0.4)), k)}))
    case(f"muted colour of a group {k}", lambda n: group(n, f"muted colour of a group {k} in", lambda m, i: {0: stored(m, grid(m), {"v": muted(m, i.outputs["V"], k)})}, {"V": (0.1, 0.2, 0.3, 0.4)}, {"V": "Color"}))


def outputs(name, make, t):
    """What a modifier stores one of its group's outputs as"""
    case(name, grid)
    ob = bpy.data.objects[name]
    g = ob.modifiers["GN"].node_group
    out = g.interface.new_socket("V", in_out="OUTPUT", socket_type="NodeSocket" + t).identifier
    fill(next(x for x in g.nodes if x.bl_idname == "NodeGroupOutput"), {"V": make(filler(g))})
    getattr(ob.modifiers["GN"].properties.outputs, out).attribute_name = "kept"


for name, make, t in (("matrix", FIELD["MATRIX"], "Matrix"), ("matrix list", lambda n: listed(n, "MATRIX"), "Matrix"), ("colour list", lambda n: listed(n, "RGBA"), "Color"), ("whole numbers passed", lambda n: passed(n, "INT"), "Int")): outputs(f"output {name}", make, t)
