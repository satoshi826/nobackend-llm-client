// The nodes that read and change texts. Letters are counted as whole characters, not as JavaScript's halves of some
import { constant, flag, type Field } from '../field';
import { Thing, type NodeCall, type NodeFn } from '../node';
import { fixed } from './format-string';

const whole = (x: number): Field => constant('INT', [x]);
const lettersOf = (s: string): string[] => Array.from(s);
/** A letter in the other case, where that is one letter too: Blender leaves ß as it is */
const cased = (s: string, upper: boolean): string =>
  lettersOf(s)
    .map((c) => {
      const to = upper ? c.toUpperCase() : c.toLowerCase();
      return lettersOf(to).length === 1 ? to : c;
    })
    .join('');

function trimmed(c: NodeCall): string {
  const goes = new Set([...lettersOf(c.text('Characters')), ...(c.bool('Whitespace') ? [' ', '\t', '\n', '\r', '\v', '\f'] : [])]);
  const letters = lettersOf(c.text('String'));
  let [from, to] = [0, letters.length];
  if (c.bool('Start')) while (from < to && goes.has(letters[from] ?? '')) from++;
  if (c.bool('End')) while (to > from && goes.has(letters[to - 1] ?? '')) to--;
  return letters.slice(from, to).join('');
}

/** The number a text starts with, and how many letters it takes; one too large for its kind counts as none */
function read(text: string, base: number | undefined): [number, number] {
  if (base === undefined) {
    const [found = ''] = /^-?(?:inf(?:inity)?|nan|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i.exec(text) ?? [];
    const x = Math.fround(Number(found.replace(/inf(?:inity)?/i, 'Infinity')));
    const lost = /\d/.test(found) && (!Number.isFinite(x) || (x === 0 && /[1-9]/.test(found.split(/e/i)[0] ?? '')));
    return lost ? [0, 0] : [x, found.length];
  }
  if (base < 2 || base > 36) return [0, 0];
  const digits = '0123456789abcdefghijklmnopqrstuvwxyz'.slice(0, base);
  const sign = text.startsWith('-') ? -1 : 1;
  let [x, end] = [0, sign < 0 ? 1 : 0];
  for (; end < text.length; end++) {
    const digit = digits.indexOf(text.charAt(end).toLowerCase());
    if (digit < 0) break;
    x = x * base + digit;
  }
  const none = end === (sign < 0 ? 1 : 0) || sign * x > 0x7fffffff || sign * x < -0x80000000;
  return none ? [0, 0] : [sign * x, end];
}

const inBase = (x: number, base: number, padding: number): string => (base < 2 || base > 36 ? '' : (x < 0 ? '-' : '') + Math.abs(x).toString(base).padStart(padding - (x < 0 ? 1 : 0), '0'));
const text = (of: (c: NodeCall) => string): NodeFn => (c) => ({ String: () => new Thing(of(c)) });

export const STRING_NODES: Record<string, NodeFn> = {
  GeometryNodeStringJoin: text((c) => c.texts('Strings').join(c.text('Delimiter'))),
  FunctionNodeStringLength: (c) => ({ Length: whole(lettersOf(c.text('String')).length) }),
  FunctionNodeReverseString: text((c) => lettersOf(c.text('String')).toReversed().join('')),
  FunctionNodeSetStringCase: text((c) => cased(c.text('String'), c.text('Case') !== 'Lowercase')),
  // A place before the start takes some of the length. The end is a number of 32 bits: one too large is before the start
  FunctionNodeSliceString: text((c) => lettersOf(c.text('String')).slice(Math.max(0, c.int('Position')), Math.max(0, (c.int('Position') + Math.max(0, c.int('Length'))) | 0)).join('')),
  FunctionNodeReplaceString: text((c) => (c.text('Find') ? c.text('String').replaceAll(c.text('Find'), () => c.text('Replace')) : c.text('String'))),
  FunctionNodeTrimString: text(trimmed),
  FunctionNodeFindInString: (c) => {
    const [s, search] = [c.text('String'), c.text('Search')];
    const place = !search ? -1 : c.text('Mode') === 'From End' ? s.lastIndexOf(search) : s.indexOf(search);
    return { 'First Found': whole(place < 0 ? 0 : lettersOf(s.slice(0, place)).length), Count: whole(search ? s.split(search).length - 1 : 0) };
  },
  FunctionNodeMatchString: (c) => {
    const [s, key, how] = [c.text('String'), c.text('Key'), c.text('Operation')];
    return { Result: flag(how === 'Ends With' ? s.endsWith(key) : how === 'Contains' ? s.includes(key) : how === 'Starts With' && s.startsWith(key)) };
  },
  FunctionNodeStringToValue: (c) => {
    const int = c.prop('data_type') === 'INT';
    const [x, length] = read(c.text('String'), int ? c.int('Base') : undefined);
    return { Value: int ? whole(x) : constant('VALUE', [x]), Length: whole(length) };
  },
  FunctionNodeValueToString: text((c) => (c.prop('data_type') === 'INT' ? inBase(c.int('Value'), c.int('Base'), c.int('Padding')) : fixed(c.num('Value'), Math.max(0, c.int('Decimals'))))),
  FunctionNodeInputSpecialCharacters: () => ({ 'Line Break': new Thing('\n'), Tab: new Thing('\t') })
};
