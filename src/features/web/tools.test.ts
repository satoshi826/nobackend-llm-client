import { describe, expect, it } from 'vitest';
import { inEnglish, TranslatedError } from '../../lib/i18n';
import { t as tp } from '../../lib/providers/messages';
import type { Transport } from '../../lib/providers/types';
import { makeFetchUrlTool, webSearchTool } from './tools';

const ctx = (fetch: Transport['fetch']) => ({ signal: new AbortController().signal, toolCallId: 'c', transport: { fetch }, authFor: () => undefined });

describe('web_search', () => {
  it("gives the search service's errors to the model in English, and to the card in the UI language", async () => {
    const answer = () => new Response(JSON.stringify({ detail: { error: 'Invalid API key' } }), { status: 401 });
    const err = await webSearchTool.execute({ query: 'q', max_results: 5 }, ctx(async () => answer())).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TranslatedError);
    expect((err as TranslatedError).message).toBe(tp('error.auth'));
    expect((err as TranslatedError).english).toBe(inEnglish(() => tp('error.auth')));
    const down = await webSearchTool.execute({ query: 'q', max_results: 5 }, ctx(async () => Promise.reject(new TypeError('Failed to fetch')))).catch((e: unknown) => e);
    expect((down as TranslatedError).english).toBe(inEnglish(() => tp('error.network')));
  });
});

describe('fetch_url', () => {
  it("cuts a reader's answer at the model's share of its context, with the next step", async () => {
    const answer = 'a'.repeat(5000);
    const tool = makeFetchUrlTool(async () => ({ content: answer }), 0.1);
    const r = await tool.execute({ url: 'https://example.com/', prompt: 'all of it' }, ctx(async () => new Response()));
    expect(r.content).toBe(`${'a'.repeat(2000)}\n[the answer is cut at 2000 of its 5000 characters; ask for less, with a narrower prompt]`);
    expect((await makeFetchUrlTool(async () => ({ content: answer })).execute({ url: 'https://example.com/', prompt: 'x' }, ctx(async () => new Response()))).content).toBe(answer);
  });
});
