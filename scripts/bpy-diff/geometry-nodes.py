"""Writes src/lib/bpy/geometry-nodes.json: every node a geometry node tree takes in Blender 5.3, with its sockets,
its settings and which sockets each setting turns on, in the shape of shader-nodes.json.
Blender -b --factory-startup --python scripts/bpy-diff/geometry-nodes.py -- src/lib/bpy/geometry-nodes.json"""
import itertools
import json
import sys

import bpy

KINDS = {"BOOLEAN": "boolean", "INT": "int", "FLOAT": "float", "STRING": "string", "ENUM": "enum"}
POINTERS = {"Object": "object", "Collection": "collection", "Material": "material", "Image": "image"}
# What every node has: not a setting of its type
COMMON = {p.identifier for p in bpy.types.Node.bl_rna.properties} | {"interface"}
# The most combinations of settings that are tried for the sockets they turn on
MOST = 400

tree = bpy.data.node_groups.new("T", "GeometryNodeTree")


def plain(v):
    if isinstance(v, (bool, int, str)) or v is None:
        return v
    if isinstance(v, float):
        return round(v, 7)
    if isinstance(v, bpy.types.ID):
        return None
    try:
        return [round(x, 7) for x in v]
    except TypeError:
        return None


def socket(s):
    out = {"n": s.name, "id": s.identifier, "t": s.type}
    if hasattr(s, "default_value"):
        d = plain(s.default_value)
        if d is not None:
            out["d"] = d
    if not s.enabled:
        out["off"] = True
    if getattr(s, "is_multi_input", False):
        out["many"] = True
    # A number's unit and limits, which the socket's class holds
    if s.bl_idname not in ("NodeSocket" + s.type.title(), "NodeSocketFloat", "NodeSocketColor", "NodeSocketBool", "NodeSocketGeometry"):
        out["c"] = s.bl_idname
    return out


def bits(n):
    return "".join("0" if not s.enabled else "1" for s in [*n.inputs, *n.outputs])


def settings(n):
    out = {}
    for p in n.bl_rna.properties:
        if p.identifier in COMMON or p.is_readonly and p.type != "POINTER":
            continue
        if p.type == "POINTER":
            kind = POINTERS.get(p.fixed_type.identifier)
            if kind and not p.is_readonly:
                out[p.identifier] = {"t": kind, "d": None}
            continue
        kind = KINDS.get(p.type)
        if not kind:
            continue
        value = getattr(n, p.identifier)
        if getattr(p, "is_array", False):
            out[p.identifier] = {"t": kind, "d": plain(value)}
            continue
        made = {"t": kind, "d": sorted(value) if isinstance(value, set) else plain(value)}
        if kind == "enum":
            made["items"] = [i.identifier for i in p.enum_items]
        if kind in ("int", "float"):
            made.update(min=p.hard_min, max=p.hard_max)
        out[p.identifier] = made
    return out


def shape(n):
    return [(s.identifier, s.type) for s in [*n.inputs, *n.outputs]]


def turned(n, names, values):
    """Sets settings, of which one may only take its value after another; says whether all took theirs"""
    for _ in names:
        for k, v in zip(names, values):
            try:
                setattr(n, k, v)
            except (TypeError, RuntimeError):
                pass
    return all(getattr(n, k) == v for k, v in zip(names, values))


def switched(n, props):
    """Which sockets are on for each value of the settings that turn some on or off. A setting that gives the node
    other sockets altogether (a type of data) has the sockets of each of its values written out"""
    enums = [k for k, p in props.items() if p["t"] in ("enum", "boolean") and not isinstance(p["d"], list) and p.get("items", True)]
    start = {k: getattr(n, k) for k in enums}
    base, sockets = bits(n), shape(n)
    by = []
    for k in enums:
        for v in props[k].get("items", [False, True]):
            try:
                setattr(n, k, v)
            except (TypeError, RuntimeError):
                continue
            if (bits(n) != base or shape(n) != sockets) and k not in by:
                by.append(k)
        setattr(n, k, start[k])
    # One that shows only when another is set to something else: a Mix's factor of vectors
    for k, other in itertools.product([k for k in enums if k not in by], list(by)):
        for v in props[other].get("items", [False, True]):
            if not turned(n, [other], [v]):
                continue
            now = bits(n), shape(n)
            for x in props[k].get("items", [False, True]):
                if turned(n, [k], [x]) and (bits(n), shape(n)) != now and k not in by:
                    by.append(k)
            turned(n, [k], [start[k]])
        turned(n, [other], [start[other]])
    combos = [c for c in itertools.product(*[props[k].get("items", [False, True]) for k in by]) if by and turned(n, by, c)]
    if not combos or len(combos) > MOST:
        return {}
    when, forms, first = {}, {}, {}
    for combo in combos:
        turned(n, by, combo)
        key = "|".join(str(v).lower() if isinstance(v, bool) else v for v in combo)
        when[key] = bits(n)
        if shape(n) != sockets:
            made = {"inputs": [socket(s) for s in n.inputs], "outputs": [socket(s) for s in n.outputs]}
            # The same as of other values: those are named
            same = first.setdefault(json.dumps(made), key)
            forms[key] = made if same == key else same
    turned(n, list(start), list(start.values()))
    return {"on": {"by": by, "when": when}, **({"forms": forms} if forms else {})}


# Those every kind of tree has are bpy's own, and Blender itself puts the conversions in
OWN = {"NodeReroute", "NodeGroupInput", "NodeGroupOutput", "NodeFrame", "NodeImplicitConversion"}
table = {}
for idname in sorted(i for i in dir(bpy.types) if isinstance(getattr(bpy.types, i), type) and issubclass(getattr(bpy.types, i), bpy.types.Node)):
    if idname in OWN:
        continue
    try:
        n = tree.nodes.new(idname)
    except RuntimeError:
        continue
    props = settings(n)
    made = {"type": n.type, "name": n.name, "inputs": [socket(s) for s in n.inputs], "outputs": [socket(s) for s in n.outputs], "props": props}
    made.update(switched(n, props))
    table[idname] = made
    tree.nodes.remove(n)

with open(sys.argv[-1], "w") as f:
    json.dump(table, f, separators=(",", ":"))
    f.write("\n")
print(len(table), "nodes")
