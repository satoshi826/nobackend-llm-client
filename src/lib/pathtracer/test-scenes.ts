// The scenes the renderers are checked on. The same as scripts/pathtracer/trial/py/gen.py, which renders them with
// Mitsuba 3: a change here is made there too.
import type { Camera, EnvironmentMap, Material, RenderOptions, Scene } from './scene.ts';
import { at, cross, dot, normalize, sub, type Vec3 } from './vec.ts';

export interface TestScene {
  scene: Scene;
  camera: Camera;
}

const diffuse = (color: Vec3): Material => ({ baseColor: color, metallic: 0, roughness: 1, emission: [0, 0, 0], specular: 0 });
const emitter = (radiance: Vec3): Material => ({ baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: radiance, specular: 0 });
const METAL: Material = { baseColor: [1, 1, 1], metallic: 1, roughness: 0.5, emission: [0, 0, 0] };

/** Two triangles a, b, c and a, c, d */
const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): Vec3[] => [a, b, c, a, c, d];

/** A box standing on y = 0, turned about the y axis, its faces wound outwards */
function box(cx: number, cz: number, sx: number, sy: number, sz: number, angle: number): Vec3[] {
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const p = (x: number, y: number, z: number): Vec3 => [cx + x * ca + z * sa, y, cz - x * sa + z * ca];
  const hx = sx / 2;
  const hz = sz / 2;
  const lbn = p(-hx, 0, -hz);
  const rbn = p(hx, 0, -hz);
  const lbf = p(-hx, 0, hz);
  const rbf = p(hx, 0, hz);
  const ltn = p(-hx, sy, -hz);
  const rtn = p(hx, sy, -hz);
  const ltf = p(-hx, sy, hz);
  const rtf = p(hx, sy, hz);
  return [...quad(ltf, rtf, rtn, ltn), ...quad(lbf, rbf, rtf, ltf), ...quad(rbn, lbn, ltn, rtn), ...quad(rbf, rbn, rtn, rtf), ...quad(lbn, lbf, ltf, ltn)];
}

/** A sphere of latitude rings and longitude segments about a centre (the origin without one), with its true normals */
function sphere(radius: number, segments: number, rings: number, centre: Vec3 = [0, 0, 0]): { positions: Float32Array; normals: Float32Array } {
  const normal = (ring: number, segment: number): Vec3 => {
    const theta = (Math.PI * ring) / rings;
    const phi = (2 * Math.PI * segment) / segments;
    return [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
  };
  const normals: number[] = [];
  const triangle = (a: Vec3, b: Vec3, c: Vec3): void => {
    // Wound so that the front faces outwards
    if (dot(cross(sub(b, a), sub(c, a)), a) < 0) normals.push(...a, ...c, ...b);
    else normals.push(...a, ...b, ...c);
  };
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      if (ring !== 0) triangle(normal(ring, segment), normal(ring, segment + 1), normal(ring + 1, segment));
      if (ring !== rings - 1) triangle(normal(ring, segment + 1), normal(ring + 1, segment + 1), normal(ring + 1, segment));
    }
  }
  return { positions: new Float32Array(normals.map((n, i) => n * radius + (centre[i % 3] ?? 0))), normals: new Float32Array(normals) };
}

function build(parts: { triangles: Vec3[] | { positions: Float32Array; normals: Float32Array }; material: Material }[], environment: Vec3, camera: Camera): TestScene {
  const scene: Scene = { meshes: [], materials: [], instances: [], environment };
  parts.forEach(({ triangles, material }, i) => {
    scene.meshes.push(Array.isArray(triangles) ? { positions: new Float32Array(triangles.flat()) } : triangles);
    scene.materials.push(material);
    scene.instances.push({ mesh: i, material: i });
  });
  return { scene, camera };
}

