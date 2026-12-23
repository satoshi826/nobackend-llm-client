import { describe, expect, it } from 'vitest';
import { appDirectOrigins, endpointsOf, keyedProviderOrigins, parseCustomProviders } from './endpoints';
import { LOOPBACK_ORIGINS } from './loopback';
import { appCsp, fetchCsp, SANDBOX_NETWORKS, sandboxCsp, sandboxPageCsp, vaultCsp } from '../../../csp.config';

const one = (def: object) => JSON.stringify([def]);

const venice = (env: Record<string, string>) => endpointsOf(env).find((e) => e.id === 'venice')!;

describe('built-in endpoints', () => {
  it('take a base URL override from the environment, else the default', () => {
    expect(venice({}).baseUrl).toBe('https://api.venice.ai/api/v1');
    expect(venice({ VITE_VENICE_BASE_URL: 'http://localhost:8787/api/v1' }).baseUrl).toBe('http://localhost:8787/api/v1');
  });

  it('decide in one place which model lists need a key, and how a key is checked', () => {
    const all = Object.fromEntries(endpointsOf({}).map((e) => [e.id, e]));
    expect(all.venice).toMatchObject({ publicModels: true, keyCheck: 'api_keys/rate_limits' });
    expect(all.anthropic).toMatchObject({ publicModels: false, kind: 'anthropic', keyHeader: { name: 'x-api-key' }, keyCheck: 'models?limit=1' });
    for (const id of ['nanogpt', 'deepinfra', 'novita', 'chutes']) expect(all[id]!.keyCheck).toBeUndefined();
  });
});

describe('parseCustomProviders', () => {
  it('reads nothing from an unset or blank value', () => {
    expect(parseCustomProviders(undefined)).toEqual([]);
    expect(parseCustomProviders('  ')).toEqual([]);
  });

  it('normalizes the label and the base URL', () => {
    const [p] = parseCustomProviders(one({ id: 'my-llm', label: `  ${'L'.repeat(60)}  `, baseUrl: 'https://llm.example.com/v1///' }));
    expect(p).toMatchObject({ id: 'my-llm', label: 'L'.repeat(40), name: 'L'.repeat(40), baseUrl: 'https://llm.example.com/v1', keyOptional: false, publicModels: false, keyCheck: 'models' });
    expect(parseCustomProviders(one({ id: 'x', label: '   ', baseUrl: 'https://x.example.com' }))[0]!.label).toBe('x');
  });

  it('lets a key-optional provider fetch its model list without a key', () => {
    expect(parseCustomProviders(one({ id: 'x', baseUrl: 'https://x.example.com', keyOptional: true }))[0]).toMatchObject({ keyOptional: true, publicModels: true });
  });

  it('allows plain http only for this machine', () => {
    for (const host of ['localhost:11434', '127.0.0.1:8080', '[::1]:1234']) expect(parseCustomProviders(one({ id: 'mine', baseUrl: `http://${host}/v1` }))).toHaveLength(1);
    expect(() => parseCustomProviders(one({ id: 'x', baseUrl: 'http://192.168.0.2/v1' }))).toThrow();
    expect(() => parseCustomProviders(one({ id: 'x', baseUrl: 'ftp://x.example.com' }))).toThrow();
  });

  it('rejects bad ids, ids already taken, and URLs with a query, a fragment or credentials', () => {
    for (const id of ['', 'Upper', '-lead', 'a'.repeat(33), 'tavily', 'openai', 'local', 7]) expect(() => parseCustomProviders(one({ id, baseUrl: 'https://x.example.com' }))).toThrow();
    expect(() => parseCustomProviders(JSON.stringify([{ id: 'a', baseUrl: 'https://a.example.com' }, { id: 'a', baseUrl: 'https://b.example.com' }]))).toThrow();
    for (const baseUrl of ['https://x.example.com/v1?key=1', 'https://x.example.com/#a', 'https://user@x.example.com', 'not a url']) expect(() => parseCustomProviders(one({ id: 'x', baseUrl }))).toThrow();
    expect(() => parseCustomProviders('{"id":"x"}')).toThrow();
  });
});

describe('origins', () => {
  it('lets the app call only providers with public model lists directly, while the vault may reach every provider', () => {
    const env = { VITE_CUSTOM_PROVIDERS: JSON.stringify([{ id: 'open', baseUrl: 'https://open.example.com/v1', publicModels: true }, { id: 'closed', baseUrl: 'https://closed.example.com/v1' }]) };
    const direct = appDirectOrigins(env);
    const keyed = keyedProviderOrigins(env);
    expect(direct).toContain('https://open.example.com');
    expect(direct).not.toContain('https://closed.example.com');
    expect(direct).not.toContain('https://api.anthropic.com');
    expect(keyed).toEqual(expect.arrayContaining(['https://open.example.com', 'https://closed.example.com', 'https://api.anthropic.com']));
    expect(new Set(keyed).size).toBe(keyed.length);
  });

  it('lets the app and the vault reach the local server at any port of a loopback host, and the sandbox and the fetch page never', () => {
    expect(LOOPBACK_ORIGINS).toEqual(['http://localhost:*', 'http://127.0.0.1:*', 'https://localhost:*', 'https://127.0.0.1:*']);
    const connect = (csp: string) => csp.split('; ').find((d) => d.startsWith('connect-src '))!.split(' ');
    expect(connect(appCsp({}))).toEqual(expect.arrayContaining(LOOPBACK_ORIGINS));
    expect(connect(vaultCsp({}, ["'self'"]))).toEqual(expect.arrayContaining(LOOPBACK_ORIGINS));
    for (const csp of [...SANDBOX_NETWORKS.map((n) => sandboxPageCsp(n)), sandboxCsp(['localhost', 'cdn.jsdelivr.net']), fetchCsp({}, ["'self'"])]) expect(csp).not.toMatch(/localhost|127\.0\.0\.1/);
  });

  it('lets only the app reach the public price list, at that one host', () => {
    expect(appCsp({}).split('; ').find((d) => d.startsWith('connect-src '))!.split(' ').filter((s) => s.includes('models.dev'))).toEqual(['https://models.dev']);
    for (const csp of [vaultCsp({}, ["'self'"]), fetchCsp({}, ["'self'"]), ...SANDBOX_NETWORKS.map((n) => sandboxPageCsp(n))]) expect(csp).not.toContain('models.dev');
  });
});
