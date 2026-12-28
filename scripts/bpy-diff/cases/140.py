# The files of baked and drawn images: export_image_format and its quality, image.save as PNG and JPEG and what the export
# writes after it, images of floats, alpha
# Pictures within 0.5 in the mean and 1 at most
import os
import struct

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 1
out = []
SAVED = "/tmp/bpy-diff-140-saved"


def material(name, image, *into, alpha=None):
    m = bpy.data.materials.new(name)
    nt = m.node_tree
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = image
    shader = nt.nodes["Principled BSDF"]
    for k in into:
        nt.links.new(n.outputs["Color"], shader.inputs[k])
    if alpha:
        nt.links.new(n.outputs["Alpha"], shader.inputs["Alpha"])
    bpy.ops.mesh.primitive_plane_add(size=1, location=(1.5 * len(scene.objects), 0, 0))
    bpy.context.object.data.materials.append(m)
    return m


def baked(name, w=32, h=32, kind="DIFFUSE", space="sRGB", glow=1.0, **options):
    """An image a plane with a soft pattern is baked into; what is given is over 1 when glow is"""
    image = bpy.data.images.new(name, w, h, **options)
    if space:
        image.colorspace_settings.name = space
    bpy.ops.mesh.primitive_plane_add(size=1)
    o = bpy.context.object
    m = bpy.data.materials.new("Pattern")
    o.data.materials.append(m)
    nt = m.node_tree
    magic = nt.nodes.new("ShaderNodeTexMagic")
    magic.inputs["Scale"].default_value = 0.6
    shader = nt.nodes["Principled BSDF"]
    for k in ("Base Color", "Roughness", "Emission Color"):
        nt.links.new(magic.outputs[0], shader.inputs[k])
    shader.inputs["Emission Strength"].default_value = glow
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = image
    nt.nodes.active = n
    bpy.ops.object.bake(type=kind, margin=0, **({"pass_filter": {"COLOR"}} if kind == "DIFFUSE" else {}))
    bpy.data.objects.remove(o)
    bpy.data.materials.remove(m)
    return image


def told(i):
    p = i.pixels
    out.append(repr([i.name, i.size[:], i.depth, i.is_float, i.channels, i.file_format, i.source, i.is_dirty, i.has_data, os.path.basename(i.filepath_raw), i.packed_file is not None, [round(v, 2) for v in p[:4]], round(max(p), 2)]))


def kind(path):
    """What a file is by its first bytes, a PNG's size, bits and colors, and whether it is smaller than the same picture in PNG"""
    with open(path, "rb") as f:
        b = f.read()
    os.remove(path)
    return ["PNG", *struct.unpack(">IIBB", b[16:26])] if b[:4] == b"\x89PNG" else ["JPEG", b[-2:].hex()] if b[:2] == b"\xff\xd8" else b[:4]


color = baked("Color")
rough = baked("Rough", kind="ROUGHNESS", space="Non-Color")
clear = baked("Clear", alpha=True)
wide = baked("Wide", 48, 16, kind="EMIT")
drawn = bpy.data.images.new("Drawn", 8, 8, alpha=True)
drawn.pixels = [v for i in range(64) for v in (i / 63, i % 8 / 7, 0.4, 0.25 + i % 4 / 4)]
for i in (color, rough, clear, wide, drawn):
    told(i)
material("Plain", color, "Base Color")
material("Both", rough, "Roughness", "Metallic")
material("Clear, its alpha not linked", clear, "Base Color")
material("Wide", wide, "Emission Color")
material("Drawn", drawn, "Base Color", alpha=True)
material("Drawn, its alpha not linked", drawn, "Base Color")
other = drawn.copy()
other.pixels = drawn.pixels[:]
material("Copied, its alpha not linked", other, "Base Color")
material("Copied", other, "Base Color", alpha=True)

# Floats keep what is over 1 and what is between two of 255
high = baked("High", kind="EMIT", glow=3.0, float_buffer=True)
low = baked("Low", kind="EMIT", glow=3.0)
linear = baked("Linear", kind="EMIT", space="Non-Color", float_buffer=True)
own = baked("As floats are made", kind="EMIT", space=None, float_buffer=True)
out.append(own.colorspace_settings.name)
for i in (high, low, linear, own):
    told(i)
    material(i.name, i, "Base Color")

# Files a script writes, and what the images are then
png, jpeg, copied = (baked(n, kind="EMIT") for n in ("Saved", "Saved as JPEG", "Copied"))
png.filepath_raw = SAVED + ".png"
png.file_format = "PNG"
png.save()
jpeg.filepath_raw = SAVED + ".jpg"
jpeg.file_format = "JPEG"
told(jpeg)
jpeg.save(quality=60)
copied.save(filepath=SAVED + "-copy.png", save_copy=True)
for i in (png, jpeg, copied):
    told(i)
    material(i.name, i, "Base Color")
wrong = bpy.data.images.new("Nowhere", 4, 4)
try:
    wrong.save()
except Exception as e:
    out.append(f"{e.__class__.__name__}: {str(e).splitlines()[-1]}")
for q in (10, 40, 75, 100):
    baked("Quality", 64, 64).save(filepath=f"{SAVED}-{q}.jpg", quality=q)
again = bpy.data.images.load(SAVED + ".png")
told(again)
material("Read again", again, "Base Color")

for name, options in {
    "auto": {},
    "jpeg": {"export_image_format": "JPEG"},
    "jpeg-20": {"export_image_format": "JPEG", "export_image_quality": 20},
    "jpeg-95": {"export_image_format": "JPEG", "export_image_quality": 95},
    "none": {"export_image_format": "NONE"},
}.items():
    if name == "none":
        out.append(repr([os.path.getsize(f"/tmp/bpy-diff-140-{a}.glb") < os.path.getsize(f"/tmp/bpy-diff-140-{b}.glb") for a, b in (("jpeg-20", "jpeg"), ("jpeg", "jpeg-95"))]))
        out.append(repr([kind(f"{SAVED}{n}") for n in (".png", ".jpg", "-copy.png", "-10.jpg", "-40.jpg", "-75.jpg", "-100.jpg")]))
        scene["out"] = out
    bpy.ops.export_scene.gltf(filepath=f"/tmp/bpy-diff-140-{name}.glb", export_extras=True, **options)
