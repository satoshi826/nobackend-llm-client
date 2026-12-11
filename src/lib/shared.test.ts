import { afterEach, describe, expect, it, vi } from 'vitest';
import { sharedText, takeShared } from './shared';

/** The cache the service worker writes, in memory: what it holds by address */
function fakeCaches(entries: Record<string, Response>) {
  const held = new Map(Object.entries(entries));
  const cache = {
    keys: () => Promise.resolve([...held.keys()].map((u) => new Request(u))),
    match: (u: string) => Promise.resolve(held.get(u)?.clone()),
    delete: (r: Request) => Promise.resolve(held.delete(r.url))
  };
  vi.stubGlobal('caches', { open: () => Promise.resolve(cache) });
  vi.stubGlobal('location', new URL('https://app.example/'));
  return held;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('what other apps share', () => {
  it('is its text, else its title, and its address unless the text holds it', () => {
    expect(sharedText('A page', '', 'https://x.example/a')).toBe('A page\nhttps://x.example/a');
    expect(sharedText('A page', 'Look at https://x.example/a', 'https://x.example/a')).toBe('Look at https://x.example/a');
    expect(sharedText('', '', '')).toBe('');
  });

  it('is taken once, every share oldest first, with its files as bytes, and nothing else the cache holds is taken', async () => {
    const at = 'https://app.example/shared/';
    const held = fakeCaches({
      [`${at}2-b`]: Response.json({ text: 'second', files: [] }),
      [`${at}1-a`]: Response.json({ title: 'first', url: 'https://x.example/', files: [{ name: 'notes.txt', type: 'text/plain' }, { name: 'gone.txt' }] }),
      [`${at}1-a/0`]: new Response('hello'),
      'https://app.example/assets/app.js': new Response('')
    });
    const shared = await takeShared();
    expect(shared?.text).toBe('first\nhttps://x.example/\n\nsecond');
    expect(shared?.files.map((f) => [f.name, f.type])).toEqual([['notes.txt', 'text/plain']]);
    expect(await shared?.files[0]?.text()).toBe('hello');
    expect([...held.keys()]).toEqual(['https://app.example/assets/app.js']);
    expect(await takeShared()).toBeNull();
  });

  it('takes a share that is not what the service worker writes as holding nothing', async () => {
    fakeCaches({ 'https://app.example/shared/1-a': new Response('not json'), 'https://app.example/shared/2-b': Response.json({ text: 7, files: 'x' }) });
    expect(await takeShared()).toEqual({ text: '', files: [] });
  });
});
