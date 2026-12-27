# Selects the walls inside a mesh: between rooms, of several faces, beside what is selected and hidden
import bpy, bmesh
M, O = bpy.ops.mesh, bpy.ops.object
out = []


def rooms(cells, parts=1):
    """Boxes side by side, each wall once"""
    walls, verts, faces = {}, {}, []
    for cell in cells:
        for axis in range(3):
            for side in (0, 1):
                at = list(cell)
                at[axis] += side
                walls[(axis, *at)] = None
    for axis, *at in walls:
        u, v = [a for a in range(3) if a != axis]
        for i in range(parts):
            for j in range(parts):
                face = []
                for a, b in ((0, 0), (1, 0), (1, 1), (0, 1)):
                    p = list(at)
                    p[u] += (i + a) / parts
                    p[v] += (j + b) / parts
                    face.append(verts.setdefault((p[0], p[1] * 1.3, p[2] * 0.8), len(verts)))
                faces.append(face)
    me = bpy.data.meshes.new("rooms")
    me.from_pydata(list(verts), [], faces)
    return me


for cells, parts in (([(0, 0, 0), (1, 0, 0)], 1), ([(0, 0, 0), (1, 0, 0)], 2), ([(0, 0, 0), (1, 0, 0), (2, 0, 0)], 1), ([(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0)], 1)):
    for mode in ("VERT", "EDGE", "FACE"):
        for selected, hidden in (((), ()), ((0,), (2,)), ((), (1,))):
            o = bpy.data.objects.new("rooms", rooms(cells, parts))
            bpy.context.collection.objects.link(o)
            bpy.context.view_layer.objects.active = o
            O.mode_set(mode="EDIT")
            M.select_mode(type=mode)
            M.select_all(action="DESELECT")
            bm = bmesh.from_edit_mesh(o.data)
            bm.faces.ensure_lookup_table()
            for i in hidden:
                bm.faces[i].hide_set(True)
            for i in selected:
                bm.faces[i].select_set(True)
            done = M.select_interior_faces()
            O.mode_set(mode="OBJECT")
            out.append([sorted(done), *[[x.index for x in s if x.select] for s in (o.data.vertices, o.data.edges, o.data.polygons)]])
            if not selected and not hidden:
                O.mode_set(mode="EDIT")
                M.delete(type="FACE")
                O.mode_set(mode="OBJECT")
                out.append(len(o.data.polygons))
            bpy.data.objects.remove(o)

M.primitive_cube_add()
bpy.context.scene["out"] = repr(out)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-211.glb", export_extras=True)