/** The Cornell box: x in [-1, 1], y in [0, 2], z in [-1, 1], open at z = +1, all diffuse */
export function cornell(): TestScene {
  const white: Vec3 = [0.73, 0.73, 0.73];
  const s = 0.3;
  return build(
    [
      { triangles: quad([-1, 0, 1], [1, 0, 1], [1, 0, -1], [-1, 0, -1]), material: diffuse(white) },
      { triangles: quad([-1, 2, -1], [1, 2, -1], [1, 2, 1], [-1, 2, 1]), material: diffuse(white) },
      { triangles: quad([-1, 0, -1], [1, 0, -1], [1, 2, -1], [-1, 2, -1]), material: diffuse(white) },
      { triangles: quad([-1, 0, 1], [-1, 0, -1], [-1, 2, -1], [-1, 2, 1]), material: diffuse([0.63, 0.065, 0.05]) },
      { triangles: quad([1, 0, -1], [1, 0, 1], [1, 2, 1], [1, 2, -1]), material: diffuse([0.14, 0.45, 0.091]) },
      { triangles: box(0.35, 0.35, 0.6, 0.6, 0.6, (-17 * Math.PI) / 180), material: diffuse(white) },
      { triangles: box(-0.35, -0.3, 0.6, 1.2, 0.6, (20 * Math.PI) / 180), material: diffuse(white) },
      { triangles: quad([-s, 1.999, -s], [s, 1.999, -s], [s, 1.999, s], [-s, 1.999, s]), material: emitter([20, 20, 20]) }
    ],
    [0, 0, 0],
    { position: [0, 1, 4.9], target: [0, 1, 0], up: [0, 1, 0], fovY: 30 }
  );
}

const SPHERE_CAMERA: Camera = { position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fovY: 30 };

/**
 * The furnace: a unit sphere under a sky of radiance 1. A white diffuse sphere gives back all it gets, so it cannot
 * be told from the sky; a white metal one, drawn as Mitsuba draws it, loses what its microfacets do not pass on.
 */
export function furnace(material: 'diffuse' | 'metal', segments = 256, rings = 128): TestScene {
  return build([{ triangles: sphere(1, segments, rings), material: material === 'metal' ? METAL : diffuse([1, 1, 1]) }], [1, 1, 1], SPHERE_CAMERA);
}

/**
 * The furnace for every part of the surface at once (not in gen.py): white spheres under a sky of radiance 1 —
 * diffuse, rough metal, smoother metal under white sheen and a clear coat; diffuse under the dielectric's shiny layer (tinted, with an index of
 * refraction of 1.8), solid rough glass, thin-walled glass — over a floor whose normal texture tilts it by 64°. Nothing loses light, so the whole image is the sky's 1.
 */
export function furnaceAll(segments = 256, rings = 128): TestScene {
  const white = diffuse([1, 1, 1]);
  const ball = (x: number, y: number, material: Material): { triangles: ReturnType<typeof sphere>; material: Material } => ({ triangles: sphere(0.38, segments, rings, [x, y, 0]), material });
  const { scene, camera } = build(
    [
      ball(-0.85, 0.45, white),
      ball(0, 0.45, METAL),
      ball(0.85, 0.45, { ...METAL, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.3, sheenColor: [1, 1, 1], sheenRoughness: 0.4 }),
      ball(-0.85, -0.45, { ...white, roughness: 0.5, specular: 1, specularColor: [1, 0.5, 0.2], ior: 1.8 }),
      ball(0, -0.45, { ...white, roughness: 0.5, specular: 1, transmission: 1 }),
      ball(0.85, -0.45, { ...white, roughness: 0.3, specular: 1, transmission: 1, thinWalled: true }),
      { triangles: quad([-1.3, -0.95, 1.2], [1.3, -0.95, 1.2], [1.3, -0.95, -1.2], [-1.3, -0.95, -1.2]), material: { ...white, normalTexture: 0 } }
    ],
    [1, 1, 1],
    SPHERE_CAMERA
  );
  const floor = scene.meshes[6];
  if (floor) floor.uvs = quadUvs(1, 1);
  scene.textures = [{ width: 1, height: 1, data: new Uint8Array([242, 128, 183, 255]) }];
  return { scene, camera };
}

