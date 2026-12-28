"""Writes src/lib/bpy/modifier-rna.json, constraint-rna.json, fmodifier-rna.json and texture-rna.json: the settings of each type, with Blender's defaults and limits.
Blender -b --factory-startup --python scripts/bpy-diff/settings-rna.py"""
import json
import os

import bpy

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "lib", "bpy")
MODIFIERS = """MIRROR ARRAY SOLIDIFY SUBSURF BEVEL BOOLEAN TRIANGULATE WELD DISPLACE SCREW SIMPLE_DEFORM WIREFRAME SMOOTH CAST EDGE_SPLIT WEIGHTED_NORMAL DECIMATE REMESH SKIN SHRINKWRAP
LATTICE CURVE ARMATURE MASK HOOK WARP WAVE LAPLACIANSMOOTH CORRECTIVE_SMOOTH DATA_TRANSFER NORMAL_EDIT UV_WARP BUILD VERTEX_WEIGHT_EDIT VERTEX_WEIGHT_MIX VERTEX_WEIGHT_PROXIMITY OCEAN MULTIRES SURFACE_DEFORM MESH_DEFORM""".split()
CONSTRAINTS = """IK COPY_LOCATION COPY_ROTATION COPY_SCALE COPY_TRANSFORMS LIMIT_LOCATION LIMIT_ROTATION LIMIT_SCALE DAMPED_TRACK TRACK_TO LOCKED_TRACK STRETCH_TO CHILD_OF
FOLLOW_PATH FLOOR LIMIT_DISTANCE MAINTAIN_VOLUME PIVOT SHRINKWRAP TRANSFORM CLAMP_TO SPLINE_IK ACTION ARMATURE""".split()
# Those of F-curves
CURVE_MODIFIERS = "CYCLES NOISE GENERATOR FNGENERATOR LIMITS STEPPED ENVELOPE SMOOTH".split()
TEXTURES = "BLEND CLOUDS DISTORTED_NOISE IMAGE MAGIC MARBLE MUSGRAVE NOISE STUCCI VORONOI WOOD".split()
# What a type has of its own under the name of one that all have
OWN = {("FModifierStepped", "frame_start"), ("FModifierStepped", "frame_end")}
KINDS = {"BOOLEAN": "bool", "INT": "int", "FLOAT": "float", "STRING": "str", "ENUM": "enum", "POINTER": "ptr"}
# What a bpy.types.Object can be pointed to by
IDS = {"Object", "Collection", "Texture", "Action", "Image"}


def settings(holder, base):
    out = {}
    for p in holder.bl_rna.properties:
        kind = KINDS.get(p.type)
        if not kind or p.is_readonly or (p.identifier in base and (holder.bl_rna.identifier, p.identifier) not in OWN):
            continue
        if kind == "ptr" and p.fixed_type.identifier not in IDS:
            continue
        # A path is one of the machine this runs on
        value = "" if p.subtype in ("FILE_PATH", "DIR_PATH") else getattr(holder, p.identifier)
        if getattr(p, "is_array", False):
            # A matrix is no setting of its own
            if len(p.array_dimensions) > 1 and p.array_dimensions[1]:
                continue
            value = list(value)
            if not value:
                continue
        made = {"t": kind, "d": sorted(value) if isinstance(value, set) else value}
        if kind == "enum":
            # One whose choices depend on something else lists none
            if p.enum_items:
                made["items"] = [i.identifier for i in p.enum_items]
            else:
                made["t"] = "str"
            if p.is_enum_flag:
                made["flag"] = True
        if kind in ("int", "float"):
            made.update(min=p.hard_min, max=p.hard_max)
        if kind == "ptr":
            made["fixed"] = p.fixed_type.identifier
        out[p.identifier] = made
    return out


mesh = bpy.data.objects.new("O", bpy.data.meshes.new("M"))
modifiers = bpy.types.Modifier.bl_rna.properties.keys()
constraints = bpy.types.Constraint.bl_rna.properties.keys()
mesh.keyframe_insert("location", index=0)
[curve] = mesh.animation_data.action.layers[0].strips[0].channelbags[0].fcurves
common = bpy.types.FModifier.bl_rna.properties.keys()
# What a texture is, not how it looks
of_texture = [*bpy.types.ID.bl_rna.properties.keys(), "type", "use_nodes", "use_preview_alpha"]
for name, types, made, base in (
    ("modifier", MODIFIERS, lambda t: mesh.modifiers.new(t, t), modifiers),
    ("constraint", CONSTRAINTS, mesh.constraints.new, constraints),
    ("fmodifier", CURVE_MODIFIERS, curve.modifiers.new, common),
    ("texture", TEXTURES, lambda t: bpy.data.textures.new(t, t), of_texture),
):
    path = os.path.join(OUT, f"{name}-rna.json")
    table = {t: settings(made(t), base) for t in types}
    old = {}
    if os.path.exists(path):
        with open(path) as f:
            old = json.load(f)
    print("CHANGED", [(t, k, old[t].get(k), table[t].get(k)) for t in old for k in {*old[t], *table[t]} if old[t].get(k) != table[t].get(k)])
    print("NEW", {t: [f"{k}:{v['t']}{len(v['d']) if isinstance(v['d'], list) else ''}" for k, v in table[t].items()] for t in types if t not in old})
    with open(path, "w") as f:
        json.dump(table, f, separators=(",", ":"))
        f.write("\n")
