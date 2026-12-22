// Pyodide's packages for the runs of e2e and AX, which reach no network: a request to Pyodide's CDN (the release the
// app ships) is answered from tmp/pyodide-packages/, which takes each file from the CDN the first time it is asked
// for. Every file is checked against the sha256 in the lock file the app ships, before it is kept and before it is
// served, as Pyodide checks it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fieldsOf, isRecord, stringOf } from '../src/lib/parse.ts';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const json = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const VERSION = stringOf(fieldsOf(json('node_modules/pyodide/package.json')).version);
if (!VERSION) throw new Error('node_modules/pyodide/package.json has no version');
const DIR = join(ROOT, 'tmp/pyodide-packages');

/** Where the app loads Pyodide's packages from: requests under it are what pyodidePackage answers */
export const PYODIDE_CDN = `https://cdn.jsdelivr.net/pyodide/v${VERSION}/full/`;

const LOCK = fieldsOf(json('node_modules/pyodide/pyodide-lock.json')).packages;
if (!isRecord(LOCK)) throw new Error('node_modules/pyodide/pyodide-lock.json lists no packages');
/** Each package file's sha256, by the file's name */
const SHA256 = new Map(
  Object.values(LOCK).flatMap((p) => {
    const { file_name: name, sha256: hash } = fieldsOf(p);
    return typeof name === 'string' && typeof hash === 'string' ? [[name, hash] as const] : [];
  })
);
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** The files being read or taken now, by name: flows side by side ask for the same one */
const taking = new Map<string, Promise<Buffer>>();

/** The file at a URL under PYODIDE_CDN, as its lock file has it; undefined for a file the lock does not list */
export async function pyodidePackage(url: string): Promise<Buffer | undefined> {
  if (!url.startsWith(PYODIDE_CDN)) return undefined;
  const name = url.slice(PYODIDE_CDN.length).replace(/[?#].*/, '');
  const want = SHA256.get(name);
  if (!want) return undefined;
  const taken = taking.get(name) ?? take(name, url, want).finally(() => taking.delete(name));
  taking.set(name, taken);
  return taken;
}

async function take(name: string, url: string, want: string): Promise<Buffer> {
  const file = join(DIR, name);
  if (existsSync(file)) {
    const kept = readFileSync(file);
    if (sha256(kept) === want) return kept;
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const got = Buffer.from(await r.arrayBuffer());
  if (sha256(got) !== want) throw new Error(`${url}: its sha256 is not the lock file's`);
  mkdirSync(DIR, { recursive: true });
  writeFileSync(`${file}.part`, got);
  renameSync(`${file}.part`, file);
  return got;
}
