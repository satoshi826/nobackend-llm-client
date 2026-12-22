import { describe, expect, it, vi } from 'vitest';
import { filmF0 } from './iridescence.ts';
import { albedoAt, albedoTable, dielectric, glassAt, glassTable, sheenAlbedoAt } from './albedo.ts';
import { evalBsdf, layerF0, sampleBsdf, thinAlpha, thinWall, type Surface } from './cpu/bsdf.ts';
import { leafItems, NODE, NODE_WORDS } from './bvh.ts';
import { extractCamera, extractScene, SUN_ANGLE, type ObjectLike } from './extract.ts';
import { diffuseTransmission, nodeVisibility, roughnessOf, scatter, specularGlossiness, type ParserLike } from './gltf-plugins.ts';
import { renderCpu, type Strategy } from './cpu/render.ts';
import { Tracer } from './cpu/trace.ts';
import { EMITTER, LIGHT_WORDS, MATERIAL, MATERIAL_WORDS, PUNCTUAL, TRIANGLE_WORDS } from './layout.ts';
import { chooseLight, halfMean, judgedAt, judgedLight, judgedRows, LIGHT_CHOSEN_AT, LIGHT_HALF } from './gpu/light.ts';
import { EYE_GROUP, layoutEntries, LIGHT_GROUP, SCENE_GROUP } from './gpu/wgsl/bindings.ts';
import { ballsAround, CAUSTIC_BALLS, FEATURE_AREA, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_COAT, FEATURE_PANES, FEATURE_UV_TRANSFORM, FEATURE_PUNCTUAL, FEATURE_SIDES, FEATURE_SPECULAR, FEATURE_TINT, prepareScene, readTables, SKY_LAMP_PEAK, LEAST_ALPHA, SMOOTH_TAIL } from './prepare.ts';
import { punctualAt, spotShare } from './punctual.ts';
import { hash32, independent as random, pixelKey, sobol } from './rng.ts';
import type { Camera, RenderOptions, Scene, Wrap } from './scene.ts';
import { environmentPdf, environmentRadiance, environmentTable, packColor, sampleEnvironment, unpackColor } from './environment.ts';
import { cornell, furnace, furnaceAll, lampsLit, materials, skyMap } from './test-scenes.ts';
import { WAVELENGTHS } from './spectrum.ts';
import { sampleTexture } from './texture.ts';
import { at, type Vec3 } from './vec.ts';

// The statistical checks pass with other seeds too (tried: 1, 100, 200, 300)
const SEED = 1;
const OPTIONS: RenderOptions = { width: 24, height: 24, samples: 16, maxBounces: 16, rrStart: 8, seed: SEED, frame: 0 };

/** The mean of r, g and b over the image */
function mean(pixels: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) sum += at(pixels, i) + at(pixels, i + 1) + at(pixels, i + 2);
  return sum / ((pixels.length / 4) * 3);
}

