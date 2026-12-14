// From a three.js scene to the scene description. Nothing of three.js is imported, not even its types: what is read
// of its objects is written down here, so the path tracer does not depend on a version of it.
//
// Read for now: meshes (positions, normals, the first uvs, the index, material groups), world matrices, and of a
// material its color, metalness, roughness, emissive color and intensity, specularIntensity and specularColor, ior, clearcoat and its roughness, sheen with its colour and roughness, iridescence with its film's index and thickness, anisotropy and its rotation, alphaTest, opacity and
// the maps for color, normal, roughness with metalness, and emission, and its side; point, spot and directional
// lights (a point or spot light's decay is taken as 2, which is three.js's default) and rectangular area lights. Not
// read yet: the background and environment maps, the other maps, the second set of uvs (a texture on it is refused),
// skinning and morph targets.
import type { AreaLight, Camera, Instance, Material, Mesh, PunctualLight, Scene, Texture, Wrap } from './scene.ts';
import type { Vec3 } from './vec.ts';

interface AttributeLike {
  count: number;
  getX(index: number): number;
  getY(index: number): number;
  getZ(index: number): number;
}

interface GeometryLike {
  attributes: Record<string, AttributeLike | undefined>;
  index?: AttributeLike | null;
  groups?: { start: number; count: number; materialIndex?: number }[];
}

interface ColorLike {
  r: number;
  g: number;
  b: number;
}

interface TextureLike {
  image?: unknown;
  wrapS?: number;
  wrapT?: number;
  flipY?: boolean;
  /** The set of uvs it is read with: only the first (0) is supported */
  channel?: number;
  /** Where it is read for a (u, v): by offset, repeat, rotation and center, or by `matrix` when three.js is told not to make that from them */
  offset?: { x: number; y: number };
  repeat?: { x: number; y: number };
  rotation?: number;
  center?: { x: number; y: number };
  matrixAutoUpdate?: boolean;
  matrix?: { elements: ArrayLike<number> };
}

/** A texture's transform as three.js makes it (Matrix3.setUvTransform), or none when it changes nothing */
function uvTransform(source: TextureLike): Texture['transform'] {
  let made: NonNullable<Texture['transform']>;
  if (source.matrixAutoUpdate === false && source.matrix) {
    const e = (i: number): number => source.matrix?.elements[i] ?? 0;
    made = [e(0), e(3), e(6), e(1), e(4), e(7)];
  } else {
    const [tx, ty] = [source.offset?.x ?? 0, source.offset?.y ?? 0];
    const [sx, sy] = [source.repeat?.x ?? 1, source.repeat?.y ?? 1];
    const [cx, cy] = [source.center?.x ?? 0, source.center?.y ?? 0];
    const c = Math.cos(source.rotation ?? 0);
    const s = Math.sin(source.rotation ?? 0);
    made = [sx * c, sx * s, -sx * (c * cx + s * cy) + cx + tx, -sy * s, sy * c, -sy * (-s * cx + c * cy) + cy + ty];
  }
  return made.every((x, i) => x === (i === 0 || i === 4 ? 1 : 0)) ? undefined : made;
}

/**
 * Whether two maps read the same picture at the same places. (three.js's glTF loader makes a texture object of its
 * own for each map that has a transform, so one picture of roughness and metalness comes as two objects.)
 */
function sameTexture(a: TextureLike | null | undefined, b: TextureLike | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a === b) return true;
  const [ta, tb] = [uvTransform(a), uvTransform(b)];
  const placed = ta === undefined || tb === undefined ? ta === tb : ta.every((x, i) => x === tb[i]);
  return placed && a.image === b.image && (a.wrapS ?? 1001) === (b.wrapS ?? 1001) && (a.wrapT ?? 1001) === (b.wrapT ?? 1001) && (a.flipY ?? false) === (b.flipY ?? false) && (a.channel ?? 0) === (b.channel ?? 0);
}

