# Writes src/lib/bpy/blend/dna.json, and beside it node-menus.json with the choices of nodes' menus, from Blender: the structs that .blend files are made of, what a new one of each holds, and which field each property of Blender's interface is kept in. All is measured:
# the description of the structs and the values are in a file Blender saves, and a property's field is the one whose
# bytes change when it is set. Run: Blender -b --factory-startup --python scripts/bpy-diff/dna.py
import ctypes
import json
import math
import os
import re
import struct
import tempfile

import bpy

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "lib", "bpy")
OUT = os.path.join(ROOT, "blend", "dna.json")


def table(name):
    with open(os.path.join(ROOT, name)) as f:
        return json.load(f)


NODES, MODIFIERS, CONSTRAINTS, TEXTURES, RENDER = table("shader-nodes.json"), table("modifier-rna.json"), table("constraint-rna.json"), table("texture-rna.json"), table("render-rna.json")
# Those that every kind of tree has: COMMON_NODES in scene.ts
NODES.update({"NodeGroupInput": {"props": {}}, "NodeGroupOutput": {"props": {"is_active_output": {}}}, "NodeReroute": {"props": {}}, "NodeFrame": {"props": {"shrink": {}, "label_size": {}}}})

# One that shader trees have with fewer choices, the Mix, is taken from here
GEOMETRY = {k: v for k, v in table("geometry-nodes.json").items() if k not in NODES or v["props"] != NODES[k]["props"]}
NODES = {k: v for k, v in NODES.items() if k not in GEOMETRY}

# Reading a file --------------------------------------------------------------------------------------------------

NUMBERS = {"char": "b", "uchar": "B", "int8_t": "b", "short": "h", "ushort": "H", "int": "i", "float": "f", "double": "d", "int64_t": "q", "uint64_t": "Q"}


class Dna:
    def __init__(self, data):
        self.structs, self.order = {}, []
        at = 8

        def words():
            nonlocal at
            (n,), at = struct.unpack_from("<I", data, at), at + 4
            out = []
            for _ in range(n):
                end = data.index(b"\0", at)
                out.append(data[at:end].decode())
                at = end + 1
            at = (at + 3) // 4 * 4 + 4
            return out

        names, types = words(), words()
        sizes = struct.unpack_from(f"<{len(types)}H", data, at)
        at = (at + 2 * len(types) + 3) // 4 * 4 + 4
        (n,), at = struct.unpack_from("<I", data, at), at + 4
        for _ in range(n):
            (t, count), at = struct.unpack_from("<HH", data, at), at + 4
            fields, offset = [], 0
            for _ in range(count):
                (ft, fn), at = struct.unpack_from("<HH", data, at), at + 4
                decl = names[fn]
                stars, name = re.match(r"\(?(\**)(\w+)", decl).groups()
                total = math.prod(int(x) for x in re.findall(r"\[(\d+)\]", decl))
                size = 8 if stars else sizes[ft]
                fields.append((name, types[ft], decl, bool(stars), total, offset, size))
                offset += size * total
            self.structs[types[t]] = fields
            self.order.append(types[t])


class Blend:
    def __init__(self, path):
        with open(path, "rb") as f:
            data = f.read()
        at, self.blocks = 17, []
        while True:
            code, number, old, length, count = struct.unpack_from("<4sIQQQ", data, at)
            body, at = data[at + 32 : at + 32 + length], at + 32 + length
            code = code.rstrip(b"\0").decode()
            if code == "ENDB":
                break
            if code == "DNA1":
                self.dna = Dna(body)
            else:
                self.blocks.append((code, number, old, count, body))
        self.by = {b[2]: b for b in self.blocks if b[0] == "DATA"}

    def name(self, block):
        return self.dna.order[block[1]]


def number(kind, data, offset):
    (v,) = struct.unpack_from("<" + NUMBERS[kind], data, offset)
    if kind == "float":
        # The shortest number that is the same float
        v = next(x for x in (float(f"{v:.{d}g}") for d in range(1, 17)) if abs(x) < 3.40282357e38 and struct.pack("<f", x) == struct.pack("<f", v)) if math.isfinite(v) else 0.0
        return int(v) if v == int(v) else v
    return v


# What Blender works out again or tells its own runs apart by, and what is not a new thing's own
DROP = {"id", "runtime", "session_uid", "sharing_info", "next", "prev", "icon_id", "execution_time", "persistent_uid", "identifier_runtime"}


# The lists that a new one of something comes with
LISTS = {"SceneRenderView"}


def rows(dna, to, follow):
    out = []
    while to:
        block = file.by[to]
        out += follow(to, "")["of"]
        (to,) = struct.unpack_from("<Q", block[4], 0)
    return out


def holds(dna, name, data, base, follow=None):
    """The fields of a struct that are not zero; follow: gives what a pointer's block holds"""
    out = {}
    for field, kind, decl, pointer, count, offset, size in dna.structs[name]:
        at = base + offset
        if field in DROP or field.startswith("_pad"):
            continue
        if pointer:
            (to,) = struct.unpack_from("<Q", data, at)
            v = follow(to, kind) if follow and to and count == 1 else None
            if v is not None:
                out[field] = v
        elif kind == "ListBase" and follow:
            to, last = struct.unpack_from("<2Q", data, at)
            v = follow(to, "") if to else None
            if v and "@" in v:
                out[field] = {"first": v, "last": follow(last, "")}
            elif v and v["$"] in LISTS:
                out[field] = {"$": v["$"], "list": rows(dna, to, follow)}
        elif kind in dna.structs:
            v = [holds(dna, kind, data, at + i * size, follow) for i in range(count)]
            if any(v):
                out[field] = v[0] if count == 1 else v
        elif kind == "char" and count > 1:
            text = data[at : at + count].split(b"\0")[0]
            if text and all(32 <= c < 127 for c in text) and count > 4:
                out[field] = text.decode()
            elif any(data[at : at + count]):
                out[field] = list(struct.unpack_from(f"<{count}b", data, at))
        elif kind in NUMBERS:
            v = [number(kind, data, at + i * size) for i in range(count)]
            if any(v):
                out[field] = v[0] if count == 1 else v
    return out


# One of each thing ------------------------------------------------------------------------------------------------

