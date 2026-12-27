# bpy.ops.transform: on objects and on the vertices of edit mode, along each kind of axes
import bpy
import bmesh

bpy.ops.wm.read_factory_settings(use_empty=True)
T = bpy.ops.transform
out = []
made = 0


def edited(run, pick=None, mode="FACE", **kw):
    global made
    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.mesh.primitive_cylinder_add(vertices=5)
    obj = bpy.context.object
    obj.name = f"E{made}"
    obj.rotation_euler, obj.scale, obj.location = (0.3, 0.4, 0.5), (1, 2, 0.5), (1, 2, made * 4)
    bpy.context.view_layer.update()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_mode(type=mode)
    if pick:
        bpy.ops.mesh.select_all(action="DESELECT")
        bm = bmesh.from_edit_mesh(obj.data)
        for x in {"VERT": bm.verts, "FACE": bm.faces}[mode]:
            x.select_set(bool(pick(x)))
        bmesh.update_edit_mesh(obj.data)
    out.append(repr([made, sorted(run())]))
    bpy.ops.object.mode_set(mode="OBJECT")
    made += 1


top = lambda f: f.normal.z > 0.9
side = lambda f: f.normal.z > 0.9 or f.normal.y < 0
upper = lambda v: v.co.z > 0 and v.co.y > 0
near = {"use_proportional_edit": True, "proportional_size": 1.5}
for pick, mode in ((top, "FACE"), (side, "FACE"), (upper, "VERT")):
    edited(lambda: T.translate(value=(0.3, 0.2, 0.5)), pick, mode)
    edited(lambda: T.translate(value=(0.3, 0.2, 0.5), orient_type="LOCAL"), pick, mode)
    edited(lambda: T.resize(value=(1.5, 0.5, 2)), pick, mode)
    edited(lambda: T.resize(value=(1.5, 0.5, 2), orient_type="LOCAL", center_override=(1, 1, 1)), pick, mode)
    edited(lambda: T.rotate(value=0.6, orient_axis="X"), pick, mode)
    edited(lambda: T.rotate(value=0.6, orient_axis="Y", orient_type="LOCAL"), pick, mode)
    edited(lambda: T.mirror(constraint_axis=(True, False, True)), pick, mode)
    edited(lambda: T.shrink_fatten(value=0.3), pick, mode)
    edited(lambda: T.tosphere(value=0.7), pick, mode)
    edited(lambda: T.push_pull(value=0.3), pick, mode)
    for falloff in ("SMOOTH", "SPHERE", "ROOT", "INVERSE_SQUARE", "SHARP", "LINEAR", "CONSTANT"):
        edited(lambda: T.translate(value=(0, 0, 1), proportional_edit_falloff=falloff, **near), pick, mode)
edited(lambda: T.translate(value=(0, 0, 0.5), orient_type="NORMAL"), top)
edited(lambda: T.translate(value=(0, 0, 0.5)), lambda f: False)


def objects(label, run, chosen=(0, 1, 2), active=1):
    """A parent with a child, both selected or one of them, and another object beside them"""
    bpy.ops.object.select_all(action="DESELECT")
    own = []
    for i, turn in enumerate((0.0, 0.5, 1.1)):
        empty = bpy.data.objects.new(f"{label}{i}", None)
        bpy.context.collection.objects.link(empty)
        empty.location, empty.rotation_euler, empty.scale = (i * 2 - 20, i, label_number(label)), (turn, 0.2, turn / 2), (1, 1 + i / 2, 1)
        own.append(empty)
    own[2].parent = own[1]
    for i in chosen:
        own[i].select_set(True)
    bpy.context.view_layer.objects.active = own[active]
    bpy.context.view_layer.update()
    out.append(repr([label, sorted(run())]))


def label_number(label):
    return -5 * int(label[1:].strip("_"))


runs = [
    lambda: T.translate(value=(1, 2, 3)),
    lambda: T.translate(value=(1, 2, 3), orient_type="LOCAL"),
    lambda: T.resize(value=(2, 1, 3)),
    lambda: T.resize(value=(2, 1, 3), orient_type="LOCAL"),
    lambda: T.rotate(value=0.7),
    lambda: T.rotate(value=0.7, orient_axis="X", orient_type="LOCAL"),
    lambda: T.rotate(value=0.7, orient_axis="Y", center_override=(1, 1, 1)),
    lambda: T.mirror(constraint_axis=(True, False, False)),
    lambda: T.tosphere(value=0.5),
    lambda: T.push_pull(value=0.5),
]
for i, run in enumerate(runs):
    objects(f"O{i}_", run)
    objects(f"P{i}_", run, (2,), 2)
    objects(f"Q{i}_", run, (0,), 1)

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-154.glb", export_extras=True)
