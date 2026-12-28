// Adapter for the native Gemini API (generateContent).
// The OpenAI-compatible endpoint cannot use Google Search grounding, so Gemini uses its own API:
// - key in the x-goog-api-key header (preset.keyHeader; attached by the key vault)
// - streamGenerateContent?alt=sse; parts: text, thought summaries (thought: true), functionCall, inlineData (images)
// - thoughtSignature: Gemini 3 requires the signed parts of the current turn back, so a step with function calls is
//   kept verbatim (provider-content, kept with the answer) and sent back as is, in later turns too: each request then
//   starts with the one before it
// - Google Search grounding (tools: google_search) → sources; image output (responseModalities) → image events
import type { ChatMessage, ChatRequest, MediaPart, ModelInfo, Part, ProviderAdapter, ProviderEvent, Usage } from './types';
import { classifyError } from './errors';
import { keptStepOf, mediaOf, postStream, sentInput, stepsOf, textOf, toolFailureText } from './openai-compatible';
import { send } from './send';
import { Blocks, streamAnswer } from './stream';
import { t as tp } from './messages';
import { fieldsOf, isRecord, listOf, numberOf, stringOf } from '../parse';

type ToolPart = Extract<Part, { type: 'tool' }>;
type RawPart = Extract<Part, { type: 'provider-content' }>;

/** Models that think and can return thought summaries */
export const geminiThinks = (model: string) => /gemini-(2\.5|[3-9]|\d{2}|helium)/.test(model) && !/-image/.test(model);

function toolResult(t: ToolPart): unknown {
  const failure = toolFailureText(t);
  return failure !== undefined ? { error: failure } : { result: t.modelOutput ?? null };
}

/** A media part (an image, a PDF) as inline data */
const inline = (m: MediaPart) => ({ inlineData: { mimeType: m.mimeType, data: m.data } });

/** A content as the app sends it: its parts, the app's own or those of a step kept as received */
type GeminiContent = { role: 'user' | 'model'; parts: unknown[] };

/** A generateContent request body as the app sends it */
export interface GeminiBody {
  contents: GeminiContent[];
  systemInstruction?: { parts: { text: string }[] };
  generationConfig?: {
    temperature?: number;
    maxOutputTokens?: number;
    thinkingConfig?: { includeThoughts: true; thinkingLevel?: string };
    responseModalities?: ['TEXT', 'IMAGE'];
    responseMimeType?: 'application/json';
    responseJsonSchema?: Record<string, unknown>;
  };
  tools?: ({ google_search: Record<string, never> } | { functionDeclarations: { name: string; description: string; parametersJsonSchema: Record<string, unknown> }[] })[];
  toolConfig?: { functionCallingConfig: { mode: string; allowedFunctionNames?: string[] } };
  /** false: the request is not logged, whatever the key's project says */
  store: false;
}

/** Normalized messages → Gemini systemInstruction and contents (roles user / model, alternating) */
export function toGemini(messages: ChatMessage[]): Pick<GeminiBody, 'systemInstruction' | 'contents'> {
  const system: string[] = [];
  const contents: GeminiContent[] = [];
  const push = (role: 'user' | 'model', parts: unknown[]) => {
    if (!parts.length) return;
    const last = contents.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };
  for (const m of messages) {
    const text = textOf(m.parts);
    if (m.role === 'system') {
      if (text.trim()) system.push(text);
      continue;
    }
    if (m.role === 'user') {
      push('user', [...mediaOf(m.parts).map(inline), ...(text.trim() ? [{ text }] : [])]);
      continue;
    }
    const kept = keptStepOf(m, 'gemini')?.content;
    // A step goes back as received (one of this answer, or a kept one of an earlier answer's steps), else as its parts
    for (const step of kept ? [m.parts] : stepsOf(m.parts)) {
      const raw = kept ?? step.find((p): p is RawPart => p.type === 'provider-content' && p.provider === 'gemini' && !!p.kept)?.content;
      const tools = step.filter((p): p is ToolPart => p.type === 'tool');
      if (raw) push('model', structuredClone(raw));
      else {
        const said = textOf(step);
        push('model', [...(said.trim() ? [{ text: said }] : []), ...tools.map((t) => ({ functionCall: { name: t.name, args: sentInput(t) } }))]);
      }
      // Every call gets its result (one a stopped answer left unfinished says so): a call without one is refused
      const results = tools.map((t) => ({ functionResponse: { ...(t.toolCallId.startsWith('gemini-') ? {} : { id: t.toolCallId }), name: t.name, response: toolResult(t) } }));
      // What the results show as files follows them in the same turn, as inline data
      push('user', [...results, ...tools.flatMap((t) => mediaOf(t.modelMedia ?? []).map(inline))]);
    }
  }
  return { ...(system.length ? { systemInstruction: { parts: [{ text: system.join('\n\n') }] } } : {}), contents };
}

