import { describe, expect, it } from 'vitest';
import { evalBsdf, sampleBsdf, type Surface } from './cpu/bsdf.ts';
import { renderCpu, type Strategy } from './cpu/render.ts';
import { Tracer } from './cpu/trace.ts';
import { prepareScene, readTables, TRIANGLE_WORDS } from './prepare.ts';
import { hash32, pixelKey, random } from './rng.ts';
import type { RenderOptions, Scene } from './scene.ts';
import { cornell, furnace } from './test-scenes.ts';
import { at, type Vec3 } from './vec.ts';

// The statistical checks pass with other seeds too (tried: 1, 100, 200, 300)
const SEED = 1;
const OPTIONS: RenderOptions = { width: 24, height: 24, samples: 16, maxBounces: 16, rrStart: 8, seed: SEED, frame: 0, masking: 'correlated' };

/** The mean of r, g and b over the image */
function mean(pixels: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) sum += at(pixels, i) + at(pixels, i + 1) + at(pixels, i + 2);
  return sum / ((pixels.length / 4) * 3);
}

describe('random numbers', () => {
  it('are the same bits everywhere: the WGSL copy is checked against these', () => {
    expect([hash32(0), hash32(1), hash32(0xffffffff)]).toEqual([0, 2261973619, 2578835075]);
    expect(pixelKey(1, 2, 3)).toBe(2976016819);
    expect(random(pixelKey(1, 2, 3), 4, 5)).toBe(14095035 / 0x1000000);
  });

  it('fill [0, 1) evenly', () => {
    let sum = 0;
    const n = 100000;
    for (let i = 0; i < n; i++) {
      const u = random(pixelKey(7, 0, i % 1000), i >> 10, i % 13);
      expect(u >= 0 && u < 1).toBe(true);
      sum += u;
    }
    expect(sum / n).toBeCloseTo(0.5, 2);
  });
});

describe('traversal', () => {
  // Random triangles in two meshes; the second is placed twice, once turned and moved
  const u = (i: number): number => random(99, 0, i);
  const mesh = (seed: number, count: number): Float32Array => Float32Array.from({ length: count * 9 }, (_, i) => u(seed + Math.floor(i / 9) * 3 + (i % 3)) * 4 - 2 + (u(seed + 7919 + i) - 0.5) * 0.6);
  const turned = new Float32Array([0, -1, 0, 3, 1, 0, 0, -1, 0, 0, 1, 0.5]);
  const scene: Scene = {
    meshes: [{ positions: mesh(0, 300) }, { positions: mesh(5000, 40) }],
    materials: [{ baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0] }],
    instances: [
      { mesh: 0, material: 0 },
      { mesh: 1, material: 0 },
      { mesh: 1, material: 0, transform: turned }
    ],
    environment: [0, 0, 0]
  };
  const prepared = prepareScene(scene);
  const tracer = new Tracer(prepared);

  /** The nearest hit by trying every triangle of every instance, in world space */
  function bruteForce(o: Vec3, d: Vec3): number {
    let best = Infinity;
    for (const instance of scene.instances) {
      const p = scene.meshes[instance.mesh]!.positions;
      const m = instance.transform ?? new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
      const corner = (i: number): Vec3 => {
        const [x, y, z] = [at(p, i), at(p, i + 1), at(p, i + 2)];
        const row = (r: number): number => at(m, r) * x + at(m, r + 1) * y + at(m, r + 2) * z + at(m, r + 3);
        return [row(0), row(4), row(8)];
      };
      for (let t = 0; t < p.length; t += 9) {
        const [a, b, c] = [corner(t), corner(t + 3), corner(t + 6)];
        const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
        const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
        const pv = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]] as const;
        const det = e1[0] * pv[0] + e1[1] * pv[1] + e1[2] * pv[2];
        const s = [o[0] - a[0], o[1] - a[1], o[2] - a[2]] as const;
        const bu = (s[0] * pv[0] + s[1] * pv[1] + s[2] * pv[2]) / det;
        const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]] as const;
        const bv = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det;
        const dist = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
        if (bu >= 0 && bv >= 0 && bu + bv <= 1 && dist > readTables(prepared.tables).epsilon && dist < best) best = dist;
      }
    }
    return best;
  }

  it('finds the hit that trying every triangle finds', () => {
    let hits = 0;
    for (let i = 0; i < 800; i++) {
      const o: Vec3 = [u(20000 + i * 6) * 10 - 5, u(20001 + i * 6) * 10 - 5, u(20002 + i * 6) * 10 - 5];
      const t: Vec3 = [u(20003 + i * 6) * 4 - 2 - o[0], u(20004 + i * 6) * 4 - 2 - o[1], u(20005 + i * 6) * 4 - 2 - o[2]];
      const len = Math.hypot(...t);
      const d: Vec3 = [t[0] / len, t[1] / len, t[2] / len];
      const expected = bruteForce(o, d);
      const hit = tracer.closest(o, d, Infinity, 0xffffffff, 0xffffffff);
      if (expected === Infinity) expect(hit).toBeNull();
      else {
        hits++;
        expect(hit?.t).toBeCloseTo(expected, 4);
        expect(tracer.occluded(o, d, expected * 1.001, 0xffffffff, 0xffffffff)).toBe(true);
        expect(tracer.occluded(o, d, expected * 0.999, 0xffffffff, 0xffffffff)).toBe(false);
      }
    }
    expect(hits).toBeGreaterThan(200);
  });

  it('holds every triangle once', () => {
    expect(prepared.triangles.length / TRIANGLE_WORDS).toBe(340);
  });
});

