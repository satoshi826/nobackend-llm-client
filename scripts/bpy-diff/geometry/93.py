# Lists, and what a menu that nobody has set chooses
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


def bundle(n, **k):
    b = n("NodeCombineBundle")
    for name, (t, v) in k.items(): b.bundle_items.new(t, name)
    fill(n.g, b, {name: v for name, (t, v) in k.items() if v is not None})
    return b


def apart(n, b, **k):
    s = n("NodeSeparateBundle", {0: b})
    for name, t in k.items(): s.bundle_items.new(t, name)
    return s


def menu(n, v, how="new"):
    """A Menu Switch of numbers, 10 for its first item, 11 for the second and so on, by a menu"""
    m = n("GeometryNodeMenuSwitch", data_type="INT")
    if how == "moved": m.enum_items.move(0, 1)
    if how == "gone":
        m.enum_items.new("C"); m.enum_items.remove(m.enum_items[0])
    if how == "clear":
        m.enum_items.clear(); m.enum_items.new("X"); m.enum_items.new("Y")
    for i, x in enumerate(m.enum_items): m.inputs[x.name].default_value = 10 + i
    if v is not None: n.g.links.new(v, m.inputs["Menu"])
    return m


def told(n, v):
    """v() makes a menu, for a Menu Switch of its own each time: with its items as they start, in another order, without the first, with none of those it started with"""
    out = n("Points")
    for how in ("new", "moved", "gone", "clear"):
        out = stored(n, out, {how: menu(n, v and v(), how)})
    return out


def fields(n, count, **k):
    """Lists made of fields: the number of items, then a socket for each"""
    f = n("GeometryNodeFieldToList", {"Count": count})
    for name, (t, v) in k.items():
        f.list_items.new(t, name)
        fill(n.g, f, {name: v})
    return f


def item(n, l, i, t):
    return n("GeometryNodeListGetItem", {"List": l, "Index": i}, socket_type=t).outputs[0]


def length(n, l, t):
    return n("GeometryNodeListLength", {"List": l}, data_type=t).outputs[0]


def shown(n, l, t, count=8):
    """The items of a list by the places from -2 on, as an attribute of points, and its length"""
    i = n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 2}, operation="SUBTRACT")
    return stored(n, n("Points", {"Count": count}), {"length": length(n, l, t), "items": item(n, l, i, t)})


I = lambda n: n("InputIndex").outputs[0]


def nums(n, c=3, k=1, t="INT"): return fields(n, c, a=(t, n("FunctionNodeIntegerMath", {0: I(n), 1: k}))).outputs["a"]


def split(n, s, sep): return n("FunctionNodeSplitString", {"String": s, "Separator": sep}).outputs[0]


def texts(n, l, count=5):
    """The texts of a list, as their lengths and their first letters by a number"""
    out = n("Points")
    values = {"length": length(n, l, "STRING")}
    for i in range(-1, count):
        t = item(n, l, i, "STRING")
        values[f"n{i}"] = n("FunctionNodeStringLength", {0: t})
        values[f"v{i}"] = n("FunctionNodeStringToValue", {0: t}, data_type="INT").outputs[0]
    return stored(n, out, values)


def combined(n, t, values):
    c = n("GeometryNodeCombineList", data_type=t)
    while len(c.combine_list_items) < len(values): c.combine_list_items.new()
    fill(n.g, c, {i: v for i, v in enumerate(values) if v is not None})
    return c.outputs[0]


def filtered(n, sel, k, t="INT", l=None):
    f = n("GeometryNodeFilterList", {"List": nums(n, 6, 10) if l is None else l, "Selection": sel}, socket_type=t)
    return shown(n, f.outputs[k], t)


def by_weight(n, w, l=None, t="INT", **k):
    return shown(n, n("GeometryNodeSortList", {"List": nums(n, 6, 10) if l is None else l, "Sort Weight": w, **k}, socket_type=t).outputs[0], t)


R = lambda n, a=5, s=0: n("FunctionNodeRandomValue", {"Min": 0, "Max": a, "Seed": s}, data_type="INT").outputs[0]
B = lambda n, c: fields(n, c, a=("BOOLEAN", n("FunctionNodeRandomValue", {"Seed": 2}, data_type="BOOLEAN").outputs[0])).outputs["a"]


def inp(n):
    names = iter("wxyz")
    def made():
        name = next(names)
        n.g.interface.new_socket(name, in_out="INPUT", socket_type="NodeSocketMenu")
        return n("NodeGroupInput").outputs[name]
    return told(n, made)


