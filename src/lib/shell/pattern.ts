// Shell patterns (globs, case, ${x#…}, find -name) and POSIX regular expressions (grep, sed, [[ =~ ]]) as JavaScript
// regular expressions.

/** POSIX character classes ([:alpha:] …) as the inside of a JavaScript class */
export const CLASSES = new Map([
  ['alpha', 'a-zA-Z'],
  ['digit', '0-9'],
  ['alnum', 'a-zA-Z0-9'],
  ['upper', 'A-Z'],
  ['lower', 'a-z'],
  ['space', ' \\t\\n\\r\\f\\v'],
  ['blank', ' \\t'],
  ['punct', '!-\\/:-@\\[-`{-~'],
  ['xdigit', '0-9A-Fa-f'],
  ['word', '\\w'],
  ['cntrl', '\\x00-\\x1f\\x7f'],
  ['print', '\\x20-\\x7e'],
  ['graph', '\\x21-\\x7e']
]);

const escapeRe = (c: string) => c.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/**
 * A bracket expression at s[i] === '[' as a JavaScript class, and where it ends; null when it is not one (a lone '[').
 * `bang`: '!' negates too (patterns); in a regex only '^' does, and a backslash is a plain character
 */
function bracket(s: string, i: number, pattern: boolean): { re: string; end: number } | null {
  let j = i + 1;
  let neg = false;
  if (s.charAt(j) === '^' || (pattern && s.charAt(j) === '!')) {
    neg = true;
    j++;
  }
  let body = '';
  let first = true;
  for (; j < s.length; j++) {
    const c = s.charAt(j);
    if (c === ']' && !first) return { re: `[${neg ? '^' : ''}${body}]`, end: j + 1 };
    first = false;
    if (c === '[' && s.charAt(j + 1) === ':') {
      const close = s.indexOf(':]', j + 2);
      if (close > 0) {
        const cls = CLASSES.get(s.slice(j + 2, close));
        if (cls === undefined) return null;
        body += cls;
        j = close + 1;
        continue;
      }
    }
    if (c === '\\' && pattern && j + 1 < s.length) {
      body += escapeRe(s.charAt(++j));
      continue;
    }
    if (c === '-' && body && s.charAt(j + 1) !== ']') {
      body += '-';
      continue;
    }
    body += escapeRe(c);
  }
  return null;
}

/** A shell pattern as a regex source (unanchored): * matches any text, ? one character; \x is x */
export function patternSource(p: string): string {
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p.charAt(i);
    if (c === '*') out += '[\\s\\S]*';
    else if (c === '?') out += '[\\s\\S]';
    else if (c === '\\' && i + 1 < p.length) out += escapeRe(p.charAt(++i));
    else if (c === '[') {
      const b = bracket(p, i, true);
      if (b) {
        out += b.re;
        i = b.end - 1;
      } else out += '\\[';
    } else out += escapeRe(c);
  }
  return out;
}

/** Whether a shell pattern has a character that matches more than itself */
export const hasGlob = (p: string) => /(^|[^\\])(\\\\)*[*?[]/.test(p);

/** A shell pattern that matches a whole text */
export const patternRe = (p: string, ignoreCase = false) => new RegExp(`^(?:${patternSource(p)})$`, ignoreCase ? 'i' : '');

/** Quotes a text so that a shell pattern takes it as it is */
export const quotePattern = (s: string) => s.replace(/[\\*?[\]]/g, '\\$&');

/**
 * A POSIX regular expression as a JavaScript source: basic (grep, sed) or extended (-E), with GNU's \< \> \w \s \b
 * and back-references
 */
export function regexSource(src: string, extended: boolean): string {
  let out = '';
  // Where a `*` is a plain character and `^` an anchor in a basic expression: at the start, after \( or \|
  let atStart = true;
  for (let i = 0; i < src.length; i++) {
    const c = src.charAt(i);
    const start = atStart;
    atStart = false;
    if (c === '\\' && i + 1 < src.length) {
      const n = src.charAt(++i);
      if (!extended && '(){}|+?'.includes(n)) {
        out += n;
        atStart = n === '(' || n === '|';
      } else if (/[1-9]/.test(n)) out += `\\${n}`;
      else if (n === '<') out += '\\b(?=\\w)';
      else if (n === '>') out += '\\b(?<=\\w)';
      else if ('wWsSbB'.includes(n)) out += `\\${n}`;
      else if (n === '`') out += '^';
      else if (n === "'") out += '$';
      else if (n === 'n') out += '\\n';
      else if (n === 't') out += '\\t';
      else out += escapeRe(n);
      continue;
    }
    if (c === '[') {
      const b = bracket(src, i, false);
      if (b) {
        out += b.re;
        i = b.end - 1;
      } else out += '\\[';
      continue;
    }
    if (c === '^') {
      out += extended || start ? '^' : '\\^';
      atStart = true;
      continue;
    }
    if (c === '$') {
      const end = i === src.length - 1 || (!extended && (src.startsWith('\\)', i + 1) || src.startsWith('\\|', i + 1))) || (extended && /^[|)]/.test(src.slice(i + 1)));
      out += extended || end ? '$' : '\\$';
      continue;
    }
    if (c === '*') {
      out += start ? '\\*' : '*';
      continue;
    }
    if (extended) {
      if (c === '{' && !/^\{[0-9]+(,[0-9]*)?\}/.test(src.slice(i))) out += '\\{';
      else if ((c === '+' || c === '?') && start) out += `\\${c}`;
      else out += c;
      if (c === '(' || c === '|') atStart = true;
      continue;
    }
    out += '(){}|+?'.includes(c) ? `\\${c}` : c === '/' ? '\\/' : c;
  }
  return out;
}
