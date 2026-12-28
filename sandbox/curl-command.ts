// curl: the sandbox's command that sends a request and gives its answer, added to the shell's commands by its worker
// (shell-host.ts) beside python3 and node; the shell itself knows nothing of it. It reaches what node's fetch reaches,
// through the same fetch (sandbox/net.js, given by the sandbox page): the network set in Settings → Running code, a
// site not allowed told to the app (which asks the user after the line), the reason a request failed in its error, and
// in a build with a relay a GET the site refused fetched again through the app. It is there while models may use the
// web (Settings → Web), whatever running code says, and asks as fetch_file does (no card of its own: the network asks
// about a site not allowed); in a 'dry' job it only says that the line reaches the web, and runs nothing. It reads the files it sends and writes the files it saves through the shell's
// filesystem, so what it saves comes back as the line's changes. The browser makes the request: it follows redirects
// whatever -L says, sets some headers itself (User-Agent and Cookie among them), and lets code read only the headers a
// site exposes.
import type { Command, CommandContext } from '../src/lib/shell/types';
import { errno, resolvePath, strerror } from '../src/lib/shell/args';
import { readAll, TooBig } from '../src/lib/shell/io';
import { awakeClock, type Clock } from './clock.js';

export const CURL_USAGE = 'curl [OPTION]... URL...';

export interface CurlHost {
  mode: 'dry' | 'run';
  /** Told that the line reaches the web: in a 'dry' line, which runs again for real, that it would; in a run, once an answer came */
  reached(): void;
  /** Told what an answer gave, as printed or saved, and the address it came from */
  brought?(url: string, data: Uint8Array): void;
  /** Requests as the sandbox page's network lets them through (sandbox/net.js); none where there is no page */
  fetch?: typeof fetch;
}

/** Options that take a value, by every name they go by */
const VALUED: Record<string, string> = {
  '-o': 'output',
  '--output': 'output',
  '-X': 'request',
  '--request': 'request',
  '-H': 'header',
  '--header': 'header',
  '-d': 'data',
  '--data': 'data',
  '--data-ascii': 'data',
  '--data-raw': 'data-raw',
  '--data-binary': 'data-binary',
  '--data-urlencode': 'data-urlencode',
  '--json': 'json',
  '-F': 'form',
  '--form': 'form',
  '-T': 'upload-file',
  '--upload-file': 'upload-file',
  '-A': 'user-agent',
  '--user-agent': 'user-agent',
  '-w': 'write-out',
  '--write-out': 'write-out',
  '-m': 'max-time',
  '--max-time': 'max-time',
  '--connect-timeout': 'connect-timeout',
  '-D': 'dump-header',
  '--dump-header': 'dump-header',
  '--url': 'url',
  '--retry': 'retry'
};
/** Options that take none */
const FLAGS: Record<string, string> = {
  '-s': 'silent',
  '--silent': 'silent',
  '-S': 'show-error',
  '--show-error': 'show-error',
  '-f': 'fail',
  '--fail': 'fail',
  '--fail-with-body': 'fail-with-body',
  '-L': 'location',
  '--location': 'location',
  '-O': 'remote-name',
  '--remote-name': 'remote-name',
  '-i': 'include',
  '--include': 'include',
  '-I': 'head',
  '--head': 'head',
  '-G': 'get',
  '--get': 'get',
  '-v': 'verbose',
  '--verbose': 'verbose',
  '-k': 'insecure',
  '--insecure': 'insecure',
  '--compressed': 'compressed',
  '-N': 'no-buffer',
  '--no-buffer': 'no-buffer',
  '--no-progress-meter': 'silent',
  '--create-dirs': 'create-dirs',
  '-h': 'help',
  '--help': 'help',
  '-V': 'version',
  '--version': 'version'
};

/** A part of the body: what -d, --data-raw, --data-binary, --data-urlencode and --json gave, in order */
type DataPart = { how: 'data' | 'data-raw' | 'data-binary' | 'data-urlencode' | 'json'; value: string };

interface Options {
  urls: string[];
  outputs: string[];
  remoteNames: number;
  method?: string;
  headers: string[];
  data: DataPart[];
  form: string[];
  upload?: string;
  agent?: string;
  writeOut?: string;
  maxTime?: number;
  dumpHeader?: string;
  flags: Set<string>;
}

