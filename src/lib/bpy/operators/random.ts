/** The whole numbers below 2^31 of POSIX's lrand48, which Blender's operators draw from too */
export function* randoms(seed: number): Generator<number, never> {
  for (let state = (BigInt(seed) << 16n) | 0x330en; ; ) {
    state = (state * 0x5deece66dn + 0xbn) & 0xffffffffffffn;
    yield Number(state >> 17n);
  }
}
