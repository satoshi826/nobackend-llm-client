"""Groups of shader nodes: what they are given and give, in panels and moved about; reroutes, frames and muted links in them; a group in a group"""
import bpy, json, os

D = bpy.data
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def tried(label, f):
    try:
        r = f()
    except Exception as e:
        r = f"{type(e).__name__}: {str(e).strip()[:90]}"
    out.append([label, json.loads(json.dumps(r, default=str))])


g = D.node_groups.new("Order", "ShaderNodeTree")
I = g.interface
order = lambda: " ".join(i.name + ("<" + i.parent.name if i.parent and i.parent.index >= 0 else "") for i in I.items_tree)
at = lambda n: I.items_tree[n]
for n in "abcd":
    I.new_socket(n)
P, Q = I.new_panel("P"), I.new_panel("Q", description="dd", default_closed=True)
I.new_socket("o", in_out="OUTPUT", socket_type="NodeSocketShader")
I.new_socket("i", in_out="INPUT", socket_type="NodeSocketColor", parent=P)
tried("made", order)
for a, b in (("a", 2), ("a", 0), ("b", 9), ("b", 1), ("Q", 0), ("a", -3), ("a", 5)):
    tried(f"move {a} {b}", lambda: (I.move(at(a), b), order())[1])
tried("into", lambda: (I.move_to_parent(at("c"), P, 0), I.move_to_parent(at("d"), P, 0), I.move_to_parent(Q, P, 0), order())[3])
tried("into itself", lambda: (I.move_to_parent(P, Q, 0), order())[1])
tried("copy", lambda: (I.copy(at("b")), order())[1])
tried("without the panel", lambda: (I.remove(P), order())[1])
R = I.new_panel("R")
tried("with what it holds", lambda: (I.move_to_parent(at("a"), R, 0), I.remove(R, move_content_to_parent=False), order())[2])
tried("nothing", lambda: I.remove(None))
tried("both", lambda: I.new_socket("x", in_out="BOTH"))
tried("identifiers", lambda: [i.identifier for i in I.items_tree if i.item_type == "SOCKET"])


def changed():
    s = at("b")
    was = s.identifier
    s.socket_type = "NodeSocketColor"
    s = at("b")
    s.default_value = (1, 0.5, 0, 1)
    return [s.identifier == was, list(s.default_value), s.bl_socket_idname]


tried("type", changed)
f = I.new_socket("f", description="far")
f.min_value, f.max_value, f.subtype, f.default_value = 0, 5, "DISTANCE", 2
f.hide_value = True
v = I.new_socket("v", socket_type="NodeSocketVector")
v.dimensions, v.subtype = 2, "XYZ"
for n, kind, value in (("n", "Int", 3), ("t", "Bool", True), ("s", "String", "hi")):
    I.new_socket(n, socket_type="NodeSocket" + kind).default_value = value
tried("kinds", lambda: [[s.name, s.socket_type, s.bl_socket_idname, s.identifier] for s in I.items_tree if s.item_type == "SOCKET"])
tried("numbers", lambda: [f.min_value, f.max_value, f.default_value, f.description, f.hide_value, v.dimensions, list(v.default_value)])

# What is in it
new = lambda t, kind: t.nodes.new(kind)
start, end, half, bend, after, box, sheen = [new(g, n) for n in ("NodeGroupInput", "NodeGroupOutput", "ShaderNodeMath", "NodeReroute", "NodeReroute", "NodeFrame", "ShaderNodeBsdfDiffuse")]
tried("sockets", lambda: [[(s.name, s.identifier, s.bl_idname) for s in n] for n in (start.outputs, end.inputs)])
half.operation = "MULTIPLY"
half.location = (100, 100)
box.location = (10, 20)
box.label, box.use_custom_color, box.color = "Half", True, (0.5, 0.25, 0.75)
half.parent = box
tried("framed", lambda: [list(half.location), list(half.location_absolute)])
box.location = (0, 0)
tried("moved", lambda: [list(half.location), list(half.location_absolute)])
half.location_absolute = (5, 6)
tried("placed", lambda: list(half.location))
tried("in no frame", lambda: (setattr(sheen, "parent", half), sheen.parent)[1])
kind = lambda n: [n.inputs[0].bl_idname, n.outputs[0].bl_idname, n.socket_idname]
link = lambda a, b: g.links.new(a, b)
tried("bend", lambda: (link(bend.outputs[0], after.inputs[0]), kind(after), link(half.outputs[0], bend.inputs[0]), kind(bend), kind(after))[1::2] and [kind(bend), kind(after)])
loose = new(g, "NodeReroute")
tried("before a color", lambda: (link(loose.outputs[0], sheen.inputs["Color"]), kind(loose))[1])
link(start.outputs["f"], half.inputs[0])
link(after.outputs[0], sheen.inputs["Roughness"]).is_muted = True
link(sheen.outputs[0], end.inputs["o"])
tried("more", lambda: (g.links.new(start.outputs[-1], half.inputs[1], handle_dynamic_sockets=True), g.links.new(half.outputs[0], end.inputs[-1], handle_dynamic_sockets=True), order(), [s.name for s in start.outputs])[2:])
tried("links", lambda: [[l.from_node.name, l.from_socket.identifier, l.to_node.name, l.to_socket.identifier, l.is_muted] for l in g.links])
half.mute, half.hide, half.width = True, True, 200

# Groups that show it
outer = D.node_groups.new("Outer", "ShaderNodeTree")
outer.interface.new_socket("Far", in_out="INPUT", socket_type="NodeSocketFloat").default_value = 0.5
within = new(outer, "ShaderNodeGroup")
within.node_tree = g
outer.links.new(new(outer, "NodeGroupInput").outputs["Far"], within.inputs["f"])
tried("itself", lambda: (setattr(new(outer, "ShaderNodeGroup"), "node_tree", outer), [n.node_tree and n.node_tree.name for n in outer.nodes if n.type == "GROUP"])[1])
tried("round", lambda: (setattr(new(g, "ShaderNodeGroup"), "node_tree", outer), [n.node_tree and n.node_tree.name for n in g.nodes if n.type == "GROUP"])[1])
bpy.ops.mesh.primitive_cube_add()
m = D.materials.new("M")
bpy.context.object.data.materials.append(m)
shown = new(m.node_tree, "ShaderNodeGroup")
shown.node_tree = outer
shown.inputs["Far"].default_value = 3
other = new(m.node_tree, "ShaderNodeGroup")
other.node_tree = g
other.inputs["b"].default_value = (0, 1, 0, 1)
tried("shown", lambda: [[s.name, s.bl_idname, s.default_value if isinstance(s.default_value, (int, float, str)) else list(s.default_value)] for s in other.inputs])
I.remove(f)
tried("one less", lambda: [[s.name for s in other.inputs], len(g.links), len(outer.links), g.users, outer.users])
tried("geometry node", lambda: g.nodes.new("GeometryNodeMeshCube"))
g.nodes.remove(box)
tried("frame gone", lambda: [half.parent, list(half.location)])

bpy.context.scene["out"] = [json.dumps(x) for x in out]
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-146.glb", export_extras=True)
