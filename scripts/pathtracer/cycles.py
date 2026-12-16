# Renders a glTF file with Blender's Cycles as a reference, and writes linear RGBA float32, rows top to bottom (the
# path tracer's .f32 layout). `measure.ts cycles` calls it; by hand:
#   Blender -b --factory-startup -P cycles.py -- JOB.json
# JOB.json: { src, out, width, height, samples, seed, bounces,
#   camera: { pos, target, fov, near, far, lens } (three.js / glTF space: y up, vertical fov in degrees; lens: { radius,
#   focus }, a thin lens of that radius keeping the plane at that distance along the view sharp, as Camera.lensRadius
#   and Camera.focusDistance),
#   world: [r, g, b] (a sky of one colour), or sky: { path, width, height } (a picture of the sky as three.js maps it:
#   float32 r, g, b, rows from the top),
#   plain: 'base' (of each material only its colour, its colour texture and its alpha, on a diffuse surface with two
#   sides), 'smooth' (no normal textures) or 'dull' (no shiny layer on what is not metal): the Sponza scenes of
#   those names,
#   areaLights: [{ matrix (three.js's, 16 numbers by columns), width, height, radiance }] (rectangles that shine
#   down their own -z and that the camera does not see),
#   volumeBounces: the most scatterings inside volumes, beside the bounces (without it: the bounces),
#   fog: { min, max, density, color } (a box of even fog in glTF space: over each unit of length `density` of the
#   light meets it, and it scatters the share `color` on, every way alike),
#   sunAngle: the angle the disc of each directional light spans, in radians (without it: no size) }
# Everything that trades exactness for speed or looks is off: no adaptive sampling, denoising, clamping or blurring
# of glossy paths, a box filter one pixel wide, point and spot lights without a size.
import bpy, sys, json, math, os, re, struct, tempfile, urllib.parse
import numpy as np
from mathutils import Matrix, Vector

job = json.load(open(sys.argv[sys.argv.index('--') + 1]))
W, H = job['width'], job['height']

bpy.ops.wm.read_factory_settings(use_empty=True)
# The file as it stands, not posed by its first animation (three.js plays none)
from io_scene_gltf2.blender.imp.animation import BlenderAnimation
BlenderAnimation.restore_animation = staticmethod(lambda gltf, name: None)
# Lights without units, as three.js reads them: a light of 1 lights a surface facing it, 1 away, with 1
bpy.ops.import_scene.gltf(filepath=job['src'], export_import_convert_lighting_mode='COMPAT')

def to_blender(v):  # glTF (x, y, z), y up -> Blender (x, -z, y), z up
    return Vector((v[0], -v[2], v[1]))

scene = bpy.context.scene
# An area light's watts for each m² that give a radiance of 1
AREA_WATTS = math.pi
cam = job['camera']
cam_data = bpy.data.cameras.new('ref')
cam_data.sensor_fit = 'VERTICAL'
cam_data.angle = math.radians(cam['fov'])
cam_data.clip_start, cam_data.clip_end = cam.get('near', 0.01), cam.get('far', 1000)
cam_obj = bpy.data.objects.new('ref', cam_data)
scene.collection.objects.link(cam_obj)
cam_obj.location = to_blender(cam['pos'])
cam_obj.rotation_euler = (to_blender(cam['target']) - cam_obj.location).to_track_quat('-Z', 'Y').to_euler()
scene.camera = cam_obj
if cam.get('lens'):
    # Cycles' aperture radius is the focal length over twice the f-number: the f-number that gives this radius
    cam_data.dof.use_dof = True
    cam_data.dof.focus_distance = cam['lens']['focus']
    cam_data.dof.aperture_blades = 0
    cam_data.dof.aperture_fstop = cam_data.lens * 1e-3 / (2 * cam['lens']['radius'])

