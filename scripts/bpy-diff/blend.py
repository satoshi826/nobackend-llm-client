"""Blender's side of blend.test.ts. Run: Blender -b --factory-startup --python scripts/bpy-diff/blend.py -- make|open <file>...

make: runs each script and saves what it leaves as a .blend file beside it
open: opens each .blend file; writes beside it a .json, all of bpy.data and what the objects come to, and a .glb, with
the modifiers applied. Prints the file it is at, which a crash is then due to
"""
import contextlib
import io
import json
import math
import os
import sys

import bpy

KINDS = "objects meshes curves armatures lattices materials cameras lights worlds textures images node_groups collections scenes actions shape_keys texts".split()
SKIP = set(
    # Of the session, not the file
    """rna_type bl_rna is_evaluated session_uid original users library library_weak_reference override_library asset_data preview is_updated
    is_updated_data is_editmode is_missing is_embedded_data is_runtime_data is_library_indirect use_extra_user tag depsgraph name_full id_type
    id_root bindcode is_dirty is_saved is_modified is_in_memory filepath_from_user is_icon_visible system_properties bl_system_properties_get motion_path
    persistent_uid deep_hash"""
    # Said by mesh(), evaluated() and layers()
    """ vertices edges loops polygons loop_triangles loop_triangle_polygons corner_normals vertex_normals polygon_normals attributes color_attributes
    vertex_colors uv_layers skin_vertices vertex_creases edge_creases matrix_world bound_box dimensions animation_data view_layers"""
    # The same again
    """ children_recursive group sampled_points total_vert_sel total_edge_sel total_face_sel texture_space_location texture_space_size
    transform_orientation_slots uv_layer_clone uv_layer_stencil pixels packed_file packed_files frame_duration node links enum_definition"""
    # How it was last looked at
    """ view_center internal_links dimensions_cache select_control_point select_left_handle select_right_handle sort_index parented_sort_index""".split()
)
# What leads to another part of the same ID: told by its name
NAMED = set("parent child children bone Bone.collections BoneCollection.bones from_node to_node from_socket to_socket active active_bone active_layer active_strip active_panel active_shape_key relative_key reference_key".split())


def plain(v):
    if v is None or isinstance(v, (bool, int, str)):
        return v
    if isinstance(v, float):
        return round(v, 6) if math.isfinite(v) else str(v)
    if isinstance(v, (set, frozenset)):
        return sorted(v)
    if isinstance(v, bpy.types.ID) and not v.is_embedded_data:
        return f"{type(v).__name__}:{v.name}"
    if isinstance(v, bpy.types.bpy_struct):
        return struct(v)
    try:
        return [plain(x) for x in v]
    except TypeError:
        return f"?{type(v).__name__}"


def struct(o):
    out = {"": type(o).__name__}
    for p in o.bl_rna.properties:
        k = p.identifier
        if k in SKIP or k.startswith("bl_"):
            continue
        v = getattr(o, k)
        named = k in NAMED or f"{out['']}.{k}" in NAMED
        if named and p.type == "COLLECTION":
            out[k] = [x.name for x in v]
        elif named and p.type == "POINTER":
            out[k] = getattr(v, "name", None)
        else:
            out[k] = plain(v)
    return out


def block(o):
    out = struct(o)
    out["custom"] = {k: v.to_dict() if hasattr(v, "to_dict") else plain(v) for k, v in o.items()}
    out["custom ui"] = {k: plain_dict(o.id_properties_ui(k).as_dict()) for k, v in o.items() if isinstance(v, (int, float, str))}
    ad = getattr(o, "animation_data", None)
    if ad:
        out["animation"] = struct(ad)
    return out


def plain_dict(d):
    return {k: plain(v) for k, v in d.items()}


