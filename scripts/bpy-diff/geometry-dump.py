"""Runs a script that builds geometry nodes, then writes what the evaluator here is compared with: the node groups as
the script left them, the objects they read, and the geometry Blender 5.3 works out for each object with such a modifier.
Blender -b --factory-startup --python scripts/bpy-diff/geometry-dump.py -- case.py out.json"""
import ctypes
import json
import math
import os
import sys

import bpy

case, target = sys.argv[-2:]
exec(compile(open(case).read(), case, "exec"), {"__name__": "__main__"})

COMMON = {p.identifier for p in bpy.types.Node.bl_rna.properties} | {"interface"}
KINDS = {"Object": "object", "Collection": "collection", "Material": "material", "Image": "image", "NodeTree": "group", "VectorFont": "font"}


def plain(v):
    if isinstance(v, (bool, int, str)) or v is None:
        return v
    if isinstance(v, float):
        return v
    if isinstance(v, bpy.types.ID):
        return {"ref": KINDS.get(type(v).__name__, KINDS.get(v.bl_rna.base.identifier if v.bl_rna.base else "", "id")), "name": v.name}
    if isinstance(v, set):
        return sorted(v)
    try:
        rows = list(v)
    except TypeError:
        return None
    return [x for r in rows for x in r] if rows and not isinstance(rows[0], (int, float, bool)) else rows


with open(os.path.join(os.path.dirname(__file__), "../../src/lib/bpy/blend/dna.json")) as f:
    STRUCTS = json.load(f)["structs"]
SIZE = {"char": 1, "int8_t": 1, "short": 2, "int": 4, "float": 4}


def width(field):
    """The bytes a field of a struct takes"""
    kind, name = field.rsplit(" ", 1)
    one = 8 if name.startswith("*") else SIZE.get(kind) or sum(map(width, STRUCTS[kind].split(";")))
    return one * math.prod(int(n[:-1]) for n in name.split("[")[1:])


def chosen(o, struct, pointer):
    """The number of a menu's choice, the first thing where a pointer of the struct leads. Python only gives its name, and
    none to a menu that leads to two sets of choices"""
    fields = STRUCTS[struct].split(";")
    before = fields[: next(i for i, f in enumerate(fields) if f.endswith(f" *{pointer}"))]
    return ctypes.c_int.from_address(ctypes.c_void_p.from_address(o.as_pointer() + sum(map(width, before))).value).value


def flat(data, key, width=1):
    out = [0.0] * (len(data) * width)
    data.foreach_get(key, out)
    return out


def socket(s):
    out = {"id": s.identifier, "n": s.name, "t": s.type}
    if hasattr(s, "default_value"):
        out["v"] = chosen(s, "bNodeSocket", "default_value") if s.type == "MENU" else plain(s.default_value)
    if not s.enabled:
        out["off"] = True
    if getattr(s, "is_multi_input", False):
        out["many"] = True
    return out


def node(n):
    props = {}
    for p in n.bl_rna.properties:
        if p.identifier in COMMON or p.type == "COLLECTION":
            continue
        if p.type == "POINTER":
            v = getattr(n, p.identifier)
            if v is None or isinstance(v, bpy.types.ID):
                props[p.identifier] = plain(v)
            continue
        props[p.identifier] = plain(getattr(n, p.identifier))
    if n.bl_idname == "FunctionNodeInputMenu":
        props["value"] = chosen(n, "bNode", "storage")
    out = {"name": n.name, "idname": n.bl_idname, "props": props, "inputs": [socket(s) for s in n.inputs], "outputs": [socket(s) for s in n.outputs]}
    if n.mute:
        out["mute"] = True
    ramp = getattr(n, "color_ramp", None)
    if ramp:
        out["ramp"] = {"interpolation": ramp.interpolation, "colorMode": ramp.color_mode, "hue": ramp.hue_interpolation, "stops": [{"position": e.position, "color": list(e.color)} for e in ramp.elements]}
    mapping = getattr(n, "mapping", None)
    if mapping:
        out["curves"] = {"useClip": mapping.use_clip, "clip": [mapping.clip_min_x, mapping.clip_min_y, mapping.clip_max_x, mapping.clip_max_y], "extend": mapping.extend, "curves": [[{"x": p.location[0], "y": p.location[1], "handle": p.handle_type} for p in c.points] for c in mapping.curves]}
    # What an item says besides the type and the name of its sockets
    if n.bl_idname == "GeometryNodeForeachGeometryElementOutput":
        out["items"] = {"generation_items": [{"domain": x.domain} for x in n.generation_items]}
    paired = getattr(n, "paired_output", None)
    if paired:
        out["paired"] = paired.name
    return out