const LAMP = quad([1.2, 2.2, 1.0], [1.2, 3.0, -0.4], [2.6, 2.4, -0.4], [2.6, 1.6, 1.0]);

/** A sphere of rough solid glass over a white floor, lit by a quad that faces it, under a dim sky */
export function glassLit(segments = 256, rings = 128): TestScene {
  return build(
    [
      { triangles: sphere(1, segments, rings), material: { ...diffuse([1, 1, 1]), roughness: 0.3, specular: 1, transmission: 1, ior: 1.5 } },
      { triangles: quad([-2.5, -1.05, 2.5], [2.5, -1.05, 2.5], [2.5, -1.05, -2.5], [-2.5, -1.05, -2.5]), material: diffuse([0.8, 0.8, 0.8]) },
      { triangles: LAMP, material: emitter([10, 10, 10]) }
    ],
    [0.2, 0.2, 0.2],
    SPHERE_CAMERA
  );
}

/**
 * A sky as a picture, made from a formula (gen.py has the same): blue above, grey towards the horizon with five
 * lighter and darker stripes around it, brown below, and a sun of 1.6° that gives six times the light of the rest
 */
export function skyMap(width = 1024, height = 512): EnvironmentMap {
  const data = new Float32Array(width * height * 3);
  const sun = normalize([0.6, 0.65, 0.45]);
  const [horizon, zenith, ground] = [[0.8, 0.85, 0.9], [0.2, 0.4, 0.9], [0.25, 0.22, 0.2]];
  for (let y = 0; y < height; y++) {
    const theta = (Math.PI * (y + 0.5)) / height;
    for (let x = 0; x < width; x++) {
      const phi = 2 * Math.PI * ((x + 0.5) / width - 0.5);
      const d: Vec3 = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
      const up = d[1];
      const stripes = 1 + 0.25 * Math.sin(5 * phi) * (1 - Math.abs(up));
      const glow = 2000 * Math.exp(-(1 - dot(d, sun)) / 0.0008);
      for (let c = 0; c < 3; c++) {
        const base = up >= 0 ? at(horizon, c) + (at(zenith, c) - at(horizon, c)) * up : at(ground, c) * (1 + 0.5 * up);
        data[(y * width + x) * 3 + c] = base * stripes + glow;
      }
    }
  }
  return { width, height, data };
}

/** The rough metal sphere over a white floor under the sky's picture: the sun casts the sphere's shadow */
export function skyLit(segments = 256, rings = 128): TestScene {
  const { scene, camera } = build(
    [
      { triangles: sphere(1, segments, rings), material: METAL },
      { triangles: quad([-2.5, -1.05, 2.5], [2.5, -1.05, 2.5], [2.5, -1.05, -2.5], [-2.5, -1.05, -2.5]), material: diffuse([0.8, 0.8, 0.8]) }
    ],
    [1, 1, 1],
    SPHERE_CAMERA
  );
  scene.environmentMap = skyMap();
  return { scene, camera };
}

/**
 * The metal sphere over a white floor under a dim sky, lit by three lights without a size (gen.py has the same): a
 * point light, a spot light with a hard edge and a directional light
 */
export function lampsLit(segments = 256, rings = 128): TestScene {
  const { scene, camera } = build(
    [
      { triangles: sphere(1, segments, rings), material: METAL },
      { triangles: quad([-2.5, -1.05, 2.5], [2.5, -1.05, 2.5], [2.5, -1.05, -2.5], [-2.5, -1.05, -2.5]), material: diffuse([0.8, 0.8, 0.8]) }
    ],
    [0.1, 0.1, 0.1],
    SPHERE_CAMERA
  );
  const cone = Math.cos((20 * Math.PI) / 180);
  scene.lights = [
    { kind: 'point', position: [-2, 1.5, 1.5], intensity: [12, 9, 6] },
    { kind: 'spot', position: [2.5, 3, 2], direction: [-2.2, -4.05, -1.5], intensity: [60, 60, 80], cosOuter: cone, cosInner: cone },
    { kind: 'directional', direction: [-0.3, -1, -0.5], irradiance: [0.6, 0.7, 0.8] }
  ];
  return { scene, camera };
}

