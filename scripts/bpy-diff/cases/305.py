# Drivers by expressions and by properties: arithmetic, what fails, the ways to bring variables together, one that looks at
# another, over keys, through keys and modifiers of its own, on whole numbers and switches, and what Python says of them
import bpy

bpy.ops.wm.read_factory_settings()
scene = bpy.context.scene
cube, light, camera = (bpy.data.objects[n] for n in ("Cube", "Light", "Camera"))
said = []


def new(name, data=None, **places):
    o = bpy.data.objects.new(name, data)
    scene.collection.objects.link(o)
    for k, v in places.items():
        setattr(o, k, v)
    return o


def drive(of, path, expression="v", *looks, index=0, kind="SCRIPTED", **settings):
    """looks: the ID and the path each variable reads"""
    curve = of.driver_add(path, index)
    curve.driver.type, curve.driver.expression = kind, expression
    for name, (o, at) in zip("vwxyz", looks):
        v = curve.driver.variables.new()
        v.name = name
        t = v.targets[0]
        if o is not None:
            if o.id_type != "OBJECT":
                t.id_type = o.id_type
            t.id = o
        t.data_path = at
        for k, x in settings.items():
            setattr(t, k, x)
    return curve


def tried(f):
    try:
        x = f()
        said.append(repr(x) if isinstance(x, (str, bool, int, float, tuple, list, type(None))) else type(x).__name__)
    except Exception as e:
        said.append(f"{type(e).__name__}: {e}")


a = new("A", location=(1, 2, 3))
a["turn"], a["row"] = 0.75, [1.5, 2.5]
two = ((a, "location[1]"), (a, "location.z"))
for text in """v
v * w
v+w-1
v/w
-v**w
2**-v
v%w
-v%w
v//w
-7//w
-v
not v
not v == 3
v if w>2 else 7
v if w>5 else 7 if v else 8
v and w
v or w
0 or w
v<w<4
v<w>4
v==2
v!=2
sin(v)
cos(v)
tan(v)
asin(.5)
acos(.5)
atan(v)
atan2(v,w)
sqrt(v)
exp(v)
log(v)
log(v,w)
pow(v,w)
fmod(-7,w)
abs(-v)
min(v,w)
max(v,w,9)
int(2.7)
round(2.5)
round(-2.5)
floor(-2.7)
ceil(2.2)
trunc(-2.7)
degrees(v)
radians(v)
clamp(v)
clamp(v,0,1.5)
lerp(v,w,.5)
smoothstep(0,4,v)
pi
e
True
frame
frame/24
1/0
sqrt(-1)
len([1,2])
sum([v,w])
sin(v)*2 if True else 0
1e3
.5
0x10
cbrt(8)
hypot(3,4)
fabs(-3)
(v,w)[1]
[v,w,5][-1]
float(True)
2 if v else 3
log(0)
exp(1000)
max(1)
(v + w) * (v - w)""".splitlines():
    drive(new(f"x {text}", location=(5, 0, 0)), "location", text, *two)

for path in ("rotation_euler.y", "scale[0]", '["turn"]', '["row"][1]', "nope", "location", "location[7]", "hide_render"):
    drive(new(f"p {path}", location=(5, 0, 0)), "location", "v + 1", (a, path))
drive(new("fallback"), "location", "v + 1", (a, "nope"), use_fallback_value=True, fallback_value=3)
drive(new("no id"), "location", "v + 1", (None, "location.x"))
rough = cube.active_material.node_tree.nodes["Principled BSDF"].inputs["Roughness"]
rough.default_value = 0.3
drive(new("from a material"), "location", "v", (cube.active_material, "metallic"))
drive(new("from its nodes"), "location", "v", (cube.active_material.node_tree, 'nodes["Principled BSDF"].inputs["Roughness"].default_value'))
drive(new("from a light"), "location", "v", (light.data, "energy"))
drive(new("from a scene"), "location", "v", (scene, "frame_current"))
drive(new("from the active scene"), "location", "v", (a, "")).driver.variables[0].type = "CONTEXT_PROP"
bpy.data.objects["from the active scene"].animation_data.drivers[0].driver.variables[0].targets[0].data_path = "frame_end"
for kind in ("AVERAGE", "SUM", "MIN", "MAX"):
    for n in (0, 1, 3):
        drive(new(f"{kind} {n}", location=(5, 0, 0)), "location", "", *[(a, f"location[{i}]") for i in range(n)], kind=kind)
    drive(new(f"{kind} bad", location=(5, 0, 0)), "location", "", (a, "location[1]"), (a, "nope"), kind=kind)

# One after the other, the last first
chain = [new(f"chain {i}") for i in range(6)]
for i in range(5):
    drive(chain[i], "location", "v + 1", (chain[i + 1], "location.x"))
chain[5].location.x = 10

# Over keys, and by keys and modifiers of its own
o = new("over keys")
for f, x in ((1, 1), (20, 3)):
    o.location = (x, x, x)
    o.keyframe_insert("location", frame=f)