case("group input", inp)
case("nothing linked", lambda n: told(n, None))
case("bundle item unset", lambda n: told(n, lambda: apart(n, bundle(n, m=("MENU", None)), m="MENU").outputs["m"]))
case("bundle item missing", lambda n: told(n, lambda: apart(n, bundle(n, x=("INT", 1)), m="MENU").outputs["m"]))
case("bundle item int", lambda n: told(n, lambda: apart(n, bundle(n, m=("INT", 1)), m="MENU").outputs["m"]))
case("bundle none", lambda n: told(n, lambda: apart(n, bundle(n), m="MENU").outputs["m"]))


def getitem(n, b, path="m"):
    return n("NodeGetBundleItem", {0: b, "Path": path}, socket_type="MENU").outputs["Item"]


case("get item unset", lambda n: told(n, lambda: getitem(n, bundle(n, m=("MENU", None)))))
case("get item missing", lambda n: told(n, lambda: getitem(n, bundle(n, x=("MENU", None)))))
case("switch", lambda n: told(n, lambda: n("GeometryNodeSwitch", input_type="MENU").outputs[0]))
case("index switch", lambda n: told(n, lambda: n("GeometryNodeIndexSwitch", data_type="MENU").outputs[0]))
case("index switch past", lambda n: told(n, lambda: n("GeometryNodeIndexSwitch", {"Index": 5}, data_type="MENU").outputs[0]))
case("menu switch of menus", lambda n: told(n, lambda: n("GeometryNodeMenuSwitch", data_type="MENU").outputs[0]))


def rep(n, times):
    e = n("GeometryNodeRepeatOutput"); s = n("GeometryNodeRepeatInput", {"Iterations": times}); s.pair_with_output(e)
    e.repeat_items.new("MENU", "m")
    n.g.links.new(s.outputs["m"], e.inputs["m"])
    return e.outputs["m"]


case("repeat 0", lambda n: told(n, lambda: rep(n, 0)))
case("repeat 2", lambda n: told(n, lambda: rep(n, 2)))


def repun(n):
    e = n("GeometryNodeRepeatOutput"); s = n("GeometryNodeRepeatInput", {"Iterations": 2}); s.pair_with_output(e)
    e.repeat_items.new("MENU", "m")
    return e.outputs["m"]


case("repeat unlinked end", lambda n: told(n, lambda: repun(n)))


def clo(n, link, given, has=True, asks=True):
    e = n("NodeClosureOutput"); s = n("NodeClosureInput"); s.pair_with_output(e)
    e.input_items.new("MENU", "i")
    if has: e.output_items.new("MENU", "o")
    if link: n.g.links.new(s.outputs["i"], e.inputs["o"])
    v = n("NodeEvaluateClosure")
    v.output_items.new("MENU", "o")
    if given: v.input_items.new("MENU", "i")
    if asks: n.g.links.new(e.outputs["Closure"], v.inputs["Closure"])
    return v.outputs["o"]


case("closure output unset", lambda n: told(n, lambda: clo(n, False, False)))
case("closure input not given", lambda n: told(n, lambda: clo(n, True, False)))
case("closure input unset", lambda n: told(n, lambda: clo(n, True, True)))
case("closure without the output", lambda n: told(n, lambda: clo(n, False, False, has=False)))
case("no closure", lambda n: told(n, lambda: clo(n, False, False, asks=False)))


def eachmenu(n):
    e = n("GeometryNodeForeachGeometryElementOutput"); s = n("GeometryNodeForeachGeometryElementInput", {"Geometry": n("Points")}); s.pair_with_output(e)
    e.input_items.new("MENU", "m")
    out = stored(n, n("Points"), {"new": menu(n, s.outputs["m"])})
    n.g.links.new(out.outputs[0], e.inputs["Geometry"])
    return e.outputs[-2]


case("each input", eachmenu)


def sq(n): return n("FunctionNodeIntegerMath", {0: I(n), 1: I(n)}, operation="MULTIPLY")
for c in (4, 1, 0, -3):
    case(f"count {c}", lambda n: shown(n, fields(n, c, a=("INT", sq(n))).outputs["a"], "INT"))
for t, v in {"FLOAT": 0.5, "VECTOR": (1, 2, 3), "RGBA": (1, 0.5, 0.2, 1), "BOOLEAN": True}.items():
    case(f"single {t}", lambda n: shown(n, fields(n, 2, a=(t, v)).outputs["a"], t))
