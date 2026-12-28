# What a menu has chosen after the items of its Menu Switch changed, wherever the choice is kept.
# A change makes the sockets anew: they are looked up again each time, never kept
import bpy

G = "GeometryNode"


def tree(name, menu=False):
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    if menu: g.interface.new_socket("Menu", in_out="INPUT", socket_type="NodeSocketMenu")
    return g


def add(g, kind, name, **settings):
    n = g.nodes.new(kind if "Node" in kind else G + kind)
    n.name = name
    for k, v in settings.items(): setattr(n, k, v)
    return n


def link(g, a, out, b, into):
    g.links.new(g.nodes[a].outputs[out], g.nodes[b].inputs[into])


def number(g, name):
    """Gives each item of a Menu Switch its own number"""
    for s in g.nodes[name].inputs:
        if s.identifier.startswith("Item_"): s.default_value = 2 + 3 * int(s.identifier[5:])


def switch(g, items="ABC", name="M"):
    m = add(g, "MenuSwitch", name, data_type="INT")
    m.enum_items.clear()
    for x in items: m.enum_items.new(x)
    number(g, name)


def shown(g, name="M", socket=0):
    """The object: a line of as many points as the Menu Switch gives"""
    add(g, "MeshLine", "Line"); add(g, "NodeGroupOutput", "Out")
    link(g, name, socket, "Line", "Count"); link(g, "Line", 0, "Out", 0)
    return obj(g)


def obj(g, name=None, data=None):
    o = bpy.data.objects.new(name or g.name, data or bpy.data.meshes.new(name or g.name))
    bpy.context.collection.objects.link(o)
    o.modifiers.new("GN", "NODES").node_group = g
    return o


def given(o, i=2): return getattr(o.modifiers[0].properties.inputs, f"Socket_{i}")


def own(g):
    switch(g); shown(g)
    g.nodes["M"].inputs[0].default_value = "B"


def input_menu(g):
    switch(g); add(g, "FunctionNodeInputMenu", "I"); link(g, "I", 0, "M", 0); shown(g)
    g.nodes["I"].value = "B"


def through(g):
    """Leads the menu a group is given into its Menu Switch"""
    switch(g); add(g, "NodeGroupInput", "In"); link(g, "In", "Menu", "M", 0)


def default(g):
    g.interface.new_socket("Menu", in_out="INPUT", socket_type="NodeSocketMenu")
    through(g)
    g.interface.items_tree["Menu"].default_value = "B"
    shown(g)


def modifier(g):
    g.interface.new_socket("Menu", in_out="INPUT", socket_type="NodeSocketMenu")
    through(g)
    given(shown(g)).value = "B"


def group_node(g):
    """The Menu Switch is in a group inside this one"""
    h = tree(g.name + " in", True)
    through(h); add(h, "MeshLine", "Line"); add(h, "NodeGroupOutput", "Out"); link(h, "M", 0, "Line", "Count"); link(h, "Line", 0, "Out", 0)
    add(g, "Group", "G", node_tree=h); add(g, "NodeGroupOutput", "Out"); link(g, "G", 0, "Out", 0)
    g.nodes["G"].inputs["Menu"].default_value = "B"
    obj(g)
    return h


def index_switch(g):
    switch(g); add(g, "IndexSwitch", "X", data_type="MENU"); link(g, "X", 0, "M", 0); shown(g)
    g.nodes["X"].inputs[1].default_value = "B"


def repeat(g):
    switch(g); a = add(g, "RepeatInput", "S"); b = add(g, "RepeatOutput", "E"); a.pair_with_output(b); b.repeat_items.new("MENU", "Menu")
    link(g, "S", "Menu", "E", "Menu"); link(g, "E", "Menu", "M", 0); shown(g)
    g.nodes["S"].inputs["Menu"].default_value = "B"


def rename(m): m.enum_items["B"].name = "Second"
def remove(m): m.enum_items.remove(m.enum_items["B"])
def move(m): m.enum_items.move(1, 0)
def clear(m): m.enum_items.clear()


