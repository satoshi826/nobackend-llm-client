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
#   down their own -z and that the camera does not see) }
# Everything that trades exactness for speed or looks is off: no adaptive sampling, denoising, clamping or blurring
# of glossy paths, a box filter one pixel wide, lights without a size.
import bpy, sys, json, math, os, re, struct, tempfile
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
described = {m.get('name', f'Material_{i}'): m for i, m in enumerate(gltf_json(job['src']).get('materials', []))}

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
    if light.type == 'SUN': light.angle = 0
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
