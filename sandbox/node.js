// Runs JavaScript as Node would run it, as far as a browser worker can: CommonJS and ES modules, process, console, Buffer
// and fs/path/util/url/module over files held in memory, and assert and node:test (sandbox/node-test.js's nodeTestKit,
// which the worker's script holds too). The build puts this file into the sandbox page's script (vite.config.ts); the
// page gives its source to a worker of its own for each run of the shell's node (sandbox/node-command.ts), so it must
// keep to one function and use only what a worker has. It must not contain a closing script tag. It changes no global
// but the one ES modules reach it by (Symbol.for('nodeScript')): what a script sees as process, console, Buffer, the
// timers, fetch and FileReader are given to each CommonJS module, as Node gives require and module, and declared on the first line
// of each ES module.
//   nodeScript(job, host): job is { main, code or tests, args, cwd, env, stdin, files, dirs, network }:
//     main: the script's absolute path ('/skills/x/scripts/fill.js'), or code: the code itself, run as `node -e` runs
//     it (named [eval]), or tests: the paths of test files, run one after the other as `node --test` runs them, each
//     with modules of its own, their tests reported together; args: its arguments (strings); cwd: the directory
//     relative paths start from; env: process.env; stdin: its standard input (a Uint8Array, read by fs.readFileSync(0)
//     or '/dev/stdin'); files: { absolute path: text or Uint8Array }, the files it starts with, and dirs, the folders
//     (their parents and cwd's are there too); network: what the sandbox page's CSP lets it reach, { network: 'web' |
//     'allowlist' | 'none', hosts } (the page puts it in; hosts: the allowed sites): its fetch and its imports of https
//     addresses are refused at once, saying why, where the CSP would refuse them (sandboxRefuses, sandbox/net.js, which
//     the worker's script holds too), and a site not allowed is told to host.blocked(url).
//   host: host.compile(code) runs a classic script and returns the name its stack frames carry (a blob: URL in the
//   worker); host.module(code) returns a URL that an import loads JavaScript code from, and host.load(url) imports it;
//   host.blocked(url) is told of an address refused because its site is not among the allowed ones; host.out(stream,
//   text) of each write to stdout or stderr as it is made (what the run printed is kept, should it be stopped);
//   host.libraryFile(spec) is the file of a library the sandbox carries that a bare specifier names, or null
//   (sandbox/libraries.js), host.libraryNames those libraries' names, and host.libraries(files) resolves to those files
//   and all they import, { files: { file: text }, failed: { file: why it could not be fetched } }: before a run
//   starts, the files its modules import are loaded, and its imports of them get them, as Node's of a package installed.
//   Resolves to { code, stdout, stderr, stdoutChars, stderrChars, written, removed, dirs }: the exit code, what it
//   printed (past OUT_MAX, its first and its last OUT_MAX / 2 characters; the *Chars say how much there was),
//   { absolute path: text or Uint8Array } of every file it wrote that still exists, the paths of the files it was given
//   that are gone, and every folder at its end. It ends as Node does: on process.exit, on an error nothing caught, or
//   once no timer, request, blob read or test is left (a run that declared tests then prints their summary, exit code 1 when one
//   failed).
function nodeScript(job, host) {
  'use strict';
  const OUT_MAX = 1_000_000;
  const WRITE_MAX = 50 * 1024 * 1024;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const plainTimeout = setTimeout;
  let cwd = job.cwd;
  /** Code given inline, as `node -e` names it: a module of no file (require and import start in cwd) */
  const EVAL = '[eval]';
  const main = typeof job.code === 'string' ? EVAL : job.tests ? job.tests[0] : job.main;

  // ---- path (POSIX) ----
  const join2 = (parts, abs) => {
    const out = [];
    for (const s of parts.split('/')) {
      if (!s || s === '.') continue;
      if (s !== '..') out.push(s);
      else if (out.length && out[out.length - 1] !== '..') out.pop();
      else if (!abs) out.push('..');
    }
    return out.join('/');
  };
  const path = {
    sep: '/',
    delimiter: ':',
    isAbsolute: (p) => String(p).startsWith('/'),
    normalize(p) {
      p = String(p);
      const abs = p.startsWith('/');
      const r = join2(p, abs);
      return (abs ? '/' : '') + (r || (abs ? '' : '.')) + (r && p.endsWith('/') ? '/' : '');
    },
    join: (...ps) => path.normalize(ps.map(String).filter((x) => x).join('/') || '.'),
    resolve(...ps) {
      let r = '';
      for (let i = ps.length - 1; i >= 0 && !r.startsWith('/'); i--) if (ps[i]) r = String(ps[i]) + (r ? '/' + r : '');
      if (!r.startsWith('/')) r = cwd + '/' + r;
      return '/' + join2(r, true);
    },
    dirname(p) {
      p = String(p);
      const s = p.replace(/\/+$/, '');
      if (!s) return p.startsWith('/') ? '/' : '.';
      const i = s.lastIndexOf('/');
      return i < 0 ? '.' : i === 0 ? '/' : s.slice(0, i);
    },
    basename(p, ext) {
      const s = String(p).replace(/\/+$/, '');
      let b = s.slice(s.lastIndexOf('/') + 1);
      if (ext && b.endsWith(ext) && b !== ext) b = b.slice(0, -ext.length);
      return b;
    },
    extname(p) {
      const b = path.basename(p);
      const i = b.lastIndexOf('.');
      return i <= 0 ? '' : b.slice(i);
    },
    relative(from, to) {
      const a = path.resolve(from).split('/').filter(Boolean);
      const b = path.resolve(to).split('/').filter(Boolean);
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
    },
    parse(p) {
      p = String(p);
      const base = path.basename(p);
      const ext = path.extname(p);
      return { root: p.startsWith('/') ? '/' : '', dir: p.includes('/') ? path.dirname(p) : '', base, ext, name: ext ? base.slice(0, -ext.length) : base };
    },
    format(o) {
      const dir = o.dir || o.root || '';
      const base = o.base || (o.name || '') + (o.ext || '');
      return !dir ? base : dir.endsWith('/') ? dir + base : dir + '/' + base;
    },
    toNamespacedPath: (p) => p
  };
  path.posix = path;

  // ---- what it prints ----
  /** Each module's blob: URL, and its path: errors name the file and line of the script */
  const urls = new Map();
  // Frames of the worker, and those below the script's outermost one (this file running it), are left out
  const here = typeof location === 'object' ? String(location.href) : null;
  function stackOf(e) {
    let s = String((e && e.stack) || e);
    if (e instanceof Error && !s.includes(e.message)) s = `${e.name}: ${e.message}\n${s}`;
    if (coded.has(e)) s = s.replace(`${e.name}: `, `${e.name} [${e.code}]: `);
    for (const [url, name] of urls) s = s.split(url).join(name);
    const lines = s.split('\n').filter((l) => !here || !l.includes(here));
    const ours = (l) => [...urls.values()].some((name) => l.includes(name));
    while (lines.length > 1 && /^\s*at |@/.test(lines[lines.length - 1]) && !ours(lines[lines.length - 1])) lines.pop();
    return lines.join('\n');
  }
  const out = { stdout: '', stderr: '', stdoutChars: 0, stderrChars: 0 };
  /** What came after the start, its end kept (cut back now and then, not on every print) */
  const ends = { stdout: '', stderr: '' };
  const print = (kind, s) => {
    s = typeof s === 'string' ? s : ArrayBuffer.isView(s) ? dec.decode(s) : String(s);
    const kept = s.slice(0, OUT_MAX / 2 - out[kind].length);
    out[kind] += kept;
    out[kind + 'Chars'] += s.length;
    if (kept.length < s.length) ends[kind] += s.slice(kept.length);
    if (ends[kind].length > OUT_MAX) ends[kind] = ends[kind].slice(-OUT_MAX / 2);
    host.out?.(kind, s);
  };
  const printed = () => ({ ...out, stdout: out.stdout + ends.stdout.slice(-OUT_MAX / 2), stderr: out.stderr + ends.stderr.slice(-OUT_MAX / 2) });
  /** A value as Node's console shows it (shortened: no colours, nested objects two levels deep) */
  function inspect(v, depth = 2, seen = []) {
    if (typeof v === 'string') return seen.length ? `'${v.replace(/'/g, "\\'")}'` : v;
    if (typeof v === 'bigint') return v + 'n';
    if (typeof v === 'function') return `[Function: ${v.name || '(anonymous)'}]`;
    if (typeof v === 'symbol') return v.toString();
    if (v === null || typeof v !== 'object') return String(v);
    if (v instanceof Error) return stackOf(v);
    if (v instanceof Date) return isNaN(v) ? 'Invalid Date' : v.toISOString();
    if (v instanceof RegExp) return String(v);
    if (seen.includes(v)) return '[Circular]';
    const inner = (x) => inspect(x, depth - 1, [...seen, v]);
    const wrap = (items, open, close) => (items.length ? `${open} ${items.join(', ')} ${close}` : open + close);
    if (Array.isArray(v)) return depth < 0 ? '[Array]' : wrap(v.map(inner), '[', ']');
    if (v instanceof Buffer) return `<Buffer ${Array.from(v.subarray(0, 50), (b) => b.toString(16).padStart(2, '0')).join(' ')}${v.length > 50 ? ` ... ${v.length - 50} more byte${v.length > 51 ? 's' : ''}` : ''}>`;
    if (ArrayBuffer.isView(v)) return `${v.constructor.name}(${v.length}) [${Array.prototype.slice.call(v, 0, 50).join(', ')}${v.length > 50 ? ', ...' : ''}]`;
    if (v instanceof Map) return depth < 0 ? '[Map]' : wrap([...v].map(([k, x]) => `${inner(k)} => ${inner(x)}`), `Map(${v.size}) {`, '}');
    if (v instanceof Set) return depth < 0 ? '[Set]' : wrap([...v].map(inner), `Set(${v.size}) {`, '}');
    if (depth < 0) return '[Object]';
    const key = (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : `'${k}'`);
    return wrap(Object.keys(v).map((k) => `${key(k)}: ${inner(v[k])}`), '{', '}');
  }
  /** util.format: printf-like %s %d %i %f %j %o %O, then the rest of the values */
  function format(...args) {
    let first = args.length && typeof args[0] === 'string' ? args.shift() : '';
    if (first) {
      first = first.replace(/%([sdifjoO%])/g, (m, c) => {
        if (c === '%') return '%';
        if (!args.length) return m;
        const a = args.shift();
        if (c === 's') return typeof a === 'string' ? a : inspect(a, 1);
        if (c === 'd' || c === 'i') return String(c === 'i' ? parseInt(a) : Number(a));
        if (c === 'f') return String(parseFloat(a));
        if (c === 'j') return JSON.stringify(a);
        return inspect(a, 4);
      });
    }
    return [...(first || !args.length ? [first] : []), ...args.map((a) => inspect(a))].join(' ');
  }
  const timersOf = new Map();
  const console = {
    log: (...a) => print('stdout', format(...a) + '\n'),
    error: (...a) => print('stderr', format(...a) + '\n'),
    dir: (v) => print('stdout', inspect(v) + '\n'),
    table: (v) => print('stdout', inspect(v) + '\n'),
    trace: (...a) => print('stderr', 'Trace: ' + format(...a) + '\n'),
    assert: (ok, ...a) => ok || print('stderr', 'Assertion failed' + (a.length ? ': ' + format(...a) : '') + '\n'),
    time: (label = 'default') => timersOf.set(label, performance.now()),
    timeEnd: (label = 'default') => print('stdout', `${label}: ${(performance.now() - (timersOf.get(label) ?? performance.now())).toFixed(3)}ms\n`)
  };
  console.info = console.debug = console.log;
  console.warn = console.error;

  // ---- Buffer: Node's, a Uint8Array that reads and writes itself in Node's encodings and number layouts ----
  /** Node's own errors carry a code, which it prints after their name ('RangeError [ERR_OUT_OF_RANGE]: …') */
  const coded = new WeakSet();
  const nodeError = (Type, code, message) => {
    const e = new Type(message);
    e.code = code;
    coded.add(e);
    return e;
  };
  /** A value as Node's argument errors name it after "Received" */
  const received = (v) =>
    v === null || v === undefined
      ? String(v)
      : typeof v === 'string'
        ? `type string ('${v.length > 28 ? v.slice(0, 25) + '...' : v}')`
        : typeof v === 'object' || typeof v === 'function'
          ? `an instance of ${(v.constructor && v.constructor.name) || 'Object'}`
          : `type ${typeof v} (${String(v)})`;
  const argType = (name, want, v) => nodeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be ${want}. Received ${received(v)}`);
  const outOfRange = (name, want, v) => nodeError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${want}. Received ${v}`);
  /** An integer argument between min and max, checked as Node checks it */
  function range(name, v, min, max) {
    if (typeof v !== 'number') throw argType(name, 'of type number', v);
    if (!Number.isInteger(v)) throw outOfRange(name, 'an integer', v);
    if (v < min || v > max) throw outOfRange(name, `>= ${min} and <= ${max}`, v);
    return v;
  }
  const kMaxLength = 2 ** 32;
  const kStringMaxLength = 2 ** 29 - 24;
  const ENCODINGS = new Map(Object.entries({ utf8: 'utf8', 'utf-8': 'utf8', hex: 'hex', base64: 'base64', base64url: 'base64url', latin1: 'latin1', binary: 'latin1', ascii: 'ascii', utf16le: 'utf16le', 'utf-16le': 'utf16le', ucs2: 'utf16le', 'ucs-2': 'utf16le' }));
  /** An encoding's own name (utf8 when none is given); one Node does not know throws as Node's does */
  function encodingName(e) {
    if (e === undefined || e === null) return 'utf8';
    const name = ENCODINGS.get(String(e).toLowerCase());
    if (!name) throw nodeError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${e}`);
    return name;
  }
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_VALUES = new Map([...[...B64].map((c, i) => [c, i]), ['-', 62], ['_', 63]]);
  /** Bytes as one character each, in pieces (a long argument list would overflow the stack) */
  const binary = (b) => {
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return s;
  };
  /** A string's bytes in an encoding, as Node reads it: base64 skips what is not base64 (either alphabet), hex stops at the first pair that is not hex */
  function encode(s, e) {
    switch (e) {
      case 'utf8':
        return enc.encode(s);
      case 'hex': {
        const out = new Uint8Array(s.length >>> 1);
        let n = 0;
        while (n < out.length && /^[0-9a-fA-F]{2}$/.test(s.substr(n * 2, 2))) {
          out[n] = parseInt(s.substr(n * 2, 2), 16);
          n++;
        }
        return out.subarray(0, n);
      }
      case 'base64':
      case 'base64url': {
        const out = new Uint8Array(Math.ceil((s.length * 3) / 4));
        let n = 0;
        let bits = 0;
        let held = 0;
        for (const c of s) {
          if (c === '=') break;
          const v = B64_VALUES.get(c);
          if (v === undefined) continue;
          bits = (bits << 6) | v;
          held += 6;
          if (held >= 8) {
            held -= 8;
            out[n++] = (bits >> held) & 255;
          }
        }
        return out.subarray(0, n);
      }
      case 'utf16le': {
        const out = new Uint8Array(s.length * 2);
        for (let i = 0; i < s.length; i++) {
          out[i * 2] = s.charCodeAt(i) & 255;
          out[i * 2 + 1] = s.charCodeAt(i) >> 8;
        }
        return out;
      }
      default:
        return Uint8Array.from(s, (c) => c.charCodeAt(0));
    }
  }
  function decode(b, e) {
    switch (e) {
      case 'utf8':
        return dec.decode(b);
      case 'hex':
        return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      case 'base64':
        return btoa(binary(b));
      case 'base64url':
        return btoa(binary(b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      case 'utf16le': {
        let s = '';
        for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b[i] | (b[i + 1] << 8));
        return s;
      }
      case 'ascii':
        return binary(b.map((x) => x & 127));
      default:
        return binary(b);
    }
  }
  const compareBytes = (a, b) => {
    for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
  };
  const isBytes = (v) => v instanceof Uint8Array;
  /** Where indexOf, lastIndexOf and includes find a value (a number, a string in an encoding, bytes), or -1 */
  function search(buf, v, off, e, last) {
    if (typeof off === 'string') {
      e = off;
      off = undefined;
    }
    const n = buf.length;
    let from = off === undefined || off === null || Number.isNaN(Number(off)) ? (last ? n : 0) : Math.trunc(Number(off));
    if (from < 0) from += n;
    const needle = typeof v === 'number' ? [v & 255] : typeof v === 'string' ? encode(v, encodingName(e)) : isBytes(v) ? v : null;
    if (!needle) throw argType('value', 'one of type number or string or an instance of Buffer or Uint8Array', v);
    const m = needle.length;
    const at = (i) => {
      for (let j = 0; j < m; j++) if (buf[i + j] !== needle[j]) return false;
      return true;
    };
    if (last) {
      for (let i = Math.min(from, n - m); i >= 0; i--) if (at(i)) return i;
    } else for (let i = Math.max(from, 0); i + m <= n; i++) if (at(i)) return i;
    return -1;
  }
  function swap(b, size) {
    if (b.length % size) throw nodeError(RangeError, 'ERR_INVALID_BUFFER_SIZE', `Buffer size must be a multiple of ${size * 8}-bits`);
    for (let i = 0; i < b.length; i += size) b.subarray(i, i + size).reverse();
    return b;
  }
  /** A size Buffer.alloc takes: a number up to kMaxLength, its fraction dropped */
  function sizeArg(name, v) {
    if (typeof v !== 'number') throw argType(name, 'of type number', v);
    if (!(v >= 0 && v <= kMaxLength)) throw outOfRange(name, `>= 0 and <= ${kMaxLength}`, v);
    return Math.trunc(v);
  }
  class Buffer extends Uint8Array {
    // new Buffer(string, encoding), which Node still takes, is Buffer.from; with a length, or a buffer, an offset and a
    // length (what subarray and map make one with), a Uint8Array's
    constructor(a, b, c) {
      if (typeof a === 'string') super(encode(a, encodingName(b)));
      else super(a, b, c);
    }
    static from(v, e, length) {
      if (typeof v === 'string') {
        const u = encode(v, encodingName(e));
        return new Buffer(u.buffer, u.byteOffset, u.length);
      }
      // Over the same memory, as Node's
      if (v instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && v instanceof SharedArrayBuffer)) {
        const at = e === undefined ? 0 : Math.trunc(Number(e)) || 0;
        if (at > v.byteLength) throw nodeError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', '"offset" is outside of buffer bounds');
        const n = length === undefined ? v.byteLength - at : Math.trunc(Number(length)) || 0;
        if (at + n > v.byteLength) throw nodeError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', '"length" is outside of buffer bounds');
        return new Buffer(v, at, n);
      }
      // A copy, each value of another typed array or an array taken as a byte
      if (ArrayBuffer.isView(v) || Array.isArray(v)) {
        const b = new Buffer(v.length || 0);
        b.set(v);
        return b;
      }
      if (v && typeof v === 'object') {
        if (v.type === 'Buffer' && Array.isArray(v.data)) return Buffer.from(v.data);
        const prim = typeof v[Symbol.toPrimitive] === 'function' ? v[Symbol.toPrimitive]('string') : v.valueOf();
        if (prim !== v && (typeof prim === 'string' || (prim && typeof prim === 'object'))) return Buffer.from(prim, e, length);
        if (typeof v.length === 'number') return Buffer.from(Array.from(v));
      }
      throw nodeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. Received ${received(v)}`);
    }
    static of(...items) {
      return Buffer.from(items);
    }
    static alloc(size, fill, e) {
      const b = new Buffer(sizeArg('size', size));
      return fill === undefined || fill === 0 ? b : b.fill(fill, e);
    }
    static allocUnsafe(size) {
      return new Buffer(sizeArg('size', size));
    }
    static allocUnsafeSlow(size) {
      return new Buffer(sizeArg('size', size));
    }
    static concat(list, total) {
      if (!Array.isArray(list)) throw argType('list', 'an instance of Array', list);
      list.forEach((x, i) => {
        if (!isBytes(x)) throw argType(`list[${i}]`, 'an instance of Buffer or Uint8Array', x);
      });
      const n = total === undefined ? list.reduce((s, x) => s + x.length, 0) : sizeArg('length', total);
      const out = new Buffer(n);
      let at = 0;
      for (const x of list) {
        if (at >= n) break;
        out.set(x.subarray(0, n - at), at);
        at += Math.min(x.length, n - at);
      }
      return out;
    }
    static isBuffer(v) {
      return v instanceof Buffer;
    }
    static isEncoding(e) {
      return typeof e === 'string' && ENCODINGS.has(e.toLowerCase());
    }
    static byteLength(v, e) {
      if (typeof v === 'string') return encode(v, ENCODINGS.get(String(e).toLowerCase()) || 'utf8').length;
      if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && v instanceof SharedArrayBuffer)) return v.byteLength;
      throw argType('string', 'of type string or an instance of Buffer or ArrayBuffer', v);
    }
    static compare(a, b) {
      if (!isBytes(a)) throw argType('buf1', 'an instance of Buffer or Uint8Array', a);
      if (!isBytes(b)) throw argType('buf2', 'an instance of Buffer or Uint8Array', b);
      return compareBytes(a, b);
    }
    toString(e, start, end) {
      const n = this.length;
      const from = start === undefined ? 0 : Math.max(0, Math.min(n, Math.trunc(Number(start)) || 0));
      const to = end === undefined ? n : Math.max(from, Math.min(n, Math.trunc(Number(end)) || 0));
      return decode(this.subarray(from, to), encodingName(e));
    }
    toLocaleString(e, start, end) {
      return this.toString(e, start, end);
    }
    toJSON() {
      return { type: 'Buffer', data: Array.from(this) };
    }
    equals(other) {
      if (!isBytes(other)) throw argType('otherBuffer', 'an instance of Buffer or Uint8Array', other);
      return compareBytes(this, other) === 0;
    }
    compare(target, targetStart = 0, targetEnd = target && target.length, sourceStart = 0, sourceEnd = this.length) {
      if (!isBytes(target)) throw argType('target', 'an instance of Buffer or Uint8Array', target);
      return compareBytes(this.subarray(sourceStart, sourceEnd), target.subarray(targetStart, targetEnd));
    }
    /** As subarray: over the same memory, as Node's slice (a Uint8Array's slice copies) */
    slice(start, end) {
      return this.subarray(start, end);
    }
    indexOf(v, off, e) {
      return search(this, v, off, e, false);
    }
    lastIndexOf(v, off, e) {
      return search(this, v, off, e, true);
    }
    includes(v, off, e) {
      return search(this, v, off, e, false) !== -1;
    }
    fill(v, off, end, e) {
      if (typeof off === 'string') {
        e = off;
        off = undefined;
        end = undefined;
      } else if (typeof end === 'string') {
        e = end;
        end = undefined;
      }
      const from = off === undefined ? 0 : range('offset', off, 0, this.length);
      const to = end === undefined ? this.length : range('end', end, 0, this.length);
      const bytes = typeof v === 'string' ? encode(v, encodingName(e)) : isBytes(v) ? v : null;
      if (!bytes || !bytes.length) return super.fill(bytes ? 0 : Number(v) & 255, from, to);
      for (let i = from, j = 0; i < to; i++, j = (j + 1) % bytes.length) this[i] = bytes[j];
      return this;
    }
    /** Writes as much of the string as fits, whole characters only (as Node), and gives how many bytes it wrote */
    write(s, off, length, e) {
      if (typeof s !== 'string') throw argType('string', 'of type string', s);
      if (typeof off === 'string') {
        e = off;
        off = undefined;
        length = undefined;
      } else if (typeof length === 'string') {
        e = length;
        length = undefined;
      }
      const from = off === undefined ? 0 : range('offset', off, 0, this.length);
      const room = Math.min(this.length - from, length === undefined ? Infinity : range('length', length, 0, this.length));
      const name = encodingName(e);
      let bytes = encode(s, name);
      if (bytes.length > room) {
        let cut = room;
        if (name === 'utf8') while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) cut--;
        if (name === 'utf16le') cut -= cut % 2;
        bytes = bytes.subarray(0, cut);
      }
      this.set(bytes, from);
      return bytes.length;
    }
    copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
      if (!isBytes(target)) throw argType('target', 'an instance of Buffer or Uint8Array', target);
      const to = range('targetStart', targetStart, 0, Infinity);
      const from = range('sourceStart', sourceStart, 0, this.length);
      const end = Math.min(range('sourceEnd', sourceEnd, 0, Infinity), this.length);
      if (to >= target.length || from >= end) return 0;
      const part = this.subarray(from, Math.min(end, from + target.length - to));
      target.set(part, to);
      return part.length;
    }
    swap16() {
      return swap(this, 2);
    }
    swap32() {
      return swap(this, 4);
    }
    swap64() {
      return swap(this, 8);
    }
  }
  Buffer.poolSize = 8192;
  // readUInt8 … writeDoubleBE, readBigInt64LE …: through a DataView, the offset and the value checked as Node checks
  // them; each UInt name has its Uint alias, as in Node
  const at = (b, offset, size) => {
    if (typeof offset === 'number' && Number.isInteger(offset) && b.length < size) throw nodeError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', 'Attempt to access memory outside buffer bounds');
    return range('offset', offset, 0, b.length - size);
  };
  const valueIn = (v, min, max) => {
    if (min === undefined) return Number(v);
    if (typeof min === 'bigint') {
      if (typeof v !== 'bigint') throw argType('value', 'of type bigint', v);
      if (v < min || v > max) throw outOfRange('value', `>= ${min}n and <= ${max}n`, v + 'n');
      return v;
    }
    v = +v;
    if (!(v >= min && v <= max)) throw outOfRange('value', `>= ${min} and <= ${max}`, v);
    return v;
  };
  const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const NUMBERS = [
    ['UInt8', 1, 'Uint8', 0, 255],
    ['Int8', 1, 'Int8', -128, 127],
    ['UInt16', 2, 'Uint16', 0, 0xffff],
    ['Int16', 2, 'Int16', -0x8000, 0x7fff],
    ['UInt32', 4, 'Uint32', 0, 0xffffffff],
    ['Int32', 4, 'Int32', -0x80000000, 0x7fffffff],
    ['Float', 4, 'Float32'],
    ['Double', 8, 'Float64'],
    ['BigUInt64', 8, 'BigUint64', 0n, 2n ** 64n - 1n],
    ['BigInt64', 8, 'BigInt64', -(2n ** 63n), 2n ** 63n - 1n]
  ];
  const aliases = (name) => (name.includes('UInt') ? [name, name.replace('UInt', 'Uint')] : [name]);
  for (const [name, size, type, min, max] of NUMBERS)
    for (const end of size === 1 ? [''] : ['LE', 'BE']) {
      const little = end === 'LE';
      const read = function (offset = 0) {
        return view(this)['get' + type](at(this, offset, size), little);
      };
      const write = function (value, offset = 0) {
        const i = at(this, offset, size);
        view(this)['set' + type](i, valueIn(value, min, max), little);
        return i + size;
      };
      for (const n of aliases(name)) {
        Buffer.prototype['read' + n + end] = read;
        Buffer.prototype['write' + n + end] = write;
      }
    }
  // readUIntLE(offset, byteLength) and the like: integers of 1 to 6 bytes
  for (const signed of [false, true])
    for (const little of [true, false]) {
      const name = (signed ? 'Int' : 'UInt') + (little ? 'LE' : 'BE');
      const index = (i, n) => (little ? i : n - 1 - i);
      const read = function (offset, byteLength) {
        const n = range('byteLength', byteLength, 1, 6);
        const i0 = at(this, offset, n);
        let v = 0;
        for (let i = 0; i < n; i++) v += this[i0 + index(i, n)] * 2 ** (8 * i);
        return signed && v >= 2 ** (8 * n - 1) ? v - 2 ** (8 * n) : v;
      };
      const write = function (value, offset, byteLength) {
        const n = range('byteLength', byteLength, 1, 6);
        const i0 = at(this, offset, n);
        const top = 2 ** (8 * n);
        let v = valueIn(value, signed ? -top / 2 : 0, signed ? top / 2 - 1 : top - 1);
        if (v < 0) v += top;
        for (let i = 0; i < n; i++) {
          this[i0 + index(i, n)] = v % 256;
          v = Math.floor(v / 256);
        }
        return i0 + n;
      };
      for (const n of aliases(name)) {
        Buffer.prototype['read' + n] = read;
        Buffer.prototype['write' + n] = write;
      }
    }
  const bufferModule = { Buffer, constants: { MAX_LENGTH: kMaxLength, MAX_STRING_LENGTH: kStringMaxLength }, kMaxLength, kStringMaxLength, atob, btoa, ...(typeof Blob === 'function' ? { Blob } : {}) };

  // ---- files ----
  const files = new Map(Object.entries(job.files));
  const dirs = new Set(['/']);
  const addDirs = (p) => {
    for (let d = path.dirname(p); !dirs.has(d); d = path.dirname(d)) dirs.add(d);
  };
  for (const p of files.keys()) addDirs(p);
  for (const d of [...(job.dirs || []), cwd]) {
    dirs.add(d);
    addDirs(d);
  }
  const written = new Set();
  let writtenBytes = 0;
  const MESSAGES = {
    ENOENT: 'no such file or directory',
    EISDIR: 'illegal operation on a directory',
    ENOTDIR: 'not a directory',
    EEXIST: 'file already exists',
    ENOSPC: 'no space left on device',
    ENOTEMPTY: 'directory not empty'
  };
  const fail = (code, syscall, p) => {
    const e = new Error(`${code}: ${MESSAGES[code]}, ${syscall} '${p}'`);
    Object.assign(e, { code, syscall, path: p });
    throw e;
  };
  const abs = (p) => path.resolve(p instanceof URL ? decodeURIComponent(p.pathname) : String(p));
  const encodingOf = (o) => (typeof o === 'string' ? o : (o && o.encoding) || null);
  const utf8 = (e) => /^utf-?8$/i.test(e);
  /** A file's bytes as readFileSync gives them: a Buffer of its own (changing it changes no file) */
  const bytesOf = (v) => Buffer.from(v);
  /** Data given to a write, kept as text or bytes (a plain Uint8Array, as the run gives them back) */
  const dataOf = (data, e) => {
    if (typeof data === 'string') {
      if (!e || utf8(e)) return data;
      const b = Buffer.from(data, e);
      return new Uint8Array(b.buffer, b.byteOffset, b.length);
    }
    if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    return String(data);
  };
  const sizeOf = (v) => (typeof v === 'string' ? enc.encode(v).length : v.length);
  function put(a, v, syscall) {
    if (dirs.has(a)) fail('EISDIR', syscall, a);
    if (!dirs.has(path.dirname(a))) fail(files.has(path.dirname(a)) ? 'ENOTDIR' : 'ENOENT', syscall, a);
    writtenBytes += v.length;
    if (writtenBytes > WRITE_MAX) fail('ENOSPC', syscall, a);
    files.set(a, v);
    written.add(a);
  }
  const isFile = (a) => files.has(a);
  const stats = (a) => {
    const dir = dirs.has(a);
    const now = new Date();
    return { size: dir ? 0 : sizeOf(files.get(a)), mode: dir ? 0o40755 : 0o100644, mtime: now, ctime: now, birthtime: now, mtimeMs: +now, isFile: () => !dir, isDirectory: () => dir, isSymbolicLink: () => false };
  };
  const fs = {
    constants: { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 },
    existsSync(p) {
      try {
        const a = abs(p);
        return isFile(a) || dirs.has(a);
      } catch {
        return false;
      }
    },
    accessSync(p) {
      const a = abs(p);
      if (!isFile(a) && !dirs.has(a)) fail('ENOENT', 'access', a);
    },
    readFileSync(p, o) {
      // Its standard input, by its file descriptor or its device
      const stdin = p === 0 || p === '/dev/stdin';
      const a = stdin ? p : abs(p);
      if (!stdin && dirs.has(a)) fail('EISDIR', 'read', a);
      if (!stdin && !isFile(a)) fail('ENOENT', 'open', a);
      const v = stdin ? job.stdin || new Uint8Array() : files.get(a);
      const e = encodingOf(o);
      if (!e) return bytesOf(v);
      return typeof v === 'string' && utf8(e) ? v : bytesOf(v).toString(e);
    },
    writeFileSync(p, data, o) {
      const a = abs(p);
      if (o && o.flag && o.flag.startsWith('a')) return fs.appendFileSync(a, data, o);
      put(a, dataOf(data, encodingOf(o)), 'open');
    },
    appendFileSync(p, data, o) {
      const a = abs(p);
      const add = dataOf(data, encodingOf(o));
      const had = files.get(a);
      if (had === undefined) return put(a, add, 'open');
      if (typeof had === 'string' && typeof add === 'string') return put(a, had + add, 'open');
      const x = bytesOf(had);
      const y = bytesOf(add);
      const both = new Uint8Array(x.length + y.length);
      both.set(x);
      both.set(y, x.length);
      put(a, both, 'open');
    },
    mkdirSync(p, o) {
      const a = abs(p);
      const recursive = !!(o && o.recursive);
      if (dirs.has(a)) return recursive ? undefined : fail('EEXIST', 'mkdir', a);
      if (isFile(a)) fail('EEXIST', 'mkdir', a);
      const parent = path.dirname(a);
      if (!dirs.has(parent)) {
        if (!recursive) fail('ENOENT', 'mkdir', a);
        fs.mkdirSync(parent, o);
      }
      dirs.add(a);
      return recursive ? a : undefined;
    },
    readdirSync(p, o) {
      const a = abs(p);
      if (isFile(a)) fail('ENOTDIR', 'scandir', a);
      if (!dirs.has(a)) fail('ENOENT', 'scandir', a);
      const names = [...new Set([...files.keys(), ...dirs].filter((x) => x !== a && path.dirname(x) === a).map((x) => path.basename(x)))].sort();
      if (!(o && o.withFileTypes)) return names;
      return names.map((name) => {
        const dir = dirs.has(path.join(a, name));
        return { name, path: a, parentPath: a, isFile: () => !dir, isDirectory: () => dir, isSymbolicLink: () => false };
      });
    },
    statSync(p, o) {
      const a = abs(p);
      if (isFile(a) || dirs.has(a)) return stats(a);
      if (o && o.throwIfNoEntry === false) return undefined;
      fail('ENOENT', 'stat', a);
    },
    unlinkSync(p) {
      const a = abs(p);
      if (dirs.has(a)) fail('EISDIR', 'unlink', a);
      if (!isFile(a)) fail('ENOENT', 'unlink', a);
      files.delete(a);
      written.delete(a);
    },
    rmSync(p, o) {
      const a = abs(p);
      if (isFile(a)) return fs.unlinkSync(a);
      if (!dirs.has(a)) return o && o.force ? undefined : fail('ENOENT', 'rm', a);
      const inside = (x) => x.startsWith(a + '/');
      if (!(o && o.recursive)) fail('EISDIR', 'rm', a);
      for (const x of [...files.keys()].filter(inside)) fs.unlinkSync(x);
      for (const x of [...dirs].filter(inside)) dirs.delete(x);
      dirs.delete(a);
    },
    copyFileSync(from, to) {
      const a = abs(from);
      if (!isFile(a)) fail('ENOENT', 'copyfile', a);
      const v = files.get(a);
      put(abs(to), typeof v === 'string' ? v : v.slice(), 'copyfile');
    },
    renameSync(from, to) {
      const a = abs(from);
      if (!isFile(a)) fail('ENOENT', 'rename', a);
      put(abs(to), files.get(a), 'rename');
      fs.unlinkSync(a);
    }
  };
  fs.lstatSync = fs.statSync;
  fs.rmdirSync = (p, o) => fs.rmSync(p, { ...o, recursive: !!(o && o.recursive) || fs.readdirSync(p).length === 0 });
  // The callback and promise forms, over the same calls (their results come after the current code, as in Node)
  const promised = {};
  for (const name of ['access', 'readFile', 'writeFile', 'appendFile', 'mkdir', 'readdir', 'stat', 'lstat', 'unlink', 'rm', 'rmdir', 'copyFile', 'rename']) {
    const sync = fs[name + 'Sync'];
    promised[name] = (...a) => new Promise((resolve) => resolve(sync(...a)));
    fs[name] = (...a) => {
      const cb = typeof a[a.length - 1] === 'function' ? a.pop() : () => {};
      promised[name](...a).then((v) => cb(null, v), (e) => cb(e));
    };
  }
  fs.exists = (p, cb) => Promise.resolve().then(() => cb(fs.existsSync(p)));
  fs.promises = promised;

  // ---- process, timers, the end of the run ----
  class Exit {
    constructor(code) {
      this.code = code;
    }
  }
  const noop = function () {
    return process;
  };
  const process = {
    argv: main === EVAL ? ['node', ...job.args] : ['node', main, ...job.args],
    argv0: 'node',
    execArgv: [],
    execPath: '/usr/local/bin/node',
    env: { ...job.env },
    platform: 'linux',
    arch: 'x64',
    version: 'v20.11.0',
    versions: { node: '20.11.0' },
    pid: 1,
    exitCode: undefined,
    cwd: () => cwd,
    chdir(d) {
      const a = abs(d);
      if (!dirs.has(a)) fail('ENOENT', 'chdir', a);
      cwd = a;
    },
    exit(code) {
      throw new Exit(Number(code ?? process.exitCode ?? 0) || 0);
    },
    stdout: { write: (s) => (print('stdout', s), true), isTTY: false, columns: 80 },
    stderr: { write: (s) => (print('stderr', s), true), isTTY: false, columns: 80 },
    nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)),
    hrtime: Object.assign((prev) => {
      const ns = Math.round(performance.now() * 1e6);
      const t = [Math.floor(ns / 1e9), ns % 1e9];
      return prev ? [t[0] - prev[0], t[1] - prev[1]] : t;
    }, { bigint: () => BigInt(Math.round(performance.now() * 1e6)) }),
    memoryUsage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0 }),
    uptime: () => performance.now() / 1000,
    on: noop,
    once: noop,
    off: noop,
    removeListener: noop,
    emit: () => false
  };

  return new Promise((resolve) => {
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      const kept = {};
      for (const a of written) if (files.has(a)) kept[a] = files.get(a);
      resolve({ code, ...printed(), written: kept, removed: Object.keys(job.files).filter((a) => !files.has(a)), dirs: [...dirs] });
    };
    /**
     * What ends a run: process.exit, or an error nothing caught (printed as Node prints it, exit code 1). Of a run of
     * test files, it ends the file (a failure unless it exits with 0), and the next one runs
     */
    const crash = (e) => {
      if (!(e instanceof Exit)) print('stderr', (e instanceof Error ? stackOf(e) : 'Uncaught ' + inspect(e, 2, [{}])) + '\n');
      if (testing) return testing.end(!(e instanceof Exit) || e.code !== 0);
      finish(e instanceof Exit ? e.code : 1);
    };
    /** The test file running now, of a run of test files: end(failed) ends it */
    let testing = null;
    // Timers the script has pending: the run ends once none is left
    const pending = new Map();
    let lastTimer = 0;
    const timer = (fn, ms, args, repeat) => {
      const id = ++lastTimer;
      const tick = () => {
        if (done || !pending.has(id)) return;
        if (repeat) pending.set(id, plainTimeout(tick, Math.max(1, Number(ms) || 0)));
        else pending.delete(id);
        try {
          if (typeof fn === 'function') fn(...args);
        } catch (e) {
          crash(e);
        }
      };
      pending.set(id, plainTimeout(tick, Number(ms) || 0));
      return id;
    };
    const clear = (id) => {
      clearTimeout(pending.get(id));
      pending.delete(id);
    };
    const timers = {
      setTimeout: (fn, ms, ...a) => timer(fn, ms, a, false),
      setInterval: (fn, ms, ...a) => timer(fn, ms, a, true),
      setImmediate: (fn, ...a) => timer(fn, 0, a, false),
      clearTimeout: clear,
      clearInterval: clear,
      clearImmediate: clear
    };
    // fetch: the worker's own, for what the sandbox reaches. The run waits for each request and each body read from it,
    // as Node waits for its requests
    const requests = new Set();
    const track = (p) => {
      requests.add(p);
      const done = () => requests.delete(p);
      p.then(done, done);
      // Not p: a failure of it counts as handled by the line above, and one the script does not handle must end the run
      return p.then((v) => v);
    };
    function fetch(input, init) {
      const href = input && typeof input === 'object' && !(input instanceof URL) ? input.url : String(input);
      const why = unreachable(href);
      if (why) return Promise.reject(new TypeError(`fetch failed: ${href}: ${why}`));
      return track(
        globalThis.fetch(input, init).then((res) => {
          for (const m of ['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text'])
            if (typeof res[m] === 'function') {
              const read = res[m].bind(res);
              res[m] = () => track(read());
            }
          return res;
        })
      );
    }
    // FileReader: the worker's own (Node has none), which libraries made for browsers read blobs with, as three's
    // GLTFExporter does. The run waits for each read, as a page stays open for it
    const FileReader =
      globalThis.FileReader &&
      class FileReader extends globalThis.FileReader {
        readAsArrayBuffer(blob) {
          super.readAsArrayBuffer(blob);
          this.#wait();
        }
        readAsBinaryString(blob) {
          super.readAsBinaryString(blob);
          this.#wait();
        }
        readAsDataURL(blob) {
          super.readAsDataURL(blob);
          this.#wait();
        }
        readAsText(blob, encoding) {
          super.readAsText(blob, encoding);
          this.#wait();
        }
        // Once the read has started (it throws when this reader is already reading): it ends on loadend, after load,
        // error or abort
        #wait() {
          track(new Promise((resolve) => this.addEventListener('loadend', resolve, { once: true })));
        }
      };
    if (typeof addEventListener === 'function')
      addEventListener('unhandledrejection', (e) => {
        e.preventDefault();
        crash(e.reason);
      });

    /** Why the sandbox does not reach an address, or '' when it does (an https address it may reach) */
    function unreachable(href) {
      const why = refused(href);
      if (why && job.network?.network === 'allowlist' && /^https:/i.test(href)) host.blocked?.(href);
      return why;
    }
    function refused(href) {
      return sandboxRefuses(href, job.network || { network: 'none', hosts: [] });
    }

    // ---- assert and node:test ----
    /** Where the innermost call from a file of the run is: { file, line, col } */
    function where() {
      const limit = Error.stackTraceLimit;
      Error.stackTraceLimit = 50;
      const s = stackOf(new Error());
      Error.stackTraceLimit = limit;
      const names = [...new Set(urls.values())].sort((a, b) => b.length - a.length);
      for (const l of s.split('\n'))
        for (const name of names) {
          const i = l.lastIndexOf(name + ':');
          const m = i < 0 ? null : /^:(\d+):(\d+)/.exec(l.slice(i + name.length));
          if (m) return { file: name, line: Number(m[1]), col: Number(m[2]) };
        }
      return undefined;
    }
    const kit = nodeTestKit({
      print,
      show: (v) => inspect(v, 2, [{}]),
      stackOf,
      where,
      source: (file) => (file === EVAL || isFile(file) ? textOf(file) : undefined),
      relative: (file) => (file === EVAL ? file : path.relative(cwd, file)),
      now: () => performance.now(),
      exit: (e) => e instanceof Exit && (crash(e), true)
    });

    // ---- modules ----
    const cache = new Map();
    const util = {
      format,
      inspect: (v, o) => inspect(v, o && o.depth != null ? o.depth : 2, [{}]),
      promisify: (fn) => (...a) => new Promise((ok, no) => fn(...a, (e, v) => (e ? no(e) : ok(v)))),
      inherits: (ctor, base) => Object.setPrototypeOf(ctor.prototype, base.prototype),
      deprecate: (fn) => fn,
      TextEncoder,
      TextDecoder
    };
    const url = {
      URL,
      URLSearchParams,
      fileURLToPath: (u) => decodeURIComponent(new URL(String(u)).pathname),
      pathToFileURL: (p) => new URL('file://' + encodeURI(path.resolve(p)))
    };
    const builtins = { fs, 'fs/promises': fs.promises, path, 'path/posix': path, util, process, timers, url, buffer: bufferModule, assert: kit.assert, 'assert/strict': kit.assert.strict };
    builtins.module = { builtinModules: Object.keys(builtins), createRequire: (f) => requireFrom(path.dirname(String(f).startsWith('file:') ? url.fileURLToPath(f) : String(f))) };
    const carried = host.libraryNames && host.libraryNames.length ? `, import the libraries the sandbox carries (${host.libraryNames.join(', ')})` : '';
    const notFound = (id) => {
      // A data: or blob: URL can hold a whole script: it is named by its start only
      const named = id.length > 80 ? id.slice(0, 48) + '… (' + id.length + ' characters)' : id;
      const draws = /^(@napi-rs\/canvas|skia-canvas|sharp|jimp|pngjs|jpeg-js|gl|pureimage)$/.test(id) && host.libraryNames?.includes('canvas') ? " To draw or edit pictures, use require('canvas') (node-canvas), which is here." : '';
      const e = new Error(
        /^(data|blob):/i.test(id)
          ? `Cannot import '${named}': a script here imports files, not data: or blob: URLs. Write the code to a file and import it by a relative path.`
          : `Cannot find module '${named}'. A script here can require or import fs, path, util, url, buffer, module, assert, node:test and files by a relative path or a file: URL (.js, .mjs, .cjs, .json)${carried}: this is not Node, and no other package is installed.${draws}`
      );
      e.code = 'MODULE_NOT_FOUND';
      return e;
    };
    function resolveFile(id, from) {
      const a = path.resolve(from, id);
      for (const c of [a, a + '.js', a + '.cjs', a + '.json', a + '/index.js', a + '/index.json']) if (isFile(c)) return c;
      throw notFound(id);
    }
    /** The carried libraries loaded before the run because a file requires them by name, as Node 22 lets an ES module be */
    const required = new Map();
    /** A bare name that is no built-in: a carried library is an ES module, which require does not load */
    const bare = (id) => {
      if (host.libraryFile && host.libraryFile(id)) {
        const e = new Error(`Cannot require '${id}': it is a library the sandbox carries, an ES module, so load it with import: import ... from '${id}' (await import('${id}') in CommonJS).`);
        e.code = 'ERR_REQUIRE_ESM';
        return e;
      }
      return notFound(id);
    };
    const relative = (id) => /^\.{0,2}(\/|$)/.test(id);
    function requireFrom(dir) {
      const req = (id) => {
        id = String(id);
        const name = id.replace(/^node:/, '');
        if (id === 'node:test') return kit.test;
        if (Object.hasOwn(builtins, name)) return builtins[name];
        if (relative(id)) return load(resolveFile(id, dir));
        const ready = host.libraryFile && required.get(host.libraryFile(id));
        if (ready) return ready;
        throw bare(id);
      };
      req.resolve = (id) => {
        id = String(id);
        if (relative(id)) return resolveFile(id, dir);
        throw bare(id);
      };
      req.cache = {};
      return req;
    }
    function load(file) {
      const had = cache.get(file);
      if (had) return had.exports;
      if (typeByName(file) === 'module') throw requireEsm(file);
      const module = { id: file, filename: file, path: path.dirname(file), exports: {}, loaded: false, children: [], paths: [] };
      cache.set(file, module);
      const text = textOf(file);
      if (file.endsWith('.json')) {
        try {
          module.exports = JSON.parse(text);
        } catch (e) {
          e.message = file + ': ' + e.message;
          throw e;
        }
      } else {
        // On the first line, so every line of the file keeps its number in stack traces. A #! line stays as a comment
        const code = 'nodeModule((function (exports, require, module, __filename, __dirname, ' + SCOPE.join(', ') + ') {' + text.replace(/^#!/, '//') + '\n}));';
        let fn;
        globalThis.nodeModule = (f) => (fn = f);
        try {
          urls.set(host.compile(code), file);
        } catch (e) {
          if (!(e instanceof SyntaxError)) throw e;
          cache.delete(file);
          if (ESM_SYNTAX.test(text)) throw requireEsm(file);
          // Told with the file it is in (the browser's message names importScripts); its stack would show only this file
          const err = new SyntaxError(`${e.message.replace(/^Failed to execute 'importScripts' on 'WorkerGlobalScope': /, '')} (in ${file})`);
          err.stack = `SyntaxError: ${err.message}`;
          throw err;
        } finally {
          delete globalThis.nodeModule;
        }
        fn.call(module.exports, module.exports, requireFrom(module.path), module, file, module.path, ...SCOPE.map((n) => bridge.scope[n]));
      }
      module.loaded = true;
      return module.exports;
    }

    // ---- ES modules: each a blob: URL of its code with its specifiers rewritten to the URLs of what they name ----
    // A file is a module as Node 22 decides: .mjs is and .cjs is not; a .js file is when the nearest package.json says
    // "type": "module", or, when none says, when it does not parse as CommonJS for its module syntax (import, export,
    // import.meta, top-level await)
    const ESM_SYNTAX = /\b(?:import|export|await)\b/;
    // Static and dynamic imports and `export ... from` with a string (as in sandbox/rewrite.js)
    const IMPORT = /(\b(?:import|export)\b[\w\s{},*$]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(['"])([^'"\n]+)\2/g;
    // What Node gives every module as a global
    const SCOPE = ['process', 'console', 'global', 'Buffer', 'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'fetch', 'FileReader'];
    const bridge = { scope: { process, console, global: globalThis, Buffer, ...timers, fetch, FileReader }, values: [] };
    bridge.track = track; // for `canvas`, whose pictures are read asynchronously
    globalThis[Symbol.for('nodeScript')] = bridge;
    const moduleUrls = new Map(); // a file or 'node:fs' → the URL of its module
    // A JSON file is a JavaScript module of its value: the CSP blocks JSON modules (they load as connect-src), so the
    // import's `with { type: 'json' }`, which Node asks for, is taken off
    const jsonUrls = new Set();
    const JSON_ATTRIBUTES = /(['"])([^'"\n]+)\1(\s*(?:with|assert)\s*\{[^}]*\}|\s*,\s*\{\s*(?:with|assert)\s*:\s*\{[^}]*\}\s*\})/g;
    const inProgress = new Set(); // modules being rewritten: an import back to one is a cycle, left as it is
    function textOf(file) {
      if (file === EVAL) return job.code;
      const raw = files.get(file);
      return typeof raw === 'string' ? raw : dec.decode(raw);
    }
    /** 'module' or 'commonjs' when the name or the nearest package.json tells, else null */
    function typeByName(file) {
      if (file === EVAL) return job.module === undefined ? null : job.module ? 'module' : 'commonjs';
      if (file.endsWith('.mjs')) return 'module';
      if (!file.endsWith('.js')) return 'commonjs';
      for (let d = path.dirname(file); ; d = path.dirname(d)) {
        const pkg = path.join(d, 'package.json');
        if (isFile(pkg)) {
          let type = null;
          try {
            type = JSON.parse(textOf(pkg)).type;
          } catch {}
          return type === 'module' || type === 'commonjs' ? type : null;
        }
        if (d === '/') return null;
      }
    }
    function isModule(file) {
      const type = typeByName(file);
      if (type) return type === 'module';
      const text = textOf(file).replace(/^#!/, '//');
      try {
        new Function(text);
        return false;
      } catch (e) {
        return e instanceof SyntaxError && ESM_SYNTAX.test(text);
      }
    }
    function requireEsm(file) {
      const e = new Error(`require() of ES module ${file}: it can only be imported here (import ... from '...', or await import('...')).`);
      e.code = 'ERR_REQUIRE_ESM';
      return e;
    }
    /** A module that gives a value as CommonJS gives it to an import: the value as default, its own keys by name */
    function valueModule(key, value) {
      if (moduleUrls.has(key)) return moduleUrls.get(key);
      const i = bridge.values.push(value) - 1;
      const names = value && (typeof value === 'object' || typeof value === 'function') ? Object.keys(value).filter((k) => k !== 'default') : [];
      const code =
        `const m = globalThis[Symbol.for('nodeScript')].values[${i}];\n` +
        names.map((k, j) => `const _${j} = m[${JSON.stringify(k)}];\n`).join('') +
        `export { ${names.map((k, j) => `_${j} as ${JSON.stringify(k)}`).join(', ')} };\nexport default m;`;
      const u = host.module(code);
      moduleUrls.set(key, u);
      return u;
    }
    /**
     * A module that throws, for an import that cannot be given: thrown when it is imported, as Node throws then (and not
     * when the specifier is only in a comment). It has the names the import asks for (lead: the statement up to the
     * specifier), so it links
     */
    const failing = (e, lead) => {
      const i = bridge.values.push(e) - 1;
      const names = (/\{([^}]*)\}/.exec(lead)?.[1] ?? '').split(',').map((x) => x.trim().split(/\s+as\s+/)[0].replace(/^['"]|['"]$/g, ''));
      const named = [...new Set(names)].filter((x) => x && x !== 'default');
      return host.module(
        `throw globalThis[Symbol.for('nodeScript')].values[${i}];\nexport default undefined;\n` + named.map((x, j) => `const _${j} = undefined;\nexport { _${j} as ${JSON.stringify(x)} };\n`).join('')
      );
    };
    /** The URL of what a specifier names from the file at `from` */
    function importUrl(spec, from) {
      const name = spec.replace(/^node:/, '');
      if (spec === 'node:test') return valueModule(spec, kit.test);
      if (Object.hasOwn(builtins, name)) return valueModule('node:' + name, builtins[name]);
      // An https address is the browser's to import, where the sandbox reaches it
      if (/^https:\/\//i.test(spec)) {
        const why = unreachable(spec);
        if (why) throw new Error(`Cannot import ${spec}: ${why}`);
        return spec;
      }
      const lib = host.libraryFile ? host.libraryFile(spec) : null;
      if (lib && libs.has(lib)) return libraryUrl(lib);
      if (lib && unfetched.has(lib)) throw new Error(`Cannot load '${spec}', a library the sandbox carries: ${unfetched.get(lib)}`);
      if (!/^(\.{0,2}\/|file:)/.test(spec)) throw notFound(spec);
      const file = resolveFile(spec.startsWith('file:') ? url.fileURLToPath(spec) : spec, path.dirname(from));
      if (file.endsWith('.json')) {
        const u = valueModule(file, load(file));
        jsonUrls.add(u);
        return u;
      }
      return isModule(file) ? moduleUrl(file) : valueModule(file, load(file));
    }
    // ---- the libraries the sandbox carries: their files, loaded before the run, each a module of its own whose
    // imports name the others ----
    const libs = new Map();
    /** Why each carried file that could not be fetched failed */
    const unfetched = new Map();
    /** A carried library's module's URL, or null while it is being rewritten (a cycle) */
    function libraryUrl(file) {
      const key = 'library:' + file;
      if (moduleUrls.has(key)) return moduleUrls.get(key);
      if (inProgress.has(key)) return null;
      inProgress.add(key);
      const code = libs.get(file).replace(IMPORT, (all, lead, q, spec) => {
        // node's own modules, as a script gets them (glTF-Transform's NodeIO imports node:fs)
        if (spec.startsWith('node:') && Object.hasOwn(builtins, spec.slice(5))) return lead + q + valueModule(spec, builtins[spec.slice(5)]) + q;
        let target = null;
        if (/^\.{1,2}\//.test(spec)) target = path.join(path.dirname(file), spec);
        else if (host.libraryFile) target = host.libraryFile(spec);
        const u = target && libs.has(target) ? libraryUrl(target) : null;
        return u ? lead + q + u + q : all;
      });
      const u = host.module(globalsOf(code) + code);
      urls.set(u, file);
      inProgress.delete(key);
      moduleUrls.set(key, u);
      return u;
    }
    /** Load the carried libraries the modules from these files import, following their relative imports */
    async function loadLibraries(entries) {
      if (!host.libraries || !host.libraryFile) return;
      const wanted = new Set();
      const byRequire = new Set();
      const walked = new Set();
      const walk = (file) => {
        if (walked.has(file) || (file !== EVAL && !isFile(file))) return;
        walked.add(file);
        for (const m of textOf(file).matchAll(IMPORT)) {
          const lib = host.libraryFile(m[3]);
          if (lib) wanted.add(lib);
          else if (/^\.{0,2}\//.test(m[3]))
            try {
              walk(resolveFile(m[3], file === EVAL ? cwd : path.dirname(file)));
            } catch {}
        }
        for (const m of textOf(file).matchAll(/\brequire\s*\(\s*(['"])([^'"\n]+)\1/g)) {
          const lib = host.libraryFile(m[2]);
          if (lib) byRequire.add(lib);
          else if (relative(m[2]))
            try {
              walk(resolveFile(m[2], file === EVAL ? cwd : path.dirname(file)));
            } catch {}
        }
      };
      for (const f of entries) walk(f);
      for (const f of byRequire) wanted.add(f);
      if (!wanted.size) return;
      const got = await host.libraries([...wanted]);
      for (const [f, text] of Object.entries(got.files)) libs.set(f, text);
      for (const [f, why] of Object.entries(got.failed ?? {})) unfetched.set(f, why);
      for (const f of byRequire) if (libs.has(f)) required.set(f, await host.load(libraryUrl(f)));
    }

    // The statements of a module that import or may declare one of them: few, even in a long library
    const DECLARES = new RegExp(`^\\s*(?:import\\b[^;]*|(?:export\\s+)?(?:const|let|var|class|(?:async\\s+)?function\\s*\\*?)\\s*(?:${SCOPE.join('|')})\\b)`, 'gm');
    /**
     * What an ES module's first line declares, so that its lines keep their numbers: Node's globals, but those it
     * declares or imports itself
     */
    function globalsOf(text) {
      const lines = Array.from(text.matchAll(DECLARES), (m) => m[0]).join(';\n');
      const own = (n) => new RegExp(`^\\s*(?:import\\b[^;]*?\\b${n}\\b(?!\\s+as\\b)[^;]*?\\bfrom\\b|(?:export\\s+)?(?:const|let|var|class|(?:async\\s+)?function\\s*\\*?)\\s*${n}\\b)`, 'm').test(lines);
      return `const { ${SCOPE.filter((n) => !own(n)).join(', ')} } = globalThis[Symbol.for('nodeScript')].scope; `;
    }

    /** An ES module's URL, or null while it is being rewritten (a cycle) */
    function moduleUrl(file) {
      if (moduleUrls.has(file)) return moduleUrls.get(file);
      if (inProgress.has(file)) return null;
      inProgress.add(file);
      const text = textOf(file).replace(/^#!/, '//');
      // Inline code is a file named [eval1] where it runs, as Node has it
      const named = file === EVAL ? path.join(cwd, '[eval1]') : file;
      const meta = /\bimport\.meta\b/.test(text)
        ? `import.meta.url = ${JSON.stringify(url.pathToFileURL(named).href)}; import.meta.filename = ${JSON.stringify(named)}; import.meta.dirname = ${JSON.stringify(path.dirname(named))}; `
        : '';
      const head = globalsOf(text) + meta;
      const code = text.replace(IMPORT, (all, lead, q, spec) => {
        let u;
        try {
          u = importUrl(spec, file);
        } catch (e) {
          u = failing(e, lead);
        }
        return u ? lead + q + u + q : all;
      });
      const u = host.module(head + code.replace(JSON_ATTRIBUTES, (all, q, spec) => (jsonUrls.has(spec) ? q + spec + q : all)));
      urls.set(u, file);
      inProgress.delete(file);
      moduleUrls.set(file, u);
      return u;
    }

    /**
     * Node ends once nothing is left to do: here, once the promises have settled, no timer, request or blob read is
     * pending and no test runs. Tests still running with nothing pending wait for what nothing will settle: once that
     * has lasted STALL_MS (what the run does not see, as a crypto.subtle call, may settle meanwhile), they are cancelled.
     * Nothing left is seen twice before the end: Chromium tells of a rejection nothing handled in a task of its own,
     * which may come after the first look
     */
    const STALL_MS = 200;
    const settled = (then) => {
      let still = null;
      let seen = false;
      const check = () => {
        if (done) return;
        const nothing = !pending.size && !requests.size && !kit.busy();
        if (nothing && seen) return then();
        seen = nothing;
        if (nothing || pending.size || requests.size) still = null;
        else if (still === null) still = performance.now();
        else if (performance.now() - still >= STALL_MS) {
          still = null;
          kit.stall();
        }
        plainTimeout(check, 5);
      };
      plainTimeout(check, 0);
    };
    /** The run's end: with tests, their summary first */
    const end = () => {
      if (!kit.used() && !job.tests) return finish(process.exitCode ?? 0);
      kit.end().then(
        (failed) => finish(failed ? 1 : (process.exitCode ?? 0)),
        (e) => crash(e)
      );
    };
    /** Run a script: it ends its loading once its top-level await has (a module), then `then` */
    const start = (file, then) => {
      try {
        if (isModule(file)) return void host.load(moduleUrl(file)).then(then, crash);
        load(file);
      } catch (e) {
        return crash(e);
      }
      then();
    };
    if (!job.tests) return void loadLibraries([main]).then(() => start(main, () => settled(end)), crash);
    // Test files: each with modules of its own; one that fails as it runs (it throws, or exits but with 0) is a failed
    // test, as in Node, where each runs in a process of its own
    const next = (i) => {
      const file = job.tests[i];
      if (file === undefined) return end();
      cache.clear();
      moduleUrls.clear();
      kit.file();
      process.argv = ['node', file, ...job.args];
      const began = performance.now();
      const run = {
        end(failed) {
          if (testing !== run) return;
          testing = null;
          for (const id of pending.keys()) clear(id);
          kit.drop();
          if (failed) kit.fileFailed(file, performance.now() - began);
          next(i + 1);
        }
      };
      testing = run;
      start(file, () => settled(() => run.end(false)));
    };
    void loadLibraries(job.tests).then(() => next(0), crash);
  });
}
