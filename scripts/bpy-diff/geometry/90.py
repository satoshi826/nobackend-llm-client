# Grids and cubes to the last bit, and instances on a sheet so folded that a vertex's faces almost cancel out: the last bit
# of a position turns the normal there, and the instance with it, by more than a hundredth of a degree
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


def last_bits(n, mesh):
    """The mesh with what is left of its positions after 20 binary places: a float's last bits, large enough to compare"""
    scaled = n("ShaderNodeVectorMath", {0: n("InputPosition"), 1: (2**20,) * 3}, operation="MULTIPLY")
    return n("StoreNamedAttribute", {0: mesh, "Name": "bits", "Value": n("ShaderNodeVectorMath", {0: scaled}, operation="FRACTION")}, data_type="FLOAT_VECTOR")


for x, y in ((2, 7), (24, 20), (61, 50), (90, 1)):
    case(f"grid {x} {y}", lambda n: last_bits(n, n("MeshGrid", {"Size X": 2, "Size Y": 3.3, "Vertices X": x, "Vertices Y": y})))
for x, y, z in ((2, 2, 2), (13, 22, 9), (14, 11, 1), (14, 1, 11), (1, 14, 11), (9, 1, 1), (1, 9, 1), (1, 1, 9), (1, 1, 1)):
    case(f"cube {x} {y} {z}", lambda n: last_bits(n, n("MeshCube", {"Size": (2, 3, 1.7), "Vertices X": x, "Vertices Y": y, "Vertices Z": z})))


def folded(n, x, y, seed):
    """Instances that stand on a sheet's normals and face the next vertex, the seed chosen for a normal that almost cancels out"""
    sheet = n("MeshGrid", {"Size X": 2, "Size Y": 3, "Vertices X": x, "Vertices Y": y})
    offset = n("FunctionNodeRandomValue", {"Min": (-0.1, -0.1, -0.3), "Max": (0.1, 0.1, 0.3), "Seed": seed}, data_type="FLOAT_VECTOR")
    sheet = n("SetPosition", {0: sheet, "Offset": offset})
    up = n("FunctionNodeAlignRotationToVector", {"Vector": n("InputNormal")}, axis="Z")
    beside = n("FieldAtIndex", {"Value": n("InputPosition"), "Index": n("FunctionNodeIntegerMath", {0: n("InputIndex"), 1: 1}, operation="ADD")}, data_type="FLOAT_VECTOR", domain="POINT")
    ahead = n("ShaderNodeVectorMath", {0: beside, 1: n("InputPosition")}, operation="SUBTRACT")
    turned = n("FunctionNodeAlignRotationToVector", {"Rotation": up, "Vector": ahead}, axis="X", pivot_axis="Z")
    return n("InstanceOnPoints", {"Points": sheet, "Instance": n("MeshLine", {"Count": 2}), "Rotation": turned})


case("folded", lambda n: folded(n, 24, 20, 167))
case("folded larger", lambda n: folded(n, 31, 25, 763))
case("folded 70 58", lambda n: folded(n, 70, 58, 0))