def group(g):
    return {
        "interface": [{"n": i.name, "id": i.identifier, "io": i.in_out, "c": i.socket_type, **({"v": chosen(i, "bNodeTreeInterfaceSocket", "socket_data") if i.socket_type == "NodeSocketMenu" else plain(i.default_value)} if hasattr(i, "default_value") else {}), **({"from": i.default_input} if getattr(i, "default_input", "VALUE") != "VALUE" else {})} for i in g.interface.items_tree if i.item_type == "SOCKET"],
        "nodes": [node(n) for n in g.nodes],
        "links": [{"from": l.from_node.name, "fromSocket": l.from_socket.identifier, "to": l.to_node.name, "toSocket": l.to_socket.identifier, "order": l.multi_input_sort_id, **({"mute": True} if l.is_muted else {})} for l in g.links if joins(l)],
    }


def mesh(me):
    out = {"co": flat(me.vertices, "co", 3), "edges": [int(x) for x in flat(me.edges, "vertices", 2)], "loopTotal": [int(x) for x in flat(me.polygons, "loop_total")], "loopVert": [int(x) for x in flat(me.loops, "vertex_index")]}
    out["materialIndex"] = [int(x) for x in flat(me.polygons, "material_index")]
    out["sharpFace"] = [0 if x else 1 for x in flat(me.polygons, "use_smooth")]
    out["materials"] = [m.name if m else None for m in me.materials]
    out["attributes"] = attributes(me)
    return out


SIZES = {"FLOAT": 1, "INT": 1, "BOOLEAN": 1, "INT8": 1, "FLOAT2": 2, "INT32_2D": 2, "FLOAT_VECTOR": 3, "FLOAT_COLOR": 4, "BYTE_COLOR": 4, "QUATERNION": 4, "FLOAT4X4": 16}
OWN = {"position", ".edge_verts", ".corner_vert", ".corner_edge", "sharp_face", "material_index"}


def attributes(owner):
    out = []
    for a in owner.attributes:
        size = SIZES.get(a.data_type)
        if not size or a.name in OWN or a.name.startswith(".a_") or a.name.startswith(".select") or a.name.startswith(".uv_select"):
            continue
        key = "vector" if a.data_type in ("FLOAT_VECTOR", "FLOAT2") else "color" if "COLOR" in a.data_type else "value"
        values = [x for d in a.data for x in ([y for row in d.value for y in row] if size == 16 else list(getattr(d, key)) if size > 1 else [getattr(d, key)])]
        out.append({"name": a.name, "type": a.data_type, "domain": a.domain, "v": [float(x) for x in values]})
    return out


def curves(c):
    return {"co": flat(c.points, "position", 3), "sizes": [len(x.points) for x in c.curves], "attributes": attributes(c)}


def joins(l):
    """A link Blender calls invalid still says what an input reads where a field goes into an input of one value; one between a geometry and a value says nothing"""
    return l.is_valid or (l.from_socket.type != "GEOMETRY" and l.to_socket.type != "GEOMETRY")


