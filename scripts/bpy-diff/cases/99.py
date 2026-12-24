"""Shape keys that move: their keyframes, actions and slots, and the weights in each mode of the exporter"""
import bpy, json, os

D = bpy.data
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
S.frame_start, S.frame_end = 1, 12
out = []


def tried(label, f):
    try:
        r = f()
    except Exception as e:
        r = f"{type(e).__name__}: {str(e).strip()}"
    out.append([label, json.loads(json.dumps(r, default=str))])


def quad(name, count, at):
    me = D.meshes.new(name + "Me")
    me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)], [], [(0, 1, 2, 3)])
    o = D.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location.x = at
    o.shape_key_add(name="Basis")
    for i in range(count):
        o.shape_key_add(name=f"K{i}", from_mix=False).data[i].co.z += 1
    return o


def curves(action):
    return [[s.identifier, s.target_id_type, s.name_display, [[c.data_path, c.array_index, [[list(k.co), k.interpolation] for k in c.keyframe_points]] for c in action.layers[0].strips[0].channelbag(s).fcurves]] for s in action.slots]


def actions():
    return {a.name: curves(a) for a in D.actions}


# The key first, then the object: one action. The object first: one too
a = quad("A", 2, 0)
ka = a.data.shape_keys.key_blocks
for f, v in ((1, 0), (6, 1), (12, 0.25)):
    ka["K0"].value = v
    ka["K0"].keyframe_insert("value", frame=f)
a.keyframe_insert("location", frame=1)
a.location.z = 2
a.keyframe_insert("location", frame=8)
b = quad("B", 1, 3)
b.keyframe_insert("location", frame=2)
b.data.shape_keys.keyframe_insert('key_blocks["K0"].value', frame=2)
b.data.shape_keys.key_blocks["K0"].value = 0
b.data.shape_keys.key_blocks["K0"].keyframe_insert(data_path="value", frame=7)
b.data.shape_keys.animation_data.action.layers[0].strips[0].channelbags[1].fcurves[0].keyframe_points[0].interpolation = "CONSTANT"
# A mesh of two objects has one of its own
c = quad("C", 1, 6)
twin = D.objects.new("Twin", c.data)
bpy.context.collection.objects.link(twin)
twin.location.x = 9
c.keyframe_insert("location", frame=1)
kc = c.data.shape_keys.key_blocks["K0"]
kc.keyframe_insert("value", frame=1)
kc.value = 0.5
kc.keyframe_insert("value", frame=10)
# A muted key that moves, and one that does not
d = quad("D", 2, 12)
for f, v in ((3, 0), (9, 1)):
    for k in d.data.shape_keys.key_blocks[1:]:
        k.value = v
        k.keyframe_insert("value", frame=f)
d.data.shape_keys.key_blocks["K1"].mute = True
# One without keyframes
e = quad("E", 1, 15)
e.data.shape_keys.key_blocks["K0"].value = 0.5

tried("actions", actions)
tried("one action", lambda: [a.animation_data.action == a.data.shape_keys.animation_data.action, c.animation_data.action == c.data.shape_keys.animation_data.action])
tried("read at a frame", lambda: [[S.frame_set(f), round(ka["K0"].value, 4), round(kc.value, 4)] for f in (1, 4, 6, 9)])
tried("no such property", lambda: ka["K0"].keyframe_insert("nope", frame=1))
tried("no such key", lambda: a.data.shape_keys.keyframe_insert('key_blocks["No"].value', frame=1))
tried("renamed", lambda: [setattr(ka["K0"], "name", "Smile"), [x[0] for x in curves(D.actions["AMeAction"])[0][3]]])
tried("deleted", lambda: [ka["K1"].keyframe_insert("value", frame=5), ka["K1"].keyframe_delete("value", frame=5)])


def by_hand():
    action = D.actions.new("Hand")
    k = e.data.shape_keys
    k.animation_data_create()
    slot = action.slots.new("KEY", "Foo")
    k.animation_data.action = action
    first = k.animation_data.action_slot
    k.animation_data.action_slot = slot
    made = [slot.identifier, slot.target_id_type, first, len(k.animation_data.action_suitable_slots)]
    try:
        e.animation_data_create().action = action
        e.animation_data.action_slot = slot
    except Exception as x:
        made.append(str(x).strip())
    e.animation_data_clear()
    curve = action.fcurve_ensure_for_datablock(k, 'key_blocks["K0"].value')
    curve.keyframe_points.insert(1, 0)
    curve.keyframe_points.insert(5, 1)
    k.animation_data_clear()
    D.actions.remove(action)
    return made


tried("by hand", by_hand)
S.frame_set(1)
S["out"] = json.dumps(out)
to = os.environ.get("OUT", "/tmp/")
common = dict(export_format="GLB", export_extras=True)
bpy.ops.export_scene.gltf(filepath=to + "99.glb", **common)
bpy.ops.export_scene.gltf(filepath=to + "99-one.glb", export_animation_mode="ACTIVE_ACTIONS", export_force_sampling=True, **common)
bpy.ops.export_scene.gltf(filepath=to + "99-scene.glb", export_animation_mode="SCENE", **common)
bpy.ops.export_scene.gltf(filepath=to + "99-together.glb", export_animation_mode="SCENE", export_anim_scene_split_object=False, export_optimize_animation_size=False, export_frame_step=2, **common)
bpy.ops.export_scene.gltf(filepath=to + "99-none.glb", export_morph_animation=False, **common)