interface MaterialLike {
  /** three.js's numbers: 0 the front only, 1 the back only, 2 both. Without it: both. */
  side?: number;
  color?: ColorLike;
  metalness?: number;
  roughness?: number;
  emissive?: ColorLike;
  emissiveIntensity?: number;
  map?: TextureLike | null;
  alphaTest?: number;
  opacity?: number;
  /** With it the opacity (times the map's alpha) is the share of the surface that is there */
  transparent?: boolean;
  /** MeshPhysicalMaterial's; a material without it has the full shiny layer */
  specularIntensity?: number;
  normalMap?: TextureLike | null;
  normalScale?: { x: number; y: number };
  roughnessMap?: TextureLike | null;
  metalnessMap?: TextureLike | null;
  emissiveMap?: TextureLike | null;
  /** MeshPhysicalMaterial's glass: thickness 0 with no attenuation distance is a thin wall */
  transmission?: number;
  ior?: number;
  specularColor?: ColorLike;
  clearcoat?: number;
  clearcoatRoughness?: number;
  anisotropy?: number;
  anisotropyRotation?: number;
  iridescence?: number;
  iridescenceIOR?: number;
  /** The film's thickness in nm without a map of it (with one, the most it is) */
  iridescenceThicknessMaximum?: number;
  /** The sheen is `sheen` times `sheenColor` */
  sheen?: number;
  sheenColor?: ColorLike;
  sheenRoughness?: number;
  thickness?: number;
  attenuationColor?: ColorLike;
  attenuationDistance?: number;
}

export interface ObjectLike {
  visible?: boolean;
  isMesh?: boolean;
  geometry?: GeometryLike;
  material?: MaterialLike | MaterialLike[];
  matrixWorld: { elements: ArrayLike<number> };
  children: ObjectLike[];
  // Of a light
  isPointLight?: boolean;
  isSpotLight?: boolean;
  isDirectionalLight?: boolean;
  /** A rectangle of light `width` by `height` that shines down its own -z; its intensity is its radiance */
  isRectAreaLight?: boolean;
  width?: number;
  height?: number;
  color?: ColorLike;
  intensity?: number;
  /** Where a point or spot light's light ends; 0: nowhere */
  distance?: number;
  /** A spot light's half angle, and the part of it over which the light fades out at the edge */
  angle?: number;
  penumbra?: number;
  /** What a spot or directional light shines towards */
  target?: { matrixWorld: { elements: ArrayLike<number> } };
}

export interface CameraLike {
  /** Vertical field of view, in degrees */
  fov: number;
  matrixWorld: { elements: ArrayLike<number> };
}

/** An image's pixels: r, g, b, a bytes, rows from the top */
export interface ImagePixels {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

// three.js's numbers for RepeatWrapping, ClampToEdgeWrapping and MirroredRepeatWrapping
const WRAPS: Record<number, Wrap> = { 1000: 'repeat', 1001: 'clamp', 1002: 'mirror' };

const isPixels = (image: object): image is ImagePixels =>
  'width' in image && typeof image.width === 'number' && 'height' in image && typeof image.height === 'number' && 'data' in image && (image.data instanceof Uint8Array || image.data instanceof Uint8ClampedArray);

/**
 * The pixels of a texture's image: of raw data as it is, of a decoded image by drawing it on a canvas (in a page or a
 * worker). Drawing rounds the colour of pixels that are partly transparent; such pixels are few.
 */
export function readImage(image: unknown): ImagePixels | null {
  if (typeof image !== 'object' || image === null) return null;
  if (isPixels(image)) return image;
  const drawable =
    (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) ||
    (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) ||
    (typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement) ||
    (typeof OffscreenCanvas !== 'undefined' && image instanceof OffscreenCanvas);
  if (!drawable) return null;
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d', { colorSpace: 'srgb' });
  if (!context) return null;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height, { colorSpace: 'srgb' });
}

export function extractCamera(camera: CameraLike): Camera {
  const e = (i: number): number => camera.matrixWorld.elements[i] ?? 0;
  const position: Vec3 = [e(12), e(13), e(14)];
  // A three.js camera looks down its own -z, with +y up
  return { position, target: [position[0] - e(8), position[1] - e(9), position[2] - e(10)], up: [e(4), e(5), e(6)], fovY: camera.fov };
}

export interface ExtractOptions {
  /** A texture's image as bytes (readImage without it); a texture whose image it cannot give is left out */
  pixels?: (image: unknown) => ImagePixels | null;
  /**
   * Keep each object an instance of its mesh, to move it later without preparing the scene again. Without it the
   * whole scene becomes one mesh in world space under one tree, which rays cross about three times as fast
   * (measured on Sponza: a tree over 103 overlapping objects, each with its own tree, against one tree).
   */
  instances?: boolean;
}

