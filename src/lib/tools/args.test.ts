import { describe, expect, it } from 'vitest';
import { args, array, boolean, integer, number, object, oneOf, optional, record, string, untyped, type Args } from './args';
import { TranslatedError } from '../i18n';
import { messageOf } from '../parse';

const readFile = args('read_file', {
  file_id: string(),
  offset: optional(number()),
  limit: optional(integer()),
  previous: optional(boolean()),
  mode: optional(oneOf(['a', 'b'])),
  ids: optional(array(string()))
});

/** What the model reads when the arguments do not fit (undefined when they do) */
function refusal(raw: unknown, a: Args<unknown> = readFile): string | undefined {
  try {
    a.parse(raw);
    return undefined;
  } catch (e) {
    if (!(e instanceof TranslatedError)) throw e;
    return e.english;
  }
}

describe('a tool’s arguments', () => {
  it('are sent as the JSON Schema they define, in their order', () => {
    const search = args('web_search', { query: string({ description: 'q' }), max_results: optional(integer({ minimum: 1, maximum: 10, description: 'n' })) });
    expect(JSON.stringify(search.schema)).toBe(
      '{"type":"object","properties":{"query":{"type":"string","description":"q"},"max_results":{"type":"integer","minimum":1,"maximum":10,"description":"n"}},"required":["query"]}'
    );
    const edits = array(object({ old: string(), all: optional(boolean()) }), { maxItems: 3, description: 'd' });
    expect(edits.schema).toEqual({ type: 'array', items: { type: 'object', properties: { old: { type: 'string' }, all: { type: 'boolean' } }, required: ['old'] }, maxItems: 3, description: 'd' });
    expect(args('about', {}).schema).toEqual({ type: 'object', properties: {} });
    expect(oneOf(['x', 'y'], { description: 'd' }).schema).toEqual({ type: 'string', enum: ['x', 'y'], description: 'd' });
    expect(array(untyped()).schema).toEqual({ type: 'array', items: {} });
  });

  it('pass when they fit, leaving out optional ones given as null', () => {
    const given = { file_id: 'a.md', offset: 1.5, limit: 3, previous: true, mode: 'b', ids: ['x'] };
    expect(readFile.parse(given)).toEqual(given);
    expect(readFile.parse({ file_id: 'a.md', offset: null, mode: null })).toEqual({ file_id: 'a.md' });
  });

  it('bring an integer into its range', () => {
    const n = args('t', { n: integer({ minimum: 1, maximum: 10 }) });
    expect(n.parse({ n: 99 })).toEqual({ n: 10 });
    expect(n.parse({ n: -3 })).toEqual({ n: 1 });
  });

  it('name an unknown parameter and list what the tool takes', () => {
    expect(refusal({ file_id: 'a', name: 'x' })).toBe('Unknown parameter "name". read_file takes: file_id (required), offset, limit, previous, mode, ids.');
    expect(refusal({ x: 1 }, args('list', {}))).toBe('Unknown parameter "x". list takes: nothing.');
    expect(refusal({ constructor: 1 }, args('list', {}))).toBe('Unknown parameter "constructor". list takes: nothing.');
  });

  it('tell a parameter the tool withholds in this setup with what the tool says about it', () => {
    const a = args('read_file', { file_id: string() }, { pages: () => 'This model reads no pages.' });
    expect(refusal({ file_id: 'a', pages: '1' }, a)).toBe('This model reads no pages.');
    expect(refusal({ file_id: 'a', name: 'x' }, a)).toMatch(/^Unknown parameter "name"/);
  });

  it('name a missing required parameter, null counting as missing', () => {
    expect(refusal({})).toBe('Missing required parameter "file_id".');
    expect(refusal(undefined)).toBe('Missing required parameter "file_id".');
    expect(refusal({ file_id: null })).toBe('Parameter "file_id" must be a string.');
  });

  it('name a value of the wrong type', () => {
    expect(refusal({ file_id: 3 })).toBe('Parameter "file_id" must be a string.');
    expect(refusal({ file_id: 'a', offset: '5' })).toBe('Parameter "offset" must be a number.');
    expect(refusal({ file_id: 'a', limit: 2.5 })).toBe('Parameter "limit" must be an integer.');
    expect(refusal({ file_id: 'a', previous: 'true' })).toBe('Parameter "previous" must be true or false.');
    expect(refusal({ file_id: 'a', ids: 'x' })).toBe('Parameter "ids" must be an array.');
    expect(refusal({ file_id: 'a', ids: ['x', 2] })).toBe('Parameter "ids[1]" must be a string.');
    expect(refusal({ file_id: 'a', mode: 'c' })).toBe('Parameter "mode" must be one of: "a", "b".');
    expect(refusal(['a'])).toBe('The arguments must be an object. read_file takes: file_id (required), offset, limit, previous, mode, ids.');
  });

  it('read an object inside them by its own parameters, dropping a field it does not have', () => {
    const edit = args('edit_file', { edits: array(object({ old_string: string(), replace_all: optional(boolean()) })) });
    expect(edit.parse({ edits: [{ old_string: 'a', replace_all: null, extra: 1 }] })).toEqual({ edits: [{ old_string: 'a' }] });
    expect(refusal({ edits: ['a'] }, edit)).toBe('Parameter "edits[0]" must be an object.');
    expect(refusal({ edits: [{ old_string: 'a' }, {}] }, edit)).toBe('Missing required parameter "edits[1].old_string".');
    expect(refusal({ edits: [{ old_string: 'a', replace_all: 'yes' }] }, edit)).toBe('Parameter "edits[0].replace_all" must be true or false.');
  });

  it('read an object of any keys by the parameter of its values', () => {
    const items = args('t', { items: record(string(), { description: 'd' }) });
    expect(items.schema).toEqual({ type: 'object', properties: { items: { type: 'object', additionalProperties: { type: 'string' }, description: 'd' } }, required: ['items'] });
    expect(items.parse({ items: { a: '1', b: '' } })).toEqual({ items: { a: '1', b: '' } });
    expect(refusal({ items: ['a'] }, items)).toBe('Parameter "items" must be an object.');
    expect(refusal({ items: { a: 1 } }, items)).toBe('Parameter "items.a" must be a string.');
  });

  it('take anything for an untyped parameter', () => {
    expect(args('t', { any: untyped() }).parse({ any: [1, { a: 2 }] })).toEqual({ any: [1, { a: 2 }] });
  });

  it('show the user the same refusal in the UI language', () => {
    expect.assertions(1);
    try {
      readFile.parse({});
    } catch (e) {
      expect(messageOf(e)).toBe('必須の引数「file_id」がありません。');
    }
  });
});
