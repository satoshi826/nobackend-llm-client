// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { COMMANDS, makeShell, MemoryFs } from '../src/lib/shell';
import { curlCommand, parseCurlArgs } from './curl-command';

/** What the fake web was asked: method, address, headers and body as text */
type Asked = { method: string; url: string; headers: Record<string, string>; body: string };

/** A web of a few addresses, as the sandbox page's fetch reaches it; asked: each request it got */
function web(asked: Asked[]): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    const req = new Request(url, init);
    asked.push({ method: req.method, url, headers: Object.fromEntries(req.headers), body: req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text() });
    const u = new URL(url);
    if (u.pathname === '/slow') return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError'))));
    if (u.pathname === '/missing') return new Response('no such page\n', { status: 404, statusText: 'Not Found' });
    if (u.host === 'cors.example') throw new TypeError(`${url}: cors.example answered, but does not let pages and code with no origin read its answer (CORS)`);
    return new Response(req.method === 'HEAD' ? null : `hello from ${u.pathname}\n`, { status: 200, headers: { 'content-type': 'text/plain' } });
  };
}

async function curl(line: string, files: Record<string, string> = {}, mode: 'dry' | 'run' = 'run') {
  const asked: Asked[] = [];
  let reached = false;
  const shell = makeShell({ commands: [...COMMANDS, curlCommand({ mode, reached: () => (reached = true), fetch: web(asked) })], missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });
  const fs = new MemoryFs(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/w/${k}`, v])));
  if (!(await fs.stat('/w'))) await fs.mkdir('/w');
  const r = await shell.run(line, { fs, cwd: '/w', env: {}, signal: new AbortController().signal });
  const dec = new TextDecoder();
  const read = async (p: string) => dec.decode(await fs.read(`/w/${p}`));
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code, asked, reached, read, fs };
}

describe('curl', () => {
  it('prints an answer, saves one with -o and -O, and says what -w asks', async () => {
    const r = await curl("curl -s https://a.example/x; curl -sS -o got.txt a.example/one && curl -O https://a.example/dir/two.txt -w '%{http_code} %{content_type} %{size_download}\\n'");
    expect(r.out).toBe('hello from /x\n200 text/plain 24\n');
    expect(await r.read('got.txt')).toBe('hello from /one\n');
    expect(await r.read('two.txt')).toBe('hello from /dir/two.txt\n');
    expect(r.asked.map((a) => a.url)).toEqual(['https://a.example/x', 'https://a.example/one', 'https://a.example/dir/two.txt']);
  });

  it('sends what -d, --data-*, --json, -F and -T give, with the method and headers they set', async () => {
    const r = await curl(
      [
        "curl -s -d a=1 -d @body.txt --data-urlencode 'q=x y&z' https://a.example/form",
        'curl -s --json \'{"n":1}\' -H \'X-Key: k\' -H \'Accept:\' https://a.example/json',
        'curl -s -X PUT --data-binary @body.txt https://a.example/put',
        'curl -s -G -d q=1 -d r=2 https://a.example/search?s=0',
        'curl -s -F name=Ann -F file=@body.txt https://a.example/upload',
        'curl -s -T body.txt https://a.example/files/'
      ].join('; '),
      { 'body.txt': 'line one\nline two\n' }
    );
    const [form, json, put, get, multi, upload] = r.asked;
    expect(form).toMatchObject({ method: 'POST', body: 'a=1&line oneline two&q=x%20y%26z', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(json).toMatchObject({ method: 'POST', body: '{"n":1}', headers: { 'content-type': 'application/json', 'x-key': 'k' } });
    expect(json?.headers.accept).toBeUndefined();
    expect(put).toMatchObject({ method: 'PUT', body: 'line one\nline two\n' });
    expect(get).toMatchObject({ method: 'GET', url: 'https://a.example/search?s=0&q=1&r=2' });
    expect(multi?.method).toBe('POST');
    expect(multi?.body).toMatch(/name="file"; filename="body.txt"[\s\S]*line one\nline two/);
    expect(upload).toMatchObject({ method: 'PUT', url: 'https://a.example/files/body.txt', body: 'line one\nline two\n' });
  });

  it('shows the status and headers with -i and -I, and fails on an error status with -f', async () => {
    const r = await curl('curl -sI https://a.example/x; curl -si https://a.example/y; curl -f https://a.example/missing; echo "f=$?"; curl -s https://a.example/missing');
    expect(r.out).toBe('HTTP 200\r\ncontent-type: text/plain\r\n\r\nHTTP 200\r\ncontent-type: text/plain\r\n\r\nhello from /y\nf=22\nno such page\n');
    expect(r.err).toBe('curl: (22) The requested URL returned error: 404\n');
    expect(r.asked[0]?.method).toBe('HEAD');
  });

  it('says why a request failed, times out with -m, and refuses what it cannot send', async () => {
    const r = await curl('curl -s https://cors.example/a; echo $?; curl -m 0.05 https://a.example/slow; echo $?; curl -d @none.txt https://a.example/x; echo $?; curl ftp://a.example/f; echo $?; curl -o no/dir/f https://a.example/x; echo $?; curl --create-dirs -o made/dir/f https://a.example/x; echo $?');
    expect(r.out).toBe('7\n28\n26\n1\n23\n0\n');
    expect(r.err).toMatch(/^curl: \(7\) Failed to fetch https:\/\/cors.example\/a: cors.example answered, but does not let pages and code with no origin read its answer \(CORS\)\ncurl: \(28\) Operation timed out after \d+ milliseconds with 0 bytes received\ncurl: \(26\) Failed to open\/read local data from file\/application: none.txt: No such file or directory\ncurl: \(1\) Protocol "ftp" not supported\ncurl: \(23\) Failure writing output to destination no\/dir\/f: No such file or directory\n$/);
    expect(await r.read('made/dir/f')).toBe('hello from /x\n');
  });

  it('runs nothing in a dry job but says the line reaches the web, and words a bad option as curl does', async () => {
    const dry = await curl('curl -o x https://a.example/x', {}, 'dry');
    expect([dry.code, dry.reached, dry.asked, await dry.fs.stat('/w/x')]).toEqual([0, true, [], null]);
    const bad = await curl('curl --nope https://a.example/; echo $?; curl; echo $?');
    expect(bad.out).toBe('2\n2\n');
    expect(bad.err).toBe("curl: option --nope: is unknown\ncurl: try 'curl --help' for more information\ncurl: no URL specified\ncurl: try 'curl --help' for more information\n");
    expect(parseCurlArgs(['-fsSLo', 'out.html', '-XPOST', 'https://a.example/'])).toMatchObject({ outputs: ['out.html'], method: 'POST', urls: ['https://a.example/'] });
  });
});
