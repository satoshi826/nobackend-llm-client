import { describe, expect, it } from 'vitest';
import { filmF0 } from '../iridescence.ts';
import { albedoAt, albedoTable, dielectric, glassAt, glassTable, sheenAlbedoAt } from '../albedo.ts';
import { evalBsdf, layerF0, sampleBsdf, thinAlpha, thinWall, type Surface } from './bsdf.ts';
import { LEAST_ALPHA, SMOOTH_TAIL } from '../prepare.ts';
import { independent as random, pixelKey } from '../rng.ts';
import { at, type Vec3 } from '../vec.ts';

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
