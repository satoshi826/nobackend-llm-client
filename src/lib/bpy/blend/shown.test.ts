// A .blend file as the model that shows it, and what is told of the rest
import { beforeAll, describe, expect, test } from 'vitest';
import blockUrl from '../../../../scripts/e2e/block.blend?url&inline';
import { loadParts } from '../../../../scripts/bpy-diff/run';
import { crc32, deflate, inflate } from '../../../../sandbox/png';
import { unzstd } from '../../../../sandbox/zstd';
import { exported, givenParts, shown, type NotShown, type Shown } from '../index';
import { isRecord } from '../values';
import { readBlend, writeBlend } from './file';
import * as part from './index';
import { Records, type Rec } from './rec';

beforeAll(async () => givenParts(await loadParts(), { deflate, inflate, crc32, pack: (b) => b, unpack: unzstd }));

const BLOCK = new Uint8Array(Buffer.from(blockUrl.slice(blockUrl.indexOf(',') + 1), 'base64'));
const raw = unzstd(BLOCK, 2 ** 26);
const plain = typeof raw === 'string' ? new Uint8Array() : raw;

/** The block's file after `change` */
function changed(change: (block: Rec) => void): Uint8Array {
  const file = readBlend(plain.slice());
  for (const r of new Records(file).ids) if (r.has('modifiers') && r.list('modifiers').length) change(r);
  return writeBlend(file);
}
const show = async (file: Uint8Array, beside: Record<string, Uint8Array> = {}): Promise<Shown | NotShown> => shown(part, file, async (names) => new Map(names.flatMap((n) => (beside[n] ? [[n, beside[n]] as const] : []))));
const lostOf = (r: Shown | NotShown) => ('lost' in r ? r.lost.map((x) => `${x.kind}: ${x.name}`) : [r.why]);
/** The JSON of a model */
const jsonOf = (r: Shown | NotShown): Record<string, unknown> => {
  if (!('glb' in r)) throw new Error(r.why);
  const v: unknown = JSON.parse(new TextDecoder().decode(r.glb.subarray(20, 20 + new DataView(r.glb.buffer, r.glb.byteOffset).getUint32(12, true))));
  return isRecord(v) ? v : {};
};

describe('a .blend as a model', () => {
  test('has its objects with their modifiers worked out, and says what it is without', async () => {
    const r = await show(BLOCK);
    // Its world is a sky, which is told as the app's own: nothing of it is left out
    expect(lostOf(r)).toEqual([]);
    const { scenes } = jsonOf(r);
    const scene: unknown = Array.isArray(scenes) ? scenes[0] : undefined;
    expect(isRecord(scene) && scene.extras).toMatchObject({ environment: { type: 'sky' }, render: { exposure: 0, toneMapping: 'agx', width: 1920, height: 1080 } });
    // The sky's sun is a lamp of the model
    expect(JSON.stringify(jsonOf(r).extensions)).toContain('"type":"directional"');
    // Its lamp is as wide as the file says, which softens its shadow
    expect(JSON.stringify(jsonOf(r).extensions)).toContain('"extras":{"radius":0.1');
    expect(JSON.stringify(jsonOf(r).nodes)).toContain('"Block"');
    // A cube has 24 corners; rounded it has more
    const { accessors } = jsonOf(r);
    expect(Array.isArray(accessors) && accessors.some((a: unknown) => isRecord(a) && a.type === 'VEC3' && Number(a.count) > 24)).toBe(true);
  });

  test('as a .glb for another program has nothing of what only this app reads', async () => {
    const glb = await exported(part, BLOCK, async () => new Map());
    if (!(glb instanceof Uint8Array)) throw new Error(glb.why);
    const json = jsonOf({ glb, lost: [] });
    expect(JSON.stringify(json.nodes)).toContain('"Block"');
    expect(JSON.stringify(json.extensions)).not.toContain('extras');
    expect(JSON.stringify(json.scenes)).not.toMatch(/environment|render|sun|animation/);
  });

  test('is made without a modifier that is not worked out here, which is told', async () => {
    const r = await show(changed((block) => block.list('modifiers')[0]?.link().set({ type: 99 })));
    expect(lostOf(r).filter((x) => x.startsWith('modifier: Block'))).toEqual(['modifier: Block (Round)']);
    expect(JSON.stringify(jsonOf(r).nodes)).toContain('"Block"');
  });

  test('is not made of a file of a Blender before 5.0, nor of a broken one: why is said', async () => {
    const old = plain.slice();
    old.set(new TextEncoder().encode('0405'), 13);
    expect(await show(old)).toEqual({ why: 'old', version: '4.5' });
    for (const bytes of [new Uint8Array(), new TextEncoder().encode('no .blend'), BLOCK.subarray(0, 5000), plain.subarray(0, 90_000)]) expect(await show(bytes)).toMatchObject({ why: 'broken' });
  });
});