describe('random numbers', () => {
  it('spreads a pixel\'s Sobol samples evenly: one in each interval, one in each cell of a square', () => {
    for (const key of [1, 12345, 0xdeadbeef]) {
      for (const first of [0, 4, 8, 16]) {
        const cells = new Set<number>();
        const intervals = new Set<number>();
        for (let sample = 0; sample < 256; sample++) {
          const x = sobol(key, sample, first);
          const y = sobol(key, sample, first + 1);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThan(1);
          cells.add(Math.floor(x * 16) * 16 + Math.floor(y * 16));
          intervals.add(Math.floor(x * 256));
        }
        expect(cells.size).toBe(256);
        expect(intervals.size).toBe(256);
      }
    }
    // Pixels and groups of dimensions do not share their points
    expect(sobol(1, 0, 0)).not.toBe(sobol(2, 0, 0));
    expect(sobol(1, 5, 0)).not.toBe(sobol(1, 5, 4));
    // The shader gives these same bits (scripts/pathtracer/probe.ts)
    expect(sobol(pixelKey(1, 2, 3), 4, 5)).toBe(12518949 / 0x1000000);
  });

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
  // Random triangles in three meshes; the second is placed twice, once turned and moved; the third has long
  // triangles among small ones, which its tree cuts
  const u = (i: number): number => random(99, 0, i);
  const mesh = (seed: number, count: number): Float32Array => Float32Array.from({ length: count * 9 }, (_, i) => u(seed + Math.floor(i / 9) * 3 + (i % 3)) * 4 - 2 + (u(seed + 7919 + i) - 0.5) * 0.6);
  const mixed = Float32Array.from({ length: 200 * 9 }, (_, i) => {
    const t = Math.floor(i / 9);
    return u(9000 + t * 3 + (i % 3)) * 4 - 2 + (u(9000 + 7919 + i) - 0.5) * (t % 10 === 0 ? 5 : 0.2);
  });
  const turned = new Float32Array([0, -1, 0, 3, 1, 0, 0, -1, 0, 0, 1, 0.5]);
  const scene: Scene = {
    meshes: [{ positions: mesh(0, 300) }, { positions: mesh(5000, 40) }, { positions: mixed }],
    materials: [{ baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0] }],
    instances: [
      { mesh: 0, material: 0 },
      { mesh: 1, material: 0 },
      { mesh: 1, material: 0, transform: turned },
      { mesh: 2, material: 0 }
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

  it('holds every triangle once, and the leaves name a long one more than once', () => {
    expect(prepared.triangles.length / TRIANGLE_WORDS).toBe(540);
    const words = new Uint32Array(prepared.nodes);
    let named = 0;
    for (let node = 0; node < words.length / NODE_WORDS; node++) {
      const count = at(words, node * NODE_WORDS + NODE.count);
      if (count > 0) named += leafItems(at(words, node * NODE_WORDS + NODE.link), count).length;
    }
    // The four instances in the scene's tree, the triangles in the meshes' trees
    expect(named).toBeGreaterThan(4 + 540);
  });
});

describe('the thin film', () => {
  it('leaves the surface as it is where it has no thickness, and stays between nothing and everything', () => {
    // Seen head-on (within 0.01: the formula keeps a trace of the film's far side)
    filmF0(1, [0.04, 0.5, 0.9], 1.3, 0).forEach((x, c) => expect(Math.abs(x - ([0.04, 0.5, 0.9][c] ?? 0))).toBeLessThan(0.01));
    for (const cos of [1, 0.7, 0.3]) {
      for (const thickness of [100, 250, 400, 700]) {
        const made = filmF0(cos, [0.04, 0.04, 0.04], 1.3, thickness);
        made.forEach((x) => expect(x >= 0 && x <= 1).toBe(true));
      }
    }
    // A film of 400 nm colours a surface that reflects 4%: its three differ
    const [r, g, b] = filmF0(1, [0.04, 0.04, 0.04], 1.3, 400);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeGreaterThan(0.01);
  });
});

describe('a thin wall of glass', () => {
  it('reflects and lets through what a slab of two boundaries does, with the bounces between them', () => {
    for (const cos of [1, 0.5, 0.1]) {
      // Clear: 2F / (1 + F) and (1 − F) / (1 + F), all of the light
      const f = dielectric(cos, 1.5);
      const clear = thinWall([1, 1, 1], cos, 1.5);
      expect(clear.reflected[0]).toBeCloseTo((2 * f) / (1 + f), 6);
      expect(clear.through[0]).toBeCloseTo((1 - f) / (1 + f), 6);
      expect(clear.chance).toBeCloseTo((2 * f) / (1 + f), 6);
      // Tinted: less of both, and never more than the clear slab's share over the chance it is picked with
      const tinted = thinWall([0.2, 0.5, 0.9], cos, 1.5);
      tinted.through.forEach((t, c) => {
        expect(t + (tinted.reflected[c] ?? 0)).toBeLessThan(1);
        expect(t / (1 - tinted.chance)).toBeLessThanOrEqual(1);
        expect((tinted.reflected[c] ?? 0) / tinted.chance).toBeLessThanOrEqual(1);
      });
    }
    // Head-on, the light that crosses once is tinted by the base colour
    const f = dielectric(1, 1.5);
    expect(thinWall([0.5, 0.5, 0.5], 1, 1.5).through[0]).toBeCloseTo((0.5 * (1 - f) * (1 - f)) / (1 - f * f * 0.25), 6);
  });
});

describe('the surface', () => {
  const opaque = { transmission: 0, eta: 1.5, thin: false };
  const listed: (Partial<Surface> & Pick<Surface, 'baseColor' | 'metallic' | 'alpha' | 'specular' | 'mitsuba'>)[] = [
    { baseColor: [1, 1, 1], metallic: 1, alpha: 0.25, specular: 0, mitsuba: false },
    { baseColor: [1, 1, 1], metallic: 1, alpha: 0.25, specular: 0, mitsuba: true },
    { baseColor: [0.9, 0.5, 0.2], metallic: 1, alpha: 0.04, specular: 0, mitsuba: false },
    { baseColor: [0.8, 0.6, 0.4], metallic: 0.4, alpha: 0.5, specular: 0, mitsuba: false },
    { baseColor: [1, 1, 1], metallic: 0, alpha: 1, specular: 0, mitsuba: false },
    // With the shiny layer over the diffuse part
    { baseColor: [1, 1, 1], metallic: 0, alpha: 0.09, specular: 1, mitsuba: false },
    { baseColor: [0.2, 0.5, 0.8], metallic: 0.3, alpha: 0.25, specular: 1, mitsuba: false },
    { baseColor: [0, 0, 0], metallic: 0, alpha: 0.5, specular: 0.5, mitsuba: false },
    // A clear coat: smooth over white, rough over a metal, at half strength over a tinted layer, over glass
    { baseColor: [1, 1, 1], metallic: 0, alpha: 1, specular: 0, mitsuba: false, coat: { strength: 1, alpha: 0.04, once: 0, edge: 0 } },
    { baseColor: [1, 1, 1], metallic: 1, alpha: 0.25, specular: 0, mitsuba: false, coat: { strength: 1, alpha: 0.36, once: 0, edge: 0 } },
    { baseColor: [0.1, 0.1, 0.1], metallic: 0, alpha: 0.3, specular: 1, f0: layerF0(1, 1.5, [1, 0.5, 0.2]), mitsuba: false, coat: { strength: 0.5, alpha: 0.16, once: 0, edge: 0 } },
    { baseColor: [1, 1, 1], metallic: 0, alpha: 0.25, specular: 1, mitsuba: false, transmission: 1, eta: 1.5, thin: false, coat: { strength: 1, alpha: 0.09, once: 0, edge: 0 } },
    // Sheen: white over white, tinted over a dark layered surface, smooth over a metal, under a coat
    { baseColor: [1, 1, 1], metallic: 0, alpha: 1, specular: 0, mitsuba: false, sheen: { color: [1, 1, 1], roughness: 0.5, albedo: 0 } },
    { baseColor: [0.1, 0.2, 0.3], metallic: 0, alpha: 0.25, specular: 1, mitsuba: false, sheen: { color: [0.9, 0.5, 0.2], roughness: 0.9, albedo: 0 } },
    { baseColor: [1, 1, 1], metallic: 1, alpha: 0.25, specular: 0, mitsuba: false, sheen: { color: [1, 1, 1], roughness: 0.2, albedo: 0 } },
    { baseColor: [1, 1, 1], metallic: 0, alpha: 1, specular: 0, mitsuba: false, sheen: { color: [1, 1, 1], roughness: 0.7, albedo: 0 }, coat: { strength: 1, alpha: 0.16, once: 0, edge: 0 } },
    // Facets rougher along x: a metal, a layered dielectric and glass
    { baseColor: [1, 1, 1], metallic: 1, alpha: 0.2, alphaX: 0.7, specular: 0, mitsuba: false },
    { baseColor: [0.5, 0.5, 0.5], metallic: 0, alpha: 0.25, alphaX: 0.5, specular: 1, mitsuba: false },
    { baseColor: [1, 1, 1], metallic: 0, alpha: 0.3, alphaX: 0.6, specular: 1, mitsuba: false, transmission: 1, eta: 1.5, thin: false },
    // A metal whose reflection a thin film has made another colour than its base
    { baseColor: [1, 1, 1], metallic: 1, alpha: 0.5, specular: 0, mitsuba: false, mirror: [0.9, 0.3, 0.6] },
    // The layer tinted, with an index of refraction of its own, and both on Mitsuba's surface
    { baseColor: [0.7, 0.7, 0.7], metallic: 0, alpha: 0.16, specular: 1, f0: layerF0(1, 1.5, [1, 0.4, 0.1]), mitsuba: false },
    { baseColor: [0.3, 0.6, 0.9], metallic: 0.2, alpha: 0.36, specular: 0.8, f0: layerF0(0.8, 2.2), mitsuba: false },
    { baseColor: [0.5, 0.5, 0.5], metallic: 0, alpha: 0.25, specular: 1, f0: layerF0(1, 1.8, [0.2, 1, 0.6]), mitsuba: true },
    // Glass: seen from outside and from inside, a thin wall, as Mitsuba draws it, and mixed with the other parts
    { baseColor: [1, 1, 1], metallic: 0, alpha: 0.25, specular: 1, mitsuba: false, transmission: 1, eta: 1.5, thin: false },
    { baseColor: [1, 1, 1], metallic: 0, alpha: 0.64, specular: 1, mitsuba: false, transmission: 1, eta: 1 / 1.5, thin: false },
    { baseColor: [1, 1, 1], metallic: 0, alpha: 0.25, specular: 1, mitsuba: false, transmission: 1, eta: 1.5, thin: true },
    { baseColor: [1, 1, 1], metallic: 0, alpha: 0.25, specular: 1, mitsuba: true, transmission: 1, eta: 1.33, thin: false },
    { baseColor: [0.9, 0.6, 0.3], metallic: 0.2, alpha: 0.36, specular: 1, mitsuba: false, transmission: 0.6, eta: 1 / 1.7, thin: false }
  ];
  const surfaces = listed.map((surface) => ({ ...opaque, f0: layerF0(surface.specular), ...surface }));
  const directions: Vec3[] = [
    [0, 0, 1],
    [0.6, 0, 0.8],
    [0.3, -0.9, Math.sqrt(1 - 0.09 - 0.81)]
  ];
  /** The surface with what its facets send back towards wo */
  const seen = (material: Omit<Surface, 'once' | 'edge' | 'mean' | 'through'>, wo: Vec3): Surface => {
    // With two alphas the tables are read at the roughness whose alpha squared is the mean of their squares
    const rough = material.alphaX === undefined ? Math.sqrt(material.alpha) : Math.sqrt(Math.sqrt(0.5 * (material.alphaX ** 2 + material.alpha ** 2)));
    const [once, edge, mean] = albedoAt(albedoTable(), 0, wo[2], rough);
    const ior = Math.max(material.eta, 1 / material.eta);
    const [coatOnce, coatEdge] = albedoAt(albedoTable(), 0, wo[2], Math.sqrt(material.coat?.alpha ?? 1));
    const coat = material.coat && { ...material.coat, once: coatOnce, edge: coatEdge };
    const sheen = material.sheen && { ...material.sheen, albedo: sheenAlbedoAt(albedoTable(), 0, wo[2], Math.max(material.sheen.roughness, 0.07)) };
    return { ...material, coat, sheen, once, edge, mean, through: material.thin ? at(albedoAt(albedoTable(), 0, wo[2], Math.sqrt(thinAlpha(material.alpha, material.eta))), 0) : glassAt(glassTable(), 0, wo[2], rough, ior, material.eta < 1) };
  };
  it('is sampled with the density it reports, and reflects no more than it gets', () => {
    const n = 60000;
    for (const [si, material] of surfaces.entries()) {
      for (const [di, wo] of directions.entries()) {
        const s = seen(material, wo);
        // The reflectance two ways: directions drawn evenly, and directions drawn by sampleBsdf
        let even = 0;
        let sampled = 0;
        let density = 0;
        // What comes back of the light: through glass radiance scales by the square of the indices' ratio, undone here
        let back = 0;
        for (let i = 0; i < n; i++) {
          const key = pixelKey(si, di, i);
          const z = 2 * random(key, 0, 0) - 1;
          const r = Math.sqrt(1 - z * z);
          const phi = 2 * Math.PI * random(key, 0, 1);
          const e = evalBsdf(s, wo, [r * Math.cos(phi), r * Math.sin(phi), z]);
          even += e.value[1] * 4 * Math.PI;
          density += e.pdf * 4 * Math.PI;
          const wi = sampleBsdf(s, wo, random(key, 0, 2), random(key, 0, 3), random(key, 0, 4));
          if (!wi) continue;
          const b = evalBsdf(s, wo, wi);
          if (b.pdf > 0) sampled += b.value[1] / b.pdf;
          if (b.pdf > 0) back += (b.value[1] / b.pdf) * (wi[2] < 0 && !s.thin ? s.eta * s.eta : 1);
        }
        even /= n;
        sampled /= n;
        density /= n;
        back /= n;
        const sharp = s.alpha < 0.1 || s.transmission > 0 || (s.coat?.alpha ?? 1) < 0.1;
        expect(Math.abs(even - sampled) / sampled, `surface ${si}, direction ${di}`).toBeLessThan(sharp ? 0.2 : 0.02);
        // (With two alphas the tables are read for one roughness between them, as three-gpu-pathtracer reads its own:
        // some light is gained or lost, the more the further apart the two are)
        expect(back, `surface ${si}, direction ${di}`).toBeLessThanOrEqual(s.alphaX === undefined ? 1.01 : 1.1);
        // White glass gives back all it gets
        if (s.transmission === 1 && !s.mitsuba) expect(back, `surface ${si}, direction ${di}`).toBeGreaterThan(s.alphaX === undefined ? 0.99 : 0.9);
        // And so does a clear coat over white
        if (s.coat && s.baseColor[1] === 1) expect(back, `surface ${si}, direction ${di}`).toBeGreaterThan(0.99);
        // And white sheen over white that is not a metal (the table's sheen is weighed between its entries)
        if (s.sheen && s.metallic === 0 && s.baseColor[1] === 1) expect(back, `surface ${si}, direction ${di}`).toBeGreaterThan(0.98);
        // The density sums to the share of sampled directions that stay above the surface: at most 1
        expect(density).toBeLessThanOrEqual(sharp ? 1.2 : 1.02);
      }
    }
    // A white diffuse surface gives back everything
    const white = evalBsdf(seen(surfaces[4]!, [0, 0, 1]), [0, 0, 1], [0.6, 0, 0.8]);
    expect(white.value[0] / white.pdf).toBeCloseTo(1, 12);
  });

  it('has no facets beyond SMOOTH_TAIL alphas at the least alpha, and still gives back what it gets', () => {
    // A white mirror and white glass, as smooth as a surface is drawn
    const smoothest = [
      { ...opaque, f0: layerF0(0), baseColor: [1, 1, 1] as const, metallic: 1, alpha: LEAST_ALPHA, specular: 0, mitsuba: false },
      { ...opaque, f0: layerF0(1), baseColor: [1, 1, 1] as const, metallic: 0, alpha: LEAST_ALPHA, specular: 1, mitsuba: false, transmission: 1, eta: 1.5, thin: false }
    ];
    const n = 60000;
    for (const [si, material] of smoothest.entries()) {
      for (const [di, wo] of directions.entries()) {
        const s = seen(material, wo);
        let back = 0;
        let beyond = 0;
        for (let i = 0; i < n; i++) {
          const key = pixelKey(100 + si, di, i);
          const wi = sampleBsdf(s, wo, random(key, 0, 2), random(key, 0, 3), random(key, 0, 4));
          if (!wi) continue;
          const b = evalBsdf(s, wo, wi);
          if (!(b.pdf > 0)) continue;
          if (b.value[1] === 0) beyond++;
          back += (b.value[1] / b.pdf) * (wi[2] < 0 ? s.eta * s.eta : 1);
        }
        // GGX draws 1 direction in 1 + SMOOTH_TAIL² by a facet beyond: it carries nothing, and the rest make up for it
        expect(beyond / n, `surface ${si}, direction ${di}`).toBeGreaterThan(0.5 / (1 + SMOOTH_TAIL * SMOOTH_TAIL));
        expect(beyond / n, `surface ${si}, direction ${di}`).toBeLessThan(1.5 / (1 + SMOOTH_TAIL * SMOOTH_TAIL));
        expect(back / n, `surface ${si}, direction ${di}`).toBeGreaterThan(0.99);
        expect(back / n, `surface ${si}, direction ${di}`).toBeLessThan(1.01);
      }
    }
    // Seen head-on, the mirror direction of a facet that leans by 9 alphas and of one that leans by 11
    const mirror = seen(smoothest[0]!, [0, 0, 1]);
    const leaning = (alphas: number): Vec3 => [Math.sin(2 * Math.atan(alphas * LEAST_ALPHA)), 0, Math.cos(2 * Math.atan(alphas * LEAST_ALPHA))];
    expect(evalBsdf(mirror, [0, 0, 1], leaning(9)).value[1]).toBeGreaterThan(0);
    const cut = evalBsdf(mirror, [0, 0, 1], leaning(11));
    expect(cut.value[1]).toBe(0);
    expect(cut.pdf).toBeGreaterThan(0);
    // A rougher surface keeps GGX's facets
    expect(evalBsdf({ ...mirror, alpha: 2 * LEAST_ALPHA }, [0, 0, 1], leaning(30)).value[1]).toBeGreaterThan(0);
    // A clear coat as smooth, over black: the same
    const coated = seen({ ...opaque, f0: layerF0(0), baseColor: [0, 0, 0], metallic: 0, alpha: 1, specular: 0, mitsuba: false, coat: { strength: 1, alpha: LEAST_ALPHA, once: 0, edge: 0 } }, [0, 0, 1]);
    expect(evalBsdf(coated, [0, 0, 1], leaning(9)).value[1]).toBeGreaterThan(0);
    expect(evalBsdf(coated, [0, 0, 1], leaning(11)).value[1]).toBe(0);
  });
});

describe('the reference renderer', () => {
  it('cannot tell a white sphere from the white sky around it', () => {
    const { scene, camera } = furnace('diffuse', 64, 32);
    // Shaded flat or with the sphere's own normals, every path leaves the sphere for the sky: each sample is 1
    const flat: Scene = { ...scene, meshes: scene.meshes.map((mesh) => ({ positions: mesh.positions })) };
    for (const each of [flat, scene]) {
      const { pixels, dropped } = renderCpu(prepareScene(each), camera, OPTIONS);
      expect(dropped).toBe(0);
      for (let i = 0; i < pixels.length; i++) expect(at(pixels, i)).toBeCloseTo(1, 6);
    }
    // As Mitsuba draws it, a direction chosen about the sphere's own normal that points below the triangle ends the
    // path, and that light is lost: a little, and never a gain
    const lossy = mean(renderCpu(prepareScene(scene), camera, { ...OPTIONS, surface: 'mitsuba' }).pixels);
    expect(lossy).toBeGreaterThan(0.995);
    expect(lossy).toBeLessThan(1);
  });

  it('loses no light and gains none: white spheres of every kind and a floor with a tilted normal are the white sky', () => {
    const { scene, camera } = furnaceAll(48, 24);
    // The two glass spheres made opaque, the layer plain and no clear coat: the reference draws none of these
    scene.materials = scene.materials.map((material) => ({ ...material, transmission: 0, specularColor: undefined, ior: undefined, clearcoat: undefined, sheenColor: undefined }));
    const options = { ...OPTIONS, width: 32, height: 32, samples: 64 };
    const kept = renderCpu(prepareScene(scene), camera, options).pixels;
    expect(Math.abs(mean(kept) - 1)).toBeLessThan(0.003);
    // Each sphere and the floor, as blocks of 8×8 pixels: none darker or brighter than noise allows
    for (let block = 0; block < 16; block++) {
      let sum = 0;
      for (let p = 0; p < 64; p++) sum += at(kept, (((block >> 2) * 8 + (p >> 3)) * 32 + (block & 3) * 8 + (p & 7)) * 4);
      expect(Math.abs(sum / 64 - 1), `block ${block}`).toBeLessThan(0.02);
    }
    // As Mitsuba draws surfaces, light is lost
    expect(mean(renderCpu(prepareScene(scene), camera, { ...options, surface: 'mitsuba' }).pixels)).toBeLessThan(0.99);
  });

  it.each([
    ['the Cornell box', cornell],
    ['the box with textures, a shiny layer and a textured light', materials]
  ])('gathers the same light whichever way it looks for the lights: %s', (_, make) => {
    const { scene, camera } = make();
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

describe('textures', () => {
  /** A square before the origin (z = -1, x and y in 0..1, u = x, v = 1 - y) carrying a 2×2 texture */
  const square = (wrap: Wrap, alphaCutoff?: number): Scene => ({
    meshes: [{ positions: new Float32Array([0, 0, -1, 1, 0, -1, 1, 1, -1, 0, 0, -1, 1, 1, -1, 0, 1, -1]), uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0]) }],
    materials: [{ baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0], baseColorTexture: 0, alphaCutoff }],
    instances: [{ mesh: 0, material: 0 }],
    // Top row: black, white. Bottom row: sRGB 188 (half as bright as white), white with alpha 0.
    textures: [{ width: 2, height: 2, data: new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 188, 188, 188, 255, 255, 255, 255, 0]), wrapU: wrap, wrapV: wrap }],
    environment: [0, 0, 0]
  });

  it("gives a pixel's own colour at its middle, decoded from sRGB, and weighs the four around a point", () => {
    const prepared = prepareScene(square('clamp'));
    const tables = readTables(prepared.tables);
    expect(sampleTexture(prepared, tables, 0, 0.25, 0.25)).toEqual([0, 0, 0, 1]);
    expect(sampleTexture(prepared, tables, 0, 0.75, 0.25)).toEqual([1, 1, 1, 1]);
    expect(sampleTexture(prepared, tables, 0, 0.25, 0.75)[0]).toBeCloseTo(0.5, 2);
    // Half-way between black and white the light is halved, not the byte
    expect(sampleTexture(prepared, tables, 0, 0.5, 0.25)[0]).toBeCloseTo(0.5, 6);
    expect(sampleTexture(prepared, tables, 0, 0.75, 0.5)[3]).toBeCloseTo(0.5, 6);
  });

  it('is read where its transform puts a point', () => {
    // u and v swapped, then moved half a pixel's width along u
    const scene = square('clamp');
    scene.textures = scene.textures?.map((texture) => ({ ...texture, transform: [0, 1, 0.5, 1, 0, 0] as const }));
    const prepared = prepareScene(scene);
    expect(prepared.features & FEATURE_UV_TRANSFORM).toBe(FEATURE_UV_TRANSFORM);
    expect(prepareScene(square('clamp')).features & FEATURE_UV_TRANSFORM).toBe(0);
    // (0.25, 0.25) is read at (0.75, 0.25): white
    expect(sampleTexture(prepared, readTables(prepared.tables), 0, 0.25, 0.25)).toEqual([1, 1, 1, 1]);
  });

  it('goes on outside 0..1 as the texture says', () => {
    const red = (wrap: Wrap, u: number): number => {
      const prepared = prepareScene(square(wrap));
      return at(sampleTexture(prepared, readTables(prepared.tables), 0, u, 0.25), 0);
    };
    // u = 1.25: the first pixel again when repeated, the last when clamped or mirrored
    expect(red('repeat', 1.25)).toBe(0);
    expect(red('clamp', 1.25)).toBe(1);
    expect(red('mirror', 1.25)).toBe(1);
    expect(red('mirror', 1.75)).toBe(0);
    expect(red('repeat', -0.25)).toBe(1);
  });

  /** The square lit by a small light at (lightX, lightY, 1) that faces it, seen from before it; `material` and `texture` change its surface */
  const lit = (lightX: number, lightY: number, material: Partial<Scene['materials'][number]>, texture?: number[]): number => {
    const light = [lightX - 0.5, lightY - 0.5, 1, lightX - 0.5, lightY + 0.5, 1, lightX + 0.5, lightY + 0.5, 1, lightX - 0.5, lightY - 0.5, 1, lightX + 0.5, lightY + 0.5, 1, lightX + 0.5, lightY - 0.5, 1];
    const scene: Scene = {
      ...square('clamp'),
      materials: [
        { baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0], specular: 0, ...material },
        { baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: [50, 50, 50], specular: 0 }
      ],
      textures: texture ? [{ width: 1, height: 1, data: new Uint8Array(texture) }] : []
    };
    scene.meshes.push({ positions: new Float32Array(light) });
    scene.instances.push({ mesh: 1, material: 1 });
    return mean(renderCpu(prepareScene(scene), { position: [0.5, 0.5, 0.9], target: [0.5, 0.5, -1], up: [0, 1, 0], fovY: 30 }, { ...OPTIONS, width: 8, height: 8, samples: 64 }).pixels);
  };

  it("bends the normal along u for the normal texture's x and up the image for its y", () => {
    // x = 0.6: the surface leans towards +u, which is +x here, so the light on that side lights it more
    const leanU = { normalTexture: 0 };
    const towardsU = [204, 128, 230, 255];
    expect(lit(3, 0.5, leanU, towardsU)).toBeGreaterThan(2 * lit(-2, 0.5, leanU, towardsU));
    // y = 0.6: towards the top of the image, where v is 0, which is +y here
    const up = [128, 204, 230, 255];
    expect(lit(0.5, 3, leanU, up)).toBeGreaterThan(2 * lit(0.5, -2, leanU, up));
    // A scale of -1 leans it the other way
    expect(lit(-2, 0.5, { normalTexture: 0, normalScale: -1 }, towardsU)).toBeGreaterThan(2 * lit(3, 0.5, { normalTexture: 0, normalScale: -1 }, towardsU));
    // Without the texture the two sides are alike
    expect(lit(3, 0.5, {})).toBeCloseTo(lit(-2, 0.5, {}), 1);
  });

  it('changes nothing where a texture of numbers is 1, and scales where it is less', () => {
    const shiny = { metallic: 0.5, roughness: 0.5 };
    expect(lit(3, 0.5, { ...shiny, metallicRoughnessTexture: 0 }, [0, 255, 255, 255])).toBe(lit(3, 0.5, shiny));
    // Green 0 and blue 0: as smooth as a surface gets and no metal, which is another surface
    expect(lit(3, 0.5, { ...shiny, metallicRoughnessTexture: 0 }, [0, 0, 0, 255])).not.toBe(lit(3, 0.5, shiny));
    expect(lit(3, 0.5, { ...shiny, metallicRoughnessTexture: 0 }, [0, 0, 0, 255])).toBe(lit(3, 0.5, { metallic: 0, roughness: 0 }));
  });

  it('builds the shader for the layer of what is not metal where a texture can make a metal less of one', () => {
    const layer = (material: Partial<Scene['materials'][number]>): number =>
      prepareScene({ ...square('clamp'), materials: [{ baseColor: [1, 1, 1], metallic: 1, roughness: 0.5, emission: [0, 0, 0], ...material }] }).features & FEATURE_SPECULAR;
    expect(layer({})).toBe(0);
    expect(layer({ metallicRoughnessTexture: 0 })).toBe(FEATURE_SPECULAR);
    expect(layer({ metallicTexture: 0 })).toBe(FEATURE_SPECULAR);
  });

  it('is refused by the reference renderer where it is one the reference does not read', () => {
    expect(() => lit(3, 0.5, { roughnessTexture: 0 }, [0, 0, 0, 255])).toThrow(/does not draw textures of the layers/);
    expect(() => lit(3, 0.5, { metallic: 1, metallicTexture: 0 }, [0, 0, 0, 255])).toThrow(/does not draw textures of the layers/);
  });

  it('emits the emission times its texture, and finds such a light both ways', () => {
    /** The square as the only light, lighting a floor under it, with the camera looking at the floor */
    const glow = (strategy: Strategy, texture?: number[]): number => {
      const scene: Scene = {
        ...square('clamp'),
        materials: [
          { baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: [4, 4, 4], specular: 0, emissiveTexture: texture ? 0 : undefined },
          { baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0], specular: 0 }
        ],
        textures: texture ? [{ width: 2, height: 1, data: new Uint8Array(texture) }] : []
      };
      scene.meshes.push({ positions: new Float32Array([-2, -0.5, 2, 3, -0.5, 2, 3, -0.5, -1, -2, -0.5, 2, 3, -0.5, -1, -2, -0.5, -1]) });
      scene.instances.push({ mesh: 1, material: 1 });
      return mean(renderCpu(prepareScene(scene), { position: [0.5, 1.5, 3], target: [0.5, -0.5, 0], up: [0, 1, 0], fovY: 30 }, { ...OPTIONS, width: 12, height: 12, samples: 256 }, strategy).pixels);
    };
    const white = [255, 255, 255, 255, 255, 255, 255, 255];
    expect(glow('mis', white)).toBe(glow('mis'));
    // Half of it black: about half the light, whichever way the light is found
    const half = [255, 255, 255, 255, 0, 0, 0, 255];
    expect(glow('mis', half) / glow('mis')).toBeGreaterThan(0.35);
    expect(glow('mis', half) / glow('mis')).toBeLessThan(0.65);
    expect(glow('light', half) / glow('mis', half)).toBeCloseTo(1, 1);
    expect(glow('bsdf', half) / glow('mis', half)).toBeCloseTo(1, 1);
  });

  it('lets a ray through where alpha is below the cutoff, and only there', () => {
    const NO = 0xffffffff;
    const hits = (scene: Scene, x: number, y: number): boolean => new Tracer(prepareScene(scene)).closest([x, y, 0], [0, 0, -1], Infinity, NO, NO) !== null;
    // The pixel with alpha 0 is the bottom right one: v > 0.5, so y < 0.5
    expect(hits(square('clamp', 0.5), 0.9, 0.1)).toBe(false);
    expect(hits(square('clamp', 0.5), 0.1, 0.1)).toBe(true);
    expect(hits(square('clamp', 0.5), 0.9, 0.9)).toBe(true);
    expect(hits(square('clamp'), 0.9, 0.1)).toBe(true);
    expect(new Tracer(prepareScene(square('clamp', 0.5))).occluded([0.9, 0.1, 0], [0, 0, -1], 10, NO, NO)).toBe(false);
  });
});