bpy.ops.wm.read_factory_settings(use_empty=True)
D = bpy.data
scene = bpy.context.scene
mesh = D.meshes.new("M")
mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
other = D.objects.new("Other", D.meshes.new("Other"))
ob = D.objects.new("O", mesh)
for o in (ob, other):
    scene.collection.objects.link(o)
image = D.images.new("I", 1, 1)
mat = D.materials.new("Mat")
world = D.worlds.new("W")
# Named to be the first in the file: a new texture is a copy of it
texture = D.textures.new("A", "CLOUDS")
textures = {t: D.textures.new(t, t) for t in TEXTURES}
# What all of them have
ALL_TEXTURES = [p for p in TEXTURES["NOISE"] if all(p in own for own in TEXTURES.values())]
collection = D.collections.new("Col")
scene.collection.children.link(collection)
curve, text = D.curves.new("C", "CURVE"), D.curves.new("CT", "FONT")
spline = curve.splines.new("BEZIER")
poly = curve.splines.new("POLY")
camera, light = D.cameras.new("Cam"), D.lights.new("L", "AREA")
armature = D.armatures.new("A")
rig = D.objects.new("R", armature)
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
armature.edit_bones.new("B").tail = (0, 0, 1)
bpy.ops.object.mode_set(mode="OBJECT")
pose_bone = rig.pose.bones[0]
pose_bone.lock_ik_x = False
for name in ("aQz", "bRy"):
    ob.vertex_groups.new(name=name)
    mesh.uv_layers.new(name=name)
poly.points.add(7)
lattice, metaball = D.lattices.new("Lat"), D.metaballs.new("Meta")
curve_ob, lattice_ob, meta_ob, mesh_child = D.objects.new("CurveOb", curve), D.objects.new("LatticeOb", lattice), D.objects.new("MetaOb", metaball), D.objects.new("MeshChild", None)
for o in (curve_ob, lattice_ob, meta_ob, mesh_child):
    scene.collection.objects.link(o)
element = metaball.elements.new(type="CAPSULE")
mesh_child.parent = ob
instancer = D.objects.new("Instancer", None)
scene.collection.objects.link(instancer)
other.parent = rig
shape = ob.shape_key_add(name="S")
ob.keyframe_insert("location", frame=1)
action = ob.animation_data.action
fcurve = action.layers[0].strips[0].channelbags[0].fcurves[0]
cycles = fcurve.modifiers.new("CYCLES")
curve_modifiers = {t: fcurve.modifiers.new(t) for t in ("NOISE", "GENERATOR", "FNGENERATOR", "LIMITS", "STEPPED", "ENVELOPE", "SMOOTH")}
driver = other.driver_add("scale", 0).driver
variable = driver.variables.new()
variable.type = "TRANSFORMS"
track = ob.animation_data.nla_tracks.new()
strip = track.strips.new("N", 1, action)

nodes = {}
for idname in NODES:
    n = (world if idname == "ShaderNodeOutputWorld" else mat).node_tree.nodes.new(idname)
    n.name = idname
    nodes[idname] = n
geometry = D.node_groups.new("Geometry", "GeometryNodeTree")
for idname in GEOMETRY:
    n = geometry.nodes.new(idname)
    n.name = idname
    nodes[idname] = n
tree = D.node_groups.new("NG", "ShaderNodeTree")
for kind in ("Float", "Color", "Vector", "Shader"):
    tree.interface.new_socket(kind, in_out="INPUT", socket_type=f"NodeSocket{kind}")
# A socket of every class
classes = D.node_groups.new("Classes", "GeometryNodeTree")
SUBTYPES = "NONE PIXEL PERCENTAGE FACTOR MASS ANGLE TIME TIME_ABSOLUTE DISTANCE WAVELENGTH COLOR_TEMPERATURE FREQUENCY UNSIGNED TRANSLATION DIRECTION VELOCITY ACCELERATION EULER XYZ FILE_PATH".split()
for kind in "Float Int Bool Vector IntVector Color Rotation Matrix String Menu Geometry Object Collection Image Material Font Sound Bundle Closure".split():
    for size in (2, 3, 4) if "Vector" in kind else (0,):
        for sub in SUBTYPES:
            try:
                s = classes.interface.new_socket(kind, in_out="INPUT", socket_type=f"NodeSocket{kind}")
            except TypeError:
                break
            try:
                if size:
                    s.dimensions = size
                if sub != "NONE":
                    s.subtype = sub
            except (TypeError, AttributeError):
                classes.interface.remove(s)
socket_types = {s.bl_idname: s.type for s in classes.nodes.new("NodeGroupInput").outputs}
socket_types.update({s.bl_idname: s.type for n in nodes.values() for s in [*n.inputs, *n.outputs]})
face = classes.interface.items_tree[0]
face_panel = classes.interface.new_panel("P")
modifiers = {t: ob.modifiers.new(t, t) for t in [*MODIFIERS, "NODES"]}
constraints = {t: ob.constraints.new(t) for t in CONSTRAINTS}
constraints["ARMATURE"].targets.new()
bone_constraint = pose_bone.constraints.new("IK")

# The group of geometry nodes that shades by the angle of the edges, as bpy.ops.object.shade_auto_smooth has it: made
# here, as Blender takes its own from a file of its assets. Its sockets get the identifiers of that one's further down
SMOOTH_SOCKETS = {"Socket_0": "Output_2", "Socket_1": "Input_0", "Socket_2": "Input_1", "Socket_3": "Socket_1"}
smooth = D.node_groups.new("Smooth by Angle", "GeometryNodeTree")
smooth.is_modifier = True
for name, in_out, kind in (("Mesh", "OUTPUT", "Geometry"), ("Mesh", "INPUT", "Geometry"), ("Angle", "INPUT", "Float"), ("Ignore Sharpness", "INPUT", "Bool")):
    smooth.interface.new_socket(name, in_out=in_out, socket_type=f"NodeSocket{kind}")
angle = smooth.interface.items_tree["Angle"]
angle.subtype, angle.default_value, angle.min_value, angle.max_value = "ANGLE", math.radians(30), 0, math.pi


def smooth_node(idname, x, y, **settings):
    n = smooth.nodes.new(idname)
    n.location = (x, y)
    for k, v in settings.items():
        setattr(n, k, v)
    return n


