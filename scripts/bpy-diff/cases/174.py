# Weld along edges, Simple Deform about an object, vertex weight modifiers, UV Warp, Build and Normal Edit
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)


def solid(name, x, y, verts, edges, faces):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, edges, faces)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = (x, y, 0)
    return o


def welded(o, **settings):
    m = o.modifiers.new("Weld", "WELD")
    m.mode = "CONNECTED"
    for k, v in settings.items():
        setattr(m, k, v)
    return o


# A strip with short edges in a row, so that the order of the edges shows
strip = [(x, 0, 0) for x in (0, 0.05, 0.1, 0.15, 1, 1.04, 2)] + [(x, 1, 0) for x in (0, 0.05, 0.1, 0.15, 1, 1.04, 2)]
quads = [(i, i + 1, i + 8, i + 7) for i in range(6)]
for i, threshold in enumerate((0.06, 0.12)):
    welded(solid("strip", i * 3, 0, strip, [], quads), merge_threshold=threshold)
# Two plates a little apart, with a wire across the gap: only edges are followed
plates = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (1.03, 0, 0), (2, 0, 0), (2, 1, 0), (1.03, 1, 0), (0.5, 0.02, 0)]
welded(solid("plates", 6, 0, plates, [(1, 4)], [(0, 1, 2, 3), (4, 5, 6, 7)]), merge_threshold=0.05)
welded(solid("loose-only", 9, 0, strip + [(2, 0.03, 0)], [(6, 14)], quads), merge_threshold=0.06, loose_edges=True)
o = solid("grouped", 12, 0, strip, [], quads)
g = o.vertex_groups.new(name="ends")
g.add([v.index for v in o.data.vertices if v.co.x < 0.5], 1.0, "REPLACE")
welded(o, merge_threshold=0.06, vertex_group="ends")

origin = bpy.data.objects.new("origin", None)
bpy.context.collection.objects.link(origin)
origin.location = (2, 6, 0.5)
origin.rotation_euler = (0.3, 0.2, 0.1)
origin.scale = (1, 2, 1)

for row, method in enumerate(("TWIST", "BEND", "TAPER", "STRETCH")):
    y = 4 + row * 4
    for i, settings in enumerate(({}, {"origin": origin}, {"lock_y": True}, {"origin": origin, "lock_z": True, "limits": (0.2, 0.7)})):
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, location=(i * 3, y, 0))
        o = bpy.context.object
        for v in o.data.vertices:
            v.co.x *= 0.5
        m = o.modifiers.new("Deform", "SIMPLE_DEFORM")
        m.deform_method = method
        m.deform_axis = "Z" if i % 2 else "X"
        m.factor = 0.6
        for k, v in settings.items():
            setattr(m, k, v)



# Vertex weights edited, mixed and set by nearness, each shown by how far Displace then moves the vertices
def weighted(x, y, kind, **settings):
    verts = [(i * 0.5, j * 0.5, 0) for j in range(3) for i in range(6)]
    faces = [(j * 6 + i, j * 6 + i + 1, j * 6 + i + 7, j * 6 + i + 6) for j in range(2) for i in range(5)]
    o = solid("weights", x, y, verts, [], faces)
    a = o.vertex_groups.new(name="a")
    b = o.vertex_groups.new(name="b")
    for v in range(len(verts)):
        if v % 5:
            a.add([v], (v % 7) / 8, "REPLACE")
        if v % 3:
            b.add([v], (v % 4) / 4, "REPLACE")
    m = o.modifiers.new("Weights", kind)
    for k, value in settings.items():
        setattr(m, k, value)
    d = o.modifiers.new("Displace", "DISPLACE")
    d.vertex_group = "a"
    d.mid_level = 0
    d.direction = "Z"
    return o


edits = (
    {"falloff_type": "SHARP"}, {"falloff_type": "ICON_SPHERECURVE", "invert_falloff": True}, {"falloff_type": "STEP", "mask_constant": 0.5},
    {"use_add": True, "default_weight": 0.6, "add_threshold": 0.3, "use_remove": True, "remove_threshold": 0.3, "falloff_type": "SMOOTH"},
    {"normalize": True, "mask_vertex_group": "b", "invert_mask_vertex_group": True},
)
for i, settings in enumerate(edits):
    weighted(i * 4, 20, "VERTEX_WEIGHT_EDIT", vertex_group="a", **settings)
mixes = (
    {"mix_set": "ALL", "mix_mode": "ADD", "default_weight_b": 0.2}, {"mix_set": "A", "mix_mode": "SUB"}, {"mix_set": "B", "mix_mode": "DIV", "default_weight_a": 0.3},
    {"mix_set": "OR", "mix_mode": "DIF", "invert_vertex_group_b": True, "mask_constant": 0.7}, {"mix_set": "AND", "mix_mode": "AVG", "normalize": True, "invert_vertex_group_a": True},
)
for i, settings in enumerate(mixes):
    weighted(i * 4, 23, "VERTEX_WEIGHT_MIX", vertex_group_a="a", vertex_group_b="b", **settings)