# The file's own words for each material, by the name the importer gives it (Material_<i> without one; .001 and
# on for a second material of a name)
def gltf_json(path):
    data = open(path, 'rb').read()
    return json.loads(data[20:20 + struct.unpack('<I', data[12:16])[0]] if data[:4] == b'glTF' else data)
gltf = gltf_json(job['src'])
described = {m.get('name', f'Material_{i}'): m for i, m in enumerate(gltf.get('materials', []))}

def texture_node(tree, info, colour=True):
    # An image texture node for a glTF textureInfo, by the name the importer gives the image (Image_<i> without one)
    source = gltf['textures'][info['index']]['source']
    described_image = gltf['images'][source]
    image = bpy.data.images.get(described_image.get('name') or f'Image_{source}')
    if image is None and 'uri' in described_image and not described_image['uri'].startswith('data:'):
        # The importer leaves out an image that only an extension it does not read asks for
        image = bpy.data.images.load(os.path.join(os.path.dirname(job['src']), urllib.parse.unquote(described_image['uri'])))
        image.colorspace_settings.name = 'sRGB' if colour else 'Non-Color'
    if image is None and 'bufferView' in described_image:
        view, data = gltf['bufferViews'][described_image['bufferView']], open(job['src'], 'rb').read()
        start = 20 + struct.unpack('<I', data[12:16])[0] + 8 + view.get('byteOffset', 0)
        kept = os.path.join(tempfile.mkdtemp(), f'image{source}.' + described_image.get('mimeType', 'image/png').split('/')[1])
        open(kept, 'wb').write(data[start:start + view['byteLength']])
        image = bpy.data.images.load(kept)
        image.pack()
        image.colorspace_settings.name = 'sRGB' if colour else 'Non-Color'
    if image is None: raise RuntimeError(f'image {source} is not in the scene')
    node = tree.nodes.new('ShaderNodeTexImage')
    node.image = image
    if info.get('texCoord', 0):
        uv = tree.nodes.new('ShaderNodeUVMap')
        uv.uv_map = f'UVMap.{info["texCoord"]:03d}'
        tree.links.new(uv.outputs['UV'], node.inputs['Vector'])
    return node

