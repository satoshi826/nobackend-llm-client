# A node's sockets by name: of several with one name the one in use, which its settings say
import bpy

out = []
nt = bpy.data.materials.new("M").node_tree
NODES = {
    "Mix": [{"data_type": x} for x in ("FLOAT", "VECTOR", "RGBA")] + [{"data_type": "VECTOR", "factor_mode": "NON_UNIFORM"}],
    "MapRange": [{}, {"interpolation_type": "STEPPED"}, {"data_type": "FLOAT_VECTOR"}, {"data_type": "FLOAT_VECTOR", "interpolation_type": "STEPPED"}],
    "Math": [{"operation": x} for x in ("ADD", "SINE", "MULTIPLY_ADD", "COMPARE")],
    "VectorMath": [{"operation": x} for x in ("ADD", "SCALE", "MULTIPLY_ADD", "LENGTH", "DOT_PRODUCT", "REFRACT", "NORMALIZE")],
    "Mapping": [{"vector_type": x} for x in ("POINT", "VECTOR", "NORMAL", "TEXTURE")],
    "VectorRotate": [{"rotation_type": x} for x in ("AXIS_ANGLE", "X_AXIS", "EULER_XYZ")],
    "TexNoise": [{"noise_dimensions": x} for x in ("1D", "2D", "3D", "4D")] + [{"noise_type": x} for x in ("HETERO_TERRAIN", "HYBRID_MULTIFRACTAL", "MULTIFRACTAL")],
    "TexVoronoi": [{"voronoi_dimensions": x} for x in ("1D", "4D")] + [{"feature": x} for x in ("F2", "SMOOTH_F1", "DISTANCE_TO_EDGE", "N_SPHERE_RADIUS")] + [{"distance": "MINKOWSKI"}],
    "TexWhiteNoise": [{"noise_dimensions": x} for x in ("1D", "3D", "4D")],
}
for kind, uses in NODES.items():
    for settings in uses:
        n = nt.nodes.new("ShaderNode" + kind)
        for k, v in settings.items():
            setattr(n, k, v)
        for side in (n.inputs, n.outputs):
            by_name = {k: side.get(k) for k in dict.fromkeys(s.name for s in side)}
            out.append(repr([kind, settings, [s.enabled for s in side], [(k, s and (s.type, s.identifier)) for k, s in by_name.items()], [k in side for k in by_name]]))

mix = nt.nodes.new("ShaderNodeMix")
mix.data_type = "RGBA"
try:
    mix.inputs["A"].default_value = (1, 0, 0, 1)
    out.append(repr([s.default_value[:] for s in mix.inputs if s.name == "A" and s.type == "RGBA"]))
except Exception as e:
    out.append(f"{e.__class__.__name__}: {e}")
link = nt.links.new(nt.nodes.new("ShaderNodeRGB").outputs["Color"], mix.inputs["B"])
out.append(link.to_socket.identifier)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene["out"] = out
bpy.ops.export_scene.gltf(filepath="/tmp/bpy-diff-143.glb", export_extras=True)
