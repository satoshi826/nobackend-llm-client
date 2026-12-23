"""bpy_extras.anim_utils: finds the F-curves of an action's slot"""
from _bpy_rt import unsupported


def _strip(action):
    """The strip that holds an action's F-curves: here, as in Blender 5.3, an action has at most one"""
    for layer in action.layers:
        for strip in layer.strips:
            return strip
    return None


def action_get_channelbag_for_slot(action, slot):
    """The channelbag with a slot's F-curves, or None"""
    strip = _strip(action) if action and slot else None
    return strip.channelbag(slot) if strip else None


def animdata_get_channelbag_for_assigned_slot(anim_data):
    """The channelbag an object is animated by, or None"""
    return action_get_channelbag_for_slot(anim_data.action, anim_data.action_slot) if anim_data else None


def action_ensure_channelbag_for_slot(action, slot):
    """The channelbag of a slot, made with the layer and the strip it needs when there is none"""
    layer = action.layers[0] if action.layers else action.layers.new("Layer")
    strip = layer.strips[0] if layer.strips else layer.strips.new(type="KEYFRAME")
    return strip.channelbag(slot, ensure=True)


def action_get_first_suitable_slot(action, target_id_type):
    """The first slot for a type of data ('OBJECT'), else the first for any, else None"""
    for wanted in (target_id_type, "UNSPECIFIED"):
        for slot in action.slots:
            if slot.target_id_type == wanted:
                return slot
    return None


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise unsupported(f"bpy_extras.anim_utils.{name}", "Work the values out in the script and key them frame by frame with keyframe_insert.")
