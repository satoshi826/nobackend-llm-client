# Texts read, changed and written with values in them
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
KIND_LIST = ["FLOAT", "INT", "BOOLEAN", "FLOAT_VECTOR", "FLOAT_COLOR", "QUATERNION", "FLOAT4X4"]


def of_type(n, kind, seed=1):
    v = rand(n, (-1, -1, -1), (1, 1, 1), seed)
    turn = n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), seed)})
    if kind == "FLOAT":
        return rand(n, -1, 1, seed, "FLOAT")
    if kind == "INT":
        return rand(n, -20, 20, seed, "INT")
    if kind == "BOOLEAN":
        return some(n, seed, 0.7)
    if kind == "FLOAT_COLOR":
        return rand(n, (0, 0, 0), (1, 1, 1), seed)
    return turn if kind == "QUATERNION" else n("FunctionNodeCombineTransform", {0: v, 1: turn}) if kind == "FLOAT4X4" else v


def cloud(n, count=60, seed=50):
    return n("Points", {"Count": count, "Position": rand(n, (-2, -2, -2), (5, 2, 2), seed)})


def curves(n):
    a = n("CurvePrimitiveCircle", {"Resolution": 5})
    b = n("CurvePrimitiveQuadrilateral")
    return n("JoinGeometry", {0: [a, b, n("CurvePrimitiveLine")]})


def instances(n):
    return n("InstanceOnPoints", {"Points": cloud(n, 7), "Instance": n("MeshCube")})


def told(name, asked):
    """What text nodes give, forty to an object: a text as its hash, a number as it is"""
    for first in range(0, len(asked), 40):
        def ask(n):
            c = n("Points", {"Count": 1})
            for i, (kind, given, settings) in enumerate(asked[first:first + 40]):
                for out in n("FunctionNode" + kind, given, **settings).outputs:
                    c = stored(n, c, {f"{i} {out.name}": n("FunctionNodeHashValue", {"Value": out}, data_type="STRING") if out.type == "STRING" else out})
            return c
        case(f"{name}_{first}", ask)


WORDS = ["", "abc", "Straße éÀ", "日本語", "x y  z", "👍🏽 ok"]
told("words", [(k, {"String": s}, {}) for s in WORDS for k in ("StringLength", "ReverseString")] + [("SetStringCase", {"String": s, "Case": c}, {}) for s in WORDS for c in ("Uppercase", "Lowercase")] + [("InputSpecialCharacters", {}, {})])
told("slice", [("SliceString", {"String": s, "Position": p, "Length": l}, {}) for s in WORDS for p, l in [(0, 10), (1, 1), (-2, 5), (2, -1), (9, 3), (0, 0), (-9, 8), (1, 2147483647)]])
PAIRS = [("banana", "an"), ("banana", "ana"), ("banana", ""), ("", "a"), ("", ""), ("éaéa", "a"), ("aaaa", "aa"), ("ABC", "b"), ("👍a👍a", "a"), ("a.c", "."), ("abc", "abcd")]
told("find", [("FindInString", {"String": s, "Search": k, "Mode": m}, {}) for s, k in PAIRS for m in ("From Start", "From End")])
told("match", [("MatchString", {"String": s, "Key": k, "Operation": m}, {}) for s, k in PAIRS for m in ("Starts With", "Ends With", "Contains")])
told("replace", [("ReplaceString", {"String": s, "Find": k, "Replace": r}, {}) for s, k in PAIRS for r in ("", "X", "$&", "aa")])
told("trim", [("TrimString", {"String": s, "Characters": c, "Whitespace": w, "Start": a, "End": b}, {}) for s in ["  a b \t\n", "xxaxbxx", "日 a 日", "　wide　", "--..x..--"] for c in ("", "x", "日", "-.") for w, a, b in [(True, True, True), (False, True, True), (True, True, False), (True, False, True)]])
FLOATS = [0.0, 1.0, -1.5, 0.1, 1 / 3, 1e10, 1e-7, 123456.789, 2.5, 3.5, -0.0, -0.4, 0.05, 1e30, -2.5]
told("float", [("ValueToString", {"Value": v, "Decimals": d}, {}) for v in FLOATS for d in (0, 1, 3, -2, 12)])
told("int", [("ValueToString", {"Value": v, "Base": b, "Padding": p}, {"data_type": "INT"}) for v in (0, 1, -1, 255, -255, 2147483647, -2147483648) for b in (10, 2, 16, 36, 1, 40) for p in (0, 5, -3)])
NUMBERS = ["12", " 12", "12abc", "abc", "", "-3.5", "1e3", "+7", "0x1F", "1.5.2", ".5", "5.", "-", "1e", "1e-", "-.5", "99999999999", "1,5", "FF", "zz", "101", "1_0", "é1", "1e400", "1e-60", "1e-40", "-0", "2147483648", "-2147483648", "0e9", "."]
told("read", [("StringToValue", {"String": s}, {}) for s in NUMBERS])
told("read_int", [("StringToValue", {"String": s, "Base": b}, {"data_type": "INT"}) for s in NUMBERS for b in (10, 2, 16, 36, 1, 40)])


