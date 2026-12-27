# The nodes that work a number, a switch or a vector out of others, on 60 points with random values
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


def numbers(n):
    P = n("Points", {"Count": 60})
    i = n("InputIndex")
    a, b, c = rand(n, -3, 3, 1, "FLOAT"), rand(n, -2, 2, 2, "FLOAT"), rand(n, -1, 1, 3, "FLOAT")
    j, k, l = rand(n, -9, 9, 4, "INT"), rand(n, -4, 4, 5, "INT"), rand(n, -40, 40, 6, "INT")
    p, q = n("FunctionNodeRandomValue", {"Probability": 0.4, "Seed": 7}, data_type="BOOLEAN"), n("FunctionNodeRandomValue", {"Probability": 0.6, "Seed": 8}, data_type="BOOLEAN")
    v, w = rand(n, (-2, -2, -2), (2, 3, 2), 9), rand(n, (-1, -1, -1), (1, 1, 1), 10)
    out = {"a": a, "j": j, "p": p, "v": v}
    # Random values with an id and a seed that are fields themselves, and the ends the other way round
    out["r_id"] = n("FunctionNodeRandomValue", {"Min": 5.0, "Max": -1.0, "ID": j, "Seed": k}, data_type="FLOAT")
    out["r_int"] = n("FunctionNodeRandomValue", {"Min": 5, "Max": -1, "ID": j, "Seed": k}, data_type="INT")
    out["r_int2"] = n("FunctionNodeRandomValue", {"Min": 0, "Max": 2, "ID": k, "Seed": i}, data_type="INT")
    out["r_vec"] = n("FunctionNodeRandomValue", {"Min": v, "Max": w, "ID": k, "Seed": i}, data_type="FLOAT_VECTOR")
    out["r_bool"] = n("FunctionNodeRandomValue", {"Probability": c, "ID": k, "Seed": j}, data_type="BOOLEAN")
    for op in ["AND", "OR", "NOT", "NAND", "NOR", "XNOR", "XOR", "IMPLY", "NIMPLY"]:
        out["bool_" + op] = n("FunctionNodeBooleanMath", {0: p, 1: q} if op != "NOT" else {0: p}, operation=op)
    for op in ["ADD", "SUBTRACT", "MULTIPLY", "DIVIDE", "MULTIPLY_ADD", "ABSOLUTE", "NEGATE", "POWER", "MINIMUM", "MAXIMUM", "SIGN", "DIVIDE_ROUND", "DIVIDE_FLOOR", "DIVIDE_CEIL", "FLOORED_MODULO", "MODULO", "GCD", "LCM"]:
        out["int_" + op] = n("FunctionNodeIntegerMath", {0: j, 1: k, 2: l}, operation=op)
        if op != "DIVIDE_ROUND":  # what it gives past 32 bits follows no rule
            out["big_" + op] = n("FunctionNodeIntegerMath", {0: n("FunctionNodeIntegerMath", {0: l, 1: 65537000}, operation="MULTIPLY"), 1: 7, 2: 2000000000}, operation=op)
    for op in ["ROUND", "FLOOR", "CEILING", "TRUNCATE"]:
        out["whole_" + op] = n("FunctionNodeFloatToInt", {0: a}, rounding_mode=op)
        out["half_" + op] = n("FunctionNodeFloatToInt", {0: n("ShaderNodeMath", {0: j, 1: 2.0}, operation="DIVIDE")}, rounding_mode=op)
    # What a link between sockets of two kinds makes of a value
    for name, f in {"float": a, "int": j, "bool": p, "vec": v}.items():
        out["to_float_" + name] = n("ShaderNodeMath", {0: f, 1: 0.0})
        out["to_int_" + name] = n("FunctionNodeIntegerMath", {0: f, 1: 0})
        out["to_bool_" + name] = n("FunctionNodeBooleanMath", {0: f, 1: False}, operation="OR")
        out["to_vec_" + name] = n("ShaderNodeVectorMath", {0: f, 1: (0, 0, 0)})
        out["to_color_" + name] = n("Switch", {"False": f, "True": f, "Switch": p}, input_type="RGBA")
    color = n("ShaderNodeCombineXYZ", {0: a, 1: b, 2: c})
    color = n("Switch", {"False": color, "True": color, "Switch": p}, input_type="RGBA")
    out["color_float"] = n("ShaderNodeMath", {0: color, 1: 0.0})
    out["color_int"] = n("FunctionNodeIntegerMath", {0: color, 1: 0})
    out["color_bool"] = n("FunctionNodeBooleanMath", {0: color, 1: False}, operation="OR")
    out["color_vec"] = n("ShaderNodeVectorMath", {0: color, 1: (0, 0, 0)})
    return stored(n, P, out)


