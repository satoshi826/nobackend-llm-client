import { describe, expect, it } from 'vitest';
import { openrouterPreset } from './presets/openrouter';
import { buildChatBody } from './openai-compatible';
import { fieldsOf, stringsOf } from '../parse';

describe('OpenRouter preset', () => {
  it('maps model info (prices converted to per million tokens)', () => {
    const m = openrouterPreset.mapModel!(
      {
        id: 'meta-llama/llama-4:free',
        name: 'Llama 4 (free)',
        context_length: 131072,
        pricing: { prompt: '0.0000002', completion: '0.0000006' },
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
        supported_parameters: ['tools', 'reasoning', 'temperature']
      },
      'openrouter'
    )!;
    expect(m.pricing?.inputPerMTok).toBeCloseTo(0.2);
    expect(m.pricing?.outputPerMTok).toBeCloseTo(0.6);
    expect(m.capabilities).toMatchObject({ vision: true, tools: true, reasoning: true });
    expect(m.privacy).toBe('unknown');
    expect(m.tags).toContain('free');
  });
  it('excludes models that do not output text', () => {
    expect(openrouterPreset.mapModel!({ id: 'x/img', architecture: { output_modalities: ['image'] } }, 'openrouter')).toBeNull();
  });
  it('denies data collection by default and converts reasoning_effort to reasoning.effort', () => {
    const body = buildChatBody(openrouterPreset, {
      model: 'm',
      messages: [],
      params: { reasoningEffort: 'high' },
      signal: new AbortController().signal
    });
    expect(body.provider).toEqual({ data_collection: 'deny' });
    expect(body.reasoning).toEqual({ effort: 'high' });
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.venice_parameters).toBeUndefined();
  });
  it('routes by the connection settings: 4-bit versions skipped by default, cheapest first when asked', () => {
    const request = (settings: Record<string, boolean>) =>
      buildChatBody(openrouterPreset, {
        model: 'm',
        messages: [],
        providerOptions: { openrouter: openrouterPreset.requestOptions!({ purpose: 'chat', webSearch: 'off', settings })! },
        signal: new AbortController().signal
      });
    const byDefault = request({ noLowBits: true, cheapest: false });
    expect(byDefault.provider).toMatchObject({ data_collection: 'deny' });
    const quantizations = stringsOf(fieldsOf(byDefault.provider).quantizations);
    expect(quantizations).toContain('fp8');
    expect(quantizations).toContain('unknown');
    expect(quantizations).not.toContain('fp4');
    expect(quantizations).not.toContain('int4');
    expect(byDefault.provider).not.toHaveProperty('sort');
    expect(request({ noLowBits: false, cheapest: true }).provider).toEqual({ data_collection: 'deny', sort: 'price' });
    expect(request({ noLowBits: false, zdr: true }).provider).toEqual({ data_collection: 'deny', zdr: true });
  });
  it('marks the system prompt and, at the top, the last block for Claude, and keeps a conversation on one upstream endpoint', () => {
    const request = (model: string) =>
      buildChatBody(openrouterPreset, {
        model,
        messages: [
          { id: 's', role: 'system', parts: [{ type: 'text', text: 'Be brief.' }] },
          { id: 'u', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }
        ],
        cacheKey: 'conv-1',
        signal: new AbortController().signal
      });
    const claude = request('anthropic/claude-sonnet-5.5');
    expect(claude.cache_control).toEqual({ type: 'ephemeral' });
    expect(claude.messages[0]!.content).toEqual([{ type: 'text', text: 'Be brief.', cache_control: { type: 'ephemeral', ttl: '1h' } }]);
    expect(claude.messages[1]!.content).toBe('Hi');
    expect(claude.session_id).toBe('conv-1');
    // Other makers' models cache by themselves
    const gemini = request('google/gemini-4-carbon');
    expect(gemini.cache_control).toBeUndefined();
    expect(gemini.messages[0]!.content).toBe('Be brief.');
    expect(gemini.session_id).toBe('conv-1');
  });
  it('reads the prices of cache reads and writes', () => {
    const p = openrouterPreset.mapModel!({ id: 'anthropic/claude-x', pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000002', input_cache_write: '0.0000025' } }, 'openrouter')!.pricing!;
    expect(p.cachedInputPerMTok).toBeCloseTo(0.2);
    expect(p.cacheWritePerMTok).toBeCloseTo(2.5);
  });
});