export function buildGeminiBody(req: ChatRequest): GeminiBody {
  const { systemInstruction, contents } = toGemini(req.messages);
  const p = req.params ?? {};
  const generationConfig: NonNullable<GeminiBody['generationConfig']> = {};
  if (p.temperature !== undefined) generationConfig.temperature = p.temperature;
  if (p.maxTokens !== undefined) generationConfig.maxOutputTokens = p.maxTokens;
  if (geminiThinks(req.model)) generationConfig.thinkingConfig = { includeThoughts: true, ...(p.reasoningEffort ? { thinkingLevel: p.reasoningEffort.toUpperCase() } : {}) };
  if (req.imageOutput) generationConfig.responseModalities = ['TEXT', 'IMAGE'];
  if (req.responseFormat) generationConfig.responseMimeType = 'application/json';
  if (req.responseFormat?.type === 'json-schema') generationConfig.responseJsonSchema = req.responseFormat.schema;
  const tools: NonNullable<GeminiBody['tools']> = [];
  if (req.webSearch) tools.push({ google_search: {} });
  // JSON Schema as is (parametersJsonSchema), not the OpenAPI subset of "parameters"
  if (req.tools?.length) tools.push({ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) });
  const choice = req.tools?.length ? req.toolChoice : undefined;
  const toolConfig = choice && {
    functionCallingConfig: typeof choice === 'string' ? { mode: choice === 'required' ? 'ANY' : choice.toUpperCase() } : { mode: 'ANY', allowedFunctionNames: [choice.name] }
  };
  return {
    contents,
    ...(systemInstruction ? { systemInstruction } : {}),
    ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
    ...(tools.length ? { tools } : {}),
    ...(toolConfig ? { toolConfig } : {}),
    store: false
  };
}

/** A part of an answer as received (raw), and what the reader takes from it */
interface GeminiPart {
  raw: Record<string, unknown>;
  /** A piece of text with nothing else to keep (no signature): joined with the plain pieces next to it */
  plain?: { text: string; thought: boolean };
  content: { type: 'text'; text: string; thought: boolean } | { type: 'call'; id?: string; name: string; args: unknown } | { type: 'image'; data: string; mimeType: string } | { type: 'other' };
}

/** What the reader takes from a stream's chunk: an error sent after the answer started, or a piece of the answer */
type GeminiChunk =
  | { type: 'error'; status?: number }
  | {
      type: 'answer';
      /** Why the prompt was blocked */
      blocked?: string;
      parts: GeminiPart[];
      queries: string[];
      sources: { url: string; title?: string }[];
      finish?: string;
      usage?: Usage;
    };

function parseChunk(raw: unknown): GeminiChunk {
  const d = fieldsOf(raw);
  if (d.error) {
    const code = fieldsOf(d.error).code;
    return { type: 'error', status: typeof code === 'number' ? code : undefined };
  }
  const cand = fieldsOf(listOf(d.candidates)[0]);
  const g = fieldsOf(cand.groundingMetadata);
  const u = d.usageMetadata;
  return {
    type: 'answer',
    blocked: stringOf(fieldsOf(d.promptFeedback).blockReason) || undefined,
    parts: listOf(fieldsOf(cand.content).parts).filter(isRecord).map(parsePart),
    queries: listOf(g.webSearchQueries).filter((q) => typeof q === 'string'),
    sources: listOf(g.groundingChunks).flatMap((c) => {
      const web = fieldsOf(fieldsOf(c).web);
      return typeof web.uri === 'string' ? [{ url: web.uri, title: stringOf(web.title) }] : [];
    }),
    finish: stringOf(cand.finishReason) || undefined,
    usage: isRecord(u) ? usageOf(u) : undefined
  };
}

function parsePart(raw: Record<string, unknown>): GeminiPart {
  const thought = raw.thought === true;
  const text = stringOf(raw.text);
  const plain = text !== undefined && !raw.thoughtSignature && Object.keys(raw).every((k) => k === 'text' || k === 'thought') ? { text, thought } : undefined;
  const call = raw.functionCall;
  const inline = fieldsOf(raw.inlineData);
  const data = stringOf(inline.data);
  const content: GeminiPart['content'] = text
    ? { type: 'text', text, thought }
    : isRecord(call)
      ? { type: 'call', id: stringOf(call.id) || undefined, name: stringOf(call.name) ?? '', args: call.args ?? {} }
      : data && !thought && typeof inline.mimeType === 'string' && inline.mimeType.startsWith('image/')
        ? { type: 'image', data, mimeType: inline.mimeType }
        : { type: 'other' };
  return { raw, plain, content };
}