case("numbers", numbers)


def compares(n):
    P = n("Points", {"Count": 60})
    p = n("FunctionNodeRandomValue", {"Probability": 0.4, "Seed": 7}, data_type="BOOLEAN")
    a, b = rand(n, -1, 1, 1, "FLOAT"), rand(n, -1, 1, 2, "FLOAT")
    j, k = rand(n, -2, 2, 4, "INT"), rand(n, -2, 2, 5, "INT")
    v, w = rand(n, (-1, -1, -1), (1, 1, 1), 9), rand(n, (-1, -1, -1), (1, 1, 1), 10)
    color = lambda x: n("Switch", {"False": x, "True": x, "Switch": p}, input_type="RGBA")
    out = {}
    for op in ["LESS_THAN", "LESS_EQUAL", "GREATER_THAN", "GREATER_EQUAL", "EQUAL", "NOT_EQUAL"]:
        near = op in ("EQUAL", "NOT_EQUAL")
        more = {"Epsilon": 0.3} if near else {}
        out["f_" + op] = n("FunctionNodeCompare", {"A": a, "B": b, **more}, data_type="FLOAT", operation=op)
        out["i_" + op] = n("FunctionNodeCompare", {"A": j, "B": k}, data_type="INT", operation=op)
        for mode in ["ELEMENT", "LENGTH", "AVERAGE", "DOT_PRODUCT", "DIRECTION"]:
            of = {"DOT_PRODUCT": {"C": a}, "DIRECTION": {"Angle": 1.4}}.get(mode, {})
            for wide in [0.3, 0.9] if near else [0]:
                out[f"v_{op}_{mode}_{wide}"] = n("FunctionNodeCompare", {"A": v, "B": w, **of, **({"Epsilon": wide} if near else {})}, data_type="VECTOR", operation=op, mode=mode)
    for op in ["EQUAL", "NOT_EQUAL", "BRIGHTER", "DARKER"]:
        for wide in [0.3, 0.9] if "EQUAL" in op else [0]:
            out[f"c_{op}_{wide}"] = n("FunctionNodeCompare", {"A": color(v), "B": color(w), **({"Epsilon": wide} if "EQUAL" in op else {})}, data_type="RGBA", operation=op)
    # Texts are the same everywhere
    for op in ["EQUAL", "NOT_EQUAL"]:
        for x in ["grass", "stone"]:
            out[f"s_{op}_{x}"] = n("FunctionNodeCompare", {"A": "grass", "B": x}, data_type="STRING", operation=op)
    return stored(n, P, out)


case("compares", compares)


def switches(n):
    P = n("Points", {"Count": 40})
    p = n("FunctionNodeRandomValue", {"Probability": 0.4, "Seed": 7}, data_type="BOOLEAN")
    i = rand(n, -2, 4, 3, "INT")
    a, b = rand(n, -1, 1, 1, "FLOAT"), rand(n, 2, 3, 2, "FLOAT")
    j = rand(n, -5, 5, 4, "INT")
    v, w = rand(n, (-1, -1, -1), (1, 1, 1), 9), rand(n, (2, 2, 2), (3, 3, 3), 10)
    turn = n("FunctionNodeEulerToRotation", {0: v})
    turn2 = n("FunctionNodeEulerToRotation", {0: w})
    m, m2 = n("FunctionNodeCombineTransform", {0: v, 1: turn, 2: w}), n("FunctionNodeCombineTransform", {0: w, 1: turn2, 2: v})
    out = {}
    for kind, x, y in [("FLOAT", a, b), ("INT", j, i), ("BOOLEAN", p, n("FunctionNodeBooleanMath", {0: p}, operation="NOT")), ("VECTOR", v, w), ("RGBA", v, w), ("ROTATION", turn, turn2), ("MATRIX", m, m2)]:
        for name, by in {"field": p, "on": True, "off": False}.items():
            out[f"switch_{kind}_{name}"] = n("Switch", {"Switch": by, "False": x, "True": y}, input_type=kind)
        for name, by in {"field": i, "1": 1, "7": 7, "-1": -1}.items():
            s = n("IndexSwitch", data_type=kind)
            s.index_switch_items.new()
            g = s.id_data
            g.links.new(x if isinstance(x, bpy.types.NodeSocket) else x.outputs[0], s.inputs[1])
            g.links.new(y if isinstance(y, bpy.types.NodeSocket) else y.outputs[0], s.inputs[2])
            if isinstance(by, int):
                s.inputs[0].default_value = by
            else:
                g.links.new(by, s.inputs[0])
            out[f"index_{kind}_{name}"] = s
    return stored(n, P, out)


case("switches", switches)
