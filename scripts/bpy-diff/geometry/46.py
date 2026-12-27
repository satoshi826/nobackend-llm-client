# The nodes geometry trees share with materials: Math, Vector Math, Map Range, Clamp, Mix, Color Ramp, parts of vectors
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


def points(n):
    return n("Points", {"Count": 50})


def numbers(n):
    a, b, c = rand(n, -3, 3, 1, "FLOAT"), rand(n, -2, 2, 2, "FLOAT"), rand(n, -1, 1, 3, "FLOAT")
    out = {}
    for op in [i.identifier for i in bpy.types.ShaderNodeMath.bl_rna.properties["operation"].enum_items]:
        m = n("ShaderNodeMath", operation=op)
        for k, v in enumerate([a, b, c]):
            if m.inputs[k].enabled:
                m.id_data.links.new(v, m.inputs[k])
        out[op] = m
    out["clamped"] = n("ShaderNodeMath", {0: a, 1: b}, use_clamp=True)
    out["by_zero"] = n("ShaderNodeMath", {0: a, 1: 0.0}, operation="DIVIDE")
    out["value"] = n("ShaderNodeValue")
    out["index"] = n("ShaderNodeMath", {0: n("InputIndex"), 1: 0.37}, operation="MULTIPLY")
    for kind in ["MINMAX", "RANGE"]:
        out["clamp_" + kind] = n("ShaderNodeClamp", {0: a, 1: 1.0, 2: -0.5}, clamp_type=kind)
    return stored(n, points(n), out)


case("math", numbers)


def vectors(n):
    v, w, u = rand(n, (-2, -2, -2), (2, 2, 2), 4), rand(n, (-1, -1, -1), (1, 1, 1), 5), rand(n, (-1, -1, -1), (1, 1, 1), 6)
    a = rand(n, -1, 1, 3, "FLOAT")
    out = {}
    for op in [i.identifier for i in bpy.types.ShaderNodeVectorMath.bl_rna.properties["operation"].enum_items]:
        m = n("ShaderNodeVectorMath", operation=op)
        for k, x in enumerate([v, w, u, a]):
            if m.inputs[k].enabled:
                m.id_data.links.new(x, m.inputs[k])
        out[op] = next(o for o in m.outputs if o.enabled)
    parts = n("ShaderNodeSeparateXYZ", {0: v})
    out.update(x=parts.outputs[0], y=parts.outputs[1], z=parts.outputs[2], joined=n("ShaderNodeCombineXYZ", {0: a, 1: parts.outputs[0], 2: 0.5}))
    return stored(n, points(n), out)


case("vectors", vectors)


def ranges(n):
    a, v = rand(n, -1, 2, 1, "FLOAT"), rand(n, (-1, -1, -1), (2, 2, 2), 4)
    out = {}
    for how in ["LINEAR", "STEPPED", "SMOOTHSTEP", "SMOOTHERSTEP"]:
        for clamp in [True, False]:
            more = {"Steps": 3.0} if how == "STEPPED" else {}
            out[f"float_{how}_{clamp}"] = n("ShaderNodeMapRange", {"Value": a, "From Min": 0.2, "From Max": 1.4, "To Min": 5.0, "To Max": -3.0, **more}, interpolation_type=how, clamp=clamp)
            out[f"back_{how}_{clamp}"] = n("ShaderNodeMapRange", {"Value": a, "From Min": 1.4, "From Max": 0.2, "To Min": 5.0, "To Max": 7.0, **more}, interpolation_type=how, clamp=clamp)
            more = {"Steps": (3, 4, 5)} if how == "STEPPED" else {}
            out[f"vector_{how}_{clamp}"] = n("ShaderNodeMapRange", {"Vector": v, "From Min": (0, 0.2, 0.4), "From Max": (1, 1.4, 0.8), "To Min": (0, 5, 1), "To Max": (1, 1, 3), **more}, interpolation_type=how, clamp=clamp, data_type="FLOAT_VECTOR").outputs["Vector"]
    out["none"] = n("ShaderNodeMapRange", {"Value": a, "From Min": 1.0, "From Max": 1.0, "To Min": 5.0, "To Max": 7.0})
    return stored(n, points(n), out)


