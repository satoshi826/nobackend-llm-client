"""Writes src/lib/bpy/node-items.json: the nodes that hold items of their own in Blender 5.3 (a Capture Attribute, a
Menu Switch, the zones), what an item says, and which sockets each gives its node, or the node its zone begins with.
Blender -b --factory-startup --python scripts/bpy-diff/node-items.py -- src/lib/bpy/node-items.json"""
import json
import sys

import bpy

NOT_ITEMS = {"inputs", "outputs", "internal_links", "color_ramp", "panel_states"}
# What a zone begins with, by what it ends with, which holds the items
BEGINS = {
    "GeometryNodeRepeatOutput": "GeometryNodeRepeatInput",
    "GeometryNodeSimulationOutput": "GeometryNodeSimulationInput",
    "GeometryNodeForeachGeometryElementOutput": "GeometryNodeForeachGeometryElementInput",
    "NodeClosureOutput": "NodeClosureInput",
}
group = bpy.data.node_groups.new("T", "GeometryNodeTree")
material = bpy.data.materials.new("M")


def plain(v):
    return v if isinstance(v, (bool, int, str)) or v is None else round(v, 7) if isinstance(v, float) else None if isinstance(v, bpy.types.ID) else [round(x, 7) for x in v]


def sides(n):
    return {"inputs": list(n.inputs), "outputs": list(n.outputs)}


def told(s):
    """A menu that nobody set holds number 0, as files show: Python has no name for it before it leads to choices"""
    return {"n": s.name, "id": s.identifier, "t": s.type, **({"c": "NodeSocketVirtual"} if s.type == "CUSTOM" else {}), **({"d": 0 if s.type == "MENU" else plain(s.default_value)} if hasattr(s, "default_value") else {}), **({} if s.enabled else {"off": True})}


def added(items, *args):
    try:
        return items.new(*args)
    except (RuntimeError, TypeError):
        return None


def gives(n, before):
    """What each side of a node has for an item that it had not before: the start of the identifier, and the socket it stands before"""
    out = {}
    for side, all in sides(n).items():
        i, new = next(((i, s) for i, s in enumerate(all) if s.identifier not in before[side]), (0, None))
        if new:
            after = next((s for s in all[i:] if s.identifier in before[side]), None)
            out[side] = {"as": new.identifier.rsplit("_", 1)[0], **({"before": after.identifier} if after else {})}
    return out


