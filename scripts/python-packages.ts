// The wheels of the Python packages the app ships (src/lib/sandbox/python-packages.ts), for the build, the dev server
// and the tests: each taken from PyPI the first time it is asked for and kept in tmp/python-packages/, checked against
// its sha256 before it is kept and each time it is read; and the text of the licenses they hold.
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PYTHON_PACKAGES, type PythonPackage } from '../src/lib/sandbox/python-packages.ts';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
/** Where the wheels are kept, from the project's folder */
export const PYTHON_PACKAGES_DIR = 'tmp/python-packages';

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function wheel(p: PythonPackage): Promise<Buffer> {
  const file = join(ROOT, PYTHON_PACKAGES_DIR, p.file);
  if (existsSync(file)) {
    const kept = readFileSync(file);
    if (sha256(kept) === p.sha256) return kept;
  }
  const r = await fetch(p.url);
  if (!r.ok) throw new Error(`${p.url}: ${r.status}`);
  const got = Buffer.from(await r.arrayBuffer());
  if (sha256(got) !== p.sha256) throw new Error(`${p.url}: its sha256 is not the one src/lib/sandbox/python-packages.ts gives`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, got);
  renameSync(`${file}.part`, file);
  return got;
}

/** Every wheel, by its file name, each checked and kept in PYTHON_PACKAGES_DIR */
export async function pythonWheels(): Promise<Map<string, Buffer>> {
  return new Map(await Promise.all(PYTHON_PACKAGES.map(async (p) => [p.file, await wheel(p)] as const)));
}

/**
 * Vitest's global setup (vite.config.ts): the wheels are taken before any test file runs, as tests do not reach the
 * network (src/test-setup.ts) and the Python tests load them
 */
export async function setup() {
  await pythonWheels();
}

/** The entries of a zip whose names match, with their text (entries stored or deflated, as wheels have them) */
function zipTexts(zip: Buffer, wanted: (name: string) => boolean): [string, string][] {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const out: [string, string][] = [];
  let at = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    if (wanted(name)) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      out.push([name, (method === 8 ? inflateRawSync(data) : data).toString('utf8')]);
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return out;
}

/** The licenses of the packages, as served next to the app: each package's own license files, from its wheel */
export function pythonLicenses(wheels: Map<string, Buffer>): string {
  const parts = PYTHON_PACKAGES.map((p) => {
    const wheel = wheels.get(p.file);
    if (!wheel) throw new Error(`${p.file} was not fetched`);
    const files = zipTexts(wheel, (name) => /\.dist-info\/(licenses\/)?(LICEN[CS]E|COPYING|NOTICE|AUTHORS)[^/]*$/i.test(name));
    if (!files.length) throw new Error(`${p.file} holds no license file`);
    return [`== ${p.name} ${p.version} (${p.license}) ==`, ...files.map(([name, text]) => `--- ${name.slice(name.indexOf('/') + 1)} ---\n\n${text.trim()}\n`)].join('\n\n');
  });
  return `The Python packages the app ships for the python3 command, beside Pyodide's (licenses-pyodide.txt): each a wheel from PyPI,\nserved as it is, with the license files it holds. They follow.\n\n${parts.join('\n\n')}\n`;
}