/** The metal sphere lit by a quad that faces it, under a dim sky */
export function conductorLit(segments = 256, rings = 128): TestScene {
  return build(
    [
      { triangles: sphere(1, segments, rings), material: METAL },
      // Wound so that its front faces the sphere
      { triangles: LAMP, material: emitter([10, 10, 10]) }
    ],
    [0.2, 0.2, 0.2],
    SPHERE_CAMERA
  );
}

/**
 * The Cornell box with a textured floor (a texture of odd size, repeated) and, standing before the camera, a screen
 * whose texture cuts holes in it (alpha cutoff, mirrored): what textures add to the renderers
 */
export function textured(): TestScene {
  const { scene, camera } = cornell();
  const floor = scene.meshes[0];
  const floorMaterial = scene.materials[0];
  if (!floor || !floorMaterial) throw new Error('The Cornell box has a floor');
  floor.uvs = new Float32Array([0, 2.5, 2.5, 2.5, 2.5, 0, 0, 2.5, 2.5, 0, 0, 0]);
  floorMaterial.baseColor = [1, 1, 1];
  floorMaterial.baseColorTexture = 0;

  const checker = new Uint8Array(37 * 23 * 4);
  for (let y = 0; y < 23; y++) {
    for (let x = 0; x < 37; x++) {
      const light = ((x >> 2) + (y >> 2)) % 2 === 0;
      checker.set([light ? 230 : 40 + x * 4, light ? 200 : 60, light ? 180 - y * 5 : 90 + y * 6, 255], (y * 37 + x) * 4);
    }
  }
  const holes = new Uint8Array(32 * 32 * 4);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const distance = Math.hypot(x - 20, y - 12);
      holes.set([120 + x * 4, 200 - y * 3, 90, Math.max(0, Math.min(255, Math.round(255 * (1.3 - distance / 12))))], (y * 32 + x) * 4);
    }
  }
  scene.textures = [
    { width: 37, height: 23, data: checker },
    { width: 32, height: 32, data: holes, wrapU: 'mirror', wrapV: 'mirror' }
  ];
  scene.meshes.push({
    positions: new Float32Array(quad([-0.9, 0.2, 0.75], [0.9, 0.2, 0.75], [0.9, 1.6, 0.75], [-0.9, 1.6, 0.75]).flat()),
    uvs: new Float32Array([-0.5, 1.5, 1.5, 1.5, 1.5, -0.5, -0.5, 1.5, 1.5, -0.5, -0.5, -0.5])
  });
  scene.materials.push({ ...diffuse([1, 1, 1]), baseColorTexture: 1, alpha: 0.9, alphaCutoff: 0.5 });
  scene.instances.push({ mesh: scene.meshes.length - 1, material: scene.materials.length - 1 });
  return { scene, camera };
}

/** The uvs of `quads` quads made by quad(): each covers the texture `repeat` times, its first corner at the bottom left */
function quadUvs(quads: number, repeat: number): Float32Array {
  const one = [0, repeat, repeat, repeat, repeat, 0, 0, repeat, repeat, 0, 0, 0];
  return new Float32Array(Array.from({ length: quads }, () => one).flat());
}

/**
 * The Cornell box with what stage 3b's first part adds: a shiny floor whose normal texture makes bumps and whose
 * other texture changes its roughness, a tall box with the dielectric's shiny layer, a short box that is metal in
 * stripes (a texture), and on the back wall a panel that emits a pattern (a texture) as a second light
 */