def far_side(tree, principled, share, share_texture, far, texture, back):
    # What the importer does not read: of the surface the share `share` (a number or a socket; times the alpha of
    # share_texture) is a
    # diffuse part that lets light through to the far side (Translucent BSDF, colour `far`) and reflects `back`
    # (none: black), both times the colour of `texture`, under the same shiny layer. Mixed with a copy of the surface whose diffuse part is
    # black and that lets nothing through, the share takes what the layer does not reflect (Fresnel's formulas at the
    # surface's index, for its roughness's albedo).
    copy = tree.nodes.new('ShaderNodeBsdfPrincipled')
    for socket, mine in zip(principled.inputs, copy.inputs):
        if socket.links: tree.links.new(socket.links[0].from_socket, mine)
        elif hasattr(socket, 'default_value'): mine.default_value = socket.default_value
    for name, value in (('Base Color', (0, 0, 0, 1)), ('Transmission Weight', 0)):
        for link in list(copy.inputs[name].links): tree.links.remove(link)
        copy.inputs[name].default_value = value
    translucent, fresnel = tree.nodes.new('ShaderNodeBsdfTranslucent'), tree.nodes.new('ShaderNodeFresnel')
    lobes = [(translucent, far)]
    if back: lobes.append((tree.nodes.new('ShaderNodeBsdfDiffuse'), back))
    image = texture and texture_node(tree, texture)
    for lobe, colour in lobes:
        lobe.inputs['Color'].default_value = (*colour, 1)
        if image:
            tinted = tree.nodes.new('ShaderNodeMix')
            tinted.data_type, tinted.blend_type, tinted.inputs['Factor'].default_value = 'RGBA', 'MULTIPLY', 1
            # The colour sockets of a mix node of colours (A and B are there for floats and vectors too)
            tinted.inputs[6].default_value = (*colour, 1)
            tree.links.new(image.outputs['Color'], tinted.inputs[7])
            tree.links.new(tinted.outputs[2], lobe.inputs['Color'])
    lobes = [lobe for lobe, _ in lobes]
    for node in [*lobes, fresnel]:
        if principled.inputs['Normal'].links: tree.links.new(principled.inputs['Normal'].links[0].from_socket, node.inputs['Normal'])
    fresnel.inputs['IOR'].default_value = principled.inputs['IOR'].default_value
    both = lobes[0].outputs[0]
    if back:
        summed = tree.nodes.new('ShaderNodeAddShader')
        tree.links.new(lobes[0].outputs[0], summed.inputs[0])
        tree.links.new(lobes[1].outputs[0], summed.inputs[1])
        both = summed.outputs[0]
    dim, whole, mix = tree.nodes.new('ShaderNodeMixShader'), tree.nodes.new('ShaderNodeAddShader'), tree.nodes.new('ShaderNodeMixShader')
    tree.links.new(fresnel.outputs[0], dim.inputs[0])
    tree.links.new(both, dim.inputs[1])
    tree.links.new(copy.outputs[0], whole.inputs[0])
    tree.links.new(dim.outputs[0], whole.inputs[1])
    if isinstance(share, (int, float)): mix.inputs[0].default_value = share
    else: tree.links.new(share, mix.inputs[0])
    if share_texture:
        scaled = tree.nodes.new('ShaderNodeMath')
        scaled.operation, scaled.inputs[1].default_value = 'MULTIPLY', share
        tree.links.new(texture_node(tree, share_texture, False).outputs['Alpha'], scaled.inputs[0])
        tree.links.new(scaled.outputs[0], mix.inputs[0])
    for link in list(principled.outputs[0].links):
        tree.links.new(mix.outputs[0], link.to_socket)
    tree.links.new(principled.outputs[0], mix.inputs[1])
    tree.links.new(whole.outputs[0], mix.inputs[2])

def single_scatter(albedo, g):
    # KHR_materials_scatter's inversion (gpu/shader.ts singleScatter)
    if not albedo > 0: return 0
    s = min(max(4.09712 + 4.20863 * albedo - math.sqrt(9.59217 + 41.6808 * albedo + 17.7126 * albedo * albedo), 0), 1)
    return (1 - s * s) / (1 - g * s * s)

# A primitive without a material has glTF's default one: white (times COLOR_0), metal, rough, with one side. The
# importer gives one with COLOR_0 Blender's (DefaultMaterial, which reads COLOR_0), the others none
defaults = [bpy.data.materials.new('glTF default')]
if 'DefaultMaterial' not in described and 'DefaultMaterial' in bpy.data.materials: defaults.append(bpy.data.materials['DefaultMaterial'])
for mesh in bpy.data.meshes:
    if not mesh.materials: mesh.materials.append(defaults[0])

