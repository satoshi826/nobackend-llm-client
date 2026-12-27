# Choosing and moving at random by a seed, loose edges extruded by what one selects, and edges cut into many parts
import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
count = 0


def begin(kind, mode, **kw):
    global count
    getattr(bpy.ops.mesh, "primitive_%s_add" % kind)(location=(count % 6 * 5, count // 6 * 5, 0), **kw)
    count += 1
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_mode(type=mode)


def end():
    bpy.ops.object.mode_set(mode="OBJECT")


for seed in (0, 7):
    for uniform, normal in ((0, 0), (0.4, 0.3), (1, 1)):
        begin("ico_sphere", "VERT", subdivisions=2, scale=(1, 2, 1))
        bpy.ops.transform.vertex_random(offset=0.2, uniform=uniform, normal=normal, seed=seed)
        end()
for mode in ("VERT", "EDGE", "FACE"):
    for ratio in (0.33, 0.7):
        begin("grid", mode, x_subdivisions=6, y_subdivisions=5)
        bpy.ops.mesh.select_all(action="DESELECT")
        bpy.ops.mesh.select_random(ratio=ratio, seed=3)
        bpy.ops.transform.translate(value=(0, 0, 0.5))
        end()
for mode in ("VERT", "EDGE"):
    for up in (1, -1):
        begin("circle", mode, vertices=7)
        for k in range(2):
            bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": (0.2, 0, up)})
            bpy.ops.transform.resize(value=(0.7, 0.7, 0.7))
        end()

# Which rings lie on 0.2 and 0.4 is up to the rounding
for cuts in (2, 5, 8, 11):
    begin("cylinder", "EDGE", vertices=6, radius=0.4, depth=1.2)
    bm = bmesh.from_edit_mesh(bpy.context.object.data)
    bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) > 0.5], cuts=cuts, use_grid_fill=True)
    for f in bm.faces:
        z = f.calc_center_median().z
        if len(f.verts) == 4 and (0.3 < z < 0.45 or abs(z) > 0.2):
            for v in f.verts:
                v.co.x *= 1.3
    bmesh.update_edit_mesh(bpy.context.object.data)
    end()

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-194.glb", export_format="GLB", export_yup=False)
