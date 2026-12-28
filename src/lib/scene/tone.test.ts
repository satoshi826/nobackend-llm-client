import { describe, expect, it } from 'vitest';
import { TONE_MAPPINGS } from './model';
import { toneMap, untoned } from './tone';

describe('untoned', () => {
  const byte = (linear: number) => Math.round((linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055) * 255);
  // The viewer's plain ground, a middle grey, a light warm colour
  const colours: [number, number, number][] = [
    [0.034, 0.042, 0.07],
    [0.18, 0.18, 0.18],
    [0.7, 0.55, 0.4]
  ];
  it.each(TONE_MAPPINGS.flatMap((mapping) => colours.map((colour) => ({ mapping, colour }))))('is the light $mapping shows as $colour', ({ mapping, colour }) => {
    const shown = toneMap(new Float32Array([...untoned(colour, mapping), 1]), 0, mapping);
    expect([...shown]).toEqual([...colour.map(byte), 255]);
  });
});