for material in bpy.data.materials:
    if not material.node_tree: continue
    tree = material.node_tree
    extensions = described.get(material.name, described.get(re.sub(r'\.\d{3}$', '', material.name), {})).get('extensions', {})
    volume = extensions.get('KHR_materials_volume', {})
    glass = 'KHR_materials_transmission' in extensions
    thin = glass and not volume.get('thicknessFactor', 0) > 0 and 'attenuationDistance' not in volume
    principled = next((n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if principled and material in defaults:
        principled.inputs['Base Color'].default_value = (1, 1, 1, 1)
        principled.inputs['Metallic'].default_value = principled.inputs['Roughness'].default_value = 1
        material.use_backface_culling = True
    through = extensions.get('KHR_materials_diffuse_transmission', {})
    if principled and through.get('diffuseTransmissionFactor', 0) > 0:
        far_side(tree, principled, through['diffuseTransmissionFactor'], through.get('diffuseTransmissionTexture'), through.get('diffuseTransmissionColorFactor', [1, 1, 1]), through.get('diffuseTransmissionColorTexture'), None)
    # KHR_materials_scatter, which the importer does not read (its strength's texture is not): a thin wall sends
    # the share scatterStrength of what its glass lets through on as a diffuse surface would, (1 + g) / 2 of it to the
    # far side, in the multiscatter colour; a solid with an attenuation scatters inside (below, by the factors only)
    scatter = extensions.get('KHR_materials_scatter', {})
    colour, strength, g = scatter.get('multiscatterColorFactor', [1, 1, 1]), scatter.get('scatterStrengthFactor', 0), scatter.get('scatterAnisotropy', 0)
    if principled and glass and thin and strength > 0 and max(colour) > 0:
        # Of the glass's share t the share strength scatters: what is left for the glass is t (1 − strength) over
        # what the scattering leaves of the surface, 1 − t strength
        socket = principled.inputs['Transmission Weight']
        if socket.links:
            def node(operation, a, b):
                made = tree.nodes.new('ShaderNodeMath')
                made.operation = operation
                for k, v in enumerate((a, b)):
                    if isinstance(v, (int, float)): made.inputs[k].default_value = v
                    else: tree.links.new(v, made.inputs[k])
                return made.outputs[0]
            weight = socket.links[0].from_socket
            moved = node('MULTIPLY', weight, strength)
            tree.links.new(node('DIVIDE', node('SUBTRACT', weight, moved), node('MAXIMUM', node('SUBTRACT', 1, moved), 1e-6)), socket)
        else:
            moved = socket.default_value * strength
            if moved < 1: socket.default_value = (socket.default_value - moved) / (1 - moved)
        far_side(tree, principled, moved, None, [c * (1 + g) / 2 for c in colour], scatter.get('multiscatterColorTexture'), [c * (1 - g) / 2 for c in colour])
    # A clear coat without a roughness is smooth (the importer makes it 0.03)
    coat = extensions.get('KHR_materials_clearcoat', {})
    if principled and coat and 'clearcoatRoughnessFactor' not in coat and 'clearcoatRoughnessTexture' not in coat:
        principled.inputs['Coat Roughness'].default_value = 0
    if job.get('plain') and principled:
        for name, value in {'smooth': (('Normal', None),), 'dull': (('Specular IOR Level', 0),)}.get(job['plain'], (('Normal', None), ('Roughness', 1), ('Metallic', 0), ('Specular IOR Level', 0))):
            for link in list(principled.inputs[name].links): tree.links.remove(link)
            if value is not None: principled.inputs[name].default_value = value
        if job['plain'] == 'base': material.use_backface_culling = False
    # Glass without a thickness is a thin wall (the importer leaves it solid)
    if thin and principled: principled.inputs['Thin Wall'].default_value = True
    # glTF: after attenuationDistance the light is attenuationColor times what it was. The importer gives Cycles
    # that colour and 1 / distance, which Cycles reads as exp(-(1 - colour) × depth / distance): the colour and
    # density that say the same as glTF
    absorb = next((n for n in tree.nodes if n.type == 'VOLUME_ABSORPTION'), None)
    if absorb and 'attenuationDistance' in volume:
        rates = [-math.log(max(c, 1e-6)) / volume['attenuationDistance'] for c in volume.get('attenuationColor', [1, 1, 1])]
        density = max(max(rates), 1e-9)
        absorb.inputs['Color'].default_value = (*[1 - rate / density for rate in rates], 1)
        absorb.inputs['Density'].default_value = density
        if glass and strength > 0 and max(colour) > 0:
            # A solid that scatters: of what light meets, one scattering passes on the share the inversion gives
            single = [single_scatter(c * strength, g) for c in colour]
            scattered, taken = [r * a for r, a in zip(rates, single)], [r * (1 - a) for r, a in zip(rates, single)]
            spread = tree.nodes.new('ShaderNodeVolumeScatter')
            spread.inputs['Density'].default_value = max(max(scattered), 1e-9)
            spread.inputs['Color'].default_value = (*[v / spread.inputs['Density'].default_value for v in scattered], 1)
            spread.inputs['Anisotropy'].default_value = g
            absorb.inputs['Density'].default_value = max(max(taken), 1e-9)
            absorb.inputs['Color'].default_value = (*[1 - v / absorb.inputs['Density'].default_value for v in taken], 1)
            output = next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL' and n.is_active_output)
            both = tree.nodes.new('ShaderNodeAddShader')
            tree.links.new(spread.outputs[0], both.inputs[0])
            tree.links.new(absorb.outputs[0], both.inputs[1])
            tree.links.new(both.outputs[0], output.inputs['Volume'])
    # A surface with one side is not there from behind (Cycles draws both sides of everything). Solid glass keeps
    # both: light has to come out of it
    if not material.use_backface_culling or (glass and not thin): continue
    output = next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL' and n.is_active_output)
    if not output.inputs['Surface'].links: continue
    front = output.inputs['Surface'].links[0].from_socket
    mix, back, side = tree.nodes.new('ShaderNodeMixShader'), tree.nodes.new('ShaderNodeBsdfTransparent'), tree.nodes.new('ShaderNodeNewGeometry')
    tree.links.new(side.outputs['Backfacing'], mix.inputs[0])
    tree.links.new(front, mix.inputs[1])
    tree.links.new(back.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], output.inputs['Surface'])

# Cycles keeps a texture of 8 bits as it is and takes the colour out of its sRGB coding after mixing neighbours,
# which darkens every edge in it: the colours go in decoded, as floats
def decoded(v):
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)
for image in list(bpy.data.images):
    if image.is_float or image.colorspace_settings.name != 'sRGB' or not image.size[0]: continue
    w, h = image.size
    px = np.empty(w * h * 4, dtype=np.float32)
    image.pixels.foreach_get(px)
    px = px.reshape(-1, 4)
    px[:, :3] = decoded(px[:, :3])
    linear = bpy.data.images.new(image.name + '_linear', w, h, alpha=True, float_buffer=True)
    linear.colorspace_settings.name = 'Linear Rec.709'
    linear.alpha_mode = image.alpha_mode
    linear.pixels.foreach_set(px.ravel())
    linear.pack()
    image.user_remap(linear)