def mesh(m):
    out = {"vertices": len(m.vertices), "edges": len(m.edges), "faces": len(m.polygons), "corners": len(m.loops)}
    for a in m.attributes:
        # What is selected in the UV editor; the normals are said below as they come out
        if a.name.startswith(".uv_select"):
            continue
        field = "vector" if a.data_type in ("FLOAT_VECTOR", "FLOAT2") else "color" if a.data_type in ("FLOAT_COLOR", "BYTE_COLOR") else "value"
        values = [] if a.name == "custom_normal" or a.data_type == "STRING" else [plain(getattr(x, field)) for x in a.data]
        # Without an attribute all its values are 0
        if a.is_internal or a.name in ("sharp_face", "sharp_edge", "material_index"):
            if not any(values):
                continue
        out[f"attribute {a.name}"] = [a.domain, a.data_type, values]
    out["starts"] = [p.loop_start for p in m.polygons]
    out["normals"] = [plain(n.vector) for n in m.corner_normals]
    out["weights"] = [sorted([g.group, plain(g.weight)] for g in v.groups) for v in m.vertices]
    out["skin"] = [[plain(s.radius), s.use_root, s.use_loose] for layer in m.skin_vertices for s in layer.data]
    out["uv"] = [getattr(m.uv_layers.active, "name", None), [x.name for x in m.uv_layers if x.active_render]]
    out["color"] = [m.color_attributes.active_color_name, m.color_attributes.render_color_index]
    return out


def layers(scene):
    return [
        {"name": v.name, "use": v.use, "active": getattr(v.objects.active, "name", None), "collection": v.active_layer_collection.name, "objects": {o.name: [o.select_get(view_layer=v), o.hide_get(view_layer=v), o.visible_get(view_layer=v)] for o in v.objects}}
        for v in scene.view_layers
    ]


def evaluated(o, depsgraph):
    e = o.evaluated_get(depsgraph)
    out = {"world": plain(e.matrix_world)}
    if o.type in ("MESH", "CURVE", "FONT"):
        m = e.to_mesh()
        if m:
            # What a modifier adds is selected or not at random
            out["mesh"] = {k: v for k, v in mesh(m).items() if not k.startswith("attribute .select_")}
            out["materials"] = [getattr(s.material, "name", None) for s in e.material_slots]
        e.to_mesh_clear()
    if o.type == "ARMATURE":
        out["bones"] = {b.name: plain(b.matrix) for b in e.pose.bones}
    return out


def state():
    out = {}
    for kind in KINDS:
        for o in getattr(bpy.data, kind):
            if not o.users or kind == "images" and o.source == "VIEWER":
                continue
            of = out[f"{kind}:{o.user.name if kind == 'shape_keys' else o.name}"] = block(o)
            if kind == "meshes":
                of["mesh"] = mesh(o)
            if kind == "scenes":
                of["layers"] = layers(o)
    out["shown"] = [bpy.context.scene.name, bpy.context.view_layer.name]
    # When a file opens Blender may work an Array out before the curve it follows, by chance: once more, all are ready
    for o in bpy.data.objects:
        if o.modifiers:
            o.update_tag()
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for o in bpy.context.scene.objects:
        out[f"evaluated:{o.name}"] = evaluated(o, depsgraph)
    return out


def make(file, to):
    bpy.ops.wm.read_factory_settings(use_empty=False)
    with open(file) as f, contextlib.redirect_stdout(io.StringIO()):
        try:
            exec(compile(f.read(), file, "exec"), {"__name__": "__main__"})
        except Exception:
            # What it had made by then is saved
            pass
    bpy.ops.wm.save_as_mainfile(filepath=f"{to}.blend", compress=False, copy=True)


def open_(file, to):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.open_mainfile(filepath=file, load_ui=False)
    # validate() mends a mesh, and says whether it had to
    out = {"unsound meshes": [m.name for m in bpy.data.meshes if m.validate()], **state()}
    with open(f"{to}.json", "w") as f:
        json.dump(out, f)
    bpy.ops.export_scene.gltf(filepath=f"{to}.glb", export_apply=True)


what, *files = sys.argv[sys.argv.index("--") + 1 :]
for path in files:
    print("AT", path, flush=True)
    {"make": make, "open": open_}[what](path, os.path.splitext(path)[0])
