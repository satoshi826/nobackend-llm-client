"""Single source of the test scenes: writes JSON for the browser side and renders Mitsuba 3 references.

usage: gen.py scenes            -> public/scenes/*.json
       gen.py mitsuba NAME SPP [SEED] [W H] -> out/mitsuba/NAME_SPP[_sSEED].f32
"""
import json, math, os, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def quad(a, b, c, d):
    """Two triangles a,b,c / a,c,d. Returns flat positions (non-indexed)."""
    return [a, b, c, a, c, d]


def box(cx, cz, sx, sy, sz, angle):
    """Box standing on y=0, rotated about Y. Outward-facing faces."""
    ca, sa = math.cos(angle), math.sin(angle)

    def p(x, y, z):
        return [cx + x * ca + z * sa, y, cz - x * sa + z * ca]

    hx, hz = sx / 2, sz / 2
    v = {
        'lbn': p(-hx, 0, -hz), 'rbn': p(hx, 0, -hz), 'lbf': p(-hx, 0, hz), 'rbf': p(hx, 0, hz),
        'ltn': p(-hx, sy, -hz), 'rtn': p(hx, sy, -hz), 'ltf': p(-hx, sy, hz), 'rtf': p(hx, sy, hz),
    }
    t = []
    t += quad(v['ltf'], v['rtf'], v['rtn'], v['ltn'])  # top (+y)
    t += quad(v['lbf'], v['rbf'], v['rtf'], v['ltf'])  # +z
    t += quad(v['rbn'], v['lbn'], v['ltn'], v['rtn'])  # -z
    t += quad(v['rbf'], v['rbn'], v['rtn'], v['rtf'])  # +x
    t += quad(v['lbn'], v['lbf'], v['ltf'], v['ltn'])  # -x
    return t


def flat_mesh(tris):
    pos = np.array(tris, dtype=np.float64).reshape(-1, 3)
    e1 = pos[1::3] - pos[0::3]
    e2 = pos[2::3] - pos[0::3]
    n = np.cross(e1, e2)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    nor = np.repeat(n, 3, axis=0)
    return pos, nor


def uv_sphere(radius=1.0, seg=256, rings=128):
    pos, nor, idx = [], [], []
    for j in range(rings + 1):
        th = math.pi * j / rings
        for i in range(seg + 1):
            ph = 2 * math.pi * i / seg
            n = [math.sin(th) * math.cos(ph), math.cos(th), math.sin(th) * math.sin(ph)]
            nor.append(n)
            pos.append([radius * c for c in n])
    for j in range(rings):
        for i in range(seg):
            a = j * (seg + 1) + i
            b = a + seg + 1
            if j != 0:
                idx += [a, a + 1, b]
            if j != rings - 1:
                idx += [a + 1, b + 1, b]
    pos = np.array(pos)[idx]
    nor = np.array(nor)[idx]
    # make winding outward
    e1 = pos[1::3] - pos[0::3]
    e2 = pos[2::3] - pos[0::3]
    g = np.cross(e1, e2)
    flip = (g * pos[0::3]).sum(axis=1) < 0
    for arr in (pos, nor):
        a = arr.reshape(-1, 3, 3)
        a[flip] = a[flip][:, [0, 2, 1]]
    return pos, nor


def sky_map(width=1024, height=512):
    """The sky of test-scenes.ts (skyMap), at the places where Mitsuba's envmap has its texels: rows from the zenith
    to the nadir inclusive, columns a quarter turn on."""
    theta = (np.pi * np.arange(height) / (height - 1))[:, None]
    phi = (2 * np.pi * ((np.arange(width) + 0.5) / width + 0.25 - 0.5))[None, :]
    d = np.stack([np.sin(theta) * np.cos(phi), np.cos(theta) * np.ones_like(phi), np.sin(theta) * np.sin(phi)], axis=2)
    sun = np.array([0.6, 0.65, 0.45])
    sun /= np.linalg.norm(sun)
    up = d[:, :, 1:2]
    horizon, zenith, ground = np.array([0.8, 0.85, 0.9]), np.array([0.2, 0.4, 0.9]), np.array([0.25, 0.22, 0.2])
    stripes = 1 + 0.25 * np.sin(5 * phi)[:, :, None] * (1 - np.abs(up))
    glow = 2000 * np.exp(-(1 - (d * sun).sum(axis=2, keepdims=True)) / 0.0008)
    base = np.where(up >= 0, horizon + (zenith - horizon) * up, ground * (1 + 0.5 * up))
    return (base * stripes + glow).astype(np.float32)


