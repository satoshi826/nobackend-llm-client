// A prepared scene (prepare.ts) in a WebGL2 context: each of its buffers as a texture of 32-bit integers, four words
// a texel (glsl/storage.ts reads them), and its textures' pixels as an array texture. The buffers are the WebGPU
// renderer's own, as they are; the textures' pixels may be fewer, for a device that has not the memory for all.
import { FEATURE_AIMS, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_DISPERSION, type PreparedScene } from '../prepare.ts';
import { DATA_WIDTH, LEFT_OUT } from './glsl/storage.ts';

/** The FEATURE_ bits a scene uses that this renderer leaves out: the scene is drawn without them */
export const missing = (scene: PreparedScene): number => (scene.features & LEFT_OUT) >>> 0;

/**
 * What of a scene this renderer leaves out: 'caustics', the light that mirrors and clear things throw (a lighter
 * shadow stands in for what clear things let through); 'dispersion', the colours glass bends apart
 */
export type LeftOut = 'caustics' | 'dispersion';
export function leftOut(scene: PreparedScene): LeftOut[] {
  const lacks = missing(scene);
  return [...(lacks & (FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS | FEATURE_AIMS) ? (['caustics'] as const) : []), ...(lacks & FEATURE_DISPERSION ? (['dispersion'] as const) : [])];
}

/** A scene or a picture this device cannot hold: the caller draws it another way */
export class TooLarge extends Error {}

/** The most times the sides of the textures' pixels are halved, and the side they are not halved below */
const MOST_SHRINK = 4;
const LEAST_SIDE = 256;

const ROW = DATA_WIDTH * 4;

/** The bytes a scene takes on the device, with the sides of its textures' pixels halved so many times */
export function sceneBytes(scene: PreparedScene, shrink: number): number {
  const rows = (bytes: number): number => Math.max(1, Math.ceil(bytes / (ROW * 4))) * ROW * 4;
  const { width, height, layers } = scene.textures;
  return rows(scene.nodes.byteLength) + rows(scene.triangles.byteLength) + rows(scene.attributes.byteLength) + rows(scene.tables.byteLength) + Math.max(1, width >> shrink) * Math.max(1, height >> shrink) * 4 * layers;
}

/**
 * How many times the sides of a scene's textures are halved so that it takes no more than so many bytes: as few as
 * do it. Refused where the scene takes more with its textures as small as they get.
 */
export function shrinkFor(scene: PreparedScene, bytes: number): number {
  let shrink = 0;
  while (sceneBytes(scene, shrink) > bytes && shrink < MOST_SHRINK && Math.max(scene.textures.width, scene.textures.height) >> shrink > LEAST_SIDE) shrink++;
  const takes = sceneBytes(scene, shrink);
  if (takes > bytes) throw new TooLarge(`Too large for this device: the scene takes ${Math.ceil(takes / 2 ** 20)} MB, and ${Math.max(0, Math.floor(bytes / 2 ** 20))} MB are free for it`);
  return shrink;
}

/** The textures' pixels with their sides halved so many times: each pixel the mean of those it stands for */
function smaller(pixels: Uint8Array, width: number, height: number, layers: number, shrink: number): Uint8Array {
  const [w, h, side] = [Math.max(1, width >> shrink), Math.max(1, height >> shrink), 1 << shrink];
  const out = new Uint8Array(w * h * 4 * layers);
  for (let layer = 0; layer < layers; layer++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sum = [0, 0, 0, 0];
        let count = 0;
        for (let v = y * side; v < Math.min(height, (y + 1) * side); v++) {
          let from = ((layer * height + v) * width + x * side) * 4;
          for (let u = x * side; u < Math.min(width, (x + 1) * side); u++) {
            for (let k = 0; k < 4; k++) sum[k] = (sum[k] ?? 0) + (pixels[from + k] ?? 0);
            from += 4;
            count++;
          }
        }
        const to = ((layer * h + y) * w + x) * 4;
        for (let k = 0; k < 4; k++) out[to + k] = Math.round((sum[k] ?? 0) / count);
      }
    }
  }
  return out;
}

export interface GlScene {
  nodes: WebGLTexture;
  triangles: WebGLTexture;
  attributes: WebGLTexture;
  tables: WebGLTexture;
  pixels: WebGLTexture;
  /** How many times the sides of the textures' pixels were halved */
  shrink: number;
  /** The bytes it holds on the device */
  bytes: number;
  /**
   * Makes it the scene again after its things have moved (GlRenderer.moved has written the scene's buffers over):
   * the first so many bytes of the nodes, and of the tables, or with 'all' the tables anew, which may be of
   * another length; and of the meshes posed otherwise, the words of the nodes, the triangles and the attributes that
   * are theirs (from, to)
   */
  update(scene: PreparedScene, nodes: number, tables: number | 'all', posed?: { nodes: [number, number]; triangles: [number, number]; attributes: [number, number] }[]): void;
  destroy(): void;
}

