import { describe, expect, it } from 'vitest';
import { generateDataKey, importDataKey, openJSON, sealJSON } from './data';

describe('data key', () => {
  it('round-trips JSON, with a fresh IV every time', async () => {
    const k = await generateDataKey();
    const value = { title: '秘密', n: 3, list: [1, 'two'] };
    const a = await sealJSON(k, value);
    const b = await sealJSON(k, value);
    expect(a.subarray(0, 12)).not.toEqual(b.subarray(0, 12));
    expect(a).not.toEqual(b);
    expect(new TextDecoder().decode(a)).not.toContain('秘密');
    expect(await openJSON(k, a)).toEqual(value);
  });

  it('opens data again after the key is restored from its raw form', async () => {
    const k = await generateDataKey();
    const s = await sealJSON(k, 'hello');
    const again = await importDataKey(k.raw);
    expect(again.raw).toBe(k.raw);
    expect(await openJSON(again, s)).toBe('hello');
  });

  it('refuses keys that are not 32 bytes, and data sealed with another key or altered', async () => {
    await expect(importDataKey(btoa('short'))).rejects.toThrow();
    const k = await generateDataKey();
    const other = await generateDataKey();
    const s = await sealJSON(k, { a: 1 });
    await expect(openJSON(other, s)).rejects.toThrow();
    const tampered = s.slice();
    tampered[12]! ^= 1;
    await expect(openJSON(k, tampered)).rejects.toThrow();
  });
});