function usageOf(u: Record<string, unknown>): Usage {
  const thoughts = numberOf(u.thoughtsTokenCount) ?? 0;
  return {
    inputTokens: numberOf(u.promptTokenCount),
    cachedInputTokens: numberOf(u.cachedContentTokenCount) || undefined,
    outputTokens: (numberOf(u.candidatesTokenCount) ?? 0) + thoughts,
    reasoningTokens: thoughts || undefined
  };
}

const FILTERED = /SAFETY|RECITATION|BLOCKLIST|PROHIBITED|SPII|IMAGE_(SAFETY|PROHIBITED|RECITATION|OTHER)|NO_IMAGE/;

function mapFinish(r: string | undefined, calledTools: boolean): 'stop' | 'length' | 'tool-calls' | 'content-filter' {
  if (calledTools) return 'tool-calls';
  if (r === 'MAX_TOKENS') return 'length';
  if (r && FILTERED.test(r)) return 'content-filter';
  return 'stop';
}

export const geminiAdapter: ProviderAdapter = {
  async listModels(cfg, preset, transport, auth): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    let token = '';
    for (let page = 0; page < 5; page++) {
      const path = (preset.modelsPath ?? 'models?pageSize=200') + (token ? `&pageToken=${encodeURIComponent(token)}` : '');
      const res = await send(cfg, preset, transport, auth, path, { method: 'GET', headers: { Accept: 'application/json' } });
        const json = fieldsOf(await res.json());
      for (const raw of listOf(json.models)) {
        const m = preset.mapModel?.(raw, cfg.id);
        if (m) out.push(m);
      }
      token = stringOf(json.nextPageToken) ?? '';
      if (!token) break;
    }
    return out;
  },

  chat(cfg, preset, auth, req, transport) {
    const blocks = new Blocks();
    const request = () => postStream(cfg, preset, transport, auth, `models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`, buildGeminiBody(req), req.signal);
    return streamAnswer(req.signal, request, read, () => blocks.close());

    async function* read(data: AsyncIterable<unknown>): AsyncGenerator<ProviderEvent> {
      let calls = 0;
      let finish: string | undefined;
      let blocked: string | undefined;
      /** The parts as received; plain text pieces are joined, signed parts stay on their own */
      const kept: GeminiPart[] = [];
      const seenSources = new Set<string>();
      const seenQueries = new Set<string>();
      let usage: Usage = {};
      const keep = (part: GeminiPart) => {
        const last = kept.at(-1);
        if (part.plain && last?.plain && last.plain.thought === part.plain.thought) last.raw.text = last.plain.text += part.plain.text;
        else kept.push({ ...part, raw: structuredClone(part.raw), plain: part.plain && { ...part.plain } });
      };
      for await (const raw of data) {
        const chunk = parseChunk(raw);
        if (chunk.type === 'error') {
          yield* blocks.close();
          yield { type: 'error', error: classifyError(chunk.status, raw) };
          return;
        }
        if (chunk.blocked) blocked = chunk.blocked;
        for (const part of chunk.parts) {
          keep(part);
          const c = part.content;
          if (c.type === 'text') yield* blocks.add(c.thought ? 'reasoning' : 'text', c.text);
          else if (c.type === 'call') {
            const index = yield* blocks.next();
            calls++;
            yield { type: 'tool-call-start', index, toolCallId: c.id ?? `gemini-${Date.now().toString(36)}-${index}`, name: c.name };
            yield { type: 'tool-call-delta', index, argsDelta: JSON.stringify(c.args) };
            yield { type: 'tool-call-end', index, input: c.args };
          } else if (c.type === 'image') yield { type: 'image', data: c.data, mimeType: c.mimeType };
        }
        for (const q of chunk.queries) {
          if (seenQueries.has(q)) continue;
          seenQueries.add(q);
          yield { type: 'server-tool', id: `google-search-${seenQueries.size}`, name: 'web_search', query: q, state: 'done' };
        }
        for (const s of chunk.sources) {
          if (seenSources.has(s.url)) continue;
          seenSources.add(s.url);
          yield { type: 'source', ...s };
        }
        if (chunk.finish) finish = chunk.finish;
        if (chunk.usage) usage = chunk.usage;
      }
      const raw = kept.map((p) => p.raw);
      yield* blocks.close();
      if (blocked && !raw.length) {
        yield { type: 'error', error: { kind: 'content-policy', message: tp('error.policy'), detail: `promptFeedback.blockReason: ${blocked}` } };
        return;
      }
      // Signed parts of a step with function calls go back as they came (thoughtSignature)
      if (calls > 0) yield { type: 'provider-content', provider: 'gemini', content: raw, kept: true };
      yield { type: 'usage', usage: { ...usage, webSearches: seenQueries.size || undefined } };
      yield { type: 'done', reason: mapFinish(finish, calls > 0) };
    }
  }
};