for light in bpy.data.lights:
    if light.type in ('POINT', 'SPOT'): light.shadow_soft_size = 0
    if light.type == 'SUN': light.angle = job.get('sunAngle', 0)
    if light.type == 'SPOT':
        # glTF fades a spot between the cosines of its two angles. The importer sets the blend from the angles'
        # ratio; Cycles fades over blend × (1 - cos(outer)) in the cosine: the blend that makes the two the same
        outer = light.spot_size / 2
        inner = outer * (1 - light.spot_blend)
        light.spot_blend = (math.cos(inner) - math.cos(outer)) / (1 - math.cos(outer))

TO_BLENDER = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
for i, area in enumerate(job.get('areaLights', [])):
    m = area['matrix']
    data = bpy.data.lights.new(f'area{i}', 'AREA')
    data.shape, data.size, data.size_y = 'RECTANGLE', area['width'], area['height']
    peak = max(area['radiance'])
    data.color = [v / peak for v in area['radiance']]
    data.energy = peak * AREA_WATTS * area['width'] * area['height']
    obj = bpy.data.objects.new(f'area{i}', data)
    scene.collection.objects.link(obj)
    obj.matrix_world = TO_BLENDER @ Matrix([[m[c * 4 + r] for c in range(4)] for r in range(4)])
    obj.visible_camera = False

