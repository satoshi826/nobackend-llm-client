// node:assert and node:test for the sandbox's node (sandbox/node.js), as Node 24 has them: assert's checks with its
// messages and diffs, and the test runner with its default reporter (spec). The build puts this file into the sandbox
// page's script beside node.js (vite.config.ts), and the page gives its source to node's worker, so it must keep to one
// function and use only what a worker has. It must not contain a closing script tag.
//   nodeTestKit(io): io is { print(stream, text), show(value) (a value as console.log shows it inside an object),
//   stackOf(error) (its stack, naming the run's files), where() ({ file, line, col } of the innermost call from a file
//   of the run, or undefined), source(file) (its text, or undefined), relative(file) (its path from the working
//   directory), now() (ms), exit(error) (true when the error ends the run, as process.exit's does: the run then ends,
//   and the test that threw it never does) }.
//   Returns { assert, test, used(), busy(), stall(), file(), drop(), fileFailed(file, ms), end() }: assert is
//   node:assert (assert.strict is node:assert/strict), test node:test. used(): a test was declared; busy(): tests are
//   running; stall(): nothing left can settle what the running tests wait for (no timer, no request), so they are
//   cancelled, as Node cancels them when its event loop empties; file(): the tests declared from now on are a new
//   file's (node --test); drop(): what the tests running now do from now on is not reported (their file ended);
//   fileFailed(file, ms): that file failed as it ran (Node's "test failed"); end(): runs the top level's after hooks
//   and prints the summary and the failing tests, resolving to whether any failed.
// Left out: mock, snapshots, t.plan, timeouts, concurrency, only and name patterns, other reporters, coverage, watch;
// assert.partialDeepStrictEqual and CallTracker.
function nodeTestKit(io) {
  'use strict';

  // ---- values as assert's messages show them (util.inspect with compact: false, sorted: true) ----
  const quote = (s) => {
    let q = "'";
    if (s.includes("'")) {
      if (!s.includes('"')) q = '"';
      else if (!s.includes('`') && !s.includes('${')) q = '`';
    }
    let out = '';
    for (const ch of s) {
      const c = ch.charCodeAt(0);
      if (ch === q || ch === '\\') out += '\\' + ch;
      else if (ch === '\n') out += '\\n';
      else if (ch === '\t') out += '\\t';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\b') out += '\\b';
      else if (ch === '\f') out += '\\f';
      else if (ch === '\v') out += '\\x0B';
      else if (c < 32 || (c > 126 && c < 160)) out += '\\x' + c.toString(16).toUpperCase().padStart(2, '0');
      else out += ch;
    }
    return q + out + q;
  };
  const keyText = (k) => (typeof k === 'symbol' ? `[${k.toString()}]` : /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(k) ? k : quote(k));
  const nameOf = (v) => {
    const proto = Object.getPrototypeOf(v);
    if (proto === null) return null;
    const c = proto.constructor;
    return typeof c === 'function' && c.name ? c.name : 'Object';
  };
  function inspectValue(v, lvl = 0, seen = []) {
    if (v === null) return 'null';
    if (typeof v === 'string') {
      if (v.length > 16 && v.length > 128 - lvl - 4)
        return v
          .split(/(?<=\n)/)
          .map(quote)
          .join(` +\n${' '.repeat(lvl + 2)}`);
      return quote(v);
    }
    if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
    if (typeof v === 'bigint') return `${v}n`;
    if (typeof v === 'symbol') return v.toString();
    if (typeof v !== 'object' && typeof v !== 'function') return String(v);
    if (seen.includes(v)) return '[Circular *1]';
    const inner = (x) => inspectValue(x, lvl + 2, [...seen, v]);
    const wrap = (open, items, close) => {
      if (!items.length) return `${open}${close}`;
      const ind = `\n${' '.repeat(lvl)}`;
      return `${open}${ind}  ${items.join(`,${ind}  `)}${ind}${close}`;
    };
    const props = (keys) => keys.map((k) => `${keyText(k)}: ${inner(v[k])}`);
    const own = Object.keys(v).concat(Object.getOwnPropertySymbols(v).filter((s) => Object.prototype.propertyIsEnumerable.call(v, s)));
    const name = nameOf(v);
    if (typeof v === 'function') {
      const src = Function.prototype.toString.call(v);
      const head = /^class\b/.test(src) ? `[class ${v.name || '(anonymous)'}]` : `[${name === 'AsyncFunction' || name === 'GeneratorFunction' || name === 'AsyncGeneratorFunction' ? name : 'Function'}${v.name ? `: ${v.name}` : ' (anonymous)'}]`;
      return own.length ? wrap(`${head} {`, props(own).sort(), '}') : head;
    }
    if (v instanceof Date) return isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
    if (v instanceof RegExp) return String(v);
    if (v instanceof Error) return `[${v.name}: ${v.message}]`;
    for (const [Box, label] of [
      [Number, 'Number'],
      [String, 'String'],
      [Boolean, 'Boolean']
    ])
      if (v instanceof Box) return `[${label}: ${inspectValue(v.valueOf())}]`;
    if (Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView))) {
      const items = [];
      for (let i = 0; i < v.length; ) {
        if (Array.isArray(v) && !(i in v)) {
          let j = i;
          while (j < v.length && !(j in v)) j++;
          items.push(`<${j - i} empty item${j - i > 1 ? 's' : ''}>`);
          i = j;
        } else items.push(inner(v[i++]));
      }
      const extra = own.filter((k) => typeof k === 'symbol' || !/^\d+$/.test(k));
      const open = name === 'Array' ? '[' : `${name ?? '[Array: null prototype]'}(${v.length}) [`;
      return wrap(open, items.concat(props(extra).sort()), ']');
    }
    if (v instanceof Map) return wrap(`Map(${v.size}) {`, [...v].map(([k, x]) => `${inner(k)} => ${inner(x)}`).concat(props(own)).sort(), '}');
    if (v instanceof Set) return wrap(`Set(${v.size}) {`, [...v].map(inner).concat(props(own)).sort(), '}');
    const open = name === null ? '[Object: null prototype] {' : name === 'Object' ? '{' : `${name} {`;
    return wrap(open, props(own).sort(), '}');
  }

  // ---- deep equality, as assert compares (strict: deepStrictEqual; else deepEqual) ----
  const tagOf = (v) => Object.prototype.toString.call(v);
  function isDeepEqual(a, b, strict, memo = new Map()) {
    if (a === b) return a !== 0 || !strict || Object.is(a, b);
    if (strict) {
      if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return typeof a === 'number' && Number.isNaN(a) && Number.isNaN(b);
      if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    } else {
      if (a === null || typeof a !== 'object') return b === null || typeof b !== 'object' ? a == b || (Number.isNaN(a) && Number.isNaN(b)) : false;
      if (b === null || typeof b !== 'object') return false;
    }
    if (tagOf(a) !== tagOf(b)) return false;
    if (memo.get(a) === b) return true;
    memo.set(a, b);
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && a.length !== b.length) return false;
    if (a instanceof Date && a.getTime() !== b.getTime()) return false;
    if (a instanceof RegExp && (a.source !== b.source || a.flags !== b.flags || a.lastIndex !== b.lastIndex)) return false;
    if (a instanceof Error && (a.message !== b.message || a.name !== b.name)) return false;
    for (const Box of [Number, String, Boolean]) if (a instanceof Box && !Object.is(a.valueOf(), b.valueOf())) return false;
    if (ArrayBuffer.isView(a)) {
      if (a.byteLength !== b.byteLength) return false;
      const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
      if (x.some((n, i) => n !== y[i])) return false;
    }
    if (a instanceof Map) {
      if (a.size !== b.size) return false;
      const left = [...b];
      for (const [k, x] of a) {
        const i = b.has(k) ? left.findIndex(([kk]) => kk === k) : left.findIndex(([kk]) => typeof k === 'object' && k !== null && isDeepEqual(k, kk, strict, memo));
        if (i < 0 || !isDeepEqual(x, left[i][1], strict, memo)) return false;
        left.splice(i, 1);
      }
    }
    if (a instanceof Set) {
      if (a.size !== b.size) return false;
      const left = [...b];
      for (const x of a) {
        const i = b.has(x) ? left.indexOf(x) : left.findIndex((y) => typeof x === 'object' && x !== null && isDeepEqual(x, y, strict, memo));
        if (i < 0) return false;
        left.splice(i, 1);
      }
    }
    const keys = (o) => Object.keys(o).concat(strict ? Object.getOwnPropertySymbols(o).filter((s) => Object.prototype.propertyIsEnumerable.call(o, s)) : []);
    const ka = keys(a);
    if (ka.length !== keys(b).length) return false;
    return ka.every((k) => Object.prototype.propertyIsEnumerable.call(b, k) && isDeepEqual(a[k], b[k], strict, memo));
  }

  // ---- AssertionError's message (Node's assertion_error.js and myers_diff.js, without colours) ----
  const READABLE = {
    deepStrictEqual: 'Expected values to be strictly deep-equal:',
    strictEqual: 'Expected values to be strictly equal:',
    strictEqualObject: 'Expected "actual" to be reference-equal to "expected":',
    deepEqual: 'Expected values to be loosely deep-equal:',
    notDeepStrictEqual: 'Expected "actual" not to be strictly deep-equal to:',
    notStrictEqual: 'Expected "actual" to be strictly unequal to:',
    notStrictEqualObject: 'Expected "actual" not to be reference-equal to "expected":',
    notDeepEqual: 'Expected "actual" not to be loosely deep-equal to:',
    notIdentical: 'Values have same structure but are not reference-equal:',
    notDeepEqualUnequal: 'Expected values not to be loosely deep-equal:'
  };
  const WITH_DIFF = ['deepStrictEqual', 'strictEqual'];
  const NOP = 0;
  const INSERT = 1;
  const DELETE = -1;
  function myersDiff(actual, expected, commas) {
    const same = (x, y) => x === y || (commas && (x + ',' === y || x === y + ','));
    const max = actual.length + expected.length;
    const v = new Int32Array(2 * max + 1);
    const trace = [];
    for (let d = 0; d <= max; d++) {
      trace.push(new Int32Array(v));
      for (let k = -d; k <= d; k += 2) {
        const o = k + max;
        let x = k === -d || (k !== d && v[o - 1] < v[o + 1]) ? v[o + 1] : v[o - 1] + 1;
        let y = x - k;
        while (x < actual.length && y < expected.length && same(actual[x], expected[y])) {
          x++;
          y++;
        }
        v[o] = x;
        if (x >= actual.length && y >= expected.length) return backtrack(trace, actual, expected, commas);
      }
    }
    return [];
  }
  function backtrack(trace, actual, expected, commas) {
    const max = actual.length + expected.length;
    let x = actual.length;
    let y = expected.length;
    const result = [];
    for (let d = trace.length - 1; d >= 0; d--) {
      const v = trace[d];
      const k = x - y;
      const o = k + max;
      const pk = k === -d || (k !== d && v[o - 1] < v[o + 1]) ? k + 1 : k - 1;
      const px = v[pk + max];
      const py = px - pk;
      while (x > px && y > py) {
        const a = actual[x - 1];
        result.push([NOP, commas && !a.endsWith(',') ? expected[y - 1] : a]);
        x--;
        y--;
      }
      if (d > 0) result.push(x > px ? [INSERT, actual[--x]] : [DELETE, expected[--y]]);
    }
    return result;
  }
  function printMyersDiff(diff) {
    let message = '';
    let skipped = false;
    let nops = 0;
    for (let i = diff.length - 1; i >= 0; i--) {
      const [op, value] = diff[i];
      const previous = i < diff.length - 1 ? diff[i + 1][0] : null;
      if (previous === NOP && op !== previous) {
        if (nops === 6) message += `  ${diff[i + 1][1]}\n`;
        else if (nops === 7) message += `  ${diff[i + 2][1]}\n  ${diff[i + 1][1]}\n`;
        else if (nops >= 8) {
          message += `...\n  ${diff[i + 1][1]}\n`;
          skipped = true;
        }
        nops = 0;
      }
      if (op === INSERT) message += `+ ${value}\n`;
      else if (op === DELETE) message += `- ${value}\n`;
      else {
        if (nops < 5) message += `  ${value}\n`;
        nops++;
      }
    }
    return { message: `\n${message.trimEnd()}`, skipped };
  }
  function simpleDiff(actual, a, expected, e) {
    let len = a.length + e.length;
    if (typeof actual === 'string') len -= 2;
    if (typeof expected === 'string') len -= 2;
    if (len <= 12 && (actual !== 0 || expected !== 0)) return { message: `${a} !== ${e}`, header: '' };
    let message = `\n+ ${a}\n- ${e}`;
    if (typeof actual === 'string' && typeof expected === 'string' && a.length + e.length <= 80) {
      for (let i = 0; i < a.length; i++)
        if (a[i] !== e[i]) {
          if (i >= 3) message += `\n${' '.repeat(i + 2)}^`;
          break;
        }
    }
    return { message };
  }
  function createErrDiff(actual, expected, operator, custom) {
    if (operator === 'strictEqual' && ((typeof actual === 'object' && actual !== null && typeof expected === 'object' && expected !== null) || (typeof actual === 'function' && typeof expected === 'function')))
      operator = 'strictEqualObject';
    let skipped = false;
    let message;
    const a = inspectValue(actual);
    const e = inspectValue(expected);
    const al = a.split('\n');
    const el = e.split('\n');
    let header = '+ actual - expected';
    if (al.length <= 1 && el.length <= 1 && (typeof actual !== 'object' || actual === null || typeof expected !== 'object' || expected === null)) {
      const d = simpleDiff(actual, al[0], expected, el[0]);
      message = d.message;
      if (d.header !== undefined) header = d.header;
    } else if (a === e) {
      operator = 'notIdentical';
      message = al.length > 50 ? `${al.slice(0, 50).join('\n')}\n...}` : al.join('\n');
      skipped = al.length > 50;
      header = '';
    } else {
      const d = printMyersDiff(myersDiff(al, el, actual != null && typeof actual === 'object'));
      message = d.message;
      skipped = d.skipped;
    }
    return `${custom || READABLE[operator]}\n${header}${skipped ? '\n... Skipped lines' : ''}\n${message}\n`;
  }
  function messageOf(actual, expected, operator, message) {
    if (message != null) return WITH_DIFF.includes(operator) ? createErrDiff(actual, expected, operator, message) : String(message);
    if (WITH_DIFF.includes(operator)) return createErrDiff(actual, expected, operator);
    if (operator === 'notDeepStrictEqual' || operator === 'notStrictEqual') {
      const base = operator === 'notStrictEqual' && ((typeof actual === 'object' && actual !== null) || typeof actual === 'function') ? READABLE.notStrictEqualObject : READABLE[operator];
      const res = inspectValue(actual).split('\n');
      if (res.length > 50) {
        res[46] = '...';
        res.length = 47;
      }
      return res.length === 1 ? `${base}${res[0].length > 5 ? '\n\n' : ' '}${res[0]}` : `${base}\n\n${res.join('\n')}\n`;
    }
    let res = inspectValue(actual);
    let other = inspectValue(expected);
    const known = READABLE[operator];
    if (operator === 'notDeepEqual' && res === other) {
      res = `${known}\n\n${res}`;
      return res.length > 1024 ? `${res.slice(0, 1021)}...` : res;
    }
    if (res.length > 512) res = `${res.slice(0, 509)}...`;
    if (other.length > 512) other = `${other.slice(0, 509)}...`;
    if (operator === 'deepEqual') res = `${known}\n\n${res}\n\nshould loosely deep-equal\n\n`;
    else if (READABLE[`${operator}Unequal`]) res = `${READABLE[`${operator}Unequal`]}\n\n${res}\n\nshould not loosely deep-equal\n\n`;
    else other = ` ${operator} ${other}`;
    return `${res}${other}`;
  }

  class AssertionError extends Error {
    constructor(options) {
      if (!options || typeof options !== 'object') throw new TypeError('The "options" argument must be of type object.');
      const { message, operator, actual, expected } = options;
      super(messageOf(actual, expected, operator, message));
      this.generatedMessage = !message;
      this.code = 'ERR_ASSERTION';
      this.actual = actual;
      this.expected = expected;
      this.operator = operator;
      // Its stack names it with its code, as Node's does (where the stack starts with its message: V8)
      Object.defineProperty(this, 'name', { value: 'AssertionError [ERR_ASSERTION]', enumerable: false, writable: true, configurable: true });
      void this.stack;
      this.name = 'AssertionError';
    }
    toString() {
      return `${this.name} [${this.code}]: ${this.message}`;
    }
  }

  // ---- node:assert ----
  const innerFail = (o) => {
    if (o.message instanceof Error) throw o.message;
    throw new AssertionError(o);
  };
  const typeError = (code, message) => Object.assign(new TypeError(message), { code });
  const need = (n) => {
    if (n < 2) throw typeError('ERR_MISSING_ARGS', 'The "actual" and "expected" arguments must be specified');
  };
  /** The call at a line and column of a file's text (where an assert call is): its code, or undefined */
  function callAt(text, line, col) {
    let at = 0;
    for (let l = 1; l < line; l++) {
      at = text.indexOf('\n', at) + 1;
      if (!at) return undefined;
    }
    at += col - 1;
    let start = at;
    while (start > 0 && /[\w$.]/.test(text[start - 1])) start--;
    let i = start;
    while (i < text.length && /[\w$.]/.test(text[i])) i++;
    while (text[i] === ' ') i++;
    if (text[i] !== '(' || i === start) return undefined;
    let depth = 0;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '"' || c === "'" || c === '`') {
        for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
      } else if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        if (--depth === 0) break;
      }
    }
    if (depth !== 0) return undefined;
    const lines = text.slice(start, i + 1).split('\n');
    const indent = col - 1 - (at - start);
    return lines.map((l, n) => (n ? l.replace(new RegExp(`^[ \\t]{0,${Math.max(0, indent)}}`), '') : l)).join('\n  ');
  }
  function innerOk(argLen, value, message) {
    if (value) return;
    let generated = false;
    if (argLen === 0) {
      generated = true;
      message = 'No value argument passed to `assert.ok()`';
    } else if (message == null) {
      generated = true;
      const at = io.where();
      const text = at && io.source(at.file);
      const code = text && callAt(text, at.line, at.col);
      message = code ? `The expression evaluated to a falsy value:\n\n  ${code}\n` : undefined;
    } else if (message instanceof Error) throw message;
    const err = new AssertionError({ actual: value, expected: true, message, operator: '==' });
    err.generatedMessage = generated;
    throw err;
  }
  function assert(...args) {
    innerOk(args.length, ...args);
  }
  assert.ok = (...args) => innerOk(args.length, ...args);
  assert.AssertionError = AssertionError;
  assert.fail = function fail(actual, expected, message, operator) {
    const n = arguments.length;
    let internal = false;
    if (actual == null && n <= 1) {
      internal = true;
      message = 'Failed';
    } else if (n === 1) {
      message = actual;
      actual = undefined;
    } else if (n === 2) operator = '!=';
    if (message instanceof Error) throw message;
    const err = new AssertionError({ actual, expected, operator: operator === undefined ? 'fail' : operator, message });
    if (internal) err.generatedMessage = true;
    throw err;
  };
  const bothNaN = (a, b) => Number.isNaN(a) && Number.isNaN(b);
  assert.equal = function equal(actual, expected, message) {
    need(arguments.length);
    if (actual != expected && !bothNaN(actual, expected)) innerFail({ actual, expected, message, operator: '==' });
  };
  assert.notEqual = function notEqual(actual, expected, message) {
    need(arguments.length);
    if (actual == expected || bothNaN(actual, expected)) innerFail({ actual, expected, message, operator: '!=' });
  };
  assert.deepEqual = function deepEqual(actual, expected, message) {
    need(arguments.length);
    if (!isDeepEqual(actual, expected, false)) innerFail({ actual, expected, message, operator: 'deepEqual' });
  };
  assert.notDeepEqual = function notDeepEqual(actual, expected, message) {
    need(arguments.length);
    if (isDeepEqual(actual, expected, false)) innerFail({ actual, expected, message, operator: 'notDeepEqual' });
  };
  assert.deepStrictEqual = function deepStrictEqual(actual, expected, message) {
    need(arguments.length);
    if (!isDeepEqual(actual, expected, true)) innerFail({ actual, expected, message, operator: 'deepStrictEqual' });
  };
  assert.notDeepStrictEqual = function notDeepStrictEqual(actual, expected, message) {
    need(arguments.length);
    if (isDeepEqual(actual, expected, true)) innerFail({ actual, expected, message, operator: 'notDeepStrictEqual' });
  };
  assert.strictEqual = function strictEqual(actual, expected, message) {
    need(arguments.length);
    if (!Object.is(actual, expected)) innerFail({ actual, expected, message, operator: 'strictEqual' });
  };
  assert.notStrictEqual = function notStrictEqual(actual, expected, message) {
    need(arguments.length);
    if (Object.is(actual, expected)) innerFail({ actual, expected, message, operator: 'notStrictEqual' });
  };

  class Comparison {
    constructor(obj, keys, actual) {
      for (const key of keys)
        if (key in obj) this[key] = actual !== undefined && typeof actual[key] === 'string' && obj[key] instanceof RegExp && obj[key].test(actual[key]) ? actual[key] : obj[key];
    }
  }
  const NONE = Symbol('none');
  function expectedException(actual, expected, message, fn) {
    let generated = false;
    if (typeof expected !== 'function') {
      if (expected instanceof RegExp) {
        const str = String(actual);
        if (expected.test(str)) return;
        if (!message) {
          generated = true;
          message = `The input did not match the regular expression ${inspectValue(expected)}. Input:\n\n${inspectValue(str)}\n`;
        }
      } else if (typeof actual !== 'object' || actual === null) {
        const err = new AssertionError({ actual, expected, message, operator: 'deepStrictEqual' });
        err.operator = fn;
        throw err;
      } else {
        const keys = Object.keys(expected);
        if (expected instanceof Error) keys.push('name', 'message');
        else if (!keys.length) throw typeError('ERR_INVALID_ARG_VALUE', "The argument 'error' may not be an empty object.");
        for (const key of keys) {
          if (typeof actual[key] === 'string' && expected[key] instanceof RegExp && expected[key].test(actual[key])) continue;
          if (key in actual && isDeepEqual(actual[key], expected[key], true)) continue;
          if (message) innerFail({ actual, expected, message, operator: fn });
          const err = new AssertionError({ actual: new Comparison(actual, keys), expected: new Comparison(expected, keys, actual), operator: 'deepStrictEqual' });
          Object.assign(err, { actual, expected, operator: fn });
          throw err;
        }
        return;
      }
    } else if (expected.prototype !== undefined && actual instanceof expected) return;
    else if (Error.isPrototypeOf(expected) || expected === Error) {
      if (!message) {
        generated = true;
        message = `The error is expected to be an instance of "${expected.name}". Received `;
        if (actual instanceof Error) {
          const name = actual.constructor?.name || actual.name;
          message += expected.name === name ? 'an error with identical name but a different prototype.' : `"${name}"`;
          if (actual.message) message += `\n\nError message:\n\n${actual.message}`;
        } else message += `"${io.show(actual)}"`;
      }
    } else {
      const res = Reflect.apply(expected, {}, [actual]);
      if (res === true) return;
      if (!message) {
        generated = true;
        message = `The ${expected.name ? `"${expected.name}" ` : ''}validation function is expected to return "true". Received ${io.show(res)}`;
        if (actual instanceof Error) message += `\n\nCaught error:\n\n${actual}`;
      }
    }
    const err = new AssertionError({ actual, expected, message, operator: fn });
    err.generatedMessage = generated;
    throw err;
  }
  function expectsError(fn, actual, error, message, ...more) {
    if (typeof error === 'string') {
      if (more.length || message !== undefined) throw typeError('ERR_INVALID_ARG_TYPE', 'The "error" argument must be of type function or an instance of Error, RegExp, or Object.');
      message = error;
      error = undefined;
    }
    if (actual === NONE) {
      const details = (error?.name ? ` (${error.name})` : '') + (message ? `: ${message}` : '.');
      innerFail({ actual: undefined, expected: error, operator: fn, message: `Missing expected ${fn === 'rejects' ? 'rejection' : 'exception'}${details}` });
    }
    if (error) expectedException(actual, error, message, fn);
  }
  function expectsNoError(fn, actual, error, message) {
    if (actual === NONE) return;
    if (typeof error === 'string') {
      message = error;
      error = undefined;
    }
    const matches = !error || (error instanceof RegExp ? error.test(String(actual)) : (error.prototype !== undefined && actual instanceof error) || (!Error.isPrototypeOf(error) && Reflect.apply(error, {}, [actual]) === true));
    if (matches)
      innerFail({
        actual,
        expected: error,
        operator: fn,
        message: `Got unwanted ${fn === 'doesNotReject' ? 'rejection' : 'exception'}${message ? `: ${message}` : '.'}\nActual message: "${actual?.message}"`
      });
    throw actual;
  }
  const actualOf = (fn) => {
    if (typeof fn !== 'function') throw typeError('ERR_INVALID_ARG_TYPE', `The "fn" argument must be of type function. Received ${io.show(fn)}`);
    try {
      fn();
    } catch (e) {
      return e;
    }
    return NONE;
  };
  async function settledOf(p) {
    if (typeof p === 'function') p = p();
    if (!p || typeof p.then !== 'function') throw typeError('ERR_INVALID_RETURN_VALUE', 'Expected instance of Promise to be returned from the "promiseFn" function.');
    try {
      await p;
    } catch (e) {
      return e;
    }
    return NONE;
  }
  assert.throws = (fn, ...args) => expectsError('throws', actualOf(fn), ...args);
  assert.doesNotThrow = (fn, ...args) => expectsNoError('doesNotThrow', actualOf(fn), ...args);
  assert.rejects = async (p, ...args) => expectsError('rejects', await settledOf(p), ...args);
  assert.doesNotReject = async (p, ...args) => expectsNoError('doesNotReject', await settledOf(p), ...args);
  assert.ifError = (err) => {
    if (err === null || err === undefined) return;
    const what = typeof err === 'object' && typeof err.message === 'string' ? (err.message.length === 0 && err.constructor ? err.constructor.name : err.message) : io.show(err);
    throw new AssertionError({ actual: err, expected: null, operator: 'ifError', message: `ifError got unwanted exception: ${what}` });
  };
  const match = (fn, string, regexp, message) => {
    if (!(regexp instanceof RegExp)) throw typeError('ERR_INVALID_ARG_TYPE', `The "regexp" argument must be an instance of RegExp. Received ${io.show(regexp)}`);
    const wanted = fn === 'match';
    if (typeof string === 'string' && regexp.test(string) === wanted) return;
    if (message instanceof Error) throw message;
    const generated = !message;
    message ||=
      typeof string !== 'string'
        ? `The "string" argument must be of type string. Received type ${typeof string} (${io.show(string)})`
        : `${wanted ? 'The input did not match the regular expression ' : 'The input was expected to not match the regular expression '}${inspectValue(regexp)}. Input:\n\n${inspectValue(string)}\n`;
    const err = new AssertionError({ actual: string, expected: regexp, message, operator: fn });
    err.generatedMessage = generated;
    throw err;
  };
  assert.match = (string, regexp, message) => match('match', string, regexp, message);
  assert.doesNotMatch = (string, regexp, message) => match('doesNotMatch', string, regexp, message);
  function strict(...args) {
    innerOk(args.length, ...args);
  }
  assert.strict = Object.assign(strict, assert, { equal: assert.strictEqual, deepEqual: assert.deepStrictEqual, notEqual: assert.notStrictEqual, notDeepEqual: assert.notDeepStrictEqual });
  strict.strict = strict;

  // ---- node:test ----
  // A test or suite: what it is, where it was declared, what became of it. The top level (root) holds the tests a
  // file declares; a suite the tests its body declares; a test the subtests its function starts (t.test)
  const node = (kind, name, parent, o = {}) => ({
    kind,
    name,
    parent,
    nesting: parent ? parent.nesting + 1 : -1,
    fn: o.fn,
    skip: o.skip,
    todo: o.todo,
    loc: o.loc,
    children: [],
    next: 0,
    hooks: { before: [], after: [], beforeEach: [], afterEach: [] },
    diagnostics: [],
    status: undefined,
    error: undefined,
    duration: 0
  });
  let used = false;
  let startedAt = 0;
  const counts = { tests: 0, suites: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  const failures = [];
  let root = node('root', '', null);
  /** The suite whose body runs now, and the test whose function runs now: what test() and the hooks attach to */
  let building = null;
  let running = null;
  /** The run of the top level's tests while one goes on */
  let rootRun = null;
  /** Counted up when a file fails: what its tests do after is dropped */
  let generation = 0;
  /** What makes each test waiting now fail as cancelled */
  const stalls = new Set();
  const CANCELLED = 'test did not finish before its parent and was cancelled';
  const STALLED = 'Promise resolution is still pending but the event loop has already resolved';
  class Cancel {
    constructor(why) {
      this.why = why;
    }
  }

  const noteOf = (v) => (v === undefined || v === false || v === null ? undefined : v === true ? true : String(v));
  /** test(name?, options?, fn?) as Node takes it */
  function declared(args, forced) {
    let [name, options, fn] = args;
    if (typeof name === 'function') [name, options, fn] = [undefined, {}, name];
    else if (name !== null && typeof name === 'object') [name, options, fn] = [undefined, name, options];
    else if (typeof options === 'function') [options, fn] = [{}, options];
    if (!options || typeof options !== 'object') options = {};
    if (typeof fn !== 'function') fn = undefined;
    return {
      name: typeof name === 'string' && name ? name : fn?.name || '<anonymous>',
      fn,
      skip: forced.skip ?? noteOf(options.skip),
      todo: forced.todo ?? noteOf(options.todo),
      loc: io.where()
    };
  }
  function declare(kind, args, forced = {}) {
    const d = declared(args, forced);
    if (!used) startedAt = io.now();
    used = true;
    const parent = building ?? running ?? root;
    if (parent.kind === 'test') return subtest(parent, d, kind);
    const n = node(kind, d.name, parent, d);
    n.done = new Promise((resolve) => (n.settled = resolve));
    parent.children.push(n);
    if (kind === 'suite') build(n);
    if (parent === root) startRoot();
    return n.done;
  }
  function build(n) {
    n.built = Promise.resolve();
    if (n.skip !== undefined || !n.fn) return;
    const was = building;
    building = n;
    try {
      const r = n.fn.call(contextOf(n), contextOf(n));
      if (r && typeof r.then === 'function') n.built = Promise.resolve(r).then(undefined, (e) => void (n.error = e));
    } catch (e) {
      n.error = e;
    } finally {
      building = was;
    }
  }
  function subtest(parent, d, kind = 'test') {
    const n = node(kind, d.name, parent, d);
    n.done = new Promise((resolve) => (n.settled = resolve));
    parent.children.push(n);
    if (kind === 'suite') build(n);
    parent.queue = (parent.queue ?? Promise.resolve()).then(() => runNode(n));
    return n.done;
  }
  function startRoot() {
    if (rootRun) return;
    const gen = generation;
    const run = (async () => {
      // After the code that declares the tests
      await Promise.resolve();
      while (gen === generation && root.next < root.children.length) {
        const n = root.children[root.next++];
        await runNode(n);
        if (gen === generation) io.print('stdout', treeOf(n));
      }
    })();
    rootRun = run;
    void run.finally(() => {
      if (rootRun === run) rootRun = null;
    });
  }

  /** fn(ctx) or fn(ctx, done), cancelled when the run stalls */
  function call(fn, ctx) {
    if (!fn) return Promise.resolve();
    const ran = new Promise((resolve, reject) => {
      const was = running;
      running = ctx[OWNER];
      try {
        if (fn.length === 2) {
          let called = false;
          const r = fn.call(ctx, ctx, (err) => {
            if (called) return;
            called = true;
            if (err) reject(err);
            else resolve();
          });
          if (r && typeof r.then === 'function') reject(new Error('passed a callback but also returned a Promise'));
        } else resolve(fn.call(ctx, ctx));
      } finally {
        running = was;
      }
    });
    return new Promise((resolve, reject) => {
      const stall = () => reject(new Cancel(STALLED));
      stalls.add(stall);
      ran.then(resolve, (e) => io.exit(e) || reject(e)).finally(() => stalls.delete(stall));
    });
  }
  /** The parent's before hooks, run once before the first of its children */
  function beforeOnce(p, ctx) {
    p.before ??= (async () => {
      for (const h of p.hooks.before) await call(h, ctx);
    })();
    return p.before;
  }
  const ancestors = (n) => {
    const out = [];
    for (let p = n.parent; p; p = p.parent) out.unshift(p);
    return out;
  };
  const failedChild = (n) => n.children.some((c) => c.status === 'fail' && c.todo === undefined) || n.children.some((c) => c.status === 'cancelled');

  async function runNode(n) {
    const gen = generation;
    n.start = io.now();
    if (n.skip !== undefined) return settle(n, gen);
    try {
      await beforeOnce(n.parent, contextOf(n.parent));
    } catch (e) {
      n.error = e;
      cancelChildren(n, gen);
      return settle(n, gen);
    }
    if (n.kind === 'suite') {
      await n.built;
      if (n.error === undefined)
        try {
          await beforeOnce(n, contextOf(n));
          for (const c of n.children) await runNode(c);
        } catch (e) {
          n.error = e;
        }
      for (const h of n.hooks.after)
        try {
          await call(h, contextOf(n));
        } catch (e) {
          n.error ??= e;
        }
      cancelChildren(n, gen);
      if (n.error === undefined && failedChild(n)) n.subtestsFailed = true;
      return settle(n, gen);
    }
    const t = contextOf(n);
    const chain = ancestors(n);
    try {
      for (const p of chain) for (const h of p.hooks.beforeEach) await call(h, t);
      await call(n.fn, t);
      // Its subtests, those they start too
      for (let q; q !== n.queue; ) await (q = n.queue);
    } catch (e) {
      n.error = e;
    }
    for (const p of chain.reverse())
      for (const h of p.hooks.afterEach)
        try {
          await call(h, t);
        } catch (e) {
          n.error ??= e;
        }
    for (const h of n.hooks.after)
      try {
        await call(h, t);
      } catch (e) {
        n.error ??= e;
      }
    if (n.error === undefined && failedChild(n)) n.subtestsFailed = true;
    settle(n, gen);
  }
  /** A suite's children that did not run: cancelled, as their parent ended first */
  function cancelChildren(n, gen) {
    for (const c of n.children)
      if (!c.status) {
        c.error = new Cancel(CANCELLED);
        c.start = io.now();
        settle(c, gen);
      }
  }
  function settle(n, gen) {
    n.duration = n.error instanceof Cancel && n.error.why === CANCELLED ? 0 : io.now() - n.start;
    n.ctrl?.abort();
    n.settled?.();
    if (gen !== generation) return;
    n.status = n.skip !== undefined ? 'skip' : n.error instanceof Cancel ? 'cancelled' : n.error !== undefined || n.subtestsFailed ? 'fail' : 'pass';
    if (n.kind === 'suite') counts.suites++;
    else {
      counts.tests++;
      const c = n.status === 'skip' ? 'skipped' : n.todo !== undefined ? 'todo' : n.status;
      counts[c]++;
    }
    if ((n.status === 'fail' || n.status === 'cancelled') && n.error !== undefined) failures.push(n);
  }

  const OWNER = Symbol('test');
  // Named as Node's, so a stack frame of a test's function reads as Node's does (at TestContext.<anonymous>)
  class TestContext {}
  class SuiteContext {}
  function contextOf(n) {
    if (n.ctx) return n.ctx;
    const fullName = () => {
      let s = n.name;
      for (let p = n.parent; p && p.kind !== 'root'; p = p.parent) s = `${p.name} > ${s}`;
      return s;
    };
    n.ctrl = new AbortController();
    const hook = (kind) => (fn) => void (typeof fn === 'function' && n.hooks[kind].push(fn));
    const ctx = Object.defineProperties(n.kind === 'test' ? new TestContext() : new SuiteContext(), {
      [OWNER]: { value: n },
      name: { get: () => n.name },
      fullName: { get: fullName },
      signal: { get: () => n.ctrl.signal },
      filePath: { get: () => n.loc?.file }
    });
    if (n.kind === 'test')
      Object.assign(ctx, {
        assert,
        diagnostic: (message) => void n.diagnostics.push(String(message)),
        skip: (message) => void (n.skip = message === undefined ? true : String(message)),
        todo: (message) => void (n.todo = message === undefined ? true : String(message)),
        test: (...args) => subtest(n, declared(args, {})),
        before: hook('before'),
        after: hook('after'),
        beforeEach: hook('beforeEach'),
        afterEach: hook('afterEach'),
        runOnly() {}
      });
    n.ctx = ctx;
    return ctx;
  }

  // ---- the spec reporter ----
  const ms = (d) => (d ? ` (${Math.round(d * 1e6) / 1e6}ms)` : '');
  const note = (v, word) => ` # ${typeof v === 'string' && v ? v : word}`;
  const lineOf = (n) =>
    `${n.status === 'skip' ? '﹣ ' : n.status === 'pass' ? '✔ ' : '✖ '}${n.name}${ms(n.duration)}${n.skip !== undefined ? note(n.skip, 'SKIP') : n.todo !== undefined ? note(n.todo, 'TODO') : ''}`;
  /** A test as the reporter prints it once it ended: what ran in it first, under its name */
  function treeOf(n) {
    const ind = '  '.repeat(n.nesting);
    const ran = n.children.filter((c) => c.status);
    let s = ran.length ? `${ind}▶ ${n.name}\n${ran.map(treeOf).join('')}` : '';
    s += `${ind}${lineOf(n)}\n`;
    for (const d of n.diagnostics) s += `${ind}ℹ ${d}\n`;
    return s;
  }
  function errorText(e) {
    if (e instanceof Cancel) return io.show(e.why);
    if (!(e instanceof Error)) return io.show(e);
    const s = io.stackOf(e);
    return e instanceof AssertionError && s.startsWith('AssertionError: ') ? `AssertionError [ERR_ASSERTION]: ${s.slice('AssertionError: '.length)}` : s;
  }

  // Each top-level hook is the root's; inside a suite's body, the suite's; inside a test's function, the test's
  const hookAt = (kind) => (fn) => void (typeof fn === 'function' && (building ?? running ?? root).hooks[kind].push(fn));
  const test = (...args) => declare('test', args);
  const describe = (...args) => declare('suite', args);
  for (const f of [test, describe]) {
    const kind = f === test ? 'test' : 'suite';
    f.skip = (...args) => declare(kind, args, { skip: true });
    f.todo = (...args) => declare(kind, args, { todo: true });
    f.only = (...args) => declare(kind, args);
  }
  Object.assign(test, { test, it: test, describe, suite: describe, before: hookAt('before'), after: hookAt('after'), beforeEach: hookAt('beforeEach'), afterEach: hookAt('afterEach') });

  return {
    assert,
    test,
    used: () => used,
    busy: () => rootRun !== null,
    stall() {
      for (const s of stalls) s();
    },
    file() {
      root = node('root', '', null);
      building = running = null;
    },
    drop() {
      generation++;
      rootRun = null;
      stalls.clear();
    },
    fileFailed(file, duration) {
      if (!used) startedAt = io.now() - duration;
      used = true;
      const n = node('test', io.relative(file), root, { loc: { file, line: 1, col: 1 } });
      n.start = io.now() - duration;
      n.error = 'test failed';
      settle(n, generation);
      io.print('stdout', treeOf(n));
    },
    async end() {
      for (const h of root.hooks.after)
        try {
          await call(h, contextOf(root));
        } catch {}
      const c = counts;
      let s = `ℹ tests ${c.tests}\nℹ suites ${c.suites}\nℹ pass ${c.pass}\nℹ fail ${c.fail}\nℹ cancelled ${c.cancelled}\nℹ skipped ${c.skipped}\nℹ todo ${c.todo}\nℹ duration_ms ${Math.round((io.now() - startedAt) * 1e6) / 1e6}\n`;
      if (failures.length) {
        const parts = ['\n✖ failing tests:\n'];
        for (const n of failures) {
          if (n.loc) parts.push(`test at ${io.relative(n.loc.file)}:${n.loc.line}:${n.loc.col}`);
          parts.push(`${lineOf(n)}\n  ${errorText(n.error).split(/\r?\n/).join('\n  ')}\n`);
        }
        s += parts.join('\n');
      }
      io.print('stdout', s);
      return c.fail + c.cancelled > 0;
    }
  };
}
