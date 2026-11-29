import { describe, expect, it } from 'vitest';
import { inEnglish, TranslatedError } from '../../lib/i18n';
import { t as tp } from '../../lib/providers/messages';
import type { Transport } from '../../lib/providers/types';
import { webSearchTool } from './tools';

const ctx = (fetch: Transport['fetch']) => ({ signal: new AbortController().signal, toolCallId: 'c', transport: { fetch }, authFor: () => undefined });

describe('web_search', () => {
  it("gives the search service's errors to the model in English, and to the card in the UI language", async () => {
    const answer = () => new Response(JSON.stringify({ detail: { error: 'Invalid API key' } }), { status: 401 });
    const err = await webSearchTool.execute({ query: 'q', max_results: 5 }, ctx(async () => answer())).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TranslatedError);
    expect((err as TranslatedError).message).toBe(tp('error.auth'));
    expect((err as TranslatedError).english).toBe(inEnglish(() => tp('error.auth')));
    const down = await webSearchTool
      .execute({ query: 'q', max_results: 5 }, ctx(async () => Promise.reject(new TypeError('Failed to fetch'))))
      .catch((e: unknown) => e as TranslatedError);
    expect(down.english).toBe(inEnglish(() => tp('error.network')));
  });
});