group_in, group_out = smooth_node("NodeGroupInput", -800, 0), smooth_node("NodeGroupOutput", 600, 0)
edge_smooth, face_smooth, between = (smooth_node(f"GeometryNodeInput{k}", -800, y) for k, y in (("EdgeSmooth", 300), ("ShadeSmooth", 200), ("MeshEdgeAngle", -200)))
selected, smooth_faces = (smooth_node("FunctionNodeBooleanMath", -400, y, operation="OR") for y in (300, 100))
within = smooth_node("FunctionNodeCompare", -400, -150, data_type="FLOAT", operation="LESS_EQUAL")
both = smooth_node("FunctionNodeBooleanMath", -100, 0, operation="AND")
edges, faces = (smooth_node("GeometryNodeSetShadeSmooth", x, 0, domain=d) for x, d in ((150, "EDGE"), (400, "FACE")))
for a, out, b, into in (
    (edge_smooth, 0, selected, 0), (group_in, "Ignore Sharpness", selected, 1), (face_smooth, 0, smooth_faces, 0), (group_in, "Ignore Sharpness", smooth_faces, 1),
    (between, "Unsigned Angle", within, "A"), (group_in, "Angle", within, "B"), (within, 0, both, 0), (smooth_faces, 0, both, 1),
    (group_in, "Mesh", edges, 0), (selected, 0, edges, "Selection"), (both, 0, edges, "Shade Smooth"), (edges, 0, faces, 0), (faces, 0, group_out, "Mesh"),
):
    smooth.links.new(a.outputs[out], b.inputs[into])
smoother = curve_ob.modifiers.new("Smooth by Angle", "NODES")
smoother.node_group, smoother.use_pin_to_last, smoother.show_group_selector, smoother.show_manage_panel = smooth, True, False, False

for i in D.user_map():
    if not isinstance(i, bpy.types.Scene):
        i.use_fake_user = True
path = os.path.join(tempfile.mkdtemp(), "one.blend")
bpy.ops.wm.save_as_mainfile(filepath=path, compress=False)
file = Blend(path)
dna = file.dna

# Which field a property is in -------------------------------------------------------------------------------------


def flat(name, base=0, prefix=""):
    """Every number, text and pointer in a struct, with those of the structs in it"""
    for field, kind, decl, pointer, count, offset, size in dna.structs[name]:
        if field in ("next", "prev", "runtime") or field.startswith("_pad"):
            continue
        if not pointer and kind in dna.structs:
            if count == 1:
                yield from flat(kind, base + offset, f"{prefix}{field}.")
        else:
            yield prefix + field, "*" if pointer else kind, count, base + offset, size


class Memory:
    """A struct of the running Blender, which has the layout its files have"""

    def __init__(self, address, name):
        self.address, self.name = address, name
        self.fields = list(flat(name))
        self.pointers = {f for f, kind, *_ in self.fields if kind == "*"}

    def now(self):
        size = max(o + c * s for *_, c, o, s in self.fields)
        data, out = ctypes.string_at(self.address, size), {}
        for field, kind, count, offset, size in self.fields:
            if kind == "*":
                out[field] = struct.unpack_from(f"<{count}Q", data, offset)
            elif kind in NUMBERS:
                out[field] = struct.unpack_from(f"<{count}{NUMBERS[kind]}", data, offset)
        return out


failed = []
# The choices of the enums whose list depends on another property
DYNAMIC = {
    "length_unit": ["ADAPTIVE", "KILOMETERS", "METERS", "CENTIMETERS", "MILLIMETERS", "MICROMETERS"],
    "mass_unit": ["ADAPTIVE", "TONNES", "KILOGRAMS", "GRAMS", "MILLIGRAMS"],
    "parent_type": ["OBJECT", "BONE", "VERTEX", "VERTEX_3"],
}


