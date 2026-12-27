# Curves drawn by hand: Float Curve, RGB Curves, Vector Curves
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


def line(n, low, high, count=160):
    """Points, and a number for each: evenly from low to high"""
    at = n("ShaderNodeMath", {0: n("InputIndex"), 1: (high - low) / (count - 1), 2: low}, operation="MULTIPLY_ADD")
    return n("Points", {"Count": count}), at


def draw(node, curve, points, handles="AUTO"):
    """Gives a curve of a node these points, added in no order. handles: of all, or of each"""
    c = node.mapping.curves[curve]
    for x, y in reversed(points[1:-1]):
        c.points.new(x, y)
    for i, q in enumerate(points):
        p = c.points[i]
        p.location, p.handle_type, p.select = q, handles if isinstance(handles, str) else handles[i], False


def curve(n, value, points, handles="AUTO", factor=1.0, **settings):
    node = n("ShaderNodeFloatCurve", {"Factor": factor, "Value": value})
    for k, v in settings.items():
        setattr(node.mapping, k, v)
    draw(node, 0, points, handles)
    node.mapping.update()
    return node


S = [(0, 0), (0.25, 0.1), (0.75, 0.9), (1, 1)]
ZIG = [(0, 0.2), (0.3, 0.8), (0.6, 0.1), (1, 0.7)]
WIDE = [(-0.6, 0.4), (0.1, -0.3), (0.45, 1.4), (1.7, 0.2)]


def floats(n):
    c, x = line(n, -1, 2)
    out = {"start": curve(n, x, [(0, 0), (1, 1)]), "s": curve(n, x, S)}
    for how in ["AUTO", "VECTOR", "AUTO_CLAMPED"]:
        out["zig_" + how] = curve(n, x, ZIG, how)
        out["free_" + how] = curve(n, x, WIDE, how, use_clip=False)
        out["flat_" + how] = curve(n, x, WIDE, how, use_clip=False, extend="HORIZONTAL")
        out["held_" + how] = curve(n, x, WIDE, how)
    out["mixed"] = curve(n, x, ZIG, ["VECTOR", "AUTO", "VECTOR", "AUTO_CLAMPED"])
    out["mixed_2"] = curve(n, x, ZIG, ["AUTO_CLAMPED", "VECTOR", "AUTO", "AUTO"], use_clip=False)
    out["short"] = curve(n, x, [(0.2, 0.9), (0.7, 0.2)], use_clip=False)
    out["short_flat"] = curve(n, x, [(0.2, 0.9), (0.7, 0.2)], extend="HORIZONTAL")
    out["bounds"] = curve(n, x, ZIG, clip_min_x=-0.5, clip_min_y=0.3, clip_max_x=1.5, clip_max_y=0.6)
    out["steep"] = curve(n, x, [(0, 0), (0.02, 0.9), (0.5, 0.3), (0.98, 0.9), (1, 0)])
    out["step"] = curve(n, x, [(0, 0.1), (0.5, 0.1), (0.5, 0.8), (1, 0.8)], "VECTOR")
    # Its end goes straight up
    out["wall"] = curve(n, x, [(0, 0), (0.3, 0.8), (0.6, 0.1), (1, 1)])
    out["wall_free"] = curve(n, x, [(0.1, 0.1), (0.4, 0.8), (0.7, 0.1), (0.9, 1)], use_clip=False)
    return stored(n, c, out)


def factors(n):
    c, x = line(n, -0.5, 1.5)
    out = {f"by_{i}": curve(n, x, ZIG, factor=f) for i, f in enumerate([0.0, 0.35, 1.0])}
    ramp = n("ShaderNodeMath", {0: n("InputIndex"), 1: 0.02, 2: -1}, operation="MULTIPLY_ADD")
    out["by_field"] = curve(n, x, ZIG, factor=ramp)
    out["single"] = curve(n, 0.4, ZIG)
    return stored(n, c, out)


def edited(n):
    c, x = line(n, -0.5, 1.5)
    out = {}
    # A point that is taken away, one put past the next, and one that is chosen and lies outside of the bounds
    a = curve(n, x, ZIG)
    a.mapping.curves[0].points.remove(a.mapping.curves[0].points[1])
    a.mapping.update()
    out["removed"] = a
    a = curve(n, x, ZIG)
    a.mapping.curves[0].points[1].location = (0.8, 0.9)
    a.mapping.update()
    out["passed"] = a
    a = curve(n, x, ZIG)
    a.mapping.curves[0].points.new(-0.4, 1.3)
    a.mapping.update()
    out["chosen"] = a
    a = n("ShaderNodeFloatCurve", {"Value": x})
    draw(a, 0, ZIG)
    out["never_updated"] = a
    return stored(n, c, out)


def colors(n):
    c, x = line(n, -0.5, 1.5)
    tint = n("FunctionNodeCombineColor", {"Red": x, "Green": n("ShaderNodeMath", {0: x, 1: 0.6}, operation="MULTIPLY"), "Blue": rand(n, -0.2, 1.2, 1, "FLOAT"), "Alpha": rand(n, 0, 1, 2, "FLOAT")})
    out = {}
    for name, factor, settings in [("whole", 1.0, {}), ("part", 0.4, {}), ("flat", 1.0, {"extend": "HORIZONTAL"}), ("levels", 1.0, {"black_level": (0.1, 0.2, 0), "white_level": (0.8, 0.5, 2), "tone": "FILMLIKE"}), ("free", 1.0, {"use_clip": False})]:
        a = n("ShaderNodeRGBCurve", {"Fac": factor, "Color": tint})
        for k, v in settings.items():
            setattr(a.mapping, k, v)
        draw(a, 0, ZIG, "VECTOR")
        draw(a, 1, [(0, 1), (1, 0)])
        draw(a, 2, [(0, 0.2), (0.5, 0.5), (1, 0.6)])
        draw(a, 3, S)
        a.mapping.update()
        out[name] = a
    out["start"] = n("ShaderNodeRGBCurve", {"Color": tint})
    return stored(n, c, out)


def vectors(n):
    c, x = line(n, -2, 2)
    way = n("ShaderNodeCombineXYZ", {"X": x, "Y": n("ShaderNodeMath", {0: x, 1: -0.5}, operation="MULTIPLY"), "Z": rand(n, -1.5, 1.5, 1, "FLOAT")})
    out = {}
    for name, factor, settings in [("whole", 1.0, {}), ("part", 0.3, {}), ("flat", 1.0, {"extend": "HORIZONTAL"})]:
        a = n("ShaderNodeVectorCurve", {"Fac": factor, "Vector": way})
        for k, v in settings.items():
            setattr(a.mapping, k, v)
        draw(a, 0, [(-1, -1), (-0.2, 0.5), (1, 1)])
        draw(a, 1, [(-1, 1), (1, -1)])
        draw(a, 2, [(-1, 0), (-0.4, 0.8), (0.3, -0.9), (1, 0)], "AUTO_CLAMPED")
        a.mapping.update()
        out[name] = a
    out["start"] = n("ShaderNodeVectorCurve", {"Vector": way})
    return stored(n, c, out)


for f in [floats, factors, edited, colors, vectors]:
    case(f.__name__, f)