def formats(name, texts, items):
    """Texts with values put in, forty to an object"""
    for first in range(0, len(texts), 40):
        def write(n):
            c = n("Points", {"Count": 1})
            for i, text in enumerate(texts[first:first + 40]):
                f = n("FunctionNodeFormatString", {"Format": text})
                for kind, item, _ in items:
                    f.format_items.new(kind, item)
                for k, (_, _, v) in enumerate(items):
                    f.inputs[k + 1].default_value = v
                c = stored(n, c, {str(i): n("FunctionNodeHashValue", {"Value": f}, data_type="STRING")})
            return c
        case(f"{name}_{first}", write)


FORMATS = [
    "{i}", "{}", "{} {}", "{0} {1}", "{0}{neg}", "{}{0}", "{{}}", "{{{i}}}", "{f}", "{g}", "{e}", "{t}",
    "{w}", "{z}", "{f:.2f}", "{f:.2}", "{f:10.3f}|", "{f:<10.3f}|", "{f:^10.3f}|", "{f:+}", "{f:e}", "{f:g}", "{f:%}", "{f:d}",
    "{i:03}", "{i:03d}", "{i:>5}|", "{i:<5}|", "{i:^5}|", "{i:*^5}|", "{i:x}", "{i:X}", "{i:#x}", "{i:b}", "{i:#b}", "{i:o}",
    "{i:.2f}", "{i:f}", "{i:+d}", "{i: d}", "{big:,}", "{big:_}", "{big:n}", "{neg:05}", "{neg:x}", "{neg:=6}|", "{s}", "{s:>6}|",
    "{s:<6}|", "{s:^6}|", "{s:.2}", "{s:s}", "{s:d}", "{s:03}", "{i:###}", "{i:####}", "{neg:###}", "{f:#.##}", "{f:##.###}", "{f:.##}",
    "{f:###}", "{i:##.##}", "{s:###}", "{none}", "{9}", "{10}", "{i", "i}", "}{", "{i:}", "{i!r}", "{s!s}",
    "{i.x}", "{i[0]}", "{ i }", "plain", "", "{i:zz}", "{f:F}", "{f:E}", "{f:G}", "{f:.0f}", "{g:.0f}", "{i:e}",
    "{i:5}|", "{f:5}|", "a{i}b{f:.1f}c{s}", "日{i}本", "{f:.3}", "{e:.3}", "{big:.3}", "{i:-}", "{i:05.1f}", "{z:.3g}", "{e:f}", "{w:.1f}",
    "{w:g}", "{w:.3}", "{i:05x}", "{i:#06x}", "{s:*>7}", "{s:é>7}", "{f:-10}|", "{i:0}", "{s:}", "{f:}", "{1:03} {0:x}", "{f:.1%}",
    "{s:>8}|", "{s:^8}|", "{s:<8}|", "{s:.1}|", "{s:.0}|", "{s:>8.2}|", "{s:08}|", "{s:+}", "{my name}", "{1st}", "{e}|", "{e:>3}|",
    "{i:<05}|", "{i:^05}|", "{i:>05}|", "{i:*<05}|", "{neg:<6}|", "{neg:^6}|", "{neg:+}", "{neg: }", "{neg:#}", "{neg:####}", "{neg:##.#}", "{i:.##}",
    "{i:#}", "{i:-05}", "{i: 05}", "{i:+05}", "{neg:o}", "{neg:b}", "{neg:X}", "{i:B}", "{i:a}", "{i:s}", "{i:.2}", "{i:L}",
    "{i:0>5}", "{i:0<5}", "{i:}}}", "{i}}", "{{i}", "{i:{", "{i:####x}", "{i:x###}", "{i: ###}", "{i:+###}", "{i:>###}", "###",
    "{##}", "{:###}", "{ }", "{i }", "{ i}", "{00}", "{01}", "{-1}", "{i:>}", "{i:*}", "{i:<}", "{i:00}",
    "{i:005}", "{i:0.}", "{f:.}", "{f:0}", "{f:00.2f}", "{f:.02f}", "{f:5.}", "{s:<}", "{:}{:}", "{i:}>5}", "{i:{>5}", "{neg:06x}",
    "{i:+x}", "{i:>+5}", "{i:+>5}", "{i:>-5}|", "{i:> 5}|", "{s:-}", "{s: }", "{}{i}{}", "{f:.3f}{0}{}{}", "{0}{}", "{i}{}", "{}{i}",
    "{}{0}{}", "{}{}{i}{0}", "{m:}", "{s:日>5}", "{s:>5}{", "{i:9999999999}", "{i:.}", "{:.3f}", "{0:.3f}", "{2:.3f}", "{2:.60f}", "{2:.60}",
    "{i:#.}", "{i:#.#.#}", "{f:#.#.#}", "{f:#.}", "{i:.###}", "{f:.#f}", "{neg:.#}", "{neg:#####.#}", "{m:#.###}", "{m:####}", "{m:+08.3f}", "{m: 8.3f}",
    "{m:x>8.3f}", "{__x}", "{_1st}", "{my_name}", "{My_name}", "{i:d}{f:g}", "{i:5d}", "{i:>5x}", "{f:>12e}", "{f:.0}", "{f:#g}", "{f:-.2f}",
    "{s:*^9s}", "{s:.3s}", "{s:.9s}", "{i:+0}", "{i: 0d}", "{i:0d}", "{f:0f}", "{m:0>+9.2f}", "é{i}é",
]
formats("format", FORMATS, [("INT", "i", 7), ("INT", "neg", -42), ("FLOAT", "f", 3.14159), ("STRING", "s", "日本a"), ("FLOAT", "m", -0.5), ("STRING", "my name", "sp"), ("INT", "1st", 5), ("STRING", "e", ""), ("INT", "big", 1234567), ("FLOAT", "w", 3.0), ("FLOAT", "z", 1e-7), ("FLOAT", "t", 0.1), ("FLOAT", "g", 2.5)])
NUMERIC = [
    "{}", "{:g}", "{:.3}", "{:.0}", "{:.9}", "{:+}", "{: }", "{:6}|", "{:06}|", "{:<6}|", "{:^7}|", "{:<06}|",
    "{:06.1f}", "{:#}", "{:##}", "{:###}", "{:.#}", "{:.##}", "{:#.#}", "{:##.##}", "{:+.1e}", "{:.0e}", "{:.1g}", "{:010.2e}",
    "{:.2F}", "{:x}", "{:s}",
]
for i, v in enumerate([1234567.0, 9999999.0, 1e7, 1e15, 1e17, 123456789012.0, 0.0001, 0.000099999, 1 / 3, 100.0, 0.0, -0.0, -2.0, 3.0, 2.5, -2.5, 0.05, -0.04, 999.996]):
    formats(f"number_{i}", NUMERIC, [("FLOAT", "v", v)])
case("name", lambda n: n("StoreNamedAttribute", {0: cloud(n, 3), "Name": n("FunctionNodeSliceString", {"String": "the name", "Position": 4}), "Value": 2.0}))