case("vectors", lambda n: shown(n, fields(n, 3, a=("VECTOR", rand(n, (0, 0, 0), (1, 1, 1)))).outputs["a"], "VECTOR"))
case("rotations", lambda n: shown(n, fields(n, 3, a=("ROTATION", n("FunctionNodeEulerToRotation", {0: rand(n, (0, 0, 0), (1, 1, 1))}))).outputs["a"], "ROTATION"))
case("matrices", lambda n: shown(n, fields(n, 3, a=("MATRIX", n("FunctionNodeCombineTransform", {0: rand(n, (0, 0, 0), (1, 1, 1))}))).outputs["a"], "MATRIX"))
case("position", lambda n: shown(n, fields(n, 3, a=("VECTOR", n("InputPosition"))).outputs["a"], "VECTOR"))
case("ids", lambda n: shown(n, fields(n, 3, a=("INT", n("InputID"))).outputs["a"], "INT"))
case("named", lambda n: shown(n, fields(n, 3, a=("INT", n("InputNamedAttribute", {"Name": "x"}, data_type="INT"))).outputs["a"], "INT"))
# another type of socket reads it
case("int as float", lambda n: shown(n, fields(n, 3, a=("INT", sq(n))).outputs["a"], "FLOAT"))
case("float as bool", lambda n: shown(n, fields(n, 3, a=("FLOAT", sq(n))).outputs["a"], "BOOLEAN"))
case("vector as float", lambda n: shown(n, fields(n, 3, a=("VECTOR", rand(n, (0, 0, 0), (1, 1, 1)))).outputs["a"], "FLOAT"))
# what is no list
case("value as list", lambda n: shown(n, n("FunctionNodeInputInt", integer=5).outputs[0], "INT"))
case("field as list", lambda n: shown(n, sq(n), "INT"))
case("nothing", lambda n: stored(n, n("Points"), {"l": n("GeometryNodeListLength", data_type="INT"), "g": n("GeometryNodeListGetItem", {"Index": 0}, socket_type="INT")}))
# lists into nodes that count
case("math", lambda n: shown(n, n("ShaderNodeMath", {0: fields(n, 3, a=("FLOAT", sq(n))).outputs["a"], 1: 2.5}, operation="MULTIPLY").outputs[0], "FLOAT"))
case("math two", lambda n: shown(n, n("ShaderNodeMath", {0: fields(n, 3, a=("FLOAT", sq(n))).outputs["a"], 1: fields(n, 5, a=("FLOAT", I(n))).outputs["a"]}, operation="ADD").outputs[0], "FLOAT"))
case("math field", lambda n: shown(n, n("ShaderNodeMath", {0: fields(n, 3, a=("FLOAT", sq(n))).outputs["a"], 1: I(n)}, operation="ADD").outputs[0], "FLOAT"))
case("into a value", lambda n: n("Points", {"Count": fields(n, 3, a=("INT", n("FunctionNodeIntegerMath", {0: I(n), 1: 4}))).outputs["a"]}))

for name, s, sep in (("plain", "1,22,333", ","), ("ends", ",1,,2,", ","), ("no separator", "1 2", ""), ("not found", "12", ","), ("empty", "", ","), ("empty both", "", ""), ("long", "1ab2ab3a", "ab"), ("overlap", "1aaa2", "aa"), ("wide", "あ1い2", "い")):
    case("split " + name, lambda n: texts(n, split(n, s, sep)))
case("string length of list", lambda n: shown(n, n("FunctionNodeStringLength", {0: split(n, "1,22,333", ",")}).outputs[0], "INT"))
case("string to value of list", lambda n: shown(n, n("FunctionNodeStringToValue", {0: split(n, "1,22,333", ",")}, data_type="INT").outputs[0], "INT"))
case("replace of list", lambda n: texts(n, n("FunctionNodeReplaceString", {"String": split(n, "1,22,333", ","), "Find": "2", "Replace": "4"}).outputs[0]))
case("join of list", lambda n: stored(n, n("Points"), {"l": n("FunctionNodeStringLength", {0: n("StringJoin", {"Delimiter": "-", "Strings": split(n, "1,22,333", ",")})})}))
case("split of list", lambda n: texts(n, n("FunctionNodeSplitString", {"String": split(n, "1,22,333", ","), "Separator": "2"}).outputs[0]))


