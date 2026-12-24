"""The material slots a Boolean leaves: a mesh without a slot counts as one with an empty slot, so that a material
appended after the Boolean goes to the slot after it and no face shows it"""
import bpy, os

bpy.ops.wm.read_factory_settings(use_empty=True)
red, blue, green = (bpy.data.materials.new(n) for n in ("Red", "Blue", "Green"))
out = []


def cube(name, x, slots, index=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, 0, 0))
    o = bpy.context.object
    o.name = name
    for m in slots:
        o.data.materials.append(m)
    for p in o.data.polygons:
        p.material_index = index
    return o


def slots(me):
    return [m and m.name for m in me.materials], sorted({p.material_index for p in me.polygons})


CASES = ([], [], 0), ([red], [], 0), ([], [blue], 0), ([red], [blue], 0), ([red, blue], [blue, red], 1), ([red], [green, blue], 1), ([None], [], 0), ([], [None], 0), ([None], [None], 0), ([red], [], 2), ([], [], 2), ([red], [blue, green], 2)
x = 0
for solver, mode in (("EXACT", "TRANSFER"), ("EXACT", "INDEX"), ("MANIFOLD", None)):
    for own, cutter, index in CASES:
        a = cube("Part", x, own)
        b = cube("Cutter", x + 0.3, cutter, index)
        b.location.y, b.location.z = 0.2, 0.1
        m = a.modifiers.new("Cut", "BOOLEAN")
        m.object, m.operation, m.solver = b, "DIFFERENCE", solver
        if mode:
            m.material_mode = mode
        bpy.context.view_layer.objects.active = a
        bpy.ops.object.modifier_apply(modifier="Cut")
        out.append([solver, mode, slots(a.data)])
        a.data.materials.append(green)
        out.append([slots(a.data), len(a.material_slots)])
        bpy.data.objects.remove(b, do_unlink=True)
        x += 2

bpy.context.scene["out"] = [str(o) for o in out]
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "93.glb", export_format="GLB", export_extras=True)