export function materials(): TestScene {
  const { scene, camera } = cornell();
  const [floor, , , , , short, tall] = scene.meshes;
  const [floorMaterial, , , , , shortMaterial, tallMaterial] = scene.materials;
  if (!floor || !short || !tall || !floorMaterial || !shortMaterial || !tallMaterial) throw new Error('The Cornell box has a floor and two boxes');

  // Round bumps, 4 across the texture: x and y lean away from each bump's top
  const bumps = new Uint8Array(32 * 32 * 4);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const dx = ((x % 8) - 3.5) / 4;
      const dy = -((y % 8) - 3.5) / 4;
      const inside = dx * dx + dy * dy < 0.7;
      const n: Vec3 = inside ? [dx * 0.7, dy * 0.7, Math.sqrt(1 - 0.49 * (dx * dx + dy * dy))] : [0, 0, 1];
      bumps.set([Math.round((n[0] * 0.5 + 0.5) * 255), Math.round((n[1] * 0.5 + 0.5) * 255), Math.round((n[2] * 0.5 + 0.5) * 255), 255], (y * 32 + x) * 4);
    }
  }
  // Green: roughness from smooth to rough across; blue: metal in stripes
  const surface = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) surface.set([0, 60 + x * 12, (y >> 2) % 2 === 0 ? 255 : 0, 255], (y * 16 + x) * 4);
  }
  const pattern = new Uint8Array(8 * 8 * 4);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) pattern.set((x + y) % 2 === 0 ? [255, 190, 120, 255] : [20, 60, 200, 255], (y * 8 + x) * 4);
  }
  scene.textures = [
    { width: 32, height: 32, data: bumps },
    { width: 16, height: 16, data: surface, wrapU: 'clamp', wrapV: 'repeat' },
    { width: 8, height: 8, data: pattern, wrapU: 'clamp', wrapV: 'clamp' }
  ];

  floor.uvs = quadUvs(1, 3);
  Object.assign(floorMaterial, { baseColor: [0.6, 0.6, 0.65], roughness: 0.6, specular: 1, normalTexture: 0, normalScale: 1.5, metallicRoughnessTexture: 1 });
  short.uvs = quadUvs(5, 1);
  Object.assign(shortMaterial, { baseColor: [0.9, 0.7, 0.3], metallic: 1, roughness: 0.5, specular: 1, metallicRoughnessTexture: 1 });
  Object.assign(tallMaterial, { baseColor: [0.2, 0.3, 0.7], roughness: 0.25, specular: 1 });
  scene.meshes.push({ positions: new Float32Array(quad([-0.6, 0.9, -0.999], [0.6, 0.9, -0.999], [0.6, 1.7, -0.999], [-0.6, 1.7, -0.999]).flat()), uvs: quadUvs(1, 1) });
  scene.materials.push({ ...emitter([3, 3, 3]), emissiveTexture: 2 });
  scene.instances.push({ mesh: scene.meshes.length - 1, material: scene.materials.length - 1 });
  return { scene, camera };
}

/**
 * The furnace for what leaves a surface on its far side (not in gen.py): white spheres under a sky of radiance 1,
 * given as a picture so that light from the far side is looked for in it too, over a white floor that lets light
 * through as well. Above, thin spheres whose diffuse part lets light through, under the dielectric's shiny layer and
 * without it; below, glass that scatters: a thin wall, and a solid that scatters inside and takes nothing. Nothing
 * loses light, so the whole image is the sky's 1.
 */
export function farFurnace(segments = 128, rings = 64): TestScene {
  const white = diffuse([1, 1, 1]);
  const ball = (x: number, y: number): ReturnType<typeof sphere> => sphere(0.38, segments, rings, [x, y, 0]);
  const glass: Material = { ...white, roughness: 0.2, specular: 1, transmission: 1, scatterColor: [1, 1, 1], scatterAnisotropy: 0.3 };
  const { scene, camera } = build(
    [
      { triangles: ball(-0.45, 0.45), material: { ...white, roughness: 0.5, specular: 1, diffuseTransmission: 0.6, thinWalled: true } },
      { triangles: ball(0.45, 0.45), material: { ...white, diffuseTransmission: 1, thinWalled: true } },
      { triangles: ball(-0.45, -0.45), material: { ...glass, scatterStrength: 0.7, thinWalled: true } },
      { triangles: ball(0.45, -0.45), material: { ...glass, attenuationColor: [0.05, 0.05, 0.05], attenuationDistance: 0.25 } },
      { triangles: quad([-1.6, -0.95, 1.2], [1.6, -0.95, 1.2], [1.6, -0.95, -1.2], [-1.6, -0.95, -1.2]), material: { ...white, diffuseTransmission: 0.3, thinWalled: true } }
    ],
    [1, 1, 1],
    SPHERE_CAMERA
  );
  scene.environmentMap = { width: 64, height: 32, data: new Float32Array(64 * 32 * 3).fill(1) };
  return { scene, camera };
}

