"""The rough conductor reference with the energy lost between microfacets put back.

Mitsuba's roughconductor follows one bounce on the microsurface and loses the rest. Renderers that compensate for it
(Turquin 2019: f * (1 + F0 * (1 - E) / E), which is f / E for a white metal) are brighter by 1 / E(view direction).
The furnace render of the same sphere under a white sky is E for each pixel, so the compensated reference is
lit / furnace.

usage: compensated.py [DIR]   (DIR holds the references, default out/mitsuba) -> DIR/conductor_lit_compensated.f32
"""
import os, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
d = sys.argv[1] if len(sys.argv) > 1 else f'{ROOT}/out/mitsuba'
lit = np.fromfile(f'{d}/conductor_lit_256x256_16384_s3.f32', dtype=np.float32)
furnace = np.fromfile(f'{d}/furnace_metal_256x256_16384_s3.f32', dtype=np.float32)
out = (lit / furnace).astype(np.float32)
out.tofile(f'{d}/conductor_lit_compensated.f32')
print(f'mean lit={lit.mean():.6f} compensated={out.mean():.6f} ({100 * (out.mean() / lit.mean() - 1):+.2f}%)')
