import { describe, expect, it } from 'vitest';
import { appCsp, fetchPagePolicy, separateOrigins, vaultCsp } from '../csp.config';
import { endpointsOf } from '../src/lib/providers/endpoints';
import { DESKTOP_DOMAIN, DESKTOP_SCHEME, VARIANTS } from './variants';

const directive = (csp: string, name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `))!.split(' ').slice(1);
const local = (sources: string[]) => sources.filter((s) => s.startsWith('http:'));

describe('the desktop build', () => {
  const env = VARIANTS.desktop;

  it('puts the key vault and the fetch page on origins of their own, on the shell scheme', () => {
    expect(separateOrigins(env)).toEqual({ vaultOrigin: `${DESKTOP_SCHEME}://vault.${DESKTOP_DOMAIN}`, fetchOrigin: `${DESKTOP_SCHEME}://fetch.${DESKTOP_DOMAIN}` });
  });

  it('offers Ollama and LM Studio without a key', () => {
    const local = endpointsOf(env).filter((e) => e.baseUrl.startsWith('http://localhost'));
    expect(local.map((e) => [e.id, e.baseUrl, e.keyOptional])).toEqual([
      ['ollama', 'http://localhost:11434/v1', true],
      ['lmstudio', 'http://localhost:1234/v1', true]
    ]);
  });

  it('lets the app and the key vault reach exactly those two servers on this computer', () => {
    const { vaultOrigin, fetchOrigin } = separateOrigins(env);
    const servers = ['http://localhost:11434', 'http://localhost:1234'];
    expect(local(directive(appCsp(env, vaultOrigin, fetchOrigin), 'connect-src'))).toEqual(servers);
    expect(local(directive(vaultCsp(env, [env.VITE_APP_ORIGIN]), 'connect-src'))).toEqual(servers);
  });

  it("lets the fetch page reach no site itself: only the shell's relay on its own origin, and Jina Reader", () => {
    expect(directive(fetchPagePolicy(env), 'connect-src')).toEqual(["'self'", 'https://r.jina.ai']);
    expect(directive(fetchPagePolicy(VARIANTS.web), 'connect-src')).toEqual(['https:']);
  });

  it('leaves the web build without them', () => {
    expect(local(directive(appCsp(VARIANTS.web), 'connect-src'))).toEqual([]);
  });
});