/** An error curl reports: its exit code and words ('curl: (code) words' on stderr) */
class CurlError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const TRY = "curl: try 'curl --help' for more information\n";

/** The options and URLs of a command line, or the words of what is wrong with it (exit 2) */
export function parseCurlArgs(args: readonly string[]): Options | { error: string } {
  const o: Options = { urls: [], outputs: [], remoteNames: 0, headers: [], data: [], form: [], flags: new Set() };
  const take = (name: string, value: string): string | undefined => {
    switch (name) {
      case 'output':
        o.outputs.push(value);
        break;
      case 'request':
        o.method = value;
        break;
      case 'header':
        o.headers.push(value);
        break;
      case 'data':
      case 'data-raw':
      case 'data-binary':
      case 'data-urlencode':
      case 'json':
        o.data.push({ how: name, value });
        break;
      case 'form':
        o.form.push(value);
        break;
      case 'upload-file':
        o.upload = value;
        break;
      case 'user-agent':
        o.agent = value;
        break;
      case 'write-out':
        o.writeOut = value;
        break;
      case 'max-time':
      case 'connect-timeout': {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0) return `expected a proper numerical parameter: ${value}`;
        if (name === 'max-time') o.maxTime = n;
        break;
      }
      case 'dump-header':
        o.dumpHeader = value;
        break;
      case 'url':
        o.urls.push(value);
        break;
      // --retry: one try is all a line makes here
    }
    return undefined;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a === '--') {
      o.urls.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const opt = eq > 0 ? a.slice(0, eq) : a;
      const valued = VALUED[opt];
      if (valued) {
        const value = eq > 0 ? a.slice(eq + 1) : args[++i];
        if (value === undefined) return { error: `option ${opt}: requires parameter` };
        const bad = take(valued, value);
        if (bad) return { error: `option ${opt}: ${bad}` };
      } else if (FLAGS[a]) o.flags.add(FLAGS[a]);
      else return { error: `option ${a}: is unknown` };
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      // Short options together (-sSL), the last of which may take the rest as its value (-XPOST, -o file)
      for (let j = 1; j < a.length; j++) {
        const opt = `-${a[j]}`;
        const valued = VALUED[opt];
        if (valued) {
          const value = j + 1 < a.length ? a.slice(j + 1) : args[++i];
          if (value === undefined) return { error: `option ${opt}: requires parameter` };
          const bad = take(valued, value);
          if (bad) return { error: `option ${opt}: ${bad}` };
          break;
        }
        const flag = FLAGS[opt];
        if (!flag) return { error: `option ${opt}: is unknown` };
        if (flag === 'remote-name') o.remoteNames++;
        else o.flags.add(flag);
      }
      continue;
    }
    o.urls.push(a);
  }
  if (o.flags.has('remote-name')) o.remoteNames++;
  return o;
}

export function curlCommand(host: CurlHost): Command {
  return {
    name: 'curl',
    summary:
      "send a request and print or save its answer, over the sandbox's network as node's fetch: -o FILE, -O, -X METHOD, -H 'Name: value', -d/--data-raw/--data-binary/--data-urlencode DATA (@FILE reads one), --json, -F name=value|@FILE, -T FILE, -i, -I, -f, -w '%{http_code}', -m SECONDS, -D FILE, -v; redirects are always followed",
    usage: CURL_USAGE,
    run: (ctx) => curl(ctx, host)
  };
}