describe('taking a scene from three.js', () => {
  // Objects shaped as three.js's are, holding only what is read of them
  const attribute = (values: number[], itemSize: number) => ({
    count: values.length / itemSize,
    getX: (i: number) => values[i * itemSize] ?? 0,
    getY: (i: number) => values[i * itemSize + 1] ?? 0,
    getZ: (i: number) => values[i * itemSize + 2] ?? 0
  });
  const geometry = {
    attributes: { position: attribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3), uv: attribute([0, 0, 1, 0, 1, 1, 0, 1], 2) },
    index: attribute([0, 1, 2, 0, 2, 3], 1),
    groups: [
      { start: 0, count: 3, materialIndex: 0 },
      { start: 3, count: 3, materialIndex: 1 }
    ]
  };
  // Two rows: red over green; three.js would flip it on upload
  const map = { image: { width: 1, height: 2, data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]) }, wrapS: 1000, wrapT: 1002, flipY: true };
  const red = { color: { r: 1, g: 0.5, b: 0.25 }, metalness: 0.2, roughness: 0.7, emissive: { r: 1, g: 1, b: 0 }, emissiveIntensity: 3, map };
  const cut = { map, alphaTest: 0.5, opacity: 0.8 };
  // Column by column: moved by (5, 6, 7)
  const moved = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1] };
  const identity = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  const root: ObjectLike = {
    matrixWorld: identity,
    children: [
      { isMesh: true, geometry, material: [red, cut], matrixWorld: moved, children: [] },
      { isMesh: true, geometry, material: red, matrixWorld: identity, children: [] },
      { isMesh: true, visible: false, geometry, material: cut, matrixWorld: identity, children: [] }
    ]
  };

  it('reads point, spot and directional lights that send light, the sun with its size unless told otherwise', () => {
    const white = { r: 1, g: 0.5, b: 0.25 };
    const lit: ObjectLike = {
      matrixWorld: identity,
      children: [
        { isPointLight: true, color: white, intensity: 4, distance: 9, matrixWorld: moved, children: [] },
        { isSpotLight: true, color: white, intensity: 2, distance: 0, angle: 0.5, penumbra: 0.4, target: { matrixWorld: identity }, matrixWorld: moved, children: [] },
        { isDirectionalLight: true, color: white, intensity: 3, target: { matrixWorld: identity }, matrixWorld: moved, children: [] },
        { isPointLight: true, visible: false, color: white, matrixWorld: moved, children: [] },
        { isDirectionalLight: true, color: white, intensity: 0, target: { matrixWorld: identity }, matrixWorld: moved, children: [] }
      ]
    };
    expect(extractScene(lit, [0, 0, 0]).lights).toEqual([
      { kind: 'point', position: [5, 6, 7], intensity: [4, 2, 1], range: 9 },
      { kind: 'spot', position: [5, 6, 7], direction: [-5, -6, -7], intensity: [2, 1, 0.5], cosOuter: Math.cos(0.5), cosInner: Math.cos(0.3) },
      { kind: 'directional', direction: [-5, -6, -7], irradiance: [3, 1.5, 0.75], angle: SUN_ANGLE }
    ]);
    expect(extractScene(lit, [0, 0, 0], { sunAngle: 0 }).lights?.[2]).toEqual({ kind: 'directional', direction: [-5, -6, -7], irradiance: [3, 1.5, 0.75] });
    expect(extractScene(lit, [0, 0, 0], { sunAngle: 0.1 }).lights?.[2]).toMatchObject({ angle: 0.1 });
    expect(extractScene(root, [0, 0, 0]).lights).toBeUndefined();
  });

  it('reads a material\'s side, and a rectangular light as light without a surface', () => {
    const lit = { color: { r: 1, g: 1, b: 1 }, emissive: { r: 1, g: 1, b: 1 } };
    const glass = { transmission: 1, thickness: 1 };
    const sided: ObjectLike = {
      matrixWorld: identity,
      children: [
        { isMesh: true, geometry, material: [{ ...lit, side: 0 }, { ...lit, side: 1 }], matrixWorld: identity, children: [] },
        { isMesh: true, geometry, material: [{ ...lit, side: 2 }, { ...glass, side: 0 }], matrixWorld: identity, children: [] },
        { isRectAreaLight: true, color: { r: 1, g: 0.5, b: 0.25 }, intensity: 4, width: 2, height: 6, matrixWorld: moved, children: [] }
      ]
    };
    const scene = extractScene(sided, [0, 0, 0]);
    expect(scene.materials.map((m) => [m.side, m.emitsBothWays])).toEqual([
      ['front', undefined],
      ['back', true],
      [undefined, true],
      // Solid glass keeps both sides
      [undefined, undefined]
    ]);
    // The light: around (5, 6, 7), 2 wide and 6 high, shining down -z; no surface
    expect(scene.areaLights).toEqual([{ centre: [5, 6, 7], halfU: [1, 0, 0], halfV: [-0, -3, -0], radiance: [4, 2, 1] }]);
    const prepared = prepareScene(scene);
    expect(prepared.features & (FEATURE_SIDES | FEATURE_AREA)).toBe(FEATURE_SIDES | FEATURE_AREA);
    const tables = readTables(prepared.tables);
    // Its two triangles are the last of the lights, each half of the rectangle, with a material after the scene's
    expect(tables.areaCount).toBe(1);
    const record = (i: number, field: number): number[] => [0, 1, 2].map((c) => at(tables.floats, tables.lights + (tables.lightCount - 2 + i) * LIGHT_WORDS + field + c));
    expect([record(0, EMITTER.corner), record(0, EMITTER.edge1), record(0, EMITTER.edge2), record(0, EMITTER.emission)]).toEqual([[4, 9, 7], [2, 0, 0], [-0, -6, -0], [4, 2, 1]]);
    expect([record(1, EMITTER.corner), record(1, EMITTER.edge1), record(1, EMITTER.edge2)]).toEqual([[6, 3, 7], [-2, -0, -0], [0, 6, 0]]);
    expect(at(tables.words, tables.lights + (tables.lightCount - 1) * LIGHT_WORDS + EMITTER.material)).toBe(tables.materials + 4 * MATERIAL_WORDS);
    expect(at(tables.floats, tables.lights + (tables.lightCount - 1) * LIGHT_WORDS + EMITTER.cdf)).toBe(1);
    // The one side each has, and the sides it emits from
    expect([0, 1, 2, 3, 4].map((i) => [at(tables.floats, tables.materials + i * MATERIAL_WORDS + MATERIAL.side), at(tables.words, tables.materials + i * MATERIAL_WORDS + MATERIAL.emittingSides)])).toEqual([
      [1, 1],
      [-1, 2],
      [0, 3],
      [0, 0],
      [0, 1]
    ]);
    expect(prepareScene(extractScene(root, [0, 0, 0])).features & FEATURE_SIDES).toBe(0);
  });

  it('reads the layer\'s colour and index of refraction, and builds the shader for them only then', () => {
    const tinted = { specularColor: { r: 1, g: 0.5, b: 0.25 }, ior: 1.8, clearcoat: 0.5, clearcoatRoughness: 0.2, sheen: 0.5, sheenColor: { r: 1, g: 0.5, b: 0 }, sheenRoughness: 0.3, transparent: true, opacity: 0.4, iridescence: 0.7, iridescenceIOR: 1.6, iridescenceThicknessMaximum: 350, anisotropy: 0.6, anisotropyRotation: 0.5 };
    const plain = { specularColor: { r: 1, g: 1, b: 1 }, ior: 1.5 };
    const scene = extractScene({ matrixWorld: identity, children: [{ isMesh: true, geometry, material: [tinted, plain], matrixWorld: identity, children: [] }] }, [0, 0, 0]);
    expect(scene.materials.map((m) => [m.specularColor, m.ior])).toEqual([
      [[1, 0.5, 0.25], 1.8],
      [undefined, undefined]
    ]);
    const prepared = prepareScene(scene);
    expect([scene.materials[0]?.clearcoat, scene.materials[0]?.clearcoatRoughness, scene.materials[1]?.clearcoat]).toEqual([0.5, 0.2, undefined]);
    expect([scene.materials[0]?.sheenColor, scene.materials[0]?.sheenRoughness, scene.materials[1]?.sheenColor]).toEqual([[0.5, 0.25, 0], 0.3, undefined]);
    expect([scene.materials[0]?.blend, scene.materials[0]?.alpha, scene.materials[1]?.blend]).toEqual([true, 0.4, undefined]);
    expect([scene.materials[0]?.anisotropy, scene.materials[0]?.anisotropyRotation, scene.materials[1]?.anisotropy]).toEqual([0.6, 0.5, undefined]);
    expect([scene.materials[0]?.iridescence, scene.materials[0]?.iridescenceIor, scene.materials[0]?.iridescenceThickness, scene.materials[1]?.iridescence]).toEqual([0.7, 1.6, 350, undefined]);
    expect(prepared.features & (FEATURE_TINT | FEATURE_COAT)).toBe(FEATURE_TINT | FEATURE_COAT);
    const tables = readTables(prepared.tables);
    const specularColor = (material: number): number[] => [0, 1, 2].map((k) => at(tables.floats, tables.materials + material * MATERIAL_WORDS + MATERIAL.specularColor + k));
    expect([...specularColor(0), at(tables.floats, tables.materials + MATERIAL.clearcoat)]).toEqual([1, 0.5, 0.25, 0.5]);
    expect(at(tables.floats, tables.materials + MATERIAL.clearcoatRoughness)).toBeCloseTo(0.2, 6);
    expect(specularColor(1)).toEqual([1, 1, 1]);
    expect(prepareScene(extractScene(root, [0, 0, 0])).features & (FEATURE_TINT | FEATURE_COAT)).toBe(0);
    // Head-on: Fresnel's share for the index, tinted, never above 1, of the layer's strength
    expect(layerF0(1)[0]).toBeCloseTo(0.04, 12);
    expect(layerF0(0.5, 2, [1, 0.5, 30])).toEqual([0.5 / 9, 0.25 / 9, 0.5]);
    // A material with its back only that does not emit both ways is no light
    const dark = cornell().scene;
    const count = readTables(prepareScene(dark).tables).lightCount;
    expect(count).toBeGreaterThan(0);
    expect(readTables(prepareScene({ ...dark, materials: dark.materials.map((m) => ({ ...m, side: 'back' as const })) }).tables).lightCount).toBe(0);
  });

  it('reads meshes, materials, textures and where things are, sharing what three.js shares', () => {
    const scene = extractScene(root, [1, 1, 1], { instances: true });
    // The two groups, then the whole geometry; the hidden mesh is left out
    expect(scene.instances.map((i) => [i.mesh, i.material])).toEqual([
      [0, 0],
      [1, 1],
      [2, 0]
    ]);
    expect(Array.from(scene.meshes[1]?.indices ?? [])).toEqual([0, 2, 3]);
    expect(Array.from(scene.meshes[2]?.indices ?? [])).toEqual([0, 1, 2, 0, 2, 3]);
    expect(Array.from(scene.instances[0]?.transform ?? [])).toEqual([1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7]);
    expect(scene.materials).toEqual([
      { baseColor: [1, 0.5, 0.25], metallic: 0.2, roughness: 0.7, emission: [3, 3, 0], baseColorTexture: 0, alpha: 1, alphaCutoff: undefined, specular: 1 },
      { baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0], baseColorTexture: 0, alpha: 0.8, alphaCutoff: 0.5, specular: 1 }
    ]);
    // One texture for the one map, its rows turned over (flipY), so that v = 0 is three.js's bottom row
    expect(scene.textures).toEqual([{ width: 1, height: 2, data: new Uint8Array([0, 255, 0, 255, 255, 0, 0, 255]), wrapU: 'repeat', wrapV: 'mirror' }]);
    // And it is a scene the renderers take
    expect(prepareScene(scene).textures.layers).toBe(1);
  });

  it('reads where a texture is placed as three.js places it, and the set of uvs it is read with', () => {
    const image = { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) };
    const read = (map: object): Scene => extractScene({ matrixWorld: identity, children: [{ isMesh: true, geometry, material: { map: { image, ...map } }, matrixWorld: identity, children: [] }] }, [0, 0, 0]);
    expect(read({}).textures?.[0]?.transform).toBeUndefined();
    // Repeated 2 by 3 and moved
    expect(read({ repeat: { x: 2, y: 3 }, offset: { x: 0.25, y: 0.5 } }).textures?.[0]?.transform).toEqual([2, 0, 0.25, -0, 3, 0.5]);
    // A quarter turn about the middle: (0, 0) is read at (0, 1)
    const turned = read({ rotation: Math.PI / 2, center: { x: 0.5, y: 0.5 } }).textures?.[0]?.transform ?? [];
    [0, 1, 0, -1, 0, 1].forEach((x, i) => expect(turned[i]).toBeCloseTo(x, 12));
    // The matrix itself where three.js is told not to make it (held column by column)
    expect(read({ matrixAutoUpdate: false, repeat: { x: 9, y: 9 }, matrix: { elements: [1, 4, 0, 2, 5, 0, 3, 6, 1] } }).textures?.[0]?.transform).toEqual([1, 2, 3, 4, 5, 6]);
    expect(read({ channel: 1 }).textures?.[0]?.set).toBe(1);
    expect(() => read({ channel: 2 })).toThrow(/set 2 is not supported/);
  });

  it('takes roughness and metalness from one picture, also where each map is an object of its own', () => {
    const image = { width: 1, height: 1, data: new Uint8Array([255, 128, 64, 255]) };
    const read = (material: object): Scene => extractScene({ matrixWorld: identity, children: [{ isMesh: true, geometry, material, matrixWorld: identity, children: [] }] }, [0, 0, 0]);
    const placed = { image, repeat: { x: 2, y: 2 } };
    const scene = read({ roughnessMap: { ...placed }, metalnessMap: { ...placed } });
    expect(scene.textures?.length).toBe(1);
    expect(scene.materials[0]?.metallicRoughnessTexture).toBe(0);
    // Two pictures, or one map alone: each is read from its own
    const apart = read({ roughnessMap: { ...placed }, metalnessMap: { image } }).materials[0];
    expect([apart?.metallicRoughnessTexture, apart?.roughnessTexture, apart?.metallicTexture]).toEqual([undefined, 0, 1]);
    const alone = read({ roughnessMap: { ...placed } }).materials[0];
    expect([alone?.metallicRoughnessTexture, alone?.roughnessTexture, alone?.metallicTexture]).toEqual([undefined, 0, undefined]);
  });

  it('makes one mesh in world space of the whole scene, each triangle naming its material', () => {
    const scene = extractScene(root, [1, 1, 1]);
    expect(scene.instances).toEqual([{ mesh: 0, material: 0 }]);
    expect(scene.meshes).toHaveLength(1);
    const whole = scene.meshes[0];
    // The two groups of the moved object, then the two triangles of the other
    expect(Array.from(whole?.materials ?? [])).toEqual([0, 1, 0, 0]);
    expect(Array.from(whole?.positions.subarray(0, 9) ?? [])).toEqual([5, 6, 7, 6, 6, 7, 6, 7, 7]);
    expect(Array.from(whole?.uvs?.subarray(0, 6) ?? [])).toEqual([0, 0, 1, 0, 1, 1]);
    // No normals in the geometry: the triangle's own
    expect(Array.from(whole?.normals?.subarray(0, 3) ?? [])).toEqual([0, 0, 1]);
    // The same picture as the instances give
    const options = { ...OPTIONS, width: 8, height: 8, samples: 4 };
    const lit = (scene: Scene): Scene => ({ ...scene, materials: scene.materials.map((material) => ({ ...material, emission: [1, 2, 3], alphaCutoff: undefined })) });
    const camera: Camera = { position: [3, 3, 9], target: [3, 3, 0], up: [0, 1, 0], fovY: 60 };
    const merged = renderCpu(prepareScene(lit(scene)), camera, options).pixels;
    const apart = renderCpu(prepareScene(lit(extractScene(root, [1, 1, 1], { instances: true }))), camera, options).pixels;
    expect(mean(merged)).toBeGreaterThan(0);
    expect(mean(merged)).toBeCloseTo(mean(apart), 5);
  });

  it('makes an unlit material a surface that only emits its colour, its map\'s alpha still cutting it', () => {
    const unlit = { isMeshBasicMaterial: true, color: { r: 1, g: 0.5, b: 0.25 }, map, alphaTest: 0.5, opacity: 0.8, side: 2 };
    const scene = extractScene({ matrixWorld: identity, children: [{ isMesh: true, geometry, material: unlit, matrixWorld: identity, children: [] }] }, [0, 0, 0]);
    expect(scene.materials).toEqual([{ baseColor: [0, 0, 0], metallic: 0, roughness: 1, specular: 0, emission: [1, 0.5, 0.25], emissiveTexture: 0, baseColorTexture: 0, alpha: 0.8, alphaCutoff: 0.5, emitsBothWays: true }]);
    expect(scene.textures).toHaveLength(1);
  });

  it('gives each colour of an InstancedMesh\'s copies a material of its own', () => {
    const colors = attribute([1, 1, 1, 0.5, 1, 0.25, 0.5, 1, 0.25], 3);
    const unlit = { isMeshBasicMaterial: true, color: { r: 0.5, g: 0.5, b: 0.5 } };
    const copies = (material: object): ObjectLike => ({
      matrixWorld: identity,
      children: [{ isMesh: true, isInstancedMesh: true, count: 3, instanceMatrix: { array: [...identity.elements, ...moved.elements, ...identity.elements] }, instanceColor: colors, geometry, material, matrixWorld: identity, children: [] }]
    });
    const apart = extractScene(copies(red), [0, 0, 0], { instances: true });
    // White leaves the material as it is; the two copies of the same colour share one
    expect(apart.instances.map((i) => i.material)).toEqual([0, 1, 1]);
    expect(apart.materials.map((m) => m.baseColor)).toEqual([
      [1, 0.5, 0.25],
      [0.5, 0.5, 0.0625]
    ]);
    // The same in one mesh, each triangle naming its material; an unlit material's colour is its emission
    expect(Array.from(extractScene(copies(red), [0, 0, 0]).meshes[0]?.materials ?? [])).toEqual([0, 0, 1, 1, 1, 1]);
    expect(extractScene(copies(unlit), [0, 0, 0]).materials.map((m) => m.emission)).toEqual([
      [0.5, 0.5, 0.5],
      [0.25, 0.5, 0.125]
    ]);
  });

  it('keeps a triangle\'s front where a matrix mirrors', () => {
    const mirrored: ObjectLike = { matrixWorld: identity, children: [{ isMesh: true, geometry, material: red, matrixWorld: { elements: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, children: [] }] };
    const whole = extractScene(mirrored, [0, 0, 0]).meshes[0];
    // Corners two and three change places, and the triangle still faces +z
    expect(Array.from(whole?.positions.subarray(0, 9) ?? [])).toEqual([0, 0, 0, -1, 1, 0, -1, 0, 0]);
    expect(Array.from(whole?.normals?.subarray(0, 3) ?? [])).toEqual([0, 0, 1]);
  });

  it('reads the clear coat\'s normal map and its scale as glTF has it', () => {
    const coat = (more: object) => extractScene({ matrixWorld: identity, children: [{ isMesh: true, geometry, material: { clearcoat: 1, ...more }, matrixWorld: identity, children: [] }] }, [0, 0, 0]).materials[0];
    // GLTFLoader turns y around (for meshes without tangents); x is glTF's scale
    const mapped = coat({ clearcoatNormalMap: map, clearcoatNormalScale: { x: 0.5, y: -0.5 } });
    expect([mapped?.clearcoatNormalTexture, mapped?.clearcoatNormalScale]).toEqual([0, 0.5]);
    const plain = coat({ clearcoatNormalScale: { x: 0.5, y: -0.5 } });
    expect([plain?.clearcoatNormalTexture, plain?.clearcoatNormalScale]).toEqual([undefined, undefined]);
  });

  it('reads diffuse transmission, scattering and dispersion, and the volume of what lets light through', () => {
    const read = (material: object) => extractScene({ matrixWorld: identity, children: [{ isMesh: true, geometry, material, matrixWorld: identity, children: [] }] }, [0, 0, 0]);
    const volume = { thickness: 1, attenuationColor: { r: 1, g: 0.5, b: 0.25 }, attenuationDistance: 2 };
    // Diffuse transmission in a volume, without `transmission`: a solid with its attenuation, both sides kept
    const leaf = read({ ...volume, side: 0, userData: { diffuseTransmission: 0.5, diffuseTransmissionColor: [1, 0.5, 0], diffuseTransmissionMap: map, diffuseTransmissionColorMap: { ...map } } });
    expect(leaf.materials[0]).toMatchObject({ diffuseTransmission: 0.5, diffuseTransmissionColor: [1, 0.5, 0], diffuseTransmissionTexture: 0, diffuseTransmissionColorTexture: 1, thinWalled: false, attenuationColor: [1, 0.5, 0.25], attenuationDistance: 2 });
    expect(leaf.materials[0]?.side).toBeUndefined();
    // Without a volume a thin wall; white and nothing are left out
    const paper = read({ side: 0, userData: { diffuseTransmission: 1, diffuseTransmissionColor: [1, 1, 1] } }).materials[0];
    expect([paper?.thinWalled, paper?.diffuseTransmissionColor, paper?.side]).toEqual([true, undefined, 'front']);
    expect(read({ userData: { diffuseTransmission: 0, scatterAnisotropy: 0.5, other: 'x' } }).materials[0]).toEqual({ baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0], alpha: 1, specular: 1 });
    // Glass that scatters inside, in a volume: solid
    const skull = read({ ...volume, transmission: 1, dispersion: 0.5, userData: { scatterColor: [0.2, 0.5, 0.6], scatterStrength: 0.5, scatterAnisotropy: -0.3, scatterColorMap: map, scatterStrengthMap: { ...map } } }).materials[0];
    expect(skull).toMatchObject({ transmission: 1, thinWalled: false, dispersion: 0.5, scatterColor: [0.2, 0.5, 0.6], scatterStrength: 0.5, scatterAnisotropy: -0.3, scatterColorTexture: 0, scatterStrengthTexture: 1, attenuationDistance: 2 });
    // Full strength and no anisotropy are left out
    const thin = read({ transmission: 1, userData: { scatterColor: [1, 1, 1], scatterStrength: 1, scatterAnisotropy: 0 } }).materials[0];
    expect([thin?.scatterColor, thin?.scatterStrength, thin?.scatterAnisotropy, thin?.thinWalled]).toEqual([[1, 1, 1], undefined, undefined, true]);
  });

  describe('the sky, the background and the fog of a three.js Scene', () => {
    // A picture 2 wide and 2 high as three.js holds it: rows from the bottom of the sky
    const texture = (data: Float32Array | Uint16Array | Uint8Array, more: object = {}) => ({ isTexture: true, mapping: 303, image: { width: 2, height: 2, data }, ...more });
    const sky = texture(new Float32Array([1, 2, 3, 1, 4, 5, 6, 1, 7, 8, 9, 1, 10, 11, 12, 1]));
    const withRoot = (more: Partial<ObjectLike>): Scene => extractScene({ matrixWorld: identity, children: [], ...more }, [0.5, 0.5, 0.5]);

    it('reads an equirectangular texture of floats, half floats or bytes as the sky, its top row first', () => {
      const scene = withRoot({ environment: sky, environmentIntensity: 2 });
      expect(scene.environment).toEqual([2, 2, 2]);
      expect(scene.environmentMap).toEqual({ width: 2, height: 2, data: new Float32Array([7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6]) });
      expect(scene.environmentRotation).toBeUndefined();
      // Half floats (1, 2, 0.5, 65504), RGB; turned over by flipY; negative values as 0
      const half = new Uint16Array([0x3c00, 0x4000, 0x3800, 0x7bff, 0xbc00, 0, 0, 0, 0, 0, 0, 0]);
      expect(Array.from(withRoot({ environment: texture(half, { flipY: true }) }).environmentMap?.data ?? [])).toEqual([1, 2, 0.5, 65504, 0, 0, 0, 0, 0, 0, 0, 0]);
      // Bytes: sRGB decoded where the texture says so, else as numbers
      const bytes = new Uint8Array([255, 128, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
      const decoded = withRoot({ environment: texture(bytes, { colorSpace: 'srgb' }) }).environmentMap?.data ?? [];
      [0, 0, 0, 0, 0, 0, 1, 0.2158605, 0, 1, 1, 1].forEach((v, i) => expect(decoded[i]).toBeCloseTo(v, 6));
      expect(withRoot({ environment: texture(bytes) }).environmentMap?.data[7]).toBeCloseTo(128 / 255, 6);
    });

    it('turns the sky as three.js does: the matrix of the Euler angles, row by row', () => {
      // three.js's Matrix4.makeRotationFromEuler is the product of the turns about the axes, in the order's letters
      // (and extract.ts's numbers are its own, bit for bit: checked against three.js 0.187 over many angles)
      const angles = { X: 0.3, Y: -1.1, Z: 2 };
      const about = (axis: string): number[] => {
        const angle = axis === 'X' ? angles.X : axis === 'Y' ? angles.Y : angles.Z;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        return axis === 'X' ? [1, 0, 0, 0, c, -s, 0, s, c] : axis === 'Y' ? [c, 0, s, 0, 1, 0, -s, 0, c] : [c, -s, 0, s, c, 0, 0, 0, 1];
      };
      const times = (a: number[], b: number[]): number[] => Array.from({ length: 9 }, (_, i) => [0, 1, 2].reduce((sum, k) => sum + at(a, Math.floor(i / 3) * 3 + k) * at(b, k * 3 + (i % 3)), 0));
      for (const order of ['XYZ', 'YXZ', 'ZXY', 'ZYX', 'YZX', 'XZY']) {
        const turn = withRoot({ environment: sky, environmentRotation: { x: angles.X, y: angles.Y, z: angles.Z, order } }).environmentRotation ?? [];
        [...order].map(about).reduce(times).forEach((x, i) => expect(turn[i]).toBeCloseTo(x, 12));
      }
      expect(withRoot({ environment: sky, environmentRotation: { x: 0, y: 0, z: 0, order: 'XYZ' } }).environmentRotation).toBeUndefined();
    });

    it('makes a picture of one colour that colour, and leaves out a background the camera would see anyway', () => {
      const white = texture(new Float32Array(16).fill(0.25));
      const plain = withRoot({ environment: white, environmentIntensity: 4, background: white, backgroundIntensity: 4 });
      expect([plain.environment, plain.environmentMap, plain.background]).toEqual([[1, 1, 1], undefined, undefined]);
      // The background has an intensity of its own
      expect(withRoot({ environment: white, environmentIntensity: 4, background: white }).background).toEqual([0.25, 0.25, 0.25]);
      // The environment's own picture, as bright and as turned
      const rotation = { x: 0, y: 1, z: 0 };
      const same = withRoot({ environment: sky, background: sky, environmentRotation: rotation, backgroundRotation: { ...rotation } });
      expect([same.background, same.backgroundMap, same.backgroundRotation]).toEqual([undefined, undefined, undefined]);
      // Brighter, or turned otherwise: a background of its own
      const brighter = withRoot({ environment: sky, background: sky, backgroundIntensity: 3, backgroundRotation: rotation });
      expect(brighter.background).toEqual([3, 3, 3]);
      expect(brighter.backgroundMap).toBe(brighter.environmentMap);
      expect(brighter.backgroundRotation).toEqual(withRoot({ environment: sky, environmentRotation: rotation }).environmentRotation);
      // A colour as it is, whatever backgroundIntensity is (three.js clears to it); the environment's colour is left out
      expect(withRoot({ environment: sky, background: { isColor: true, r: 0.1, g: 0.2, b: 0.3 }, backgroundIntensity: 5 }).background).toEqual([0.1, 0.2, 0.3]);
      expect(withRoot({ background: { isColor: true, r: 0.5, g: 0.5, b: 0.5 } }).background).toBeUndefined();
      // A background texture alone does not light the scene
      const backdrop = withRoot({ background: sky });
      expect([backdrop.environment, backdrop.environmentMap, backdrop.background, backdrop.backgroundMap?.width]).toEqual([[0.5, 0.5, 0.5], undefined, [1, 1, 1], 2]);
    });

    it('leaves out what it does not read, and refuses nothing', () => {
      const unread = [{ ...sky, isCubeTexture: true }, { ...sky, isRenderTargetTexture: true }, { ...sky, mapping: 300 }, texture(new Float32Array(8)), { isTexture: true, mapping: 303, image: {} }];
      for (const odd of unread) {
        const scene = withRoot({ environment: odd, background: odd, environmentIntensity: 3 });
        expect([scene.environment, scene.environmentMap, scene.background, scene.backgroundMap]).toEqual([[0.5, 0.5, 0.5], undefined, undefined, undefined]);
      }
    });

    it('reads FogExp2 as a medium that lets through as much at 1 / density, and leaves out a linear Fog', () => {
      expect(withRoot({ fog: { isFogExp2: true, density: 0.2, color: { r: 0.9, g: 0.8, b: 0.7 } } }).fog).toEqual({ density: 0.2, color: [0.9, 0.8, 0.7] });
      expect(withRoot({ fog: { density: 0.2, color: { r: 1, g: 1, b: 1 } } }).fog).toBeUndefined();
    });
  });

  it('reads a camera from its world matrix, and a PhysicalCamera\'s lens as three-gpu-pathtracer does', () => {
    // At (1, 2, 3), turned to look down +x: its own -z is world +x, its own +y stays up
    const matrixWorld = { elements: [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 2, 3, 1] };
    const camera = extractCamera({ fov: 40, matrixWorld });
    expect(camera).toEqual({ position: [1, 2, 3], target: [2, 2, 3], up: [0, 1, 0], fovY: 40 });
    // bokehSize: the lens' diameter in mm, as metres
    expect(extractCamera({ fov: 40, matrixWorld, bokehSize: 20, focusDistance: 3 })).toMatchObject({ lensRadius: 0.01, focusDistance: 3 });
  });
});