shape = solid("target", 1, 28, [(0, 0, 0), (1, 0, 0), (1, 1, 0.5), (0, 1, 0), (-1, -1, 0)], [(0, 4)], [(0, 1, 2, 3)])
shape.scale = (1, 2, 1)
for i, settings in enumerate((
    {"min_dist": 0, "max_dist": 3}, {"proximity_mode": "GEOMETRY", "proximity_geometry": {"VERTEX"}, "max_dist": 2}, {"proximity_mode": "GEOMETRY", "proximity_geometry": {"EDGE"}, "min_dist": 1, "max_dist": 0.2},
    {"proximity_mode": "GEOMETRY", "proximity_geometry": {"FACE"}, "normalize": True, "falloff_type": "ROOT"},
)):
    o = weighted(i * 4, 26, "VERTEX_WEIGHT_PROXIMITY", vertex_group="a", target=shape, **settings)
    o.scale = (1, 1.5, 1)



# UV Warp on the spot and by how one object lies seen from another
def marker(name, location, rotation, scale=(1, 1, 1)):
    o = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(o)
    o.location = location
    o.rotation_euler = rotation
    o.scale = scale
    return o


here = marker("from", (1, 2, 3), (0, 0, 0))
there = marker("to", (1.5, 2.25, 4), (0.4, 0.2, 0.3), (2, 3, 1))
for i, settings in enumerate((
    {"offset": (0.2, 0.3), "scale": (2, 3), "rotation": 0.5, "center": (0.1, 0.7)}, {"object_from": here, "object_to": there},
    {"object_from": here, "object_to": there, "axis_u": "Z", "axis_v": "Y", "offset": (0.1, 0)}, {"offset": (0.2, 0.3), "vertex_group": "g", "invert_vertex_group": True},
)):
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=3, y_subdivisions=2, location=(i * 3, 30, 0))
    o = bpy.context.object
    g = o.vertex_groups.new(name="g")
    g.add([0, 1, 2], 0.5, "REPLACE")
    g.add([3], 1.0, "REPLACE")
    m = o.modifiers.new("Warp", "UV_WARP")
    for k, value in settings.items():
        setattr(m, k, value)

# Build at frame 7: faces, edges or vertices as far as due
strip = [(x, y, 0) for y in (0, 1) for x in range(6)] + [(0, 3, 0), (1, 3, 0), (2, 3, 0)]
sides = [(i, i + 1, i + 7, i + 6) for i in range(5)]
bpy.context.scene.frame_set(7)
for i, settings in enumerate(({"frame_duration": 10}, {"frame_duration": 10, "use_reverse": True}, {"frame_start": 6.1, "frame_duration": 10}, {"frame_start": 4.9, "frame_duration": 14}, {"frame_start": 1, "frame_duration": 6})):
    o = solid("built", i * 7, 33, strip, [(12, 13), (13, 14)], sides)
    uv = o.data.uv_layers.new()
    for n, loop in enumerate(o.data.loops):
        uv.data[n].uv = (strip[loop.vertex_index][0] / 5, strip[loop.vertex_index][1])
    m = o.modifiers.new("Build", "BUILD")
    for k, value in settings.items():
        setattr(m, k, value)



# Normal Edit: normals looking out from a center or toward a target
aim = marker("aim", (1, 38, 5), (0.5, 0, 0), (3, 1, 2))
for i, settings in enumerate((
    {}, {"offset": (0, 0, -2)}, {"target": aim}, {"mode": "DIRECTIONAL", "target": aim}, {"mode": "DIRECTIONAL", "target": aim, "use_direction_parallel": True, "offset": (1, 0, 0)},
    {"offset": (0, 0, -2), "mix_factor": 0.5, "vertex_group": "g"}, {"offset": (0, 0, -2), "mix_limit": 0.1}, {"target": aim, "mix_mode": "ADD", "no_polynors_fix": True},
)):
    o = solid("shaded", i * 5, 38, [(0, 0, 0), (2, 0, 0), (2, 1, 0), (0, 1, 0), (3, 0, 1), (3, 1, 1)], [], [(0, 1, 2, 3), (1, 4, 5, 2)])
    for p in o.data.polygons:
        p.use_smooth = i % 3 != 2
    g = o.vertex_groups.new(name="g")
    g.add([1, 2], 0.5, "REPLACE")
    g.add([4], 1.0, "REPLACE")
    m = o.modifiers.new("Normals", "NORMAL_EDIT")
    for k, value in settings.items():
        setattr(m, k, value)

bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-174.glb", export_apply=True, export_extras=True)
