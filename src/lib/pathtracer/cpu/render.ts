// The reference renderer: a path tracer in plain TypeScript, slow and easy to check. The GPU renderer is tested
// against it. A path goes on one segment at a time (advance), as the shader's does.
import { albedoAt } from '../albedo.ts';
import { ATTRIBUTE, ATTRIBUTE_WORDS, EMITTER, EXTRA, EXTRA_WORDS, INSTANCE, INSTANCE_WORDS, LIGHT_WORDS, MATERIAL, TEXTURE, TEXTURE_WORDS, TRIANGLE, TRIANGLE_WORDS } from '../layout.ts';
import { asWords, FEATURE_BACKGROUND, FEATURE_ENVIRONMENT, FEATURE_NORMALS, FEATURE_ANISOTROPY, FEATURE_AREA, FEATURE_BLEND, FEATURE_IRIDESCENCE, FEATURE_COAT, FEATURE_LAYER_MAPS, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_DISPERSION, FEATURE_FOG, FEATURE_SCATTER, FEATURE_SHEEN, FEATURE_PUNCTUAL, FEATURE_SIDES, FEATURE_TINT, FEATURE_TRANSMISSION, luminance, materialAt, readTables, type PreparedScene, type Tables } from '../prepare.ts';
import * as rng from '../rng.ts';
import { cameraBasis, type Camera, type CameraBasis, type RenderOptions } from '../scene.ts';
import { add, at, cross, dot, length, madd, maxComponent, mul, normalize, scale, sub, type Vec3 } from '../vec.ts';
import { baseColorAt, sampleTexture, uvFor } from '../texture.ts';
import { evalBsdf, layerF0, sampleBsdf, surfaceAlpha, type Surface } from './bsdf.ts';
import { NONE, Tracer, type Hit } from './trace.ts';

/**
 * How light is gathered: 'mis' samples the lights and the surface and weighs the two (what the GPU does); 'bsdf'
 * only finds lights by scattering into them, 'light' only by sampling them. All three give the same image once
 * converged, which the tests use.
 */
export type Strategy = 'mis' | 'bsdf' | 'light';

interface Path {
  origin: Vec3;
  direction: Vec3;
  throughput: Vec3;
  radiance: Vec3;
  bounce: number;
  /** The density the surface gave the direction the path now travels in; negative for the camera's ray */
  lastPdf: number;
  /** The triangle the ray starts on */
  instance: number;
  triangle: number;
}

interface Context {
  scene: PreparedScene;
  tables: Tables;
  tracer: Tracer;
  triangleWords: Uint32Array;
  options: RenderOptions;
  strategy: Strategy;
}

const vec = (array: ArrayLike<number>, index: number): Vec3 => [at(array, index), at(array, index + 1), at(array, index + 2)];

/** rows (3 of 4 numbers, from `base`) applied to a point */
const transformPoint = (m: ArrayLike<number>, base: number, p: Vec3): Vec3 => [
  at(m, base) * p[0] + at(m, base + 1) * p[1] + at(m, base + 2) * p[2] + at(m, base + 3),
  at(m, base + 4) * p[0] + at(m, base + 5) * p[1] + at(m, base + 6) * p[2] + at(m, base + 7),
  at(m, base + 8) * p[0] + at(m, base + 9) * p[1] + at(m, base + 10) * p[2] + at(m, base + 11)
];

/** Two unit vectors that make a right-handed frame with n (Duff et al. 2017) */
function frame(n: Vec3): [Vec3, Vec3] {
  const sign = n[2] >= 0 ? 1 : -1;
  const a = -1 / (sign + n[2]);
  const b = n[0] * n[1] * a;
  return [
    [1 + sign * n[0] * n[0] * a, sign * b, -sign * n[0]],
    [b, sign + n[1] * n[1] * a, -n[1]]
  ];
}

const powerHeuristic = (a: number, b: number): number => (a * a) / (a * a + b * b);

