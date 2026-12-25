# The scale a primitive is given goes into its mesh, or nowhere for a flat one; what is hidden is not selected any more
import bpy

out = []


def new():
    bpy.ops.wm.read_factory_settings(use_empty=True)


for kind in ("plane", "circle", "grid", "cube", "uv_sphere", "ico_sphere", "cylinder", "cone"):
    for options in ({"scale": (1, 1.5, 0.5)}, {"scale": (2, 2, 2), "rotation": (0, 0, 0.5), "location": (1, 2, 3)}, {}):
        new()
        getattr(bpy.ops.mesh, f"primitive_{kind}_add")(**options)
        o = bpy.context.object
        size = [round(max(v.co[k] for v in o.data.vertices) - min(v.co[k] for v in o.data.vertices), 3) for k in range(3)]
        out.append(repr([kind, [round(x, 3) for x in (*o.scale, *o.rotation_euler, *o.location)], size]))

for how in ("hide_set", "hide_viewport", "collection"):
    new()
    context = bpy.context
    held = bpy.data.collections.new("Held")
    context.scene.collection.children.link(held)
    bpy.ops.mesh.primitive_cube_add(location=(3, 0, 0))
    shown = context.object
    bpy.ops.mesh.primitive_cube_add()
    o = context.object
    held.objects.link(o)
    context.scene.collection.objects.unlink(o)
    o.select_set(True)
    shown.select_set(True)
    context.view_layer.objects.active = o

    def hide(on):
        if how == "hide_set":
            o.hide_set(on)
        elif how == "hide_viewport":
            o.hide_viewport = on
        else:
            held.hide_viewport = on

    def state():
        return [o.select_get(), o.visible_get(), sorted(x.name for x in context.selected_objects), sorted(x.name for x in context.visible_objects)]

    hide(True)
    seen = [state()]
    o.select_set(True)
    seen.append(state())
    o.scale = shown.scale = (2, 2, 2)
    bpy.ops.object.transform_apply()
    seen.append([o.scale[0], shown.scale[0]])
    shown.hide_set(True)
    seen.append(sorted(bpy.ops.object.select_all(action="SELECT")))
    shown.hide_set(False)
    hide(False)
    seen.append(state())
    out.append(repr([how, seen]))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-144.glb", export_extras=True)
