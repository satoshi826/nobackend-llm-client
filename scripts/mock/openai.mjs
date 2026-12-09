// OpenAI, at /openai/v1 (key "mock-oai"): the model list (ids only, as the real one), images and chat (the Responses
// API). The GPT-6 models take the reasoning efforts their model pages list ('none' on gpt-6-sol only; others 400); the
// GPT Image models take the quality levels and sizes the docs give.
// Chat refuses (400) a request that would be stored (store not false), reasoning sent back with encrypted content the
// mock did not give it, a call without its output, and a turn continued after its calls without the reasoning that led
// to them. A model that reasons gives a summary of it only when asked (reasoning.summary), and "未認証" refuses that as
// for an organization not verified. "道具" makes two calls in one response (bash ls and pwd, or list_files twice);
// "天気" / "検索" with web_search on searches first. Every answer tells the effort and summary asked for and how many
// reasoning items came back
import { fail, failureAsked } from './failures.mjs';
import { chunked, json, readBody, sleep } from './http.mjs';
import { colourFor, makePng } from './images.mjs';

export async function openai(req, res, url) {
  if (req.headers.authorization !== 'Bearer mock-oai') return json(res, 401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } });
  const p = url.pathname.slice('/openai/v1'.length);
  if (p === '/models') return json(res, 200, { object: 'list', data: ['gpt-mock-4o', 'gpt-6.2-sol', 'gpt-6-sol', 'gpt-image-2', 'gpt-image-2.6-sunburst', 'text-embedding-3-small', 'whisper-1'].map((id) => ({ id, object: 'model', created: 1_780_000_000, owned_by: 'openai', shutdown_date: null })) });
  if ((p === '/images/generations' || p === '/images/edits') && req.method === 'POST') {
    const b = await readBody(req);
    await sleep(700);
    if (p === '/images/edits' && !b.images?.length) return json(res, 400, { error: { message: 'images is required', type: 'invalid_request_error' } });
    const refuse = (message) => json(res, 400, { error: { message, type: 'invalid_request_error' } });
    const qualities = b.model === 'gpt-image-2' ? ['low', 'medium', 'high', 'auto'] : ['low', 'medium', 'high', 'xhigh', 'max', 'auto'];
    if (b.quality && !qualities.includes(b.quality)) return refuse(`Invalid value for quality: '${b.quality}'`);
    const [W, H] = String(b.size ?? '1024x1024').split('x').map(Number);
    if (W % 16 || H % 16 || W * H < 655360 || W * H > 8294400) return refuse(`Invalid size '${b.size}'`);
    const [w, h] = [W, H].map((n) => Math.round(n / 4));
    return json(res, 200, { created: 1, data: Array.from({ length: Math.max(1, Number(b.n) || 1) }, (_, i) => ({ b64_json: makePng(w, h, colourFor(i + 21)).toString('base64') })) });
  }
  if (p === '/responses' && req.method === 'POST') return responses(res, req, await readBody(req));
  return json(res, 404, { error: { message: 'not found' } });
}

/** The encrypted content the mock gives a reasoning item: bound to its id, as a real one is to what it holds */
const encrypted = (id) => 'MOCKENC.' + Buffer.from(id).toString('base64');

