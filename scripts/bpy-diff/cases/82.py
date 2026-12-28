# Bevels where more than three beveled edges meet, where edges between them stay, and where a beveled edge ends
import math
import os
import bmesh
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = []
at = 0


def put(name, bm=None, ob=None, **bevel):
    global at
    if bm:
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        ob = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(ob)
    ob.name = name
    if bevel:
        m = ob.modifiers.new("Bevel", "BEVEL")
        for k, v in bevel.items():
            setattr(m, k, v)
    ob.location = (at % 8 * 4, at // 8 * 4, 0)
    at += 1
    me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out.append([name, len(me.vertices), len(me.edges), len(me.polygons), sorted(len(p.vertices) for p in me.polygons)[-3:]])


# Every edge at a tip
for sides, segments in ((4, 1), (4, 2), (4, 3), (5, 4), (6, 5), (8, 3), (12, 2)):
    bpy.ops.mesh.primitive_cone_add(vertices=sides, radius1=1, depth=2)
    put("Cone %d %d" % (sides, segments), ob=bpy.context.object, width=0.06, segments=segments, limit_method="NONE")
for segments in (1, 3):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=1, calc_uvs=False)
    put("Gem %d" % segments, ob=bpy.context.object, width=0.1, segments=segments)


def some(make, choose, **bevel):
    bm = bmesh.new()
    make(bm)
    # Through a mesh, which orders the edges at each vertex
    me = bpy.data.meshes.new("Made")
    bm.to_mesh(me)
    bm.clear()
    bm.from_mesh(me)
    bm.normal_update()
    bmesh.ops.bevel(bm, geom=[e for e in bm.edges if choose(*(v.co for v in e.verts))], affect="EDGES", **bevel)
    return bm


def upright(a, b):
    return abs(a.z - b.z) > 0.5 and a.x > 0


def cube(bm):
    bmesh.ops.create_cube(bm, size=2, calc_uvs=True)


def split(bm):
    bmesh.ops.create_cube(bm, size=2, calc_uvs=True)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=1, use_grid_fill=True)


def star(bm):
    bmesh.ops.create_cone(bm, cap_ends=True, segments=7, radius1=1, radius2=0, depth=1.5, calc_uvs=True)


# Edges that end: at three edges, at four, at more
for segments in (1, 2, 3, 4):
    for profile in (0.5, 0):
        put("Cube %d %g" % (segments, profile), some(cube, upright, offset=0.3, segments=segments, profile=profile))
        put("Split %d %g" % (segments, profile), some(split, lambda a, b: a.x == b.x == 1 and a.y == b.y == 1 and max(a.z, b.z) == 1, offset=0.2, segments=segments, profile=profile))
        put("Tip %d %g" % (segments, profile), some(star, lambda a, b: abs(a.z - b.z) > 0.5 and min(a.x, b.x) < -0.85, offset=0.05, segments=segments, profile=profile))


# Edges between beveled ones that stay
def fan(*picked):
    def choose(a, b):
        low = min(a, b, key=lambda c: c.z)
        return abs(a.z - b.z) > 0.5 and round(math.degrees(math.atan2(low.x, low.y)) / 360 * 7) % 7 in picked
    return choose


for picked in ((0, 1, 2), (0, 2, 4), (0, 3), (0, 1, 2, 3), (0, 1), (1, 2, 4, 5)):
    for segments in (1, 2, 3):
        put("Fan %s %d" % ("".join(map(str, picked)), segments), some(star, fan(*picked), offset=0.05, segments=segments, profile=0.5))

# The modifier, whose borders slide along the edges that stay
for i, (width, segments, slide) in enumerate(((0.2, 1, True), (0.2, 3, True), (0.2, 2, False), (5, 2, True))):
    bm = bmesh.new()
    pts = [(0, 0), (2, 0), (2.3, 0.7), (1.2, 1.1), (1, 2), (-0.2, 1.8)]
    if width == 5:  # A corner inwards would fold the clamped border over itself, and the cut of that hangs on rounding
        pts = [(0, 0), (2, 0), (2.3, 0.7), (1.6, 1.7), (-0.2, 1.8)]
    face = bm.faces.new([bm.verts.new((x, y, 0)) for x, y in pts])
    made = bmesh.ops.extrude_face_region(bm, geom=[face])["geom"]
    for v in made:
        if isinstance(v, bmesh.types.BMVert):
            v.co = (v.co.x * 0.7 + 0.2, v.co.y * 0.8, 1)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    put("Slide %d" % i, bm, width=width, segments=segments, loop_slide=slide, angle_limit=math.radians(80))

bpy.context.scene["out"] = str(out)
bpy.ops.export_scene.gltf(filepath=os.environ.get("OUT", "/tmp/") + "82.glb", export_format="GLB", export_extras=True, export_apply=True)
