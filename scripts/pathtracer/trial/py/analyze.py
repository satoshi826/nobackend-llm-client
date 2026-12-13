"""Compares browser renders with the Mitsuba references. usage: analyze.py <browser>"""
import sys, os, json, hashlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
import flip_evaluator as flip

browser = sys.argv[1] if len(sys.argv) > 1 else 'chromium'
D = f'{ROOT}/out/{browser}'
SC = ['cornell', 'furnace_diffuse', 'furnace_metal', 'conductor_lit']


def ref(s, spp):
    seed = {64: 1, 4096: 2, 16384: 3}[spp]
    return load(f'{ROOT}/out/mitsuba/{s}_256x256_{spp}_s{seed}.f32')


def hdr_flip(r, t):
    m, mean, _ = flip.evaluate(r.astype(np.float32), t.astype(np.float32), 'HDR')
    return m, float(mean)


def sha(path):
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()[:12] if os.path.exists(path) else None


def maxdiff(a, b):
    pa, pb = f'{D}/{a}.f32', f'{D}/{b}.f32'
    if not (os.path.exists(pa) and os.path.exists(pb)):
        return None
    x, y = np.fromfile(pa, np.float32), np.fromfile(pb, np.float32)
    if x.size != y.size:
        return 'size differs'
    ident = bool(np.array_equal(x.view(np.uint32), y.view(np.uint32)))
    return {'bit_identical': ident, 'max_abs': float(np.abs(x - y).max()), 'differing_values': int((x != y).sum()), 'relMSE': relmse(x.reshape(-1, 4)[:, :3].astype(np.float64), y.reshape(-1, 4)[:, :3].astype(np.float64))}


out = {'accuracy': [], 'determinism': {}}
rows = []
for s in SC:
    R = ref(s, 16384)
    save_png(R, f'{ROOT}/out/png/{s}_mitsuba_16384.png')
    # Mitsuba's own noise floor at the same sample counts
    for spp in (64, 4096):
        m = ref(s, spp)
        _, f = hdr_flip(R, m)
        rows.append((s, 'mitsuba', spp, 'independent', relmse(m, R), f, m.mean(), R.mean()))
    for r in ('tgp', 'mu'):
        for tag, spp, smp in ((f'{r}_{s}_64_pcg', 64, 'pcg'), (f'{r}_det_a' if s == 'cornell' else f'{r}_{s}_64', 64, 'sobol'), (f'{r}_{s}_4096', 4096, 'sobol')):
            p = f'{D}/{tag}.f32'
            if not os.path.exists(p):
                rows.append((s, r, spp, smp, None, None, None, R.mean()))
                continue
            x = load(p)
            fm, f = hdr_flip(R, x)
            rows.append((s, r, spp, smp, relmse(x, R), f, x.mean(), R.mean()))
            if spp == 4096:
                save_png(x, f'{ROOT}/out/png/{s}_{r}_{browser}_4096.png')
                Image.fromarray((np.clip(fm, 0, 1) * 255).astype(np.uint8)).save(f'{ROOT}/out/png/{s}_{r}_{browser}_4096_flip.png')
                d = x - R
                # signed difference image: grey = equal, scaled x10
                save_png(0.5 + 5 * d / max(R.mean(), 1e-6) * 0.1 * 10 * 0.1, f'{ROOT}/out/png/{s}_{r}_{browser}_4096_diff.png')
                # region statistics for furnace scenes: centre of the sphere
                c = x[96:160, 96:160].mean()
                rc = R[96:160, 96:160].mean()
                out.setdefault('centre', {})[f'{r}_{s}'] = {'renderer': float(c), 'mitsuba': float(rc)}

print('| scene | renderer | spp | sampler | relMSE vs Mitsuba 16384 | HDR-FLIP | mean | Mitsuba mean | mean diff % |')
print('|---|---|---|---|---|---|---|---|---|')
for s, r, spp, smp, e, f, m, rm in rows:
    if e is None:
        print(f'| {s} | {r} | {spp} | {smp} | (no data) | | | | |')
    else:
        print(f'| {s} | {r} | {spp} | {smp} | {e:.2e} | {f:.4f} | {m:.5f} | {rm:.5f} | {100*(m-rm)/rm:+.2f} |')
    out['accuracy'].append({'scene': s, 'renderer': r, 'spp': spp, 'sampler': smp, 'relMSE': e, 'flip': f, 'mean': m, 'ref_mean': rm})

print()
pairs = [('tgp_det_a', 'tgp_det_b'), ('tgp_det_a', 'tgp_worker'), ('tgp_det_a', 'tgp_split_64k'), ('tgp_det_a', 'tgp_split_250k'), ('tgp_det_a', 'tgp_split_4m'), ('tgp_split_64k', 'tgp_split_4m'), ('tgp_det_a', 'tgp_mega'), ('tgp_det_a', 'tgp_seed5_a'), ('tgp_seed5_a', 'tgp_seed5_b'),
         ('mu_det_a', 'mu_det_b'), ('mu_det_a', 'mu_worker'), ('mu_det_a', 'mu_split_1'), ('mu_det_a', 'mu_split_32'), ('mu_det_a', 'mu_refine'), ('mu_det_a', 'mu_seed1000_a'), ('mu_seed1000_a', 'mu_seed1000_b')]
print('| pair | bit identical | values differing | max abs diff | relMSE between |')
print('|---|---|---|---|---|')
for a, b in pairs:
    d = maxdiff(a, b)
    out['determinism'][f'{a} vs {b}'] = d
    if isinstance(d, dict):
        print(f"| {a} vs {b} | {d['bit_identical']} | {d['differing_values']} | {d['max_abs']:.3g} | {d['relMSE']:.2e} |")
    else:
        print(f'| {a} vs {b} | {d} | | | |')
print()
print(json.dumps(out.get('centre', {}), indent=1))
json.dump(out, open(f'{ROOT}/out/analysis_{browser}.json', 'w'), indent=1)
