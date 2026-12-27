// Random numbers (rng.ts; gpu/wgsl/random.ts)
import * as rng from '../../rng.ts';

export const RANDOM = /* glsl */ `
// ---- random numbers (rng.ts)

uint hash32(uint value) {
  uint x = value;
  x ^= x >> 16u;
  x *= 0x21f0aaadu;
  x ^= x >> 15u;
  x *= 0x735a2d97u;
  x ^= x >> 15u;
  return x;
}

uint pixelKey(uint seed, uint frame, uint pixel) {
  uint h = hash32(seed + 0x9e3779b9u);
  h = hash32(h ^ frame);
  return hash32(h ^ pixel);
}

float independent(uint key, uint index, uint dimension) {
  uint h = hash32(key ^ ((index + 1u) * 0x9e3779b9u));
  return float(hash32(h ^ ((dimension + 1u) * 0x85ebca6bu)) >> 8u) * (1.0 / 16777216.0);
}

const uint SOBOL_DIRECTIONS[128] = uint[128](${Array.from(rng.SOBOL_DIRECTIONS, (v) => `${v}u`).join(', ')});

uint reverseBits(uint value) {
  uint x = value;
  x = ((x >> 1u) & 0x55555555u) | ((x & 0x55555555u) << 1u);
  x = ((x >> 2u) & 0x33333333u) | ((x & 0x33333333u) << 2u);
  x = ((x >> 4u) & 0x0f0f0f0fu) | ((x & 0x0f0f0f0fu) << 4u);
  x = ((x >> 8u) & 0x00ff00ffu) | ((x & 0x00ff00ffu) << 8u);
  return (x >> 16u) | (x << 16u);
}

uint scramble(uint value, uint seed) {
  uint x = reverseBits(value) + seed;
  x ^= x * 0x6c50b47cu;
  x ^= x * 0xb82f1e52u;
  x ^= x * 0xc7afe638u;
  x ^= x * 0x8d22f6e6u;
  return reverseBits(x);
}

float sobol(uint key, uint index, uint dimension) {
  uint scrambled = scramble(index, hash32(key ^ (((dimension >> 2u) + 1u) * 0x9e3779b9u)));
  uint directions = (dimension & 3u) * 32u;
  uint x = 0u;
  for (uint bit = 0u; bit < 32u; bit++) {
    if (((scrambled >> bit) & 1u) != 0u) x ^= SOBOL_DIRECTIONS[directions + bit];
  }
  return float(scramble(x, hash32(key ^ ((dimension + 1u) * 0x85ebca6bu))) >> 8u) * (1.0 / 16777216.0);
}

float random(uint key, uint index, uint dimension) {
  if (INDEPENDENT) return independent(key, index, dimension);
  return sobol(key, index, dimension);
}
`;