/**
 * A solid ball of smooth glass that scatters inside, over a grey floor under a white sky (not in gen.py): what light
 * meets inside is (3, 5, 8) for each unit of length, the colour after many scatterings (0.9, 0.7, 0.4), its
 * scatterings lean onwards (g = 0.4). measure.ts media draws it with Cycles too.
 */
export function mediumBall(segments = 128, rings = 64): TestScene {
  const ball: Material = { baseColor: [1, 1, 1], metallic: 0, roughness: 0, emission: [0, 0, 0], transmission: 1, attenuationColor: [Math.exp(-3), Math.exp(-5), Math.exp(-8)], attenuationDistance: 1, scatterColor: [0.9, 0.7, 0.4], scatterAnisotropy: 0.4 };
  return build(
    [
      { triangles: sphere(1, segments, rings), material: ball },
      { triangles: quad([-4, -1, 4], [4, -1, 4], [4, -1, -4], [-4, -1, -4]), material: diffuse([0.5, 0.5, 0.5]) }
    ],
    [1, 1, 1],
    { position: [0, 1.2, 4.5], target: [0, -0.1, 0], up: [0, 1, 0], fovY: 35 }
  );
}

/**
 * A room without a ceiling in fog, lit by a panel above and a dim sky (not in gen.py): a grey floor, a white box and
 * a red wall. The fog takes 0.15 of the light for each unit of length and scatters (0.9, 0.8, 0.7) of it on.
 * `pane`: a pane of thin green glass also stands in the fog, under the panel's right half and before the box's left.
 * `fog`: false, the room without the fog. measure.ts media draws it with Cycles too.
 */
export function fogRoom(pane = false, fog = true): TestScene {
  const grey = diffuse([0.6, 0.6, 0.6]);
  const glass: Material = { baseColor: [0.8, 0.95, 0.85], metallic: 0, roughness: 0, emission: [0, 0, 0], transmission: 1, thinWalled: true };
  const { scene, camera } = build(
    [
      { triangles: quad([-3, 0, 3], [3, 0, 3], [3, 0, -3], [-3, 0, -3]), material: grey },
      { triangles: quad([-3, 0, -3], [3, 0, -3], [3, 3, -3], [-3, 3, -3]), material: diffuse([0.7, 0.2, 0.15]) },
      { triangles: box(-0.8, -0.6, 1.2, 1.4, 1.2, 0.4), material: diffuse([0.8, 0.8, 0.8]) },
      { triangles: quad([0.2, 3, -0.6], [1.6, 3, -0.6], [1.6, 3, 0.8], [0.2, 3, 0.8]), material: emitter([12, 11, 10]) },
      ...(pane ? [{ triangles: quad([-1.6, 0, 2], [0.4, 0, 1.2], [0.4, 2.4, 1.2], [-1.6, 2.4, 2]), material: glass }] : [])
    ],
    [0.15, 0.17, 0.2],
    { position: [0.5, 1.6, 6], target: [0, 1, 0], up: [0, 1, 0], fovY: 50 }
  );
  return { scene: fog ? { ...scene, fog: { density: 0.15, color: [0.9, 0.8, 0.7] } } : scene, camera };
}

// The statistical checks pass with other seeds too (tried: 1, 100, 200, 300)
export const SEED = 1;
export const OPTIONS: RenderOptions = { width: 24, height: 24, samples: 16, maxBounces: 16, rrStart: 8, seed: SEED, frame: 0 };

/** The mean of r, g and b over the image */
export function mean(pixels: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) sum += at(pixels, i) + at(pixels, i + 1) + at(pixels, i + 2);
  return sum / ((pixels.length / 4) * 3);
}