describe('plugins for three.js\'s glTF loader', () => {
  it('hides the objects of nodes that are not visible', () => {
    const [hidden, shown, unsaid, material] = [{ visible: true }, { visible: true }, { visible: true }, {}];
    const parser: ParserLike = {
      json: { nodes: [{ extensions: { KHR_node_visibility: { visible: false } } }, { extensions: { KHR_node_visibility: { visible: true } } }, { extensions: { KHR_node_visibility: {} } }] },
      associations: new Map([
        [hidden, { nodes: 0 }],
        [shown, { nodes: 1 }],
        [unsaid, { nodes: 2 }],
        [material, undefined]
      ]),
      assignTexture: () => Promise.resolve(null)
    };
    nodeVisibility(parser).afterRoot();
    expect([hidden.visible, shown.visible, unsaid.visible]).toEqual([false, true, true]);
  });

  it('writes a specular-glossiness material as metallic-roughness with a specular colour, and makes its roughness texture', async () => {
    const pixels = { width: 2, height: 1, data: new Uint8Array([10, 20, 30, 255, 40, 50, 60, 0]) };
    expect(Array.from(roughnessOf(pixels, 0.5))).toEqual([0, 128, 0, 255, 0, 255, 0, 255]);
    const info = { index: 3, texCoord: 1 };
    const json = {
      materials: [
        { extensions: { KHR_materials_pbrSpecularGlossiness: { diffuseFactor: [1, 0.5, 0.25, 0.5], diffuseTexture: { index: 2 }, specularFactor: [0.02, 0.04, 1], glossinessFactor: 0.25 } } },
        { pbrMetallicRoughness: { metallicFactor: 1 }, extensions: { KHR_materials_pbrSpecularGlossiness: { specularGlossinessTexture: info }, KHR_materials_emissive_strength: { emissiveStrength: 2 } } },
        { pbrMetallicRoughness: { metallicFactor: 1 } }
      ]
    };
    class Source {
      data: unknown;
      constructor(data: unknown) {
        this.data = data;
      }
    }
    const texture = { image: pixels, source: { data: pixels, constructor: Source }, clone: () => ({ ...texture }) };
    const parser: ParserLike = { json, associations: new Map(), assignTexture: () => Promise.resolve(texture) };
    const plugin = specularGlossiness(parser);
    plugin.beforeRoot();
    expect(json.materials).toEqual([
      { pbrMetallicRoughness: { baseColorFactor: [1, 0.5, 0.25, 0.5], baseColorTexture: { index: 2 }, metallicFactor: 0, roughnessFactor: 0.75 }, extensions: { KHR_materials_specular: { specularColorFactor: [0.5, 1, 25] } } },
      { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 }, extensions: { KHR_materials_emissive_strength: { emissiveStrength: 2 }, KHR_materials_specular: { specularColorFactor: [25, 25, 25], specularColorTexture: info } } },
      { pbrMetallicRoughness: { metallicFactor: 1 } }
    ]);
    // The roughness of the second, from its texture's alpha, as a texture placed as that one with a picture of its own
    expect(plugin.extendMaterialParams(0, {})).toBeNull();
    const params: Record<string, unknown> = {};
    vi.stubGlobal(
      'ImageData',
      class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          [this.data, this.width, this.height] = [data, width, height];
        }
      }
    );
    try {
      await plugin.extendMaterialParams(1, params);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(params.roughnessMap).toMatchObject({ colorSpace: '', needsUpdate: true, source: { data: { width: 2, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255, 0, 255, 0, 255]) } } });
    expect(texture.source.data).toBe(pixels);
  });

  it('leaves diffuse transmission and scattering in the userData of each material and of its copies, with their textures', async () => {
    const json = {
      materials: [
        { extensions: { KHR_materials_diffuse_transmission: { diffuseTransmissionFactor: 0.5, diffuseTransmissionTexture: { index: 1 }, diffuseTransmissionColorTexture: { index: 2, texCoord: 1 } } } },
        { extensions: { KHR_materials_scatter: { multiscatterColorFactor: [0.8, 0.8, 0.1], scatterAnisotropy: -0.5, scatterStrengthTexture: { index: 3 }, multiscatterColorTexture: { index: 4 } } } },
        { extensions: { KHR_materials_diffuse_transmission: {} } },
        {}
      ]
    };
    const material = (userData: Record<string, unknown> = {}) => ({ userData });
    const [leaf, copy, glass, plain, empty, node] = [material({ kept: 1 }), material(), material(), material(), material(), material()];
    const loaded: [string, number, string | undefined][] = [];
    const parser: ParserLike = {
      json,
      associations: new Map([
        [leaf, { materials: 0 }],
        [copy, { materials: 0 }],
        [glass, { materials: 1 }],
        [empty, { materials: 2 }],
        [plain, { materials: 3 }],
        [node, { nodes: 0 }]
      ]),
      assignTexture: (params, name, info, colorSpace) => {
        loaded.push([name, info.index, colorSpace]);
        const texture = { image: info.index, source: { constructor: Object }, clone: () => ({ source: {} }) };
        params[name] = texture;
        return Promise.resolve(texture);
      }
    };
    await Promise.all([diffuseTransmission(parser).afterRoot(), scatter(parser).afterRoot()]);
    expect(leaf.userData).toMatchObject({ kept: 1, diffuseTransmission: 0.5, diffuseTransmissionColor: [1, 1, 1], diffuseTransmissionMap: { image: 1 }, diffuseTransmissionColorMap: { image: 2 } });
    // The copy shares the material's textures: they are loaded once
    expect(copy.userData).toEqual({ ...leaf.userData, kept: undefined });
    expect(copy.userData.diffuseTransmissionMap).toBe(leaf.userData.diffuseTransmissionMap);
    expect(glass.userData).toMatchObject({ scatterColor: [0.8, 0.8, 0.1], scatterStrength: 0, scatterAnisotropy: -0.5, scatterStrengthMap: { image: 3 }, scatterColorMap: { image: 4 } });
    expect(empty.userData).toEqual({ diffuseTransmission: 0, diffuseTransmissionColor: [1, 1, 1] });
    expect([plain.userData, node.userData]).toEqual([{}, {}]);
    expect(loaded.sort((a, b) => a[0].localeCompare(b[0]))).toEqual([
      ['diffuseTransmissionColorMap', 2, 'srgb'],
      ['diffuseTransmissionMap', 1, undefined],
      ['scatterColorMap', 4, 'srgb'],
      ['scatterStrengthMap', 3, undefined]
    ]);
  });
});

