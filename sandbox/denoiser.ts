// What takes the noise out of a path traced picture: Open Image Denoise's small network for a picture in linear
// light with the first surfaces' colours and normals beside it (rt_hdr_alb_nrm_small.tza, from RenderKit/oidn-weights
// at 28883d17, OIDN 2.3; Apache-2.0, sandbox/denoiser/LICENSE.txt), run on the GPU by oidn-webgpu. The app carries it
// as one module with the weights in it (scripts/carried.ts), fetched and loaded when a picture is first denoised.
import { loadDenoiser } from 'oidn-webgpu';
import weights from './denoiser/rt_hdr_alb_nrm_small.tza?url';

/** A picture of floats: r, g, b, 1 for each pixel, rows from the top */
interface Noisy {
  width: number;
  height: number;
  pixels: Float32Array;
  albedo: Float32Array;
  normal: Float32Array;
}

/** A file's bytes by its URL. Bundled, the weights' is a data: URL, which the sandbox's CSP lets no fetch reach: read by hand */
async function bytesAt(url: string): Promise<ArrayBuffer> {
  if (!url.startsWith('data:')) return (await fetch(url)).arrayBuffer();
  const text = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes.buffer;
}

/** The path tracer's Denoise on `device` (the renderer's own); the network is made ready at the first picture */
export function denoiserOn(device: GPUDevice): (noisy: Noisy) => Promise<Float32Array> {
  let ready: ReturnType<typeof loadDenoiser> | undefined;
  return async ({ width, height, pixels, albedo, normal }) => {
    ready ??= bytesAt(weights).then((bytes) => loadDenoiser(bytes, { device, hdr: true }));
    const denoiser = await ready;
    const image = (data: Float32Array) => ({ data, width, height });
    const { output } = await denoiser.denoise({ color: image(pixels), albedo: image(albedo), normal: image(normal) }, { priority: 'throughput' });
    if (!(output.data instanceof Float32Array)) throw new Error('The denoiser gave back no picture of floats');
    return output.data;
  };
}