describe('the surface', () => {
  const surfaces: Surface[] = [
    { baseColor: [1, 1, 1], metallic: 1, alpha: 0.25, separable: false },
    { baseColor: [1, 1, 1], metallic: 1, alpha: 0.25, separable: true },
    { baseColor: [0.9, 0.5, 0.2], metallic: 1, alpha: 0.04, separable: false },
    { baseColor: [0.8, 0.6, 0.4], metallic: 0.4, alpha: 0.5, separable: false },
    { baseColor: [1, 1, 1], metallic: 0, alpha: 1, separable: false }
  ];
  const directions: Vec3[] = [
    [0, 0, 1],
    [0.6, 0, 0.8],
    [0.3, -0.9, Math.sqrt(1 - 0.09 - 0.81)]
  ];

  it('is sampled with the density it reports, and reflects no more than it gets', () => {
    const n = 60000;
    for (const [si, s] of surfaces.entries()) {
      for (const [di, wo] of directions.entries()) {
        // The reflectance two ways: directions drawn evenly, and directions drawn by sampleBsdf
        let even = 0;
        let sampled = 0;
        let density = 0;
        for (let i = 0; i < n; i++) {
          const key = pixelKey(si, di, i);
          const z = random(key, 0, 0);
          const r = Math.sqrt(1 - z * z);
          const phi = 2 * Math.PI * random(key, 0, 1);
          const e = evalBsdf(s, wo, [r * Math.cos(phi), r * Math.sin(phi), z]);
          even += e.value[1] * 2 * Math.PI;
          density += e.pdf * 2 * Math.PI;
          const wi = sampleBsdf(s, wo, random(key, 0, 2), random(key, 0, 3), random(key, 0, 4));
          if (!wi) continue;
          const b = evalBsdf(s, wo, wi);
          if (b.pdf > 0) sampled += b.value[1] / b.pdf;
        }
        even /= n;
        sampled /= n;
        density /= n;
        expect(Math.abs(even - sampled) / sampled, `surface ${si}, direction ${di}`).toBeLessThan(s.alpha < 0.1 ? 0.2 : 0.02);
        expect(sampled).toBeLessThanOrEqual(1.0001);
        // The density sums to the share of sampled directions that stay above the surface: at most 1
        expect(density).toBeLessThanOrEqual(s.alpha < 0.1 ? 1.2 : 1.02);
      }
    }
    // A white diffuse surface gives back everything
    const white = evalBsdf(surfaces[4]!, [0, 0, 1], [0.6, 0, 0.8]);
    expect(white.value[0] / white.pdf).toBeCloseTo(1, 12);
  });
});

