// Reference images go to an image provider redrawn within its limits (ImageProvider.referenceLimit): scaled into its
// pixel range and under its size, as PNG, JPEG or WebP. Always redrawn, so what a photo carries besides its pixels
// (its EXIF: where it was taken, the camera) never reaches the provider.

/** What one provider takes per reference image: bytes, pixels (at least minPixels), and bytes for all of them together */
export interface ReferenceLimit {
  bytes: number;
  pixels: number;
  minPixels?: number;
  total?: number;
}

const SENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** The size to draw an image at: its shape kept, within the limit's pixels and not under its minimum, times shrink */
export function fitSize(width: number, height: number, limit: Pick<ReferenceLimit, 'pixels' | 'minPixels'>, shrink = 1): { width: number; height: number } {
  const area = width * height;
  const target = Math.max(limit.minPixels ?? 0, Math.min(area, limit.pixels) * shrink);
  const scale = Math.sqrt(target / area);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * A reference image as it is sent: drawn again at fitSize, in its own type when the providers take it (else PNG);
 * over its share of the bytes, as WebP, then smaller until it fits. count: how many go in the request (total is shared)
 */
export async function fitReference(blob: Blob, limit: ReferenceLimit, count = 1): Promise<Blob> {
  const budget = Math.min(limit.bytes, limit.total ? limit.total / Math.max(1, count) : Infinity);
  const bmp = await createImageBitmap(blob);
  try {
    let type = SENT_TYPES.includes(blob.type) ? blob.type : 'image/png';
    let shrink = 1;
    for (let i = 0; ; i++) {
      const size = fitSize(bmp.width, bmp.height, limit, shrink);
      const canvas = new OffscreenCanvas(size.width, size.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No 2D canvas');
      ctx.drawImage(bmp, 0, 0, size.width, size.height);
      const out = await canvas.convertToBlob({ type, quality: 0.9 });
      if (out.size <= budget || i === 6) return out;
      // WebP first (it keeps transparency), then fewer pixels in proportion to what is over
      if (type !== 'image/webp') type = 'image/webp';
      else shrink *= Math.min(0.8, (budget / out.size) * 0.9);
    }
  } finally {
    bmp.close();
  }
}