def geometry(gs):
    out = {}
    # An instance may show nothing
    if gs is None:
        return out
    if gs.mesh:
        out["mesh"] = mesh(gs.mesh)
    if gs.pointcloud:
        out["points"] = {"co": flat(gs.pointcloud.points, "co", 3), "attributes": attributes(gs.pointcloud)}
    if gs.curves:
        out["curves"] = curves(gs.curves)
    held = gs.instances_pointcloud()
    if held and len(held.points):
        refs = [r.name if isinstance(r, bpy.types.ID) else geometry(r) for r in gs.instance_references()]
        kept = attributes(held)
        out["instances"] = {
            "refs": [{"object" if isinstance(bpy.data.objects.get(r), bpy.types.Object) and not isinstance(r, dict) else "collection": r} if not isinstance(r, dict) else {"geometry": r} for r in refs],
            "index": [int(x) for a in kept if a["name"] == ".reference_index" for x in a["v"]],
            "transforms": [x for a in kept if a["name"] == "instance_transform" for x in a["v"]],
            "attributes": [a for a in kept if a["name"] not in (".reference_index", "instance_transform")],
        }
    return out


def spline(s):
    out = {"type": s.type, "cyclic": s.use_cyclic_u, "resolution": s.resolution_u}
    if s.type == "BEZIER":
        out.update(co=flat(s.bezier_points, "co", 3), left=flat(s.bezier_points, "handle_left", 3), right=flat(s.bezier_points, "handle_right", 3), radius=flat(s.bezier_points, "radius"), tilt=flat(s.bezier_points, "tilt"))
        out.update(leftType=[p.handle_left_type for p in s.bezier_points], rightType=[p.handle_right_type for p in s.bezier_points])
    else:
        co = flat(s.points, "co", 4)
        out.update(co=[x for i, x in enumerate(co) if i % 4 < 3], weight=co[3::4], radius=flat(s.points, "radius"), tilt=flat(s.points, "tilt"), order=s.order_u, endpoint=s.use_endpoint_u, bezier=s.use_bezier_u)
    return out


def thing(o):
    out = {"type": o.type, "matrix": [x for row in o.matrix_world for x in row], "collections": [c.name for c in o.users_collection]}
    if o.type == "MESH":
        out["mesh"] = mesh(o.data)
    if o.type == "CURVE":
        out["splines"] = [spline(s) for s in o.data.splines]
        out["resolution"] = o.data.resolution_u
        out["materials"] = [m.name if m else None for m in o.data.materials]
    mods = []
    for m in o.modifiers:
        if m.type != "NODES" or not m.node_group:
            continue
        inputs = {}
        for i in m.node_group.interface.items_tree:
            holder = getattr(m.properties.inputs, i.identifier, None) if i.item_type == "SOCKET" and i.in_out == "INPUT" else None
            if holder is not None and hasattr(holder, "value"):
                inputs[i.identifier] = {"v": holder["value"] if i.socket_type == "NodeSocketMenu" else plain(holder.value), **({"attribute": holder.attribute_name} if getattr(holder, "type", "VALUE") == "ATTRIBUTE" else {})}
        outputs = {i.identifier: getattr(m.properties.outputs, i.identifier, None) for i in m.node_group.interface.items_tree if i.item_type == "SOCKET" and i.in_out == "OUTPUT"}
        mods.append({"group": m.node_group.name, "inputs": inputs, "outputs": {k: o.attribute_name for k, o in outputs.items() if o and o.attribute_name}})
    if mods:
        out["modifiers"] = mods
    return out


dg = bpy.context.evaluated_depsgraph_get()
out = {
    "groups": {g.name: group(g) for g in bpy.data.node_groups if g.bl_idname == "GeometryNodeTree"},
    "objects": {o.name: thing(o) for o in bpy.data.objects},
    "collections": {c.name: {"objects": [o.name for o in c.objects], "children": [k.name for k in c.children]} for c in bpy.data.collections},
    "images": {i.name: {"size": list(i.size), "float": i.is_float, "alpha": i.depth in (32, 128), "mode": i.alpha_mode, "space": i.colorspace_settings.name, "pixels": list(i.pixels)} for i in bpy.data.images if i.has_data},
    "fonts": {f.name: f.filepath for f in bpy.data.fonts},
    "frame": bpy.context.scene.frame_current,
    "fps": bpy.context.scene.render.fps,
    "results": {o.name: geometry(o.evaluated_get(dg).evaluated_geometry()) for o in bpy.data.objects if any(m.type == "NODES" and m.node_group for m in o.modifiers)},
}
with open(target, "w") as f:
    json.dump(out, f, separators=(",", ":"))