def scenes():
    out = {}
    W, R, G = [0.73, 0.73, 0.73], [0.63, 0.065, 0.05], [0.14, 0.45, 0.091]
    # --- Cornell box: x in [-1,1], y in [0,2], z in [-1,1], open at z=+1
    A = lambda *q: flat_mesh(quad(*q))
    meshes = []

    def add(name, pn, mat):
        meshes.append({'name': name, 'pos': pn[0], 'nor': pn[1], 'mat': mat})

    dif = lambda c: {'type': 'diffuse', 'color': c}
    add('floor', A([-1, 0, 1], [1, 0, 1], [1, 0, -1], [-1, 0, -1]), dif(W))
    add('ceiling', A([-1, 2, -1], [1, 2, -1], [1, 2, 1], [-1, 2, 1]), dif(W))
    add('back', A([-1, 0, -1], [1, 0, -1], [1, 2, -1], [-1, 2, -1]), dif(W))
    add('left', A([-1, 0, 1], [-1, 0, -1], [-1, 2, -1], [-1, 2, 1]), dif(R))
    add('right', A([1, 0, -1], [1, 0, 1], [1, 2, 1], [1, 2, -1]), dif(G))
    add('short', flat_mesh(box(0.35, 0.35, 0.6, 0.6, 0.6, math.radians(-17))), dif(W))
    add('tall', flat_mesh(box(-0.35, -0.3, 0.6, 1.2, 0.6, math.radians(20))), dif(W))
    s = 0.3
    add('light', A([-s, 1.999, -s], [s, 1.999, -s], [s, 1.999, s], [-s, 1.999, s]),
        {'type': 'emitter', 'radiance': [20, 20, 20]})
    out['cornell'] = {
        'meshes': meshes, 'env': None,
        'camera': {'pos': [0, 1, 4.9], 'target': [0, 1, 0], 'fov': 30},
    }
    sph = uv_sphere()
    cam = {'pos': [0, 0, 5], 'target': [0, 0, 0], 'fov': 30}
    out['furnace_diffuse'] = {
        'meshes': [{'name': 'sphere', 'pos': sph[0], 'nor': sph[1], 'mat': dif([1, 1, 1])}],
        'env': [1, 1, 1], 'camera': cam}
    metal = {'type': 'metal', 'roughness': 0.5}
    out['furnace_metal'] = {
        'meshes': [{'name': 'sphere', 'pos': sph[0], 'nor': sph[1], 'mat': metal}],
        'env': [1, 1, 1], 'camera': cam}
    lq = A([1.2, 2.2, 1.0], [2.6, 1.6, 1.0], [2.6, 2.4, -0.4], [1.2, 3.0, -0.4])
    # make the quad face the sphere (normal towards origin)
    if (lq[1][0] * lq[0][0]).sum() > 0:
        lq = flat_mesh([lq[0][i] for i in (0, 2, 1, 3, 5, 4)])
    out['conductor_lit'] = {
        'meshes': [{'name': 'sphere', 'pos': sph[0], 'nor': sph[1], 'mat': metal},
                   {'name': 'light', 'pos': lq[0], 'nor': lq[1], 'mat': {'type': 'emitter', 'radiance': [10, 10, 10]}}],
        'env': [0.2, 0.2, 0.2], 'camera': cam}
    out['glass_lit'] = {
        'meshes': [{'name': 'sphere', 'pos': sph[0], 'nor': sph[1], 'mat': {'type': 'glass', 'roughness': 0.3, 'ior': 1.5}},
                   {'name': 'floor', 'mat': dif([0.8, 0.8, 0.8]),
                    **dict(zip(('pos', 'nor'), A([-2.5, -1.05, 2.5], [2.5, -1.05, 2.5], [2.5, -1.05, -2.5], [-2.5, -1.05, -2.5])))},
                   {'name': 'light', 'pos': lq[0], 'nor': lq[1], 'mat': {'type': 'emitter', 'radiance': [10, 10, 10]}}],
        'env': [0.2, 0.2, 0.2], 'camera': cam}
    out['sky_lit'] = {
        'meshes': [{'name': 'sphere', 'pos': sph[0], 'nor': sph[1], 'mat': metal},
                   {'name': 'floor', 'mat': dif([0.8, 0.8, 0.8]),
                    **dict(zip(('pos', 'nor'), A([-2.5, -1.05, 2.5], [2.5, -1.05, 2.5], [2.5, -1.05, -2.5], [-2.5, -1.05, -2.5])))}],
        'env': 'sky', 'camera': cam}
    out['lamps_lit'] = {
        'meshes': out['sky_lit']['meshes'], 'env': [0.1, 0.1, 0.1], 'camera': cam,
        'lights': [
            {'type': 'point', 'position': [-2, 1.5, 1.5], 'intensity': [12, 9, 6]},
            {'type': 'spot', 'position': [2.5, 3, 2], 'target': [0.3, -1.05, 0.5], 'intensity': [60, 60, 80], 'angle': 20},
            {'type': 'directional', 'direction': [-0.3, -1, -0.5], 'irradiance': [0.6, 0.7, 0.8]},
        ]}
    return out


