"""Writes src/lib/bpy/render-rna.json: the settings of Cycles and of baking, with Blender's defaults and limits.
Blender -b --factory-startup --python scripts/bpy-diff/render-rna.py -- src/lib/bpy/render-rna.json"""
import json
import sys

import bpy

KINDS = {"BOOLEAN": "bool", "INT": "int", "FLOAT": "float", "STRING": "str", "ENUM": "enum"}


def settings(holder):
    out = {}
    for p in holder.bl_rna.properties:
        kind = KINDS.get(p.type)
        if not kind or p.is_readonly or p.identifier == "name" or getattr(p, "is_array", False):
            continue
        value = getattr(holder, p.identifier)
        made = {"t": kind, "d": sorted(value) if isinstance(value, set) else value}
        if kind == "enum":
            # What a machine has (its denoisers) is not listed: any text is taken
            if p.enum_items:
                made["items"] = [i.identifier for i in p.enum_items]
            else:
                made["t"] = "str"
            if p.is_enum_flag:
                made["flag"] = True
        if kind in ("int", "float"):
            made.update(min=p.hard_min, max=p.hard_max)
        out[p.identifier] = made
    return out


scene = bpy.context.scene
scene.render.engine = "CYCLES"
with open(sys.argv[-1], "w") as f:
    json.dump({"CyclesRenderSettings": settings(scene.cycles), "BakeSettings": settings(scene.render.bake)}, f, separators=(",", ":"))
    f.write("\n")
