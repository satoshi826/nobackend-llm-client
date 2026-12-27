# Modifiers on a curve's own points and on its surface
import os

import bpy

place = 0


def shown(ob):
    global place
    bpy.context.collection.objects.link(ob)
    ob.location = (place % 10 * 5, place // 10 * 5, 0)
    place += 1
    return ob


def curve(kind, name):
    c = bpy.data.curves.new(name, "FONT" if kind == "text" else "CURVE")
    c.resolution_u = 3
    if kind == "text":
        c.body, c.extrude = "Lo", 0.1
        if "INTER" in os.environ:
            c.font = bpy.data.fonts.load(os.environ["INTER"], check_existing=True)
        return shown(bpy.data.objects.new(name, c))
    c.dimensions = "2D" if kind == "flat" else "3D"
    if kind == "tube":
        c.bevel_depth, c.bevel_resolution = 0.12, 1
    if kind == "flat":
        c.fill_mode, c.extrude = "BOTH", 0.1
    if kind == "poly":
        s = c.splines.new("POLY")
        s.points.add(3)
        for i, p in enumerate(s.points):
            p.co = (i, i % 2, 0, 1)
        c.bevel_depth, c.bevel_resolution = 0.11, 0
    else:
        s = c.splines.new("BEZIER")
        s.bezier_points.add(2)
        s.use_cyclic_u = kind == "flat"
        for i, p in enumerate(s.bezier_points):
            y = i % 2 * 0.8
            p.co, p.handle_left, p.handle_right = (i, y, 0), (i - 0.3, y - 0.1, 0), (i + 0.3, y + 0.1, 0.1 * (kind != "flat"))
    return shown(bpy.data.objects.new(name, c))


def add(ob, kind, **settings):
    m = ob.modifiers.new(kind, kind)
    for k, v in settings.items():
        setattr(m, k, v)
    return m


def hook(ob, sp=False):
    e = shown(bpy.data.objects.new("Hook", None))
    bpy.context.view_layer.update()
    m = add(ob, "HOOK", object=e, use_apply_on_spline=sp)
    m.vertex_indices_set([1] if ob.name.startswith("poly") else [3, 4, 5])
    e.location.z += 1


def taper(ob, sp=False):
    add(ob, "SIMPLE_DEFORM", deform_method="TAPER", factor=0.8, deform_axis="X", use_apply_on_spline=sp)


def cast(ob, sp=False):
    add(ob, "CAST", factor=0.5, use_radius_as_size=False, size=1, use_apply_on_spline=sp)


def array(ob, sp=False):
    add(ob, "ARRAY", count=2)


def behind(ob):
    ob.modifiers.move(ob.modifiers.find("HOOK"), len(ob.modifiers) - 1)


def smooth(ob, sp=False):
    add(ob, "SMOOTH", use_apply_on_spline=sp)


# What works on the points of a curve and what on its surface, by the order and by use_apply_on_spline
STACKS = {
    "taper": lambda o: taper(o), "taper on spline": lambda o: taper(o, True), "taper, cast on spline": lambda o: (taper(o), cast(o, True)), "taper on spline, cast": lambda o: (taper(o, True), cast(o)),
    "hook": lambda o: hook(o), "hook on spline": lambda o: hook(o, True), "taper, hook": lambda o: (taper(o), hook(o)), "hook, taper": lambda o: (hook(o), taper(o)),
    "array, taper on spline": lambda o: (array(o), taper(o, True)), "array, hook": lambda o: (array(o), hook(o)), "taper, array, hook": lambda o: (taper(o), array(o), hook(o)),
    "array, taper on spline, hook": lambda o: (array(o), taper(o, True), hook(o)), "taper, array, cast on spline": lambda o: (taper(o), array(o), cast(o, True)),
    "array, hook behind": lambda o: (array(o), hook(o, True), behind(o)), "taper, array, hook behind": lambda o: (taper(o), array(o), hook(o), behind(o)),
    "smooth on spline": lambda o: smooth(o, True), "smooth, taper on spline": lambda o: (smooth(o), taper(o, True)), "smooth, hook": lambda o: (smooth(o), hook(o)),
    "taper on spline, smooth": lambda o: (taper(o, True), smooth(o)), "taper, smooth on spline": lambda o: (taper(o), smooth(o, True)), "taper, smooth, hook": lambda o: (taper(o), smooth(o), hook(o)),
}
for kind in ("bare", "tube", "poly", "text"):
    for name, make in STACKS.items():
        make(curve(kind, f"{kind} {name}"))
bpy.context.view_layer.update()
for ob in list(bpy.data.objects):
    if ob.type in ("CURVE", "FONT"):
        me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
        ob["points"] = [round(x, 3) + 0 for v in me.vertices for x in v.co]

# A new hook goes before what makes more points, on a mesh as well
bpy.ops.mesh.primitive_cube_add(size=1, location=(-5, 0, 0))
cube = bpy.context.object
for kind in ("CAST", "SUBSURF", "SOLIDIFY", "SMOOTH"):
    add(cube, kind)
hook(cube)
add(cube, "MULTIRES")
cube["order"] = " ".join(m.type for m in cube.modifiers)

# Made into meshes, and a modifier applied to a curve
made = curve("tube", "converted")
taper(made)
array(made)
applied = curve("tube", "applied")
taper(applied)
bpy.ops.object.select_all(action="DESELECT")
made.select_set(True)
bpy.context.view_layer.objects.active = made
bpy.ops.object.convert(target="MESH")
bpy.context.view_layer.objects.active = applied
bpy.ops.object.modifier_apply(modifier=applied.modifiers[0].name)
applied["said"] = [len(made.modifiers), len(applied.modifiers)]

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-312.glb", export_apply=True, export_extras=True)
