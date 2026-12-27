# String to Curves: a text's characters as instances of their outlines, in lines, in a box, with what each node output says
import os
import sys

import bpy

# The outlines here are Inter's: Blender gets them as a font. The scripts here have no fonts to load
INTER = os.path.join(os.path.dirname(sys.argv[-2]), "..", "inter.otf") if len(sys.argv) > 2 else ""
FONT = bpy.data.fonts.load(os.path.abspath(INTER)) if INTER and os.path.exists(INTER) else None


def case(name, make):
    """An object whose geometry nodes give what make returns: n(type, {input: value or socket}, setting=...) adds a node"""
    ob = bpy.data.objects.new(name, bpy.data.curves.new(name, "CURVE"))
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


def text(n, string, **inputs):
    """The node; an input is named with _ for its spaces"""
    given = {k.replace("_", " "): v for k, v in inputs.items()}
    return n("StringToCurves", {"String": string, **({"Font": FONT} if FONT else {}), **given})


def told(n, t):
    """The instances with what the node says of each, and with the text a box cuts off as the name of an attribute"""
    c = t.outputs["Curve Instances"]
    for name, kind in (("Line", "INT"), ("Word", "INT"), ("Pivot Point", "FLOAT_VECTOR")):
        c = n("StoreNamedAttribute", {"Geometry": c, "Name": name, "Value": t.outputs[name]}, data_type=kind, domain="INSTANCE")
    if t.inputs["Overflow"].default_value == "Truncate":
        rest = n("GeometryNodeStringJoin", {"Strings": [n("FunctionNodeInputString", string="rest:"), t.outputs["Remainder"]], "Delimiter": "|"})
        c = n("StoreNamedAttribute", {"Geometry": c, "Name": rest, "Value": 1.0}, data_type="FLOAT", domain="INSTANCE")
    return c


def both(name, string, **inputs):
    """As instances, and as the curves Realize Instances makes of them"""
    case(name, lambda n: told(n, text(n, string, **inputs)))
    case(name + "_real", lambda n: n("RealizeInstances", {0: told(n, text(n, string, **inputs))}))


both("one", "g")
both("none", "")
both("word", "Letter")
both("lines", "Two lines\nof text")
both("blanks", "  a  b \t c\n\n d ")
both("signs", "S8&@%Øæ{}!?i;", Size=2.5)
case("ascii", lambda n: told(n, text(n, "".join(map(chr, range(32, 127))))))

LONG = "The quick brown fox-like dog jumps over it\nand on  again"
AX = ["Left", "Center", "Right", "Justify", "Flush"]
AY = ["Top", "Top Baseline", "Middle", "Bottom Baseline", "Bottom"]
for x in AX:
    case("x_" + x, lambda n: told(n, text(n, "One\nand two ", Align_X=x)))
    case("x_wide_" + x, lambda n: told(n, text(n, LONG, Align_X=x, Text_Box_Width=6.0, Size=0.8)))
for y in AY:
    case("y_" + y, lambda n: told(n, text(n, "One\nand\ntwo", Align_Y=y, Line_Spacing=1.3)))
    for how in ("Scale To Fit", "Truncate"):
        case(f"y_{how}_{y}", lambda n: told(n, text(n, LONG, Align_Y=y, Overflow=how, Text_Box_Width=5.0, Text_Box_Height=2.6)))
for p in ("Midpoint", "Top Left", "Top Center", "Top Right", "Bottom Left", "Bottom Center", "Bottom Right"):
    case("pivot_" + p, lambda n: told(n, text(n, "ag j", Pivot_Point=p, Size=1.7)))
for k, values in {"Character_Spacing": (0.5, 1.6), "Word_Spacing": (0.2, 2.5), "Line_Spacing": (0.6, 1.8), "Size": (0.0, 0.3, 4.0)}.items():
    for v in values:
        for x in ("Left", "Right", "Justify"):
            case(f"{k}_{v}_{x}", lambda n: told(n, text(n, LONG, **{k: v}, Align_X=x)))
            case(f"{k}_{v}_{x}_box", lambda n: told(n, text(n, LONG, **{k: v}, Align_X=x, Text_Box_Width=6.0)))
for how in ("Overflow", "Scale To Fit", "Truncate"):
    for w, h in ((0.0, 0.0), (4.0, 0.0), (0.0, 1.5), (4.0, 1.5), (4.0, 0.5), (30.0, 9.0), (2.0, 4.0)):
        case(f"box_{how}_{w}_{h}", lambda n: told(n, text(n, LONG, Overflow=how, Text_Box_Width=w, Text_Box_Height=h)))
    case(f"box_{how}_long", lambda n: told(n, text(n, "Unbreakable", Overflow=how, Align_Y="Top", Text_Box_Width=2.0, Text_Box_Height=2.5)))
    both(f"box_{how}", LONG, Overflow=how, Align_X="Center", Align_Y="Middle", Text_Box_Width=5.0, Text_Box_Height=2.0, Size=1.2)

# Each letter turned about its pivot point, and the text read as a chain of nodes
case("turned", lambda n: (lambda t: n("RotateInstances", {0: t.outputs[0], "Rotation": (0, 0, 0.5), "Pivot Point": t.outputs["Pivot Point"]}))(text(n, "Turn it")))
case("number", lambda n: told(n, text(n, n("FunctionNodeValueToString", {"Value": 3.14159, "Decimals": 2}), Size=0.5)))