/** Where the camera's ray for a sample of a pixel starts, and its direction */
export function cameraRay(basis: CameraBasis, options: RenderOptions, pixel: number, key: number, sample: number): { origin: Vec3; direction: Vec3 } {
  const sampler = options.sampler ?? 'sobol';
  const x = ((pixel % options.width) + rng.random(sampler, key, sample, rng.DIM_PIXEL_X)) / options.width;
  const y = (Math.floor(pixel / options.width) + rng.random(sampler, key, sample, rng.DIM_PIXEL_Y)) / options.height;
  const film = add(basis.forward, add(scale(basis.right, 2 * x - 1), scale(basis.up, 1 - 2 * y)));
  if (!(basis.lens > 0)) return { origin: basis.position, direction: normalize(film) };
  // A thin lens: from a point of it, even over the disc, through the point the pinhole's ray meets in the plane kept sharp
  const r = basis.lens * Math.sqrt(rng.random(sampler, key, sample, rng.DIM_LENS_U));
  const phi = 2 * Math.PI * rng.random(sampler, key, sample, rng.DIM_LENS_V);
  const offset = add(scale(normalize(basis.right), r * Math.cos(phi)), scale(normalize(basis.up), r * Math.sin(phi)));
  return { origin: add(basis.position, offset), direction: normalize(sub(scale(film, basis.focus), offset)) };
}

/** What shading knows of the point a ray hit. Only this function knows how the buffers hold it. */
interface SurfacePoint {
  /** The geometric normal, on the side the ray came from */
  ng: Vec3;
  /** The shading normal, on the same side */
  ns: Vec3;
  /** Whether the ray met the side the triangle winds counter-clockwise */
  front: boolean;
  /** Where the material's record starts in the tables */
  material: number;
  baseColor: Vec3;
  metallic: number;
  roughness: number;
  specular: number;
  /** Radiance the point emits */
  emission: Vec3;
}

/** What a light's triangle emits at a point of it (u, v: the weights of its second and third corners) */
function emissionAt(ctx: Context, material: number, triangle: number, u: number, v: number): Vec3 {
  const emission = vec(ctx.tables.floats, material + MATERIAL.emission);
  const texture = at(ctx.tables.words, material + MATERIAL.emissiveTexture);
  if (texture === 0) return emission;
  const [r, g, b] = sampleTexture(ctx.scene, ctx.tables, texture - 1, ...uvFor(ctx.scene, ctx.tables, texture - 1, triangle, u, v));
  return mul(emission, [r, g, b]);
}

function surfaceAt(ctx: Context, hit: Hit, direction: Vec3): SurfacePoint {
  const { scene, tables } = ctx;
  const m = tables.floats;
  const ib = tables.instances + hit.instance * INSTANCE_WORDS;
  const tb = hit.triangle * TRIANGLE_WORDS;
  const ab = hit.triangle * ATTRIBUTE_WORDS;
  const toWorld = ib + INSTANCE.toWorld[0];
  const p0 = transformPoint(m, toWorld, vec(scene.triangles, tb + TRIANGLE.corners[0]));
  const e1 = sub(transformPoint(m, toWorld, vec(scene.triangles, tb + TRIANGLE.corners[1])), p0);
  const e2 = sub(transformPoint(m, toWorld, vec(scene.triangles, tb + TRIANGLE.corners[2])), p0);
  const face = cross(e1, e2);
  const front = dot(face, direction) < 0;
  const ng = scale(normalize(face), front ? 1 : -1);
  // The corners' normals weighed, then taken to world space (by the transpose of world-to-object)
  const w = 1 - hit.u - hit.v;
  const local = add(add(scale(vec(scene.attributes, ab + ATTRIBUTE.normals[0]), w), scale(vec(scene.attributes, ab + ATTRIBUTE.normals[1]), hit.u)), scale(vec(scene.attributes, ab + ATTRIBUTE.normals[2]), hit.v));
  const ns = normalize(add(add(scale(vec(m, ib + INSTANCE.toObject[0]), local[0]), scale(vec(m, ib + INSTANCE.toObject[1]), local[1])), scale(vec(m, ib + INSTANCE.toObject[2]), local[2])));
  const material = materialAt(tables, ctx.triangleWords, ib, hit.triangle);
  const [r, g, b] = baseColorAt(scene, tables, material, hit.triangle, hit.u, hit.v);
  const point: SurfacePoint = {
    ng,
    ns: dot(ns, ng) < 0 ? scale(ns, -1) : ns,
    front,
    material,
    baseColor: [r, g, b],
    metallic: at(m, material + MATERIAL.metallic),
    roughness: at(m, material + MATERIAL.roughness),
    specular: at(m, material + MATERIAL.specular),
    emission: emissionAt(ctx, material, hit.triangle, hit.u, hit.v)
  };
  const roughnessTexture = at(tables.words, material + MATERIAL.metallicRoughnessTexture);
  if (roughnessTexture > 0) {
    const sampled = sampleTexture(scene, tables, roughnessTexture - 1, ...uvFor(scene, tables, roughnessTexture - 1, hit.triangle, hit.u, hit.v), true);
    point.roughness *= sampled[1];
    point.metallic *= sampled[2];
  }
  const normalTexture = at(tables.words, material + MATERIAL.normalTexture);
  if (normalTexture > 0) {
    // The frame of the texture on this triangle: along u, and up the image (against v), both made square to ns
    // (by the set of uvs the texture is read with)
    const record = tables.textures + (normalTexture - 1) * TEXTURE_WORDS;
    const second = tables.extras > 0 && at(tables.words, record + TEXTURE.set) !== 0;
    const uv = (k: number): number => (second ? at(tables.floats, tables.extras + hit.triangle * EXTRA_WORDS + at(EXTRA.uvs, k)) : at(scene.attributes, ab + at(ATTRIBUTE.uvs, k)));
    // (in the texture's own u and v: its transform turns and stretches the triangle's)
    const turn = (k: number): number => at(tables.floats, record + TEXTURE.transform + k);
    const [x1, y1, x2, y2] = [uv(2) - uv(0), uv(3) - uv(1), uv(4) - uv(0), uv(5) - uv(1)];
    const du1 = turn(0) * x1 + turn(1) * y1;
    const dv1 = turn(3) * x1 + turn(4) * y1;
    const du2 = turn(0) * x2 + turn(1) * y2;
    const dv2 = turn(3) * x2 + turn(4) * y2;
    const alongU = sub(scale(e1, dv2), scale(e2, dv1));
    const alongV = sub(scale(e2, du1), scale(e1, du2));
    const side = du1 * dv2 - du2 * dv1 < 0 ? -1 : 1;
    const t = madd(alongU, point.ns, -dot(alongU, point.ns));
    if (dot(t, t) > 0) {
      const tangent = scale(normalize(t), side);
      const across = cross(point.ns, tangent);
      const bitangent = scale(across, dot(across, alongV) * side > 0 ? -1 : 1);
      const sampled = sampleTexture(scene, tables, normalTexture - 1, ...uvFor(scene, tables, normalTexture - 1, hit.triangle, hit.u, hit.v), true);
      const strength = at(m, material + MATERIAL.normalScale);
      const x = (sampled[0] * 2 - 1) * strength;
      const y = (sampled[1] * 2 - 1) * strength;
      point.ns = normalize(add(add(scale(tangent, x), scale(bitangent, y)), scale(point.ns, sampled[2] * 2 - 1)));
    }
  }
  return point;
}