def write_scenes():
    os.makedirs(f'{ROOT}/public/scenes', exist_ok=True)
    os.makedirs(f'{ROOT}/out/obj', exist_ok=True)
    for name, sc in scenes().items():
        js = {'env': sc['env'], 'camera': sc['camera'], 'meshes': []}
        for m in sc['meshes']:
            js['meshes'].append({'name': m['name'], 'mat': m['mat'],
                                 'pos': np.round(m['pos'], 7).ravel().tolist(),
                                 'nor': np.round(m['nor'], 7).ravel().tolist()})
            with open(f"{ROOT}/out/obj/{name}_{m['name']}.obj", 'w') as f:
                for p in m['pos']:
                    f.write(f'v {p[0]:.7f} {p[1]:.7f} {p[2]:.7f}\n')
                for n in m['nor']:
                    f.write(f'vn {n[0]:.7f} {n[1]:.7f} {n[2]:.7f}\n')
                for i in range(len(m['pos']) // 3):
                    a = 3 * i + 1
                    f.write(f'f {a}//{a} {a+1}//{a+1} {a+2}//{a+2}\n')
        with open(f'{ROOT}/public/scenes/{name}.json', 'w') as f:
            json.dump(js, f)
        print(name, sum(len(m['pos']) // 3 for m in sc['meshes']), 'tris')


def mitsuba(name, spp, seed=0, w=256, h=256, variant=None):
    import mitsuba as mi
    import time
    variant = variant or os.environ.get('MI_VARIANT', 'llvm_ad_rgb')
    try:
        mi.set_variant(variant)
    except Exception as e:
        print('variant', variant, 'failed:', e, '-> scalar_rgb')
        mi.set_variant('scalar_rgb')
    sc = scenes()[name]
    cam = sc['camera']
    d = {
        'type': 'scene',
        'integrator': {'type': 'path', 'max_depth': -1, 'rr_depth': 8},
        'sensor': {
            'type': 'perspective', 'fov': cam['fov'], 'fov_axis': 'y',
            'near_clip': 0.01, 'far_clip': 100,
            'to_world': mi.ScalarTransform4f().look_at(origin=cam['pos'], target=cam['target'], up=[0, 1, 0]),
            'sampler': {'type': 'independent', 'sample_count': spp},
            'film': {'type': 'hdrfilm', 'width': w, 'height': h, 'pixel_format': 'rgb',
                     'component_format': 'float32', 'rfilter': {'type': 'box'}},
        },
    }
    if sc['env'] == 'sky':
        d['env'] = {'type': 'envmap', 'bitmap': mi.Bitmap(sky_map())}
    elif sc['env']:
        d['env'] = {'type': 'constant', 'radiance': {'type': 'rgb', 'value': sc['env']}}
    rgb = lambda value: {'type': 'rgb', 'value': value}
    for i, light in enumerate(sc.get('lights', [])):
        if light['type'] == 'point':
            d[f'light{i}'] = {'type': 'point', 'position': light['position'], 'intensity': rgb(light['intensity'])}
        elif light['type'] == 'spot':
            # A hard edge: Mitsuba fades between the two angles by its own formula, so they are set 0.001° apart
            d[f'light{i}'] = {'type': 'spot', 'intensity': rgb(light['intensity']), 'cutoff_angle': light['angle'], 'beam_width': light['angle'] - 0.001,
                              'to_world': mi.ScalarTransform4f().look_at(origin=light['position'], target=light['target'], up=[0, 1, 0])}
        else:
            d[f'light{i}'] = {'type': 'directional', 'direction': light['direction'], 'irradiance': rgb(light['irradiance'])}
    for m in sc['meshes']:
        shape = {'type': 'obj', 'filename': f"{ROOT}/out/obj/{name}_{m['name']}.obj", 'face_normals': False}
        mat = m['mat']
        if mat['type'] == 'diffuse':
            shape['bsdf'] = {'type': 'twosided', 'b': {'type': 'diffuse', 'reflectance': {'type': 'rgb', 'value': mat['color']}}}
        elif mat['type'] == 'metal':
            shape['bsdf'] = {'type': 'roughconductor', 'material': 'none', 'distribution': 'ggx',
                             'alpha': mat['roughness'] ** 2}
        elif mat['type'] == 'glass':
            shape['bsdf'] = {'type': 'roughdielectric', 'distribution': 'ggx', 'alpha': mat['roughness'] ** 2,
                             'int_ior': mat['ior'], 'ext_ior': 1.0}
        elif mat['type'] == 'emitter':
            shape['bsdf'] = {'type': 'diffuse', 'reflectance': {'type': 'rgb', 'value': [0, 0, 0]}}
            shape['emitter'] = {'type': 'area', 'radiance': {'type': 'rgb', 'value': mat['radiance']}}
        d[m['name']] = shape
        if mat['type'] == 'emitter' and os.environ.get('MI_LIGHT2'):
            # second emitter facing the other way, 0.5 mm behind: the browser scenes use a double-sided emissive material
            d[m['name'] + '_back'] = {'type': 'obj', 'filename': f"{ROOT}/out/obj/{name}_{m['name']}_back.obj", 'face_normals': False, 'bsdf': shape['bsdf'], 'emitter': shape['emitter']}
    scene = mi.load_dict(d)
    t = time.time()
    img = mi.render(scene, spp=spp, seed=seed)
    arr = np.array(img, dtype=np.float32)
    dt = time.time() - t
    os.makedirs(f'{ROOT}/out/mitsuba', exist_ok=True)
    suffix = (f'_s{seed}' if seed else '') + ('_light2' if os.environ.get('MI_LIGHT2') else '')
    path = f'{ROOT}/out/mitsuba/{name}_{w}x{h}_{spp}{suffix}.f32'
    arr.tofile(path)
    print(f'{name} {mi.variant()} {w}x{h} spp={spp} seed={seed} {dt:.1f}s mean={arr.mean(axis=(0,1))} -> {path}')


if __name__ == '__main__':
    if sys.argv[1] == 'scenes':
        write_scenes()
    else:
        a = sys.argv[2:]
        mitsuba(a[0], int(a[1]), int(a[2]) if len(a) > 2 else 0, *(int(x) for x in a[3:5]))
