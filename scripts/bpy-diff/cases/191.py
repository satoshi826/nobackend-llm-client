# F-curves whose keys ease in every way, have handles of every kind and go on straight, and their modifiers: the values
# at many frames, as the height of a ribbon for each
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
action = bpy.data.actions.new("Moves")
slot = action.slots.new("OBJECT", "Of")
bag = action.layers.new("Layer").strips.new(type="KEYFRAME").channelbag(slot, ensure=True)
KEYS = [(1, 0), (11, 2), (17, -1), (30, 4), (44, 3.5)]


def curve(name, keys=KEYS, kind="BEZIER"):
    fc = bag.fcurves.new(f'["{name}"]')
    for frame, value in keys:
        fc.keyframe_points.insert(frame, value).interpolation = kind
    fc.update()
    return name, fc


def show(made, frames=None):
    name, fc = made
    me = bpy.data.meshes.new(name)
    at = [f * 0.75 - 12 for f in range(100)] if frames is None else frames
    me.from_pydata([(f * 0.1, fc.evaluate(f), z) for f in at for z in (0, 1)], [], [(i, i + 1, i + 3, i + 2) for i in range(0, len(at) * 2 - 2, 2)])
    bpy.context.collection.objects.link(bpy.data.objects.new(name, me))


for kind in ("SINE", "QUAD", "CUBIC", "QUART", "QUINT", "EXPO", "CIRC", "BACK", "BOUNCE", "ELASTIC"):
    for easing in ("AUTO", "EASE_IN", "EASE_OUT", "EASE_IN_OUT"):
        made = curve(f"{kind} {easing}", kind=kind)
        for k in made[1].keyframe_points:
            k.easing = easing
        show(made)
for back, amplitude, period in ((3, 0, 0), (0.5, 5, 0), (0, 0.1, 6), (1, 3, 5), (1, 1, 20)):
    for kind in ("BACK", "ELASTIC"):
        for easing in ("EASE_IN", "EASE_OUT", "EASE_IN_OUT"):
            made = curve(f"{kind} {easing} {back} {amplitude} {period}", kind=kind)
            for k in made[1].keyframe_points:
                k.easing, k.back, k.amplitude, k.period = easing, back, amplitude, period
            show(made)

for left in ("FREE", "ALIGNED", "VECTOR", "AUTO", "AUTO_CLAMPED"):
    for right in ("FREE", "ALIGNED", "VECTOR", "AUTO", "AUTO_CLAMPED"):
        name, fc = curve(f"{left} {right}")
        for i in (1, 3):
            k = fc.keyframe_points[i]
            k.handle_left_type, k.handle_right_type = left, right
            if left in ("FREE", "ALIGNED"):
                k.handle_left = (k.co.x - 2.5, k.co.y + 1.5)
            if right in ("FREE", "ALIGNED"):
                k.handle_right = (k.co.x + 3, k.co.y + 2)
        fc.update()
        show((name, fc))
name, fc = curve("Long")
for k in fc.keyframe_points:
    k.handle_left_type = k.handle_right_type = "FREE"
    k.handle_left, k.handle_right = (k.co.x - 14, k.co.y - 1), (k.co.x + 9, k.co.y + 3)
fc.update()
show((name, fc))
name, fc = curve("Plain", KEYS)
fc.auto_smoothing = "NONE"
fc.update()
show((name, fc))

for kind in ("BEZIER", "LINEAR", "CONSTANT", "BOUNCE"):
    made = curve(f"On {kind}", kind=kind)
    made[1].extrapolation = "LINEAR"
    show(made)
name, fc = curve("On by hand")
for k in fc.keyframe_points:
    k.handle_left_type = k.handle_right_type = "FREE"
    k.handle_left, k.handle_right = (k.co.x - 4, k.co.y - 1), (k.co.x + 2, k.co.y + 3)
fc.extrapolation = "LINEAR"
fc.update()
show((name, fc))
made = curve("On from one", [(5, 2)])
made[1].extrapolation = "LINEAR"
show(made)


def modified(name, *all, keys=KEYS, linear=False):
    made = curve(name, keys, "LINEAR")
    if linear:
        made[1].extrapolation = "LINEAR"
    for kind, settings in all:
        m = made[1].modifiers.new(kind)
        for k, v in settings.items():
            if k == "coefficients":
                for i, x in enumerate(v):
                    m.coefficients[i] = x
            elif k == "points":
                for frame, low, high in v:
                    p = m.control_points.add(frame)
                    p.min, p.max = low, high
            else:
                setattr(m, k, v)
    show(made)


