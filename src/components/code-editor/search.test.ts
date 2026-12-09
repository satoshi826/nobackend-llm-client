import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';
import { scanMatches, type Matches } from './search';

const all = (q: SearchQuery, state: EditorState) => [...{ [Symbol.iterator]: () => q.getCursor(state) }].map(({ from, to }) => ({ from, to }));
const scanned = (q: SearchQuery, state: EditorState) => new Promise<Matches>((done) => scanMatches(state, q, (m) => m.done && done(m)));

describe('scanMatches', () => {
  // Parts are 50,000 characters long: matches lie across where they meet, and overlap there
  const doc = ['x'.repeat(49_997) + 'needle aaaa', 'line'.repeat(13_000) + 'needle', 'Needle\nneedle'].join('\n').repeat(3);
  const state = EditorState.create({ doc });

  it('finds in parts what CodeMirror finds in the whole text', async () => {
    for (const search of ['needle', 'aa', 'needle\\nneedle', 'line'])
      for (const regexp of [false, true])
        for (const caseSensitive of [false, true]) {
          const q = new SearchQuery({ search, regexp, caseSensitive });
          const m = await scanned(q, state);
          const expected = all(q, state);
          expect(m.at, JSON.stringify({ search, regexp, caseSensitive })).toEqual(expected.slice(0, 1000));
          expect(m.more).toBe(expected.length > 1000);
        }
  });
});