def probe(owner, prop, memories):
    """The field a property is kept in, as [struct's place, field, ...]: how its values are written there"""
    rna = owner.bl_rna.properties[prop]
    kind = rna.type
    before = getattr(owner, prop)
    if hasattr(before, "__len__") and not isinstance(before, (str, set)):
        before = tuple(before)

    def states(values):
        seen = []
        for v in values:
            try:
                setattr(owner, prop, v)
            except (TypeError, ValueError, AttributeError, RuntimeError):
                seen.append(None)
                continue
            seen.append([m.now() for m in memories])
        try:
            setattr(owner, prop, before)
        except (TypeError, ValueError):
            pass
        return seen

    def changed(a, b):
        # Setting a value may move what a pointer leads to: only a pointer is kept in one
        return [(i, f) for i, m in enumerate(memories) for f in a[i] if a[i][f] != b[i][f] and (f in m.pointers) == (kind == "POINTER")]

    if kind == "BOOLEAN":
        many = getattr(rna, "is_array", False)
        n = rna.array_length if many else 1
        off, *on = states([(False,) * n if many else False] + [tuple(k == i for k in range(n)) if many else True for i in range(n)])
        if off is None or None in on:
            return None
        where = [c for c in changed(off, on[0]) if off[c[0]][c[1]] and memories]
        for i, f in where:
            a, b = off[i][f], [s[i][f] for s in on]
            if len(a) >= n > 1 and all([x != y for x, y in zip(a, b[k])] == [j == k for j in range(len(a))] for k in range(n)):
                return [i, f, "each", b[0][0] ^ a[0], a[0] & (b[0][0] ^ a[0])]
            bits = [(a[0] ^ x[0]) & 0xFFFFFFFF if isinstance(x[0], int) else 0 for x in b]
            # The top bit of a short, which makes it negative
            bits = [x & 0xFFFF if x >> 16 == 0xFFFF else x for x in bits]
            if len(a) == 1 and all(x > 0 for x in bits) and len(set(bits)) == n:
                return [i, f, "bits", bits if many else bits[0], a[0] & sum(bits)]
        return None
    if kind == "ENUM":
        items = DYNAMIC.get(prop) or [e.identifier for e in rna.enum_items]
        flag = rna.is_enum_flag
        seen = states([{e} for e in items] if flag else items)
        good = [(e, s) for e, s in zip(items, seen) if s]
        fields = {c for _, s in good for c in changed(good[0][1], s)}
        for i, f in sorted(fields):
            values = [s[i][f][0] for _, s in good]
            shared = values[0]
            for v in values if all(isinstance(v, int) for v in values) else [0]:
                shared &= v
            if len(set(values)) == len(good) and all(isinstance(v, int) for v in values) and not (shared and len(good) > 1):
                return [i, f, "flags" if flag else "enum", dict(zip([e for e, _ in good], values))]
        # An enum that shares its field with flags: the bits that change
        for i, f in sorted(fields):
            values = [s[i][f][0] for _, s in good]
            if all(isinstance(v, int) for v in values):
                mask = 0
                for v in values:
                    mask |= v ^ values[0]
                if len({v & mask for v in values}) == len(good):
                    return [i, f, "masked", {e: s[i][f][0] & mask for e, s in good}, mask]
        return None
    if kind in ("INT", "FLOAT"):
        n = rna.array_length if rna.is_array else 1
        low, high = max(rna.soft_min, -1e4), min(rna.soft_max, 1e4)
        pick = (lambda t: int(low + (high - low) * t)) if kind == "INT" else (lambda t: low + (high - low) * t)
        if kind == "INT" and high - low < 4:
            pick = lambda t: int(low) if t < 0.4 else int(high)
        a, b = [[pick(t + 0.013 * k) for k in range(n)] for t in (0.31, 0.57)]
        sa, sb = states([tuple(a), tuple(b)] if n > 1 else [a[0], b[0]])
        if not sa or not sb:
            return None
        for i, f in changed(sa, sb):
            x = sa[i][f]
            if (len(x) == n or n > 1 and len(x) > n) and all(abs(p - q) <= 1e-5 * max(1, abs(q)) for p, q in zip(x, a)) and all(abs(p - q) <= 1e-5 * max(1, abs(q)) for p, q in zip(sb[i][f], b)):
                return [i, f]
            if n == 1 and len(x) > 1:
                at = [k for k in range(len(x)) if x[k] != sb[i][f][k]]
                if len(at) == 1 and abs(x[at[0]] - a[0]) <= 1e-5 * max(1, abs(a[0])):
                    return [i, f, "at", at[0]]
        return None
    if kind == "STRING":
        sa, sb = states(["aQz", "bRy"])
        if sa and sb:
            for i, f in changed(sa, sb):
                if bytes(c & 255 for c in sa[i][f][:4]) == b"aQz\0":
                    return [i, f]
        return None
    if kind == "POINTER":
        target = {"Object": other, "Image": image, "Texture": texture, "Collection": collection, "NodeTree": tree, "Material": mat, "Action": action, "World": world, "VectorFont": text.font}.get(rna.fixed_type.identifier)
        for target in [curve_ob, rig, lattice_ob, other] if rna.fixed_type.identifier == "Object" else [target]:
            sa, sb = states([None, target])
            if target and sa and sb:
                for i, f in changed(sa, sb):
                    if target.as_pointer() in sb[i][f]:
                        return [i, f, "id"]
        return None
    return None


# Those whose field does not show by setting them alone
KNOWN = {
    "OCEAN": {"size": ["size"], "time": ["time"]},
    "MULTIRES": {"levels": ["lvl"], "sculpt_levels": ["sculptlvl"], "render_levels": ["renderlvl"]},
    "TRANSFORM": {f"map_to_{x}_from": ["1:map", "enum at", {"X": 0, "Y": 1, "Z": 2}, i] for i, x in enumerate("xyz")},
    # The place in the list is the kind's; a number from 0 is one of the layers
    "DATA_TRANSFER": {
        **{f"layers_{kind}_select_{end}": [f"layers_select_{end}", "enum at", {"ACTIVE": -1, **more}, i] for i, kind in ((0, "vgroup"), (2, "vcol_loop"), (3, "uv"), (4, "vcol_vert")) for end, more in (("src", {"ALL": -2, "BONE_SELECT": -3, "BONE_DEFORM": -4}), ("dst", {"NAME": -2, "INDEX": -3}))},
        "mix_mode": ["mix_mode", "enum", {"REPLACE": 0, "ABOVE_THRESHOLD": 1, "BELOW_THRESHOLD": 2, "MIX": 16, "ADD": 17, "SUB": 18, "MUL": 19}],
    },
    "ACTION": {"action_slot_handle": ["1:action_slot_handle"]},
    # A text the storage points at, and an array of which another field says how long it is
    "FunctionNodeInputString": {"string": ["1:string", "text"]},
    # As a Material Output has it: a tree with one output keeps it on
    "NodeGroupOutput": {"is_active_output": ["flag", "bits", 64, 0]},
    "NodeComment": {"text": ["1:text", "text"]},
    "FunctionNodeInputVector": {"vector": ["1:vector", "some", "dimensions"]},
    **{t: {"uv_layer": ["uvlayer_name"]} for t in ("DISPLACE", "WARP", "WAVE", "UV_WARP")},
    **{f"VERTEX_WEIGHT_{t}": {"mask_tex_uv_layer": ["mask_tex_uvlayer_name"]} for t in ("EDIT", "MIX", "PROXIMITY")},
}


def mapped(label, owner, props, *memories):
    out = {}
    for p in props:
        got = KNOWN.get(label, {}).get(p)
        if got:
            out[p] = got
            continue
        got = probe(owner, p, list(memories))
        if got:
            i, f, *how = got
            out[p] = [f"{i}:{f}" if i else f, *how]
        else:
            failed.append(f"{label}.{p}")
    # A choice whose field others share is the bits it takes up there
    for name, (field, *how) in out.items():
        if how and how[0] in ("enum", "flags") and any(f == field and h[:1] in (["bits"], ["flags"]) for n, (f, *h) in out.items() if n != name):
            mask = 0
            for v in how[1].values():
                mask |= v
            out[name] = [field, "masked" if how[0] == "enum" else "flags", how[1], mask]
    return out


def pointer_in(address, name, field):
    offset = next(o for f, _, _, o, _ in flat(name) if f == field)
    return ctypes.c_uint64.from_address(address + offset).value


def struct_of(block):
    return file.name(block) if block else None


# The blocks of the file, by what they are
first = {}
for b in file.blocks:
    first.setdefault(file.name(b), b)
ids = {}
for b in file.blocks:
    if b[0] not in ("DATA", "GLOB", "REND", "TEST"):
        ids[b[4][40:].split(b"\0")[0].decode()] = b


