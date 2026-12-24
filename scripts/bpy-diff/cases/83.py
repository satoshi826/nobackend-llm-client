# Booleans of meshes with parts that are inside out: solid all the same, but nothing is cut where the cutter is
import os

import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
at = 0
out = []


def box(x0, x1, flip, y0=-0.5, y1=0.5, z0=0.5, z1=2):
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    return v, [q[::-1] for q in f] if flip else f


def obj(name, parts):
    vs, fs = [], []
    for v, f in parts:
        fs += [tuple(i + len(vs) for i in q) for q in f]
        vs += v
    me = bpy.data.meshes.new(name)
    me.from_pydata(vs, [], fs)
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    return ob


def t(name, a, b):
    global at
    for op in ("DIFFERENCE", "UNION", "INTERSECT"):
        ob, cutter = obj("%s %s" % (name, op), a), obj("Cutter", b)
        ob.location = cutter.location = (at % 3 * 12, at // 3 * 4, 0)
        at += 1
        m = ob.modifiers.new("Boolean", "BOOLEAN")
        m.object, m.operation, m.solver = cutter, op, "EXACT"
        me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        ob.modifiers.clear()
        ob.data = me
        bm = bmesh.new()
        bm.from_mesh(me)
        out.append([ob.name, round(bm.calc_volume(signed=True), 4)])
        bpy.data.objects.remove(cutter)
        # Where nothing is cut, Blender leaves the cutter's outline on the faces: the volume says enough
        if op == "DIFFERENCE" and any(f[0] != (0, 1, 3, 2) for _, f in b) or name == "hollow" and op == "INTERSECT":
            bpy.data.objects.remove(ob)


base = box(-4, 4, False, -1, 1, -1, 1)
inv = box(-4, 4, True, -1, 1, -1, 1)
t("one ok", [base], [box(0, 1, False)])
t("one inside out", [base], [box(0, 1, True)])
t("two, one inside out", [base], [box(0, 1, False), box(2, 3, True)])
t("two inside out", [base], [box(0, 1, True), box(2, 3, True)])
t("three, one inside out", [base], [box(-3, -2, False), box(0, 1, False), box(2, 3, True)])
t("three, small inside out first", [base], [box(-3, -2.8, True), box(0, 1, False), box(2, 3, False)])
t("base inside out", [inv], [box(0, 1, False)])
t("both inside out", [inv], [box(0, 1, True)])
t("base inside out, two", [inv], [box(0, 1, False), box(2, 3, True)])
t("base of two, one inside out", [base, box(6, 7, True)], [box(0, 1, False)])
t("base of two cut", [box(-4, -1, False, -1, 1, -1, 1), box(1, 4, True, -1, 1, -1, 1)], [box(-2, 2, False)])
t("hollow", [base], [box(-3, 3, False), box(-2, 2, True, -0.3, 0.3, 0.7, 1.8)])

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "83.glb", export_format="GLB", export_extras=True)