modified("Line", ("GENERATOR", {}))
modified("Line by", ("GENERATOR", {"coefficients": (1, 0.25)}))
modified("Line on", ("GENERATOR", {"use_additive": True, "coefficients": (1, 0.25)}))
modified("Cubic", ("GENERATOR", {"poly_order": 3, "coefficients": (1, 0.25, -0.02, 0.0003)}))
modified("Factors", ("GENERATOR", {"mode": "POLYNOMIAL_FACTORISED", "poly_order": 2, "coefficients": (0.1, 1, 0.05, -2)}))
for kind in ("SIN", "COS", "TAN", "SQRT", "LN", "SINC"):
    modified(kind, ("FNGENERATOR", {"function_type": kind, "amplitude": 1.5, "phase_multiplier": 0.31 if kind != "TAN" else 0.01, "phase_offset": 0.4, "value_offset": 0.2}))
for kind in ("SQRT", "LN"):
    modified(f"{kind} of a line", ("FNGENERATOR", {"function_type": kind, "value_offset": 0.2, "use_additive": kind == "LN"}), linear=True)
modified("Sine on", ("FNGENERATOR", {"use_additive": True}))
modified("Limits", ("LIMITS", {"use_min_x": True, "min_x": 6, "use_max_x": True, "max_x": 25, "use_min_y": True, "min_y": -0.25, "use_max_y": True, "max_y": 2.5}))
modified("Limits of a line", ("LIMITS", {"use_min_x": True, "min_x": 6}), linear=True)
modified("Stepped", ("STEPPED", {"frame_step": 3.5, "frame_offset": 1.25}))
modified("Stepped between", ("STEPPED", {"frame_step": 3, "use_frame_start": True, "frame_start": 8, "use_frame_end": True, "frame_end": 21}))
modified("Envelope", ("ENVELOPE", {"reference_value": 0.5, "default_min": -2, "default_max": 3, "points": ((3, -1, 1), (20, -3, 0.5), (36, 0, 4))}))
modified("Envelope of none", ("ENVELOPE", {"reference_value": 0.5, "default_min": -2, "default_max": 3}))
modified("Two", ("STEPPED", {"frame_step": 4}), ("FNGENERATOR", {"use_additive": True}))
modified("Loop and more", ("CYCLES", {"mode_after": "REPEAT_OFFSET"}), ("GENERATOR", {"use_additive": True, "coefficients": (0, 0.1)}))
modified("Stepped loop", ("CYCLES", {}), ("STEPPED", {"frame_step": 4}))
modified("Noise", ("NOISE", {}))
modified("Noise of parts", ("NOISE", {"scale": 5, "strength": 3, "phase": 2.3, "offset": 1.7, "depth": 3, "lacunarity": 2.7, "roughness": 0.3}))
for how in ("ADD", "SUBTRACT", "MULTIPLY"):
    modified(f"Noise {how}", ("NOISE", {"scale": 4, "strength": 2, "blend_type": how}))
modified("Smooth", ("SMOOTH", {}))
modified("Smooth in part", ("SMOOTH", {"sigma": 0.5, "filter_width": 3, "use_influence": True, "influence": 0.5}), ("GENERATOR", {"use_additive": True}))
modified("Smooth too late", ("GENERATOR", {"use_additive": True}), ("SMOOTH", {}))
modified("Loop too late", ("GENERATOR", {"use_additive": True}), ("CYCLES", {}))
modified("Muted", ("FNGENERATOR", {"mute": True}), ("LIMITS", {"use_max_y": True, "max_y": 1}))
modified("Part", ("FNGENERATOR", {"use_influence": True, "influence": 0.4}))
modified("While", ("FNGENERATOR", {"use_restricted_range": True, "frame_start": 5, "frame_end": 28, "blend_in": 6, "blend_out": 10}))
modified("Part while", ("STEPPED", {"frame_step": 5, "use_influence": True, "influence": 0.7, "use_restricted_range": True, "frame_start": 5, "frame_end": 28, "blend_in": 6}))
modified("Alone", ("FNGENERATOR", {}), keys=[])
modified("Alone on", ("GENERATOR", {"use_additive": True}), keys=[])
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-191.glb", export_animations=False)