def of_id(code, prefix):
    return holds(dna, file.name(ids[code]), ids[code][4], 0)


rna = {
    "Object": mapped("Object", ob, "location delta_location rotation_euler rotation_quaternion rotation_mode scale hide_viewport hide_render display_type empty_display_type empty_display_size color show_in_front pass_index delta_rotation_euler delta_rotation_quaternion delta_scale instance_type use_instance_vertices_rotation use_instance_faces_scale instance_faces_scale show_instancer_for_viewport show_instancer_for_render".split(), Memory(ob.as_pointer(), "Object")),
    "Child": mapped("Child", other, ["parent_type"], Memory(other.as_pointer(), "Object")),
    "Instancer": mapped("Instancer", instancer, ["instance_type", "instance_collection"], Memory(instancer.as_pointer(), "Object")),
    "MeshChild": mapped("MeshChild", mesh_child, ["parent_type"], Memory(mesh_child.as_pointer(), "Object")),
    "Camera": mapped("Camera", camera, "type lens sensor_width sensor_height sensor_fit clip_start clip_end ortho_scale shift_x shift_y lens_unit".split(), Memory(camera.as_pointer(), "Camera")),
    "Light": mapped("Light", light, "type energy shape size size_y use_custom_distance cutoff_distance exposure normalize spread".split(), Memory(light.as_pointer(), "Lamp")),
    "PointLight": mapped("PointLight", D.lights.new("P", "POINT"), ["shadow_soft_size"], Memory(D.lights["P"].as_pointer(), "Lamp")),
    "SpotLight": mapped("SpotLight", D.lights.new("S", "SPOT"), "spot_size spot_blend".split(), Memory(D.lights["S"].as_pointer(), "Lamp")),
    "SunLight": mapped("SunLight", D.lights.new("U", "SUN"), ["angle"], Memory(D.lights["U"].as_pointer(), "Lamp")),
    "Mesh": mapped("Mesh", mesh, "remesh_voxel_size use_remesh_fix_poles use_remesh_preserve_volume use_remesh_preserve_attributes".split(), Memory(mesh.as_pointer(), "Mesh")),
    "World": mapped("World", world, [], Memory(world.as_pointer(), "World")),
    "Material": mapped("Material", mat, "metallic roughness use_backface_culling surface_render_method".split(), Memory(mat.as_pointer(), "Material")),
    "Texture": mapped("Texture", texture, ["type", *ALL_TEXTURES], Memory(texture.as_pointer(), "Tex")),
    **{t.bl_rna.identifier: mapped(t.bl_rna.identifier, t, [p for p in TEXTURES[k] if p not in ALL_TEXTURES], Memory(t.as_pointer(), "Tex")) for k, t in textures.items()},
    "Collection": mapped("Collection", collection, "hide_viewport hide_render instance_offset".split(), Memory(collection.as_pointer(), "Collection")),
    "LayerCollection": mapped("LayerCollection", bpy.context.view_layer.layer_collection.children[0], "exclude hide_viewport".split(), Memory(bpy.context.view_layer.layer_collection.children[0].as_pointer(), "LayerCollection")),
    "MetaBall": mapped("MetaBall", metaball, "resolution render_resolution threshold update_method".split(), Memory(metaball.as_pointer(), "MetaBall")),
    "MetaElement": mapped("MetaElement", element, "type radius size_x size_y size_z stiffness use_negative use_scale_stiffness select hide".split(), Memory(element.as_pointer(), "MetaElem")),
    "Lattice": mapped("Lattice", lattice, "points_u points_v points_w interpolation_type_u interpolation_type_v interpolation_type_w use_outside vertex_group".split(), Memory(lattice.as_pointer(), "Lattice")),
    "Driver": mapped("Driver", driver, "type expression use_self".split(), Memory(driver.as_pointer(), "ChannelDriver")),
    "DriverVariable": mapped("DriverVariable", variable, "type name".split(), Memory(variable.as_pointer(), "DriverVar")),
    "Curve": mapped("Curve", curve, "dimensions bevel_depth bevel_resolution bevel_mode bevel_object taper_object taper_radius_mode use_map_taper bevel_factor_start bevel_factor_end bevel_factor_mapping_start bevel_factor_mapping_end use_fill_caps resolution_u extrude offset fill_mode fill_solver fill_rule twist_mode twist_smooth use_radius use_stretch use_deform_bounds use_path use_path_follow path_duration eval_time".split(), Memory(curve.as_pointer(), "Curve")),
    "TextCurve": mapped("TextCurve", text, "size align_x align_y space_character space_word space_line offset_x offset_y shear fill_mode overflow small_caps_scale underline_position underline_height".split(), Memory(text.as_pointer(), "Curve")),
    "TextCharacterFormat": mapped("TextCharacterFormat", text.body_format[0], "use_bold use_italic use_underline use_small_caps material_index kerning".split(), Memory(text.body_format[0].as_pointer(), "CharInfo")),
    "Spline": mapped("Spline", spline, "resolution_u use_cyclic_u use_smooth material_index".split(), Memory(spline.as_pointer(), "Nurb")),
    "Nurbs": mapped("Nurbs", poly, "order_u use_endpoint_u use_bezier_u".split(), Memory(poly.as_pointer(), "Nurb")),
    "BezierSplinePoint": mapped("BezierSplinePoint", spline.bezier_points[0], "handle_left_type handle_right_type radius tilt".split(), Memory(spline.bezier_points[0].as_pointer(), "BezTriple")),
    "Keyframe": mapped("Keyframe", fcurve.keyframe_points[0], "interpolation handle_left_type handle_right_type easing back amplitude period".split(), Memory(fcurve.keyframe_points[0].as_pointer(), "BezTriple")),
    "Armature": mapped("Armature", armature, "pose_position display_type".split(), Memory(armature.as_pointer(), "bArmature")),
    "Bone": mapped("Bone", armature.bones[0], "use_deform head_radius tail_radius envelope_distance envelope_weight use_inherit_rotation inherit_scale use_local_location".split(), Memory(armature.bones[0].as_pointer(), "Bone")),
    "PoseBone": mapped("PoseBone", pose_bone, "rotation_mode location rotation_euler rotation_quaternion scale lock_ik_x lock_ik_y lock_ik_z use_ik_limit_x use_ik_limit_y use_ik_limit_z ik_min_x ik_min_y ik_min_z ik_max_x ik_max_y ik_max_z ik_stiffness_x ik_stiffness_y ik_stiffness_z ik_stretch".split(), Memory(pose_bone.as_pointer(), "bPoseChannel")),
    "ShapeKey": mapped("ShapeKey", ob.data.shape_keys.key_blocks[0], "value slider_min slider_max mute lock_shape vertex_group".split(), Memory(ob.data.shape_keys.key_blocks[0].as_pointer(), "KeyBlock")),
    "FCurve": mapped("FCurve", fcurve, "extrapolation mute auto_smoothing".split(), Memory(fcurve.as_pointer(), "FCurve")),
    "FModifier": mapped("FModifier", curve_modifiers["NOISE"], "mute use_restricted_range frame_start frame_end blend_in blend_out use_influence influence".split(), Memory(curve_modifiers["NOISE"].as_pointer(), "FModifier")),
    **{t: mapped(t, curve_modifiers[t], names.split(), Memory(pointer_in(curve_modifiers[t].as_pointer(), "FModifier", "data"), f"FMod_{struct}")) for t, struct, names in (
        ("NOISE", "Noise", "blend_type scale strength phase offset depth lacunarity roughness use_legacy_noise"),
        ("GENERATOR", "Generator", "mode poly_order use_additive"),
        ("FNGENERATOR", "FunctionGenerator", "function_type amplitude phase_multiplier phase_offset value_offset use_additive"),
        ("LIMITS", "Limits", "use_min_x use_max_x use_min_y use_max_y min_x max_x min_y max_y"),
        ("STEPPED", "Stepped", "frame_step frame_offset use_frame_start frame_start use_frame_end frame_end"),
        ("ENVELOPE", "Envelope", "reference_value default_min default_max"),
        ("SMOOTH", "Smooth", "sigma filter_width"),
    )},
    "DriverTarget": mapped("DriverTarget", variable.targets[0], "transform_type transform_space rotation_mode data_path bone_target use_fallback_value fallback_value".split(), Memory(variable.targets[0].as_pointer(), "DriverTarget")),
    "AnimData": mapped("AnimData", ob.animation_data, "use_nla action_blend_type action_extrapolation action_influence".split(), Memory(ob.animation_data.as_pointer(), "AnimData")),
    "CYCLES": mapped("CYCLES", cycles, "mode_before mode_after cycles_before cycles_after".split(), Memory(pointer_in(cycles.as_pointer(), "FModifier", "data"), "FMod_Cycles")),
    "NlaTrack": mapped("NlaTrack", track, "mute is_solo lock".split(), Memory(track.as_pointer(), "NlaTrack")),
    "NlaStrip": mapped("NlaStrip", strip, "extrapolation mute repeat scale blend_type influence blend_in blend_out use_auto_blend use_reverse use_animated_time_cyclic use_sync_length".split(), Memory(strip.as_pointer(), "NlaStrip")),
    "Scene": mapped("Scene", scene, "frame_start frame_end frame_step".split(), Memory(scene.as_pointer(), "Scene")),
    "RenderSettings": mapped("RenderSettings", scene.render, "resolution_x resolution_y resolution_percentage pixel_aspect_x pixel_aspect_y fps fps_base".split(), Memory(scene.as_pointer(), "Scene")),
    "BakeSettings": mapped("BakeSettings", scene.render.bake, RENDER["BakeSettings"], Memory(scene.as_pointer(), "Scene")),
    "UnitSettings": mapped("UnitSettings", scene.unit_settings, "system scale_length system_rotation length_unit mass_unit use_separate".split(), Memory(scene.as_pointer(), "Scene")),
    "Interface": mapped("Interface", face, "hide_value hide_in_modifier force_non_field is_panel_toggle layer_selection_field menu_expanded optional_label attribute_domain default_input structure_type".split(), Memory(face.as_pointer(), "bNodeTreeInterfaceSocket")),
    "Panel": mapped("Panel", face_panel, ["default_closed"], Memory(face_panel.as_pointer(), "bNodeTreeInterfacePanel")),
    "Image": mapped("Image", image, "alpha_mode filepath_raw".split(), Memory(image.as_pointer(), "Image")),
}
def default_inputs():
    """The numbers of what a group's input reads when nothing is given. Each kind of socket takes only some of the
    choices, so each choice is set on a socket of a kind that takes it, in a group of its own"""
    names = [e.identifier for e in face.bl_rna.properties["default_input"].enum_items]
    offset = next(o for f, _, _, o, _ in flat("bNodeTreeInterfaceSocket") if f == "default_input")
    g = D.node_groups.new("Default inputs", "GeometryNodeTree")
    found = {}
    for kind in ("Float", "Int", "Vector", "Matrix", "Object", "Rotation", "Color", "Bool"):
        g.interface.new_socket(kind, in_out="INPUT", socket_type=f"NodeSocket{kind}")
        for name in names:
            # Fetched anew each time: a reference is not kept across a change
            item = g.interface.items_tree[kind]
            try:
                item.default_input = name
            except (TypeError, ValueError):
                continue
            if item.default_input == name:
                found.setdefault(name, ctypes.c_int16.from_address(item.as_pointer() + offset).value)
    D.node_groups.remove(g)
    if set(found) != set(names):
        failed.append("Interface.default_input: " + ", ".join(sorted(set(names) - set(found))))
    return found


