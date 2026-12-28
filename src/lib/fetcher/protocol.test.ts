import { describe, expect, it } from 'vitest';
import { fetchableUrl, nameFor, parseFailure, parseFromFetcher } from './protocol';
import { appCsp, appHeadersFile, appPagePolicies, cspMetaTag, fetchCsp, LIBRARY_HOSTS, SANDBOX_NETWORKS, sandboxCsp, sandboxPage, sandboxPageCsp, serviceOrigins, vaultCsp } from '../../../csp.config';

describe('fetch page', () => {
  it("takes a failure from the fetch page only in its shape", () => {
    expect(parseFailure({ kind: 'status', host: 'a.example', status: 404 })).toEqual({ kind: 'status', host: 'a.example', status: 404 });
    expect(parseFailure({ kind: 'unreachable', host: 'a.example', relay: 'yes' })).toEqual({ kind: 'unreachable', host: 'a.example', relay: false });
    expect(parseFailure({ kind: 'too-big', host: 1 })).toEqual({ kind: 'too-big' });
    expect(parseFailure({ kind: 'broken', host: 'a.example', extra: 'x' })).toEqual({ kind: 'broken', host: 'a.example' });
    expect(parseFailure({ kind: 'status', host: 'a.example', status: '404' })).toBeNull();
    expect(parseFailure({ kind: 'redirects' })).toBeNull();
    expect(parseFailure({ kind: 'other', host: 'a.example' })).toBeNull();
    expect(parseFailure(null)).toBeNull();
  });
  it('takes what came of a fetch only with whether the user was asked about it', () => {
    const file = { name: 'a.txt', mime: 'text/plain', data: new ArrayBuffer(2), url: 'https://a.example/a.txt', via: 'direct' };
    expect(parseFromFetcher({ type: 'fetch-result', asked: false, ...file })).toEqual({ type: 'fetch-result', asked: false, ...file });
    expect(parseFromFetcher({ type: 'page-result', id: 'j', asked: true, ...file })).toEqual({ type: 'page-result', id: 'j', asked: true, ...file });
    expect(parseFromFetcher({ type: 'page-error', id: 'j', message: 'x', asked: false })).toEqual({ type: 'page-error', id: 'j', message: 'x', asked: false });
    expect(parseFromFetcher({ type: 'fetch-failed', failure: { kind: 'too-big' }, asked: true })).toEqual({ type: 'fetch-failed', failure: { kind: 'too-big' }, asked: true });
    expect(parseFromFetcher({ type: 'page-declined', id: 'j' })).toEqual({ type: 'page-declined', id: 'j' });
    for (const asked of [undefined, 'true', 1, null]) {
      expect(parseFromFetcher({ type: 'fetch-result', asked, ...file })).toBeUndefined();
      expect(parseFromFetcher({ type: 'page-result', id: 'j', asked, ...file })).toBeUndefined();
      expect(parseFromFetcher({ type: 'page-error', id: 'j', message: 'x', asked })).toBeUndefined();
      expect(parseFromFetcher({ type: 'fetch-failed', failure: { kind: 'too-big' }, asked })).toBeUndefined();
    }
    expect(parseFromFetcher({ type: 'page-declined' })).toBeUndefined();
  });
  it('fetches only plain https addresses', () => {
    expect(fetchableUrl('https://example.com/a.pdf')?.host).toBe('example.com');
    expect(fetchableUrl('http://example.com/a.pdf')).toBeNull();
    expect(fetchableUrl('https://user:pw@example.com/a')).toBeNull();
    expect(fetchableUrl('data:text/plain,hi')).toBeNull();
    expect(fetchableUrl('not a url')).toBeNull();
  });
  it('names what it fetched from the header, else from the address', () => {
    const u = new URL('https://example.com/docs/report%202026.pdf?x=1');
    expect(nameFor(u, null, 'application/pdf')).toBe('report 2026.pdf');
    expect(nameFor(u, 'attachment; filename="q3.csv"', 'text/csv')).toBe('q3.csv');
    expect(nameFor(u, "attachment; filename*=UTF-8''%E5%A0%B1%E5%91%8A.txt", 'text/plain')).toBe('報告.txt');
    expect(nameFor(new URL('https://img.example/abc'), null, 'image/png')).toBe('abc.png');
    expect(nameFor(new URL('https://img.example/'), null, 'image/jpeg')).toBe('img.example.jpg');
  });
  it('blocks peer connections in every page but the sandbox on the web', () => {
    for (const p of [appCsp({}), vaultCsp({}, ["'self'"]), fetchCsp({}, ["'self'"]), sandboxCsp(LIBRARY_HOSTS), sandboxCsp([])]) expect(p).toContain("webrtc 'block'");
    expect(sandboxCsp('web')).not.toContain('webrtc');
  });
  it('is the only page of the app that may reach any https address', () => {
    expect(fetchCsp({}, ["'self'"])).toContain('connect-src https:');
    expect(appCsp({})).not.toContain('https:;');
    const headers = appHeadersFile({});
    expect(headers).toContain('/fetch/*');
    expect(appCsp({}, undefined, 'https://fetch.example')).toContain("frame-src 'self' https://fetch.example");
  });
  it('lets the pages with the data, the keys and the web run only their own scripts and styles, load nothing by default, and post no form', () => {
    for (const p of [appCsp({}), vaultCsp({}, ["'self'"]), fetchCsp({}, ["'self'"])]) {
      const rules = p.split('; ');
      expect(rules).toEqual(expect.arrayContaining(["default-src 'none'", "script-src 'self'", "style-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "require-trusted-types-for 'script'"]));
      expect(p).not.toMatch(/unsafe-|(?<!:)\*|http:\/\/(?!localhost|127\.0\.0\.1|\[::1\])/);
    }
  });
  it('keeps the vault to the providers a key is for, and the app away from those', () => {
    const { keyedProviders, tavily } = serviceOrigins({});
    const reaches = (p: string) => p.split('; ').find((d) => d.startsWith('connect-src '))!.split(' ').slice(1);
    expect(reaches(vaultCsp({}, ["'self'"]))).toEqual([...keyedProviders, tavily]);
    const both = new Set(serviceOrigins({}).appProviders);
    for (const o of [...keyedProviders, tavily]) if (!both.has(o)) expect(reaches(appCsp({}))).not.toContain(o);
  });
  it('leaves out the same-origin vault and fetch page once both have their own origins', () => {
    const env = { VITE_VAULT_URL: 'https://vault.example/', VITE_FETCH_URL: 'https://fetch.example/' };
    expect(appCsp(env, 'https://vault.example', 'https://fetch.example')).toContain("frame-src 'self' https://vault.example https://fetch.example;");
    expect(appHeadersFile(env)).not.toMatch(/\/vault\/\*|\/fetch\/\*/);
    expect(Object.keys(appPagePolicies(env))).toEqual(['/index.html']);
    expect(Object.keys(appPagePolicies({}))).toEqual(['/index.html', '/vault/index.html', '/fetch/index.html']);
  });
  it('puts every header path under the base path when served from a subpath', () => {
    const headers = appHeadersFile({}, '/repo/');
    for (const path of ['/repo/*', '/repo/', '/repo/index.html', '/repo/sandbox/*', '/repo/vault/*', '/repo/fetch/*']) expect(headers.split('\n')).toContain(path);
    expect(headers).not.toMatch(/^\/(?!repo\/)/m);
  });
  it('lets the sandbox run scripts and reach only what its network allows, and submit no form', () => {
    /** The sources of a directive */
    const of = (p: string, name: string) => p.split('; ').find((d) => d.startsWith(name + ' '))?.split(' ').slice(1) ?? [];
    const FETCH = ['script-src', 'style-src', 'img-src', 'font-src', 'media-src', 'connect-src', 'frame-src'];
    const none = sandboxCsp([]);
    expect(of(none, 'connect-src')).toEqual(["'none'"]);
    expect(of(none, 'frame-src')).toEqual(["'none'"]);
    expect(of(none, 'img-src')).toEqual(['data:', 'blob:']);
    expect(none).not.toMatch(/https?:|\*/);
    const web = sandboxCsp('web');
    for (const d of FETCH) expect(of(web, d)).toContain('https:');
    expect(of(web, 'connect-src')).toEqual(['https:', 'wss:']);
    expect(web).not.toMatch(/http:|\*/);
    const listed = sandboxCsp(LIBRARY_HOSTS);
    for (const d of FETCH) expect(of(listed, d).filter((s) => s.startsWith('https:'))).toEqual(LIBRARY_HOSTS.map((h) => `https://${h}`));
    expect(of(listed, 'connect-src').filter((s) => s.startsWith('wss:'))).toEqual(LIBRARY_HOSTS.map((h) => `wss://${h}`));
    // What is not a host never widens it
    expect(sandboxCsp(['*', 'https:', 'a.example; connect-src *', '*.example.com', 'ok.example:8443'])).toBe(sandboxCsp(['ok.example:8443']));
    for (const p of [none, web, listed]) {
      expect(p).toContain("form-action 'none'");
      expect(of(p, 'worker-src')).toEqual(['blob:']);
    }
    // The page of the allowed sites is served with the web's CSP, which it narrows itself; none's reaches nothing
    expect(sandboxPageCsp('allowlist')).toBe(web);
    expect(sandboxPageCsp('none')).toBe(none);
    // the app may frame each ('self') even with the vault and fetch page elsewhere
    expect(appCsp({}, 'https://v.example', 'https://f.example')).toContain("frame-src 'self'");
  });
  it('sends each sandbox page its own CSP, once, and no DNS prefetching', () => {
    for (const base of ['/', '/repo/']) {
      const rules = appHeadersFile({}, base)
        .split('\n\n')
        .map((r) => r.split('\n').filter(Boolean))
        .filter((r) => r.length);
      // Every rule that matches a path applies, as on Cloudflare
      const headers = (path: string) => rules.filter(([p]) => (p!.endsWith('*') ? path.startsWith(p!.slice(0, -1)) : path === p)).flatMap(([, ...h]) => h.map((x) => x.trim()));
      for (const n of SANDBOX_NETWORKS)
        for (const path of [`${base}${sandboxPage(n)}`, `${base}${sandboxPage(n)}index.html`]) {
          expect(headers(path).filter((h) => h.startsWith('Content-Security-Policy:'))).toEqual([`Content-Security-Policy: ${sandboxPageCsp(n)}`]);
          expect(headers(path)).toContain('X-DNS-Prefetch-Control: off');
        }
    }
  });
  it('writes the CSP as a meta tag without what a meta CSP cannot carry', () => {
    const tag = cspMetaTag(fetchCsp({}, ["'self'"]));
    expect(tag).toMatch(/^<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
    expect(tag).not.toContain('frame-ancestors');
    expect(tag).toContain("require-trusted-types-for 'script'");
  });
});