describe('the reference renderer', () => {
  it('cannot tell a white sphere from the white sky around it', () => {
    const { scene, camera } = furnace('diffuse', 64, 32);
    // Shaded flat, every path leaves the sphere for the sky: each sample is 1
    const flat: Scene = { ...scene, meshes: scene.meshes.map((mesh) => ({ positions: mesh.positions })) };
    const { pixels, dropped } = renderCpu(prepareScene(flat), camera, OPTIONS);
    expect(dropped).toBe(0);
    for (let i = 0; i < pixels.length; i++) expect(at(pixels, i)).toBeCloseTo(1, 6);
    // With the sphere's own normals a direction chosen about the normal can point below the triangle; the path ends
    // there, as Mitsuba's does in effect, and that light is lost: a little, and never a gain
    const smooth = mean(renderCpu(prepareScene(scene), camera, OPTIONS).pixels);
    expect(smooth).toBeGreaterThan(0.995);
    expect(smooth).toBeLessThanOrEqual(1 + 1e-6);
  });

  it('loses some light on a white metal sphere, and never gains any', () => {
    const { scene, camera } = furnace('metal', 64, 32);
    const { pixels } = renderCpu(prepareScene(scene), camera, OPTIONS);
    const centre = at(pixels, (12 * 24 + 12) * 4);
    expect(centre).toBeGreaterThan(0.8);
    expect(centre).toBeLessThan(1);
  });

  it('gathers the same light whichever way it looks for the lights', () => {
    const { scene, camera } = cornell();
    const prepared = prepareScene(scene);
    // Eight renders with different seeds for each way: their spread says how far two ways may differ by chance
    const of = (strategy: Strategy): { mean: number; error: number } => {
      const means = Array.from({ length: 8 }, (_, seed) => mean(renderCpu(prepared, camera, { ...OPTIONS, width: 16, height: 16, samples: 6, seed: seed + SEED }, strategy).pixels));
      const m = means.reduce((a, b) => a + b) / means.length;
      return { mean: m, error: Math.sqrt(means.reduce((a, b) => a + (b - m) ** 2, 0) / (means.length - 1) / means.length) };
    };
    const mis = of('mis');
    expect(mis.mean).toBeGreaterThan(0.1);
    for (const strategy of ['light', 'bsdf'] as const) {
      const other = of(strategy);
      expect(Math.abs(other.mean - mis.mean) / Math.hypot(other.error, mis.error), strategy).toBeLessThan(4);
    }
  });

  it('gives a pixel the same value whether it is rendered alone or with the rest', () => {
    const { scene, camera } = cornell();
    const prepared = prepareScene(scene);
    const options = { ...OPTIONS, samples: 2 };
    const whole = renderCpu(prepared, camera, options).pixels;
    const part = renderCpu(prepared, camera, options, 'mis', 100, 140).pixels;
    expect(Array.from(part)).toEqual(Array.from(whole.subarray(400, 560)));
    expect(Array.from(renderCpu(prepared, camera, { ...options, seed: 2 }).pixels)).not.toEqual(Array.from(whole));
  });

  it('renders an instance that is moved as the same mesh made in that place', () => {
    const { scene, camera } = cornell();
    const moved: Scene = {
      ...scene,
      meshes: scene.meshes.map((mesh) => ({ positions: mesh.positions.map((x, i) => (i % 3 === 0 ? x - 5 : i % 3 === 2 ? x * 2 : x)) })),
      instances: scene.instances.map((instance) => ({ ...instance, transform: new Float32Array([1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 0.5, 0]) }))
    };
    const options = { ...OPTIONS, samples: 4 };
    const a = mean(renderCpu(prepareScene(scene), camera, options).pixels);
    const b = mean(renderCpu(prepareScene(moved), camera, options).pixels);
    expect(Math.abs(a - b) / a).toBeLessThan(0.01);
  });
});
