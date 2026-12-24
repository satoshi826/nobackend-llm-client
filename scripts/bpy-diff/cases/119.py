# The meshes of a glTF from another tool: parts with and without materials, strips, fans, lines and points, shape keys,
# attributes of its own, names left out and several nodes on one mesh
import base64, json, os, struct
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
data, views, accessors, nodes, meshes = bytearray(), [], [], [], []

def accessor(rows, kind="VEC3", c="f"):
    rows = [r if isinstance(r, (list, tuple)) else [r] for r in rows]
    b = b"".join(struct.pack("<%d%s" % (len(r), c), *r) for r in rows)
    while len(data) % 4:
        data.append(0)
    views.append({"buffer": 0, "byteOffset": len(data), "byteLength": len(b)})
    data.extend(b)
    a = {"bufferView": len(views) - 1, "componentType": {"f": 5126, "H": 5123}[c], "count": len(rows), "type": kind}
    if c == "f":
        a.update(min=[min(x) for x in zip(*rows)], max=[max(x) for x in zip(*rows)])
    accessors.append(a)
    return len(accessors) - 1

def part(points, indices=None, normals=True, **more):
    p = {"attributes": {"POSITION": accessor(points)}, **more}
    if normals:
        p["attributes"]["NORMAL"] = accessor([[0, 0, 1]] * len(points))
    if indices:
        p["indices"] = accessor(indices, "SCALAR", "H")
    return p

def add(*parts, node=None, **mesh):
    meshes.append({**mesh, "primitives": list(parts)})
    nodes.append({"mesh": len(meshes) - 1, "translation": [len(nodes) * 1.5, 0, 0], **(node or {})})

SQUARE = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]
ZIGZAG = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 2, 0]]
at = lambda z: [[x, y, z] for x, y, _ in SQUARE]
add(part(SQUARE, [0, 1, 2, 0, 2, 3], material=0), part(at(1), [0, 1, 2, 0, 2, 3]), part(at(2), [0, 1, 2, 0, 2, 3], material=1), name="Parts")
add(part(ZIGZAG, mode=5), node={"name": "Strip"}, name="Strip")
add(part(ZIGZAG, mode=6), node={"name": "Fan"}, name="Fan")
add(part(ZIGZAG[:4], mode=1), part(ZIGZAG, mode=2), part(ZIGZAG, mode=3), part(ZIGZAG, mode=0), node={"name": "Lines"}, name="Lines")
add(part(SQUARE, [0, 1, 2, 0, 2, 3, 2, 1, 0, 1, 1, 2]), name="Repeated")
add(part(SQUARE, [0, 1, 2, 0, 2, 3], targets=[{"POSITION": accessor([[0, 0, 1], [0, 0, 0], [0, 0, 0], [0, 0, 0]])}, {"POSITION": accessor([[0, 0, 0], [0, 0, 0], [0, -1, .5], [0, 0, 0]])}]), name="Face", weights=[.25, 0], extras={"targetNames": ["Smile", "Frown"], "by": "someone"})
kept = part(SQUARE, [0, 1, 2, 0, 2, 3], normals=False)
kept["attributes"].update(_WEAR=accessor([.5, 1, 0, .25], "SCALAR"), _FLOW=accessor([[1, 0, 0]] * 4))
add(kept)
nodes.append({"mesh": 6, "translation": [0, 3, 0], "extras": {"copy": 2}})
gltf = {
    "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes, "materials": [{"name": "A"}, {"pbrMetallicRoughness": {"baseColorFactor": [1, 0, 0, 1]}}],
    "bufferViews": views, "accessors": accessors, "buffers": [{"byteLength": len(data), "uri": "data:application/octet-stream;base64," + base64.b64encode(bytes(data)).decode()}]
}
with open("/tmp/meshes_source.gltf", "w") as f:
    json.dump(gltf, f)
bpy.ops.import_scene.gltf(filepath="/tmp/meshes_source.gltf")
os.remove("/tmp/meshes_source.gltf")

for o in bpy.data.objects:
    me = o.data
    print(o.name, me.name, len(me.vertices), [tuple(e.vertices) for e in me.edges], [tuple(p.vertices) for p in me.polygons], [p.material_index for p in me.polygons], [m and m.name for m in me.materials])
    print([a.name for a in me.attributes if a.name.startswith("_")], [(k, me[k]) for k in me.keys()], [(k, o[k]) for k in o.keys()])
    if me.shape_keys:
        print([(k.name, round(k.value, 4), [tuple(round(x, 4) for x in p.co) for p in k.data]) for k in me.shape_keys.key_blocks])
bpy.ops.export_scene.gltf(filepath="/tmp/meshes.glb", export_extras=True)
