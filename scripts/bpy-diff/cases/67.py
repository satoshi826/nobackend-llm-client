# The Subdivide operator of edit mode: a whole mesh and selected faces, with what is on the mesh and what is selected after
import json
import os

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def made(name, x, kind, faces=None, **kw):
    getattr(bpy.ops.mesh, f"primitive_{kind}_add")(location=(x, 0, 0), **kw)
    o = bpy.context.object
    o.name = name
    top = o.vertex_groups.new(name="Top")
    top.add([v.index for v in o.data.vertices if v.co.z > 0], 1, "REPLACE")
    bpy.ops.object.mode_set(mode="EDIT")
    if faces is not None:
        bpy.ops.mesh.select_all(action="DESELECT")
        bpy.ops.object.mode_set(mode="OBJECT")
        for i in faces:
            o.data.polygons[i].select = True
        bpy.ops.object.mode_set(mode="EDIT")
    return o


def done(o, **kw):
    o["result"] = str(bpy.ops.mesh.subdivide(**kw))
    bpy.ops.object.mode_set(mode="OBJECT")
    me = o.data
    o["counts"] = [len(me.vertices), len(me.edges), len(me.polygons)]
    o["selected"] = json.dumps([[e.index for e in elems if e.select] for elems in (me.vertices, me.edges, me.polygons)])
    o["weights"] = round(sum(g.weight for v in me.vertices for g in v.groups), 3)


done(made("Trunk", 0, "cylinder", vertices=10, radius=0.22, depth=2), number_cuts=4)
done(made("Once", 2, "cube", size=1))
done(made("Ico", 4, "ico_sphere", subdivisions=2, radius=0.5), number_cuts=2)
done(made("Side", 6, "cube", [0], size=1), number_cuts=2)
done(made("Corner", 8, "cube", [0, 1], size=1), number_cuts=3)
done(made("Cap", 10, "cylinder", [2], vertices=6, radius=0.5), number_cuts=2)
done(made("Nothing", 12, "cube", [], size=1), number_cuts=2)
o = made("Inner", 14, "grid", [4, 5], size=1, x_subdivisions=4, y_subdivisions=3)
done(o, number_cuts=1)
try:
    bpy.ops.mesh.subdivide()
except RuntimeError as e:
    o["object mode"] = str(e).strip()
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "67.glb", export_format="GLB", export_extras=True)
