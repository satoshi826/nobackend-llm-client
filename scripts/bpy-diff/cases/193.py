# Keys on what is no object's place: materials and their nodes, groups of nodes, lights, cameras, worlds, curves,
# metaballs, lattices, modifiers, and the scene: their numbers over time as the heights of ribbons, and as the file has them
import bpy

bpy.ops.wm.read_factory_settings()
scene = bpy.context.scene
cube, light, camera = (bpy.data.objects[n] for n in ("Cube", "Light", "Camera"))
material, world = cube.active_material, scene.world
nodes = material.node_tree.nodes
bsdf = nodes["Principled BSDF"]
followed = []


def key(of, path, *rows, index=-1):
    """Values at the frames 1, 11, 21 …"""
    for i, value in enumerate(rows):
        if index < 0:
            setattr(of, path, value)
        else:
            getattr(of, path)[index] = value
        of.keyframe_insert(path, index=index, frame=1 + 10 * i)
    followed.append((f"{len(followed)} {path}", of, path))


key(bsdf.inputs["Base Color"], "default_value", (0.8, 0.1, 0.1, 1), (0.1, 0.8, 0.3, 1), (0.2, 0.2, 0.9, 1))
key(bsdf.inputs["Roughness"], "default_value", 0.1, 0.9)
key(bsdf.inputs["Emission Strength"], "default_value", 0, 2)
bsdf.inputs["Emission Color"].default_value = (1, 0.5, 0.2, 1)
key(material, "diffuse_color", (1, 0, 0, 1), (0, 1, 0, 1))
key(material, "use_backface_culling", True, False)
ramp = nodes.new("ShaderNodeValToRGB")
ramp.name = 'A "ramp"'
key(ramp.color_ramp.elements[0], "position", 0.1, 0.6)
key(ramp.color_ramp.elements[1], "color", (1, 1, 1, 1), (0, 0.5, 1, 1))
mapping = nodes.new("ShaderNodeMapping")
key(mapping.inputs["Location"], "default_value", 0, 3, index=1)
value = nodes.new("ShaderNodeValue")
key(value.outputs[0], "default_value", -1, 5, 2)
mix = nodes.new("ShaderNodeMix")
key(mix, "clamp_factor", True, False, True)
group = bpy.data.node_groups.new("Group", "ShaderNodeTree")
math = group.nodes.new("ShaderNodeMath")
key(math.inputs[0], "default_value", 1, 2)
shown = nodes.new("ShaderNodeGroup")
shown.node_tree = group

key(light.data, "energy", 1000, 50, 400)
key(light.data, "color", (1, 1, 1), (1, 0.2, 0))
key(camera.data, "lens", 35, 85)
key(camera.data, "shift_x", 0, 0.5)
key(world, "color", (0, 0, 0), (1, 0.5, 0.25))
key(world.node_tree.nodes["Background"].inputs["Strength"], "default_value", 1, 0)

bevel = cube.modifiers.new("Round", "BEVEL")
key(bevel, "width", 0.1, 0.5)
key(bevel, "segments", 1, 7)
key(bevel, "show_viewport", True, False, True)
array = cube.modifiers.new("Row", "ARRAY")
key(array, "count", 1, 5)
key(array, "relative_offset_displace", 1, 2, index=0)
turn = cube.constraints.new("LIMIT_ROTATION")
key(turn, "max_x", 0, 1)
key(turn, "use_limit_x", False, True)

line = bpy.data.objects.new("Line", bpy.data.curves.new("Line", "CURVE"))
line.data.dimensions = "3D"
line.data.splines.new("BEZIER").bezier_points.add(1)
key(line.data, "bevel_depth", 0.1, 0.4)
key(line.data, "bevel_factor_end", 1, 0.2)
key(line.data.splines[0].bezier_points[1], "co", (1, 0, 0), (2, 3, 1))
key(line.data.splines[0].bezier_points[0], "tilt", 0, 1)
balls = bpy.data.objects.new("Balls", bpy.data.metaballs.new("Balls"))
key(balls.data, "threshold", 0.6, 0.1)
balls.data.elements.new().co = (1, 0, 0)
key(balls.data.elements[0], "radius", 2, 4)
cage = bpy.data.objects.new("Cage", bpy.data.lattices.new("Cage"))
key(cage.data.points[3], "co_deform", (0, 0, 0), (1, 2, 3))
for o in (line, balls, cage):
    scene.collection.objects.link(o)
noise = bpy.data.textures.new("Noise", "CLOUDS")
key(noise, "noise_scale", 0.25, 2)
waves = cube.modifiers.new("Waves", "DISPLACE")
waves.texture, waves.strength = noise, 0
cube["heat"], cube["row"] = 1.0, [1.0, 2.0]
for i, v in enumerate((1.0, 8.0)):
    cube["heat"] = v
    cube.keyframe_insert('["heat"]', frame=1 + 10 * i)
    cube["row"] = [v, -v]
    cube.keyframe_insert('["row"]', index=1, frame=1 + 10 * i)

frames = [f * 0.7 - 1 for f in range(40)]
rows = {name: [] for name, _, _ in followed}
rows["heat"] = []
for f in frames:
    scene.frame_set(int(f // 1), subframe=f % 1)
    for name, of, path in followed:
        v = getattr(of, path)
        rows[name].append(list(v) if hasattr(v, "__len__") else [v])
    rows["heat"].append([cube["heat"], *cube["row"]])
for name, values in rows.items():
    for k in range(len(values[0])):
        me = bpy.data.meshes.new(f"{name} {k}")
        me.from_pydata([(f * 0.1, v[k], z) for f, v in zip(frames, values) for z in (0, 1)], [], [(i, i + 1, i + 3, i + 2) for i in range(0, len(values) * 2 - 2, 2)])
        scene.collection.objects.link(bpy.data.objects.new(me.name, me))
said = sorted((a.name, s.identifier, f.data_path, f.array_index, [(k.co.x, k.interpolation) for k in f.keyframe_points]) for a in bpy.data.actions for s in a.slots for f in a.layers[0].strips[0].channelbag(s).fcurves)
for i, line in enumerate(said):
    empty = bpy.data.objects.new(f"Said {i}", None)
    empty["said"] = repr(line)
    scene.collection.objects.link(empty)
scene.frame_set(8)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-193.glb", export_apply=True, export_cameras=True, export_lights=True, export_extras=True, export_current_frame=True)
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-193-start.glb", export_apply=True, export_cameras=True, export_lights=True)
