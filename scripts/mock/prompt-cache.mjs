// A provider's prompt cache, as the usage of a chat completion reports it (cached_tokens, cache_write_tokens), for a
// request of the OpenAI kind. Claude's (marked): a request reads the longest start an earlier request wrote at one of
// its marks, looking back at most 20 pieces from each mark of its own, and writes the start up to each of its marks.
// The others' (automatic): every request writes its whole start, at no cost, and reads the longest one written before.
// Tokens are estimated at 4 characters each; the pieces are the tools and each message.

/** Starts written, by the cache's key (a model and a conversation), each by its text */
const written = new Map();
const LOOKBACK = 20;

const tokens = (s) => Math.ceil(s.length / 4);
const marked = (m) => Array.isArray(m.content) && m.content.some((c) => c?.cache_control);
/** A message as the model reads it: the same with or without a mark */
const unmarked = (m) => (Array.isArray(m.content) ? { ...m, content: m.content.map(({ cache_control: _c, ...c }) => c) } : m);

/** What the request reads from the cache and writes to it, and its input in all */
export function promptCache(body, key) {
  const pieces = [JSON.stringify(body.tools ?? []), ...(body.messages ?? []).map((m) => JSON.stringify(unmarked(m)))];
  const starts = [];
  let text = '';
  for (const p of pieces) starts.push((text += p));
  const input = tokens(text);
  const automatic = !String(body.model).startsWith('anthropic/');
  // The pieces a mark ends (Claude): marked messages, and the last piece when the request is marked as a whole
  const marks = automatic ? [pieces.length - 1] : [...(body.messages ?? []).flatMap((m, i) => (marked(m) ? [i + 1] : [])), ...(body.cache_control ? [pieces.length - 1] : [])];
  const store = written.get(key) ?? new Set();
  written.set(key, store);
  let read = 0;
  for (const mark of marks) {
    const from = automatic ? 0 : Math.max(0, mark - LOOKBACK + 1);
    for (let i = mark; i >= from; i--) {
      if (store.has(starts[i])) {
        read = Math.max(read, tokens(starts[i]));
        break;
      }
    }
  }
  const last = Math.max(-1, ...marks);
  for (const mark of marks) store.add(starts[mark]);
  return { input, cached: read, written: automatic || last < 0 ? 0 : Math.max(0, tokens(starts[last]) - read) };
}
