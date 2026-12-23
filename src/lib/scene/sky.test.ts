import { describe, expect, it } from 'vitest';
import { DEFAULT_SUN, type Vec3 } from './model';
import { litStudioPicture, skyPicture, type SkyPicture } from './sky';

/** The light a plain surface facing `n` takes from the picture */
function lightOn(n: Vec3, { width, height, data }: SkyPicture): number {
  let sum = 0;
  for (let y = 0; y < height; y++) {
    const lat = Math.PI * ((y + 0.5) / height - 0.5);
    for (let x = 0; x < width; x++) {
      const phi = 2 * Math.PI * ((x + 0.5) / width - 0.5);
      const toward = n[0] * Math.cos(lat) * Math.cos(phi) + n[1] * Math.sin(lat) + n[2] * Math.cos(lat) * Math.sin(phi);
      sum += Math.max(0, toward) * Math.cos(lat) * (data[(y * width + x) * 4] ?? 0);
    }
  }
  return (sum * 2 * Math.PI * Math.PI) / (width * height) / Math.PI;
}

describe("the viewer's studio", () => {
  const lamps = litStudioPicture(1, 128);
  const plain = skyPicture({ type: 'studio', intensity: 1 }, DEFAULT_SUN, 128);

  it('lights a plain material about as the plain studio does, from every side', () => {
    for (const n of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]] satisfies Vec3[]) {
      const ratio = lightOn(n, lamps) / lightOn(n, plain);
      expect(ratio, `facing ${n.join(',')}`).toBeGreaterThan(0.85);
      expect(ratio, `facing ${n.join(',')}`).toBeLessThan(1.15);
    }
  });

  it('has dark and bright at the horizon to reflect', () => {
    const row = Array.from({ length: 128 }, (_, x) => lamps.data[(33 * 128 + x) * 4] ?? 0);
    expect(Math.max(...row) / Math.min(...row)).toBeGreaterThan(5);
  });
});