def again(m):
    remove(m); m.enum_items.new("B")


def anew(m):
    clear(m); m.enum_items.new("B"); m.enum_items.new("X")


def before(m): m.enum_items.remove(m.enum_items["A"])


def swapped(m):
    m.enum_items["B"].name = "Z"; m.enum_items["A"].name = "B"


for holder in (own, input_menu, default, modifier, group_node, index_switch, repeat):
    for change in (rename, remove, again, move, clear, anew, before, swapped):
        g = tree(f"{holder.__name__} {change.__name__}")
        g = holder(g) or g
        change(g.nodes["M"]); number(g, "M")

# one menu into two switches: Python has no name for the choice, but each still goes by the number
for change in (None, rename, remove, again, move):
    g = tree(f"two {change.__name__ if change else 'as they are'}")
    input_menu(g); switch(g, "PQR", "N"); link(g, "I", 0, "N", 0)
    if change: change(g.nodes["M"]); number(g, "M")
    add(g, "FunctionNodeIntegerMath", "Sum"); link(g, "M", 0, "Sum", 0); link(g, "N", 0, "Sum", 1); link(g, "Sum", 0, "Line", "Count")

# what a menu that is no longer linked, or linked to another switch, has chosen
g = tree("another switch"); input_menu(g); g.nodes["I"].value = "C"
g.links.remove(next(l for l in g.links if l.to_node.name == "M"))
switch(g, "PQ", "N"); link(g, "I", 0, "N", 0); link(g, "N", 0, "Line", "Count")
g = tree("unlinked"); input_menu(g); g.links.remove(next(l for l in g.links if l.to_node.name == "M")); g.nodes["M"].inputs[0].default_value = "C"

# the outputs that say which item is chosen
for change in (None, move, remove):
    g = tree(f"chosen {change.__name__ if change else 'as it is'}"); switch(g)
    g.nodes["M"].inputs[0].default_value = "B"
    if change: change(g.nodes["M"]); number(g, "M")
    add(g, "Points", "P"); add(g, "NodeGroupOutput", "Out"); last = "P"
    for i, s in enumerate(list(g.nodes["M"].outputs)):
        if s.type != "BOOLEAN" or not s.enabled: continue
        add(g, "StoreNamedAttribute", f"S{i}", data_type="BOOLEAN"); g.nodes[f"S{i}"].inputs["Name"].default_value = f"c{i}"
        link(g, last, 0, f"S{i}", "Geometry"); link(g, "M", i, f"S{i}", "Value"); last = f"S{i}"
    link(g, last, 0, "Out", 0)
    obj(g, data=bpy.data.curves.new(g.name, "CURVE"))

# a menu that is a field: each point chooses its own, and an item that is gone gives none
for kind in ("INT", "FLOAT", "VECTOR"):
    for change in (None, remove, move):
        g = tree(f"field {kind} {change.__name__ if change else 'as it is'}")
        switch(g); add(g, "IndexSwitch", "X", data_type="MENU"); g.nodes["X"].index_switch_items.new(); link(g, "X", 0, "M", 0)
        for i, c in enumerate("CAB"): g.nodes["X"].inputs[1 + i].default_value = c
        if change: change(g.nodes["M"])
        g.nodes["M"].data_type = kind
        for i, s in enumerate(x for x in g.nodes["M"].inputs if x.identifier.startswith("Item_")): s.default_value = (i + 1, 0, 5) if kind == "VECTOR" else i + 1
        add(g, "InputIndex", "Index"); link(g, "Index", 0, "X", "Index")
        add(g, "Points", "P"); g.nodes["P"].inputs["Count"].default_value = 4
        add(g, "StoreNamedAttribute", "S", data_type={"VECTOR": "FLOAT_VECTOR"}.get(kind, kind)); g.nodes["S"].inputs["Name"].default_value = "v"
        add(g, "NodeGroupOutput", "Out"); link(g, "P", 0, "S", "Geometry"); link(g, "M", 0, "S", "Value"); link(g, "S", 0, "Out", 0)
        obj(g, data=bpy.data.curves.new(g.name, "CURVE"))