async function responses(res, req, b) {
  const items = Array.isArray(b.input) ? b.input : [{ role: 'user', content: String(b.input ?? '') }];
  const lastUser = items.findLast((i) => i.role === 'user');
  const text = (Array.isArray(lastUser?.content) ? lastUser.content.map((c) => c.text ?? '').join('') : String(lastUser?.content ?? ''));
  if (fail(res, req, 'openai', failureAsked(lastUser, b))) return;
  const refuse = (message, param = null, code = null) => json(res, 400, { error: { message, type: 'invalid_request_error', param, code } });
  if (b.store !== false) return refuse('mock: this response would be stored (store is not false)', 'store');
  const efforts = b.model === 'gpt-6-sol' ? ['none', 'low', 'medium', 'high', 'xhigh', 'max'] : b.model?.startsWith('gpt-6') ? ['low', 'medium', 'high', 'xhigh', 'max'] : [];
  const effort = b.reasoning?.effort;
  if (effort && !efforts.includes(effort)) return refuse(`Unsupported value: 'reasoning.effort' does not support '${effort}' with this model.`, 'reasoning.effort', 'unsupported_value');
  const summary = b.reasoning?.summary;
  if (summary && text.includes('未認証'))
    return refuse('Your organization must be verified to generate reasoning summaries. Please go to: https://platform.openai.com/settings/organization/general and click on Verify Organization.', 'reasoning.summary', 'unsupported_value');
  const returned = items.filter((i) => i.type === 'reasoning');
  const forged = returned.find((i) => i.encrypted_content !== encrypted(String(i.id)));
  if (forged) return refuse(`The encrypted content for item ${forged.id} could not be verified.`, 'input');
  const outputs = new Set(items.filter((i) => i.type === 'function_call_output').map((i) => i.call_id));
  const unanswered = items.find((i) => i.type === 'function_call' && !outputs.has(i.call_id));
  if (unanswered) return refuse(`No tool output found for function call ${unanswered.call_id}.`, 'input');
  const reasons = efforts.length > 0 && effort !== 'none';
  // This turn's calls follow the reasoning that led to them
  const turn = items.slice(items.lastIndexOf(lastUser) + 1);
  const firstCall = turn.findIndex((i) => i.type === 'function_call');
  if (reasons && firstCall >= 0 && !turn.slice(0, firstCall).some((i) => i.type === 'reasoning'))
    return refuse(`Item '${turn[firstCall].call_id}' of type 'function_call' was provided without its required 'reasoning' item.`, 'input');
  const toolTurn = turn.some((i) => i.type === 'function_call_output');

  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  let seq = 0;
  const ev = (o) => res.write(`event: ${o.type}\ndata: ${JSON.stringify({ ...o, sequence_number: seq++ })}\n\n`);
  const id = `resp_mock${Date.now()}`;
  ev({ type: 'response.created', response: { id, status: 'in_progress' } });
  let at = 0;
  if (reasons) {
    const rid = `rs_mock${Date.now()}_${at}`;
    ev({ type: 'response.output_item.added', output_index: at, item: { type: 'reasoning', id: rid, summary: [] } });
    if (summary) {
      ev({ type: 'response.reasoning_summary_part.added', item_id: rid, output_index: at, summary_index: 0, part: { type: 'summary_text', text: '' } });
      for (const c of chunked(toolTurn ? '道具の結果を確かめます（推論の要約）。' : '質問の要点を確かめます（推論の要約）。')) {
        ev({ type: 'response.reasoning_summary_text.delta', item_id: rid, output_index: at, summary_index: 0, delta: c });
        await sleep(15);
      }
    }
    ev({ type: 'response.output_item.done', output_index: at, item: { type: 'reasoning', id: rid, encrypted_content: encrypted(rid), summary: [] } });
    at++;
  }
  const message = async (answer, annotations = []) => {
    const mid = `msg_mock${Date.now()}_${at}`;
    ev({ type: 'response.output_item.added', output_index: at, item: { type: 'message', id: mid, role: 'assistant', content: [] } });
    for (const c of chunked(answer)) {
      ev({ type: 'response.output_text.delta', item_id: mid, output_index: at, content_index: 0, delta: c });
      await sleep(15);
    }
    ev({ type: 'response.output_item.done', output_index: at, item: { type: 'message', id: mid, role: 'assistant', content: [{ type: 'output_text', text: answer, annotations }] } });
    at++;
  };
  const complete = (output_tokens) => {
    ev({ type: 'response.completed', response: { id, status: 'completed', service_tier: b.service_tier === 'flex' ? 'flex' : 'default', usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens, output_tokens_details: { reasoning_tokens: reasons ? 8 : 0 } } } });
    res.end();
  };
  // Two calls in one response: bash's ls and pwd, or list_files twice (they run without asking)
  const lister = ['bash', 'list_files'].find((n) => (b.tools ?? []).some((t) => t.type === 'function' && t.name === n));
  if (text.includes('道具') && lister && !toolTurn) {
    await message('ファイルを見ます。');
    const args = lister === 'bash' ? [{ command: 'ls -R' }, { command: 'pwd' }] : [{ pattern: '**' }, { pattern: '*' }];
    for (const [i, a] of args.entries()) {
      const call = { type: 'function_call', id: `fc_mock${i}`, call_id: `call_mock${Date.now()}_${i}`, name: lister, arguments: '' };
      ev({ type: 'response.output_item.added', output_index: at, item: call });
      ev({ type: 'response.function_call_arguments.delta', item_id: call.id, output_index: at, delta: JSON.stringify(a) });
      ev({ type: 'response.output_item.done', output_index: at, item: { ...call, arguments: JSON.stringify(a), status: 'completed' } });
      at++;
    }
    return complete(30);
  }
  const said = ` / effort: ${effort ?? '-'} / summary: ${summary ?? '-'} / 送り返された推論: ${returned.length}`;
  if ((b.tools ?? []).some((t) => t.type === 'web_search') && /天気|検索|weather|search/i.test(text) && !toolTurn) {
    const wid = `ws_mock${Date.now()}`;
    ev({ type: 'response.output_item.added', output_index: at, item: { type: 'web_search_call', id: wid, status: 'in_progress' } });
    await sleep(300);
    ev({ type: 'response.output_item.done', output_index: at++, item: { type: 'web_search_call', id: wid, status: 'completed', action: { type: 'search', query: text.slice(0, 30) } } });
    const answer = '検索した結果、モックでは晴れの予報です。' + said;
    await message(answer, [{ type: 'url_citation', url: 'https://news.example.com/mock-1', title: 'モックの検索結果 1', start_index: 0, end_index: 6 }]);
    return complete(30);
  }
  const answer = toolTurn ? `道具の結果 ${turn.filter((i) => i.type === 'function_call_output').length} 件を受け取りました` + said : 'OpenAI モックの応答です' + said + ' / あなた: ' + text.slice(0, 40);
  await message(answer);
  complete(answer.length);
}
