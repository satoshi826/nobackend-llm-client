# Meshes made curves: paths that become pipes, borders that become frames, and what stays a mesh
import bpy, bmesh

bpy.ops.wm.read_factory_settings(use_empty=True)
M, O, D = bpy.ops.mesh, bpy.ops.object, bpy.data
out = []


def add(name, vs, es, fs, at):
    me = D.meshes.new(name)
    me.from_pydata(vs, es, fs)
    ob = D.objects.new(name, me)
    ob.location = at
    bpy.context.scene.collection.objects.link(ob)
    O.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    return ob


def describe(ob):
    if ob.type != "CURVE":
        return [ob.name, ob.type, len(ob.data.vertices)]
    cu = ob.data
    return [ob.name, cu.name, cu.dimensions, [[s.type, s.use_cyclic_u, [[round(c, 3) + 0.0 for c in p.co] for p in s.points]] for s in cu.splines]]


# A path with round corners, made a pipe and a mesh again
ob = add("Pipe", [(0, 0, 0), (2, 0, 0), (2, 2, 0), (2, 2, 2)], [(0, 1), (1, 2), (2, 3)], [], (0, 0, 0))
O.mode_set(mode="EDIT")
M.select_all(action="SELECT")
M.bevel(offset=0.4, segments=6, affect="VERTICES")
O.mode_set(mode="OBJECT")
O.convert(target="CURVE")
ob = bpy.context.object
out.append(repr(describe(ob)))
ob.data.bevel_depth = 0.1
ob.data.bevel_resolution = 3
ob.data.use_fill_caps = True
O.convert(target="MESH")
O.shade_smooth()

# A ring, a branching path, the border of a sheet with a hole, two paths at once, a path beside a face
shapes = [
    ("Branch", [(0, 0, 0), (1, 0, 0), (2, 0, 0), (1, 1, 0), (1, 2, 0), (1, 0, 1)], [(0, 1), (1, 2), (1, 3), (3, 4), (1, 5)], []),
    ("Two", [(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0), (2, 1, 0)], [(0, 1), (3, 2), (3, 4)], []),
    ("Sheet", [(x, y, 0) for y in range(4) for x in range(4)], [], [(y * 4 + x, y * 4 + x + 1, y * 4 + x + 5, y * 4 + x + 4) for y in range(3) for x in range(3) if (x, y) != (1, 1)]),
    ("Beside", [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (2, 1, 0)], [(2, 4)], [(0, 1, 2, 3)]),
]
for i, (name, vs, es, fs) in enumerate(shapes):
    ob = add(name, vs, es, fs, (4 + i * 4, 0, 0))
    out.append(repr(sorted(O.convert(target="CURVE"))))
    ob = bpy.context.object
    out.append(repr(describe(ob)))
    ob.data.bevel_depth = 0.05
M.primitive_circle_add(vertices=12, radius=1, location=(0, 5, 0))
O.convert(target="CURVE")
bpy.context.object.data.bevel_depth = 0.1
out.append(repr(describe(bpy.context.object)))

# Nothing in a closed mesh becomes a spline
M.primitive_cube_add(location=(4, 5, 0))
bpy.context.object.modifiers.new("Bevel", "BEVEL")
O.convert(target="CURVE")
ob = bpy.context.object
out.append(repr([describe(ob), [m.name for m in ob.modifiers], sorted(m.name for m in D.meshes), sorted(c.name for c in D.curves)]))

bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-204.glb", export_extras=True, export_apply=True)