rna["Interface"]["default_input"] = ["default_input", "enum", default_inputs()]
rna["FModifier"]["type"] = ["type", "enum", {m.type: Memory(m.as_pointer(), "FModifier").now()["type"][0] for m in (cycles, *curve_modifiers.values())}]

# The flags of an object hold others besides how it shows copies
instancer_table = rna.pop("Instancer")
field, _, choices = instancer_table.pop("instance_type")
choices.update(rna["Object"]["instance_type"][2])
rna["Object"].update(instancer_table, instance_type=[field, "masked", choices, sum(choices.values())])

AWAY = {"ed", "master_collection", "view_layers", "depsgraph_hash", "properties", "system_properties", "customdata_mask", "customdata_mask_modal"}
depth = []


def follow(to, kind):
    """What a pointer leads to: a block of structs, a text, or ^ for the block that this one hangs on"""
    b = file.by.get(to)
    if to in depth[:-1]:
        return {"$": "^"} if to == depth[-2] else None
    if b and kind == "char":
        return {"$": "text", "of": b[4].split(b"\0")[0].decode()}
    if not b or file.name(b) == "raw_data" or to in depth:
        return None
    depth.append(to)
    name = file.name(b)
    size = len(b[4]) // b[3]
    out = {"$": name, "of": [holds(dna, name, b[4], i * size, follow) for i in range(b[3])]}
    depth.pop()
    return out