/** One of the device's limits */
function limit(gl: WebGL2RenderingContext, name: number): number {
  const value: unknown = gl.getParameter(name);
  return typeof value === 'number' ? value : 0;
}

/** A texture's storage, or the reason there is none */
function made(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error('The context is lost');
  return texture;
}

/**
 * The scene's buffers and textures in the context, the sides of its textures' pixels halved so many times. Refused
 * with a reason when the device cannot hold them.
 */
export function uploadScene(gl: WebGL2RenderingContext, scene: PreparedScene, shrink = 0): GlScene {
  const most = limit(gl, gl.MAX_TEXTURE_SIZE);
  const textures: WebGLTexture[] = [];
  let bytes = 0;
  const row = ROW;
  const wordsOf = (buffer: ArrayBuffer | Float32Array): Uint32Array => (buffer instanceof Float32Array ? new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.length) : new Uint32Array(buffer));
  const rowsOf = (words: Uint32Array): number => Math.max(1, Math.ceil(words.length / row));
  // The first rows of a buffer into its texture: the whole rows from the buffer as it is, its last one filled up
  const fill = (texture: WebGLTexture, words: Uint32Array, rows: number): void => {
    const whole = Math.min(rows, Math.floor(words.length / row));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (whole > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, DATA_WIDTH, whole, gl.RGBA_INTEGER, gl.UNSIGNED_INT, words, 0);
    if (rows > whole) {
      const last = new Uint32Array(row);
      last.set(words.subarray(whole * row));
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, whole, DATA_WIDTH, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, last);
    }
  };
  // The rows of a buffer that hold its words from one to another, into its texture
  const refill = (texture: WebGLTexture, words: Uint32Array, from: number, to: number): void => {
    const [first, end] = [Math.floor(from / row), Math.ceil(to / row)];
    const whole = Math.min(end, Math.floor(words.length / row));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (whole > first) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, first, DATA_WIDTH, whole - first, gl.RGBA_INTEGER, gl.UNSIGNED_INT, words, first * row);
    if (end > whole) {
      const last = new Uint32Array(row);
      last.set(words.subarray(whole * row));
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, whole, DATA_WIDTH, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, last);
    }
  };
  // A buffer as rows of DATA_WIDTH texels
  const data = (what: string, buffer: ArrayBuffer | Float32Array): WebGLTexture => {
    const words = wordsOf(buffer);
    const rows = rowsOf(words);
    if (rows > most) throw new TooLarge(`Too large for this device: ${what} of ${words.length * 4} bytes, and a texture holds ${most * row * 4}`);
    const texture = made(gl);
    textures.push(texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, DATA_WIDTH, rows);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    fill(texture, words, rows);
    bytes += rows * row * 4;
    return texture;
  };
  const destroy = (): void => {
    for (const texture of textures) gl.deleteTexture(texture);
  };
  try {
    const { layers } = scene.textures;
    const [width, height] = [Math.max(1, scene.textures.width >> shrink), Math.max(1, scene.textures.height >> shrink)];
    if (width > most || height > most) throw new TooLarge(`Too large for this device: a texture of ${width} × ${height}, and a side is at most ${most}`);
    const mostLayers = limit(gl, gl.MAX_ARRAY_TEXTURE_LAYERS);
    if (layers > mostLayers) throw new TooLarge(`Too many for this device: ${layers} textures, and it holds ${mostLayers}`);
    const held: GlScene = {
      nodes: data('the tree', scene.nodes),
      triangles: data('the triangles', scene.triangles),
      attributes: data("the triangles' attributes", scene.attributes),
      tables: data('the tables', scene.tables),
      pixels: made(gl),
      shrink,
      bytes: 0,
      update(moved, nodes, tables, posed = []) {
        fill(held.nodes, wordsOf(moved.nodes), Math.ceil(nodes / (row * 4)));
        for (const part of posed) {
          refill(held.nodes, wordsOf(moved.nodes), ...part.nodes);
          refill(held.triangles, wordsOf(moved.triangles), ...part.triangles);
          refill(held.attributes, wordsOf(moved.attributes), ...part.attributes);
        }
        if (tables === 'all') {
          gl.deleteTexture(held.tables);
          textures.splice(textures.indexOf(held.tables), 1);
          held.tables = data('the tables', moved.tables);
        } else {
          fill(held.tables, wordsOf(moved.tables), Math.ceil(tables / (row * 4)));
        }
      },
      destroy
    };
    const { pixels } = held;
    textures.push(pixels);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pixels);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, width, height, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    // A layer at a time: one upload of all of them can be more than a device takes in one piece
    const layerBytes = width * height * 4;
    const stored = shrink > 0 ? smaller(scene.textures.data, scene.textures.width, scene.textures.height, layers, shrink) : scene.textures.data;
    for (let layer = 0; layer < layers; layer++) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, stored, layer * layerBytes);
    bytes += layerBytes * layers;
    // (a device that has no memory left says so only when asked)
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new TooLarge('Too large for this device: it has no memory left for the scene');
    held.bytes = bytes;
    return held;
  } catch (error) {
    destroy();
    throw error;
  }
}
