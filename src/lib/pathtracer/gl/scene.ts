// A prepared scene (prepare.ts) in a WebGL2 context: each of its buffers as a texture of 32-bit integers, four words
// a texel (glsl/storage.ts reads them), and its textures' pixels as an array texture. The buffers are the WebGPU
// renderer's own, as they are.
import type { PreparedScene } from '../prepare.ts';
import { DATA_WIDTH, LEFT_OUT } from './glsl/storage.ts';

/** The FEATURE_ bits a scene uses that this renderer leaves out: the scene is drawn without them */
export const missing = (scene: PreparedScene): number => (scene.features & LEFT_OUT) >>> 0;

export interface GlScene {
  nodes: WebGLTexture;
  triangles: WebGLTexture;
  attributes: WebGLTexture;
  tables: WebGLTexture;
  pixels: WebGLTexture;
  /** The bytes it holds on the device */
  bytes: number;
  /**
   * Makes it the scene again after its things have moved (GlRenderer.moved has written the scene's buffers over):
   * the first so many bytes of the nodes, and of the tables, or with 'all' the tables anew, which may be of
   * another length
   */
  update(scene: PreparedScene, nodes: number, tables: number | 'all'): void;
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

/** The scene's buffers and textures in the context. Refused with a reason when the device cannot hold them. */
export function uploadScene(gl: WebGL2RenderingContext, scene: PreparedScene): GlScene {
  const most = limit(gl, gl.MAX_TEXTURE_SIZE);
  const textures: WebGLTexture[] = [];
  let bytes = 0;
  const row = DATA_WIDTH * 4;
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
  // A buffer as rows of DATA_WIDTH texels
  const data = (what: string, buffer: ArrayBuffer | Float32Array): WebGLTexture => {
    const words = wordsOf(buffer);
    const rows = rowsOf(words);
    if (rows > most) throw new Error(`Too large for this device: ${what} of ${words.length * 4} bytes, and a texture holds ${most * row * 4}`);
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
    const { width, height, layers } = scene.textures;
    if (width > most || height > most) throw new Error(`Too large for this device: a texture of ${width} × ${height}, and a side is at most ${most}`);
    const mostLayers = limit(gl, gl.MAX_ARRAY_TEXTURE_LAYERS);
    if (layers > mostLayers) throw new Error(`Too many for this device: ${layers} textures, and it holds ${mostLayers}`);
    const held: GlScene = {
      nodes: data('the tree', scene.nodes),
      triangles: data('the triangles', scene.triangles),
      attributes: data("the triangles' attributes", scene.attributes),
      tables: data('the tables', scene.tables),
      pixels: made(gl),
      bytes: 0,
      update(moved, nodes, tables) {
        fill(held.nodes, wordsOf(moved.nodes), Math.ceil(nodes / (row * 4)));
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
    for (let layer = 0; layer < layers; layer++) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, scene.textures.data, layer * layerBytes);
    bytes += layerBytes * layers;
    // (a device that has no memory left says so only when asked)
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new Error('Too large for this device: it has no memory left for the scene');
    held.bytes = bytes;
    return held;
  } catch (error) {
    destroy();
    throw error;
  }
}
