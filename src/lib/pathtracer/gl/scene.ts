// A prepared scene (prepare.ts) in a WebGL2 context: each of its buffers as a texture of 32-bit integers, four words
// a texel (shaders.ts reads them), and its textures' pixels as an array texture. The buffers are the WebGPU
// renderer's own, as they are.
import { FEATURE_COLORS, FEATURE_LIGHT_HOLES, FEATURE_MAPS, FEATURE_METAL, FEATURE_NORMALS, FEATURE_SPECULAR, FEATURE_UV2, FEATURE_UV_TRANSFORM, readTables, type PreparedScene } from '../prepare.ts';
import { DATA_WIDTH } from './shaders.ts';

/** What of a scene this renderer draws (the FEATURE_ bits): the rest is refused by name (missing) */
const DRAWN = FEATURE_MAPS | FEATURE_SPECULAR | FEATURE_METAL | FEATURE_NORMALS | FEATURE_UV_TRANSFORM | FEATURE_UV2 | FEATURE_COLORS | FEATURE_LIGHT_HOLES;

/** The FEATURE_ bits a scene uses that this renderer does not draw yet */
export const missing = (scene: PreparedScene): number => (scene.features & ~DRAWN) >>> 0;

export interface GlScene {
  nodes: WebGLTexture;
  triangles: WebGLTexture;
  attributes: WebGLTexture;
  tables: WebGLTexture;
  pixels: WebGLTexture;
  /** Where the instances, the materials, the lights and the textures start in the tables, in texels */
  tablesAt: [number, number, number, number];
  /** The microfacets' table and the triangles' extras (0: none), in texels; the number of lights; 1 with FEATURE_NORMALS */
  more: [number, number, number, number];
  /** The environment's radiance, and the lights' power */
  environment: [number, number, number, number];
  /** The bytes it holds on the device */
  bytes: number;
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
  // A buffer as rows of DATA_WIDTH texels: the whole rows from the buffer as it is, the last one filled up
  const data = (what: string, buffer: ArrayBuffer | Float32Array): WebGLTexture => {
    const words = buffer instanceof Float32Array ? new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.length) : new Uint32Array(buffer);
    const row = DATA_WIDTH * 4;
    const whole = Math.floor(words.length / row);
    const rows = Math.max(1, Math.ceil(words.length / row));
    if (rows > most) throw new Error(`Too large for this device: ${what} of ${words.length * 4} bytes, and a texture holds ${most * row * 4}`);
    const texture = made(gl);
    textures.push(texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, DATA_WIDTH, rows);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    if (whole > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, DATA_WIDTH, whole, gl.RGBA_INTEGER, gl.UNSIGNED_INT, words, 0);
    if (rows > whole) {
      const last = new Uint32Array(row);
      last.set(words.subarray(whole * row));
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, whole, DATA_WIDTH, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, last);
    }
    bytes += rows * row * 4;
    return texture;
  };
  const destroy = (): void => {
    for (const texture of textures) gl.deleteTexture(texture);
  };
  try {
    const tables = readTables(scene.tables);
    const starts = [tables.instances, tables.materials, tables.lights, tables.textures, tables.albedo, tables.extras];
    if (starts.some((start) => start % 4 !== 0)) throw new Error('A table that does not start at a texel');
    const { width, height, layers } = scene.textures;
    if (width > most || height > most) throw new Error(`Too large for this device: a texture of ${width} × ${height}, and a side is at most ${most}`);
    const mostLayers = limit(gl, gl.MAX_ARRAY_TEXTURE_LAYERS);
    if (layers > mostLayers) throw new Error(`Too many for this device: ${layers} textures, and it holds ${mostLayers}`);
    const held: Omit<GlScene, 'pixels' | 'bytes'> = {
      nodes: data('the tree', scene.nodes),
      triangles: data('the triangles', scene.triangles),
      attributes: data("the triangles' attributes", scene.attributes),
      tables: data('the tables', scene.tables),
      tablesAt: [tables.instances / 4, tables.materials / 4, tables.lights / 4, tables.textures / 4],
      more: [tables.albedo / 4, tables.extras / 4, tables.lightCount, (scene.features & FEATURE_NORMALS) !== 0 ? 1 : 0],
      environment: [...tables.environment, tables.totalPower],
      destroy
    };
    const pixels = made(gl);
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
    return { ...held, pixels, bytes };
  } catch (error) {
    destroy();
    throw error;
  }
}
