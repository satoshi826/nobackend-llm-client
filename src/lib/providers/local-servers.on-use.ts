// The servers that run models on the user's own machine, as the app helps to connect to them: why one could not be
// reached, with what to do for each, and which are running at their usual addresses. Loaded with the first such
// failure or search
import type { LocalServer, ProviderError } from './types';
import { plainTransport } from './transport';
import { t } from './local-servers-messages';
import { fieldsOf } from '../parse';

/** Each with the port it listens on unless told otherwise */
const USUAL: { server: LocalServer; name: string; port: number }[] = [
  { server: 'ollama', name: 'Ollama', port: 11434 },
  { server: 'lmstudio', name: 'LM Studio', port: 1234 },
  { server: 'llamacpp', name: 'llama.cpp', port: 8080 },
  { server: 'vllm', name: 'vLLM', port: 8000 }
];

/**
 * What the browser was told of this site reaching the user's own machine (Chromium from 142, Firefox from 151 ask; the
 * permission was renamed in 145); undefined: it does not ask, or the app itself runs on this machine and needs none
 */
async function permission(): Promise<PermissionState | undefined> {
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return undefined;
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      // @ts-expect-error Not yet among TypeScript's permission names
      return (await navigator.permissions.query({ name })).state;
    } catch {
      // A browser that does not know it
    }
  }
  return undefined;
}

/** WebKit (Safari, and every browser on an iPhone) lets no https page reach http on this machine, and asks nothing */
const blockedByWebKit = (address: string) => location.protocol === 'https:' && address.startsWith('http:') && /AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);

/**
 * Why a request to a server at this address got no answer, as far as a page can tell: one that is not running and one
 * that does not allow this site look the same to it. The steps are of the server that usually has the address's port,
 * else of each. Without an address: why none was found (findServers)
 */
export async function whyUnreached(address?: string): Promise<Pick<ProviderError, 'message' | 'hint'>> {
  if (blockedByWebKit(address ?? 'http://localhost')) return { message: t('webkit'), hint: t('webkit.hint') };
  const state = await permission();
  if (state === 'denied') return { message: t('denied'), hint: t('denied.hint') };
  if (state === 'prompt') return { message: t('unanswered'), hint: t('unanswered.hint') };
  const usual = address ? USUAL.filter((s) => new URL(address).port === String(s.port)) : [];
  return { message: t(address ? 'stopped' : 'noneFound'), hint: (usual.length ? usual : USUAL).map((s) => t(`steps.${s.server}`, { origin: location.origin })).join('\n') };
}

export interface FoundServer {
  /** The server that usually has the port; it may be another one that answers as they do */
  name: string;
  address: string;
}

/** How long a port has to answer: one with nothing on it refuses at once; longer while the browser asks the user */
const WAIT_MS = 2000;
const WAIT_ASKED_MS = 60_000;

/**
 * The servers that answer at their usual ports on this machine, asked for their model list without a key (one that
 * wants a key says so, and is one too). Asked for by a press only: it may make the browser ask for permission
 */
export async function findServers(): Promise<FoundServer[]> {
  const signal = AbortSignal.timeout((await permission()) === 'prompt' ? WAIT_ASKED_MS : WAIT_MS);
  const found = await Promise.all(
    USUAL.map(async ({ name, port }) => {
      const address = `http://localhost:${port}/v1`;
      try {
        const res = await plainTransport.fetch(`${address}/models`, { signal });
        const list = res.status === 401 || (res.ok && Array.isArray(fieldsOf(await res.json()).data));
        return list ? [{ name, address }] : [];
      } catch {
        return [];
      }
    })
  );
  return found.flat();
}
