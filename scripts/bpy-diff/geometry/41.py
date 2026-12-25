# Rotations and matrices: made, taken apart, turned, and aligned with vectors by every axis and pivot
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


def rotations(n):
    P = n("Points", {"Count": 40})
    a, b = rand(n, -4, 4, 1, "FLOAT"), rand(n, 0, 1, 2, "FLOAT")
    e, f = rand(n, (-4, -4, -4), (4, 4, 4), 3), rand(n, (-4, -4, -4), (4, 4, 4), 4)
    v, w = rand(n, (-1, -1, -1), (1, 1, 1), 5), rand(n, (-1, -1, -1), (1, 1, 1), 6)
    q, r = n("FunctionNodeEulerToRotation", {0: e}), n("FunctionNodeEulerToRotation", {0: f})
    s = n("FunctionNodeAxisAngleToRotation", {"Axis": v, "Angle": a})
    x = [rand(n, -1, 1, 10 + k, "FLOAT") for k in range(4)]
    out = {"euler": q, "axis_angle": s, "quaternion": n("FunctionNodeQuaternionToRotation", {k: x[k] for k in range(4)})}
    out["zero_axis"] = n("FunctionNodeAxisAngleToRotation", {"Axis": (0, 0, 0), "Angle": a})
    out["zero_quaternion"] = n("FunctionNodeQuaternionToRotation", {k: 0 for k in range(4)})
    for name, t in {"q": q, "s": s, "half": n("FunctionNodeEulerToRotation", {0: (0.3, 1.5707963, -0.8)})}.items():
        out["to_euler_" + name] = n("FunctionNodeRotationToEuler", {0: t})
        aa = n("FunctionNodeRotationToAxisAngle", {0: t})
        out["to_axis_" + name], out["to_angle_" + name] = aa.outputs[0], aa.outputs[1]
        out["linked_" + name] = n("ShaderNodeVectorMath", {0: t, 1: (0, 0, 0)})
        parts = n("FunctionNodeRotationToQuaternion", {0: t})
        for k in range(4):
            out[f"part_{name}_{k}"] = parts.outputs[k]
    out["invert"] = n("FunctionNodeInvertRotation", {0: q})
    for space in ["GLOBAL", "LOCAL"]:
        out["rotate_" + space] = n("FunctionNodeRotateRotation", {0: q, 1: r}, rotation_space=space)
    out["vector"] = n("FunctionNodeRotateVector", {0: v, 1: q})
    out["vector_by_euler"] = n("FunctionNodeRotateVector", {0: v, 1: f})
    for axis in "XYZ":
        for pivot in ["AUTO", "X", "Y", "Z"]:
            for name, more in {"": {}, "_from": {"Rotation": q}, "_part": {"Rotation": r, "Factor": b}}.items():
                out[f"align_{axis}_{pivot}{name}"] = n("FunctionNodeAlignRotationToVector", {"Vector": w, **more}, axis=axis, pivot_axis=pivot)
            for name, to in {"x": (1, 0, 0), "-x": (-2, 0, 0), "-y": (0, -1, 0), "z": (0, 0, 1), "-z": (0, 0, -3), "none": (0, 0, 0)}.items():
                out[f"align_{axis}_{pivot}_{name}"] = n("FunctionNodeAlignRotationToVector", {"Vector": to}, axis=axis, pivot_axis=pivot)
    return stored(n, P, out)


case("rotations", rotations)


def matrices(n):
    P = n("Points", {"Count": 40})
    e, v = rand(n, (-4, -4, -4), (4, 4, 4), 3), rand(n, (-1, -1, -1), (1, 1, 1), 5)
    s = rand(n, (-2, 0.1, 0.1), (2, 2, 3), 7)
    m = n("FunctionNodeCombineTransform", {0: v, 1: e, 2: s})
    out = {"combine": m, "turned": n("FunctionNodeCombineTransform", {1: e})}
    parts = n("FunctionNodeSeparateTransform", {0: m})
    for i in range(3):
        out[f"part_{i}"] = parts.outputs[i]
    return stored(n, P, out)


case("matrices", matrices)