drive(o, "location", "frame * 2", index=1)
drive(o, "location", "frame * 2", index=2).mute = True
for name, change in {
    "keys": lambda c: (c.keyframe_points.insert(0, 1), c.keyframe_points.insert(10, 6)),
    "level": lambda c: setattr(c, "extrapolation", "CONSTANT"),
    "steps": lambda c: [setattr(k, "interpolation", "CONSTANT") for k in c.keyframe_points],
    "generator": lambda c: (c.keyframe_points.clear(), setattr(c.modifiers.new("GENERATOR"), "coefficients", (1, 3))),
}.items():
    change(drive(new(f"curve {name}"), "location", "frame"))

# Whole numbers, switches, shape keys, materials, lights, cameras, constraints, bones
m = cube.modifiers.new("Row", "ARRAY")
drive(m, "count", "frame / 6", index=-1)
bevel = cube.modifiers.new("Round", "BEVEL")
drive(bevel, "show_viewport", "frame / 10", index=-1)
drive(bevel, "width", "v / 10", (a, "location.x"), index=-1)
drive(rough, "default_value", "frame / 40", index=-1)
drive(cube.active_material, "metallic", "v", (a, '["turn"]'), index=-1)
drive(light.data, "energy", "100 * v", (a, '["turn"]'), index=-1)
drive(camera.data, "lens", "v", (light.data, "energy"), index=-1)
c = new("held")
limit = c.constraints.new("LIMIT_LOCATION")
limit.use_min_x = True
drive(limit, "min_x", "frame", index=-1)
me = bpy.data.meshes.new("Keyed")
me.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0)], [], [(0, 1, 2)])
k = new("Keyed", me)
k.shape_key_add(name="Basis")
up = k.shape_key_add(name="Up")
for p in up.data:
    p.co.z += 1
drive(up, "value", "frame / 20", index=-1)
drive(new("from a shape key"), "location", "v", (me.shape_keys, 'key_blocks["Up"].value'))
drive(a, '["turn"]', "frame / 8", index=-1)

# What Python says
q = new("Said")
tried(lambda: [[x.co[:] for x in q.driver_add("location", 0).keyframe_points], q.animation_data.drivers[0].extrapolation, q.animation_data.drivers[0].driver.expression, q.animation_data.drivers[0].driver.type])
tried(lambda: [q.driver_add("location", 1) == q.animation_data.drivers[1], q.driver_add("location", 1) == q.driver_add("location", 1), len(q.animation_data.drivers)])
tried(lambda: [x.array_index for x in q.driver_add("scale")])
tried(lambda: [q.driver_remove("scale", 0), q.driver_remove("scale"), q.driver_remove("scale"), len(q.animation_data.drivers)])
for name, args in (("driver_add", ("nope",)), ("driver_add", ("name",)), ("driver_add", ("location", 5)), ("driver_add", ("location[0]",)), ("driver_add", ("dimensions",)), ("driver_remove", ("nope",))):
    tried(lambda: getattr(q, name)(*args))
d = q.animation_data.drivers
f = d[0]
v = f.driver.variables.new()
tried(lambda: [v.name, v.type, v.is_name_valid, len(v.targets), v.targets[0].id_type, v.targets[0].data_path, f.driver.variables.new().name, f.driver.variables.new().name])
v.type = "LOC_DIFF"
tried(lambda: [len(v.targets), v.targets[1].transform_type, v.targets[1].transform_space, v.targets[1].rotation_mode, v.targets[1].id is None])
v.name = "var_001"
tried(lambda: [x.name for x in f.driver.variables])
v.name = "a b"
tried(lambda: [v.name, v.is_name_valid])
v.type = "SINGLE_PROP"
v.targets[0].id_type = "SCENE"
tried(lambda: setattr(v.targets[0], "id", a))
v.targets[0].id = scene
v.targets[0].id_type = "OBJECT"
tried(lambda: v.targets[0].id)
f.driver.variables.remove(v)
tried(lambda: len(f.driver.variables))
other = d.from_existing(src_driver=f)
tried(lambda: [other.data_path, other.array_index, [x.name for x in other.driver.variables]])
tried(lambda: [d.find("location", index=1) == d[1], d.find("rotation_euler") is None])
made = d.new("rotation_euler", index=1)
tried(lambda: [made.data_path, made.array_index, len(made.keyframe_points)])
tried(lambda: d.new("rotation_euler", index=1) and None)
d.remove(made)
tried(lambda: [len(d)])
q["said"] = said

out = []
for f in (1, 7, 13, 22):
    scene.frame_set(f)
    out.append([f, m.count, bevel.show_viewport, round(bevel.width, 4), round(rough.default_value, 4), round(cube.active_material.metallic, 4), round(light.data.energy, 3), round(camera.data.lens, 3), round(limit.min_x, 3), round(up.value, 4), round(a["turn"], 4), [round(x, 4) for x in o.location]])
q["over time"] = repr(out)
scene.frame_set(13)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-305.glb", export_apply=False, export_cameras=True, export_lights=True, export_extras=True, export_current_frame=True)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-305-scene.glb", export_animation_mode="SCENE")
