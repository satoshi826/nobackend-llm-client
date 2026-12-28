# What modifier_add, mode_set and join say of the objects they do nothing for
import bpy
M, O = bpy.ops.mesh, bpy.ops.object
bpy.ops.wm.read_factory_settings(use_empty=True)
out = []


def said(f, **options):
    try:
        out.append(sorted(f(**options)))
    except Exception as e:
        out.append(f"{type(e).__name__}: {str(e).strip()}")


ADD = {
    "empty": O.empty_add,
    "camera": O.camera_add,
    "light": O.light_add,
    "text": O.text_add,
    "curve": bpy.ops.curve.primitive_bezier_curve_add,
    "ball": O.metaball_add,
    "lattice": lambda: O.add(type="LATTICE"),
    "rig": O.armature_add,
    "mesh": M.primitive_cube_add,
}
said(O.modifier_add, type="SUBSURF")
said(O.mode_set, mode="EDIT")
said(O.join)
made = {}
for x, (name, add) in enumerate(ADD.items()):
    add()
    made[name] = o = bpy.context.object
    o.name, o.location.x = name, 3 * x
    out.append(name)
    said(O.modifier_add)
    for kind in ("SUBSURF", "WIREFRAME", "ARMATURE", "NOPE"):
        if not (name == "lattice" and kind == "ARMATURE"):
            said(O.modifier_add, type=kind)
    out.append([m.type for m in o.modifiers])
    for mode in ("EDIT", "POSE", "OBJECT", "NOPE"):
        # Blender edits these too
        if not (mode == "EDIT" and name in ("text", "curve", "ball", "lattice")):
            said(O.mode_set, mode=mode)
            out.append(o.mode)
    O.mode_set(mode="OBJECT")
    said(O.join)
    o.hide_viewport = True
    said(O.modifier_add, type="SUBSURF")
    said(O.mode_set, mode="OBJECT")
    o.hide_viewport = False

M.primitive_cube_add(location=(0, 5, 0))
made["other"] = bpy.context.object
for active, *more in (
    ("mesh", "empty"),
    ("mesh", "curve"),
    ("empty", "mesh", "other"),
    ("curve", "mesh"),
    ("rig", "mesh"),
    ("mesh",),
    ("mesh", "other"),
):
    O.select_all(action="DESELECT")
    for name in more:
        made[name].select_set(True)
    bpy.context.view_layer.objects.active = made[active]
    said(O.join)
    made[active].select_set(True)
    if (active, *more) == ("mesh", "other"):
        O.mode_set(mode="EDIT")
        said(O.join)
        O.mode_set(mode="OBJECT")
    said(O.join)
    out.append(len(bpy.data.objects))
said(O.mode_set, mode=3)
said(O.mode_set, mode=None)
said(O.mode_set, toggle="yes")

# Its letters come from another font here
bpy.data.objects.remove(made["text"])
bpy.context.scene["out"] = repr(out)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-218.glb", export_extras=True)