def switch(n, s, t="INT", a=None, b=None): return n("GeometryNodeSwitch", {"Switch": s, "False": nums(n) if a is None else a, "True": nums(n, 2, 7) if b is None else b}, input_type=t).outputs[0]
case("switch one", lambda n: shown(n, switch(n, True), "INT"))
case("switch list", lambda n: shown(n, switch(n, fields(n, 4, a=("BOOLEAN", I(n))).outputs["a"]), "INT"))
case("switch field", lambda n: shown(n, switch(n, n("FunctionNodeCompare", {"A": I(n), "B": 1}, data_type="INT", operation="EQUAL")), "INT"))
case("switch list and one", lambda n: shown(n, switch(n, True, b=5), "INT"))
case("switch list and field", lambda n: shown(n, switch(n, True, b=I(n)), "INT"))
case("index switch list", lambda n: shown(n, n("GeometryNodeIndexSwitch", {"Index": nums(n, 3, 0), 1: 5, 2: 6}, data_type="INT").outputs[0], "INT"))
case("index switch of lists", lambda n: shown(n, n("GeometryNodeIndexSwitch", {"Index": 1, 1: nums(n), 2: nums(n, 2)}, data_type="INT").outputs[0], "INT"))
case("compare", lambda n: shown(n, n("FunctionNodeCompare", {"A": nums(n), "B": 2}, data_type="INT", operation="EQUAL").outputs[0], "BOOLEAN"))
case("random", lambda n: shown(n, n("FunctionNodeRandomValue", {"Seed": nums(n)}, data_type="FLOAT").outputs[0], "FLOAT"))
case("random of list ids", lambda n: shown(n, n("FunctionNodeRandomValue", {"ID": nums(n)}, data_type="FLOAT").outputs[0], "FLOAT"))
case("combine xyz", lambda n: shown(n, n("ShaderNodeCombineXYZ", {0: nums(n), 1: I(n)}).outputs[0], "VECTOR"))
case("separate xyz", lambda n: shown(n, n("ShaderNodeSeparateXYZ", {0: fields(n, 3, a=("VECTOR", rand(n, (0, 0, 0), (1, 1, 1)))).outputs["a"]}).outputs[1], "FLOAT"))
case("index a list", lambda n: shown(n, item(n, nums(n, 4, 5), nums(n, 3, 1), "INT"), "INT"))
case("list in bundle", lambda n: shown(n, apart(n, bundle(n, l=("INT", nums(n))), l="INT").outputs["l"], "INT"))
case("list in bundle float", lambda n: shown(n, apart(n, bundle(n, l=("INT", nums(n))), l="FLOAT").outputs["l"], "FLOAT"))
case("empty into math", lambda n: shown(n, n("FunctionNodeIntegerMath", {0: nums(n, 0), 1: 2}).outputs[0], "INT"))
case("empty and full", lambda n: shown(n, n("FunctionNodeIntegerMath", {0: nums(n, 0), 1: nums(n)}).outputs[0], "INT"))
case("field at index", lambda n: shown(n, n("FieldAtIndex", {"Value": nums(n), "Index": 1}, data_type="INT").outputs[0], "INT"))
case("reroute", lambda n: shown(n, n("NodeReroute", {0: nums(n)}).outputs[0], "INT"))
case("points count", lambda n: n("Points", {"Count": nums(n)}))
case("points radius", lambda n: n("Points", {"Count": 3, "Radius": nums(n)}))

case("combine", lambda n: shown(n, combined(n, "INT", [4, 7, None, 9]), "INT"))
case("combine field", lambda n: shown(n, combined(n, "INT", [4, I(n), 9]), "INT"))
case("combine list", lambda n: shown(n, combined(n, "INT", [4, nums(n), 9]), "INT"))


