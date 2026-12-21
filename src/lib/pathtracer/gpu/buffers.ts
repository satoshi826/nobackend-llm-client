// Buffers on the device: made, refused with a reason when the device cannot hold them, and read back.

// GPUBufferUsage and GPUMapMode, by their values in the specification: TypeScript's DOM types name only their types
export const MAP_READ = 0x1;
const COPY_SRC = 0x4;
export const COPY_DST = 0x8;
export const UNIFORM = 0x40;
export const STORAGE = 0x80;
export const MAP_MODE_READ = 0x1;

/** The most bytes a storage buffer holds on the device */
export const storageLimit = (device: GPUDevice): number => Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);

/** A storage buffer holding the data, refused with a reason when the device cannot hold it */
export function storageBuffer(device: GPUDevice, what: string, size: number, data?: AllowSharedBufferSource): GPUBuffer {
  const limit = storageLimit(device);
  if (size > limit) throw new Error(`Too large for this device: ${what} takes ${size} bytes, and a buffer holds ${limit}`);
  const buffer = device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage: STORAGE | COPY_SRC | COPY_DST });
  if (data) device.queue.writeBuffer(buffer, 0, data);
  return buffer;
}

/** Rows of a buffer that holds rowBytes for each row of an image, read back one after the other */
export async function readRows(device: GPUDevice, buffer: GPUBuffer, rowBytes: number, rows: number[]): Promise<ArrayBuffer> {
  const copy = device.createBuffer({ size: rows.length * rowBytes, usage: MAP_READ | COPY_DST });
  const encoder = device.createCommandEncoder();
  for (const [index, row] of rows.entries()) encoder.copyBufferToBuffer(buffer, row * rowBytes, copy, index * rowBytes, rowBytes);
  device.queue.submit([encoder.finish()]);
  await copy.mapAsync(MAP_MODE_READ);
  const bytes = copy.getMappedRange().slice(0);
  copy.destroy();
  return bytes;
}

/** Keeps the first `size` bytes of each buffer as they are now: what it gives puts them back (once) */
export function keepBuffers(device: GPUDevice, buffers: { buffer: GPUBuffer; size: number }[]): () => void {
  const kept = buffers.map(({ buffer, size }) => ({ buffer, size, copy: device.createBuffer({ size, usage: COPY_SRC | COPY_DST }) }));
  const copyAll = (back: boolean): void => {
    const encoder = device.createCommandEncoder();
    for (const { buffer, size, copy } of kept) encoder.copyBufferToBuffer(back ? copy : buffer, 0, back ? buffer : copy, 0, size);
    device.queue.submit([encoder.finish()]);
  };
  copyAll(false);
  return () => {
    copyAll(true);
    for (const { copy } of kept) copy.destroy();
  };
}

/** A copy of a buffer's bytes, from `offset` on */
export async function readBuffer(device: GPUDevice, buffer: GPUBuffer, offset = 0, size = buffer.size - offset): Promise<ArrayBuffer> {
  const copy = device.createBuffer({ size, usage: MAP_READ | COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, offset, copy, 0, size);
  device.queue.submit([encoder.finish()]);
  await copy.mapAsync(MAP_MODE_READ);
  const bytes = copy.getMappedRange().slice(0);
  copy.destroy();
  return bytes;
}
