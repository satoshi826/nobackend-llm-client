// Anthropic's Messages API, at /anthropic/v1 (key "mock-ant" in x-api-key). Its models list their capabilities as the
// real list does, and a request asking for a thinking type or an effort its model does not take is refused (400):
// Claude Mock 5 thinks as Claude 5 models do unless turned off (text only with display "summarized"; "思考を省略" → no
// text whatever was asked), Claude Mock 4.6 only when asked (adaptive), Claude Mock not at all. Every answer tells the
// thinking type and effort it was asked for. Thinking blocks sent back must carry
// the signature the mock gave them, and with thinking on, a turn continued after tool calls must start with its
// thinking block (else 400); "道具" → it lists the files first (bash or list_files). Every answer tells how many thinking blocks came back
import { fail, failureAsked } from './failures.mjs';
import { chunked, json, readBody, sleep } from './http.mjs';

/** The signature the mock gives a thinking block: bound to its text, as a real one is */
function mockSignature(thinking) {
  return 'MOCKSIG.' + Buffer.from(thinking).toString('base64');
}

const yes = { supported: true };
const no = { supported: false };
/** Capabilities as the real list gives them: every key present, each level and type with its own support */
const capabilities = (effort, types) => ({
  image_input: yes,
  pdf_input: yes,
  structured_outputs: yes,
  server_tools: { supported: true, web_search: yes },
  effort: { supported: effort.length > 0, ...Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max'].map((l) => [l, effort.includes(l) ? yes : no])) },
  thinking: { supported: types.length > 0, types: Object.fromEntries(['adaptive', 'enabled', 'disabled', 'between_tools'].map((k) => [k, types.includes(k) ? yes : no])) }
});
const MODELS = [
  { id: 'claude-mock-1', display_name: 'Claude Mock', max_input_tokens: 200000, max_tokens: 8192, capabilities: capabilities([], []) },
  { id: 'claude-mock-4-6', display_name: 'Claude Mock 4.6', max_input_tokens: 1000000, max_tokens: 128000, capabilities: capabilities(['low', 'medium', 'high', 'max'], ['adaptive', 'disabled']) },
  { id: 'claude-mock-5', display_name: 'Claude Mock 5', max_input_tokens: 1000000, max_tokens: 128000, capabilities: capabilities(['low', 'medium', 'high', 'xhigh', 'max'], ['adaptive', 'disabled']) }
];

export async function anthropic(req, res, url) {
  if (req.headers['x-api-key'] !== 'mock-ant') return json(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
  if (!req.headers['anthropic-version']) return json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'anthropic-version header is required' } });
  if (url.pathname === '/anthropic/v1/models') return json(res, 200, { data: MODELS });
  if (url.pathname === '/anthropic/v1/messages' && req.method === 'POST') {
    const b = await readBody(req);
    const lastUser = [...b.messages].reverse().find((m) => m.role === 'user');
    const text = (lastUser?.content ?? []).map((c) => c.text ?? '').join('');
    const failure = failureAsked(lastUser, b);
    if (fail(res, req, 'anthropic', failure)) return;
    const refuse = (message) => json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message } });
    // What the model takes, as its list says; a model of Claude 5 and later thinks unless told otherwise
    const caps = MODELS.find((m) => m.id === b.model)?.capabilities;
    const type = b.thinking?.type;
    if (type && caps?.thinking.types[type]?.supported !== true) return refuse(`thinking.type "${type}" is not supported for this model`);
    if ((type === 'disabled' || type === 'between_tools') && (b.thinking.display || b.thinking.block_binding)) return refuse(`thinking: Extra inputs are not permitted with type "${type}"`);
    const effort = b.output_config?.effort;
    if (effort && caps?.effort[effort]?.supported !== true) return refuse(`output_config.effort "${effort}" is not supported for this model`);
    const thinks = type === 'adaptive' || (!type && Number(/^claude-[a-z]+-(\d+)/.exec(b.model)?.[1]) >= 5);
    if (b.thinking?.block_binding && !String(req.headers['anthropic-beta'] ?? '').split(',').includes('thinking-binding-controls-2026-08-01')) return refuse('thinking.block_binding: Extra inputs are not permitted');
    // Thinking sent back: unchanged, with its signature
    const thoughts = b.messages.flatMap((m, i) => (m.role === 'assistant' && Array.isArray(m.content) ? m.content.map((c, j) => ({ c, at: `messages.${i}.content.${j}` })) : [])).filter(({ c }) => c.type === 'thinking');
    const forged = thoughts.find(({ c }) => c.signature !== mockSignature(c.thinking));
    if (forged) return refuse(`${forged.at}: Invalid \`signature\` in \`thinking\` block`);
    // A turn continued after its tool calls starts with the thinking that led to them
    const toolTurn = b.messages.at(-1)?.role === 'user' && b.messages.at(-1).content?.some?.((c) => c.type === 'tool_result');
    const lastAssistant = b.messages.findLastIndex((m) => m.role === 'assistant');
    if (thinks && b.thinking && toolTurn && b.messages[lastAssistant]?.content?.[0]?.type !== 'thinking')
      return refuse(
        `messages.${lastAssistant}.content.0.type: Expected \`thinking\` or \`redacted_thinking\`, but found \`${b.messages[lastAssistant]?.content?.[0]?.type}\`. When \`thinking\` is enabled, a final \`assistant\` message must start with a thinking block (preceeding the lastmost set of \`tool_use\` and \`tool_result\` blocks).`
      );
    const returned = ` / 送り返された思考: ${thoughts.length}`;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`);
    ev({ type: 'message_start', message: { usage: { input_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 0, output_tokens: 1 } } });
    if (failure === 'policy') {
      ev({ type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 1 } });
      ev({ type: 'message_stop' });
      return res.end();
    }
    if (failure === 'stream') {
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '途中まで' } });
      ev({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
      return res.end();
    }
    // Web search (server tool): with the web_search tool and "天気" / "検索" in the message.
    // "一時停止" pauses the turn (pause_turn) once; the continuation request ends with the paused assistant content.
    const searching = (b.tools ?? []).some((t) => t.type === 'web_search_20250305') && /天気|検索|weather|search/i.test(text);
    const continuing = b.messages.at(-1)?.role === 'assistant';
    if (searching && !continuing) {
      const q = text.slice(0, 30);
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srvtoolu_mock1', name: 'web_search', input: {} } });
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ query: q }) } });
      ev({ type: 'content_block_stop', index: 0 });
      await sleep(600);
      const results = [1, 2, 3].map((i) => ({ type: 'web_search_result', url: `https://news.example.com/mock-${i}`, title: `モックの検索結果 ${i}: ${q}`, encrypted_content: 'ENC' + i, page_age: null }));
      ev({ type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_mock1', content: results } });
      ev({ type: 'content_block_stop', index: 1 });
      if (text.includes('一時停止')) {
        ev({ type: 'message_delta', delta: { stop_reason: 'pause_turn' }, usage: { output_tokens: 5, server_tool_use: { web_search_requests: 1 } } });
        ev({ type: 'message_stop' });
        return res.end();
      }
      ev({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } });
      for (const p of chunked('検索した結果、モックでは晴れの予報です。')) { ev({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: p } }); await sleep(15); }
      ev({ type: 'content_block_delta', index: 2, delta: { type: 'citations_delta', citation: { type: 'web_search_result_location', url: results[0].url, title: results[0].title, encrypted_index: 'IDX1', cited_text: '晴れの予報' } } });
      ev({ type: 'content_block_stop', index: 2 });
      ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 30, server_tool_use: { web_search_requests: 1 } } });
      ev({ type: 'message_stop' });
      return res.end();
    }
    if (continuing) {
      const paused = b.messages.at(-1).content;
      const ok = paused.some((c) => c.type === 'server_tool_use') && paused.some((c) => c.type === 'web_search_tool_result' && c.content?.[0]?.encrypted_content === 'ENC1');
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ok ? '（一時停止のあと続けました）検索結果によると晴れです。' : '一時停止した内容が送り返されていません' } });
      ev({ type: 'content_block_stop', index: 0 });
      ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } });
      ev({ type: 'message_stop' });
      return res.end();
    }
    // Its thinking: a summary with display "summarized", else (the default, "omitted") a block with no text, only a
    // signature; "思考を省略" leaves the text out whatever was asked, as a model that ignores display would
    let at = 0;
    if (thinks) {
      const thought = b.thinking?.display === 'summarized' && !text.includes('思考を省略') ? (toolTurn ? '道具の結果を見て答えます（思考の要約）。' : '質問の要点を確かめてから答えます（思考の要約）。') : '';
      ev({ type: 'content_block_start', index: at, content_block: { type: 'thinking', thinking: '', signature: '' } });
      for (const p of chunked(thought)) { ev({ type: 'content_block_delta', index: at, delta: { type: 'thinking_delta', thinking: p } }); await sleep(15); }
      ev({ type: 'content_block_delta', index: at, delta: { type: 'signature_delta', signature: mockSignature(thought) } });
      ev({ type: 'content_block_stop', index: at++ });
    }
    // "道具": a listing first (bash's ls, or list_files: it runs without asking), then the answer
    const lister = ['bash', 'list_files'].find((n) => (b.tools ?? []).some((t) => t.name === n));
    if (text.includes('道具') && lister && !toolTurn) {
      ev({ type: 'content_block_start', index: at, content_block: { type: 'text', text: '' } });
      ev({ type: 'content_block_delta', index: at, delta: { type: 'text_delta', text: 'ファイルを見ます。' } });
      ev({ type: 'content_block_stop', index: at++ });
      ev({ type: 'content_block_start', index: at, content_block: { type: 'tool_use', id: 'toolu_mock' + Date.now(), name: lister, input: {} } });
      ev({ type: 'content_block_delta', index: at, delta: { type: 'input_json_delta', partial_json: JSON.stringify(lister === 'bash' ? { command: 'ls -R' } : { pattern: '**' }) } });
      ev({ type: 'content_block_stop', index: at });
      ev({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } });
      ev({ type: 'message_stop' });
      return res.end();
    }
    ev({ type: 'content_block_start', index: at, content_block: { type: 'text', text: '' } });
    const ans = toolTurn
      ? '道具の結果を受け取りました' + returned
      : 'Anthropic モックの応答です。system: ' + (b.system ? 'あり' : 'なし') + ' / max_tokens: ' + b.max_tokens + returned + ` / thinking: ${type ?? '-'} / effort: ${effort ?? '-'}` + ' / あなた: ' + text.slice(0, 40);
    for (const p of chunked(ans)) { ev({ type: 'content_block_delta', index: at, delta: { type: 'text_delta', text: p } }); await sleep(15); }
    ev({ type: 'content_block_stop', index: at });
    ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: ans.length } });
    ev({ type: 'message_stop' });
    return res.end();
  }
  json(res, 404, { error: 'not found' });
}
