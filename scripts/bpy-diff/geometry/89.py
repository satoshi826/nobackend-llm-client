# Map Range where there is no range to come from, and Sample Nearest at places as near to two elements or more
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


def ranges(n):
    a, b, c = (rand(n, -1, 1, i, "INT") for i in range(3))
    v = n("ShaderNodeCombineXYZ", {0: a, 1: b, 2: c})
    out = {}
    for how in ["LINEAR", "STEPPED", "SMOOTHSTEP", "SMOOTHERSTEP"]:
        for clamp in [True, False]:
            same = {"interpolation_type": how, "clamp": clamp}
            out[f"number_{how}_{clamp}"] = n("ShaderNodeMapRange", {"Value": a, "From Min": b, "From Max": c, "To Min": 3.0, "To Max": 2.0}, **same)
            out[f"vector_{how}_{clamp}"] = n("ShaderNodeMapRange", {"Vector": v, "From Min": (1, 0, -1), "From Max": (1, 0, 1), "To Min": (3, 2, 1), "To Max": (2, 5, 4)}, data_type="FLOAT_VECTOR", **same).outputs["Vector"]
    return stored(n, n("Points", {"Count": 80}), out)


case("ranges", ranges)


def math(n, op, a, b):
    return n("ShaderNodeVectorMath", {0: a, 1: b}, operation=op).outputs[0]


def between(n):
    """Places halfway between two points of a cloud, as Merge Points leaves them: which is nearer is a matter of rounding"""
    count = 400
    number = n("InputIndex").outputs[0]
    pair = n("FunctionNodeIntegerMath", {0: number, 1: count}, operation="MODULO").outputs[0]
    middle = n("FunctionNodeRandomValue", {"Min": (0, 0, 0), "Max": (9, 9, 9), "ID": pair}, data_type="FLOAT_VECTOR").outputs[0]
    cloud = n("Points", {"Count": 2 * count, "Position": math(n, "ADD", middle, rand(n, (-0.05, -0.05, -0.05), (0.05, 0.05, 0.05), 1))})
    a, b = (n("SampleIndex", {"Geometry": cloud, "Value": n("InputPosition"), "Index": i}, data_type="FLOAT_VECTOR").outputs[0] for i in (number, n("FunctionNodeIntegerMath", {0: number, 1: count})))
    return stored(n, n("Points", {"Count": count, "Position": math(n, "MULTIPLY", math(n, "ADD", a, b), (0.5, 0.5, 0.5))}), {"near": n("SampleNearest", {"Geometry": cloud})})


case("between", between)


def around(n, make, domains):
    """Places on a lattice, many of them as near to several elements"""
    places = n("Points", {"Count": 400, "Position": math(n, "MULTIPLY", n("ShaderNodeVectorMath", {0: rand(n, (-5, -5, -5), (5, 5, 5), 2)}, operation="FLOOR"), (0.25, 0.25, 0.25))})
    return stored(n, places, {d: n("SampleNearest", {"Geometry": make(n)}, domain=d) for d in domains})


MESH = ["POINT", "EDGE", "FACE", "CORNER"]
grid = lambda n: n("MeshGrid", {"Size X": 2.0, "Size Y": 2.0, "Vertices X": 9, "Vertices Y": 9})
cube = lambda n: n("MeshCube", {"Vertices X": 5, "Vertices Y": 5, "Vertices Z": 5})
case("grid", lambda n: around(n, grid, MESH))
case("cube", lambda n: around(n, cube, MESH))
case("cloud", lambda n: around(n, lambda n: n("MeshToPoints", {"Mesh": cube(n)}), ["POINT"]))
# Every point twice
case("twice", lambda n: around(n, lambda n: n("JoinGeometry", {0: [n("MeshToPoints", {"Mesh": cube(n)}).outputs[0], n("MeshToPoints", {"Mesh": grid(n)}).outputs[0], n("MeshToPoints", {"Mesh": cube(n)}).outputs[0]]}), ["POINT"]))