async function curl(ctx: CommandContext, host: CurlHost): Promise<number> {
  const o = parseCurlArgs(ctx.argv.slice(1));
  if ('error' in o) return ctx.stderr.write(`curl: ${o.error}\n${TRY}`).then(() => 2);
  if (o.flags.has('help')) return ctx.stdout.write(`Usage: ${CURL_USAGE}\n`).then(() => 0);
  if (o.flags.has('version')) return ctx.stdout.write('curl 8.5.0 (the sandbox\'s, over the browser\'s fetch)\nProtocols: https\n').then(() => 0);
  if (!o.urls.length) return ctx.stderr.write(`curl: no URL specified\n${TRY}`).then(() => 2);
  if (host.mode === 'dry') {
    host.reached();
    return 0;
  }
  let code = 0;
  const outputs = [...o.outputs];
  let remote = o.remoteNames;
  for (const raw of o.urls) {
    // -o and -O name the outputs of the URLs in turn
    const output = outputs.length ? outputs.shift() : remote > 0 ? (remote--, REMOTE) : undefined;
    const clock = awakeClock();
    try {
      await transfer(ctx, host, o, raw, output, clock);
    } catch (e) {
      if (!(e instanceof CurlError)) throw e;
      if (e.message) await ctx.stderr.write(`curl: (${e.code}) ${e.message}\n`);
      code = e.code;
    } finally {
      clock.stop();
    }
  }
  return code;
}

/** What -O names: the file the URL's last part names */
const REMOTE = Symbol('remote name');