# Nodes: their settings are in the node, or in the storage of its type
node_blocks = {holds(dna, "bNode", b[4], 0).get("name"): b for b in file.blocks if file.name(b) == "bNode"}
COMMON = holds(dna, "bNode", node_blocks["ShaderNodeEmission"][4], 0)
for k in ("name", "idname", "location", "identifier", "ui_order", "height", "type_legacy", "custom1", "custom2", "custom3", "custom4", "width", "height", "warning_propagation"):
    COMMON.pop(k, None)


def choices(socket):
    """The number of each choice of a menu socket: Blender names them when it is given another"""
    try:
        socket.default_value = "?"
    except TypeError as e:
        names = re.findall(r"'([^']*)'", str(e).split("not found in", 1)[1])
    at, out, was = pointer_in(socket.as_pointer(), "bNodeSocket", "default_value"), {}, socket.default_value
    for name in names:
        socket.default_value = name
        out[name] = ctypes.c_int32.from_address(at).value
    socket.default_value = was
    return out


node_table, node_menus = {}, {}
for idname, n in nodes.items():
    block = node_blocks[idname]
    own = holds(dna, "bNode", block[4], 0)
    entry = {k: v for k, v in own.items() if k not in ("name", "idname", "location", "flag", "identifier", "ui_order") and COMMON.get(k) != v}
    (at,) = struct.unpack_from("<Q", block[4], next(o for f, _, _, o, _ in flat("bNode") if f == "storage"))
    storage = file.by.get(at)
    memories = [Memory(n.as_pointer(), "bNode")]
    # Blender numbers the newer types anew each time it starts, and finds them by their name
    if entry.get("type", 0) >= 5000:
        entry["type"] = 0
    row = {"node": entry}
    if storage and file.name(storage) != "raw_data":
        row["storage"] = [file.name(storage), holds(dna, file.name(storage), storage[4], 0, follow)]
        memories.append(Memory(pointer_in(n.as_pointer(), "bNode", "storage"), file.name(storage)))
    props = [p for p in {**NODES, **GEOMETRY}[idname]["props"] if p != "image"]
    if props:
        row["props"] = mapped(idname, n, props, *memories)
    menus = {s.identifier: choices(s) for s in n.inputs if s.type == "MENU"}
    if menus:
        node_menus[idname] = menus
    node_table[idname] = row

ramp = nodes["ShaderNodeValToRGB"]
rna["ColorRamp"] = mapped("ColorRamp", ramp.color_ramp, "interpolation color_mode hue_interpolation".split(), Memory(pointer_in(ramp.as_pointer(), "bNode", "storage"), "ColorBand"))

modifier_table = {}
modifier_blocks = {}
for b in file.blocks:
    fields = dna.structs[file.name(b)]
    if fields and fields[0][0] == "modifier" and fields[0][1] == "ModifierData":
        modifier_blocks[holds(dna, file.name(b), b[4], 0)["modifier"]["name"]] = b
for t, m in modifiers.items():
    b = modifier_blocks[t]
    own = holds(dna, file.name(b), b[4], 0, follow)
    own["modifier"].pop("name")
    # The last one added is the active one
    own["modifier"]["flag"] &= ~4
    own.pop("cachepath", None)
    modifier_table[t] = {"struct": file.name(b), "new": own, "props": mapped(t, m, [p for p, r in MODIFIERS.get(t, {}).items() if r["t"] in ("bool", "int", "float", "str", "enum", "ptr")], Memory(m.as_pointer(), file.name(b)))}

constraint_table = {}
constraint_blocks = [b for b in file.blocks if file.name(b) == "bConstraint"]
offset_of_data = next(o for f, _, _, o, _ in flat("bConstraint") if f == "data")
by_name = {holds(dna, "bConstraint", b[4], 0)["name"]: b for b in constraint_blocks[: len(constraints)]}
for t, c in constraints.items():
    b = by_name[c.name]
    (at,) = struct.unpack_from("<Q", b[4], offset_of_data)
    data = file.by[at]
    own = holds(dna, "bConstraint", b[4], 0)
    own.pop("name")
    props = [p for p, r in CONSTRAINTS[t].items() if r["t"] in ("bool", "int", "float", "str", "enum", "ptr")]
    row = mapped(t, c, props, Memory(c.as_pointer(), "bConstraint"), Memory(pointer_in(c.as_pointer(), "bConstraint", "data"), file.name(data)))
    # Off until it has a target
    own["flag"] &= ~(4 | 16)
    constraint_table[t] = {"struct": file.name(data), "new": own, "data": holds(dna, file.name(data), data[4], 0, follow), "props": row}
rna["Modifier"] = mapped("Modifier", modifiers["SUBSURF"], "show_viewport show_render use_apply_on_spline".split(), Memory(modifiers["SUBSURF"].as_pointer(), "ModifierData"))
rna["Constraint"] = mapped("Constraint", constraints["COPY_LOCATION"], "mute influence owner_space target_space".split(), Memory(constraints["COPY_LOCATION"].as_pointer(), "bConstraint"))
bone_spaces = mapped("BoneConstraint", bone_constraint, "owner_space target_space".split(), Memory(bone_constraint.as_pointer(), "bConstraint"))
for k, v in bone_spaces.items():
    rna["Constraint"][k][2].update(v[2])

# The sockets' values, by the class of each
socket_table = {}
for b in file.blocks:
    if file.name(b) != "bNodeSocket":
        continue
    s = holds(dna, "bNodeSocket", b[4], 0)
    (at,) = struct.unpack_from("<Q", b[4], next(o for f, _, _, o, _ in flat("bNodeSocket") if f == "default_value"))
    value = file.by.get(at)
    own = holds(dna, file.name(value), value[4], 0) if value else {}
    socket_table.setdefault(s["idname"], [s.get("type", 0), file.name(value) if value else None, socket_types.get(s["idname"], "CUSTOM"), {k: own[k] for k in ("subtype", "dimensions") if k in own}])