if 'fog' in job:
    fog = job['fog']
    # The corners in Blender's space, least and greatest again (glTF's z is Blender's −y), so that the faces face out
    a, b = to_blender(fog['min']), to_blender(fog['max'])
    lo, hi = Vector([min(p, q) for p, q in zip(a, b)]), Vector([max(p, q) for p, q in zip(a, b)])
    mesh = bpy.data.meshes.new('fog')
    mesh.from_pydata([(x, y, z) for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z)], [], [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)])
    box = bpy.data.objects.new('fog', mesh)
    scene.collection.objects.link(box)
    material = bpy.data.materials.new('fog')
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.remove(tree.nodes['Principled BSDF'])
    spread, absorb, both = tree.nodes.new('ShaderNodeVolumeScatter'), tree.nodes.new('ShaderNodeVolumeAbsorption'), tree.nodes.new('ShaderNodeAddShader')
    for node in (spread, absorb):
        node.inputs['Color'].default_value = (*fog['color'], 1)
        node.inputs['Density'].default_value = fog['density']
    tree.links.new(spread.outputs[0], both.inputs[0])
    tree.links.new(absorb.outputs[0], both.inputs[1])
    tree.links.new(both.outputs[0], tree.nodes['Material Output'].inputs['Volume'])
    mesh.materials.append(material)

world = bpy.data.worlds.new('ref')
world.use_nodes = True
bg = world.node_tree.nodes['Background']
bg.inputs['Strength'].default_value = 1
if 'sky' in job:
    sky = job['sky']
    sw, sh = sky['width'], sky['height']
    rgb = np.fromfile(sky['path'], dtype=np.float32).reshape(sh, sw, 3)
    # Blender's rows go bottom to top; a direction falls on the same column as in three.js
    rgba = np.concatenate([rgb[::-1], np.ones((sh, sw, 1), dtype=np.float32)], axis=2)
    image = bpy.data.images.new('sky', sw, sh, alpha=False, float_buffer=True, is_data=True)
    image.pixels.foreach_set(rgba.ravel())
    image.pack()
    env = world.node_tree.nodes.new('ShaderNodeTexEnvironment')
    env.image = image
    world.node_tree.links.new(env.outputs['Color'], bg.inputs['Color'])
else:
    bg.inputs['Color'].default_value = (*job.get('world', [0, 0, 0]), 1)
scene.world = world

scene.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
prefs.compute_device_type = 'METAL'
prefs.get_devices()
for d in prefs.devices: d.use = d.type == 'METAL'
c = scene.cycles
c.device = 'GPU'
c.samples = job['samples']
c.seed = job['seed']
c.use_adaptive_sampling = False
c.use_denoising = False
c.max_bounces = job['bounces']
c.diffuse_bounces = c.glossy_bounces = c.transmission_bounces = c.volume_bounces = job['bounces']
if job.get('volumeBounces'):
    # Scatterings inside volumes, which do not count against the bounces of the surfaces
    c.volume_bounces = job['volumeBounces']
    c.max_bounces = job['bounces'] + job['volumeBounces']
# What is not there (alpha, the back of a surface with one side) a ray goes through without counting it, as ours does
c.transparent_max_bounces = 1024
c.sample_clamp_direct = c.sample_clamp_indirect = 0
c.blur_glossy = 0
c.caustics_reflective = c.caustics_refractive = True
c.light_sampling_threshold = 0
c.pixel_filter_type = 'BOX'
c.filter_width = 1
scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = W, H, 100
scene.render.image_settings.file_format = 'OPEN_EXR'
scene.render.image_settings.color_depth = '32'
scene.render.film_transparent = False

exr = os.path.join(tempfile.mkdtemp(), 'ref.exr')
scene.render.filepath = exr
bpy.ops.render.render(write_still=True)

img = bpy.data.images.load(exr)
img.colorspace_settings.name = 'Non-Color'
px = np.empty(W * H * 4, dtype=np.float32)
img.pixels.foreach_get(px)
px.reshape(H, W, 4)[::-1].tofile(job['out'])  # Blender's rows go bottom to top
print('WROTE', job['out'], W, H, job['samples'])
