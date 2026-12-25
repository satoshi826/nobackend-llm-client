// A scene on the device: what the shader reads of a prepared scene (prepare.ts). It serves every render of the
// scene, whatever the camera, the options and the size of the image.
import type { PreparedScene } from '../prepare.ts';
import { storageBuffer } from './buffers.ts';

// GPUTextureUsage, by its values in the specification (as in buffers.ts)
const TEXTURE_COPY_DST = 0x2;
const TEXTURE_BINDING = 0x4;

/**
 * A scene on the device: the BVH, the triangles, and the tables with the triangles' attributes after them (from the
 * vec4 `attributes` on). features, links: what a render asks of the prepared scene once it is uploaded.
 */
export interface GpuScene {
  nodes: GPUBuffer;
  triangles: GPUBuffer;
  /** The triangles at rest (Mesh.rest): `triangles` where the scene does not say */
  rest: GPUBuffer;
  tables: GPUBuffer;
  attributes: number;
  textures: GPUTextureView;
  features: number;
  links: PreparedScene['links'];
  tried: boolean;
  solids?: number[];
  /** Frees what it holds on the device */
  destroy(): void;
}

/** The scene's textures as one array texture, a layer each, refused with a reason when the device cannot hold them */
export function uploadTextures(device: GPUDevice, { width, height, layers, data }: PreparedScene['textures']): GPUTexture {
  const { maxTextureDimension2D, maxTextureArrayLayers } = device.limits;
  if (width > maxTextureDimension2D || height > maxTextureDimension2D) throw new Error(`Too large for this device: a texture of ${width} × ${height}, and a side is at most ${maxTextureDimension2D}`);
  if (layers > maxTextureArrayLayers) throw new Error(`Too many for this device: ${layers} textures, and it holds ${maxTextureArrayLayers}`);
  const texture = device.createTexture({ size: [width, height, layers], format: 'rgba8unorm', usage: TEXTURE_BINDING | TEXTURE_COPY_DST });
  // A layer at a time: one write of all of them can be more than a device takes in one piece
  const layerBytes = width * height * 4;
  for (let layer = 0; layer < layers; layer++) {
    device.queue.writeTexture({ texture, origin: [0, 0, layer] }, data.subarray(layer * layerBytes, (layer + 1) * layerBytes), { bytesPerRow: width * 4 }, [width, height, 1]);
  }
  return texture;
}

/**
 * A prepared scene's buffers and textures on the device. Refused with a reason when the device cannot hold them: one
 * is more than a buffer or a texture holds there, or all are more than the memory it has left.
 */
export async function uploadScene(device: GPUDevice, prepared: PreparedScene): Promise<GpuScene> {
  const made: (GPUBuffer | GPUTexture)[] = [];
  const destroy = (): void => {
    for (const one of made) one.destroy();
  };
  const buffer = (what: string, size: number, data: AllowSharedBufferSource): GPUBuffer => {
    const held = storageBuffer(device, what, size, data);
    made.push(held);
    return held;
  };
  // One buffer for the tables and the attributes: a shader stage has 8 storage buffers (wgsl/bindings.ts)
  const attributes = Math.ceil(prepared.tables.byteLength / 16);
  device.pushErrorScope('out-of-memory');
  let scene: GpuScene;
  try {
    const tables = buffer("the instances, materials and lights, and the triangles' attributes", attributes * 16 + prepared.attributes.byteLength, prepared.tables);
    device.queue.writeBuffer(tables, attributes * 16, prepared.attributes);
    const nodes = buffer('the BVH', prepared.nodes.byteLength, prepared.nodes);
    const triangles = buffer('the triangles', prepared.triangles.byteLength, prepared.triangles);
    const rest = prepared.rest ? buffer('the triangles at rest', prepared.rest.byteLength, prepared.rest) : triangles;
    const texture = uploadTextures(device, prepared.textures);
    made.push(texture);
    scene = { nodes, triangles, rest, tables, attributes, textures: texture.createView({ dimension: '2d-array' }), features: prepared.features, links: prepared.links, tried: prepared.tried, ...(prepared.solids ? { solids: prepared.solids } : {}), destroy };
  } catch (error) {
    destroy();
    void device.popErrorScope();
    throw error;
  }
  if (await device.popErrorScope()) {
    destroy();
    throw new Error('Too large for this device: its memory has no room left for the scene');
  }
  return scene;
}
