# Refreshes src/lib/bpy/op-args.json from Blender: the argument names of each operator and bmesh op listed there
# (add a key with an empty list for a new one). Run: Blender -b --factory-startup --python scripts/bpy-diff/op-args.py
import json
import os
import re

import bmesh
import bpy

path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "lib", "bpy", "op-args.json")
data = json.load(open(path))
for op in data["ops"]:
    mod, name = op.split(".")
    rna = getattr(getattr(bpy.ops, mod), name).get_rna_type()
    data["ops"][op] = sorted(p.identifier for p in rna.properties if p.identifier != "rna_type")
for name in data["bmesh"]:
    sig = getattr(bmesh.ops, name).__doc__.split("(", 1)[1].split(")\n")[0]
    data["bmesh"][name] = sorted(set(re.findall(r"(\w+)=", sig)))
json.dump(data, open(path, "w"), separators=(",", ":"), sort_keys=True)