describe('the environment map', () => {
  it('keeps a colour within the 9 bits of its largest part', () => {
    const colours: Vec3[] = [[0.5, 0.25, 0.125], [2000.3, 1, 0.01], [1e-4, 3e-4, 0], [70000, 1, 1], [0.999, 0.999, 0.999]];
    for (const colour of colours) {
      const back = unpackColor(packColor(...colour));
      const largest = Math.min(Math.max(...colour), 65408);
      colour.forEach((x, c) => expect(Math.abs(at(back, c) - Math.min(x, 65408))).toBeLessThanOrEqual(largest / 510));
    }
  });

  it('adds its power to the emitting triangles\', a number also where it is the only light', () => {
    const power = (scene: Scene): number => readTables(prepareScene(scene).tables).totalPower;
    expect(power({ ...furnace('diffuse', 8, 4).scene, environmentMap: skyMap(64, 32) })).toBeGreaterThan(0);
    expect(power({ ...cornell().scene, environment: [1, 1, 1], environmentMap: skyMap(64, 32) })).toBeGreaterThan(power(cornell().scene));
  });

  it('picks directions where the sky is brighter than its mean: the densities sum to 1, and that part of the sky is found alike evenly and by picking', () => {
    const { table } = environmentTable(skyMap(64, 32));
    const e = { floats: new Float32Array(table), words: new Uint32Array(table), start: 0 };
    // Evenly: the middles of a fine grid over the picture
    let light = 0;
    let whole = 0;
    let density = 0;
    const [w, h] = [512, 256];
    for (let y = 0; y < h; y++) {
      const theta = (Math.PI * (y + 0.5)) / h;
      const solid = (2 * Math.PI * Math.PI * Math.sin(theta)) / (w * h);
      for (let x = 0; x < w; x++) {
        const phi = 2 * Math.PI * ((x + 0.5) / w - 0.5);
        const d: Vec3 = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
        whole += environmentRadiance(e, d)[1] * solid;
        if (environmentPdf(e, d) > 0) light += environmentRadiance(e, d)[1] * solid;
        density += environmentPdf(e, d) * solid;
      }
    }
    expect(density).toBeCloseTo(1, 3);
    // The rest of the sky is left to the directions a surface scatters into
    expect(light).toBeLessThan(0.9 * whole);
    expect(light).toBeGreaterThan(0.1 * whole);
    // By picking
    let picked = 0;
    let apart = 0;
    const n = 20000;
    for (let i = 0; i < n; i++) {
      const { direction, pdf } = sampleEnvironment(e, random(7, i, 0), random(7, i, 1));
      expect(pdf).toBeGreaterThan(0);
      picked += environmentRadiance(e, direction)[1] / pdf / n;
      // The density asked for the direction is the one it was picked with, but for directions on a texel's edge
      if (Math.abs(environmentPdf(e, direction) - pdf) > 1e-6 * pdf) apart++;
    }
    expect(Math.abs(picked - light) / light).toBeLessThan(0.01);
    expect(apart).toBeLessThan(n / 1000);
  });
});

