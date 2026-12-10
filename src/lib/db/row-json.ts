// Stored rows as JSON, for the copies kept apart from the database (mirror.ts, folder-copy.ts): bytes (encrypted
// fields, contents) as base64, and back
import { fromBase64, toBase64 } from '../base64';

export async function pack(v: unknown): Promise<unknown> {
  if (v instanceof Uint8Array) return { $bytes: toBase64(v) };
  if (v instanceof Blob) return { $blob: toBase64(await v.arrayBuffer()), type: v.type };
  if (Array.isArray(v)) return Promise.all(v.map(pack));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = await pack(x);
    return out;
  }
  return v;
}

export function unpack(v: unknown): any {
  if (Array.isArray(v)) return v.map(unpack);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.$bytes === 'string') return fromBase64(o.$bytes);
    if (typeof o.$blob === 'string') return new Blob([fromBase64(o.$blob)], { type: String(o.type ?? '') });
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, unpack(x)]));
  }
  return v;
}