# A socket of a type as an item gives it, what one without a name is called, and Blender's number of the type
sockets, labels = {}, {}
of_type = {}
nodes = {}
for name in sorted(dir(bpy.types)):
    kind = getattr(bpy.types, name)
    if not (name.startswith(("GeometryNode", "FunctionNode", "ShaderNode", "Node")) and isinstance(kind, type) and issubclass(kind, bpy.types.Node)):
        continue
    tree = material.node_tree if name.startswith("ShaderNode") else group
    try:
        n = tree.nodes.new(name)
    except RuntimeError:
        continue
    lists = [p.identifier for p in n.bl_rna.properties if p.type == "COLLECTION" and p.identifier not in NOT_ITEMS]
    begin = tree.nodes.new(BEGINS[name]) if name in BEGINS else None
    if begin:
        begin.pair_with_output(n)
    made = {}
    for of in lists:
        items = getattr(n, of)
        start = [{"name": getattr(x, "name", ""), "type": getattr(x, "socket_type", "")} for x in items]
        items.clear()
        base, there = ({side: {s.identifier for s in all} for side, all in sides(x).items()} if x else None for x in (n, begin))
        new = items.bl_rna.functions["new"].parameters
        typed, named = "socket_type" in new, "name" in new
        properties = {p.identifier: p for p in items.bl_rna.functions["new"].parameters["item"].fixed_type.properties}
        # The property that says the type of an item's socket
        by = next((k for k in ("socket_type", "data_type", "type") if k in properties), None)
        types, alpha, asks = {}, False, False
        for t in [x.identifier for x in new["socket_type"].enum_items] if typed else [x.identifier for x in properties[by].enum_items] if by else []:
            x = added(items, *([t] if typed else []), *(["X"] if named else []))
            if not x:
                continue
            if not typed:
                setattr(x, by, t)
            says = getattr(x, by)
            types[t] = {"as": says, "n": properties[by].enum_items[says].value}
            for side in (n, begin):
                for s in [*side.inputs, *side.outputs] if side else []:
                    if s.name == x.name:
                        now = {k: v for k, v in told(s).items() if k not in ("n", "id")}
                        if typed and now != sockets.setdefault(t, now) or not typed:
                            print("SAY", name, of, t, "out" if s.is_output else "in", s.identifier, now)
                        if now["t"] == "STRING" and t != "STRING":
                            asks = True
                    if s.name == x.name + " Alpha":
                        alpha = True
            items.remove(x)
        if types and all(v == of_type.setdefault(t, v) for t, v in types.items()):
            types = list(types)
        two = [added(items, *(["FLOAT"] if typed else []), *(["a.b"] if named else [])) for _ in range(2)]
        names = [x.name for x in items] if named else []
        active = next((p.identifier for p in n.bl_rna.properties if p.identifier.startswith("active_") and p.type == "INT" and getattr(n, p.identifier) == 1), None)
        spec = {
            "class": items[0].bl_rna.identifier,
            "of": items.bl_rna.identifier,
            **gives(n, base),
            **({"there": gives(begin, there)} if begin and gives(begin, there) else {}),
            **({"alpha": True} if alpha else {}),
            **({"asks": True} if asks else {}),
            **({"type": by, "types": types} if by else {}),
            **({"apart": names[1].removesuffix("001")[-1], **({"plain": True} if names[0] != "a.b" else {})} if named else {}),
            **({"active": active} if active else {}),
        }
        props = {k: {"t": "enum", "d": p.default, "of": {x.identifier: x.value for x in p.enum_items}} if p.type == "ENUM" else {"t": p.type.lower(), "d": p.default} for k, p in properties.items() if k not in ("rna_type", "name", "color", "identifier", by)}
        if props:
            spec["props"] = props
        items.clear()
        if named:
            for t in types if typed else [None]:
                unnamed = added(items, *([t] if typed else []), "").name
                if unnamed != (labels.setdefault(t, unnamed) if typed else "Item"):
                    print("SAY", name, of, t, "unnamed", unnamed)
                items.clear()
        if start:
            spec["start"] = start
        made[of] = spec
    if not made:
        continue
    nodes[name] = {"lists": made}
    if begin:
        nodes[name].update(begin=BEGINS[name], paired={side: [told(s) for s in all] for side, all in sides(begin).items()})
    # The first of them have other identifiers in some
    fresh = tree.nodes.new(name)
    for of in made:
        for i in range(3):
            kinds = getattr(fresh, of).bl_rna.functions["new"].parameters
            had = {s.identifier for s in fresh.inputs}
            getattr(fresh, of).new(*(["FLOAT"] if "socket_type" in kinds else []), *(["X"] if "name" in kinds else []))
            for s in fresh.inputs:
                if s.identifier not in had and not s.identifier.endswith(f"_{i + len(made[of].get('start', []))}") and len(made) == 1:
                    print("SAY", name, i, s.identifier)
                    made[of].setdefault("other", {})[i] = s.identifier
    # And of a geometry in others again
    for i in range(3) if name == "GeometryNodeViewer" else ():
        fresh = tree.nodes.new(name)
        for k in range(i + 1):
            fresh.viewer_items.new("GEOMETRY" if k == i else "FLOAT", "X")
        id = fresh.inputs[i].identifier
        if id != made["viewer_items"]["other"].get(i, f"Item_{i}"):
            made["viewer_items"]["other"][f"{i} GEOMETRY"] = id
    if len(made) > 1:
        # Whether the lists count together
        m = tree.nodes.new(name)
        starts = []
        zone = tree.nodes.new(BEGINS[name]) if begin else None
        if zone:
            zone.pair_with_output(m)
        for i, of in enumerate(made):
            getattr(m, of).new("FLOAT", f"N{i}")
            starts.append(next(s.identifier for x in (m, zone) if x for s in [*x.inputs, *x.outputs] if s.name == f"N{i}"))
        print("SAY", name, starts)
        if len({s.rsplit("_", 1)[1] for s in starts}) > 1:
            nodes[name]["together"] = True
with open(sys.argv[sys.argv.index("--") + 1], "w") as f:
    f.write('{\n "sockets": ' + json.dumps({t: {"is": sockets.get(t, sockets["FLOAT"]), "label": labels.get(t, "Item"), **v} for t, v in of_type.items() if t in sockets or t == "SCALAR"}) + ',\n "nodes": {\n' + ",\n".join(f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in nodes.items()) + "\n }\n}\n")