/** The scene under `root` (its world matrices up to date), lit by `environment` (radiance from every direction) */
export function extractScene(root: ObjectLike, environment: Vec3, { pixels = readImage, instances = false }: ExtractOptions = {}): Scene {
  const scene: Scene = { meshes: [], materials: [], instances: [], textures: [], environment };
  const textures = scene.textures ?? [];
  // What was made of an object of three.js, so that what is shared there is shared here
  const meshesOf = new Map<GeometryLike, Map<number, number>>();
  const materialOf = new Map<MaterialLike, number>();
  const textureOf = new Map<TextureLike, number | undefined>();

  const texture = (source: TextureLike): number | undefined => {
    if (textureOf.has(source)) return textureOf.get(source);
    // Reading it with the first set would put it elsewhere on the surface without a word
    if ((source.channel ?? 0) !== 0) throw new Error(`A texture read with the uvs of set ${source.channel} is not supported: only the first set of uvs is read`);
    const image = pixels(source.image);
    let made: number | undefined;
    if (image && image.width > 0 && image.height > 0) {
      const row = image.width * 4;
      const data = new Uint8Array(row * image.height);
      // Our v runs down from the image's top row; with flipY three.js's runs up from its bottom row
      for (let y = 0; y < image.height; y++) data.set(image.data.subarray(y * row, (y + 1) * row), (source.flipY ? image.height - 1 - y : y) * row);
      const entry: Texture = { width: image.width, height: image.height, data, wrapU: WRAPS[source.wrapS ?? 1001] ?? 'clamp', wrapV: WRAPS[source.wrapT ?? 1001] ?? 'clamp' };
      const transform = uvTransform(source);
      if (transform) entry.transform = transform;
      made = textures.push(entry) - 1;
    }
    textureOf.set(source, made);
    return made;
  };

  const material = (source: MaterialLike): number => {
    const known = materialOf.get(source);
    if (known !== undefined) return known;
    const color = source.color ?? { r: 1, g: 1, b: 1 };
    const emissive = source.emissive ?? { r: 0, g: 0, b: 0 };
    const intensity = source.emissiveIntensity ?? 1;
    const surfaceMap = source.roughnessMap ?? source.metalnessMap;
    if (!sameTexture(source.roughnessMap, source.metalnessMap)) throw new Error('A material whose roughness and metalness are not in one texture (as glTF has them) is not supported');
    const made: Material = {
      baseColor: [color.r, color.g, color.b],
      metallic: source.metalness ?? 0,
      roughness: source.roughness ?? 1,
      emission: [emissive.r * intensity, emissive.g * intensity, emissive.b * intensity],
      baseColorTexture: source.map ? texture(source.map) : undefined,
      alpha: source.opacity ?? 1,
      alphaCutoff: source.alphaTest ? source.alphaTest : undefined,
      blend: source.transparent ? true : undefined,
      specular: source.specularIntensity ?? 1,
      // glTF keeps roughness and metalness in one texture, and so do we: the roughness map is read for both
      metallicRoughnessTexture: surfaceMap ? texture(surfaceMap) : undefined,
      normalTexture: source.normalMap ? texture(source.normalMap) : undefined,
      // GLTFLoader turns y around for three.js's own convention; ours is glTF's
      normalScale: source.normalMap ? (source.normalScale?.x ?? 1) : undefined,
      emissiveTexture: source.emissiveMap ? texture(source.emissiveMap) : undefined
    };
    const tint = source.specularColor;
    if (tint && (tint.r !== 1 || tint.g !== 1 || tint.b !== 1)) made.specularColor = [tint.r, tint.g, tint.b];
    if (source.ior !== undefined && source.ior !== 1.5) made.ior = source.ior;
    if ((source.clearcoat ?? 0) > 0) {
      made.clearcoat = source.clearcoat;
      made.clearcoatRoughness = source.clearcoatRoughness ?? 0;
    }
    if ((source.anisotropy ?? 0) > 0) {
      made.anisotropy = source.anisotropy;
      made.anisotropyRotation = source.anisotropyRotation ?? 0;
    }
    if ((source.iridescence ?? 0) > 0) {
      made.iridescence = source.iridescence;
      made.iridescenceIor = source.iridescenceIOR ?? 1.3;
      made.iridescenceThickness = source.iridescenceThicknessMaximum ?? 400;
    }
    const sheen = source.sheen ?? 0;
    if (sheen > 0 && source.sheenColor) {
      made.sheenColor = [source.sheenColor.r * sheen, source.sheenColor.g * sheen, source.sheenColor.b * sheen];
      made.sheenRoughness = source.sheenRoughness ?? 1;
    }
    if ((source.transmission ?? 0) > 0) {
      made.transmission = source.transmission;
      made.ior = source.ior ?? 1.5;
      const attenuates = Number.isFinite(source.attenuationDistance ?? Infinity);
      made.thinWalled = !((source.thickness ?? 0) > 0) && !attenuates;
      if (source.attenuationColor && attenuates) {
        made.attenuationColor = [source.attenuationColor.r, source.attenuationColor.g, source.attenuationColor.b];
        made.attenuationDistance = source.attenuationDistance;
      }
    }
    // Solid glass keeps both sides whatever three.js's side is: light has to come out of it (three-gpu-pathtracer
    // does the same)
    const solid = (made.transmission ?? 0) > 0 && !made.thinWalled;
    if (source.side === 1) made.side = 'back';
    else if (source.side === 0 && !solid) made.side = 'front';
    // A surface of three.js emits on every side it has
    if ((source.side === 1 || source.side === 2 || (source.side === 0 && solid)) && made.emission.some((v) => v > 0)) made.emitsBothWays = true;
    const index = scene.materials.push(made) - 1;
    materialOf.set(source, index);
    return index;
  };

  /** The part of a geometry from index `start` on, `count` long, as a mesh (the whole geometry: group -1) */
  const mesh = (geometry: GeometryLike, group: number, start: number, count: number): number | undefined => {
    const known = meshesOf.get(geometry)?.get(group);
    if (known !== undefined) return known;
    const position = geometry.attributes.position;
    if (!position) return undefined;
    const { normal, uv } = geometry.attributes;
    const made: Mesh = { positions: new Float32Array(position.count * 3) };
    for (let i = 0; i < position.count; i++) made.positions.set([position.getX(i), position.getY(i), position.getZ(i)], i * 3);
    if (normal) {
      made.normals = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i++) made.normals.set([normal.getX(i), normal.getY(i), normal.getZ(i)], i * 3);
    }
    if (uv) {
      made.uvs = new Float32Array(position.count * 2);
      // three.js's v is ours: both count from the row the image's data starts with, once flipY is undone above
      for (let i = 0; i < position.count; i++) made.uvs.set([uv.getX(i), uv.getY(i)], i * 2);
    }
    const index = geometry.index;
    const end = Math.min(start + count, index ? index.count : position.count);
    const triangles = Math.max(0, Math.floor((end - start) / 3));
    made.indices = new Uint32Array(triangles * 3);
    for (let i = 0; i < triangles * 3; i++) made.indices[i] = index ? index.getX(start + i) : start + i;
    const at = scene.meshes.push(made) - 1;
    const parts = meshesOf.get(geometry) ?? new Map<number, number>();
    parts.set(group, at);
    meshesOf.set(geometry, parts);
    return at;
  };

  /** What the scene holds: a part of a geometry, its material, and where it is (three.js's matrix, column by column) */
  const placed: { geometry: GeometryLike; group: number; start: number; count: number; material: number; matrix: ArrayLike<number> }[] = [];
  const lights: PunctualLight[] = [];
  const areaLights: AreaLight[] = [];
  const placeOf = (matrix: { elements: ArrayLike<number> }): Vec3 => [matrix.elements[12] ?? 0, matrix.elements[13] ?? 0, matrix.elements[14] ?? 0];
  const visit = (object: ObjectLike): void => {
    if (object.visible === false) return;
    if (object.color && (object.isPointLight || object.isSpotLight || object.isDirectionalLight)) {
      const power = object.intensity ?? 1;
      const color: Vec3 = [object.color.r * power, object.color.g * power, object.color.b * power];
      const position = placeOf(object.matrixWorld);
      const towards = object.target ? placeOf(object.target.matrixWorld) : position;
      const direction: Vec3 = [towards[0] - position[0], towards[1] - position[1], towards[2] - position[2]];
      const range = object.distance ? { range: object.distance } : {};
      if (object.isPointLight) lights.push({ kind: 'point', position, intensity: color, ...range });
      else if (object.isSpotLight) {
        const angle = object.angle ?? Math.PI / 3;
        lights.push({ kind: 'spot', position, direction, intensity: color, cosOuter: Math.cos(angle), cosInner: Math.cos(angle * (1 - (object.penumbra ?? 0))), ...range });
      } else lights.push({ kind: 'directional', direction, irradiance: color });
    }
    if (object.isRectAreaLight && object.color) {
      // In its own space the rectangle lies along x and y and shines down -z
      const e = (i: number): number => object.matrixWorld.elements[i] ?? 0;
      const power = object.intensity ?? 1;
      const [w, h] = [(object.width ?? 10) / 2, (object.height ?? 10) / 2];
      areaLights.push({
        centre: placeOf(object.matrixWorld),
        halfU: [e(0) * w, e(1) * w, e(2) * w],
        halfV: [-e(4) * h, -e(5) * h, -e(6) * h],
        radiance: [object.color.r * power, object.color.g * power, object.color.b * power]
      });
    }
    if (object.isMesh && object.geometry && object.material) {
      const { geometry } = object;
      const matrix = object.matrixWorld.elements;
      if (Array.isArray(object.material)) {
        const materials = object.material;
        (geometry.groups ?? []).forEach((group, i) => {
          const source = materials[group.materialIndex ?? 0];
          if (source) placed.push({ geometry, group: i, start: group.start, count: group.count, material: material(source), matrix });
        });
      } else {
        placed.push({ geometry, group: -1, start: 0, count: Infinity, material: material(object.material), matrix });
      }
    }
    object.children.forEach(visit);
  };
  visit(root);
  if (lights.length > 0) scene.lights = lights;
  if (areaLights.length > 0) scene.areaLights = areaLights;

  if (instances) {
    for (const { geometry, group, start, count, material: materialIndex, matrix: e } of placed) {
      const meshIndex = mesh(geometry, group, start, count);
      if (meshIndex === undefined) continue;
      // three.js holds a matrix column by column; ours is the upper three rows, row by row
      const instance: Instance = { mesh: meshIndex, material: materialIndex, transform: Float32Array.from({ length: 12 }, (_, i) => e[(i % 4) * 4 + Math.floor(i / 4)] ?? 0) };
      scene.instances.push(instance);
    }
    return scene;
  }

  // One mesh in world space: three vertices for each triangle, each triangle naming its material
  const parts = placed.flatMap((part) => {
    const position = part.geometry.attributes.position;
    if (!position) return [];
    const index = part.geometry.index;
    const end = Math.min(part.start + part.count, index ? index.count : position.count);
    return [{ ...part, position, index, triangles: Math.max(0, Math.floor((end - part.start) / 3)) }];
  });
  const total = parts.reduce((sum, part) => sum + part.triangles, 0);
  const whole = { positions: new Float32Array(total * 9), normals: new Float32Array(total * 9), uvs: new Float32Array(total * 6), materials: new Uint32Array(total) };
  let triangle = 0;
  for (const { geometry, position, index, start, triangles, material: materialIndex, matrix } of parts) {
    const e = (i: number): number => matrix[i] ?? 0;
    // Normals go to world space by the matrix of cofactors (the inverse transposed, but for a factor)
    const cofactors = [
      e(5) * e(10) - e(6) * e(9), e(6) * e(8) - e(4) * e(10), e(4) * e(9) - e(5) * e(8),
      e(2) * e(9) - e(1) * e(10), e(0) * e(10) - e(2) * e(8), e(1) * e(8) - e(0) * e(9),
      e(1) * e(6) - e(2) * e(5), e(2) * e(4) - e(0) * e(6), e(0) * e(5) - e(1) * e(4)
    ];
    const c = (i: number): number => cofactors[i] ?? 0;
    // A matrix that mirrors turns a triangle's front to its back: two corners change places to keep it
    const mirrors = e(0) * c(0) + e(1) * c(1) + e(2) * c(2) < 0;
    const { normal, uv } = geometry.attributes;
    for (let t = 0; t < triangles; t++, triangle++) {
      whole.materials[triangle] = materialIndex;
      const corners: Vec3[] = [];
      for (let k = 0; k < 3; k++) {
        const corner = mirrors && k > 0 ? 3 - k : k;
        const v = index ? index.getX(start + t * 3 + corner) : start + t * 3 + corner;
        const x = position.getX(v);
        const y = position.getY(v);
        const z = position.getZ(v);
        const world: Vec3 = [e(0) * x + e(4) * y + e(8) * z + e(12), e(1) * x + e(5) * y + e(9) * z + e(13), e(2) * x + e(6) * y + e(10) * z + e(14)];
        corners.push(world);
        whole.positions.set(world, triangle * 9 + k * 3);
        if (uv) whole.uvs.set([uv.getX(v), uv.getY(v)], triangle * 6 + k * 2);
        if (normal) {
          const nx = normal.getX(v);
          const ny = normal.getY(v);
          const nz = normal.getZ(v);
          const sign = mirrors ? -1 : 1;
          whole.normals.set([sign * (c(0) * nx + c(3) * ny + c(6) * nz), sign * (c(1) * nx + c(4) * ny + c(7) * nz), sign * (c(2) * nx + c(5) * ny + c(8) * nz)], triangle * 9 + k * 3);
        }
      }
      if (!normal) {
        // No normals: the triangle's own, so that it is shaded flat
        const [p0, p1, p2] = corners;
        if (p0 && p1 && p2) {
          const a = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
          const b = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
          const flat = [(a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0), (a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0), (a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0)];
          for (let k = 0; k < 3; k++) whole.normals.set(flat, triangle * 9 + k * 3);
        }
      }
    }
  }
  if (total > 0) {
    scene.meshes.push(whole);
    scene.instances.push({ mesh: 0, material: 0 });
  }
  return scene;
}
