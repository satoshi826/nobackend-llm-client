# A modifier of geometry nodes given every kind of input: values, menus, objects, collections and materials, an
# attribute for an input, and outputs kept as attributes; one group used twice, and a group inside it
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def group(name, inputs, outputs=()):
    g = bpy.data.node_groups.new(name, "GeometryNodeTree")
    g.is_modifier = True
    g.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    for n, t in outputs:
        g.interface.new_socket(n, in_out="OUTPUT", socket_type=f"NodeSocket{t}")
    g.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ids = {}
    for n, t, d in inputs:
        s = g.interface.new_socket(n, in_out="INPUT", socket_type=f"NodeSocket{t}")
        if d is not None:
            s.default_value = d
        ids[n] = s.identifier
    return g, ids, g.nodes.new("NodeGroupInput"), g.nodes.new("NodeGroupOutput")


def node(g, kind, links={}, **settings):
    n = g.nodes.new(kind)
    for k, v in settings.items():
        setattr(n, k, v)
    for k, v in links.items():
        s = next(s for s in n.inputs if s.enabled and k in (s.identifier, s.name))
        if isinstance(v, bpy.types.NodeSocket):
            g.links.new(v, s)
        else:
            s.default_value = v
    return n


red, blue = (bpy.data.materials.new(n) for n in ("Red", "Blue"))
red.diffuse_color, blue.diffuse_color = (1, 0, 0, 1), (0, 0, 1, 1)
bpy.ops.mesh.primitive_cone_add(vertices=5, radius1=0.2, depth=0.5, location=(0, 0, 9))
cone = bpy.context.object
stones = bpy.data.collections.new("Stones")
bpy.context.scene.collection.children.link(stones)
for i in range(2):
    bpy.ops.mesh.primitive_cube_add(size=0.2 + i * 0.1, location=(i, 0, 12))
    ob = bpy.context.object
    bpy.context.collection.objects.unlink(ob)
    stones.objects.link(ob)

lift, lift_ids, i, o = group("Lift", [("By", "Vector", (0, 0, 1))])
g = lift.links
g.new(node(lift, "GeometryNodeSetPosition", {"Geometry": i.outputs[0], "Offset": i.outputs["By"]}).outputs[0], o.inputs[0])

scatter, ids, i, o = group("Scatter", [("Height", "Float", 0.5), ("Turn", "Rotation", None), ("On", "Bool", True), ("Up", "Vector", (0, 0, 0.1)), ("What", "Object", None), ("Rocks", "Collection", None), ("Skin", "Material", None), ("Name", "String", "size"), ("Copies", "Int", 3)], [("Tall", "Float"), ("Place", "Vector")])
up = node(scatter, "ShaderNodeCombineXYZ", {"Z": i.outputs["Height"]})
ground = node(scatter, "GeometryNodeSetPosition", {"Geometry": i.outputs[0], "Offset": up.outputs[0]})
inner = node(scatter, "GeometryNodeGroup", node_tree=lift)
scatter.links.new(ground.outputs[0], inner.inputs[0])
scatter.links.new(i.outputs["Up"], inner.inputs[1])
cones = node(scatter, "GeometryNodeInstanceOnPoints", {"Points": inner.outputs[0], "Selection": i.outputs["On"], "Instance": node(scatter, "GeometryNodeObjectInfo", {"Object": i.outputs["What"]}).outputs["Geometry"], "Rotation": i.outputs["Turn"]})
line = node(scatter, "GeometryNodeMeshLine", {"Count": i.outputs["Copies"], "Offset": (0, 0.7, 0)})
rocks = node(scatter, "GeometryNodeInstanceOnPoints", {"Points": line.outputs[0], "Instance": node(scatter, "GeometryNodeCollectionInfo", {"Collection": i.outputs["Rocks"], "Reset Children": True}).outputs[0]})
painted = node(scatter, "GeometryNodeSetMaterial", {"Geometry": inner.outputs[0], "Material": i.outputs["Skin"]})
named = node(scatter, "GeometryNodeStoreNamedAttribute", {"Geometry": painted.outputs[0], "Name": i.outputs["Name"], "Value": i.outputs["Height"]})
join = node(scatter, "GeometryNodeJoinGeometry")
for x in (rocks, cones, named):
    scatter.links.new(x.outputs[0], join.inputs[0])
scatter.links.new(join.outputs[0], o.inputs[0])
scatter.links.new(i.outputs["Height"], o.inputs["Tall"])
scatter.links.new(node(scatter, "GeometryNodeInputPosition").outputs[0], o.inputs["Place"])

for k in range(2):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=2, y_subdivisions=2, size=2, location=(k * 4, 0, 0))
    ob = bpy.context.object
    ob.name = f"field{k}"
    m = ob.modifiers.new("Scatter", "NODES")
    m.node_group = scatter
    # Asked for anew each time: one kept past a change of another's type is of a struct Blender has freed

    def given(n, m=m):
        return getattr(m.properties.inputs, ids[n])

    given("What").value = cone
    given("Skin").value = [red, blue][k]
    if k:
        a = ob.data.attributes.new("dens", "FLOAT", "POINT")
        a.data.foreach_set("value", [x * 0.1 for x in range(9)])
        given("Height").type = "ATTRIBUTE"
        given("Height").attribute_name = "dens"
        given("Rocks").value = stones
        given("Turn").value = (0.3, 0, 1)
        given("Copies").value = 5
        given("Name").value = "tall"
        outs = m.properties.outputs
        for s in scatter.interface.items_tree:
            if s.in_out == "OUTPUT" and s.name != "Geometry":
                getattr(outs, s.identifier).attribute_name = f"_{s.name.lower()}"
    else:
        given("On").value = False
        given("Up").value = (0.2, 0, 0.5)

out = []
for ob in bpy.data.objects:
    for m in ob.modifiers:
        for s in m.node_group.interface.items_tree:
            if s.in_out == "INPUT" and s.name != "Geometry":
                x = getattr(m.properties.inputs, s.identifier)
                v = x.value
                out.append([ob.name, s.name, x.type, getattr(v, "name", None) or (list(v) if hasattr(v, "__len__") and not isinstance(v, str) else v), getattr(x, "attribute_name", None)])
    if ob.name.startswith("field"):
        me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        out.append([(a.name, a.domain, a.data_type, [round(x, 4) for d in a.data for x in ([d.value] if hasattr(d, "value") else d.vector)]) for a in me.attributes if a.name in ("size", "tall", "_tall", "_place")])
bpy.context.scene["out"] = [str(x) for x in out]
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-189.glb", export_apply=True, export_extras=True, export_gn_mesh=True)