/** Takes the path one segment further. False when the path has ended (its radiance is then final). */
function advance(ctx: Context, path: Path, key: number, sample: number): boolean {
  const { tables, tracer, options, strategy } = ctx;
  const hit = tracer.closest(path.origin, path.direction, Infinity, path.instance, path.triangle);
  if (!hit) {
    path.radiance = add(path.radiance, mul(path.throughput, tables.environment));
    return false;
  }
  const point = surfaceAt(ctx, hit, path.direction);
  const { ng, front, material } = point;
  // A light is chosen by what its material emits without the texture, so that is what its density is made of
  const power = luminance(vec(tables.floats, material + MATERIAL.emission));

  if (front && power > 0) {
    const emission = point.emission;
    let weight = 1;
    if (path.lastPdf >= 0) {
      if (strategy === 'light') weight = 0;
      else if (strategy === 'mis') {
        const lightPdf = (power * hit.t * hit.t) / (tables.totalPower * -dot(ng, path.direction));
        weight = powerHeuristic(path.lastPdf, lightPdf);
      }
    }
    path.radiance = madd(path.radiance, mul(path.throughput, emission), weight);
  }
  if (path.bounce >= options.maxBounces) return false;

  // Where the shading normal is not the triangle's own it may face away from where the path came, or send the path
  // under the true surface. Ending the path there darkens bumpy and smooth surfaces. Instead the normal that faces
  // away is mirrored in the true surface, and so is a direction that goes under it: no light is lost.
  const mitsuba = options.surface === 'mitsuba';
  const bent = !mitsuba && (ctx.scene.features & FEATURE_NORMALS) !== 0;
  const out = scale(path.direction, -1);
  const ns = bent && !(dot(out, point.ns) > 0) ? madd(scale(point.ns, -1), ng, 2 * dot(point.ns, ng)) : point.ns;
  const [tangent, bitangent] = frame(ns);
  const toLocal = (v: Vec3): Vec3 => [dot(v, tangent), dot(v, bitangent), dot(v, ns)];
  const wo = toLocal(out);
  if (!(wo[2] > 0)) return false;
  const alpha = surfaceAlpha(point.roughness);
  const [once, edge, mean] = albedoAt(tables.floats, tables.albedo, wo[2], Math.sqrt(alpha));
  const surface: Surface = { baseColor: point.baseColor, metallic: point.metallic, alpha, specular: point.specular, f0: layerF0(point.specular), once, edge, mean, mitsuba, transmission: 0, eta: 1.5, thin: false, through: 1 };
  /** What the surface sends towards wo of the light from wi (above the true surface), and the density of wi */
  const scatter = (wi: Vec3): { value: Vec3; pdf: number } => {
    const direct = evalBsdf(surface, wo, toLocal(wi));
    if (!bent) return direct;
    // The direction under the surface that is mirrored to wi
    const under = toLocal(madd(wi, ng, -2 * dot(wi, ng)));
    if (!(under[2] > 0)) return direct;
    const mirrored = evalBsdf(surface, wo, under);
    return { value: add(direct.value, mirrored.value), pdf: direct.pdf + mirrored.pdf };
  };
  const position = madd(path.origin, path.direction, hit.t);
  const dim = rng.DIM_BOUNCE + path.bounce * rng.DIMS_PER_BOUNCE;
  const random = (dimension: number): number => rng.random(options.sampler ?? 'sobol', key, sample, dim + dimension);

  // A point on a light
  if (tables.lightCount > 0 && strategy !== 'bsdf') {
    const u = random(rng.DIM_LIGHT);
    let lo = 0;
    let hi = tables.lightCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (u < at(tables.floats, tables.lights + mid * LIGHT_WORDS + EMITTER.cdf)) hi = mid;
      else lo = mid + 1;
    }
    const lb = tables.lights + lo * LIGHT_WORDS;
    const le1 = vec(tables.floats, lb + EMITTER.edge1);
    const le2 = vec(tables.floats, lb + EMITTER.edge2);
    const su = Math.sqrt(random(rng.DIM_LIGHT_U));
    const sv = random(rng.DIM_LIGHT_V);
    const lamp = at(tables.words, lb + EMITTER.material);
    // Where the lamp's material is below its alpha cutoff it is not there, and sends nothing
    const cutoff = at(tables.floats, lamp + MATERIAL.alphaCutoff);
    const there = !(cutoff > 0 && baseColorAt(ctx.scene, tables, lamp, at(tables.words, lb + EMITTER.triangle), su * (1 - sv), su * sv)[3] < cutoff);
    const radiance: Vec3 = there ? emissionAt(ctx, lamp, at(tables.words, lb + EMITTER.triangle), su * (1 - sv), su * sv) : [0, 0, 0];
    const point = add(vec(tables.floats, lb + EMITTER.corner), add(scale(le1, su * (1 - sv)), scale(le2, su * sv)));
    const toLight = sub(point, position);
    const distance = length(toLight);
    const wi = scale(toLight, 1 / distance);
    const cosLight = -dot(normalize(cross(le1, le2)), wi);
    if (cosLight > 0 && dot(wi, ng) > 0) {
      const bsdf = scatter(wi);
      const lightPdf = (luminance(vec(tables.floats, lb + EMITTER.emission)) * distance * distance) / (tables.totalPower * cosLight);
      if (bsdf.pdf > 0 && !tracer.occluded(position, wi, distance * (1 - 1e-4), hit.instance, hit.triangle)) {
        const weight = strategy === 'mis' ? powerHeuristic(lightPdf, bsdf.pdf) : 1;
        path.radiance = madd(path.radiance, mul(path.throughput, mul(bsdf.value, radiance)), weight / lightPdf);
      }
    }
  }

  // The direction to go on in
  const wiLocal = sampleBsdf(surface, wo, random(rng.DIM_LOBE), random(rng.DIM_BSDF_U), random(rng.DIM_BSDF_V));
  if (!wiLocal) return false;
  const sampled = add(add(scale(tangent, wiLocal[0]), scale(bitangent, wiLocal[1])), scale(ns, wiLocal[2]));
  const above = dot(sampled, ng);
  if (!(above > 0) && !(bent && above < 0)) return false;
  const wi = above > 0 ? sampled : madd(sampled, ng, -2 * above);
  const bsdf = scatter(wi);
  if (!(bsdf.pdf > 0)) return false;
  path.throughput = mul(path.throughput, scale(bsdf.value, 1 / bsdf.pdf));
  path.bounce++;
  if (path.bounce >= options.rrStart) {
    const survive = Math.min(Math.sqrt(maxComponent(path.throughput)), 0.95);
    if (!(random(rng.DIM_ROULETTE) < survive)) return false;
    path.throughput = scale(path.throughput, 1 / survive);
  }
  path.origin = position;
  path.direction = wi;
  path.lastPdf = bsdf.pdf;
  path.instance = hit.instance;
  path.triangle = hit.triangle;
  return true;
}

