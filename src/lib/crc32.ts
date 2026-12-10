// CRC-32 (the checksum zip entries and PNG chunks carry)
const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 of the bytes, continued from crc (the CRC of what came before them) */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc;
  // A byte indexes the table: never past its 256 entries
  for (const b of bytes) c = (TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return ~c >>> 0;
}