# a number goes through a bundle, and another switch, or a node with a menu of its own, picks by it
def bundled(g, value):
    input_menu(g); g.links.remove(next(l for l in g.links if l.to_node.name == "M"))
    a = add(g, "NodeCombineBundle", "Join"); a.bundle_items.new("MENU", "m"); b = add(g, "NodeSeparateBundle", "Part"); b.bundle_items.new("MENU", "m")
    switch(g, "XYZ", "Told"); add(g, "IndexSwitch", "X", data_type="MENU"); link(g, "X", 0, "Told", 0); g.nodes["X"].inputs[1].default_value = value
    link(g, "X", 0, "Join", 0); link(g, "Join", 0, "Part", 0)


for value in "XYZ":
    g = tree(f"bundle {value}"); bundled(g, value); link(g, "Part", 0, "M", 0)
    g = tree(f"bundle resample {value}"); bundled(g, value)
    add(g, "CurvePrimitiveLine", "Curve"); add(g, "ResampleCurve", "R"); g.nodes["R"].inputs["Count"].default_value = 4; add(g, "CurveToMesh", "Mesh")
    link(g, "Curve", 0, "R", "Curve"); link(g, "Part", 0, "R", "Mode"); link(g, "R", 0, "Mesh", "Curve"); link(g, "Mesh", 0, "Out", 0)

# what a modifier starts with, and keeps
g = tree("no number 0", True); switch(g, "ABC"); before(g.nodes["M"]); add(g, "NodeGroupInput", "In"); link(g, "In", "Menu", "M", 0); shown(g)
move(g.nodes["M"])
obj(g, "no number 0, moved")
g = tree("starts", True); through(g); shown(g); g.interface.items_tree["Menu"].default_value = "B"; obj(g, "starts after the default"); g.interface.items_tree["Menu"].default_value = "C"; obj(g, "starts after another")
remove(g.nodes["M"]); obj(g, "starts after a removal")
g.nodes["M"].enum_items.remove(g.nodes["M"].enum_items["C"]); obj(g, "starts with the default gone")
g = tree("early", True); o = obj(g); through(g); add(g, "MeshLine", "Line"); add(g, "NodeGroupOutput", "Out"); link(g, "M", 0, "Line", "Count"); link(g, "Line", 0, "Out", 0)
g = tree("back again", True); through(g); o = shown(g); given(o).value = "C"
h = tree("other", True); switch(h, "PQ"); add(h, "NodeGroupInput", "In"); link(h, "In", "Menu", "M", 0); shown(h)
o.modifiers[0].node_group = h; obj(g, "back again, new"); o.modifiers[0].node_group = g
o = obj(h, "to another"); given(o).value = "Q"; o.modifiers[0].node_group = g
g = tree("bare"); o = obj(h, "through a bare one"); given(o).value = "Q"; o.modifiers[0].node_group = g; o.modifiers[0].node_group = h
g = tree("numbers"); g.interface.new_socket("N", in_out="INPUT", socket_type="NodeSocketInt"); g.interface.items_tree["N"].default_value = 3; add(g, "NodeGroupInput", "In"); add(g, "MeshLine", "Line"); add(g, "NodeGroupOutput", "Out"); link(g, "In", "N", "Line", "Count"); link(g, "Line", 0, "Out", 0)
obj(g); g.interface.items_tree["N"].default_value = 6; obj(g, "numbers after")


# a menu nobody has set, given to nodes with menus of their own
def unset(name, kind, socket, make, value=None, **settings):
    h = tree(name + " in", True); add(h, "NodeGroupInput", "In"); add(h, kind, "K", **settings); add(h, "NodeGroupOutput", "Out"); link(h, "In", "Menu", "K", socket)
    make(h)
    g = tree(name); add(g, "Group", "G", node_tree=h); add(g, "NodeGroupOutput", "Out"); link(g, "G", 0, "Out", 0)
    if value: g.nodes["G"].inputs["Menu"].default_value = value
    obj(g)