def geos(n): return combined(n, "GEOMETRY", [n("MeshLine", {"Count": 2}), None, n("MeshLine", {"Count": 3})])
for i in (0, 1, 2, 5, -1): case(f"geometry {i}", lambda n: item(n, geos(n), i, "GEOMETRY"))
case("geometries", lambda n: stored(n, n("Points"), {"l": length(n, geos(n), "GEOMETRY")}))
case("geometry by a field", lambda n: item(n, geos(n), I(n), "GEOMETRY"))
case("geometry list as one", lambda n: n("SetPosition", {0: geos(n)}))
case("join geometry list", lambda n: n("JoinGeometry", {0: geos(n)}))
case("transform geometry list", lambda n: item(n, n("Transform", {0: geos(n), "Translation": (1, 2, 3)}).outputs[0], 2, "GEOMETRY"))
for k in (0, 1):
    case(f"filter field {k}", lambda n: filtered(n, n("FunctionNodeCompare", {"A": I(n), "B": 2}, data_type="INT", operation="GREATER_THAN").outputs[0], k))
    case(f"filter list {k}", lambda n: filtered(n, fields(n, 4, a=("BOOLEAN", I(n))).outputs["a"], k))
    case(f"filter one {k}", lambda n: filtered(n, True, k))
    case(f"filter none {k}", lambda n: filtered(n, False, k))
case("sort", lambda n: by_weight(n, R(n, 50)))
case("sort ties", lambda n: by_weight(n, R(n, 2)))
case("sort groups", lambda n: by_weight(n, R(n, 50), **{"Group ID": R(n, 2, 3)}))
case("sort some", lambda n: by_weight(n, R(n, 50), Selection=R(n, 1, 3)))
case("sort by a list", lambda n: by_weight(n, fields(n, 4, a=("FLOAT", R(n, 50))).outputs["a"]))
case("sort by a value", lambda n: by_weight(n, 2.0))


def closures(n, count, given=True):
    e = n("NodeClosureOutput"); s = n("NodeClosureInput"); s.pair_with_output(e)
    e.input_items.new("INT", "Index")
    e.output_items.new("INT", "a"); e.output_items.new("GEOMETRY", "g"); e.output_items.new("FLOAT", "b")
    n.g.links.new(s.outputs["Index"], e.inputs["b"])
    n.g.links.new(n("FunctionNodeIntegerMath", {0: s.outputs["Index"], 1: 3}, operation="MULTIPLY").outputs[0], e.inputs["a"])
    n.g.links.new(n("MeshLine", {"Count": n("FunctionNodeIntegerMath", {0: s.outputs["Index"], 1: 2})}).outputs[0], e.inputs["g"])
    c = n("GeometryNodeClosureToList", {"Count": count, "Closure": e.outputs["Closure"]} if given else {"Count": count})
    for t, name in (("INT", "a"), ("GEOMETRY", "g"), ("INT", "b"), ("INT", "none")): c.list_items.new(t, name)
    return c


for k in "ab": case("closure " + k, lambda n: shown(n, closures(n, 4).outputs[k], "INT"))
case("closure none", lambda n: shown(n, closures(n, 4).outputs["none"], "INT"))
case("closure 0", lambda n: shown(n, closures(n, 0).outputs["a"], "INT"))
case("no closure", lambda n: shown(n, closures(n, 4, False).outputs["a"], "INT"))
case("closure g", lambda n: item(n, closures(n, 4).outputs["g"], 3, "GEOMETRY"))


def repeated(n):
    """A list that grows in a zone"""
    e = n("GeometryNodeRepeatOutput"); s = n("GeometryNodeRepeatInput", {"Iterations": 3}); s.pair_with_output(e)
    e.repeat_items.new("INT", "l")
    fill(n.g, s, {"l": nums(n)})
    n.g.links.new(n("FunctionNodeIntegerMath", {0: s.outputs["l"], 1: s.outputs["Iteration"]}).outputs[0], e.inputs["l"])
    return shown(n, e.outputs["l"], "INT")


case("repeat", repeated)


def passed(n):
    g = bpy.data.node_groups.new("inner", "GeometryNodeTree")
    g.interface.new_socket("L", in_out="INPUT", socket_type="NodeSocketInt")
    g.interface.new_socket("L", in_out="OUTPUT", socket_type="NodeSocketInt")
    i, o, m = (g.nodes.new(k) for k in ("NodeGroupInput", "NodeGroupOutput", "FunctionNodeIntegerMath"))
    fill(g, m, {0: i.outputs[0], 1: 100}); fill(g, o, {0: m})
    return shown(n, n("GeometryNodeGroup", {0: nums(n)}, node_tree=g).outputs[0], "INT")


case("group", passed)

for k in (0, 1):
    for c in (6, 9): case(f"filter list {c} {k}", lambda n: filtered(n, B(n, c), k))
