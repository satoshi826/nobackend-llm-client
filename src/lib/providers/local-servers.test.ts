// Connecting to a server on the user's own machine: why one was not reached, and which are at their usual ports
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLang } from '../i18n';
import { findServers, whyUnreached } from './local-servers.on-use';
import { openAICompatibleAdapter } from './openai-compatible';
import { getPreset } from './registry';

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';

/** The app at `page`, in a browser whose permission to reach this machine is `state` under this name (none: it knows none) */
function browser(page: string, userAgent = CHROME, state?: PermissionState, known = 'loopback-network') {
  vi.stubGlobal('location', new URL(page));
  const query = async ({ name }: { name: string }) => {
    if (!state || name !== known) throw new TypeError('not a permission');
    return { state };
  };
  vi.stubGlobal('navigator', { userAgent, permissions: { query } });
  setLang('en');
}
afterEach(() => vi.unstubAllGlobals());

describe('why a server on this machine was not reached', () => {
  const said = async (address = 'http://localhost:11434/v1') => (await whyUnreached(address)).message;

  it('Safari and any browser on an iPhone, from an https page only', async () => {
    browser('https://chat.example', SAFARI);
    expect(await said()).toMatch(/^Safari can't connect/);
    browser('http://localhost:5173', SAFARI);
    expect(await said()).toMatch(/^Couldn't connect/);
  });

  it('the permission, refused or not given yet, under either of its names; not asked of an app on this machine itself', async () => {
    browser('https://chat.example', CHROME, 'denied');
    expect(await said()).toMatch(/doesn't allow this site/);
    browser('https://chat.example', CHROME, 'prompt', 'local-network-access');
    expect(await said()).toMatch(/hasn't been told yet/);
    browser('https://chat.example', CHROME, 'granted');
    expect(await said()).toMatch(/^Couldn't connect/);
    browser('http://localhost:5173', CHROME, 'prompt');
    expect(await said()).toMatch(/^Couldn't connect/);
  });

  it('else not running or not allowing this site, with the steps of the server at that port, or of each', async () => {
    browser('https://chat.example');
    expect((await whyUnreached('http://localhost:1234/v1')).hint).toMatch(/^LM Studio: .*Enable CORS.*$/);
    const { hint } = await whyUnreached('http://localhost:9000/v1');
    expect(hint?.split('\n').map((x) => x.split(':')[0])).toEqual(['Ollama', 'LM Studio', 'llama.cpp', 'vLLM']);
    expect(hint).toContain('https://chat.example in the OLLAMA_ORIGINS');
  });

  it('is what a request to it ends with', async () => {
    browser('https://chat.example', CHROME, 'denied');
    const down = { fetch: () => Promise.reject(new TypeError('Failed to fetch')) };
    const cfg = { id: 'local', name: 'Local', kind: 'openai-compatible' as const, baseUrl: 'http://localhost:9100/v1' };
    const told = { kind: 'network-or-cors', ...(await whyUnreached(cfg.baseUrl)) };
    await expect(openAICompatibleAdapter.listModels(cfg, getPreset('local'), down)).rejects.toMatchObject({ error: told });
    for await (const ev of openAICompatibleAdapter.chat(cfg, getPreset('local'), undefined, { model: 'm', messages: [], signal: new AbortController().signal }, down)) expect(ev).toEqual({ type: 'error', error: told });
  });
});

describe('looking for servers on this machine', () => {
  it('asks the four usual ports for their list, without a key, and takes those that answer with one or want a key', async () => {
    browser('http://localhost:5173');
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(url + (new Headers(init.headers).has('Authorization') ? ' key' : ''));
      if (url.includes(':11434')) return Response.json({ object: 'list', data: [] });
      if (url.includes(':1234')) return Response.json({}, { status: 401 });
      // Another program at that port
      if (url.includes(':8080')) return new Response('<!doctype html>');
      throw new TypeError('Failed to fetch');
    });
    expect(await findServers()).toEqual([
      { name: 'Ollama', address: 'http://localhost:11434/v1' },
      { name: 'LM Studio', address: 'http://localhost:1234/v1' }
    ]);
    expect(asked).toEqual([11434, 1234, 8080, 8000].map((port) => `http://localhost:${port}/v1/models`));
  });
});