def curved(h):
    """A line through the node, as a mesh"""
    add(h, "CurvePrimitiveQuadrilateral", "Curve"); add(h, "CurveToMesh", "Mesh"); link(h, "Curve", 0, "K", 0); link(h, "K", 0, "Mesh", "Curve"); link(h, "Mesh", 0, "Out", 0)


def meshed(h):
    add(h, "MeshCube", "Cube"); link(h, "Cube", 0, "K", 0); link(h, "K", 0, "Out", 0)


def resampled(h):
    h.nodes["K"].inputs["Count"].default_value = 7; curved(h)


def filled(h):
    """As many points as faces: which corner of one is the first is another matter"""
    add(h, "CurvePrimitiveQuadrilateral", "Curve"); add(h, "AttributeDomainSize", "Size"); add(h, "MeshLine", "Line")
    link(h, "Curve", 0, "K", 0); link(h, "K", 0, "Size", 0); link(h, "Size", "Face Count", "Line", "Count"); link(h, "Line", 0, "Out", 0)


def scaled(h):
    h.nodes["K"].inputs["Scale"].default_value = 2; meshed(h)


def rounded(h):
    h.nodes["K"].inputs["Radius"].default_value = 0.25; h.nodes["K"].inputs["Count"].default_value = 3; curved(h)


def moved(h):
    h.nodes["K"].inputs["Translation"].default_value = (1, 2, 3); meshed(h)


def named(h, inputs):
    """A cube with the attribute "ab" through the node"""
    for k, v in inputs.items(): h.nodes["K"].inputs[k].default_value = v
    add(h, "MeshCube", "Cube"); add(h, "StoreNamedAttribute", "S"); h.nodes["S"].inputs["Name"].default_value = "ab"; h.nodes["S"].inputs["Value"].default_value = 2
    link(h, "Cube", 0, "S", 0); link(h, "S", 0, "K", 0); link(h, "K", 0, "Out", 0)


def removed(h): named(h, {"Name": "a*"})
def renamed(h): named(h, {"Old": "a", "New": "c"})


def found(h, names, out):
    for k, v in zip(names, ("xabab", "ab")): h.nodes["K"].inputs[k].default_value = v
    add(h, "MeshLine", "Line"); link(h, "K", out, "Line", "Count"); link(h, "Line", 0, "Out", 0)


def prism(h):
    add(h, "MeshCylinder", "Cylinder"); h.nodes["Cylinder"].inputs["Vertices"].default_value = 7
    link(h, "Cylinder", 0, "K", 0); link(h, "K", 0, "Out", 0)


unset("resample", "ResampleCurve", "Mode", resampled)
unset("resample count", "ResampleCurve", "Mode", resampled, "Count")
unset("fill", "FillCurve", "Mode", filled)
unset("fill n-gons", "FillCurve", "Mode", filled, "N-gons")
unset("fillet", "FilletCurve", "Mode", rounded)
unset("fillet poly", "FilletCurve", "Mode", rounded, "Poly")
unset("scale", "ScaleElements", "Scale Mode", scaled)
unset("scale uniform", "ScaleElements", "Scale Mode", scaled, "Uniform")
unset("transform", "Transform", "Mode", moved)
unset("remove", "RemoveAttribute", "Pattern Mode", removed)
unset("rename", "RenameAttribute", "Mode", renamed)
unset("find", "FunctionNodeFindInString", "Mode", lambda h: found(h, ("String", "Search"), "First Found"))
unset("match", "FunctionNodeMatchString", "Operation", lambda h: found(h, ("String", "Key"), "Result"))
unset("normal", "SetCurveNormal", "Mode", curved)
unset("triangulate", "Triangulate", "Quad Method", meshed)
unset("triangulate n-gons", "Triangulate", "N-gon Method", prism)
unset("subdivide", "SubdivisionSurface", "Boundary Smooth", meshed)
