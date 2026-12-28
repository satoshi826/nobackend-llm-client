// @vitest-environment node
import { assert, describe, expect, it, vi } from 'vitest';
import { isRecord } from '../src/lib/parse';
// The file as the build puts it into the sandbox page's script: a plain script that declares these
import source from './net.js?raw';

type Fetch = (input: unknown, init?: RequestInit) => Promise<Response>;
type Network = { network: string; hosts: string[] };
type Again = ((url: string) => Promise<{ url: string; mime: string; data: ArrayBuffer } | null>) | null;
type Answered = (url: string, sum?: string) => void;
interface Script {
  sandboxRefuses(href: string, network: Network): string;
  explainFetch(plain: Fetch, network: Network, lead: string, again: Again, blocked?: ((url: string) => void) | null, elsewhere?: string, answered?: Answered): Fetch;
  webAnswers(): { note(a: unknown): void; marked(result: object): object };
  explainXhr(xhr: unknown, network: Network, blocked?: ((url: string) => void) | null, elsewhere?: string, answered?: Answered): new () => { open(method: string, url: string, sync?: boolean): void; send(body?: unknown): void };
}
const isScript = (v: unknown): v is Script => isRecord(v) && typeof v.sandboxRefuses === 'function' && typeof v.explainFetch === 'function' && typeof v.explainXhr === 'function' && typeof v.webAnswers === 'function';
const script: unknown = Reflect.apply(new Function(`${source}\nreturn { sandboxRefuses, explainFetch, explainXhr, webAnswers };`), undefined, []);
assert(isScript(script));
const { explainFetch, explainXhr, webAnswers } = script;

const ASK = { network: 'allowlist', hosts: ['open.example', 'nocors.example', 'down.example'] };
const failed = () => Promise.reject(new TypeError('Failed to fetch'));
/**
 * The browser as the sandbox meets it: its CSP lets only ASK's https sites through; open.example lets it read,
 * nocors.example answers but not to it, down.example does not answer
 */
const browser: Fetch = (input, init) => {
  const u = new URL(String(input));
  if (u.protocol !== 'https:' || !ASK.hosts.includes(u.host)) return failed();
  if (u.host === 'open.example') return Promise.resolve(new Response('ok'));
  if (u.host === 'nocors.example') return init?.mode === 'no-cors' ? Promise.resolve(new Response(null)) : failed();
  return failed();
};
const message = (p: Promise<unknown>) => p.then(() => 'answered', (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e)));

describe('explainFetch', () => {
  it("says, for each request of many, why it failed: the sandbox's network, the site's CORS, or no answer", async () => {
    const refused: string[] = [];
    const fetch = explainFetch(browser, ASK, 'Failed to fetch ', null, (url) => refused.push(url));
    const urls = ['https://open.example/a', 'https://other.example/b', 'http://open.example/c', 'https://nocors.example/d', 'https://down.example/e'];
    expect(await Promise.all(urls.map((u) => message(fetch(u))))).toEqual([
      'answered',
      'TypeError: Failed to fetch https://other.example/b: other.example is not among the sites the sandbox may reach (Settings → Running code): the user is asked whether to allow it, and a site allowed is reached when this runs again',
      'TypeError: Failed to fetch http://open.example/c: the sandbox reaches only https addresses',
      'TypeError: Failed to fetch https://nocors.example/d: nocors.example answered, but does not let pages and code with no origin read its answer (CORS)',
      'TypeError: Failed to fetch https://down.example/e: down.example could not be reached (no answer: the site may be down, its name may not resolve, or the device may be offline)'
    ]);
    // The addresses the sandbox refused, told ahead of the errors
    expect(refused).toEqual(['https://other.example/b', 'http://open.example/c']);
    expect(await message(explainFetch(failed, { network: 'none', hosts: [] }, 'fetch failed: ', null)('https://open.example/a'))).toBe(
      "TypeError: fetch failed: https://open.example/a: the sandbox's network is off in Settings → Running code"
    );
  });

  it('names a timeout the code set, and leaves the errors of its own mistakes as they are', async () => {
    const timedOut: Fetch = () => Promise.reject(new DOMException('signal timed out', 'TimeoutError'));
    expect(await message(explainFetch(timedOut, ASK, 'Failed to fetch ', null)('https://open.example/slow'))).toBe(
      'TimeoutError: Failed to fetch https://open.example/slow: it timed out (the signal the code gave it ended the wait)'
    );
    const mistake: Fetch = () => Promise.reject(new TypeError("Failed to execute 'fetch' on 'Window': Request with GET/HEAD method cannot have body."));
    expect(await message(explainFetch(mistake, ASK, 'Failed to fetch ', null)('https://open.example/x'))).toBe("TypeError: Failed to execute 'fetch' on 'Window': Request with GET/HEAD method cannot have body.");
  });

  it('has a GET the site refused fetched again (its answer, or why that failed), never a request of another method or one that got no answer', async () => {
    const again = vi.fn(async (url: string) => (url.endsWith('/declined') ? Promise.reject(new Error('Declined by the user.')) : url.endsWith('/kept') ? null : { url, mime: 'application/json', data: new TextEncoder().encode('[1]').buffer }));
    const fetch = explainFetch(browser, ASK, 'Failed to fetch ', again);
    const got = await fetch('https://nocors.example/data');
    expect([got.url, await got.text(), got.headers.get('content-type')]).toEqual(['https://nocors.example/data', '[1]', 'application/json']);
    expect(await message(fetch('https://nocors.example/declined'))).toBe(
      'TypeError: Failed to fetch https://nocors.example/declined: nocors.example answered, but does not let pages and code with no origin read its answer (CORS), and fetching it again through the app failed: Declined by the user.'
    );
    expect(await message(fetch('https://nocors.example/kept'))).toContain('read its answer (CORS)');
    expect(await message(fetch('https://nocors.example/post', { method: 'POST' }))).toContain('read its answer (CORS)');
    expect(await message(fetch('https://down.example/x'))).toContain('could not be reached');
    expect(again.mock.calls.map(([u]) => u)).toEqual(['https://nocors.example/data', 'https://nocors.example/declined', 'https://nocors.example/kept']);
  });

  it('says, where nothing fetches it again, what else can, for a GET the site refused only', async () => {
    const fetch = explainFetch(browser, ASK, 'Failed to fetch ', null, null, '; node can');
    expect(await message(fetch('https://nocors.example/a'))).toBe('TypeError: Failed to fetch https://nocors.example/a: nocors.example answered, but does not let pages and code with no origin read its answer (CORS); node can');
    expect(await message(fetch('https://nocors.example/b', { method: 'POST' }))).toMatch(/\(CORS\)$/);
    expect(await message(fetch('https://down.example/c'))).not.toContain('node can');
  });
});

