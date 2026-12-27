# Set Material on some faces of a mesh that has no material, and the ID field on domains that have no ids
import bpy


def case(name, build):
    ob = bpy.data.objects.new(name, bpy.data.curves.new(name, "CURVE"))
    bpy.context.collection.objects.link(ob)
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    out = g.nodes.new("NodeGroupOutput")
    g.links.new(build(g), out.inputs[0])
    ob.modifiers.new("Nodes", "NODES").node_group = g


def some_faces(g):
    grid, index, less, put = [g.nodes.new(t) for t in ("GeometryNodeMeshGrid", "GeometryNodeInputIndex", "FunctionNodeCompare", "GeometryNodeSetMaterial")]
    less.data_type = "INT"
    less.operation = "LESS_THAN"
    less.inputs["B"].default_value = 4
    put.inputs["Material"].default_value = bpy.data.materials.new("Red")
    g.links.new(index.outputs[0], less.inputs["A"])
    g.links.new(grid.outputs["Mesh"], put.inputs["Geometry"])
    g.links.new(less.outputs[0], put.inputs["Selection"])
    return put.outputs[0]


def ids(domain):
    def build(g):
        grid, set_id, index, add, ident, store = [g.nodes.new(t) for t in ("GeometryNodeMeshGrid", "GeometryNodeSetID", "GeometryNodeInputIndex", "FunctionNodeIntegerMath", "GeometryNodeInputID", "GeometryNodeStoreNamedAttribute")]
        add.inputs[1].default_value = 100
        store.data_type = "INT"
        store.domain = domain
        store.inputs["Name"].default_value = "kept"
        g.links.new(index.outputs[0], add.inputs[0])
        g.links.new(grid.outputs["Mesh"], set_id.inputs["Geometry"])
        g.links.new(add.outputs[0], set_id.inputs["ID"])
        g.links.new(set_id.outputs[0], store.inputs["Geometry"])
        g.links.new(ident.outputs[0], store.inputs["Value"])
        return store.outputs[0]
    return build


case("some_faces", some_faces)
for d in ("POINT", "EDGE", "FACE", "CORNER"):
    case("ids_" + d, ids(d))
