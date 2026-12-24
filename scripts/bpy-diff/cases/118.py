# A glTF from another tool: textures with factors, wraps, transforms and other UV sets, vertex colors, a mask, unlit
# and the extensions of materials come in and go out again
import base64, json, os, struct, zlib
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
data, views, accessors, nodes, meshes, materials, images, textures, samplers = bytearray(), [], [], [], [], [], [], [], []

def view(b):
    while len(data) % 4:
        data.append(0)
    views.append({"buffer": 0, "byteOffset": len(data), "byteLength": len(b)})
    data.extend(b)
    return len(views) - 1

def accessor(rows, kind="VEC3", c="f", normalized=False):
    rows = [r if isinstance(r, (list, tuple)) else [r] for r in rows]
    a = {"bufferView": view(b"".join(struct.pack("<%d%s" % (len(r), c), *r) for r in rows)), "componentType": {"f": 5126, "H": 5123, "B": 5121}[c], "count": len(rows), "type": kind}
    if normalized:
        a["normalized"] = True
    elif c == "f":
        a.update(min=[min(x) for x in zip(*rows)], max=[max(x) for x in zip(*rows)])
    accessors.append(a)
    return len(accessors) - 1

def png(w, h, pixel):
    rows = b"".join(b"\0" + b"".join(bytes(pixel(x, y)) for x in range(w)) for y in range(h))
    part = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    kind = 6 if len(pixel(0, 0)) == 4 else 2
    return b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, kind, 0, 0, 0)) + part(b"IDAT", zlib.compress(rows)) + part(b"IEND", b"")

def texture(name, seed, alpha=False, **sampler):
    images.append({"name": name, "mimeType": "image/png", "bufferView": view(png(4, 2, lambda x, y: (x * 60, y * 200, seed) + ((255 - x * 50,) if alpha else ())))})
    samplers.append({"magFilter": 9729, "minFilter": 9987, **sampler})
    textures.append({"source": len(images) - 1, "sampler": len(samplers) - 1})
    return {"index": len(textures) - 1}

def quad(name, material=None, colors=False, **more):
    p = {"attributes": {
        "POSITION": accessor([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]), "NORMAL": accessor([[0, 0, 1]] * 4),
        "TEXCOORD_0": accessor([[0, 1], [1, 1], [1, 0], [0, 0]], "VEC2"), "TEXCOORD_1": accessor([[0, .5], [.5, .5], [.5, 0], [0, 0]], "VEC2")
    }, "indices": accessor([0, 1, 2, 0, 2, 3], "SCALAR", "H")}
    if colors:
        p["attributes"]["COLOR_0"] = accessor([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 128], [255, 255, 255, 0]], "VEC4", "B", True)
    if material is not None:
        materials.append({"name": name, **material})
        p["material"] = len(materials) - 1
    meshes.append({"name": name, "primitives": [p]})
    nodes.append({"name": name, "mesh": len(meshes) - 1, "translation": [len(nodes) * 1.5, 0, 0], **more})

quad("Plain", {"pbrMetallicRoughness": {"baseColorTexture": texture("color", 30)}})
quad("Factors", {
    "pbrMetallicRoughness": {"baseColorTexture": texture("tinted", 40, True), "baseColorFactor": [1, .5, .25, .5], "metallicRoughnessTexture": texture("rough", 50), "metallicFactor": .5, "roughnessFactor": .25},
    "normalTexture": {**texture("bumps", 60), "scale": .5}, "emissiveTexture": texture("glow", 70), "emissiveFactor": [1, .5, 0], "alphaMode": "BLEND", "doubleSided": True
})
quad("Shaded", {"occlusionTexture": {**texture("shade", 80), "strength": .5}, "pbrMetallicRoughness": {"baseColorTexture": texture("under", 90)}})
quad("Cut", {"pbrMetallicRoughness": {"baseColorTexture": texture("leaf", 100, True)}, "alphaMode": "MASK", "alphaCutoff": .3})
quad("Placed", {"pbrMetallicRoughness": {
    "baseColorTexture": {**texture("tile", 110, wrapS=33071, wrapT=33648), "extensions": {"KHR_texture_transform": {"offset": [.25, .5], "rotation": .5, "scale": [2, 3]}}},
    "metallicRoughnessTexture": {**texture("second", 120, wrapS=33071, wrapT=33071), "texCoord": 1}
}})
quad("Painted", {"pbrMetallicRoughness": {"baseColorFactor": [.5, 1, 1, 1]}}, True)
quad("Glazed", {"pbrMetallicRoughness": {"baseColorTexture": texture("glaze", 130)}, "alphaMode": "BLEND"}, True)
quad("Flat", {"pbrMetallicRoughness": {"baseColorTexture": texture("drawn", 140)}, "extensions": {"KHR_materials_unlit": {}}})
quad("Coated", {"pbrMetallicRoughness": {"metallicFactor": 0}, "extensions": {
    "KHR_materials_clearcoat": {"clearcoatFactor": .5, "clearcoatRoughnessTexture": texture("worn", 150), "clearcoatRoughnessFactor": .5, "clearcoatNormalTexture": texture("ripples", 160)},
    "KHR_materials_specular": {"specularFactor": .25, "specularColorFactor": [1, .5, .25]},
    "KHR_materials_ior": {"ior": 1.4}
}})
quad("Cloth", {"pbrMetallicRoughness": {"metallicFactor": 0}, "extensions": {"KHR_materials_sheen": {"sheenColorFactor": [.5, .25, 1], "sheenRoughnessFactor": .5}, "KHR_materials_anisotropy": {"anisotropyStrength": .5, "anisotropyRotation": .25}}})
quad("Glass", {"pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 0}, "extensions": {
    "KHR_materials_transmission": {"transmissionFactor": 1, "transmissionTexture": texture("clear", 170)}, "KHR_materials_volume": {"thicknessFactor": .5, "attenuationDistance": 2, "attenuationColor": [1, .5, .25]}
}})
gltf = {
    "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes, "materials": materials, "images": images, "textures": textures, "samplers": samplers,
    "bufferViews": views, "accessors": accessors, "buffers": [{"byteLength": len(data), "uri": "data:application/octet-stream;base64," + base64.b64encode(bytes(data)).decode()}],
    "extensionsUsed": ["KHR_materials_unlit", "KHR_materials_clearcoat", "KHR_materials_specular", "KHR_materials_ior", "KHR_materials_sheen", "KHR_materials_anisotropy", "KHR_materials_transmission", "KHR_materials_volume", "KHR_texture_transform"]
}
with open("/tmp/textured_source.gltf", "w") as f:
    json.dump(gltf, f)
bpy.ops.import_scene.gltf(filepath="/tmp/textured_source.gltf")
os.remove("/tmp/textured_source.gltf")

print("materials", [(m.name, m.use_backface_culling, m.surface_render_method, sorted((n.name, n.label) for n in m.node_tree.nodes if n.type != "FRAME"), len(m.node_tree.links)) for m in bpy.data.materials])
print("images", [(i.name, i.size[:], i.colorspace_settings.name, i.alpha_mode, i.packed_file is not None) for i in bpy.data.images])
print("meshes", [(m.name, [l.name for l in m.uv_layers], [(c.name, c.domain, c.data_type) for c in m.color_attributes]) for m in bpy.data.meshes])
bpy.ops.export_scene.gltf(filepath="/tmp/textured.glb", export_extras=True)