describe('lights without a size', () => {
  it('sends a point light\'s light by the square of the distance, a spot\'s inside its cone, a directional light\'s the same everywhere', () => {
    const point = punctualAt({ kind: 'point', position: [0, 2, 0], intensity: [8, 4, 2] }, [0, 0, 0]);
    expect(point.direction).toEqual([0, 1, 0]);
    expect(point.distance).toBe(2);
    expect(point.irradiance).toEqual([2, 1, 0.5]);
    // Never brighter than at a distance of 0.1, and nothing from a range on
    expect(punctualAt({ kind: 'point', position: [0, 0.01, 0], intensity: [1, 1, 1] }, [0, 0, 0]).irradiance[0]).toBeCloseTo(100, 6);
    expect(punctualAt({ kind: 'point', position: [0, 2, 0], intensity: [8, 4, 2], range: 2 }, [0, 0, 0]).irradiance[0]).toBe(0);
    expect(punctualAt({ kind: 'point', position: [0, 1, 0], intensity: [1, 1, 1], range: 2 }, [0, 0, 0]).irradiance[0]).toBeCloseTo((1 - 1 / 16) ** 2, 6);

    const spot = (x: number): number => punctualAt({ kind: 'spot', position: [0, 1, 0], direction: [0, -2, 0], intensity: [1, 1, 1], cosOuter: Math.cos(0.5), cosInner: Math.cos(0.3) }, [x, 0, 0]).irradiance[0];
    expect(spot(0)).toBeCloseTo(1, 6);
    expect(spot(Math.tan(0.29))).toBeCloseTo(Math.cos(0.29) ** 2, 6);
    expect(spot(Math.tan(0.51))).toBe(0);
    const between = spot(Math.tan(0.4)) / Math.cos(0.4) ** 2;
    expect(between).toBeGreaterThan(0.3);
    expect(between).toBeLessThan(0.7);
    // A cone without a fade has a hard edge
    expect(spotShare(0.8, 0.8, 0.81)).toBe(1);
    expect(spotShare(0.8, 0.8, 0.79)).toBe(0);

    const sun = punctualAt({ kind: 'directional', direction: [0, -3, 0], irradiance: [1, 2, 3] }, [5, 6, 7]);
    expect(sun.direction[1]).toBe(1);
    expect(sun.distance).toBe(Infinity);
    expect(sun.irradiance).toEqual([1, 2, 3]);
  });

  it('writes them after the emitting triangles and builds the shader for them', () => {
    const lit = lampsLit(8, 4).scene;
    const prepared = prepareScene(lit);
    const tables = readTables(prepared.tables);
    expect(prepared.features & FEATURE_PUNCTUAL).toBe(FEATURE_PUNCTUAL);
    expect([tables.lightCount, tables.punctualCount]).toEqual([0, 3]);
    // The point light's place, the spot's cone, and which one is directional
    expect([0, 1, 2].map((k) => at(tables.floats, tables.lights + PUNCTUAL.position + k))).toEqual([-2, 1.5, 1.5]);
    expect(at(tables.floats, tables.lights + LIGHT_WORDS + PUNCTUAL.cosOuter)).toBeCloseTo(Math.cos((20 * Math.PI) / 180), 6);
    expect([0, 1, 2].map((i) => at(tables.words, tables.lights + i * LIGHT_WORDS + PUNCTUAL.kind))).toEqual([1, 1, 2]);
    // A sun without a size, and one with: 1 − the cosine of its disc's half angle
    expect(at(tables.floats, tables.lights + 2 * LIGHT_WORDS + PUNCTUAL.disc)).toBe(0);
    const sized = readTables(prepareScene({ ...lit, lights: [{ kind: 'directional', direction: [0, -1, 0], irradiance: [1, 1, 1], angle: SUN_ANGLE }] }).tables);
    expect(at(sized.floats, sized.lights + PUNCTUAL.disc) / (1 - Math.cos(SUN_ANGLE / 2))).toBeCloseTo(1, 5);
    // With an emitting triangle before them
    const both = readTables(prepareScene({ ...cornell().scene, lights: lit.lights }).tables);
    expect([both.lightCount, both.punctualCount]).toEqual([2, 3]);
    expect(at(both.floats, both.lights + 2 * LIGHT_WORDS + PUNCTUAL.position)).toBe(-2);
    expect(prepareScene(cornell().scene).features & FEATURE_PUNCTUAL).toBe(0);
  });
});