/** One URL's request, its answer written where it goes; a CurlError when it fails. clock: its time, from its start */
async function transfer(ctx: CommandContext, host: CurlHost, o: Options, raw: string, output: string | typeof REMOTE | undefined, clock: Clock): Promise<void> {
  // No scheme: https, the one the sandbox reaches (curl's own default, http, it never does)
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new CurlError(3, `URL rejected: Malformed input to a URL function: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new CurlError(1, `Protocol "${url.protocol.slice(0, -1)}" not supported`);
  if (!host.fetch) throw new CurlError(7, 'the network cannot be reached here');
  const upload = o.upload === undefined ? undefined : await readFile(ctx, o.upload);
  if (o.upload !== undefined && url.pathname.endsWith('/')) url.pathname += o.upload.split('/').pop() ?? '';
  const headers = new Headers();
  let body: BodyInit | undefined = upload ? new Blob([upload.slice()]) : undefined;
  if (o.data.length) {
    const data = await bodyOf(ctx, o.data);
    if (o.flags.has('get')) url.search += (url.search ? '&' : '') + new TextDecoder().decode(data);
    else {
      body = new Blob([data.slice()]);
      const json = o.data.every((d) => d.how === 'json');
      headers.set('Content-Type', json ? 'application/json' : 'application/x-www-form-urlencoded');
      if (json) headers.set('Accept', 'application/json');
    }
  }
  if (o.form.length) body = await formOf(ctx, o.form);
  if (o.agent !== undefined) headers.set('User-Agent', o.agent);
  for (const h of o.headers) {
    const colon = h.indexOf(':');
    const semi = h.indexOf(';');
    try {
      // "Name:" takes the header away, "Name;" sends it empty
      if (colon > 0 && !h.slice(colon + 1).trim()) headers.delete(h.slice(0, colon).trim());
      else if (colon > 0) headers.set(h.slice(0, colon).trim(), h.slice(colon + 1).trim());
      else if (semi > 0 && semi === h.length - 1) headers.set(h.slice(0, semi).trim(), '');
    } catch {
      throw new CurlError(43, `bad header: ${h}`);
    }
  }
  const head = o.flags.has('head');
  const late = new AbortController();
  if (o.maxTime !== undefined) clock.after(o.maxTime * 1000, () => late.abort());
  const signal = AbortSignal.any([ctx.signal, late.signal]);
  const method = o.method ?? (head ? 'HEAD' : o.data.length && !o.flags.has('get') ? 'POST' : o.form.length ? 'POST' : upload ? 'PUT' : 'GET');
  const verbose = o.flags.has('verbose');
  if (verbose) {
    await ctx.stderr.write(`> ${method} ${url.href}\n`);
    for (const [k, v] of headers) await ctx.stderr.write(`> ${k}: ${v}\n`);
    await ctx.stderr.write('>\n');
  }
  let received = 0;
  const timedOut = () => new CurlError(28, `Operation timed out after ${Math.round(clock.now())} milliseconds with ${received} bytes received`);
  let res: Response;
  try {
    res = await host.fetch(url.href, { method, headers, ...(body !== undefined ? { body } : {}), credentials: 'omit', signal });
  } catch (e) {
    if (ctx.signal.aborted) throw e;
    if (e instanceof DOMException && e.name === 'AbortError') throw timedOut();
    throw new CurlError(7, `Failed to fetch ${messageOf(e)}`);
  }
  host.reached();
  const status = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
  const headerBlock = `${status}\r\n${[...res.headers].map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`;
  if (verbose) await ctx.stderr.write(`< ${status}\n${[...res.headers].map(([k, v]) => `< ${k}: ${v}\n`).join('')}<\n`);
  if (o.dumpHeader !== undefined) await save(ctx, o.dumpHeader, new TextEncoder().encode(headerBlock), o);
  const failed = res.status >= 400 && (o.flags.has('fail') || o.flags.has('fail-with-body'));
  if (failed && !o.flags.has('fail-with-body')) {
    await res.body?.cancel();
    throw new CurlError(22, `The requested URL returned error: ${res.status}`);
  }
  const target = output === REMOTE ? remoteName(url) : output;
  const toStdout = target === undefined || target === '-';
  if (o.flags.has('include') || head) {
    if (toStdout) await ctx.stdout.write(headerBlock);
  }
  // The answer's bytes: as they come to stdout, whole to a file (and to brought, but what is past the size a file may have)
  const parts: Uint8Array[] = [];
  if (!head && res.body) {
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (toStdout) {
          await ctx.stdout.write(value);
          if (received <= ctx.maxBuffer) parts.push(value);
        } else if (target !== '/dev/null') {
          if (received > ctx.maxBuffer) throw new CurlError(23, `Failure writing output to destination: the answer is larger than the ${ctx.maxBuffer} bytes a command may write to a file`);
          parts.push(value);
        }
      }
    } catch (e) {
      if (e instanceof CurlError || ctx.signal.aborted) throw e;
      if (e instanceof DOMException && e.name === 'AbortError') throw timedOut();
      throw new CurlError(56, `Failure when receiving data from the peer: ${messageOf(e)}`);
    } finally {
      reader.releaseLock();
    }
  }
  const whole = joined([...(o.flags.has('include') || head ? [new TextEncoder().encode(headerBlock)] : []), ...parts]);
  host.brought?.(res.url || url.href, whole);
  if (!toStdout && target !== '/dev/null') await save(ctx, target, whole, o);
  if (o.writeOut !== undefined) await ctx.stdout.write(await writeOut(ctx, o.writeOut, { res, url, method, received, ms: clock.now() }));
  if (failed) throw new CurlError(22, `The requested URL returned error: ${res.status}`);
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const joined = (parts: readonly Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** The name -O saves under: the URL's last part, as it is */
function remoteName(url: URL): string {
  const name = url.pathname.split('/').pop() ?? '';
  if (!name) throw new CurlError(23, 'Remote file name has no length');
  return name;
}

/** Write a file the line saves (its folders made first with --create-dirs) */
async function save(ctx: CommandContext, target: string, data: Uint8Array, o: Options) {
  if (target === '-') return ctx.stdout.write(data);
  if (target === '/dev/null') return;
  const path = resolvePath(ctx.cwd, target);
  try {
    if (o.flags.has('create-dirs')) {
      const parts = path.split('/').filter(Boolean).slice(0, -1);
      for (let i = 1; i <= parts.length; i++) {
        const dir = `/${parts.slice(0, i).join('/')}`;
        if (!(await ctx.fs.stat(dir))) await ctx.fs.mkdir(dir);
      }
    }
    await ctx.fs.write(path, data);
  } catch (e) {
    if (!errno(e)) throw e;
    throw new CurlError(23, `Failure writing output to destination ${target}: ${strerror(e)}`);
  }
}

/** A file the request sends (- for standard input) */
async function readFile(ctx: CommandContext, name: string): Promise<Uint8Array> {
  try {
    if (name === '-') return await readAll(ctx.stdin, ctx.maxBuffer);
    return await ctx.fs.read(resolvePath(ctx.cwd, name));
  } catch (e) {
    if (e instanceof TooBig) throw new CurlError(26, `Failed to open/read local data from file/application: ${name} is larger than the ${ctx.maxBuffer} bytes a command may read whole`);
    if (!errno(e)) throw e;
    throw new CurlError(26, `Failed to open/read local data from file/application: ${name}: ${strerror(e)}`);
  }
}

const enc = new TextEncoder();
/** The body -d and its kin make, as curl joins them: with & between, but --json's parts run on */
async function bodyOf(ctx: CommandContext, parts: DataPart[]): Promise<Uint8Array> {
  const out: Uint8Array[] = [];
  for (const [i, p] of parts.entries()) {
    if (i && p.how !== 'json') out.push(enc.encode('&'));
    out.push(await dataOf(ctx, p));
  }
  return joined(out);
}

async function dataOf(ctx: CommandContext, p: DataPart): Promise<Uint8Array> {
  const file = p.how !== 'data-raw' && p.how !== 'data-urlencode' && p.value.startsWith('@') ? await readFile(ctx, p.value.slice(1)) : undefined;
  // -d @FILE leaves out the file's line breaks; --data-binary and --json keep them
  if (file) return p.how === 'data' ? file.filter((b) => b !== 10 && b !== 13) : file;
  if (p.how !== 'data-urlencode') return enc.encode(p.value);
  // name=content, =content, content, name@file, @file: the content encoded, the name as it is
  const at = /^([^=@]*)@(.*)$/s.exec(p.value);
  if (at) {
    const text = new TextDecoder().decode(await readFile(ctx, at[2] ?? ''));
    return enc.encode(`${at[1] ? `${at[1]}=` : ''}${encodeURIComponent(text)}`);
  }
  const eq = p.value.indexOf('=');
  if (eq < 0) return enc.encode(encodeURIComponent(p.value));
  return enc.encode(`${eq ? `${p.value.slice(0, eq)}=` : ''}${encodeURIComponent(p.value.slice(eq + 1))}`);
}

/** -F's fields: name=value, name=@FILE (the file, by its name), name=<FILE (its text as the value) */
async function formOf(ctx: CommandContext, fields: string[]): Promise<FormData> {
  const form = new FormData();
  for (const f of fields) {
    const eq = f.indexOf('=');
    if (eq <= 0) throw new CurlError(26, `Illegally formatted input field: ${f}`);
    const name = f.slice(0, eq);
    const value = f.slice(eq + 1);
    if (value.startsWith('@')) {
      const [path = '', ...params] = value.slice(1).split(';');
      const type = params.find((x) => x.startsWith('type='))?.slice(5);
      form.append(name, new Blob([(await readFile(ctx, path)).slice()], type ? { type } : {}), path.split('/').pop());
    } else if (value.startsWith('<')) form.append(name, new TextDecoder().decode(await readFile(ctx, value.slice(1))));
    else form.append(name, value);
  }
  return form;
}

/** -w's text: its %{variables} and backslash escapes */
async function writeOut(ctx: CommandContext, format: string, r: { res: Response; url: URL; method: string; received: number; ms: number }): Promise<string> {
  const vars: Record<string, string> = {
    http_code: String(r.res.status).padStart(3, '0'),
    response_code: String(r.res.status),
    url_effective: r.res.url || r.url.href,
    url: r.url.href,
    content_type: r.res.headers.get('content-type') ?? '',
    size_download: String(r.received),
    time_total: (r.ms / 1000).toFixed(6),
    method: r.method,
    num_redirects: String(r.res.redirected ? 1 : 0),
    exitcode: '0',
    errormsg: ''
  };
  let out = '';
  for (let i = 0; i < format.length; i++) {
    const c = format[i];
    const n = format[i + 1];
    if (c === '\\' && n !== undefined && 'nrt\\'.includes(n)) {
      out += n === 'n' ? '\n' : n === 'r' ? '\r' : n === 't' ? '\t' : '\\';
      i++;
    } else if (c === '%' && n === '%') {
      out += '%';
      i++;
    } else if (c === '%' && n === '{') {
      const end = format.indexOf('}', i);
      if (end < 0) {
        out += c;
        continue;
      }
      const name = format.slice(i + 2, end);
      const v = vars[name];
      if (v === undefined) await ctx.stderr.write(`curl: unknown --write-out variable: '${name}'\n`);
      out += v ?? '';
      i = end;
    } else out += c;
  }
  return out;
}
