// Fetches Khronos' glTF-Sample-Assets into trial/public/khronos/ (not in git), one file for each model: the binary
// form where there is one, else the glTF file with what it names. What is there already is not fetched again.
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/assets.ts [model ...]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'trial', 'public', 'khronos');

export interface Model {
  name: string;
  variants: Record<string, string>;
}

/** The models an index file lists */
export function listed(index: unknown): Model[] {
  if (!Array.isArray(index)) throw new Error('The index is not a list');
  return index.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('name' in entry) || typeof entry.name !== 'string' || !('variants' in entry)) return [];
    const variants: Record<string, string> = {};
    for (const [key, value] of Object.entries(entry.variants ?? {})) if (typeof value === 'string') variants[key] = value;
    return [{ name: entry.name, variants }];
  });
}

/** The form of a model that is fetched, and its file */
export function chosen(model: Model): { variant: string; file: string } {
  const variant = model.variants['glTF-Binary'] ? 'glTF-Binary' : 'glTF';
  return { variant, file: model.variants[variant] ?? '' };
}

async function fetched(url: string, path: string): Promise<Buffer> {
  if (existsSync(path)) return readFileSync(path);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return bytes;
}

const uris = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap((item: unknown) => (typeof item === 'object' && item !== null && 'uri' in item && typeof item.uri === 'string' && !item.uri.startsWith('data:') ? [item.uri] : [])) : [];

async function main(): Promise<void> {
  const index: unknown = JSON.parse((await fetched(`${ROOT}/model-index.json`, join(OUT, 'model-index.json'))).toString());
  const wanted = process.argv.slice(2);
  let bytes = 0;
  const models = listed(index).filter((model) => wanted.length === 0 || wanted.includes(model.name));
  const one = async (model: Model): Promise<void> => {
    const { variant, file } = chosen(model);
    const base = `${ROOT}/${encodeURIComponent(model.name)}/${variant}`;
    const dir = join(OUT, model.name, variant);
    try {
      const main = await fetched(`${base}/${encodeURIComponent(file)}`, join(dir, file));
      bytes += main.length;
      if (variant === 'glTF') {
        const gltf: unknown = JSON.parse(main.toString());
        const named = typeof gltf === 'object' && gltf !== null ? [...uris('buffers' in gltf ? gltf.buffers : []), ...uris('images' in gltf ? gltf.images : [])] : [];
        for (const uri of named) {
          // A file may name another with %20 for a space
          const part = await fetched(`${base}/${uri.split('/').map((step) => encodeURIComponent(decodeURIComponent(step))).join('/')}`, join(dir, decodeURIComponent(uri)));
          bytes += part.length;
        }
      }
    } catch (error) {
      console.log(`${model.name}: ${String(error)}`);
    }
  };
  // Eight at a time
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let model = models.pop(); model; model = models.pop()) await one(model);
  }));
  console.log(`${(bytes / 1e6).toFixed(0)} MB in ${OUT}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
