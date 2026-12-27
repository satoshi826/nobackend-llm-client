import { describe, expect, it } from 'vitest';
import { type Sky, skyOnWindow, skyPicture, sunLight, sunWay } from './sky.ts';

const picture = (height: number): Sky => {
  const sky = { width: 128, height: 64, data: new Float32Array(128 * 64 * 4) };
  skyPicture(30, height, sky);
  return sky;
};
const sum = (light: readonly number[]): number => light.reduce((all, one) => all + one, 0);

describe('the sky', () => {
  it('reddens the sun as it sinks, and puts it out under the horizon', () => {
    const red = (height: number): number => sunLight(height)[0] / sunLight(height)[2];
    expect(red(4)).toBeGreaterThan(red(15) * 1.5);
    expect(red(15)).toBeGreaterThan(red(50));
    expect(sum(sunLight(-3))).toBe(0);
  });

  it('gives the window less light the lower the sun, and only whole numbers', () => {
    const light = [40, 12, 2, -5].map((height) => {
      const sky = picture(height);
      expect(sky.data.every((value) => Number.isFinite(value) && value >= 0)).toBe(true);
      return sum(skyOnWindow(sky));
    });
    expect(light).toEqual(light.toSorted((a, b) => b - a));
    expect(light.at(-1)).toBeGreaterThan(0);
  });

  it('has the sun before the window at azimuth 0', () => {
    const [x, y, z] = sunWay(0, 30);
    expect(x).toBeCloseTo(-Math.cos(Math.PI / 6));
    expect(y).toBeCloseTo(0.5);
    expect(z).toBeCloseTo(0);
  });
});
