// Random numbers (rng.ts)
import { WAVELENGTHS } from '../../spectrum.ts';
import * as rng from '../../rng.ts';
import { INDEPENDENT } from './storage.ts';

export const RANDOM = /* wgsl */ `
// ---- random numbers (rng.ts)

fn hash32(value: u32) -> u32 {
  var x = value;
  x ^= x >> 16u;
  x *= 0x21f0aaadu;
  x ^= x >> 15u;
  x *= 0x735a2d97u;
  x ^= x >> 15u;
  return x;
}

fn pixelKey(seed: u32, frame: u32, pixel: u32) -> u32 {
  var h = hash32(seed + 0x9e3779b9u);
  h = hash32(h ^ frame);
  return hash32(h ^ pixel);
}

fn independent(key: u32, index: u32, dimension: u32) -> f32 {
  let h = hash32(key ^ ((index + 1u) * 0x9e3779b9u));
  return f32(hash32(h ^ ((dimension + 1u) * 0x85ebca6bu)) >> 8u) * (1.0 / 16777216.0);
}

// The wavelengths of glass that bends colours apart (spectrum.ts): weight r, g, b and where the index is
const WAVELENGTHS = array<vec4f, ${WAVELENGTHS.length}>(${WAVELENGTHS.map((row) => `vec4f(${row.join(', ')})`).join(', ')});

const SOBOL_DIRECTIONS = array<u32, 128>(${Array.from(rng.SOBOL_DIRECTIONS, (v) => `${v}u`).join(', ')});

fn scramble(value: u32, seed: u32) -> u32 {
  var x = reverseBits(value) + seed;
  x ^= x * 0x6c50b47cu;
  x ^= x * 0xb82f1e52u;
  x ^= x * 0xc7afe638u;
  x ^= x * 0x8d22f6e6u;
  return reverseBits(x);
}

fn sobol(key: u32, sample: u32, dimension: u32) -> f32 {
  let index = scramble(sample, hash32(key ^ (((dimension >> 2u) + 1u) * 0x9e3779b9u)));
  let directions = (dimension & 3u) * 32u;
  var x = 0u;
  for (var bit = 0u; bit < 32u; bit++) {
    if (((index >> bit) & 1u) != 0u) { x ^= SOBOL_DIRECTIONS[directions + bit]; }
  }
  return f32(scramble(x, hash32(key ^ ((dimension + 1u) * 0x85ebca6bu))) >> 8u) * (1.0 / 16777216.0);
}

fn random(key: u32, index: u32, dimension: u32) -> f32 {
  if (${INDEPENDENT}) { return independent(key, index, dimension); }
  return sobol(key, index, dimension);
}
`;