case("ranges", ranges)


def mixes(n):
    f, a, b = rand(n, -0.5, 1.5, 1, "FLOAT"), rand(n, -3, 3, 2, "FLOAT"), rand(n, -3, 3, 3, "FLOAT")
    v, w, g = rand(n, (0, 0, 0), (1, 1, 1), 4), rand(n, (0, 0, 0), (1, 1, 1), 5), rand(n, (-0.5, -0.5, -0.5), (1.5, 1.5, 1.5), 6)
    q, r = n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), 7)}), n("FunctionNodeEulerToRotation", {0: rand(n, (-3, -3, -3), (3, 3, 3), 8)})
    out = {}
    on = lambda m: next(o for o in m.outputs if o.enabled)
    for clamp in [True, False]:
        out[f"float_{clamp}"] = on(n("ShaderNodeMix", {"Factor": f, "A": a, "B": b}, data_type="FLOAT", clamp_factor=clamp))
        out[f"vector_{clamp}"] = on(n("ShaderNodeMix", {"Factor": f, "A": v, "B": w}, data_type="VECTOR", clamp_factor=clamp))
        out[f"each_{clamp}"] = on(n("ShaderNodeMix", {"Factor": g, "A": v, "B": w}, data_type="VECTOR", factor_mode="NON_UNIFORM", clamp_factor=clamp))
        out[f"rotation_{clamp}"] = on(n("ShaderNodeMix", {"Factor": f, "A": q, "B": r}, data_type="ROTATION", clamp_factor=clamp))
        for blend in [i.identifier for i in bpy.types.ShaderNodeMix.bl_rna.properties["blend_type"].enum_items]:
            out[f"color_{blend}_{clamp}"] = on(n("ShaderNodeMix", {"Factor": f, "A": v, "B": w}, data_type="RGBA", blend_type=blend, clamp_factor=clamp))
    out["color_result"] = on(n("ShaderNodeMix", {"Factor": f, "A": g, "B": w}, data_type="RGBA", clamp_result=True))
    out["color_plain"] = on(n("ShaderNodeMix", {"Factor": 0.5, "A": (0.2, 0.4, 0.6, 0.5), "B": (1, 0, 0, 0.25)}, data_type="RGBA"))
    for blend in ["MIX", "MULTIPLY", "ADD"]:
        out["alpha_" + blend] = on(n("ShaderNodeMix", {"Factor": f, "A": (0.2, 0.4, 0.6, 0.5), "B": (1, 0, 0, 0.25)}, data_type="RGBA", blend_type=blend))
        out["old_" + blend] = n("ShaderNodeMixRGB", {0: f, 1: (0.2, 0.4, 0.6, 0.5), 2: (1, 0, 0, 0.25)}, blend_type=blend)
    return stored(n, points(n), out)


case("mixes", mixes)


def ramps(n):
    f = rand(n, -0.2, 1.2, 1, "FLOAT")
    out = {}
    # Not CARDINAL: a ramp is read here from a table of 256 steps, as a render does, which its sharp bends show (0.0005)
    for how in ["LINEAR", "CONSTANT", "EASE", "B_SPLINE"]:
        r = n("ShaderNodeValToRGB", {0: f})
        ramp = r.color_ramp
        ramp.interpolation = how
        ramp.elements[0].position, ramp.elements[0].color = 0.1, (0.1, 0.2, 0.3, 1)
        ramp.elements[1].position, ramp.elements[1].color = 0.9, (1, 0.5, 0, 0.2)
        ramp.elements.new(0.4).color = (0, 1, 0.5, 0.6)
        out["color_" + how], out["alpha_" + how] = r.outputs[0], r.outputs[1]
        out["number_" + how] = n("ShaderNodeMath", {0: r, 1: 0.0})
    return stored(n, points(n), out)


case("ramps", ramps)
