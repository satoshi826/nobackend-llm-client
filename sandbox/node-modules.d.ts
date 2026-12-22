/** What canvas-library.ts uses of Node's modules, which node.js gives a carried library */
declare module 'node:fs' {
  const fs: { readFileSync(path: string | URL): Uint8Array };
  export default fs;
}
declare module 'node:buffer' {
  export class Buffer extends Uint8Array<ArrayBuffer> {
    static from(v: string | ArrayBufferLike, encodingOrOffset?: string | number, length?: number): Buffer;
    toString(encoding?: string): string;
  }
}
