// The binary side of a glTF file: its buffer with the accessors that read it, and the GLB container
import type { Json } from './gltfread';
import { at } from './math';

type Numbers = Float32Array | Uint32Array | Uint16Array | Uint8Array;
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
type Type = keyof typeof SIZE;

/** The least and the most of each component, for an accessor that must tell them */
export function range(data: number[], n: number): { min: number[]; max: number[] } {
  const min = Array.from({ length: n }, () => Infinity);
  const max = Array.from({ length: n }, () => -Infinity);
  data.forEach((x, i) => {
    min[i % n] = Math.min(at(min, i % n), x);
    max[i % n] = Math.max(at(max, i % n), x);
  });
  return { min, max };
}

export class Writer {
  private chunks: Uint8Array[] = [];
  private length = 0;
  readonly accessors: Json[] = [];
  readonly bufferViews: Json[] = [];

  /** Bytes in a view of their own */
  bytes({ buffer, byteOffset, byteLength }: ArrayBufferView, target?: number): number {
    const pad = -this.length & 3;
    if (pad) this.chunks.push(new Uint8Array(pad));
    this.bufferViews.push({ buffer: 0, byteLength, byteOffset: this.length + pad, ...(target && { target }) });
    this.chunks.push(new Uint8Array(buffer, byteOffset, byteLength));
    this.length += pad + byteLength;
    return this.bufferViews.length - 1;
  }

  private accessor(data: Numbers, type: Type, target?: number, more?: Json): number {
    const componentType = data instanceof Float32Array ? 5126 : data instanceof Uint32Array ? 5125 : data instanceof Uint16Array ? 5123 : 5121;
    this.accessors.push({ bufferView: this.bytes(data, target), componentType, count: data.length / SIZE[type], type, ...more });
    return this.accessors.length - 1;
  }

  /** Numbers an animation or a skin reads: times, whose first and last the accessor tells, or values */
  samples(data: number[], type: Type): number {
    const a = new Float32Array(data);
    return this.accessor(a, type, undefined, type === 'SCALAR' ? { min: [at(a, 0)], max: [at(a, a.length - 1)] } : {});
  }

  /** An attribute of the vertices */
  vertices(data: Numbers, type: Type, more?: Json): number {
    return this.accessor(data, type, 34962, more);
  }

  indices(data: (Uint16Array | Uint32Array)): number {
    return this.accessor(data, 'SCALAR', 34963);
  }

  buffer(): Uint8Array {
    const out = new Uint8Array(this.length + (-this.length & 3));
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.byteLength;
    }
    return out;
  }
}

export function glb(json: Uint8Array, bin?: Uint8Array): Uint8Array {
  const jpad = (4 - (json.byteLength % 4)) % 4;
  const jl = json.byteLength + jpad;
  const bl = bin ? bin.byteLength : 0;
  const total = 12 + 8 + jl + (bin ? 8 + bl : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jl, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  out.fill(0x20, 20 + json.byteLength, 20 + jl);
  if (bin) {
    dv.setUint32(20 + jl, bl, true);
    dv.setUint32(24 + jl, 0x004e4942, true);
    out.set(bin, 28 + jl);
  }
  return out;
}