export interface CpuResult {
  /** r, g, b, 1 for each pixel rendered, rows from the top: the mean of the samples */
  pixels: Float32Array;
  /** Samples left out because they were not finite */
  dropped: number;
}

/** Renders the pixels from `first` up to `end` (numbered row by row from the top left); the whole image without them */
export function renderCpu(scene: PreparedScene, camera: Camera, options: RenderOptions, strategy: Strategy = 'mis', first = 0, end = options.width * options.height): CpuResult {
  // The reference draws whole scenes of what these lines leave: opaque surfaces lit by triangles that emit. The rest
  // is checked formula by formula (cpu/bsdf.ts, environment.ts, punctual.ts against the shader) and as whole scenes
  // against Mitsuba.
  if ((scene.features & FEATURE_TRANSMISSION) !== 0) throw new Error('The CPU reference does not draw glass');
  if ((scene.features & FEATURE_ENVIRONMENT) !== 0) throw new Error('The CPU reference does not draw an environment map');
  if ((scene.features & FEATURE_BACKGROUND) !== 0) throw new Error('The CPU reference does not draw a background');
  if ((scene.features & FEATURE_PUNCTUAL) !== 0) throw new Error('The CPU reference does not draw lights without a size');
  if ((scene.features & FEATURE_TINT) !== 0) throw new Error('The CPU reference does not draw a layer with a colour or an index of refraction of its own');
  if ((scene.features & FEATURE_AREA) !== 0) throw new Error('The CPU reference does not draw rectangles of light');
  if ((scene.features & FEATURE_BLEND) !== 0) throw new Error('The CPU reference does not draw surfaces that are there for a share of the rays');
  if ((scene.features & FEATURE_ANISOTROPY) !== 0) throw new Error('The CPU reference does not draw anisotropy');
  if ((scene.features & FEATURE_IRIDESCENCE) !== 0) throw new Error('The CPU reference does not draw iridescence');
  if ((scene.features & FEATURE_SHEEN) !== 0) throw new Error('The CPU reference does not draw sheen');
  if ((scene.features & FEATURE_COAT) !== 0) throw new Error('The CPU reference does not draw a clear coat');
  if ((scene.features & FEATURE_SIDES) !== 0) throw new Error('The CPU reference does not draw surfaces with one side or lights that emit both ways');
  if ((scene.features & FEATURE_DIFFUSE_TRANSMISSION) !== 0) throw new Error('The CPU reference does not draw diffuse transmission');
  if ((scene.features & FEATURE_SCATTER) !== 0) throw new Error('The CPU reference does not draw glass that scatters');
  if ((scene.features & FEATURE_DISPERSION) !== 0) throw new Error('The CPU reference does not draw glass that bends colours apart');
  if ((scene.features & FEATURE_FOG) !== 0) throw new Error('The CPU reference does not draw fog');
  if ((scene.features & FEATURE_LAYER_MAPS) !== 0) throw new Error('The CPU reference does not draw textures of the layers, nor a roughness or a metallic texture of its own');
  const ctx: Context = { scene, tables: readTables(scene.tables), tracer: new Tracer(scene), triangleWords: asWords(scene.triangles), options, strategy };
  const basis = cameraBasis(camera, options.width, options.height);
  const pixels = new Float32Array((end - first) * 4);
  let dropped = 0;
  for (let pixel = first; pixel < end; pixel++) {
    const key = rng.pixelKey(options.seed, options.frame, pixel);
    let sum: Vec3 = [0, 0, 0];
    for (let sample = 0; sample < options.samples; sample++) {
      const path: Path = { ...cameraRay(basis, options, pixel, key, sample), throughput: [1, 1, 1], radiance: [0, 0, 0], bounce: 0, lastPdf: -1, instance: NONE, triangle: NONE };
      while (advance(ctx, path, key, sample));
      if (path.radiance.every(Number.isFinite)) sum = add(sum, path.radiance);
      else dropped++;
    }
    pixels.set([...scale(sum, 1 / options.samples), 1], (pixel - first) * 4);
  }
  return { pixels, dropped };
}