describe('explainXhr', () => {
  it("makes a synchronous request's NetworkError say why, as far as the sandbox can tell", () => {
    class Xhr {
      url = '';
      open(_method: string, url: string) {
        this.url = url;
      }
      send() {
        if (!this.url.includes('open.example')) throw new DOMException("Failed to execute 'send' on 'XMLHttpRequest'", 'NetworkError');
      }
    }
    vi.stubGlobal('location', { href: 'https://sandbox.example/page' });
    const refused: string[] = [];
    const X = explainXhr(Xhr, ASK, (url) => refused.push(url));
    const send = (url: string) => {
      const x = new X();
      x.open('GET', url, false);
      try {
        x.send();
        return 'answered';
      } catch (e) {
        return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      }
    };
    expect(send('https://open.example/a')).toBe('answered');
    expect(send('https://other.example/b')).toContain('NetworkError: Failed to load https://other.example/b: other.example is not among the sites the sandbox may reach');
    expect(send('https://nocors.example/c')).toBe(
      'NetworkError: Failed to load https://nocors.example/c: nocors.example refused it (CORS: it does not let pages and code with no origin read its answer) or could not be reached; a synchronous request cannot tell which'
    );
    expect(refused).toEqual(['https://other.example/b']);
    // What else fetches a GET a site may have refused, where given
    const Told = explainXhr(Xhr, ASK, null, '; node can');
    const told = (method: string, url: string) => {
      const x = new Told();
      x.open(method, url, false);
      try {
        x.send();
        return '';
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    expect(told('GET', 'https://nocors.example/c')).toMatch(/cannot tell which; node can$/);
    expect(told('POST', 'https://nocors.example/c')).toMatch(/cannot tell which$/);
    expect(told('GET', 'https://other.example/b')).not.toContain('node can');
    vi.unstubAllGlobals();
  });
});

describe('webAnswers', () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  const from = (url: string, res: Response) => Object.defineProperty(res, 'url', { value: url });

  it("says a line's output comes from the web once its code got an answer, and which files hold one as it came", async () => {
    const answers = webAnswers();
    const result = { stdout: bytes('x'), changes: [{ op: 'create', id: 'n1', parent: '', name: 'a.json', data: bytes('[1, 2]') }, { op: 'write', id: 'f', data: bytes('made here') }, { op: 'remove', id: 'g' }] };
    expect(answers.marked(result)).toBe(result);
    const fetch = explainFetch(async (u) => from(String(u), new Response('[1, 2]', { status: 201, headers: { 'content-type': 'application/json' } })), ASK, '', null, null, '', (url, sum) => answers.note({ url, sum }));
    const res = await fetch('https://open.example/a.json');
    expect([res.url, res.status, res.headers.get('content-type')]).toEqual(['https://open.example/a.json', 201, 'application/json']);
    // An answer not read whole yet is one already, but no file's
    expect(answers.marked(result)).toEqual({ ...result, reachesWeb: true });
    expect(await res.json()).toEqual([1, 2]);
    expect(answers.marked(result)).toEqual({ ...result, reachesWeb: true, changes: [{ ...result.changes[0], url: 'https://open.example/a.json' }, result.changes[1], result.changes[2]] });
  });

  it('knows an answer to an XMLHttpRequest, and counts neither what no site sent nor a package Python loads itself', async () => {
    const answers = webAnswers();
    const note: Answered = (url, sum) => answers.note({ url, sum });
    const plain: Fetch = async (u) => from(String(u), new Response('own'));
    await (await explainFetch(plain, ASK, '', null, null, '', note)('blob:null/1')).text();
    await (await explainFetch(plain, ASK, '', null, null, '', note)('https://cdn.jsdelivr.net/pyodide/v1/full/numpy.whl')).text();
    const file = { op: 'create', data: bytes('a,b') };
    expect(answers.marked({ changes: [file] })).toEqual({ changes: [file] });
    class Xhr extends EventTarget {
      responseURL = '';
      response: unknown = '';
      open(_: string, url: string) {
        this.responseURL = url;
      }
      send() {
        this.response = bytes('a,b').buffer;
      }
    }
    const xhr = new (explainXhr(Xhr, ASK, null, '', note))();
    xhr.open('GET', 'https://open.example/b.csv', false);
    xhr.send();
    expect(answers.marked({ changes: [file] })).toEqual({ reachesWeb: true, changes: [{ ...file, url: 'https://open.example/b.csv' }] });
  });
});
