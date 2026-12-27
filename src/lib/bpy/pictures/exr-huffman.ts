// The Huffman coding OpenEXR's PIZ and DWA use: 16-bit values, one more symbol that says the last one again
import { broken, viewOf } from './picture';

const SYMBOLS = 65537;
const FAST = 12;

export function unhuffman(data: Uint8Array, out: Uint16Array): void {
  if (!out.length) return;
  const view = viewOf(data);
  const [least, most, total] = [view.getUint32(0, true), view.getUint32(4, true), view.getUint32(12, true)];
  if (least >= SYMBOLS || most >= SYMBOLS || least > most) broken();
  let [p, held, count] = [20, 0, 0];
  const read = (n: number): number => {
    while (count < n) {
      if (p >= data.length) broken();
      held = (held * 256 + (data[p++] ?? 0)) % 2 ** 32;
      count += 8;
    }
    count -= n;
    return Math.floor(held / 2 ** count) % 2 ** n;
  };
  // The length of each symbol's code, with runs of symbols that have none
  const lengths = new Uint8Array(SYMBOLS);
  for (let s = least; s <= most; s++) {
    const n = read(6);
    if (n === 63) s += read(8) + 5;
    else if (n >= 59) s += n - 58;
    else lengths[s] = n;
  }
  // Canonical: the longest codes are the smallest numbers, and symbols of one length go up
  const counts = Array<number>(59).fill(0);
  for (const n of lengths) counts[n] = (counts[n] ?? 0) + 1;
  const first = Array<number>(59).fill(0);
  const from = Array<number>(59).fill(0);
  let code = 0;
  let used = 0;
  for (let n = 58; n > 0; n--) {
    first[n] = code;
    from[n] = used;
    code = Math.floor((code + (counts[n] ?? 0)) / 2);
    used += counts[n] ?? 0;
  }
  const symbols = new Int32Array(used);
  const taken = from.slice();
  /** By the next bits: a symbol and its length, where that is short */
  const fast = new Int32Array(1 << FAST);
  const given = first.slice();
  lengths.forEach((n, s) => {
    if (!n) return;
    const i = taken[n] ?? 0;
    taken[n] = i + 1;
    symbols[i] = s;
    const c = given[n] ?? 0;
    given[n] = c + 1;
    if (n <= FAST && c < 1 << n) fast.fill((s << 6) | n, c << (FAST - n), (c + 1) << (FAST - n));
  });
  p = 20 + Math.ceil((8 * (p - 20) - count) / 8);
  held = count = 0;
  let left = total;
  const fill = (): void => {
    while (count <= 16 && p < data.length) {
      held = ((held << 8) | (data[p++] ?? 0)) & 0xffffff;
      count += 8;
    }
  };
  for (let to = 0; to < out.length && left > 0; ) {
    fill();
    const next = count >= FAST ? held >> (count - FAST) : held << (FAST - count);
    const entry = fast[next & ((1 << FAST) - 1)] ?? 0;
    let n = entry & 63;
    let s = entry >> 6;
    if (n && n <= count) count -= n;
    else {
      let value = 0;
      for (n = 1; ; n++) {
        if (n > 58) broken();
        if (!count) fill();
        if (!count) broken();
        value = value * 2 + ((held >> --count) & 1);
        const i = value - (first[n] ?? 0);
        if (i >= 0 && i < (counts[n] ?? 0)) {
          s = symbols[(from[n] ?? 0) + i] ?? 0;
          break;
        }
      }
    }
    left -= n;
    // The last symbol in use says: the one before, so many times
    if (s === most) {
      fill();
      if (count < 8 || !to) broken();
      count -= 8;
      left -= 8;
      const times = (held >> count) & 255;
      out.fill(out[to - 1] ?? 0, to, to + times);
      to += times;
    } else out[to++] = s;
  }
}