describe('caustics', () => {
  // A floor, a small triangle two units up that the material given is on, and a third triangle that may emit
  const scene = (link: Scene['materials'][number], lamp: boolean, lights?: Scene['lights'], size = 1): Scene => ({
    meshes: [{ positions: new Float32Array([-9, 0, -9, 9, 0, -9, 0, 0, 9, 1, 2, 1, 2, 2, 1, 1, 2, 2, 0, 5, 0, size, 5, 0, 0, 5, size]), materials: new Uint32Array([0, 1, 2]) }],
    materials: [{ baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0] }, link, { baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: lamp ? [5, 5, 5] : [0, 0, 0] }],
    instances: [{ mesh: 0, material: 0 }],
    environment: [1, 1, 1],
    ...(lights ? { lights } : {})
  });
  const mirror = { baseColor: [1, 1, 1], metallic: 1, roughness: 0.1, emission: [0, 0, 0] } as const;

  it('are looked for from the lamps where a scene has a smooth metal or clear glass and a lamp that is not an even sky', () => {
    const glass = { baseColor: [1, 1, 1], metallic: 0, roughness: 0, emission: [0, 0, 0], transmission: 1 } as const;
    const on = (s: Scene): boolean => (prepareScene(s).features & FEATURE_CAUSTICS) !== 0;
    expect(on(scene(mirror, true))).toBe(true);
    expect(on(scene(glass, true))).toBe(true);
    expect(on(scene(mirror, false, [{ kind: 'directional', direction: [0, -1, 0], irradiance: [1, 1, 1] }]))).toBe(true);
    // The sky alone; a rough metal; frosted glass
    expect(on(scene(mirror, false))).toBe(false);
    expect(on(scene({ ...mirror, roughness: 0.3 }, true))).toBe(false);
    expect(on(scene({ ...glass, roughness: 0.5 }, true))).toBe(false);
    expect(prepareScene(scene(mirror, false)).links).toEqual([]);
  });

  it('are looked for from the sky where its picture has a sun far brighter than the rest of it', () => {
    const on = (s: Scene): boolean => (prepareScene(s).features & FEATURE_CAUSTICS) !== 0;
    const even = { width: 8, height: 4, data: new Float32Array(8 * 4 * 3).fill(1) };
    expect(on({ ...scene(mirror, false), environmentMap: skyMap(256, 128) })).toBe(true);
    expect(on({ ...scene(mirror, false), environmentMap: even })).toBe(false);
    expect(environmentTable(skyMap(256, 128)).peak).toBeGreaterThan(SKY_LAMP_PEAK);
    expect(environmentTable(even).peak).toBeCloseTo(1, 6);
  });

  it('leave a lamp that is large from where the mirrors are to the paths from the eye', () => {
    const sun: Scene['lights'] = [{ kind: 'directional', direction: [0, -1, 0], irradiance: [1, 1, 1] }];
    expect(prepareScene(scene(mirror, true)).features & FEATURE_CAUSTIC_LAMPS).not.toBe(0);
    expect(prepareScene(scene(mirror, true, undefined, 6)).features & (FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS)).toBe(0);
    // With a light without a size beside it the kernel works for that one alone
    expect(prepareScene(scene(mirror, true, sun, 6)).features & (FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS)).toBe(FEATURE_CAUSTICS);
  });

  it('cross a pane, thin smooth glass with nothing else on it, as though it were not there, in fog too', () => {
    const glass = { baseColor: [1, 1, 1], metallic: 0, roughness: 0, emission: [0, 0, 0], transmission: 1, thinWalled: true } as const;
    // Whether the scene has panes, and what the glass's material says it is (0 solid, 1 a thin wall, 2 a pane)
    const kind = (s: Scene): [boolean, number] => {
      const prepared = prepareScene(s);
      const tables = readTables(prepared.tables);
      return [(prepared.features & FEATURE_PANES) !== 0, at(tables.words, tables.materials + MATERIAL_WORDS + MATERIAL.thin)];
    };
    expect(kind(scene(glass, true))).toEqual([true, 2]);
    expect(kind(scene({ ...glass, thinWalled: false }, true))).toEqual([false, 0]);
    expect(kind(scene({ ...glass, roughness: 0.1 }, true))).toEqual([false, 1]);
    expect(kind(scene({ ...glass, clearcoat: 1 }, true))).toEqual([false, 1]);
    expect(kind({ ...scene(glass, true), fog: { density: 0.1, color: [1, 1, 1] } })).toEqual([true, 2]);
  });

  it('are aimed at a ball that holds the triangles of those materials and no more', () => {
    const [ball, ...others] = prepareScene(scene(mirror, true)).links;
    const [x, y, z, r] = ball ?? [];
    expect(others).toEqual([]);
    expect([x, y, z]).toEqual([1.5, 2, 1.5]);
    expect(r).toBeCloseTo(Math.SQRT1_2, 3);
    expect(r).toBeGreaterThanOrEqual(Math.SQRT1_2);
  });

  it('are aimed at a ball for each group of links far apart, and at one ball where that fills less', () => {
    const triangle = (x: number, size: number): number[] => [x, 0, 0, x + size, 0, 0, x, size, 0];
    // Two small triangles 10 apart: two balls, each around its own
    const apart = ballsAround(Float64Array.from([...triangle(0, 1), ...triangle(10, 1)]));
    expect(apart.length).toBe(2);
    for (const [, , , r] of apart) expect(r).toBeLessThan(1);
    expect(apart.map(([cx]) => Math.round(cx ?? 0)).sort((a, b) => a - b)).toEqual([1, 11]);
    // The halves of a square are not cut apart: two balls would fill more than one
    expect(ballsAround(Float64Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0])).length).toBe(1);
    // Never more than CAUSTIC_BALLS, and every corner is in a ball
    const many = Array.from({ length: 20 }, (_, i) => triangle(i * 10, 1)).flat();
    const balls = ballsAround(Float64Array.from(many));
    expect(balls.length).toBe(CAUSTIC_BALLS);
    for (let c = 0; c < many.length; c += 3) {
      expect(balls.some(([cx, cy, cz, r]) => Math.hypot((many[c] ?? 0) - cx, (many[c + 1] ?? 0) - cy, (many[c + 2] ?? 0) - cz) <= r)).toBe(true);
    }
  });
});

