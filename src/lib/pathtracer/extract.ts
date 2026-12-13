// From a three.js scene to the scene description. Nothing of three.js is imported, not even its types: what is read
// of its objects is written down here, so the path tracer does not depend on a version of it.
//
// Read for now: meshes (positions, normals, the first uvs, the index, material groups), world matrices, and of a
// material its color, metalness, roughness, emissive color and intensity, map, alphaTest and opacity. Not read yet:
// lights, the background and environment maps, the other maps, texture transforms, skinning and morph targets.
import type { Camera, Instance, Material, Mesh, Scene, Texture, Wrap } from './scene.ts';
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
}

interface MaterialLike {
  color?: ColorLike;
  metalness?: number;
  roughness?: number;
  emissive?: ColorLike;
  emissiveIntensity?: number;
  map?: TextureLike | null;
  alphaTest?: number;
  opacity?: number;
}

export interface ObjectLike {
  visible?: boolean;
  isMesh?: boolean;
  geometry?: GeometryLike;
  material?: MaterialLike | MaterialLike[];
  matrixWorld: { elements: ArrayLike<number> };
  children: ObjectLike[];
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

/**
 * The scene under `root` (its world matrices up to date), lit by `environment` (radiance from every direction).
 * `pixels` gives a texture's image as bytes; a texture whose image it cannot give is left out.
 */
export function extractScene(root: ObjectLike, environment: Vec3, pixels: (image: unknown) => ImagePixels | null = readImage): Scene {
  const scene: Scene = { meshes: [], materials: [], instances: [], textures: [], environment };
  const textures = scene.textures ?? [];
  // What was made of an object of three.js, so that what is shared there is shared here
  const meshesOf = new Map<GeometryLike, Map<number, number>>();
  const materialOf = new Map<MaterialLike, number>();
  const textureOf = new Map<TextureLike, number | undefined>();

  const texture = (source: TextureLike): number | undefined => {
    if (textureOf.has(source)) return textureOf.get(source);
    const image = pixels(source.image);
    let made: number | undefined;
    if (image && image.width > 0 && image.height > 0) {
      const row = image.width * 4;
      const data = new Uint8Array(row * image.height);
      // Our v runs down from the image's top row; with flipY three.js's runs up from its bottom row
      for (let y = 0; y < image.height; y++) data.set(image.data.subarray(y * row, (y + 1) * row), (source.flipY ? image.height - 1 - y : y) * row);
      const entry: Texture = { width: image.width, height: image.height, data, wrapU: WRAPS[source.wrapS ?? 1001] ?? 'clamp', wrapV: WRAPS[source.wrapT ?? 1001] ?? 'clamp' };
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
    const made: Material = {
      baseColor: [color.r, color.g, color.b],
      metallic: source.metalness ?? 0,
      roughness: source.roughness ?? 1,
      emission: [emissive.r * intensity, emissive.g * intensity, emissive.b * intensity],
      baseColorTexture: source.map ? texture(source.map) : undefined,
      alpha: source.opacity ?? 1,
      alphaCutoff: source.alphaTest ? source.alphaTest : undefined
    };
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

  const visit = (object: ObjectLike): void => {
    if (object.visible === false) return;
    if (object.isMesh && object.geometry && object.material) {
      const e = object.matrixWorld.elements;
      // three.js holds a matrix column by column; ours is the upper three rows, row by row
      const transform = Float32Array.from({ length: 12 }, (_, i) => e[(i % 4) * 4 + Math.floor(i / 4)] ?? 0);
      const place = (meshIndex: number | undefined, source: MaterialLike | undefined): void => {
        if (meshIndex === undefined || !source) return;
        const instance: Instance = { mesh: meshIndex, material: material(source), transform };
        scene.instances.push(instance);
      };
      const { geometry } = object;
      if (Array.isArray(object.material)) {
        const materials = object.material;
        (geometry.groups ?? []).forEach((group, i) => place(mesh(geometry, i, group.start, group.count), materials[group.materialIndex ?? 0]));
      } else {
        place(mesh(geometry, -1, 0, Infinity), object.material);
      }
    }
    object.children.forEach(visit);
  };
  visit(root);
  return scene;
}