# The scene, with the settings that hang on it: Blender needs those of the tools
DROP |= AWAY
scene_block = next(b for b in file.blocks if b[0] == "SC")
new_scene = holds(dna, "Scene", scene_block[4], 0, follow)
DROP -= AWAY

# A driver has a curve too, and a key of its own kind
start = next(i for i, b in enumerate(file.blocks) if b[0] == "AC")
first["FCurve"] = next(b for b in file.blocks[start:] if file.name(b) == "FCurve")
start = next(i for i, b in enumerate(file.blocks) if b[0] == "CU")
first["BezTriple"] = next(b for b in file.blocks[start:] if file.name(b) == "BezTriple")
new = {name: holds(dna, name, first[name][4], 0) for name in "Object Camera Lamp World Material Tex Collection Curve Nurb BezTriple BPoint bArmature Bone bPoseChannel bPose KeyBlock Key bAction FCurve FModifier NlaTrack NlaStrip ViewLayer Base LayerCollection bNodeTree bNodeSocket Mesh Image AnimData ActionSlot ActionLayer ActionStrip ActionChannelbag ActionStripKeyframeData bDeformGroup ImagePackedFile PackedFile ImageTile CharInfo MetaBall MetaElem Lattice ChannelDriver DriverVar bConstraintTarget".split() if name in first}
for name, own in {"Mesh": "loc size totvert totedge totpoly totloop attribute_storage vdata vertex_group_active_index face_sets_color_seed", "bAction": "layer_array_num slot_array_num last_slot_handle strip_keyframe_data_array_num idroot", "Key": "totkey uidgen", "KeyBlock": "curval totelem uid name", "AnimData": "slot_handle slot_name", "ActionSlot": "name idtype handle", "NlaStrip": "action_slot_handle action_slot_name name start end actstart actend", "ActionLayer": "strip_array_num", "ActionStripKeyframeData": "channelbag_array_num", "Bone": "name tail bone_mat arm_tail arm_mat length", "bPoseChannel": "name chan_mat pose_mat pose_tail flag", "bNodeSocket": "identifier name type flag limit in_out idname", "Lamp": "type energy", "BPoint": "vec", "FCurve": "totvert flag", "ImageTile": "gen_x gen_y", "bNodeTree": "next_node_identifier_seed", "FModifier": "name", "NlaTrack": "name", "Base": "flag", "Curve": "type", "Nurb": "type pntsu", "Camera": ""}.items():
    for field in own.split():
        new.get(name, {}).pop(field, None)
new["Scene"], new["bNode"] = new_scene, COMMON
new["FileGlobal"] = {k: v for k, v in holds(dna, "FileGlobal", first["FileGlobal"][4], 0).items() if k in ("subvstr", "subversion", "minversion", "minsubversion", "colorspace_scene_linear_name", "colorspace_scene_linear_to_xyz")}

# Every struct, as the description in Blender's own files has it: Blender looks some up by name as it opens a file
structs = {name: ";".join(f"{kind} {decl}" for _, kind, decl, *_ in dna.structs[name]) for name in dna.order if dna.structs[name]}


def short(v):
    """A color band without the colors past those it has"""
    if isinstance(v, dict):
        out = {k: short(x) for k, x in v.items()}
        if "tot" in out and "data" in out:
            out["data"] = out["data"][: out["tot"]]
        return out
    return [short(x) for x in v] if isinstance(v, list) else v



# The blocks of the group that shades by angle, in a row: {"@": n} points at the n-th. A block of bare bytes is a text or pointers
def blocks_of(name):
    start = next(i for i, b in enumerate(file.blocks) if b[0] == "NT" and b[4][40:].startswith(b"NT" + name.encode()))
    mine = [file.blocks[start]]
    for b in file.blocks[start + 1 :]:
        if b[0] != "DATA":
            break
        mine.append(b)
    at = {b[2]: i for i, b in enumerate(mine)}
    out = []
    for b in mine:
        kind, data = file.name(b), b[4]
        if kind != "raw_data":
            size = len(data) // b[3]
            made = [holds(dna, kind, data, i * size, lambda to, _: {"@": at[to]} if to in at else None) for i in range(b[3])]
            for s in made if kind == "bNodeSocket" else ():
                s["identifier"] = SMOOTH_SOCKETS.get(s["identifier"], s["identifier"])
            out.append([kind, made])
            continue
        to = struct.unpack_from(f"<{len(data) // 8}Q", data) if len(data) % 8 == 0 else ()
        text = data.split(b"\0")[0].decode("latin-1")
        out.append([{"@": [at[p] for p in to]}] if to and all(p in at for p in to) else [SMOOTH_SOCKETS.get(text, text)])
    return out


DROP -= {"next", "prev"}
smooth_table = {"modifier": holds(dna, "NodesModifierData", modifier_blocks["Smooth by Angle"][4], 0), "group": blocks_of("Smooth by Angle")}
DROP |= {"next", "prev"}

# Cycles keeps its settings as properties of the scene, its choices as numbers
scene.render.engine = "CYCLES"
cycles_table = {k: {e.identifier: e.value for e in scene.cycles.bl_rna.properties[k].enum_items} for k, r in RENDER["CyclesRenderSettings"].items() if r["t"] == "enum"}

new, node_table = short(new), short(node_table)
out = {"structs": structs, "version": bpy.app.version[0] * 100 + bpy.app.version[1], "new": new, "rna": rna, "nodes": node_table, "modifiers": modifier_table, "constraints": constraint_table, "sockets": socket_table, "cycles": cycles_table, "smooth": smooth_table}
with open(OUT, "w") as f:
    json.dump(out, f, separators=(",", ":"))
    f.write("\n")
with open(os.path.join(os.path.dirname(OUT), "..", "node-menus.json"), "w") as f:
    json.dump(node_menus, f, separators=(",", ":"))
    f.write("\n")
print("FAILED", failed)
print("dna.json", os.path.getsize(OUT))