describe("the light's kernel where a render chooses whether it stays", () => {
  const halves = (first: number[], second: number[]): [Float32Array, Float32Array] => [Float32Array.from(first), Float32Array.from(second)];

  it('is tried only under lights that the paths from the eye meet often enough', () => {
    const mirror = { baseColor: [1, 1, 1], metallic: 1, roughness: 0.1, emission: [0, 0, 0] } as const;
    // A floor, a small mirror two units up, and two lamps three units over it, `size` and `other` along two sides
    const lamp = (size: number): Scene['materials'][number] => ({ baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: size > 0 ? [5, 5, 5] : [0, 0, 0] });
    const scene = (size: number, lights?: Scene['lights'], other = 0, otherMaterial = 2): Scene => ({
      meshes: [{ positions: new Float32Array([-9, 0, -9, 9, 0, -9, 0, 0, 9, 1, 2, 1, 2, 2, 1, 1, 2, 2, 0, 5, 0, size, 5, 0, 0, 5, size, 2, 5, 2, 2 + other, 5, 2, 2, 5, 2 + other]), materials: new Uint32Array([0, 1, 2, otherMaterial]) }],
      materials: [{ baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0] }, mirror, lamp(size), lamp(other)],
      instances: [{ mesh: 0, material: 0 }],
      environment: [1, 1, 1],
      ...(lights ? { lights } : {})
    });
    const sun = (angle?: number): Scene['lights'] => [{ kind: 'directional', direction: [0, -1, 0], irradiance: [1, 1, 1], ...(angle === undefined ? {} : { angle }) }];
    expect(prepareScene(scene(1)).tried).toBe(true);
    expect(prepareScene(scene(0, sun(0.3))).tried).toBe(true);
    // A lamp too small; the sun's disc; lights without a size
    expect(prepareScene(scene(0.3)).tried).toBe(false);
    expect(prepareScene(scene(0, sun(SUN_ANGLE))).tried).toBe(false);
    expect(prepareScene(scene(0, sun())).tried).toBe(false);
    expect(prepareScene(scene(1, [{ kind: 'point', position: [0, 3, 0], intensity: [1, 1, 1] }])).tried).toBe(false);
    // A small lamp beside a large one: of the large one's material they are one light, of its own it is too small
    expect(prepareScene(scene(1, undefined, 0.3)).tried).toBe(true);
    expect(prepareScene(scene(1, undefined, 0.3, 3)).tried).toBe(false);
  });

  it('reads the judged pixels half-way to the choice and at it, in whole rows spread over the image', () => {
    expect([0, LIGHT_HALF - 1, LIGHT_HALF, LIGHT_CHOSEN_AT - 1, LIGHT_CHOSEN_AT].map(judgedAt)).toEqual([LIGHT_HALF, LIGHT_HALF, LIGHT_CHOSEN_AT, LIGHT_CHOSEN_AT, Infinity]);
    expect(judgedRows(256, 4)).toEqual([0, 1, 2, 3]);
    // 1280 × 720: every 8th row, 115,200 pixels
    const rows = judgedRows(1280, 720);
    expect(rows.length).toBe(90);
    expect(rows.slice(0, 3)).toEqual([4, 12, 20]);
  });

  it("adds what the light's kernel summed to what the paths from the eye did", () => {
    const accum = new Float32Array([1, 2, 3, 4, 0, 0, 0, 4]);
    const sums = new Uint32Array(16);
    // The first pixel's red: 10 units; the second's green: 2³² units, in the high word
    sums[0] = 10;
    sums[8 + 4 + 1] = 1;
    const lum = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    expect(Array.from(judgedLight(accum))).toEqual([Math.fround(lum(1, 2, 3)), 0]);
    const both = judgedLight(accum, sums, 0.5);
    expect(both[0]).toBeCloseTo(lum(6, 2, 3), 5);
    expect(both[1]).toBeCloseTo(lum(0, 2 ** 31, 0), -3);
    expect(Array.from(halfMean(Float32Array.of(8, 4), Float32Array.of(4, 4)))).toEqual([4 / LIGHT_HALF, 0]);
    expect(Array.from(halfMean(Float32Array.of(8, 4)))).toEqual([8 / LIGHT_HALF, 4 / LIGHT_HALF]);
  });

  it('stays where a sample with it has less than 0.4 of the spread of a sample without: three times the time, the halves overstating it 1.2 times', () => {
    // A row of four with the same spread in every pixel, so how a pixel is weighed drops out of the answer
    const kernel = halves([1, 1, 1, 1], [1.1, 0.9, 1.1, 0.9]);
    const noisier = chooseLight(kernel, halves([1, 1, 1, 1], [1.4, 0.6, 1.4, 0.6]), 4);
    expect(noisier.kept).toBe(true);
    expect(noisier.noise).toBeCloseTo(1 / 16, 5);
    const alike = chooseLight(kernel, halves([1, 1, 1, 1], [1.15, 0.85, 1.15, 0.85]), 4);
    expect(alike.kept).toBe(false);
    expect(alike.noise).toBeCloseTo(4 / 9, 5);
    // On each side of 0.4: (0.2 / 0.34)² = 0.346 and (0.2 / 0.31)² = 0.416
    expect(chooseLight(kernel, halves([1, 1, 1, 1], [1.17, 0.83, 1.17, 0.83]), 4).kept).toBe(true);
    expect(chooseLight(kernel, halves([1, 1, 1, 1], [1.155, 0.845, 1.155, 0.845]), 4).kept).toBe(false);
    // The same samples by both: the kernel only costs
    expect(chooseLight(kernel, kernel, 4)).toEqual({ kept: false, noise: 1 });
  });

  it('counts a bright sample that the paths from the eye alone bring to a dark pixel in full', () => {
    // Two rows of three: a bright one, where a sample gives 1.2 in one half and 0.2 in the other (image 0.7), and a black one
    const kernel = halves([1.2, 1.2, 1.2, 0, 0, 0], [0.2, 0.2, 0.2, 0, 0, 0]);
    // The same samples by both: only the bright row's spread, 1² × 2 a pixel
    expect(chooseLight(kernel, kernel, 3)).toEqual({ kept: false, noise: 1 });
    // A sample of 1 in the middle of the black row counts 1² × 100, more than the bright row's 6
    const lit = chooseLight(kernel, halves([1.2, 1.2, 1.2, 0, 1, 0], [0.2, 0.2, 0.2, 0, 0, 0]), 3);
    expect(lit.noise).toBeCloseTo(6 / 106, 5);
    expect(lit.kept).toBe(true);
  });

  it('counts a bright sample of its own in a dark row in full', () => {
    // A black row of three: the kernel brings 1.2 to the middle pixel in one half, the paths from the eye alone 1 to each end
    const kernel = halves([0, 1.2, 0], [0, 0, 0]);
    const alone = halves([1, 0, 1], [0, 0, 0]);
    // The middle pixel against the black beside it: 1.2² × 100 = 144. An end against the mean of 0.6 and 0, 0.3: 1² × 10
    const beside = chooseLight(kernel, alone, 3);
    expect(beside.noise).toBeCloseTo(144 / 20, 5);
    expect(beside.kept).toBe(false);
    // Against its own image (each pixel a row of its own) a sample counts under 4 however bright, here 1.44 / 0.37, and an end 100: the kernel would stay
    const own = chooseLight(kernel, alone, 1);
    expect(own.noise).toBeCloseTo(1.44 / 0.37 / 200, 5);
    expect(own.kept).toBe(true);
  });

  it('counts a bright sample that the same path from the eye brings with it and without for both', () => {
    // A row of two. In the first pixel the kernel gives 0.3 and 0.1 (image 0.2), the paths from the eye alone 1 and 0; the second is black
    const without = chooseLight(halves([0.3, 0], [0.1, 0]), halves([1, 0], [0, 0]), 2);
    // The first pixel against the black beside it: 0.2² × 100 = 4 and 1² × 100
    expect(without.noise).toBeCloseTo(4 / 100, 5);
    expect(without.kept).toBe(true);
    // 1.4 in the second pixel in one half, with the kernel and without: against the first pixel's 0.2 it counts 1.4² × 20 = 39.2 for both.
    // The first pixel, now against 0.7: 0.2² × 2 = 0.08 and 1² × 2
    const shared = chooseLight(halves([0.3, 1.4], [0.1, 0]), halves([1, 1.4], [0, 0]), 2);
    expect(shared.noise).toBeCloseTo(39.28 / 41.2, 5);
    expect(shared.kept).toBe(false);
  });

  it('counts a pixel against the pixels beside it in its own row only', () => {
    // Four pixels: black, bright (2.2 and 2 in the halves, image 2.1), black, black; the paths from the eye alone bring 1 to the third
    const kernel = halves([0, 2.2, 0, 0], [0, 2, 0, 0]);
    const alone = halves([0, 2.2, 1, 0], [0, 2, 0, 0]);
    // The bright pixel, against the black beside it however the rows lie: 0.2² × 100 = 4 for both.
    // In two rows of two, the third pixel starts a black row: 1² × 100
    const rows = chooseLight(kernel, alone, 2);
    expect(rows.noise).toBeCloseTo(4 / 104, 5);
    expect(rows.kept).toBe(true);
    // In one row of four it lies beside the bright pixel, against the mean of 0, 2.1 and 0, 0.7: 1² × 2
    const row = chooseLight(kernel, alone, 4);
    expect(row.noise).toBeCloseTo(4 / 6, 5);
    expect(row.kept).toBe(false);
  });

  it('counts a pixel at the end of a row against the pixels there are beside it, and a pixel alone in its row against its own image', () => {
    // Three pixels of image 0.2, 0.2 and 0 with the kernel, which gives 0.3 and 0.1 in the first; the paths from the eye alone bring 1 to the last
    const kernel = halves([0.3, 0.2, 0], [0.1, 0.2, 0]);
    const alone = halves([0.2, 0.2, 1], [0.2, 0.2, 0]);
    // A row of three. The first pixel against the mean of 0.2 and 0, 0.1: 0.2² × 50 = 2. The last against 0.2: 1² × 20
    expect(chooseLight(kernel, alone, 3).noise).toBeCloseTo(2 / 20, 5);
    // Three rows of one. The first pixel against its own 0.2: 0.2² × 20 = 0.8. The last against its own 0: 1² × 100
    expect(chooseLight(kernel, alone, 1).noise).toBeCloseTo(0.8 / 100, 5);
  });

  it('stays where nothing tells that the paths from the eye alone do as well', () => {
    expect(chooseLight(halves([], []), halves([], []), 1)).toEqual({ kept: true, noise: 1 });
    expect(chooseLight(halves([1], [2]), halves([1], [1]), 1)).toEqual({ kept: true, noise: 1 });
  });
});

describe('the wavelengths of glass that bends colours apart', () => {
  // As spectrum.ts says they are made: CIE 1931 by Wyman et al. 2013, to linear sRGB, the density by r + g + b
  const lobe = (x: number, mu: number, s1: number, s2: number): number => Math.exp(-0.5 * ((x - mu) / (x < mu ? s1 : s2)) ** 2);
  const rgb = (l: number): number[] => {
    const x = 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
    const y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
    const z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
    return [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z].map((v) => Math.max(v, 0));
  };

  it('keep white white and weigh no colour below 0', () => {
    for (let c = 0; c < 3; c++) expect(WAVELENGTHS.reduce((sum, row) => sum + (row[c] ?? 0), 0) / WAVELENGTHS.length).toBeCloseTo(1, 5);
    for (const row of WAVELENGTHS) expect(Math.min(row[0], row[1], row[2])).toBeGreaterThanOrEqual(0);
  });

  it('are the rows the formulas give, placed by their density', () => {
    const [lo, hi, fine] = [380, 730, 20000];
    const sums = Array.from({ length: fine }, (_, i) => rgb(lo + ((i + 0.5) / fine) * (hi - lo)).reduce((a, b) => a + b));
    const floor = 0.02 * Math.max(...sums);
    const cdf = [0];
    for (const s of sums) cdf.push((cdf.at(-1) ?? 0) + s + floor);
    const total = cdf.at(-1) ?? 1;
    const [lF, lC, lD] = [486.13, 656.27, 587.56];
    const rows = WAVELENGTHS.map((_, i) => {
      const u = ((i + 0.5) / WAVELENGTHS.length) * total;
      let j = 0;
      while ((cdf[j + 1] ?? total) < u) j++;
      const l = lo + ((j + (u - (cdf[j] ?? 0)) / ((cdf[j + 1] ?? 0) - (cdf[j] ?? 0))) / fine) * (hi - lo);
      const density = (rgb(l).reduce((a, b) => a + b) + floor) / (total / fine);
      return [...rgb(l).map((v) => v / density), (l ** -2 - lD ** -2) / (lF ** -2 - lC ** -2)];
    });
    const means = [0, 1, 2].map((c) => rows.reduce((sum, row) => sum + (row[c] ?? 0), 0) / rows.length);
    rows.forEach((row, i) => {
      for (let c = 0; c < 3; c++) expect(at(WAVELENGTHS[i] ?? [], c)).toBeCloseTo((row[c] ?? 0) / (means[c] ?? 1), 5);
      expect(at(WAVELENGTHS[i] ?? [], 3)).toBeCloseTo(row[3] ?? 0, 5);
    });
  });
});

describe("the kernels' bindings", () => {
  it('ask for no more storage buffers than a shader stage has on every device', () => {
    const storageBuffers = (...groups: Parameters<typeof layoutEntries>[0][]): number => groups.flatMap(layoutEntries).filter((entry) => entry.buffer && entry.buffer.type !== 'uniform').length;
    expect(storageBuffers(SCENE_GROUP, EYE_GROUP)).toBe(8);
    expect(storageBuffers(SCENE_GROUP, LIGHT_GROUP)).toBeLessThanOrEqual(8);
  });
});
