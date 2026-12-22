import { describe, expect, it } from 'vitest';
import { daylight, daylightArriving, type Daylight, type Sun } from './atmosphere';
import type { Vec3 } from './model';

const sunAt = (elevation: number, more: Partial<Sun> = {}): Sun => ({ azimuth: 90, elevation, angularDiameter: 0.53, intensity: 3, color: [1, 1, 1], ...more });
const WIDTH = 128;
/** The radiance in a direction, from the picture whose first row is straight up */
const seen = (day: Daylight, azimuth: number, elevation: number): Vec3 => {
  const data = day.picture(WIDTH, 'up');
  // The middle column looks along +X (azimuth 90), the angle growing towards +Z (azimuth 0)
  const x = Math.floor((((90 - azimuth) / 360 + 0.5) % 1) * WIDTH);
  const y = Math.min(WIDTH / 2 - 1, Math.floor((0.5 - elevation / 180) * (WIDTH / 2)));
  const i = (y * WIDTH + x) * 4;
  return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
};

describe('daylight', () => {
  it('is white from a sun overhead, as strong as asked, and redder and weaker the lower the sun is', () => {
    const lights = [90, 20, 5, 1].map((e) => daylight(sunAt(e)).sun.irradiance);
    lights[0]?.forEach((v) => expect(v).toBeCloseTo(3, 3));
    const reds = lights.map(([r, , b]) => r / b);
    expect(reds).toEqual(reds.toSorted((a, b) => a - b));
    expect(lights.map(([r]) => r)).toEqual(lights.map(([r]) => r).toSorted((a, b) => b - a));
    expect(daylight(sunAt(-3)).sun.irradiance).toEqual([0, 0, 0]);
  });

  it('has a blue sky by day, and by a low sun a red one towards it and a bluer one away from it', () => {
    const [r, , b] = seen(daylight(sunAt(60)), -90, 60);
    expect(b).toBeGreaterThan(2 * r);
    const evening = daylight(sunAt(3));
    const [towardR, , towardB] = seen(evening, 90, 3);
    const [awayR, , awayB] = seen(evening, -90, 40);
    expect(towardR).toBeGreaterThan(3 * towardB);
    expect(awayB).toBeGreaterThan(awayR);
  });

  it('gives as much light on the ground as its picture holds', () => {
    const day = daylight(sunAt(35));
    const data = day.picture(WIDTH, 'up');
    const sum = [0, 0, 0];
    for (let y = 0; y < WIDTH / 4; y++) {
      const up = Math.PI * (0.5 - (y + 0.5) / (WIDTH / 2));
      for (let x = 0; x < WIDTH; x++) for (let c = 0; c < 3; c++) sum[c] = (sum[c] ?? 0) + (data[(y * WIDTH + x) * 4 + c] ?? 0) * Math.sin(up) * Math.cos(up) * ((2 * Math.PI) / WIDTH) ** 2;
    }
    sum.forEach((v, c) => expect(v / (day.sky[c] ?? 1)).toBeCloseTo(1, 1));
  });

  it('is the same for the same sun, with its rows either way up', () => {
    const [a, b] = [daylight(sunAt(10)).picture(32, 'up'), daylight(sunAt(10)).picture(32, 'down')];
    expect(daylight(sunAt(10)).picture(32, 'up')).toEqual(a);
    const rows = (d: Float32Array) => Array.from({ length: 16 }, (_, y) => Array.from(d.subarray(y * 128, (y + 1) * 128), (v) => v.toFixed(6)));
    expect(rows(b).reverse()).toEqual(rows(a));
    expect([...a].every((v) => v >= 0 && Number.isFinite(v))).toBe(true);
  });
});

describe('daylight fitted to the light that arrives', () => {
  it('keeps that light, under the sky that gave it', () => {
    for (const elevation of [40, 5, 2]) {
      const day = daylight(sunAt(elevation));
      const intensity = Math.max(...day.sun.irradiance);
      const [r, g, b] = day.sun.irradiance;
      const back = daylightArriving(sunAt(elevation, { intensity, color: [r / intensity, g / intensity, b / intensity] }));
      back.sun.irradiance.forEach((v, c) => expect(v).toBeCloseTo(day.sun.irradiance[c] ?? 0, 6));
      back.sky.forEach((v, c) => expect(v).toBeCloseTo(day.sky[c] ?? 0, 4));
    }
  });

  it('does not brighten the sky without end as the sun sets', () => {
    const skies = [2, 1, 0, -2].map((e) => daylightArriving(sunAt(e)).sky[1]);
    expect(skies).toEqual(skies.toSorted((a, b) => b - a));
  });
});
