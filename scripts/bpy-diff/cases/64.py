# Pictures from files: PNGs of every kind with their pixels, a picture used whole, by one channel and twice, one that
# was changed, and what an image says of its file
import json
import os
import struct
import zlib

import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
out = os.environ.get("OUT", "/tmp/")


def picture(name, w, h, depth, kind, rows, extra=()):
    """A PNG of these rows, each filtered another way"""
    part = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    step = max(1, {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[kind] * depth // 8)
    data, above = b"", bytes(len(rows[0]))
    for y, row in enumerate(rows):
        f = y % 5
        left = lambda i, r: r[i - step] if i >= step else 0
        def guess(i):
            a, b, c = left(i, row), above[i], left(i, above)
            p = a + b - c
            near = min((abs(p - a), 0, a), (abs(p - b), 1, b), (abs(p - c), 2, c))[2]
            return (0, a, b, (a + b) // 2, near)[f]
        data += bytes([f]) + bytes((row[i] - guess(i)) & 255 for i in range(len(row)))
        above = row
    path = out + name
    with open(path, "wb") as file:
        file.write(b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", w, h, depth, kind, 0, 0, 0)) + b"".join(part(t, d) for t, d in extra) + part(b"IDAT", zlib.compress(data)) + part(b"IEND", b""))
    return path


mixed = lambda n, k: [bytes((x * 37 + y * 59 + x * y * 11) & 255 for x in range(n)) for y in range(k)]
palette = (b"PLTE", bytes(range(48)))
paths = [
    picture("rgb.png", 7, 6, 8, 2, mixed(21, 6)),
    picture("rgba.png", 5, 6, 8, 6, mixed(20, 6)),
    picture("gray.png", 6, 5, 8, 0, mixed(6, 5)),
    picture("gray-alpha.png", 4, 5, 8, 4, mixed(8, 5)),
    picture("bit.png", 11, 3, 1, 0, mixed(2, 3)),
    picture("four.png", 5, 3, 4, 3, [bytes([0x01, 0x2F, 0x70]), bytes([0xFE, 0x12, 0x30]), bytes([0x45, 0x67, 0x80])], [palette]),
    picture("clear.png", 3, 1, 8, 3, [bytes([2, 0, 1])], [palette, (b"tRNS", bytes([128, 0]))]),
    picture("key.png", 2, 1, 8, 2, [bytes([1, 2, 3, 4, 5, 6])], [(b"tRNS", struct.pack(">HHH", 1, 2, 3))]),
]
notes = bpy.data.objects.new("Notes", None)
bpy.context.collection.objects.link(notes)
for path in paths:
    img = bpy.data.images.load(path)
    notes[img.name] = json.dumps([list(img.size), img.depth, img.channels, img.is_float, img.source, img.type, img.file_format, img.filepath == path, img.packed_file is None, img.is_dirty, [round(x * 255) for x in img.pixels]])
again = bpy.data.images.load(paths[0], check_existing=True)
other = bpy.data.images.load(paths[0])
notes["again"] = [again.name, other.name, str(len(bpy.data.images))]


def plane(name, image, target="Base Color", channel=None):
    m = bpy.data.materials.new(name)
    nodes, links = m.node_tree.nodes, m.node_tree.links
    tex = nodes.new("ShaderNodeTexImage")
    tex.image = image
    colour = tex.outputs["Color"]
    if channel:
        split = nodes.new("ShaderNodeSeparateColor")
        links.new(colour, split.inputs[0])
        colour = split.outputs[channel]
    links.new(colour, nodes["Principled BSDF"].inputs[target])
    bpy.ops.mesh.primitive_plane_add(location=(len(bpy.data.objects) * 3, 0, 0))
    bpy.context.object.data.materials.append(m)


plane("Whole", again)
plane("Twice", other)
plane("Grey", bpy.data.images["gray.png"])
plane("Channel", bpy.data.images["rgba.png"], "Roughness", "Red")
changed = bpy.data.images["four.png"]
pixels = list(changed.pixels)
pixels[0:4] = 1, 0, 0, 1
changed.pixels = pixels
notes["changed"] = [str(changed.is_dirty), changed.source]
plane("Changed", changed)
bpy.ops.export_scene.gltf(filepath=out + "64.glb", export_format="GLB", export_extras=True)
# What is saved of the scene holds the pictures: their files are gone when it is opened
for img in bpy.data.images:
    img.pack()
