# NLA tracks a script makes: strips after one another and over each other, offset, slower and repeated, tracks that are
# muted or play alone, and the animations of the file by action, by track and by scene
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_end = 70

def new(name, x):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, 0, 0))
    o = bpy.context.object
    o.name = name
    o.animation_data_create()
    return o

def action(o, name, *keys, path="location"):
    a = bpy.data.actions.new(name)
    o.animation_data.action = a
    for frame, value in keys:
        setattr(o, path, value)
        o.keyframe_insert(path, frame=frame)
    return a

def push(o, a, start, track):
    t = o.animation_data.nla_tracks.new()
    t.name = track
    return t, t.strips.new(a.name, start, a)

one, two, three, four = (new(n, x) for n, x in (("One", 0), ("Two", 3), ("Three", 6), ("Four", 9)))
for o in (one, two):
    x = o.location.x
    walk = action(o, o.name + "Walk", (1, (x, 0, 0)), (11, (x, 5, 0)))
    turn = action(o, o.name + "Turn", (1, (0, 0, 0)), (21, (0, 0, 2)), path="rotation_euler")
    push(o, walk, 1, "Walk")
    push(o, turn, 30, "Turn")
    o.animation_data.action = None
up = action(three, "Up", (1, (6, 0, 0)), (11, (6, 0, 2)))
grow = action(three, "Grow", (1, (2, 2, 2)), (6, (3, 1, 1)), path="scale")
track, first = push(three, up, 5, "Both")
second = track.strips.new("Then", 20, grow)
second.extrapolation = "NOTHING"
over, slow = push(three, up, 8, "Over")
slow.scale, slow.repeat, slow.extrapolation = 2, 2, "HOLD_FORWARD"
three.animation_data.action = None
fall = action(four, "Fall", (1, (9, 0, 4)), (15, (9, 0, 0)))
muted, _ = push(four, action(four, "Hop", (3, (9, 0, 0)), (9, (9, 0, 1)), (15, (9, 0, 0))), 1, "Muted")
muted.mute = True
four.animation_data.action = fall

r = lambda v: [round(x, 3) + 0.0 for x in v]
def show():
    for f in (0, 1, 4, 6, 12, 16, 22, 27, 40, 48, 60):
        scene.frame_set(f)
        print(f, [(o.name, r(o.location), r(o.rotation_euler), r(o.scale)) for o in (one, two, three, four)])
show()
over.is_solo = True
print([(t.name, t.is_solo) for t in three.animation_data.nla_tracks], [(s.name, s.frame_start, s.frame_end, s.action_frame_start, s.action_frame_end) for t in three.animation_data.nla_tracks for s in t.strips])
show()
over.is_solo = False
scene.frame_set(1)
bpy.ops.export_scene.gltf(filepath="/tmp/nla_actions.gltf", export_format="GLTF_SEPARATE")
bpy.ops.export_scene.gltf(filepath="/tmp/nla_tracks.gltf", export_format="GLTF_SEPARATE", export_animation_mode="NLA_TRACKS")
bpy.ops.export_scene.gltf(filepath="/tmp/nla_merged.gltf", export_format="GLTF_SEPARATE", export_merge_animation="NLA_TRACK")
bpy.ops.export_scene.gltf(filepath="/tmp/nla_scene.gltf", export_format="GLTF_SEPARATE", export_animation_mode="SCENE")