for c in (6, 9): case(f"sort list {c}", lambda n: by_weight(n, fields(n, c, a=("FLOAT", R(n, 50))).outputs["a"]))
case("sort list group", lambda n: by_weight(n, R(n, 50), **{"Group ID": fields(n, 6, a=("INT", R(n, 2, 3))).outputs["a"]}))
case("sort strings", lambda n: texts(n, n("GeometryNodeSortList", {"List": split(n, "1,22,333", ","), "Sort Weight": R(n, 50, 1)}, socket_type="STRING").outputs[0]))
case("filter strings", lambda n: texts(n, n("GeometryNodeFilterList", {"List": split(n, "1,22,333", ","), "Selection": n("FunctionNodeCompare", {"A": I(n), "B": 1}, data_type="INT", operation="NOT_EQUAL").outputs[0]}, socket_type="STRING").outputs[0]))


def fmt(n):
    f = n("FunctionNodeFormatString", {"Format": "{a}{b}"})
    f.format_items.new("INT", "a"); f.format_items.new("STRING", "b")
    fill(n.g, f, {"a": nums(n), "b": split(n, "7,8", ",")})
    return texts(n, f.outputs[0])


case("format", fmt)
case("string by a list", lambda n: texts(n, item(n, split(n, "1,22,333", ","), nums(n, 2), "STRING")))
case("strings of a field", lambda n: texts(n, fields(n, 3, a=("STRING", "45")).outputs["a"]))
case("text as number", lambda n: shown(n, split(n, "1,22,333", ","), "INT"))


def clos(n, name, t="INT", field=False):
    e = n("NodeClosureOutput"); s = n("NodeClosureInput"); s.pair_with_output(e)
    e.input_items.new(t, name); e.output_items.new("INT", "a")
    n.g.links.new(n("FunctionNodeIntegerMath", {0: s.outputs[0], 1: I(n) if field else 3}).outputs[0], e.inputs["a"])
    c = n("GeometryNodeClosureToList", {"Count": 4, "Closure": e.outputs["Closure"]})
    c.list_items.new("INT", "a")
    return shown(n, c.outputs["a"], "INT")


case("closure other name", lambda n: clos(n, "Foo"))
case("closure float", lambda n: clos(n, "Index", "FLOAT"))
case("closure field", lambda n: clos(n, "Index", field=True))
case("menus combined", lambda n: told(n, lambda: item(n, combined(n, "MENU", [None, None]), 1, "MENU")))
case("combine single of fields", lambda n: shown(n, combined(n, "INT", [4, n("AttributeStatistic", {"Geometry": n("Points"), "Attribute": 3}).outputs["Mean"]]), "INT"))
case("combine none", lambda n: shown(n, combined(n, "INT", []), "INT"))
case("index a field list", lambda n: stored(n, n("Points", {"Count": 4}), {"x": item(n, nums(n, 4), R(n, 3), "INT")}))
case("index as float", lambda n: stored(n, n("Points", {"Count": 4}), {"x": item(n, nums(n, 4), n("ShaderNodeValue"), "INT")}))
case("mix", lambda n: shown(n, n("ShaderNodeMix", {"Factor": 0.5, "A": fields(n, 3, a=("FLOAT", I(n))).outputs["a"], "B": 9.0}).outputs[0], "FLOAT"))
case("compare text", lambda n: shown(n, n("FunctionNodeCompare", {"A": split(n, "1,22,333", ","), "B": "22"}, data_type="STRING", operation="EQUAL").outputs[0], "BOOLEAN"))
case("matrix", lambda n: shown(n, n("FunctionNodeCombineTransform", {0: fields(n, 3, a=("VECTOR", rand(n, (0, 0, 0), (1, 1, 1)))).outputs["a"]}).outputs[0], "MATRIX"))
case("ramp", lambda n: shown(n, n("ShaderNodeValToRGB", {0: fields(n, 3, a=("FLOAT", n("ShaderNodeMath", {0: I(n), 1: 0.3}, operation="MULTIPLY"))).outputs["a"]}).outputs[0], "RGBA"))
case("large", lambda n: stored(n, n("Points", {"Count": 3000}), {"x": item(n, fields(n, 3000, a=("FLOAT", rand(n, 0, 1, 1, "FLOAT"))).outputs["a"], I(n), "FLOAT")}))


def input_menu(n):
    """An Input Menu node's choice, which a .blend file must keep"""
    chosen = n("FunctionNodeInputMenu")
    m = menu(n, chosen.outputs[0])
    chosen.value = "B"
    return stored(n, n("Points"), {"chosen": m})


case("input menu", input_menu)
