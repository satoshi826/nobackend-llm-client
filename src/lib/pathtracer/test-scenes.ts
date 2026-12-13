// The scenes the renderers are checked on. The same as scripts/pathtracer/trial/py/gen.py, which renders them with
// Mitsuba 3: a change here is made there too.
import type { Camera, Material, Scene } from './scene.ts';
import { cross, dot, sub, type Vec3 } from './vec.ts';

export interface TestScene {
  scene: Scene;
  camera: Camera;
}

const diffuse = (color: Vec3): Material => ({ baseColor: color, metallic: 0, roughness: 1, emission: [0, 0, 0] });
const emitter = (radiance: Vec3): Material => ({ baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: radiance });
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

/** A sphere of latitude rings and longitude segments about the origin, with its true normals */
function sphere(radius: number, segments: number, rings: number): { positions: Float32Array; normals: Float32Array } {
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
  return { positions: new Float32Array(normals.map((n) => n * radius)), normals: new Float32Array(normals) };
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
 * be told from the sky; a white metal one loses what its microfacets do not pass on.
 */
export function furnace(material: 'diffuse' | 'metal', segments = 256, rings = 128): TestScene {
  return build([{ triangles: sphere(1, segments, rings), material: material === 'metal' ? METAL : diffuse([1, 1, 1]) }], [1, 1, 1], SPHERE_CAMERA);
}

/** The metal sphere lit by a quad that faces it, under a dim sky */
export function conductorLit(segments = 256, rings = 128): TestScene {
  return build(
    [
      { triangles: sphere(1, segments, rings), material: METAL },
      // Wound so that its front faces the sphere
      { triangles: quad([1.2, 2.2, 1.0], [1.2, 3.0, -0.4], [2.6, 2.4, -0.4], [2.6, 1.6, 1.0]), material: emitter([10, 10, 10]) }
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
